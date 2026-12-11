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

  it('detects active composer @query and filters/inserts candidates cleanly', () => {
    expect(detectActiveMentionQuery('contact alice@ex', 16)).toBeNull()
    expect(detectActiveMentionQuery('@al', 3)).toEqual({
      triggerIndex: 0,
      cursorIndex: 3,
      query: 'al',
    })
    expect(detectActiveMentionQuery('hello @bo world', 9)).toEqual({
      triggerIndex: 6,
      cursorIndex: 9,
      query: 'bo',
    })

    const matches = filterMentionCandidates(CANDIDATES, 'bo')
    expect(matches.map(m => m.address)).toEqual([BOB_ADDR])

    const active = detectActiveMentionQuery('hello @bo', 9)!
    const applied = applyMentionAutocomplete('hello @bo', active, CANDIDATES[1])
    expect(applied.text).toBe(`hello @[Bob Builder](mention:${BOB_ADDR}) `)
    expect(applied.cursorIndex).toBe(applied.text.length)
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
