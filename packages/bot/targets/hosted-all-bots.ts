import {
  accessSync,
  constants,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute } from 'node:path'
import { parseConfiguredLotusPaymentNetwork } from '@frank/bot-framework'
import { getChainRegistryEntry } from '@frank/wallet/chain/chains-registry'
import { runAllBots } from './all-bots'

const chainIdentifier = 'monad-testnet'
const relayBaseUrl = 'https://relay.rapture.im'
const readinessFile = '/tmp/rapture-full-bots.ready'

function httpsUrl(value: string | undefined, name: string): string {
  if (!value || !URL.canParse(value)) {
    throw new Error(`Set ${name} to one HTTPS URL without query parameters`)
  }
  const parsed = new URL(value)
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    value.includes('?') ||
    value.includes(',')
  ) {
    throw new Error(`Set ${name} to one HTTPS URL without query parameters`)
  }
  return parsed.href
}

function readMountedSecret(path: string | undefined, name: string): string {
  try {
    if (!path || !isAbsolute(path)) throw new Error()
    const stat = statSync(path)
    if (!stat.isFile() || stat.size > 4096) throw new Error()
    return readFileSync(path, 'utf8')
  } catch {
    throw new Error(`${name} must point to a readable mounted secret`)
  }
}

export function hostedBotOptions(env: NodeJS.ProcessEnv) {
  if (env.RAPTURE_FULL_BOTS !== '1') {
    throw new Error('Hosted startup requires RAPTURE_FULL_BOTS=1')
  }
  if (
    env.MONAD_RPC_CHAIN !== chainIdentifier ||
    (env.MONAD_NETWORK_ID && env.MONAD_NETWORK_ID !== chainIdentifier)
  ) {
    throw new Error('Hosted startup requires MONAD_RPC_CHAIN=monad-testnet')
  }
  if (env.E2E_DEMO_RELAY_URL !== relayBaseUrl) {
    throw new Error(
      'Hosted startup requires E2E_DEMO_RELAY_URL=https://relay.rapture.im',
    )
  }
  if (
    env.FRANK_BOTS ||
    env.E2E_DEMO_MAIN_WALLET_PRIVATE_KEY ||
    env.FRANK_DEMO_FAUCET_WALLET_JSON
  ) {
    throw new Error(
      'Hosted startup requires all bots and one mounted funding wallet',
    )
  }
  const stateDir = env.BOT_STATE_DIR
  if (stateDir !== '/data') {
    throw new Error(
      'Hosted startup requires BOT_STATE_DIR=/data on retained storage',
    )
  }
  if (env.QWEN_API_KEY && env.RAPTURE_QWEN_API_KEY_FILE) {
    throw new Error('Provide exactly one Qwen API key source')
  }
  const qwenKey = env.RAPTURE_QWEN_API_KEY_FILE
    ? readMountedSecret(
        env.RAPTURE_QWEN_API_KEY_FILE,
        'RAPTURE_QWEN_API_KEY_FILE',
      ).trim()
    : env.QWEN_API_KEY
  if (
    !qwenKey ||
    /\s/.test(qwenKey) ||
    (env.QWEN_BOT_MODE && env.QWEN_BOT_MODE !== 'live')
  ) {
    throw new Error(
      'Hosted startup requires a Qwen API key and live model mode',
    )
  }
  httpsUrl(
    env.QWEN_OPENAI_COMPATIBLE_ENDPOINT,
    'QWEN_OPENAI_COMPATIBLE_ENDPOINT',
  )
  if (env.XAI_API_KEY && env.RAPTURE_XAI_API_KEY_FILE) {
    throw new Error('Provide exactly one xAI API key source')
  }
  const xaiKey = env.RAPTURE_XAI_API_KEY_FILE
    ? readMountedSecret(
        env.RAPTURE_XAI_API_KEY_FILE,
        'RAPTURE_XAI_API_KEY_FILE',
      ).trim()
    : env.XAI_API_KEY?.trim()
  if (xaiKey !== undefined && xaiKey !== '') {
    if (
      /\s/.test(xaiKey) ||
      (env.GROK_BOT_MODE && env.GROK_BOT_MODE !== 'live')
    ) {
      throw new Error(
        'Hosted Grok requires a valid xAI API key and live model mode',
      )
    }
    if (env.XAI_OPENAI_COMPATIBLE_ENDPOINT) {
      httpsUrl(
        env.XAI_OPENAI_COMPATIBLE_ENDPOINT,
        'XAI_OPENAI_COMPATIBLE_ENDPOINT',
      )
    }
  } else if (env.RAPTURE_XAI_API_KEY_FILE) {
    throw new Error('RAPTURE_XAI_API_KEY_FILE must contain a valid xAI API key')
  }
  const rpcUrl = httpsUrl(
    env.MONAD_TESTNET_HTTP_RPC_URL,
    'MONAD_TESTNET_HTTP_RPC_URL',
  )
  try {
    accessSync(stateDir, constants.W_OK)
  } catch {
    throw new Error('Hosted BOT_STATE_DIR must be writable')
  }
  const walletPath = env.E2E_DEMO_MAIN_WALLET_JSON
  let fundingPrivateKeyHex: string
  try {
    const wallet = JSON.parse(
      readMountedSecret(walletPath, 'E2E_DEMO_MAIN_WALLET_JSON'),
    )
    fundingPrivateKeyHex = wallet.privateKey ?? wallet.privateKeyHex
    if (
      typeof fundingPrivateKeyHex !== 'string' ||
      !/^(?:0x)?[0-9a-fA-F]{64}$/.test(fundingPrivateKeyHex)
    )
      throw new Error()
  } catch {
    throw new Error(
      'E2E_DEMO_MAIN_WALLET_JSON must identify a mounted funding wallet JSON',
    )
  }
  const lotusPaymentNetwork = parseConfiguredLotusPaymentNetwork(
    env.FRANK_PAYMENT_NETWORK ?? env.LOTUS_PAYMENT_NETWORK,
  )
  return {
    stateDir,
    rpcUrl,
    relayBaseUrl,
    fundingPrivateKeyHex,
    qwenKey,
    ...(xaiKey ? { xaiKey } : {}),
    lotusPaymentNetwork,
  }
}

async function verifyHostedRoutes(rpcUrl: string) {
  const chain = getChainRegistryEntry(chainIdentifier)
  const probes = chain?.identityProbes ?? []
  const native = probes.find(
    (probe): probe is Extract<typeof probe, { expected: string }> =>
      probe.kind === 'evm-chain-id',
  )
  const checkpoint = probes.find(
    (probe): probe is Extract<typeof probe, { kind: 'block-hash' }> =>
      probe.kind === 'block-hash',
  )
  if (!native || !checkpoint)
    throw new Error('Missing hosted chain identity probes')

  async function rpc(method: string, params: unknown[]) {
    const reply = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    })
    if (!reply.ok) throw new Error('Hosted RPC probe failed')
    const body = await reply.json()
    if (body.error || body.id !== 1) throw new Error('Hosted RPC probe failed')
    return body.result
  }

  const [nativeId, block, relay] = await Promise.all([
    rpc('eth_chainId', []),
    rpc('eth_getBlockByNumber', [`0x${checkpoint.height.toString(16)}`, false]),
    fetch(`${relayBaseUrl}/api/v1/relay/info`, {
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    }),
  ])
  if (
    typeof nativeId !== 'string' ||
    BigInt(nativeId) !== BigInt(native.expected) ||
    block?.hash?.toLowerCase() !== checkpoint.expected ||
    !relay.ok ||
    (await relay.json()).network !== chainIdentifier
  ) {
    throw new Error(
      'Hosted RPC and Rapture relay must serve the registered Monad testnet',
    )
  }
}

export function applyHostedApiKeys(
  env: NodeJS.ProcessEnv,
  keys: { qwenKey: string; xaiKey?: string },
): void {
  delete env.RAPTURE_QWEN_API_KEY_FILE
  env.QWEN_API_KEY = keys.qwenKey
  if (keys.xaiKey) {
    delete env.RAPTURE_XAI_API_KEY_FILE
    env.XAI_API_KEY = keys.xaiKey
  }
}

async function main() {
  let options
  try {
    rmSync(readinessFile, { force: true })
    options = hostedBotOptions(process.env)
  } catch (error) {
    // The local validator reports variable names only.
    console.error(`[rapture-full-bots] ${(error as Error).message}`)
    process.exitCode = 1
    return
  }
  try {
    await verifyHostedRoutes(options.rpcUrl)
    const { qwenKey, xaiKey, ...hostOptions } = options
    applyHostedApiKeys(process.env, { qwenKey, xaiKey })
    await runAllBots({
      ...hostOptions,
      enableGrok: Boolean(xaiKey),
      onReady: () =>
        writeFileSync(readinessFile, 'ready\n', { flag: 'wx', mode: 0o600 }),
    })
  } catch {
    // Provider and transport exceptions may carry credentials or endpoint queries.
    console.error(
      '[rapture-full-bots] Startup failed; check chain and bot readiness',
    )
    process.exitCode = 1
  }
}

if (require.main === module) void main()
