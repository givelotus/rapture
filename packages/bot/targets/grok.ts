import { join } from 'path'
import { FrankBotHost } from '@frank/bot-framework'
import { GrokBot } from '../src/bots/grok-bot'

async function main() {
  const stateDir =
    process.env.GROK_BOT_STATE_DIR ??
    process.env.BOT_STATE_DIR ??
    join(process.env.HOME ?? '/tmp', '.frank-bots')

  const host = new FrankBotHost({
    stateDir,
    relayBaseUrl: process.env.E2E_DEMO_RELAY_URL,
    rpcUrl: process.env.MONAD_TESTNET_HTTP_RPC_URL ?? process.env.MONAD_RPC_URL,
  })

  await host.register(new GrokBot())
  await host.start()
  console.log(
    '[grok-target] Grok Bot running with Canonical Directory publication',
  )

  const shutdown = async () => {
    console.log('[grok-target] Shutting down gracefully...')
    try {
      await host.stop()
      process.exit(0)
    } catch (error) {
      console.error(
        '[grok-target] Shutdown failed; preserve retained state:',
        error,
      )
      process.exit(1)
    }
  }

  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

if (require.main === module) {
  main().catch(err => {
    console.error('[grok-target] Fatal error:', err)
    process.exit(1)
  })
}
