import { PassThrough } from 'stream'
import axios from 'axios'
import { MAX_BLOB_BYTES } from '@frank/wallet/message-item-plugins/blob/codec'
import {
  DEFAULT_GROK_IMAGE_MODEL,
  DEFAULT_GROK_MODEL,
  DEFAULT_XAI_ENDPOINT,
  GrokClient,
  MAX_IMAGE_RESPONSE_BYTES,
  detectImageMimeType,
} from './grok-client'

jest.mock('axios')
const mockedAxios = axios as unknown as jest.Mock & { post: jest.Mock }

function sseStream(events: string[]): PassThrough {
  const stream = new PassThrough()
  process.nextTick(() => {
    for (const ev of events) {
      stream.write(`data: ${ev}\n\n`)
    }
    stream.write('data: [DONE]\n\n')
    stream.end()
  })
  return stream
}

describe('GrokClient', () => {
  beforeEach(() => {
    mockedAxios.mockReset()
    mockedAxios.post = jest.fn()
  })

  it('streams chat completions against the default xAI endpoint without DashScope-only fields', async () => {
    mockedAxios.mockResolvedValueOnce({
      data: sseStream([
        JSON.stringify({
          id: 'chatcmpl-1',
          choices: [{ index: 0, delta: { content: 'Hello ' } }],
        }),
        JSON.stringify({
          id: 'chatcmpl-1',
          choices: [
            { index: 0, delta: { content: 'world!' }, finish_reason: 'stop' },
          ],
        }),
      ]),
    })

    const client = new GrokClient({ apiKey: 'xai-secret-key' })
    const result = await client.chat([{ role: 'user', content: 'Hi' }])

    expect(result).toEqual({ content: 'Hello world!', reasoning: '' })
    expect(mockedAxios).toHaveBeenCalledTimes(1)
    const req = mockedAxios.mock.calls[0][0]
    expect(req.url).toBe(`${DEFAULT_XAI_ENDPOINT}/chat/completions`)
    expect(req.headers.Authorization).toBe('Bearer xai-secret-key')
    expect(req.data.model).toBe(DEFAULT_GROK_MODEL)
    expect(req.data.stream).toBe(true)
    expect(req.data.enable_thinking).toBeUndefined()
    expect(req.data.search_parameters).toBeUndefined()
  })

  it('sends search_parameters when enableSearch is true and falls back cleanly on HTTP 400', async () => {
    mockedAxios
      .mockRejectedValueOnce({ response: { status: 400 } })
      .mockResolvedValueOnce({
        data: sseStream([
          JSON.stringify({
            id: 'chatcmpl-2',
            choices: [
              {
                index: 0,
                delta: { content: 'Fallback answer' },
                finish_reason: 'stop',
              },
            ],
          }),
        ]),
      })

    const client = new GrokClient({ apiKey: 'xai-key' })
    const result = await client.chat(
      [{ role: 'user', content: 'Latest Lotus news' }],
      { enableSearch: true },
    )

    expect(result).toEqual({
      content: 'Fallback answer',
      reasoning: '',
      searchFallback: true,
    })
    expect(mockedAxios).toHaveBeenCalledTimes(2)
    expect(mockedAxios.mock.calls[0][0].data.search_parameters).toEqual({
      mode: 'on',
    })
    expect(mockedAxios.mock.calls[1][0].data.search_parameters).toBeUndefined()
  })

  it('assembles streaming tool_calls from xAI deltas', async () => {
    mockedAxios.mockResolvedValueOnce({
      data: sseStream([
        JSON.stringify({
          id: 'chatcmpl-3',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'lotus_network_summary', arguments: '' },
                  },
                ],
              },
            },
          ],
        }),
        JSON.stringify({
          id: 'chatcmpl-3',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [{ index: 0, function: { arguments: '{}' } }],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
      ]),
    })

    const client = new GrokClient({ apiKey: 'xai-key' })
    const result = await client.chat([{ role: 'user', content: 'status?' }])
    expect(result.toolCalls).toEqual([
      {
        id: 'call_1',
        type: 'function',
        function: { name: 'lotus_network_summary', arguments: '{}' },
      },
    ])
  })

  it('generates an image via POST /v1/images/generations and detects JPEG/PNG/WebP MIME types', async () => {
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        data: [
          {
            b64_json: jpegBytes.toString('base64'),
            revised_prompt: 'A glowing lotus flower at sunset',
          },
        ],
      },
    })

    const client = new GrokClient({ apiKey: 'xai-key' })
    const result = await client.generateImage('lotus flower')

    expect(mockedAxios.post).toHaveBeenCalledWith(
      `${DEFAULT_XAI_ENDPOINT}/images/generations`,
      {
        model: DEFAULT_GROK_IMAGE_MODEL,
        prompt: 'lotus flower',
        n: 1,
        response_format: 'b64_json',
      },
      expect.objectContaining({
        headers: {
          'Authorization': 'Bearer xai-key',
          'Content-Type': 'application/json',
        },
        maxContentLength: MAX_IMAGE_RESPONSE_BYTES,
        maxBodyLength: MAX_IMAGE_RESPONSE_BYTES,
      }),
    )
    expect(result.mimeType).toBe('image/jpeg')
    expect(result.filename).toBe('grok-imagine.jpg')
    expect(result.revisedPrompt).toBe('A glowing lotus flower at sunset')
    expect(Buffer.from(result.data)).toEqual(jpegBytes)
  })

  it('rejects oversized, missing, or invalid image generation payloads', async () => {
    const client = new GrokClient({ apiKey: 'xai-key' })

    mockedAxios.post.mockResolvedValueOnce({ data: { data: [] } })
    await expect(client.generateImage('empty')).rejects.toThrow(/no image data/)

    mockedAxios.post.mockResolvedValueOnce({
      data: { data: [{ b64_json: '!!!not-base64!!!' }] },
    })
    await expect(client.generateImage('bad')).rejects.toThrow(/invalid base64/)

    const huge = Buffer.alloc(MAX_BLOB_BYTES + 1, 0xab)
    mockedAxios.post.mockResolvedValueOnce({
      data: { data: [{ b64_json: huge.toString('base64') }] },
    })
    await expect(client.generateImage('huge')).rejects.toThrow(
      /exceeds Rapture attachment limit/,
    )
  })

  it('detects PNG, JPEG, and WebP magic bytes and rejects unrecognized formats', () => {
    expect(
      detectImageMimeType(
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      ),
    ).toEqual({ mimeType: 'image/png', ext: 'png' })
    expect(detectImageMimeType(new Uint8Array([0xff, 0xd8, 0xff]))).toEqual({
      mimeType: 'image/jpeg',
      ext: 'jpg',
    })
    expect(
      detectImageMimeType(Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary')),
    ).toEqual({ mimeType: 'image/webp', ext: 'webp' })

    // Corrupted/truncated PNG signature (bytes 4-7 wrong) must be rejected
    expect(() =>
      detectImageMimeType(
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x00, 0x00]),
      ),
    ).toThrow(/unrecognized image format/)

    // Arbitrary non-image bytes (e.g. HTML/SVG/text) must be rejected
    expect(() =>
      detectImageMimeType(Buffer.from('<svg></svg>', 'utf8')),
    ).toThrow(/unrecognized image format/)
  })

  it('sanitizes AxiosError on generateImage so API keys and headers never leak', async () => {
    const secretKey = 'xai-super-secret-do-not-leak'
    const axiosErr = Object.assign(
      new Error(`Request failed with Authorization Bearer ${secretKey}`),
      {
        isAxiosError: true,
        response: { status: 502, data: { error: `bad key ${secretKey}` } },
        config: {
          headers: { Authorization: `Bearer ${secretKey}` },
        },
      },
    )
    mockedAxios.post.mockRejectedValueOnce(axiosErr)

    const client = new GrokClient({ apiKey: secretKey })
    let caught: unknown
    try {
      await client.generateImage('a cat')
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toBe(
      'Grok image generation failed with HTTP 502',
    )
    expect(JSON.stringify(caught)).not.toContain(secretKey)
    expect((caught as { config?: unknown }).config).toBeUndefined()
  })
})
