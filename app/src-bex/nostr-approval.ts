import { getActiveBrand } from '../src/config/brand'
import {
  FRANK_NOSTR_APPROVALS_CHANGED,
  FRANK_NOSTR_BRIDGE_CHANNEL,
  describeNostrEventKind,
  type NostrKeyMode,
  type NostrPendingApproval,
} from './nostr-channel'
import {
  onRuntimeMessage,
  sendRuntimeMessage,
  type ExtensionRuntimeScope,
} from './runtime-adapter'

const { productName } = getActiveBrand()

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag)
  if (className) node.className = className
  // textContent only: origins and event content come from untrusted web pages.
  if (text !== undefined) node.textContent = text
  return node
}

function shortPubkey(pubkey: string | undefined): string {
  if (!pubkey) return ''
  return pubkey.length > 20
    ? `${pubkey.slice(0, 10)}…${pubkey.slice(-10)}`
    : pubkey
}

function formatEventPreview(request: NostrPendingApproval): string {
  const event = request.event
  if (!event) return ''
  const date = new Date(event.created_at * 1000)
  const createdDisplay = Number.isFinite(date.getTime())
    ? date.toISOString()
    : `${event.created_at} (Unix timestamp)`
  const lines: string[] = [
    `Kind: ${event.kind} (${describeNostrEventKind(event.kind)})`,
    `Created: ${createdDisplay}`,
    `Tags: ${event.tags.length}`,
  ]
  if (event.tags.length > 0) {
    const previewTags = event.tags
      .slice(0, 5)
      .map(tag => `  [${tag.map(part => JSON.stringify(part)).join(', ')}]`)
    lines.push(...previewTags)
    if (event.tags.length > 5) {
      lines.push(`  … (+${event.tags.length - 5} more)`)
    }
  }
  const contentPreview =
    event.content.length > 1200
      ? `${event.content.slice(0, 1200)}…`
      : event.content
  lines.push('', 'Content:', contentPreview || '(empty)')
  return lines.join('\n')
}

export function mountNostrApprovalPage(
  root: HTMLElement,
  globalScope: ExtensionRuntimeScope = typeof window !== 'undefined'
    ? (window as unknown as ExtensionRuntimeScope)
    : {},
): { refresh: () => Promise<void>; dispose: () => void } {
  const doc = root.ownerDocument
  let busy = false
  let selectedMode: NostrKeyMode = 'site'
  let currentRequestId: string | null = null
  let errorMessage = ''

  const closeWindow = () => {
    try {
      globalScope.close?.()
    } catch {
      // Closing a popup can throw in non-popup test environments.
    }
  }

  async function fetchQueue(): Promise<NostrPendingApproval[]> {
    const response = (await sendRuntimeMessage(
      {
        channel: FRANK_NOSTR_BRIDGE_CHANNEL,
        type: 'nostr-get-pending-approvals',
      },
      globalScope,
    )) as { ok?: boolean; approvals?: NostrPendingApproval[] } | undefined
    return Array.isArray(response?.approvals) ? response.approvals : []
  }

  async function decide(
    request: NostrPendingApproval,
    approved: boolean,
  ): Promise<void> {
    if (busy) return
    busy = true
    errorMessage = ''
    try {
      const response = (await sendRuntimeMessage(
        {
          channel: FRANK_NOSTR_BRIDGE_CHANNEL,
          type: 'nostr-decide-approval',
          requestId: request.id,
          approved,
          mode: request.lockedMode ?? selectedMode,
        },
        globalScope,
      )) as { ok?: boolean; error?: { message?: string } } | undefined
      if (!response?.ok) {
        errorMessage =
          response?.error?.message ||
          `${productName} could not complete the Nostr request.`
      }
    } catch (error) {
      errorMessage =
        error instanceof Error
          ? error.message
          : `${productName} could not complete the Nostr request.`
    } finally {
      busy = false
      await refresh()
    }
  }

  function render(request: NostrPendingApproval, queueLength: number) {
    if (currentRequestId !== request.id) {
      currentRequestId = request.id
      selectedMode = request.lockedMode ?? 'site'
    } else if (request.lockedMode) {
      selectedMode = request.lockedMode
    }
    root.replaceChildren()
    root.className = 'approval-page nostr-approval'

    const header = el(doc, 'header', 'approval-header')
    header.append(el(doc, 'span', 'approval-brand', `${productName} · Nostr`))
    if (queueLength > 1) {
      header.append(el(doc, 'span', 'approval-count', `1 of ${queueLength}`))
    }
    root.append(header)

    const title =
      request.method === 'getPublicKey'
        ? 'Share Nostr public key'
        : 'Sign Nostr event'
    root.append(el(doc, 'h1', 'approval-title', title))
    root.append(el(doc, 'p', 'approval-site', request.origin))

    if (request.lockedMode) {
      const lockedBox = el(doc, 'div', 'approval-persona nostr-locked-mode')
      const modeLabel =
        request.lockedMode === 'shared'
          ? 'Shared Nostr identity'
          : 'Site-specific Nostr key'
      const body = el(doc, 'span', 'approval-persona-body')
      body.append(el(doc, 'span', 'approval-persona-label', modeLabel))
      body.append(
        el(
          doc,
          'span',
          'approval-persona-hint',
          'Signing with the Nostr key mode previously approved for this site.',
        ),
      )
      if (request.lockedPubkey) {
        body.append(
          el(
            doc,
            'code',
            'approval-address',
            shortPubkey(request.lockedPubkey),
          ),
        )
      }
      lockedBox.append(body)
      root.append(lockedBox)
    } else {
      const choices = el(doc, 'div', 'approval-personas')
      const options: readonly {
        mode: NostrKeyMode
        label: string
        hint: string
        pubkey?: string
        testId: string
      }[] = [
        {
          mode: 'site',
          label: 'Site-specific Nostr key',
          hint: 'Unique key derived only for this site. Other sites cannot link your activity here.',
          pubkey: request.sitePubkeyPreview,
          testId: 'nostr-mode-site',
        },
        {
          mode: 'shared',
          label: 'Shared Nostr identity',
          hint: 'Your main Nostr identity across clients. Your profile and followers stay the same.',
          pubkey: request.sharedPubkeyPreview,
          testId: 'nostr-mode-shared',
        },
      ]

      for (const option of options) {
        const label = el(doc, 'label', 'approval-persona')
        const input = el(doc, 'input')
        input.type = 'radio'
        input.name = 'nostr-key-mode'
        input.value = option.mode
        input.checked = selectedMode === option.mode
        input.dataset.testid = option.testId
        input.addEventListener('change', () => {
          selectedMode = option.mode
        })
        const body = el(doc, 'span', 'approval-persona-body')
        body.append(el(doc, 'span', 'approval-persona-label', option.label))
        body.append(el(doc, 'span', 'approval-persona-hint', option.hint))
        if (option.pubkey) {
          body.append(
            el(doc, 'code', 'approval-address', shortPubkey(option.pubkey)),
          )
        } else {
          body.append(
            el(
              doc,
              'span',
              'approval-persona-pending',
              `Unlock ${productName} to derive this key.`,
            ),
          )
        }
        label.append(input, body)
        choices.append(label)
      }
      root.append(choices)
    }

    if (request.method === 'signEvent' && request.event) {
      const preview = el(
        doc,
        'pre',
        'approval-review-summary',
        formatEventPreview(request),
      )
      preview.dataset.testid = 'nostr-event-preview'
      root.append(preview)
    }

    if (errorMessage) {
      const err = el(doc, 'p', 'approval-error', errorMessage)
      err.dataset.testid = 'nostr-approval-error'
      root.append(err)
    }

    const actions = el(doc, 'div', 'approval-actions')
    const rejectBtn = el(doc, 'button', 'approval-reject', 'Reject')
    rejectBtn.type = 'button'
    rejectBtn.dataset.testid = 'nostr-reject'
    rejectBtn.addEventListener('click', () => void decide(request, false))

    const approveBtn = el(doc, 'button', 'approval-approve', 'Approve')
    approveBtn.type = 'button'
    approveBtn.dataset.testid = 'nostr-approve'
    approveBtn.addEventListener('click', () => void decide(request, true))

    actions.append(rejectBtn, approveBtn)
    root.append(actions)
  }

  async function refresh(): Promise<void> {
    let queue: NostrPendingApproval[]
    try {
      queue = await fetchQueue()
    } catch {
      root.replaceChildren()
      root.append(
        el(
          doc,
          'p',
          'approval-error',
          `${productName} could not load the Nostr request.`,
        ),
      )
      return
    }
    if (queue.length === 0) {
      root.replaceChildren()
      closeWindow()
      return
    }
    render(queue[0]!, queue.length)
  }

  const offMessage = onRuntimeMessage(message => {
    const m = message as { channel?: unknown; type?: unknown } | null
    if (
      m?.channel === FRANK_NOSTR_BRIDGE_CHANNEL &&
      m?.type === FRANK_NOSTR_APPROVALS_CHANGED
    ) {
      void refresh()
    }
    return undefined
  }, globalScope)

  void refresh()
  return { refresh, dispose: offMessage }
}
