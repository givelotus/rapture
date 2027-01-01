import {
  computeInnerMessageSigningHash,
  deriveEpochKeys,
  deriveIdentityMemberEpochPublicKey,
  deriveIdentityMemberEpochTweak,
  epochAuthorityHeader,
  hexToBytes,
  openGroupMessage,
  sealGroupMessage,
  verifyEpochAuthorityChain,
  type GroupEpochKeys,
  type GroupRoster,
  type SealedGroupMessageEnvelope,
} from '@frank/cashweb/groups/group-crypto'
import {
  GroupRelayClient,
  openGroupEpochCertificate,
  type FetchGroupMessagesResponse,
  type SendGroupMessageResponse,
  type StoredGroupMessageWire,
} from '@frank/cashweb/groups/group-relay-client'
import type { GroupEpochCertificate } from '@frank/cashweb/groups/types'
import type {
  GroupWritePaymentWire,
  GroupWritePolicy,
  StoredGroupWritePayment,
} from '@frank/cashweb/groups/group-write-payment'
import type { MessageItem } from '@frank/cashweb/types/messages'
import type {
  GroupControlItem,
  GroupWelcomeItem,
} from '@frank/group-messaging/types'
import {
  deliverPaidGroupWrite,
  type GroupWritePayer,
  type LotusGroupWritePayer,
} from '@frank/group-messaging/groups/write-payment'
import {
  buildLotusGroupRelayStamp,
  buildLotusGroupWriteBurn,
} from '@frank/wallet/lotus/group-write-payer'
import type { LotusWallet } from '@frank/wallet/lotus/wallet'
import type { MessageItemRegistry } from '@frank/cashweb/message-items/registry'
import {
  encodeItemFrames,
  decodeItemFrames,
} from '@frank/wallet/message-item-plugins/wire'
import {
  encodeFrame,
  standaloneItemBudget,
  TYPE_MESSAGE_CONTENT_REVISION,
  validateFrame,
} from '@frank/codec'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'ethers'
import { secp256k1 } from '@noble/curves/secp256k1'
import { tweakAddPrivateKey } from '@frank/nakamoto'
import type { BotStateStore } from './types'
import type {
  BotGroupMember,
  BotGroupMessageContext,
  BotGroupMetadata,
  BotGroupSendOptions,
  BotGroupSendResult,
} from './types'

interface StoredEpoch {
  readonly frame: GroupEpochCertificate
  readonly epochSecretHex: string
  readonly roster: GroupRoster
}

interface StoredOutbox {
  readonly messageId: string
  readonly envelope: SealedGroupMessageEnvelope
  readonly maxPriceWei?: string
  readonly payment?: StoredGroupWritePayment
}

interface StoredGroup {
  readonly groupId: string
  readonly currentEpoch: number
  readonly epochs: Readonly<Record<string, StoredEpoch>>
  readonly cursor: number
  readonly handledMessageIds: readonly string[]
  readonly outbox: Readonly<Record<string, StoredOutbox>>
}

export interface GroupRelayClientLike {
  getWritePolicy(
    groupIdHex: string,
    groupPubKeyHex?: string,
  ): Promise<GroupWritePolicy>
  sendGroupMessage(
    groupIdHex: string,
    envelope: SealedGroupMessageEnvelope,
    payment: GroupWritePaymentWire,
    relayStamp?: GroupWritePaymentWire,
  ): Promise<SendGroupMessageResponse>
  fetchGroupMessages(
    groupIdHex: string,
    readTokenHex: string,
    afterSeq?: number,
    limit?: number,
  ): Promise<FetchGroupMessagesResponse>
}

export interface BotGroupRuntimeOptions {
  readonly state: BotStateStore
  readonly identity: {
    readonly address: { readonly raw: string }
    readonly compressedPubKey: Uint8Array
  }
  readonly messageItems: MessageItemRegistry
  readonly wallet: GroupWritePayer
  readonly lotusRuntimeForNetwork: (
    network: string,
  ) => Promise<{ readonly wallet: LotusWallet } | undefined>
  readonly onGroupMessage?: (
    event: Omit<BotGroupMessageContext, 'reply'>,
  ) => Promise<void>
  readonly onError?: (error: unknown, context: string) => void
  readonly clientFactory?: (homeRelay: string) => GroupRelayClientLike
}

function canonicalGroupId(value: string): string {
  const groupId = value
    .trim()
    .replace(/^group:/i, '')
    .toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(groupId))
    throw new Error('Invalid group identifier')
  return groupId
}

function publicGroupId(groupIdHex: string): string {
  return `group:${groupIdHex}`
}

function metadataFor(groupIdHex: string, epoch: StoredEpoch): BotGroupMetadata {
  return {
    groupId: publicGroupId(groupIdHex),
    name: epoch.roster.groupName,
    homeRelay: epoch.roster.homeRelay,
    epoch: epoch.frame.epoch,
    members: epoch.roster.members.map<BotGroupMember>(member => ({
      memberIndex: member.index,
      address: member.address,
      identityPubkeyHex: member.identityPubKeyHex,
      epochSigningPubkeyHex: member.epochSigningPubKeyHex,
      role: member.role === 'admin' ? 'admin' : 'member',
    })),
  }
}

interface GroupLaneContext {
  readonly groupId: string
  active: boolean
}

/** Durable shared-mailbox membership, inbound cursor and paid outbound writes for one bot. */
export class BotGroupRuntime {
  private readonly store: BotStateStore
  private readonly states = new Map<string, StoredGroup>()
  private readonly clients = new Map<string, GroupRelayClientLike>()
  private readonly groupLanes = new Map<string, Promise<void>>()
  private readonly laneContext = new AsyncLocalStorage<GroupLaneContext>()
  private indexLoaded = false
  private groupIds: string[] = []

  constructor(private readonly options: BotGroupRuntimeOptions) {
    this.store = options.state.sublevel('groups')
  }

  async getGroup(groupId: string): Promise<BotGroupMetadata | undefined> {
    const clean = canonicalGroupId(groupId)
    const state = await this.load(clean)
    if (!state) return undefined
    return metadataFor(clean, state.epochs[String(state.currentEpoch)])
  }

  async listGroups(): Promise<readonly BotGroupMetadata[]> {
    await this.loadIndex()
    const groups: BotGroupMetadata[] = []
    for (const groupId of this.groupIds) {
      const state = await this.load(groupId)
      if (state)
        groups.push(
          metadataFor(groupId, state.epochs[String(state.currentEpoch)]),
        )
    }
    return groups
  }

  /** Apply authenticated group welcome/control items carried by an already-opened DM. */
  async ingestDirectItems(items: readonly MessageItem[]): Promise<void> {
    for (const item of items) {
      try {
        if (item.type === 'group-welcome')
          await this.acceptWelcome(item as GroupWelcomeItem)
        else if (item.type === 'group-control')
          await this.acceptControl(item as GroupControlItem)
      } catch (error) {
        this.options.onError?.(error, `Ignored invalid ${item.type} item`)
      }
    }
  }

  /** Drain every joined group's durable relay cursor and retry persisted outbound writes. */
  async pollAll(): Promise<void> {
    await this.loadIndex()
    for (const groupId of [...this.groupIds]) {
      await this.serial(groupId, async () => {
        const state = await this.load(groupId)
        if (!state) return
        for (const outbox of Object.values(state.outbox)) {
          try {
            await this.deliver(groupId, outbox.messageId)
          } catch (error) {
            this.options.onError?.(
              error,
              `Group ${publicGroupId(groupId)} outbound write remains queued`,
            )
          }
        }
        try {
          await this.fetchNew(groupId)
        } catch (error) {
          this.options.onError?.(
            error,
            `Group ${publicGroupId(groupId)} mailbox poll failed`,
          )
        }
      })
    }
  }

  async sendGroupMessage(
    groupId: string,
    items: MessageItem[],
    options: BotGroupSendOptions = {},
  ): Promise<BotGroupSendResult> {
    const clean = canonicalGroupId(groupId)
    if (!Array.isArray(items) || items.length === 0)
      throw new RangeError('Group message items must be a non-empty array')
    if (
      options.maxPriceWei !== undefined &&
      (typeof options.maxPriceWei !== 'bigint' || options.maxPriceWei < 0n)
    )
      throw new RangeError('Group maxPriceWei must be a non-negative bigint')
    const capturedItems = structuredClone(items)
    let result: BotGroupSendResult | undefined
    await this.serial(clean, async () => {
      const state = await this.requireGroup(clean)
      const storedEpoch = state.epochs[String(state.currentEpoch)]
      const member = storedEpoch.roster.members.find(
        entry =>
          entry.address.toLowerCase() ===
          this.options.identity.address.raw.toLowerCase(),
      )
      if (!member)
        throw new Error(`Bot is not a member of ${publicGroupId(clean)}`)
      const epochKeys = this.epochKeys(clean, storedEpoch)
      const payload = this.encodeItems(capturedItems)
      const timestampMs = Date.now()
      const nonce = randomBytes(24)
      const senderEpochPublicKey = deriveIdentityMemberEpochPublicKey(
        this.options.identity.compressedPubKey,
        clean,
        storedEpoch.frame.epoch,
      )
      const digest = computeInnerMessageSigningHash({
        groupIdHex: clean,
        epoch: storedEpoch.frame.epoch,
        senderIndex: member.index,
        senderEpochPubKey: senderEpochPublicKey,
        timestampMs,
        payload,
      })
      const senderSignature = this.signMemberDigest(
        clean,
        storedEpoch.frame.epoch,
        digest,
      )
      const envelope = sealGroupMessage({
        epochKeys,
        senderIndex: member.index,
        payload,
        senderAddress: member.address,
        timestampMs,
        nonce,
        senderEpochPublicKey,
        senderSignature,
      })
      const messageId = Buffer.from(digest).toString('hex')
      await this.update(clean, current => ({
        ...current,
        outbox: {
          ...current.outbox,
          [messageId]: {
            messageId,
            envelope,
            ...(options.maxPriceWei === undefined
              ? {}
              : { maxPriceWei: options.maxPriceWei.toString() }),
          },
        },
      }))
      result = await this.deliver(clean, messageId)
    })
    if (!result) throw new Error('Group message was not sent')
    return result
  }

  private async acceptWelcome(item: GroupWelcomeItem): Promise<void> {
    const groupId = canonicalGroupId(item.groupId)
    const epoch = this.openEpoch(groupId, item.epochFrame, item.epochSecretHex)
    if (
      item.epoch !== epoch.frame.epoch ||
      item.groupPubKey !== epoch.frame.group_pubkey
    )
      throw new Error('Group welcome metadata mismatch')
    const member = epoch.roster.members[item.memberIndex]
    if (
      !member ||
      member.index !== item.memberIndex ||
      member.address.toLowerCase() !==
        this.options.identity.address.raw.toLowerCase()
    )
      throw new Error('Group welcome is not for this bot')
    const existing = await this.load(groupId)
    if (existing && existing.currentEpoch > epoch.frame.epoch) {
      await this.update(groupId, current => ({
        ...current,
        epochs: { ...current.epochs, [String(epoch.frame.epoch)]: epoch },
      }))
      return
    }
    if (existing) {
      const previous = existing.epochs[String(existing.currentEpoch)]
      if (
        epoch.frame.epoch !== previous.frame.epoch &&
        !verifyEpochAuthorityChain({
          groupIdHex: groupId,
          groupPubKeyHex: epoch.frame.group_pubkey,
          trustedPrefix: epochAuthorityHeader(previous.frame),
          chain: [epoch.frame],
        })
      )
        throw new Error('Group welcome does not extend the trusted epoch')
    }
    await this.update(groupId, current => ({
      ...(current ?? {
        groupId,
        cursor: 0,
        handledMessageIds: [],
        outbox: {},
      }),
      currentEpoch: epoch.frame.epoch,
      epochs: { ...current?.epochs, [String(epoch.frame.epoch)]: epoch },
    }))
  }

  private async acceptControl(item: GroupControlItem): Promise<void> {
    const groupId = canonicalGroupId(item.groupId)
    const state = await this.requireGroup(groupId)
    const previous = state.epochs[String(state.currentEpoch)]
    if (
      item.epoch !== previous.frame.epoch + 1 ||
      item.prevEpochHash !== previous.frame.epoch_hash ||
      item.authoritySigHex !== item.epochFrame.authority_sig ||
      !item.epochSecretHex ||
      !verifyEpochAuthorityChain({
        groupIdHex: groupId,
        groupPubKeyHex: previous.frame.group_pubkey,
        trustedPrefix: epochAuthorityHeader(previous.frame),
        chain: [item.epochFrame],
      })
    )
      throw new Error('Invalid group epoch transition')
    const epoch = this.openEpoch(groupId, item.epochFrame, item.epochSecretHex)
    await this.update(groupId, current => ({
      ...current,
      currentEpoch: epoch.frame.epoch,
      epochs: { ...current.epochs, [String(epoch.frame.epoch)]: epoch },
    }))
  }

  private openEpoch(
    groupId: string,
    frame: GroupEpochCertificate,
    epochSecretHex: string,
  ): StoredEpoch {
    const { roster } = openGroupEpochCertificate({
      groupIdHex: groupId,
      groupPubKeyHex: frame.group_pubkey,
      epochSecretHex,
      certificate: frame,
      expectedEpoch: frame.epoch,
    })
    return { frame, epochSecretHex, roster }
  }

  private epochKeys(groupId: string, epoch: StoredEpoch): GroupEpochKeys {
    return deriveEpochKeys(
      hexToBytes(epoch.epochSecretHex),
      groupId,
      epoch.frame.epoch,
    )
  }

  private signMemberDigest(
    groupId: string,
    epoch: number,
    digest: Uint8Array,
  ): Uint8Array {
    const identity = this.options.identity as typeof this.options.identity & {
      toNakamotoPrivateKey?: () => Parameters<typeof tweakAddPrivateKey>[0]
    }
    if (!identity.toNakamotoPrivateKey)
      throw new Error('Bot identity cannot derive a group member signing key')
    const root = identity.toNakamotoPrivateKey()
    const tweak = deriveIdentityMemberEpochTweak(
      identity.compressedPubKey,
      groupId,
      epoch,
    )
    const derived = tweakAddPrivateKey(root, tweak)
    try {
      if (!derived.ok) throw new Error('Invalid group member signing key')
      return secp256k1
        .sign(digest, derived.value.bytes, { lowS: true })
        .toCompactRawBytes()
    } finally {
      root.bytes.fill(0)
      tweak.fill(0)
      if (derived.ok) derived.value.bytes.fill(0)
    }
  }

  private async fetchNew(groupId: string): Promise<void> {
    for (;;) {
      const state = await this.requireGroup(groupId)
      const epoch = state.epochs[String(state.currentEpoch)]
      const client = this.client(epoch.roster.homeRelay)
      const fetched = await client.fetchGroupMessages(
        groupId,
        this.epochKeys(groupId, epoch).readTokenHex,
        state.cursor,
        100,
      )
      for (const row of fetched.messages) {
        if (row.server_seq <= state.cursor) continue
        await this.handleRow(groupId, row)
      }
      if (fetched.messages.length < 100) return
    }
  }

  private async handleRow(
    groupId: string,
    row: StoredGroupMessageWire,
  ): Promise<void> {
    const state = await this.requireGroup(groupId)
    const epoch = state.epochs[String(row.epoch)]
    if (!epoch)
      throw new Error(
        `Group ${publicGroupId(groupId)} epoch ${row.epoch} is not yet known`,
      )
    let opened: ReturnType<typeof openGroupMessage>
    let items: MessageItem[]
    try {
      opened = openGroupMessage({
        envelope: row,
        epochKeys: this.epochKeys(groupId, epoch),
        roster: epoch.roster,
      })
      items = this.decodeItems(opened.payload)
    } catch (error) {
      // A malformed relay row is not a bot message. Advance past it without acknowledging it
      // to the handler, so one poisoned row cannot permanently block the shared mailbox.
      this.options.onError?.(
        error,
        `Skipped invalid group message ${publicGroupId(groupId)}#${row.server_seq}`,
      )
      await this.advanceCursor(groupId, row.server_seq)
      return
    }
    if (state.handledMessageIds.includes(opened.innerDigestHex)) {
      await this.advanceCursor(groupId, row.server_seq)
      return
    }
    if (
      opened.senderAddress.toLowerCase() !==
      this.options.identity.address.raw.toLowerCase()
    ) {
      const member = epoch.roster.members.find(
        entry => entry.index === opened.senderIndex,
      )
      if (!member) throw new Error('Opened group sender is missing from roster')
      await this.options.onGroupMessage?.({
        groupId: publicGroupId(groupId),
        messageId: opened.innerDigestHex,
        senderAddress: opened.senderAddress,
        senderMemberIndex: opened.senderIndex,
        epoch: opened.epoch,
        seq: row.server_seq,
        timestampMs: opened.timestampMs,
        items,
        group: metadataFor(groupId, epoch),
      })
    }
    await this.update(groupId, current => ({
      ...current,
      cursor: Math.max(current.cursor, row.server_seq),
      handledMessageIds: [
        ...current.handledMessageIds,
        opened.innerDigestHex,
      ].slice(-500),
    }))
  }

  private async advanceCursor(groupId: string, cursor: number): Promise<void> {
    await this.update(groupId, current => ({
      ...current,
      cursor: Math.max(current.cursor, cursor),
    }))
  }

  private async deliver(
    groupId: string,
    messageId: string,
  ): Promise<BotGroupSendResult> {
    const state = await this.requireGroup(groupId)
    const outbox = state.outbox[messageId]
    if (!outbox) throw new Error('Group outbound write is missing')
    const epoch = state.epochs[String(outbox.envelope.epoch)]
    if (!epoch) throw new Error('Group outbound write epoch is missing')
    const client = this.client(epoch.roster.homeRelay)
    const delivery = await deliverPaidGroupWrite({
      groupIdHex: groupId,
      envelope: outbox.envelope,
      stored: outbox.payment,
      maxPriceWei:
        outbox.maxPriceWei === undefined
          ? undefined
          : BigInt(outbox.maxPriceWei),
      policy: () => client.getWritePolicy(groupId, epoch.frame.group_pubkey),
      persist: async payment => {
        await this.update(groupId, current => {
          const pending = current.outbox[messageId]
          if (!pending) throw new Error('Group outbound write disappeared')
          return {
            ...current,
            outbox: {
              ...current.outbox,
              [messageId]: { ...pending, payment },
            },
          }
        })
      },
      wallet: this.options.wallet,
      lotusWallet: async network => {
        const runtime = await this.options.lotusRuntimeForNetwork(network)
        if (!runtime) return undefined
        return this.lotusPayer(runtime.wallet)
      },
      submit: (payment, relayStamp) =>
        client.sendGroupMessage(groupId, outbox.envelope, payment, relayStamp),
    })
    if (delivery.state !== 'delivered') {
      await this.update(groupId, current => {
        const { [messageId]: _, ...remaining } = current.outbox
        return { ...current, outbox: remaining }
      })
      if (delivery.state === 'refused')
        throw delivery.error ?? new Error('Group write was refused')
      throw new Error('Group write was discarded')
    }
    await this.update(groupId, current => {
      const { [messageId]: _, ...remaining } = current.outbox
      return { ...current, outbox: remaining }
    })
    return {
      groupId: publicGroupId(groupId),
      messageId,
      epoch: delivery.receipt.epoch,
      seq: delivery.receipt.server_seq,
      settled: delivery.settled,
      paymentTxHash: delivery.receipt.payment_tx_hash,
    }
  }

  private lotusPayer(wallet: LotusWallet): LotusGroupWritePayer {
    return {
      chainIdentifier: wallet.chainIdentifier,
      buildBurn: params => buildLotusGroupWriteBurn({ wallet, ...params }),
      buildRelayStamp: params =>
        buildLotusGroupRelayStamp({ wallet, ...params }),
      markSubmitted: txid => wallet.markRelaySubmitted(txid),
      releaseIfUnknown: txid => wallet.releaseIfUnknown(txid),
    }
  }

  private encodeItems(items: MessageItem[]): Uint8Array {
    return encodeFrame(
      {
        typeId: TYPE_MESSAGE_CONTENT_REVISION,
        schemaVersion: 1,
        minReaderVersion: 1,
      },
      new Map<number, string | Uint8Array[]>([
        [0, 'frank'],
        [1, encodeItemFrames(this.options.messageItems, items)],
      ]),
    )
  }

  private decodeItems(payload: Uint8Array): MessageItem[] {
    const frame = validateFrame(payload)
    if (
      frame.kind !== 'parsed' ||
      frame.typed?.type !== TYPE_MESSAGE_CONTENT_REVISION
    )
      throw new Error('Invalid group message content')
    return decodeItemFrames(
      this.options.messageItems,
      frame.typed.items,
      standaloneItemBudget(),
    )
  }

  private client(homeRelay: string): GroupRelayClientLike {
    let client = this.clients.get(homeRelay)
    if (!client) {
      client = this.options.clientFactory
        ? this.options.clientFactory(homeRelay)
        : new GroupRelayClient(homeRelay)
      this.clients.set(homeRelay, client)
    }
    return client
  }

  private async serial(
    groupId: string,
    run: () => Promise<void>,
  ): Promise<void> {
    // A group handler is invoked while its mailbox lane is held. Its reply must join the work
    // already in progress, rather than wait on that same lane and deadlock the poll. The active
    // bit keeps detached work from bypassing the lane after the handler has returned.
    const current = this.laneContext.getStore()
    if (current?.groupId === groupId && current.active) {
      await run()
      return
    }
    const previous = this.groupLanes.get(groupId) ?? Promise.resolve()
    const context: GroupLaneContext = { groupId, active: true }
    const execute = () =>
      this.laneContext.run(context, async () => {
        try {
          await run()
        } finally {
          context.active = false
        }
      })
    const next = previous.then(execute, execute)
    this.groupLanes.set(groupId, next)
    try {
      await next
    } finally {
      if (this.groupLanes.get(groupId) === next) this.groupLanes.delete(groupId)
    }
  }

  private async requireGroup(groupId: string): Promise<StoredGroup> {
    const state = await this.load(groupId)
    if (!state) throw new Error(`Unknown group ${publicGroupId(groupId)}`)
    return state
  }

  private async load(groupId: string): Promise<StoredGroup | undefined> {
    const cached = this.states.get(groupId)
    if (cached) return cached
    const raw = await this.store.get(`group:${groupId}`)
    if (!raw) return undefined
    const state = JSON.parse(raw) as StoredGroup
    this.states.set(groupId, state)
    return state
  }

  private async update(
    groupId: string,
    change: (current: StoredGroup) => StoredGroup,
  ): Promise<void> {
    const next = change(
      (await this.load(groupId)) ?? {
        groupId,
        currentEpoch: 0,
        epochs: {},
        cursor: 0,
        handledMessageIds: [],
        outbox: {},
      },
    )
    await this.store.put(`group:${groupId}`, JSON.stringify(next))
    this.states.set(groupId, next)
    if (!this.groupIds.includes(groupId)) {
      this.groupIds.push(groupId)
      await this.store.put('index', JSON.stringify(this.groupIds))
    }
  }

  private async loadIndex(): Promise<void> {
    if (this.indexLoaded) return
    this.indexLoaded = true
    const raw = await this.store.get('index')
    this.groupIds = raw ? (JSON.parse(raw) as string[]) : []
  }
}
