import { createClaimLink } from '../../../packages/wallet/claim-link'
import { extractClaimLinkRouteTarget } from './claim-link-target'

const SENDER_ADDRESS = '0x1111111111111111111111111111111111111111'

describe('extractClaimLinkRouteTarget', () => {
  const created = createClaimLink({
    baseUrl: 'https://app.rapture.im/#/onboard',
    chainIdentifier: 'lotus-testnet',
    senderAddress: SENDER_ADDRESS,
    senderName: 'Alice',
    amountAtomic: 2_000_000n,
    createdAtMs: 1720001000000,
  })
  const token = created.fragmentToken
  const expected = `/onboard#claim=${token}`

  it.each([
    ['full brand #claim= URL', created.url],
    ['hash-routed #/claim= URL', `https://app.rapture.im/#/claim=${token}`],
    [
      'hash-routed #/onboard#claim= URL',
      `https://app.rapture.im/#/onboard#claim=${token}`,
    ],
    ['relative /onboard#claim= path', `/onboard#claim=${token}`],
    ['bare #claim= fragment', `#claim=${token}`],
    ['leading-slash #/claim= fragment', `#/claim=${token}`],
    ['bare claim= key-value fragment', `claim=${token}`],
  ])('accepts valid fragment input (%s)', (_label, input) => {
    expect(extractClaimLinkRouteTarget(input)).toBe(expected)
  })

  it.each([
    [
      'full URL with first query param claim=',
      `https://app.rapture.im/?claim=${token}`,
    ],
    [
      'full URL with non-first query param &claim=',
      `https://app.rapture.im/?foo=1&claim=${token}`,
    ],
    [
      'full URL with query param claim= AND fragment claim=',
      `https://app.rapture.im/?foo=1&claim=${token}#claim=${token}`,
    ],
    ['bare query string ?foo=1&claim=', `?foo=1&claim=${token}`],
    [
      'relative path with query param /onboard?foo=1&claim=',
      `/onboard?foo=1&claim=${token}`,
    ],
    [
      'relative path with query param claim= and fragment claim=',
      `/onboard?foo=1&claim=${token}#claim=${token}`,
    ],
    ['malformed #claim= token', 'https://app.rapture.im/#claim=not-valid'],
    ['malformed #/claim= token', '#/claim=not-valid'],
    ['plain non-claim URL', 'https://app.rapture.im/'],
  ])('rejects query-string or malformed input (%s)', (_label, input) => {
    expect(extractClaimLinkRouteTarget(input)).toBeNull()
  })
})
