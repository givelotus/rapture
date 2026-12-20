import { accountSession } from '../accounts/session'
import { walletNotReadyError } from './wallet-not-ready'

/**
 * Returns the custody-owned account `RuntimeWallet` (canonical messaging identity + EVM
 * transport/contact journal).
 *
 * 3-tier wallet boundary:
 * - `useAccountWallet()` / `peekAccountWallet()`: custody `RuntimeWallet` for canonical messaging
 *   identity and EVM transport/contact journal.
 * - `useStampChain()` / `accountSession.getStampWallet()`: active Stamp chain wallet.
 * - `createChainAdapter(chainId)`: explicit multi-chain selection.
 */
export async function useAccountWallet() {
  try {
    return await accountSession.getWallet()
  } catch {
    throw walletNotReadyError('Account wallet is locked or unavailable')
  }
}

/** Public reads may use the ready wallet without starting custody or network work. */
export function peekAccountWallet() {
  return accountSession.peekWallet()
}
