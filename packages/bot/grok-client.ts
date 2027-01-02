/**
 * Minimal client for xAI's OpenAI-compatible chat-completions and image-generation endpoints.
 *
 * Reuses `streamOpenAiSseCompletion` from `qwen-client.ts` for SSE streaming chat completions
 * (including tool calls and HTTP 400 web-search fallback) and adds `generateImage()` via
 * `POST /v1/images/generations` (`grok-2-image` by default).
 */
import axios from 'axios'
import { MAX_BLOB_BYTES } from '@frank/wallet/message-item-plugins/blob/codec'
import {
  isHttpBadRequest,
  streamOpenAiSseCompletion,
  type QwenChatMessage,
  type QwenChatOptions,
  type QwenChatResult,
  type QwenToolDefinition,
} from './qwen-client'

export const DEFAULT_XAI_ENDPOINT = 'https://api.x.ai/v1'
export const DEFAULT_GROK_MODEL = 'grok-3'
export const DEFAULT_GROK_IMAGE_MODEL = 'grok-2-image'
export const DEFAULT_IMAGE_TIMEOUT_MS = 60_000
/** Upper bound on JSON response bytes for a single base64-encoded image within `MAX_BLOB_BYTES`. */
export const MAX_IMAGE_RESPONSE_BYTES =
  Math.ceil((MAX_BLOB_BYTES * 4) / 3) + 64 * 1024

export interface GrokImageResult {
  data: Uint8Array
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
  filename: string
  revisedPrompt?: string
}

export interface GrokClientOptions {
  apiKey: string
  /** Defaults to `https://api.x.ai/v1` (no trailing slash). */
  endpoint?: string
  /** Chat model ID. Defaults to `grok-3`. */
  model?: string
  /** Image generation model ID. Defaults to `grok-2-image`. */
  imageModel?: string
  /** Limit for one whole chat call, in milliseconds. Unset: no limit. */
  timeoutMs?: number
  /** Limit for one image generation call, in milliseconds. Defaults to 60_000. */
  imageTimeoutMs?: number
  /** Sampling temperature. Defaults to 0.7. */
  temperature?: number
  /** Nucleus sampling top_p. Defaults to 0.9. */
  topP?: number
}

interface XaiImageResponse {
  data?: Array<{
    b64_json?: string
    url?: string
    revised_prompt?: string
  }>
}

export function detectImageMimeType(bytes: Uint8Array): {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
  ext: string
} {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: 'png' }
  }
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return { mimeType: 'image/jpeg', ext: 'jpg' }
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mimeType: 'image/webp', ext: 'webp' }
  }
  throw new Error('Grok image generation returned unrecognized image format')
}

export class GrokClient {
  private readonly apiKey: string
  private readonly endpoint: string
  private readonly model: string
  private readonly imageModel: string
  private readonly timeoutMs: number
  private readonly imageTimeoutMs: number
  private readonly temperature: number
  private readonly topP: number

  constructor(options: GrokClientOptions) {
    this.apiKey = options.apiKey
    this.endpoint = (options.endpoint ?? DEFAULT_XAI_ENDPOINT).replace(
      /\/+$/,
      '',
    )
    this.model = options.model ?? DEFAULT_GROK_MODEL
    this.imageModel = options.imageModel ?? DEFAULT_GROK_IMAGE_MODEL
    this.timeoutMs = options.timeoutMs ?? 0
    this.imageTimeoutMs = options.imageTimeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS
    this.temperature = options.temperature ?? 0.7
    this.topP = options.topP ?? 0.9
  }

  async chat(
    messages: QwenChatMessage[],
    options: QwenChatOptions = {},
  ): Promise<QwenChatResult> {
    const controller = new AbortController()
    let stream:
      | (NodeJS.ReadableStream & { destroy?: (error?: Error) => void })
      | undefined
    let end: (error: Error) => void = () => undefined
    const ended = new Promise<never>((_, reject) => {
      end = error => {
        reject(error)
        controller.abort()
        stream?.destroy?.(error)
      }
    })
    ended.catch(() => undefined)
    const timer =
      this.timeoutMs > 0
        ? setTimeout(
            () =>
              end(
                new Error(
                  `Grok model call timed out after ${this.timeoutMs} ms`,
                ),
              ),
            this.timeoutMs,
          )
        : undefined
    const aborted = () => end(new Error('Grok model call aborted'))
    if (options.signal?.aborted) aborted()
    else options.signal?.addEventListener('abort', aborted, { once: true })

    const runStream = (enableSearch: boolean) => {
      const requestData: Record<string, unknown> = {
        model: this.model,
        messages,
        stream: true,
        temperature: this.temperature,
        top_p: this.topP,
      }
      if (enableSearch) {
        requestData.search_parameters = { mode: 'on' }
      }
      if (options.tools && options.tools.length > 0) {
        requestData.tools = options.tools as QwenToolDefinition[]
      }
      return streamOpenAiSseCompletion({
        endpoint: this.endpoint,
        apiKey: this.apiKey,
        requestData,
        signal: controller.signal,
        opened: opened => {
          stream = opened
          if (controller.signal.aborted) stream.destroy?.()
        },
        providerLabel: 'Grok',
      })
    }

    try {
      return await Promise.race([
        ended,
        (async () => {
          try {
            return await runStream(Boolean(options.enableSearch))
          } catch (error) {
            if (
              options.enableSearch &&
              !controller.signal.aborted &&
              isHttpBadRequest(error)
            ) {
              const fallbackResult = await runStream(false)
              return { ...fallbackResult, searchFallback: true }
            }
            throw error
          }
        })(),
      ])
    } finally {
      if (timer) clearTimeout(timer)
      options.signal?.removeEventListener('abort', aborted)
    }
  }

  async generateImage(
    prompt: string,
    options?: { signal?: AbortSignal },
  ): Promise<GrokImageResult> {
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    if (options?.signal?.aborted) controller.abort()
    else options?.signal?.addEventListener('abort', onAbort, { once: true })
    let timedOut = false
    const timer =
      this.imageTimeoutMs > 0
        ? setTimeout(() => {
            timedOut = true
            controller.abort()
          }, this.imageTimeoutMs)
        : undefined
    timer?.unref?.()

    try {
      let response: { data?: XaiImageResponse }
      try {
        response = await axios.post<XaiImageResponse>(
          `${this.endpoint}/images/generations`,
          {
            model: this.imageModel,
            prompt,
            n: 1,
            response_format: 'b64_json',
          },
          {
            headers: {
              'Authorization': `Bearer ${this.apiKey}`,
              'Content-Type': 'application/json',
            },
            maxContentLength: MAX_IMAGE_RESPONSE_BYTES,
            maxBodyLength: MAX_IMAGE_RESPONSE_BYTES,
            signal: controller.signal,
          },
        )
      } catch (error) {
        if (timedOut) {
          throw new Error(
            `Grok image generation timed out after ${this.imageTimeoutMs} ms`,
          )
        }
        if (options?.signal?.aborted) {
          throw new Error('Grok image generation aborted')
        }
        const status =
          error && typeof error === 'object'
            ? ((error as { response?: { status?: unknown } }).response
                ?.status ?? (error as { status?: unknown }).status)
            : undefined
        if (typeof status === 'number') {
          throw new Error(`Grok image generation failed with HTTP ${status}`)
        }
        const code =
          error && typeof error === 'object'
            ? (error as { code?: unknown }).code
            : undefined
        if (typeof code === 'string' && code.length > 0) {
          throw new Error(`Grok image generation request failed (${code})`)
        }
        throw new Error('Grok image generation request failed')
      }

      const first = response.data?.data?.[0]
      if (
        !first ||
        typeof first.b64_json !== 'string' ||
        !first.b64_json.trim()
      ) {
        throw new Error('Grok image generation returned no image data')
      }
      const normalized = first.b64_json.replace(/\s+/g, '')
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
        throw new Error('Grok image generation returned invalid base64 data')
      }
      const bytes = Uint8Array.from(Buffer.from(normalized, 'base64'))
      if (bytes.length === 0) {
        throw new Error('Grok image generation returned empty image bytes')
      }
      if (bytes.length > MAX_BLOB_BYTES) {
        throw new Error(
          `Generated image (${bytes.length} bytes) exceeds Rapture attachment limit (${MAX_BLOB_BYTES} bytes)`,
        )
      }
      const { mimeType, ext } = detectImageMimeType(bytes)
      return {
        data: bytes,
        mimeType,
        filename: `grok-imagine.${ext}`,
        ...(typeof first.revised_prompt === 'string' &&
        first.revised_prompt.trim()
          ? { revisedPrompt: first.revised_prompt.trim() }
          : {}),
      }
    } finally {
      if (timer) clearTimeout(timer)
      options?.signal?.removeEventListener('abort', onAbort)
    }
  }
}
