/** @jest-environment jsdom */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextEncoder, TextDecoder })

jest.mock('./own-address', () => {
  const actual = jest.requireActual('./own-address')
  return {
    ...actual,
    sameCanonicalAddress: (first: string | null, second: string | null) =>
      Boolean(first && second && first.toLowerCase() === second.toLowerCase()),
  }
})

const {
  attributeMessages,
  contrastOnBubble,
  readableKeyColor,
  conversationSenders,
  isGroupConversation,
  otherParticipants,
  resolveSenders,
  senderOf,
} = require('./chat-attribution') as typeof import('./chat-attribution')
const { pubKeyToColor } =
  require('./formatting') as typeof import('./formatting')

const ME = '0x1a1A1A1A1a1A1A1a1A1a1a1a1a1a1a1A1A1a1a1a'
const ALICE = '0x2222222222222222222222222222222222222222'
const BOB = '0x3333333333333333333333333333333333333333'
const STRANGER = '0x5555555555555555555555555555555555555555'
const key = (fill: number) => new Uint8Array(33).fill(fill)
const compressedKey = (fill: number) => {
  const buf = new Uint8Array(33).fill(fill)
  buf[0] = 0x02
  return buf
}
const compressedKeyHex = (fill: number) =>
  '02' + fill.toString(16).padStart(2, '0').repeat(32)

describe('who is in a conversation', () => {
  it('counts the people other than this user, whatever the spelling of the own address', () => {
    expect(otherParticipants([ME.toLowerCase(), ALICE], ME)).toEqual([ALICE])
    expect(isGroupConversation([ME, ALICE], ME)).toBe(false)
    expect(isGroupConversation([ALICE], ME)).toBe(false)
    expect(isGroupConversation([ME], ME)).toBe(false)
    expect(isGroupConversation([ME, ALICE, BOB], ME)).toBe(true)
  })

  it('is not a group while the own address is unknown, so a two-person chat never flashes as one', () => {
    expect(isGroupConversation([ME, ALICE], null)).toBe(false)
    expect(isGroupConversation([ME, ALICE, BOB], undefined)).toBe(false)
  })
})

describe('when a conversation with a peer needs senders shown', () => {
  it('not for the peer alone, but for anyone who is neither this user nor the peer', () => {
    expect(isGroupConversation([ME, ALICE], ME, ALICE)).toBe(false)
    expect(isGroupConversation([ALICE], ME, ALICE)).toBe(false)
    expect(isGroupConversation([ME, ALICE, STRANGER], ME, ALICE)).toBe(true)
    // The peer has not written yet, a stranger has.
    expect(isGroupConversation([ME, STRANGER], ME, ALICE)).toBe(true)
  })

  it("in this user's own notes, as soon as anyone else has posted", () => {
    expect(isGroupConversation([ME], ME, ME)).toBe(false)
    expect(isGroupConversation([ME, STRANGER], ME, ME.toLowerCase())).toBe(true)
  })

  it('a conversation with no single peer needs two other people', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    expect(isGroupConversation([ME, ALICE], ME, id)).toBe(false)
    expect(isGroupConversation([ME, ALICE, BOB], ME, id)).toBe(true)
  })
})

describe('the key colour as name text', () => {
  const colours = [
    'hsl(0, 0%, 60%)', // the pale grey a key can hash to
    'hsl(60, 100%, 60%)',
    'hsl(120, 40%, 60%)',
    'hsl(200, 3.5%, 60%)',
    'hsl(255, 90%, 60%)',
  ]
  it.each([false, true])(
    'reaches 4.5:1 on the bubble with the hue and saturation unchanged (dark: %s)',
    onDark => {
      for (const colour of colours) {
        const readable = readableKeyColor(colour, onDark)
        expect(contrastOnBubble(readable, onDark)).toBeGreaterThanOrEqual(4.5)
        expect(readable.replace(/[\d.]+%\)$/, '')).toBe(
          colour.replace(/[\d.]+%\)$/, ''),
        )
      }
    },
  )

  it('shows the problem it fixes, and leaves a colour that already reads alone', () => {
    expect(contrastOnBubble('hsl(0, 0%, 60%)', false)).toBeLessThan(3)
    expect(readableKeyColor('hsl(240, 100%, 30%)', false)).toBe(
      'hsl(240, 100%, 30%)',
    )
    expect(readableKeyColor('rgb(1, 2, 3)', false)).toBe('rgb(1, 2, 3)')
  })
})

describe('naming a sender', () => {
  it('drops direction marks from a name and disambiguates using short Lotus address when pubKey is known', () => {
    const senders = resolveSenders([
      {
        address: ALICE,
        inContacts: true,
        name: 'Bob\u202e',
        pubKey: compressedKey(1),
      },
      {
        address: BOB,
        inContacts: true,
        name: '\u2066Bob',
        pubKey: compressedKey(2),
      },
    ])
    const aliceLabel = senderOf(senders, ALICE)?.label ?? ''
    const bobLabel = senderOf(senders, BOB)?.label ?? ''
    expect(aliceLabel).toMatch(/^Bob \((?:t|r)?xpi1p.*\)$/)
    expect(bobLabel).toMatch(/^Bob \((?:t|r)?xpi1p.*\)$/)
    expect(aliceLabel).not.toBe(bobLabel)
    expect(aliceLabel).not.toContain('0x')
    expect(bobLabel).not.toContain('0x')
  })

  it('uses the contact name, and short Lotus address or Member fallback for blank/loading names (never raw 0x...)', () => {
    const senders = resolveSenders([
      { address: ALICE, inContacts: true, name: 'Alice', avatar: 'a.png' },
      {
        address: BOB,
        inContacts: true,
        name: 'Loading...',
        pubKey: compressedKey(2),
      },
      { address: STRANGER, inContacts: true, name: '​ ‮' },
    ])
    expect(senderOf(senders, ALICE.toUpperCase().replace('0X', '0x'))).toEqual({
      address: ALICE,
      label: 'Alice',
      avatar: 'a.png',
      color: undefined,
      inContacts: true,
    })
    const bobLabel = senderOf(senders, BOB)?.label ?? ''
    expect(bobLabel).toMatch(/^(?:t|r)?xpi1p.*\.\.\..+$/)
    expect(bobLabel).not.toContain('0x')
    expect(senderOf(senders, STRANGER)?.label).toBe('Member')
  })

  it('resolves display name for a non-contact when profile name is known, and falls back to Lotus address or Member without leaking 0x...', () => {
    const namedStranger = senderOf(
      resolveSenders([
        {
          address: STRANGER,
          inContacts: false,
          name: 'Aquarians',
          username: 'aquarians',
          avatar: 'alice.png',
          pubKey: compressedKey(5),
        },
      ]),
      STRANGER,
    )
    expect(namedStranger).toEqual({
      address: STRANGER,
      label: 'Aquarians',
      avatar: undefined,
      color: pubKeyToColor(compressedKey(5)),
      inContacts: false,
    })

    const unnamedWithPubKey = senderOf(
      resolveSenders([
        {
          address: STRANGER,
          inContacts: false,
          pubKey: compressedKey(5),
        },
      ]),
      STRANGER,
    )
    expect(unnamedWithPubKey?.label).toMatch(/^(?:t|r)?xpi1p.*\.\.\..+$/)
    expect(unnamedWithPubKey?.label).not.toContain('0x')
    expect(unnamedWithPubKey?.inContacts).toBe(false)

    const unnamedWithoutPubKey = senderOf(
      resolveSenders([{ address: STRANGER, inContacts: false }]),
      STRANGER,
    )
    expect(unnamedWithoutPubKey?.label).toBe('Member')
    expect(unnamedWithoutPubKey?.label).not.toContain('0x')
  })

  it('gives each sender the colour the rest of the app derives from their key', () => {
    const senders = resolveSenders([
      { address: ALICE, inContacts: true, name: 'Alice', pubKey: key(1) },
      { address: BOB, inContacts: true, name: 'Bob', pubKey: key(2) },
    ])
    expect(senderOf(senders, ALICE)?.color).toBe(pubKeyToColor(key(1)))
    expect(senderOf(senders, BOB)?.color).toBe(pubKeyToColor(key(2)))
    expect(senderOf(senders, ALICE)?.color).not.toBe(
      senderOf(senders, BOB)?.color,
    )
  })

  it('tells equal display names apart: by username when the profile has one, else by short Lotus address', () => {
    const senders = resolveSenders([
      { address: ALICE, inContacts: true, name: 'Qwen', username: 'qwen' },
      {
        address: BOB,
        inContacts: true,
        name: ' qwen ',
        pubKey: compressedKey(3),
      },
      { address: STRANGER, inContacts: true, name: 'Carol' },
    ])
    expect(senderOf(senders, ALICE)?.label).toBe('Qwen (qwen)')
    const bobLabel = senderOf(senders, BOB)?.label ?? ''
    expect(bobLabel).toMatch(/^ qwen {2}\((?:t|r)?xpi1p.*\)$/)
    expect(bobLabel).not.toContain('0x')
    expect(senderOf(senders, STRANGER)?.label).toBe('Carol')
  })

  it('resolves participants via contacts, peer profiles, and groupState.roster identityPubKeyHex without leaking raw 0x...', () => {
    const profiles: Record<string, { name?: string; pubKey?: unknown }> = {
      [ALICE]: { name: 'Alice', pubKey: { toBuffer: () => compressedKey(1) } },
      [BOB]: { name: 'Aquarians' },
    }
    const senders = conversationSenders(
      {
        participants: [ME, ALICE, STRANGER],
        members: {
          [STRANGER]: { address: STRANGER, pubKeyHex: '05'.repeat(33) },
        },
        groupState: {
          roster: [
            {
              address: STRANGER,
              identityPubKeyHex: compressedKeyHex(5),
            },
          ],
        },
      },
      ME,
      {
        isContact: address => address === ALICE,
        getContactProfile: address => profiles[address] as never,
      },
      [
        { outbound: true, senderAddress: ME },
        { outbound: false, senderAddress: BOB },
      ],
    )
    expect(senderOf(senders, ALICE)?.label).toBe('Alice')
    const strangerLabel = senderOf(senders, STRANGER)?.label ?? ''
    expect(strangerLabel).toMatch(/^(?:t|r)?xpi1p.*\.\.\..+$/)
    expect(strangerLabel).not.toContain('0x')
    // Non-contact with resolved peer profile shows their display name while remaining inContacts: false
    expect(senderOf(senders, BOB)?.label).toBe('Aquarians')
    expect(senderOf(senders, BOB)?.inContacts).toBe(false)
    expect(senderOf(senders, ALICE)?.color).toBe(
      pubKeyToColor(compressedKey(1)),
    )
    expect(senderOf(senders, STRANGER)?.color).toBe(
      pubKeyToColor(compressedKey(5)),
    )
    expect(senderOf(senders, STRANGER)?.inContacts).toBe(false)
    expect(senderOf(senders, BOB)?.color).toBeUndefined()
  })
})

describe('runs of messages', () => {
  const senders = resolveSenders([
    { address: ALICE, inContacts: true, name: 'Alice' },
    { address: BOB, inContacts: true, name: 'Bob' },
  ])
  const from = (address: string) => ({
    outbound: address === ME,
    senderAddress: address,
  })

  it('shows the name on the first message of a run and the avatar on the last', () => {
    const shown = attributeMessages(
      [ALICE, ALICE, ALICE, BOB, ME, BOB, BOB, ALICE].map(from),
      senders,
    ).map(a =>
      a ? `${a.sender.label}:${+a.showName}${+a.showAvatar}` : 'mine',
    )
    expect(shown).toEqual([
      'Alice:10',
      'Alice:00',
      'Alice:01',
      'Bob:11',
      'mine',
      // Our own message in between ends the run before it and starts a new one after.
      'Bob:10',
      'Bob:01',
      'Alice:11',
    ])
  })

  it('attributes nothing of ours and nothing without a known sender', () => {
    expect(attributeMessages([from(ME)], senders)).toEqual([undefined])
    expect(attributeMessages([from(STRANGER)], senders)).toEqual([undefined])
  })
})
