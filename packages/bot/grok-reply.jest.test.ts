import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_GROK_IMAGE_MODEL,
  DEFAULT_GROK_MODEL,
  DEFAULT_XAI_ENDPOINT,
} from './grok-client'
import {
  createGrokReplyGenerator,
  grokBotConfigFromEnv,
  resolveXaiApiKey,
} from './grok-reply'
import { isGrokConfigured, selectedBotIds } from './targets/all-bots'
import { applyHostedApiKeys, hostedBotOptions } from './targets/hosted-all-bots'

describe('grokBotConfigFromEnv & key loading', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'grok-reply-test-'))
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('defaults endpoint, chat model, and image model when XAI_API_KEY is provided', () => {
    const cfg = grokBotConfigFromEnv({ XAI_API_KEY: 'xai-test-key' })
    expect(cfg.mode).toBe('live')
    expect(cfg.apiKey).toBe('xai-test-key')
    expect(cfg.endpoint).toBe(DEFAULT_XAI_ENDPOINT)
    expect(cfg.model).toBe(DEFAULT_GROK_MODEL)
    expect(cfg.imageModel).toBe(DEFAULT_GROK_IMAGE_MODEL)
  })

  it('loads key from RAPTURE_XAI_API_KEY_FILE and rejects providing both sources', () => {
    const secretFile = join(tmpDir, 'xai.key')
    writeFileSync(secretFile, 'xai-mounted-key\n', { mode: 0o600 })

    expect(resolveXaiApiKey({ RAPTURE_XAI_API_KEY_FILE: secretFile })).toBe(
      'xai-mounted-key',
    )
    expect(() =>
      resolveXaiApiKey({
        XAI_API_KEY: 'xai-inline',
        RAPTURE_XAI_API_KEY_FILE: secretFile,
      }),
    ).toThrow(/Provide exactly one xAI API key source/)
  })

  it('requires an API key in live mode and supports offline stub mode', async () => {
    expect(() => grokBotConfigFromEnv({})).toThrow(/XAI_API_KEY/)

    const stubCfg = grokBotConfigFromEnv({ GROK_BOT_MODE: 'stub' })
    const gen = createGrokReplyGenerator(stubCfg)
    expect(gen.mode).toBe('stub')
    expect(gen.describe()).not.toContain('xai-')

    const reply = await gen.reply([{ role: 'user', content: 'hello' }])
    expect(reply.content).toContain('[STUB')
    const img = await gen.imagine('a sunset')
    expect(img.mimeType).toBe('image/png')
    expect(img.data.length).toBeGreaterThan(20)
  })
})

describe('all-bots and hosted-all-bots optional @grok wiring', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'grok-hosted-test-'))
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('leaves @grok disabled by default when no xAI key is configured', () => {
    expect(isGrokConfigured({})).toBe(false)
    expect(isGrokConfigured({ XAI_API_KEY: 'xai-123' })).toBe(true)
    expect(isGrokConfigured({ RAPTURE_XAI_API_KEY_FILE: '/secrets/xai' })).toBe(
      true,
    )
    expect(isGrokConfigured({ GROK_BOT_MODE: 'stub' })).toBe(true)

    expect(selectedBotIds(undefined, { includeGrok: false })).not.toContain(
      'grok',
    )
    expect(selectedBotIds(undefined, { includeGrok: true })).toContain('grok')
    expect(selectedBotIds('qwen,grok')).toEqual(['qwen', 'grok'])
  })

  it('hostedBotOptions keeps xaiKey absent when unconfigured and loads RAPTURE_XAI_API_KEY_FILE when set', () => {
    const walletFile = join(tmpDir, 'wallet.json')
    writeFileSync(
      walletFile,
      JSON.stringify({ privateKey: '0x' + '11'.repeat(32) }),
    )
    const xaiKeyFile = join(tmpDir, 'xai.key')
    writeFileSync(xaiKeyFile, 'xai-secret-from-file\n')

    const baseEnv: NodeJS.ProcessEnv = {
      RAPTURE_FULL_BOTS: '1',
      MONAD_RPC_CHAIN: 'monad-testnet',
      E2E_DEMO_RELAY_URL: 'https://relay.rapture.im',
      BOT_STATE_DIR: '/data',
      QWEN_API_KEY: 'qwen-secret',
      QWEN_OPENAI_COMPATIBLE_ENDPOINT: 'https://dashscope.example.com/v1',
      MONAD_TESTNET_HTTP_RPC_URL: 'https://rpc.example.com',
      E2E_DEMO_MAIN_WALLET_JSON: walletFile,
    }

    // hostedBotOptions checks accessSync('/data', W_OK); skip if /data doesn't exist locally
    const fs = jest.requireActual('node:fs')
    const spy = jest.spyOn(fs, 'accessSync').mockImplementation(() => undefined)
    try {
      const withoutGrok = hostedBotOptions(baseEnv)
      expect(withoutGrok.xaiKey).toBeUndefined()

      const withGrokFileEnv: NodeJS.ProcessEnv = {
        ...baseEnv,
        RAPTURE_XAI_API_KEY_FILE: xaiKeyFile,
      }
      const withGrokFile = hostedBotOptions(withGrokFileEnv)
      expect(withGrokFile.xaiKey).toBe('xai-secret-from-file')

      // Applying hosted API keys must clear RAPTURE_XAI_API_KEY_FILE so grokBotConfigFromEnv succeeds
      applyHostedApiKeys(withGrokFileEnv, {
        qwenKey: withGrokFile.qwenKey,
        xaiKey: withGrokFile.xaiKey,
      })
      expect(withGrokFileEnv.RAPTURE_XAI_API_KEY_FILE).toBeUndefined()
      expect(withGrokFileEnv.XAI_API_KEY).toBe('xai-secret-from-file')
      const grokCfg = grokBotConfigFromEnv(withGrokFileEnv)
      expect(grokCfg.apiKey).toBe('xai-secret-from-file')
      expect(grokCfg.mode).toBe('live')

      expect(() =>
        hostedBotOptions({
          ...baseEnv,
          XAI_API_KEY: 'xai-inline',
          RAPTURE_XAI_API_KEY_FILE: xaiKeyFile,
        }),
      ).toThrow(/Provide exactly one xAI API key source/)
    } finally {
      spy.mockRestore()
    }
  })
})
