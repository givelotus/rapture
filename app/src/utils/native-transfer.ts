import { type NativeAssetChain, type ChainAddress } from '@frank/wallet/chain'
import { getMessagingChain } from '../composables/useRelayClient'
import { walletNetworkMetadata } from './wallet-support'

/**
 * The canonical chain a wallet row can send on, or undefined when the app has no wallet there.
 * Requires a configured wallet with a native coin. Wallet-page aliases are
 * resolved here once; Send's route carries only canonical identifiers.
 */
export function nativeSendChainIdentifier(
  wallet: string,
  isTestnet: boolean,
  configuredChainIdentifier = getMessagingChain().chainIdentifier,
): string | undefined {
  const entry = walletNetworkMetadata(
    wallet,
    isTestnet,
    configuredChainIdentifier,
  )
  if (!entry?.wallet || entry.nativeDecimals === null) return undefined
  return entry.id
}

export interface ParsedNativeTransfer {
  recipient: ChainAddress
  value: bigint
}

const MAX_EVM_TRANSFER_AMOUNT = (1n << 256n) - 1n
const MAX_U64_TRANSFER_AMOUNT = (1n << 64n) - 1n

export function maxNativeTransferAmount(
  chain: Pick<NativeAssetChain, 'family'>,
): bigint {
  return chain.family === 'bitcoin' || chain.family === 'solana'
    ? MAX_U64_TRANSFER_AMOUNT
    : MAX_EVM_TRANSFER_AMOUNT
}

export type NativeAmountErrorKey =
  | 'sendAddressDialog.amountMustBePositive'
  | 'sendAddressDialog.amountInvalid'
  | 'sendAddressDialog.amountTooLarge'

export function validateNativeTransferAmount(
  chain: Pick<NativeAssetChain, 'family' | 'fromDisplayAmount'>,
  amount: string,
): NativeAmountErrorKey | undefined {
  const trimmed = amount.trim()
  if (!trimmed) return undefined
  if (/^-/.test(trimmed)) return 'sendAddressDialog.amountMustBePositive'
  try {
    const value = chain.fromDisplayAmount(trimmed)
    if (value <= 0n) return 'sendAddressDialog.amountMustBePositive'
    if (value > maxNativeTransferAmount(chain))
      return 'sendAddressDialog.amountTooLarge'
    return undefined
  } catch {
    return 'sendAddressDialog.amountInvalid'
  }
}

/** Parses the two user-controlled fields before any signer or RPC client is invoked. */
export function parseNativeTransferInput(
  chain: NativeAssetChain,
  address: string,
  amount: string,
): ParsedNativeTransfer | undefined {
  const recipient = chain.parseAddress(address.trim())
  if (!recipient) return undefined

  try {
    const value = chain.fromDisplayAmount(amount.trim())
    return value > 0n && value <= maxNativeTransferAmount(chain)
      ? { recipient, value }
      : undefined
  } catch {
    return undefined
  }
}
