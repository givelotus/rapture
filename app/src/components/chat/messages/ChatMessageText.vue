<script lang="ts">
import {
  createTextVNode,
  defineComponent,
  h,
  withDirectives,
  type PropType,
  type VNode,
} from 'vue'
import type { ChatImageAttachment } from '../../../utils/chat-binary'
import {
  getRelayClient,
  onMessagingChainChange,
} from '../../../composables/useRelayClient'
import { fetchContactProfile } from '../../../utils/directory-peer'
import { openContactProfile } from '../../../utils/routes'
import { addressMentionTokens } from '../../../utils/address-mentions'
import {
  ATTACHMENT_ATTRIBUTE,
  EXTERNAL_IMAGE_ATTRIBUTE,
  renderMarkdown,
  purify,
} from '../../../utils/markdown'
import { vExternalImages } from '../../../utils/external-images'
import { replaceAttachmentReferences } from '../../../utils/post-editor'
import { isDarkTheme } from '../../../utils/theme'
import {
  isMentionTargetingSelf,
  normalizeFullHandle,
  prepareMarkdownMentionPlaceholders,
  splitTextIntoMentionSegments,
  type MentionCandidate,
  type PreparedCanonicalMentions,
  type SelfIdentityFacts,
} from '../../../utils/mentions'

export type SafeRenderNode =
  | {
      kind: 'text'
      text: string
    }
  | {
      kind: 'mention'
      label: string
      address?: string
      href?: string
      isSelf: boolean
    }
  | {
      kind: 'element'
      tag: string
      attrs: Record<string, string>
      children: SafeRenderNode[]
    }

const ALLOWED_TAGS = new Set([
  'p',
  'span',
  'a',
  'code',
  'pre',
  'em',
  'strong',
  'b',
  'i',
  'u',
  's',
  'del',
  'br',
  'hr',
  'ul',
  'ol',
  'li',
  'blockquote',
  'div',
  'img',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'sup',
  'sub',
])

const VOID_TAGS = new Set(['br', 'hr', 'img'])

const ALLOWED_ATTRS = new Set([
  'href',
  'target',
  'rel',
  'class',
  'style',
  'role',
  'tabindex',
  'alt',
  'title',
  ATTACHMENT_ATTRIBUTE,
  EXTERNAL_IMAGE_ATTRIBUTE,
  'data-external-alt',
  'aria-hidden',
])

const ADDRESS_INFO_HREF = /^\/chat\/(0x[0-9a-f]{40})\?info=true$/i

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function splitTextWithMentions(
  rawText: string,
  prepared: PreparedCanonicalMentions,
  candidates: readonly MentionCandidate[],
  selfFacts: SelfIdentityFacts,
  isReply: boolean,
  insideProtectedContext: boolean,
): SafeRenderNode[] {
  if (!rawText) return []

  const byAddress = new Map<string, MentionCandidate>()
  const byFullHandle = new Map<string, MentionCandidate>()
  for (const candidate of candidates) {
    if (candidate.address) {
      byAddress.set(candidate.address.trim().toLowerCase(), candidate)
    }
    const fullHandle = normalizeFullHandle(candidate.username)
    if (fullHandle && !byFullHandle.has(fullHandle)) {
      byFullHandle.set(fullHandle, candidate)
    }
  }

  const processPlainChunk = (chunk: string): SafeRenderNode[] => {
    if (!chunk) return []
    if (insideProtectedContext) {
      return [{ kind: 'text', text: chunk }]
    }
    const segments = splitTextIntoMentionSegments(chunk, {
      candidates,
      self: selfFacts,
      highlightUnresolvedHandles: false,
    })
    return segments.map((seg): SafeRenderNode => {
      if (seg.kind === 'text') {
        return { kind: 'text', text: seg.text }
      }
      return {
        kind: 'mention',
        label: seg.label,
        ...(seg.address ? { address: seg.address } : {}),
        ...(!isReply && seg.address
          ? { href: `/chat/${seg.address}?info=true` }
          : {}),
        isSelf: seg.isSelf,
      }
    })
  }

  if (!prepared.sentinelPrefix || !rawText.includes(prepared.sentinelPrefix)) {
    return processPlainChunk(rawText)
  }

  const pattern = new RegExp(
    `${escapeRegExp(prepared.sentinelPrefix)}(\\d+)Z`,
    'g',
  )
  const nodes: SafeRenderNode[] = []
  let cursor = 0

  let match: RegExpExecArray | null
  while ((match = pattern.exec(rawText)) !== null) {
    const start = match.index ?? 0
    if (start > cursor) {
      nodes.push(...processPlainChunk(rawText.slice(cursor, start)))
    }
    const idx = Number(match[1])
    const entry = prepared.mentions[idx]
    if (entry) {
      const known =
        (entry.address
          ? byAddress.get(entry.address.toLowerCase())
          : undefined) ??
        (entry.handle
          ? byFullHandle.get(entry.handle.toLowerCase())
          : undefined)
      const resolvedAddress = known?.address || entry.address
      const resolvedLabel = known?.displayName?.trim() || entry.displayLabel
      const formattedLabel = resolvedLabel.includes('@')
        ? resolvedLabel
        : `@${resolvedLabel.replace(/^@/, '')}`
      if (insideProtectedContext) {
        nodes.push({
          kind: 'text',
          text: entry.kind === 'federated' ? entry.raw : formattedLabel,
        })
      } else {
        const isSelf = isMentionTargetingSelf(
          {
            ...(resolvedAddress ? { address: resolvedAddress } : {}),
            ...(entry.handle ? { handle: entry.handle } : {}),
            displayLabel: resolvedLabel,
          },
          selfFacts,
        )
        nodes.push({
          kind: 'mention',
          label: formattedLabel,
          ...(resolvedAddress ? { address: resolvedAddress } : {}),
          ...(!isReply && resolvedAddress
            ? { href: `/chat/${resolvedAddress}?info=true` }
            : {}),
          isSelf,
        })
      }
    }
    cursor = start + match[0].length
  }

  if (cursor < rawText.length) {
    nodes.push(...processPlainChunk(rawText.slice(cursor)))
  }

  return nodes
}

function buildSafeRenderTree(
  sanitizedHtml: string,
  prepared: PreparedCanonicalMentions,
  candidates: readonly MentionCandidate[],
  selfFacts: SelfIdentityFacts,
  isReply: boolean,
): SafeRenderNode[] {
  if (!sanitizedHtml) return []
  const doc = new DOMParser().parseFromString(sanitizedHtml, 'text/html')

  const visitNodes = (
    nodeList: typeof doc.body.childNodes,
    protectedCtx: boolean,
  ): SafeRenderNode[] => {
    const out: SafeRenderNode[] = []
    nodeList.forEach(domNode => {
      if (domNode.nodeType === Node.TEXT_NODE) {
        out.push(
          ...splitTextWithMentions(
            domNode.nodeValue ?? '',
            prepared,
            candidates,
            selfFacts,
            isReply,
            protectedCtx,
          ),
        )
        return
      }

      if (domNode.nodeType !== Node.ELEMENT_NODE) return
      const el = domNode as HTMLElement
      const tag = el.tagName.toLowerCase()

      if (!ALLOWED_TAGS.has(tag)) {
        out.push(...visitNodes(el.childNodes, protectedCtx))
        return
      }

      const attrs: Record<string, string> = {}
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase()
        if (ALLOWED_ATTRS.has(name)) {
          attrs[name] = attr.value
        }
      }

      const addressMatch =
        tag === 'a' && attrs.href ? ADDRESS_INFO_HREF.exec(attrs.href) : null
      if (addressMatch) {
        const addr = addressMatch[1]
        const isSelf = isMentionTargetingSelf(
          {
            address: addr,
            displayLabel: el.textContent ?? '',
          },
          selfFacts,
        )
        const classes = new Set(
          (attrs.class ?? '').split(/\s+/).filter(Boolean),
        )
        classes.add('chat-mention-chip')
        if (isSelf) classes.add('chat-mention-chip--self')
        attrs.class = Array.from(classes).join(' ')
        attrs['data-mention-address'] = addr
        attrs['data-testid'] = 'chat-mention-chip'
      }

      const childProtected =
        protectedCtx ||
        tag === 'code' ||
        tag === 'pre' ||
        tag === 'a' ||
        (attrs.class ?? '').split(/\s+/).includes('external-image')

      const children = VOID_TAGS.has(tag)
        ? []
        : visitNodes(el.childNodes, childProtected)

      out.push({
        kind: 'element',
        tag,
        attrs,
        children,
      })
    })
    return out
  }

  return visitNodes(doc.body.childNodes, false)
}

function renderSafeVNode(node: SafeRenderNode, key: number): VNode {
  if (node.kind === 'text') {
    return createTextVNode(node.text)
  }
  if (node.kind === 'mention') {
    const tag = node.href ? 'a' : 'span'
    return h(
      tag,
      {
        key,
        ...(node.href ? { href: node.href } : {}),
        ...(node.address ? { 'data-mention-address': node.address } : {}),
        'data-testid': 'chat-mention-chip',
        'class': [
          'chat-mention-chip',
          node.isSelf ? 'chat-mention-chip--self' : '',
        ],
      },
      node.label,
    )
  }
  if (VOID_TAGS.has(node.tag)) {
    return h(node.tag, { key, ...node.attrs })
  }
  return h(
    node.tag,
    { key, ...node.attrs },
    node.children.map((child, idx) => renderSafeVNode(child, idx)),
  )
}

interface OptionalPinia {
  state?: {
    value?: Record<string, unknown>
  }
}

export default defineComponent({
  name: 'ChatMessageText',
  props: {
    text: {
      type: String,
      required: true,
    },
    // The same message's pictures that may be shown, with their position as ID. The text shows
    // one wherever it says `![name](attachment:N)`.
    attachments: {
      type: Array as PropType<ChatImageAttachment[]>,
      default: () => [],
    },
    isReply: {
      type: Boolean,
      default: false,
    },
    mentionCandidates: {
      type: Array as PropType<MentionCandidate[]>,
      default: undefined,
    },
    selfIdentity: {
      type: Object as PropType<SelfIdentityFacts>,
      default: undefined,
    },
  },
  emits: ['imageClick'],
  data() {
    return {
      // Object URLs made for this message's pictures, by data URI; revoked on unmount.
      urls: new Map<Uint8Array, string>(),
      mentionNames: {} as Record<string, string>,
      mentionGeneration: 0,
      removeChainListener: undefined as (() => void) | undefined,
    }
  },
  computed: {
    markedMessage(): string {
      const { preparedText } = prepareMarkdownMentionPlaceholders(this.text)
      // A message is someone else's content: it shows the pictures that came with it and makes
      // the browser fetch nothing by itself; a web picture waits for a click on its placeholder.
      // A reference with no picture stays the text it was.
      if (this.isReply) {
        // The quoted message's picture is shown beside the quote; here it is only named.
        return purify(
          replaceAttachmentReferences(preparedText, alt => alt),
          [],
        )
      }
      // A chat message keeps the line breaks it was written with. The pictures' bytes are not
      // in this HTML: each reference is a placeholder that `showPictures` fills in, so a
      // message that refers to one picture a thousand times stays the size of its text.
      return renderMarkdown(
        preparedText,
        isDarkTheme.value,
        true,
        this.attachments.map(a => a.id),
        this.mentionNames,
      )
    },
    effectiveSelf(): SelfIdentityFacts {
      const pinia = (
        this.$?.appContext?.config?.globalProperties as
          { $pinia?: OptionalPinia } | undefined
      )?.$pinia
      const myProfile = pinia?.state?.value?.myProfile as
        | {
            owner?: string
            profile?: { username?: string; name?: string }
          }
        | undefined
      return {
        address: this.selfIdentity?.address ?? myProfile?.owner ?? null,
        username:
          this.selfIdentity?.username ?? myProfile?.profile?.username ?? null,
        displayName:
          this.selfIdentity?.displayName ?? myProfile?.profile?.name ?? null,
      }
    },
    effectiveCandidates(): MentionCandidate[] {
      if (this.mentionCandidates !== undefined) {
        return this.mentionCandidates
      }
      const pinia = (
        this.$?.appContext?.config?.globalProperties as
          { $pinia?: OptionalPinia } | undefined
      )?.$pinia
      const rootState = pinia?.state?.value
      if (!rootState) return []
      const candidates: MentionCandidate[] = []
      const seen = new Set<string>()
      const chatsState = rootState.chats as
        | {
            activeConversationId?: string | null
            conversations?: Record<
              string,
              {
                groupState?: {
                  roster?: Array<{
                    address?: string
                    displayName?: string
                  }>
                }
              }
            >
          }
        | undefined
      const contactsState = rootState.contacts as
        | {
            contacts?: Record<
              string,
              {
                profile?: { name?: string; username?: string; avatar?: string }
              }
            >
          }
        | undefined

      const activeId = chatsState?.activeConversationId
      const roster = activeId
        ? chatsState?.conversations?.[activeId]?.groupState?.roster
        : undefined
      if (Array.isArray(roster)) {
        for (const member of roster) {
          const addr = member?.address?.trim()
          if (!addr) continue
          const lower = addr.toLowerCase()
          if (seen.has(lower)) continue
          seen.add(lower)
          const contact =
            contactsState?.contacts?.[addr] ?? contactsState?.contacts?.[lower]
          candidates.push({
            address: addr,
            displayName:
              contact?.profile?.name?.trim() ||
              member.displayName?.trim() ||
              addr,
            ...(contact?.profile?.username
              ? { username: contact.profile.username }
              : {}),
            ...(contact?.profile?.avatar
              ? { avatar: contact.profile.avatar }
              : {}),
          })
        }
      }

      if (contactsState?.contacts) {
        for (const [addr, entry] of Object.entries(contactsState.contacts)) {
          const lower = addr.trim().toLowerCase()
          if (!lower || seen.has(lower)) continue
          seen.add(lower)
          const name = entry?.profile?.name?.trim()
          const username = entry?.profile?.username?.trim()
          if (!name && !username) continue
          candidates.push({
            address: addr,
            displayName: name || username || addr,
            ...(username ? { username } : {}),
            ...(entry?.profile?.avatar ? { avatar: entry.profile.avatar } : {}),
          })
        }
      }

      return candidates
    },
    safeNodes(): SafeRenderNode[] {
      const prepared = prepareMarkdownMentionPlaceholders(this.text)
      return buildSafeRenderTree(
        this.markedMessage,
        prepared,
        this.effectiveCandidates,
        this.effectiveSelf,
        this.isReply,
      )
    },
  },
  watch: {
    attachments: {
      handler() {
        this.showPictures()
      },
      flush: 'post',
    },
    text() {
      void this.refreshMentions()
    },
    isReply() {
      void this.refreshMentions()
    },
  },
  mounted() {
    this.showPictures()
    void this.refreshMentions()
    this.removeChainListener = onMessagingChainChange(() => {
      void this.refreshMentions()
    })
  },
  updated() {
    this.showPictures()
  },
  beforeUnmount() {
    this.mentionGeneration++
    this.removeChainListener?.()
    this.urls.forEach(url => URL.revokeObjectURL(url))
    this.urls.clear()
  },
  methods: {
    async refreshMentions() {
      const generation = ++this.mentionGeneration
      this.mentionNames = {}
      if (this.isReply) return
      const { preparedText } = prepareMarkdownMentionPlaceholders(this.text)
      const addresses = addressMentionTokens(preparedText).addresses
      if (!addresses.length) return
      const chain = getRelayClient()
      await Promise.all(
        addresses.map(async address => {
          try {
            const parsed = chain.parseAddress(address)
            if (!parsed) return
            const profile = await fetchContactProfile(parsed)
            if (
              generation !== this.mentionGeneration ||
              getRelayClient() !== chain
            )
              return
            const name = profile?.name?.trim()
            if (name)
              this.mentionNames = { ...this.mentionNames, [address]: name }
          } catch {
            // The full address remains usable when its profile is unavailable.
          }
        }),
      )
    },
    attachmentOf(image: Element): ChatImageAttachment | undefined {
      const id = image.getAttribute(ATTACHMENT_ATTRIBUTE)
      return this.attachments.find(a => a.id === id)
    },
    /** Points every placeholder at its picture: one object URL per picture, shared. */
    showPictures() {
      const root = this.$el as HTMLElement | undefined
      if (!root?.querySelectorAll) return
      const retained = new Set(this.attachments.map(a => a.data))
      this.urls.forEach((url, data) => {
        if (!retained.has(data)) {
          URL.revokeObjectURL(url)
          this.urls.delete(data)
        }
      })
      root
        .querySelectorAll<HTMLImageElement>(`img[${ATTACHMENT_ATTRIBUTE}]`)
        .forEach(image => {
          const attachment = this.attachmentOf(image)
          if (!attachment) {
            image.remove()
            return
          }
          let url = this.urls.get(attachment.data)
          if (url === undefined) {
            url = URL.createObjectURL(
              new Blob([new Uint8Array(attachment.data)], {
                type: attachment.mimeType,
              }),
            )
            this.urls.set(attachment.data, url)
          }
          if (image.getAttribute('src') !== url) image.setAttribute('src', url)
        })
    },
    clicked(event: MouseEvent) {
      const target = event.target as HTMLElement | null
      const mentionEl = target?.closest<HTMLElement>('[data-mention-address]')
      const mentionAddress = mentionEl?.getAttribute('data-mention-address')
      if (mentionAddress) {
        event.preventDefault()
        void openContactProfile(this.$router, mentionAddress)
        return
      }
      const anchor = target?.closest('a')
      const address = ADDRESS_INFO_HREF.exec(
        anchor?.getAttribute('href') ?? '',
      )?.[1]
      if (address) {
        event.preventDefault()
        void openContactProfile(this.$router, address)
        return
      }
      if (target?.tagName !== 'IMG') return
      const attachment = this.attachmentOf(target)
      if (attachment) this.$emit('imageClick', this.urls.get(attachment.data))
    },
  },
  render(): VNode {
    return withDirectives(
      h(
        'span',
        {
          class: 'chat-message-text',
          onClick: this.clicked,
        },
        this.safeNodes.map((node, idx) => renderSafeVNode(node, idx)),
      ),
      [[vExternalImages]],
    )
  },
})
</script>

<style scoped lang="scss">
.chat-message-text :deep(.chat-mention-chip) {
  display: inline-block;
  padding: 0 0.35em;
  border-radius: 0.375rem;
  font-weight: 600;
  text-decoration: none;
  background: rgba(33, 150, 243, 0.16);
  color: inherit;
  cursor: pointer;
  transition: background-color 0.15s ease;
}

.chat-message-text :deep(.chat-mention-chip:hover) {
  background: rgba(33, 150, 243, 0.26);
}

.chat-message-text :deep(.chat-mention-chip--self) {
  background: rgba(245, 158, 11, 0.26);
  box-shadow: inset 0 0 0 1px rgba(245, 158, 11, 0.6);
}

.chat-message-text :deep(.chat-mention-chip--self:hover) {
  background: rgba(245, 158, 11, 0.36);
}
</style>
