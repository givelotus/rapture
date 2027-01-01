import { getActiveBrand } from 'src/config/brand'
import { createNativeTransferContext } from 'src/accounts/native-transfer'
import { parseBaseUnit } from '@frank/wallet/chain/base-unit'
import type { LotusFeeRate } from '@frank/wallet/lotus/chronik'

export interface ClaimLinkFundingExecutor {
  getBalance(): Promise<bigint>
  /**
   * Lotus only: the network's fee rate now (atoms per 1,000 cost units), which prices the
   * later claim transaction's reserve. `undefined` when the network reports none.
   */
  sweepFeeRate?(): Promise<LotusFeeRate | undefined>
  estimateFundingFee?(recipient: string, amountAtomic: bigint): Promise<bigint>
  /**
   * Optional single-pass scope wrapper (e.g. Lotus UTXO snapshot) so balance lookup,
   * fee estimation, and funding share one discovery scan for one invite generation.
   */
  withFundingPass?<T>(fn: () => Promise<T>): Promise<T>
  fundBearer(
    recipient: string,
    amountAtomic: bigint,
  ): Promise<{ txHash: string }>
}

export function tryParseChainAmountAtomic(
  raw: string,
  decimals: number,
): bigint | null {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) return null
  try {
    return parseBaseUnit(trimmed, decimals)
  } catch {
    return null
  }
}

export function resolveActiveBrandOrigin(): string {
  const configured = getActiveBrand().accountSyncOrigin?.trim()
  if (configured) {
    return configured.replace(/\/+$/, '')
  }
  if (
    typeof window !== 'undefined' &&
    window.location?.origin &&
    /^https?:\/\//i.test(window.location.origin)
  ) {
    return window.location.origin.replace(/\/+$/, '')
  }
  return 'https://app.rapture.im'
}

export async function buildDefaultFundingExecutor(
  chainId: string,
): Promise<ClaimLinkFundingExecutor> {
  const transferCtx = await createNativeTransferContext(chainId)
  const binding = await transferCtx.captureWallet()
  const walletWithSnapshot = binding.wallet as typeof binding.wallet & {
    withSyncSnapshot?: <T>(fn: () => Promise<T>) => Promise<T>
  }
  return {
    ...(typeof walletWithSnapshot.withSyncSnapshot === 'function'
      ? {
          withFundingPass<T>(fn: () => Promise<T>): Promise<T> {
            return walletWithSnapshot.withSyncSnapshot!(fn)
          },
        }
      : {}),
    async getBalance() {
      await binding.assertCurrent()
      return transferCtx.chain.nativeTransfers.getBalance({
        wallet: binding.wallet,
      })
    },
    async estimateFundingFee(recipient: string, amountAtomic: bigint) {
      await binding.assertCurrent()
      if (
        typeof transferCtx.chain.nativeTransfers.estimateLegacyFee !==
        'function'
      ) {
        return 0n
      }
      const quote = await transferCtx.chain.nativeTransfers.estimateLegacyFee({
        wallet: binding.wallet,
        recipient: { raw: recipient },
        value: amountAtomic,
      })
      return quote.totalFee
    },
    async fundBearer(recipient: string, amountAtomic: bigint) {
      await binding.assertCurrent()
      const sent = await transferCtx.chain.nativeTransfers.send({
        wallet: binding.wallet,
        recipient: { raw: recipient },
        value: amountAtomic,
      })
      return { txHash: sent.txHash }
    },
  }
}
