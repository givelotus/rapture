import { join } from 'node:path'
import type { DirectMessageLotusWallets } from '@frank/wallet/chain/active-chain'
import { lotusStampKeyDeriverOf } from '@frank/wallet/chain/evm-chain'
import {
  discoverRelayLotusPaymentStatus,
  isLotusPaymentNetwork,
  openRelayLotusRuntime,
  type RelayLotusRuntime,
} from '@frank/wallet/lotus/relay-stamp-runtime'
import type { GatewayHostConfig } from './gateway-config'
import { openGatewayWallet } from './gateway-wallet'
import { openGatewayDirectory } from './gateway-directory'
import { startGatewayProfilePublication } from './gateway-profile'
import { createJournaledMailHost } from './journaled-mail-host'

/** Opens only an explicitly admitted testnet wallet and its matching mail journal. */
export async function startMailGateway(
  config: GatewayHostConfig,
): Promise<{ close(): Promise<void> }> {
  const clearSmtpCredentials = () => {
    config.nativeSmtp?.tlsKey.fill(0)
    config.nativeSmtp?.tlsCert.fill(0)
  }
  let opened: Awaited<ReturnType<typeof openGatewayWallet>>
  try {
    opened = await openGatewayWallet({
      rootFile: config.rootFile,
      chain: config.chain,
      expectedIdentityAddress: config.expectedIdentityAddress,
    })
  } catch (error) {
    clearSmtpCredentials()
    throw error
  }
  let lotusRuntime: RelayLotusRuntime | undefined
  let host: ReturnType<typeof createJournaledMailHost> | undefined
  let directory: Awaited<ReturnType<typeof openGatewayDirectory>> | undefined
  let profilePublication:
    ReturnType<typeof startGatewayProfilePublication> | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let activePass: Promise<void> | undefined
  let activeAutoReplyPass: Promise<void> | undefined
  let closed = false
  try {
    const lotusDiscovery = await discoverRelayLotusPaymentStatus({
      relayBaseUrl: config.relayBaseUrl,
      configured: config.paymentNetwork,
    })
    if (
      !lotusDiscovery.ok &&
      config.paymentNetwork &&
      isLotusPaymentNetwork(config.paymentNetwork)
    ) {
      throw new Error(
        `Failed to discover Lotus payment configuration for ${config.paymentNetwork} from ${config.relayBaseUrl}`,
      )
    }
    if (lotusDiscovery.ok && lotusDiscovery.config) {
      const deriveStampKey = lotusStampKeyDeriverOf(opened.wallet)
      if (!deriveStampKey) {
        throw new Error(
          `Mail gateway cannot open ${lotusDiscovery.config.network} without a custody LotusStampKeyDeriver`,
        )
      }
      if (typeof config.chain.walletStorageLocation !== 'string') {
        throw new Error(
          'Mail gateway Lotus runtime requires a durable walletStorageLocation',
        )
      }
      const lotusRoot = opened.lotusRoot()
      try {
        lotusRuntime = await openRelayLotusRuntime({
          network: lotusDiscovery.config.network,
          checkpoint: lotusDiscovery.config.checkpoint,
          relayBaseUrl: config.relayBaseUrl,
          storeDir: join(config.chain.walletStorageLocation, 'lotus'),
          bitcoinRoot: lotusRoot,
          deriveStampKey,
        })
      } finally {
        lotusRoot.fill(0)
      }
    }
    const lotusStampPayerForNetwork:
      DirectMessageLotusWallets['lotusStampPayerForNetwork'] | undefined =
      lotusRuntime
        ? async network =>
            lotusRuntime?.payer.chainIdentifier === network
              ? lotusRuntime.payer
              : undefined
        : undefined
    const mailboxSalt = opened.replyAliasSalt()
    try {
      host = createJournaledMailHost({
        chain: opened.chain,
        wallet: opened.wallet,
        journalFile: config.journalFile,
        blobDirectory: config.blobDirectory,
        journalMode: config.journalMode,
        gatewayDomain: config.gatewayDomain,
        mailboxSalt,
        resendApiKey: config.resendApiKey,
        resendWebhookSecret: config.resendWebhookSecret,
        resendRawOrigins: config.resendRawOrigins,
        inboundStampValue: config.inboundStampValue,
        webhookHost: config.webhookHost,
        webhookPort: config.webhookPort,
        relayBaseUrl: config.relayBaseUrl,
        ...(lotusRuntime
          ? {
              lotusStampPayer: lotusRuntime.payer,
              lotusStampPayerForNetwork,
              lotusWallet: lotusRuntime.wallet,
            }
          : {}),
        ...(config.frankAppUrl ? { frankAppUrl: config.frankAppUrl } : {}),
        ...(config.stripeWebhookSecret
          ? { stripeWebhookSecret: config.stripeWebhookSecret }
          : {}),
        ...(config.stripePaymentLinkTier1
          ? { stripePaymentLinkTier1: config.stripePaymentLinkTier1 }
          : {}),
        ...(config.stripePaymentLinkTier2
          ? { stripePaymentLinkTier2: config.stripePaymentLinkTier2 }
          : {}),
        ...(config.stripePaymentLinkTier3
          ? { stripePaymentLinkTier3: config.stripePaymentLinkTier3 }
          : {}),
        ...(config.operatorAccountAddress
          ? { operatorAccountAddress: config.operatorAccountAddress }
          : {}),
        ...(config.operatorForwardEmail
          ? { operatorForwardEmail: config.operatorForwardEmail }
          : {}),
        nativeSmtp: config.nativeSmtp,
      })
    } finally {
      mailboxSalt.fill(0)
    }
    directory = await openGatewayDirectory({
      wallet: opened.wallet,
      relayBaseUrl: config.relayBaseUrl,
      storageDirectory: config.directoryStorage,
    })
    profilePublication = startGatewayProfilePublication({
      identity: opened.wallet.identity,
      relayBaseUrl: config.relayBaseUrl,
      chainIdentifier: opened.wallet.chainIdentifier,
      gatewayDomain: config.gatewayDomain,
      ...(config.gatewayBrandName
        ? { gatewayBrandName: config.gatewayBrandName }
        : {}),
    })
    await host.runtime.runOnce()
    await host.webhook.start()
    if (config.nativeSmtp)
      await host.smtp!.start(config.nativeSmtp.port, config.nativeSmtp.host)
    timer = setInterval(() => {
      if (closed) return
      // Challenge delivery is optional notification work, independent of wallet
      // recovery/readiness. An unknown SMTP acceptance remains fenced in its
      // own journal and must neither crash ingress nor stop financial recovery.
      if (!activeAutoReplyPass) {
        activeAutoReplyPass = host!.inbound
          .sendPendingHeldAutoReplies()
          .catch(() => {
            process.stderr.write(
              'Held auto-reply dispatch has unresolved failures; reconcile challenge attempts\n',
            )
          })
          .finally(() => {
            activeAutoReplyPass = undefined
          })
      }
      if (activePass) return
      activePass = host!.runtime
        .runOnce()
        .then(
          () => {
            if (!closed) {
              host!.webhook.setReady(true)
              host!.smtp?.setReady(true)
            }
          },
          error => {
            host!.webhook.setReady(false)
            host!.smtp?.setReady(false)
            process.stderr.write(
              `Mail recovery pass failed: ${error instanceof Error ? error.message : 'unknown error'}\n`,
            )
          },
        )
        .finally(() => {
          activePass = undefined
        })
    }, config.pollIntervalMs)
    return {
      async close() {
        if (closed) return
        closed = true
        if (timer) clearInterval(timer)
        host!.webhook.setReady(false)
        host!.smtp?.setReady(false)
        await Promise.all([
          profilePublication!.close(),
          activePass,
          activeAutoReplyPass,
        ])
        try {
          await host!.close()
        } finally {
          try {
            await directory!.close()
          } finally {
            try {
              await lotusRuntime?.close()
            } finally {
              try {
                await opened.close()
              } finally {
                clearSmtpCredentials()
              }
            }
          }
        }
      },
    }
  } catch (error) {
    if (timer) clearInterval(timer)
    await profilePublication?.close()
    try {
      await host?.close()
    } finally {
      try {
        await directory?.close()
      } finally {
        try {
          await lotusRuntime?.close()
        } finally {
          try {
            await opened.close()
          } finally {
            clearSmtpCredentials()
          }
        }
      }
    }
    throw error
  }
}
