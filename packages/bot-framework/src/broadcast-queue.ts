import type { MessageItem } from '@frank/cashweb/types/messages'

/** Options for one paced direct-message broadcast. */
export interface BotBroadcastOptions {
  /** Minimum delay between the starts of adjacent sends. Defaults to 1 second. */
  readonly delayMs?: number
  /** Optional per-send stamp override, forwarded to the direct-message wallet. */
  readonly stampValueWei?: bigint
}

export interface BotBroadcastSuccess {
  readonly recipient: string
  readonly status: 'sent'
  readonly messageId: string
}

export interface BotBroadcastFailure {
  readonly recipient: string
  readonly status: 'failed'
  readonly error: string
}

export type BotBroadcastResult = BotBroadcastSuccess | BotBroadcastFailure

export interface BotBroadcastReport {
  readonly total: number
  readonly sent: number
  readonly failed: number
  readonly results: readonly BotBroadcastResult[]
}

export interface BroadcastSend {
  (
    recipient: string,
    items: readonly MessageItem[],
    options: { readonly stampValueWei?: bigint },
  ): Promise<{ readonly payloadDigest: string }>
}

export interface BroadcastQueueClock {
  now(): number
  sleep(milliseconds: number): Promise<void>
}

const systemClock: BroadcastQueueClock = {
  now: () => Date.now(),
  sleep: milliseconds =>
    new Promise(resolve => {
      const timer = setTimeout(resolve, milliseconds)
      timer.unref?.()
    }),
}

/**
 * Serializes broadcasts for one bot wallet and paces every send, including sends from
 * concurrent handler invocations. A failed recipient is reported and does not abort the batch.
 */
export class BroadcastQueue {
  private tail: Promise<void> = Promise.resolve()
  private nextSendAt = 0

  constructor(private readonly clock: BroadcastQueueClock = systemClock) {}

  enqueue(
    recipients: readonly string[],
    items: readonly MessageItem[],
    send: BroadcastSend,
    options: BotBroadcastOptions = {},
  ): Promise<BotBroadcastReport> {
    if (!Array.isArray(recipients) || recipients.length === 0)
      throw new RangeError('Broadcast recipients must be a non-empty array')
    if (recipients.length > 1_000)
      throw new RangeError('A broadcast may contain at most 1000 recipients')
    if (!Array.isArray(items) || items.length === 0)
      throw new RangeError('Broadcast items must be a non-empty array')
    const delayMs = options.delayMs ?? 1_000
    if (!Number.isSafeInteger(delayMs) || delayMs < 0 || delayMs > 60_000)
      throw new RangeError(
        'Broadcast delayMs must be an integer between 0 and 60000',
      )
    if (
      options.stampValueWei !== undefined &&
      (typeof options.stampValueWei !== 'bigint' || options.stampValueWei < 0n)
    )
      throw new RangeError(
        'Broadcast stampValueWei must be a non-negative bigint',
      )

    // Snapshot caller-owned values before the batch waits behind an earlier broadcast.
    const capturedRecipients = [...recipients]
    const capturedItems = structuredClone(items)
    const capturedOptions = Object.freeze({
      ...(options.stampValueWei === undefined
        ? {}
        : { stampValueWei: options.stampValueWei }),
    })
    const run = this.tail.then(() =>
      this.perform(
        capturedRecipients,
        capturedItems,
        send,
        capturedOptions,
        delayMs,
      ),
    )
    this.tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /** Resolves when all batches queued so far have settled. */
  async idle(): Promise<void> {
    await this.tail
  }

  private async perform(
    recipients: readonly string[],
    items: readonly MessageItem[],
    send: BroadcastSend,
    options: { readonly stampValueWei?: bigint },
    delayMs: number,
  ): Promise<BotBroadcastReport> {
    const results: BotBroadcastResult[] = []
    for (const recipient of recipients) {
      const waitMs = Math.max(0, this.nextSendAt - this.clock.now())
      if (waitMs > 0) await this.clock.sleep(waitMs)
      this.nextSendAt = this.clock.now() + delayMs
      try {
        const sent = await send(recipient, items, options)
        results.push({
          recipient,
          status: 'sent',
          messageId: sent.payloadDigest,
        })
      } catch (error) {
        results.push({
          recipient,
          status: 'failed',
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return {
      total: recipients.length,
      sent: results.filter(result => result.status === 'sent').length,
      failed: results.filter(result => result.status === 'failed').length,
      results,
    }
  }
}
