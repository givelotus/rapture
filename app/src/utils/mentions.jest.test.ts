/** @jest-environment node */
import {
  applyMentionAutocomplete,
  detectActiveMentionQuery,
  filterMentionCandidates,
  formatCanonicalMention,
  mentionsSelf,
  parseMentionTokens,
  splitTextIntoMentionSegments,
  stripCanonicalMentionMarkup,
  type MentionCandidate,
} from './mentions'

const ALICE_ADDR = '0x1111111111111111111111111111111111111111'
const BOB_ADDR = '0x2222222222222222222222222222222222222222'
const CAROL_ADDR = '0x3333333333333333333333333333333333333333'

const CANDIDATES: MentionCandidate[] = [
  { address: ALICE_ADDR, displayName: 'Alice Nakamoto', username: 'alice' },
  { address: BOB_ADDR, displayName: 'Bob Builder', username: 'bob@rapture.im' },
  { address: CAROL_ADDR, displayName: 'Carol', username: 'carol_dev' },
]

describe('mentions utility (Wave 5 C7)', () => {
  it('never false-positives on email addresses, mid-word @, or backticked code', () => {
    const text =
      'Email alice@example.com or user@rapture.im and `code @alice` or foo@bar'
    expect(parseMentionTokens(text, CANDIDATES)).toEqual([])
    expect(
      mentionsSelf(
        text,
        { address: ALICE_ADDR, username: 'alice', displayName: 'Alice' },
        CANDIDATES,
      ),
    ).toBe(false)
  })

  it('parses canonical @[Name](mention:addr), raw @0x..., and @handle at start or after whitespace', () => {
    const canonical = formatCanonicalMention(CANDIDATES[0])
    expect(canonical).toBe(`@[Alice Nakamoto](mention:${ALICE_ADDR})`)

    const text = `${canonical} ping @bob_unknown and @${BOB_ADDR} (@carol_dev)!`
    const tokens = parseMentionTokens(text, CANDIDATES)
    expect(
      tokens.map(t => ({ label: t.displayLabel, addr: t.address })),
    ).toEqual([
      { label: 'Alice Nakamoto', addr: ALICE_ADDR },
      { label: 'bob_unknown', addr: undefined },
      { label: 'Bob Builder', addr: BOB_ADDR },
      { label: 'Carol', addr: CAROL_ADDR },
    ])
  })

  it('detects @self mentions across canonical address, raw address, and handle', () => {
    const self = {
      address: BOB_ADDR,
      username: 'bob@rapture.im',
      displayName: 'Bob Builder',
    }
    expect(
      mentionsSelf(
        `Hey @[Bob](mention:${BOB_ADDR}) check this`,
        self,
        CANDIDATES,
      ),
    ).toBe(true)
    expect(mentionsSelf(`Hey @${BOB_ADDR}`, self, CANDIDATES)).toBe(true)
    expect(mentionsSelf('Hey @bob!', self, CANDIDATES)).toBe(true)
    expect(
      mentionsSelf(
        `Hey @[Alice](mention:${ALICE_ADDR}) and bob@rapture.im`,
        self,
        CANDIDATES,
      ),
    ).toBe(false)
  })

  it('detects active composer @query and <query, filters by domain, and inserts <handle@domain> or canonical fallback', () => {
    expect(detectActiveMentionQuery('contact alice@ex', 16)).toBeNull()
    expect(detectActiveMentionQuery('x < 5', 5)).toBeNull()
    expect(detectActiveMentionQuery('</div', 5)).toBeNull()
    expect(detectActiveMentionQuery('<bob@rapture.im> hi', 19)).toBeNull()

    expect(detectActiveMentionQuery('@al', 3)).toEqual({
      triggerIndex: 0,
      cursorIndex: 3,
      query: 'al',
      trigger: '@',
    })
    expect(detectActiveMentionQuery('hello @bo world', 9)).toEqual({
      triggerIndex: 6,
      cursorIndex: 9,
      query: 'bo',
      trigger: '@',
    })
    expect(detectActiveMentionQuery('hello <bob@rap', 14)).toEqual({
      triggerIndex: 6,
      cursorIndex: 14,
      query: 'bob@rap',
      trigger: '<',
    })
    expect(detectActiveMentionQuery('hello @bob@rap', 14)).toEqual({
      triggerIndex: 6,
      cursorIndex: 14,
      query: 'bob@rap',
      trigger: '@',
    })

    const matches = filterMentionCandidates(CANDIDATES, 'bo')
    expect(matches.map(m => m.address)).toEqual([BOB_ADDR])

    const active = detectActiveMentionQuery('hello @bo', 9)!
    const appliedFederated = applyMentionAutocomplete(
      'hello @bo',
      active,
      CANDIDATES[1],
    )
    expect(appliedFederated.text).toBe('hello <bob@rapture.im> ')
    expect(appliedFederated.cursorIndex).toBe(appliedFederated.text.length)

    const activeAngle = detectActiveMentionQuery('hello <bob@rap', 14)!
    const appliedAngle = applyMentionAutocomplete(
      'hello <bob@rap',
      activeAngle,
      CANDIDATES[1],
    )
    expect(appliedAngle.text).toBe('hello <bob@rapture.im> ')

    const activeLocal = detectActiveMentionQuery('hello @al', 9)!
    const appliedLocal = applyMentionAutocomplete(
      'hello @al',
      activeLocal,
      CANDIDATES[0],
    )
    expect(appliedLocal.text).toBe(
      `hello @[Alice Nakamoto](mention:${ALICE_ADDR}) `,
    )
  })

  it('parses <local@domain> and @local@domain federated mentions and disambiguates across domains', () => {
    const otherBobAddr = '0x4444444444444444444444444444444444444444'
    const multiDomain: MentionCandidate[] = [
      ...CANDIDATES,
      {
        address: otherBobAddr,
        displayName: 'Bob Dev',
        username: 'bob@chancellor.dev',
      },
    ]

    expect(
      filterMentionCandidates(multiDomain, 'bob@chan').map(m => m.address),
    ).toEqual([otherBobAddr])

    const text =
      'Hey <bob@chancellor.dev> and @bob@rapture.im (not `<bob@rapture.im>` or plain bob@rapture.im)'
    const tokens = parseMentionTokens(text, multiDomain)
    expect(
      tokens.map(t => ({
        kind: t.kind,
        handle: t.handle,
        addr: t.address,
        label: t.displayLabel,
      })),
    ).toEqual([
      {
        kind: 'federated',
        handle: 'bob@chancellor.dev',
        addr: otherBobAddr,
        label: 'Bob Dev',
      },
      {
        kind: 'federated',
        handle: 'bob@rapture.im',
        addr: BOB_ADDR,
        label: 'Bob Builder',
      },
    ])

    const selfRapture = {
      address: BOB_ADDR,
      username: 'bob@rapture.im',
      displayName: 'Bob Builder',
    }
    expect(
      mentionsSelf('Ping <bob@rapture.im>', selfRapture, multiDomain),
    ).toBe(true)
    expect(
      mentionsSelf('Ping <bob@chancellor.dev>', selfRapture, multiDomain),
    ).toBe(false)
  })

  it('splits plain text into safe segments with distinct isSelf flag and strips markup for previews', () => {
    const text = `Hi @[Alice Nakamoto](mention:${ALICE_ADDR}) and @bob, write a@b.com.`
    const segments = splitTextIntoMentionSegments(text, {
      candidates: CANDIDATES,
      self: { address: BOB_ADDR, username: 'bob' },
    })
    expect(segments).toEqual([
      { kind: 'text', text: 'Hi ' },
      {
        kind: 'mention',
        raw: `@[Alice Nakamoto](mention:${ALICE_ADDR})`,
        label: '@Alice Nakamoto',
        address: ALICE_ADDR,
        isSelf: false,
      },
      { kind: 'text', text: ' and ' },
      {
        kind: 'mention',
        raw: '@bob',
        label: '@Bob Builder',
        address: BOB_ADDR,
        isSelf: true,
      },
      { kind: 'text', text: ', write a@b.com.' },
    ])
    expect(stripCanonicalMentionMarkup(text)).toBe(
      'Hi @Alice Nakamoto and @bob, write a@b.com.',
    )
  })
})
