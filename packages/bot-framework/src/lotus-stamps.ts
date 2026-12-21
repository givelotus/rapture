/**
 * Host-level Lotus v7 DM stamp support for Frank bots.
 *
 * Re-exports the shared bot-agnostic runtime from `@frank/wallet/lotus/relay-stamp-runtime`
 * and provides bot-state proof persistence helpers (`storeBotLotusStampProof`,
 * `claimStoredBotLotusStamps`).
 */
import type { ReceivedPayment } from '@frank/wallet/chain'
import type { StampPaymentInfo } from '@frank/wallet/chain/active-chain'
import {
  claimIncomingLotusStamps,
  isLotusPaymentNetwork,
  openRelayLotusRuntime,
  type LotusPaymentNetwork,
  type RelayLotusRuntime,
} from '@frank/wallet/lotus/relay-stamp-runtime'
import type { LotusWallet } from '@frank/wallet/lotus/wallet'
import type { BotStateStore } from './types'

export {
  claimIncomingLotusStamps,
  deriveLotusTreasuryRoot,
  discoverRelayLotusPaymentConfig,
  discoverRelayLotusPaymentStatus,
  fileLotusWalletStore,
  isLotusPaymentNetwork,
  mergeLotusMessagePayment,
  openLotusTreasuryRuntime,
  openRelayLotusRuntime,
  parseConfiguredLotusPaymentNetwork,
  type DiscoveredLotusPaymentConfig,
  type LotusDiscoveryResult,
  type LotusPaymentNetwork,
  type LotusTreasuryRuntime,
  type RelayLotusRuntime,
} from '@frank/wallet/lotus/relay-stamp-runtime'

export type BotLotusPaymentNetwork = LotusPaymentNetwork
export type BotLotusRuntime = RelayLotusRuntime

/** Default reply stamp ceiling in Lotus atoms (0.01 XPI) when Lotus stamps are active. */
export const LOTUS_DEFAULT_REPLY_STAMP_ATOMS = 10_000n

export const isBotLotusPaymentNetwork = isLotusPaymentNetwork
export const openBotLotusRuntime = openRelayLotusRuntime
export const claimBotIncomingLotusStamps = claimIncomingLotusStamps

type StoredStampPayment = Pick<
  StampPaymentInfo,
  'network' | 'txHash' | 'vout' | 'destinationAddress' | 'childIndex'
> & { valueWei: string }

interface StoredLotusStampProof {
  stampSharedPoint: string
  stampPayments: readonly StoredStampPayment[]
}

const lotusStampProofKey = (digest: string) =>
  `lotus-stamp-proof:${digest.replace(/^0x/i, '').toLowerCase()}`

/** Keep the same wallet derivation inputs used at initial receipt so an owed payment can be
 * verified again after a restart or when its original wallet becomes active. */
export async function storeBotLotusStampProof(
  state: BotStateStore,
  digest: string,
  stampSharedPoint: string | undefined,
  payments: readonly StampPaymentInfo[],
): Promise<void> {
  if (!stampSharedPoint) return
  const stampPayments = payments
    .filter(
      p =>
        p.network &&
        isLotusPaymentNetwork(p.network) &&
        p.childIndex !== undefined &&
        p.valueWei > 0n,
    )
    .map(
      ({
        network,
        txHash,
        vout,
        destinationAddress,
        childIndex,
        valueWei,
      }) => ({
        network,
        txHash,
        vout,
        destinationAddress,
        childIndex,
        valueWei: valueWei.toString(),
      }),
    )
  if (stampPayments.length)
    await state.put(
      lotusStampProofKey(digest),
      JSON.stringify({ stampSharedPoint, stampPayments }),
    )
}

export async function claimStoredBotLotusStamps(
  state: BotStateStore,
  lotusWallet: LotusWallet,
  digest: string,
): Promise<readonly ReceivedPayment[]> {
  const raw = await state.get(lotusStampProofKey(digest))
  if (!raw) return []
  const proof = JSON.parse(raw) as StoredLotusStampProof
  return claimIncomingLotusStamps({
    lotusWallet,
    digest,
    stampSharedPoint: proof.stampSharedPoint,
    stampPayments: proof.stampPayments.map(p => ({
      ...p,
      valueWei: BigInt(p.valueWei),
    })),
  })
}
