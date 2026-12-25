/**
 * Shared on-chain `#claim=` bearer sweep and sender reclaim helpers.
 *
 * Single implementation shared by recipient onboarding (`Onboard.vue`) and
 * sender reclaim (`IdentityQrDialog.vue` / `PendingInvitesList.vue`).
 */
import {
  getChainRegistryEntry,
  loadMonadChainConfigFromEnv,
} from '@frank/wallet/chain'
import { formatBaseUnit } from '@frank/wallet/chain/base-unit'
import { chronikLotusIndexer } from '@frank/wallet/lotus/chronik'
import {
  createJsonRpcEvmClaimSweepTransport,
  parseClaimLink,
  resolveClaimChain,
  sweepClaimBearer,
  type ClaimSweepResult,
  type ParsedClaimLink,
} from '../../../packages/wallet/claim-link'
import {
  markPendingInviteStatus,
  type PendingInviteEntry,
  type PendingInviteScope,
} from '../accounts/pending-invites'
import { requireRelayOperatorCheckpoint } from '../accounts/relay-wallet-route'
import { accountStatus } from '../accounts/session'

export type ClaimSweepRunner = (
  claim: ParsedClaimLink,
) => Promise<ClaimSweepResult>

export type ReclaimPendingInviteResult =
  | {
      readonly outcome: 'reclaimed'
      readonly txid: string
      readonly sweptAmountAtomic: bigint
      readonly amountDisplay: string
      readonly chainIdentifier: string
    }
  | {
      readonly outcome: 'already_claimed'
      readonly chainIdentifier: string
    }
  | {
      readonly outcome: 'below_fee_or_dust'
      readonly chainIdentifier: string
    }

function formatSweptAmount(
  amountAtomic: bigint,
  chainIdentifier: string,
  fallbackDisplay: string,
): string {
  const entry = getChainRegistryEntry(chainIdentifier)
  if (entry && entry.nativeDecimals !== null) {
    return `${formatBaseUnit(amountAtomic, entry.nativeDecimals)} ${entry.unit}`
  }
  return fallbackDisplay
}

/**
 * Sweeps an ephemeral `#claim=` bearer address into the active identity's own
 * receive address on `claim.chainIdentifier`.
 */
export async function runDefaultOnChainClaimSweep(
  claim: ParsedClaimLink,
): Promise<ClaimSweepResult> {
  if (accountStatus.status !== 'ready') {
    throw new Error('Wallet must be activated before sweeping claim funds')
  }
  const resolvedChain = resolveClaimChain(claim.chainIdentifier)
  const relayBaseUrl = loadMonadChainConfigFromEnv()
    .relayBaseUrl.trim()
    .replace(/\/+$/, '')
  if (!relayBaseUrl) {
    throw new Error('Relay endpoint is unavailable for on-chain claim sweep')
  }

  if (resolvedChain.family === 'bitcoin') {
    const { openUtxoWallet } = await import('../accounts/utxo-wallets')
    const { wallet } = await openUtxoWallet(resolvedChain.chainIdentifier)
    const recipientAddress = (await wallet.getReceiveAddress()).raw
    const opCheckpoint =
      resolvedChain.network === 'regtest'
        ? await requireRelayOperatorCheckpoint(
            relayBaseUrl,
            resolvedChain.chainIdentifier,
          )
        : undefined
    const indexer = chronikLotusIndexer({
      url: `${relayBaseUrl}/api/v1/chain-rpc/${encodeURIComponent(
        resolvedChain.chainIdentifier,
      )}/chronik`,
    })
    return sweepClaimBearer({
      family: 'bitcoin',
      seedBytes: claim.seedBytes,
      chainIdentifier: resolvedChain.chainIdentifier,
      recipientAddress,
      indexer,
      ...(opCheckpoint
        ? {
            checkpoint: {
              height: opCheckpoint.blockNumber,
              hash: opCheckpoint.blockHash,
            },
          }
        : {}),
    })
  }

  const { openEvmWallet } = await import('../accounts/evm-wallets')
  const { wallet } = await openEvmWallet(resolvedChain.chainIdentifier)
  const recipientAddress = (await wallet.getReceiveAddress()).raw
  const opCheckpoint =
    resolvedChain.entry.network === 'regtest'
      ? await requireRelayOperatorCheckpoint(
          relayBaseUrl,
          resolvedChain.chainIdentifier,
        )
      : undefined
  const rpc = createJsonRpcEvmClaimSweepTransport({
    rpcUrl: `${relayBaseUrl}/api/v1/chain-rpc/${encodeURIComponent(
      resolvedChain.chainIdentifier,
    )}/rpc`,
  })
  return sweepClaimBearer({
    family: 'evm',
    seedBytes: claim.seedBytes,
    chainIdentifier: resolvedChain.chainIdentifier,
    recipientAddress,
    rpc,
    ...(opCheckpoint
      ? {
          checkpoint: {
            height: opCheckpoint.blockNumber,
            hash: opCheckpoint.blockHash,
          },
        }
      : {}),
  })
}

/**
 * Reclaims unclaimed funds from a sender's saved `#claim=` invite back into the
 * sender's own wallet on `claim.chainIdentifier`, updating the persisted invite
 * status accordingly.
 */
export async function reclaimPendingInvite(
  scope: PendingInviteScope,
  invite: Pick<PendingInviteEntry, 'id' | 'url' | 'amountDisplay'>,
  options?: {
    readonly sweepRunner?: ClaimSweepRunner
  },
): Promise<ReclaimPendingInviteResult> {
  const parsed = parseClaimLink(invite.url)
  if (!parsed) {
    throw new Error('Saved invite link is invalid')
  }

  const runner = options?.sweepRunner ?? runDefaultOnChainClaimSweep
  const result = await runner(parsed)

  if (result.status === 'swept') {
    markPendingInviteStatus(scope, invite.id, 'reclaimed', result.txid)
    return {
      outcome: 'reclaimed',
      txid: result.txid,
      sweptAmountAtomic: result.sweptAmountAtomic,
      amountDisplay: formatSweptAmount(
        result.sweptAmountAtomic,
        result.chainIdentifier,
        invite.amountDisplay,
      ),
      chainIdentifier: result.chainIdentifier,
    }
  }

  if (result.status === 'empty_or_swept') {
    markPendingInviteStatus(scope, invite.id, 'claimed')
    return {
      outcome: 'already_claimed',
      chainIdentifier: result.chainIdentifier,
    }
  }

  return {
    outcome: 'below_fee_or_dust',
    chainIdentifier: result.chainIdentifier,
  }
}
