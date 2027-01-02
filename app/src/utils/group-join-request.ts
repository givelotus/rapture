import { directoryAddress } from '@frank/cashweb/relay/open-directory'
import { isBlankName, pendingRelayData } from '../stores/contacts'
import { formatContactDisplayAddress } from './own-address'
import { shortAddress } from './short-address'

const isRawEvmAddress = (value: string): boolean =>
  /^0x[0-9a-f]{40}$/i.test(value.trim())

export function joinRequestDirectoryAddress(
  identityPubKeyHex: string,
): string | null {
  try {
    return directoryAddress(identityPubKeyHex) || null
  } catch {
    return null
  }
}

export function formatJoinRequestName(
  identityPubKeyHex: string,
  getContact?: (
    address: string,
  ) => { profile?: { name?: string | null } } | undefined,
): string | null {
  try {
    const addr = joinRequestDirectoryAddress(identityPubKeyHex)
    if (!addr || !getContact) return null
    const name = getContact(addr)?.profile?.name
    if (
      name &&
      !isBlankName(name) &&
      name !== pendingRelayData?.profile?.name
    ) {
      return name
    }
  } catch {
    // fall through
  }
  return null
}

export function formatJoinRequestAddress(identityPubKeyHex: string): string {
  try {
    const addr = joinRequestDirectoryAddress(identityPubKeyHex)
    const display =
      typeof formatContactDisplayAddress === 'function'
        ? formatContactDisplayAddress(addr ?? '', identityPubKeyHex)
        : ''
    if (display && !isRawEvmAddress(display)) {
      return shortAddress(display)
    }
  } catch {
    // fall through to truncated key
  }
  return identityPubKeyHex.slice(0, 14)
}
