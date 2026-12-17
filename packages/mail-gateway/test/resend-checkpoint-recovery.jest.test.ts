import { createHash, createHmac } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DirectMessageClient } from '@frank/wallet/chain/active-chain'
import { createEvmChain } from '@frank/wallet/chain/evm-chain'
import { registrySpendRule } from '@frank/wallet/chain/evm-spend-rule'
import {
  loadGatewayWalletRoots,
  openGatewayWallet,
  provisionGatewayWalletAdmission,
} from '../src/host/gateway-wallet'
import { generateGatewayRoots } from '../src/host/gateway-roots-generator'
import { ResendWebhookHttp } from '../src/host/resend-webhook-http'
import { CreditLedger } from '../src/ledger/credit-ledger'
import { MailJournal } from '../src/ledger/mail-journal'
import { mailKey } from '../src/rfc/mail-keys'
import { replyAlias } from '../src/relay/journaled-frank-outbound'
import {
  JournaledInboundSend,
  type InboundAdmission,
} from '../src/relay/journaled-inbound-send'
import { createIssuedMailboxLookup } from '../src/smtp/issued-mailbox-lookup'
import {
  createResendInboundPort,
  ResendInboundWebhook,
} from '../src/smtp/resend-inbound-webhook'
import { LocalFsBlobStore } from '../src/storage/local-fs-blob-store'

const DOMAIN = 'gateway.example.test'
const RAW_ORIGIN = 'https://raw.example.test'
const CUSTOMER = `0x${'a'.repeat(40)}`
const SENDER = 'sender@example.test'
const THREAD_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const THREAD_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const STAMP = 1000n
const WEBHOOK_KEY = Buffer.alloc(32, 21)
const sha256 = (bytes: string | Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')

function fixture(id: string, to: string, inReplyTo?: string) {
  const messageId = `<${id}@example.test>`
  const raw = Buffer.from(
    [
      `From: ${SENDER}`,
      `To: ${to}`,
      `Message-ID: ${messageId}`,
      'Subject: Same subject',
      ...(inReplyTo
        ? [`In-Reply-To: ${inReplyTo}`, `References: ${inReplyTo}`]
        : []),
      '',
      `Body for ${id}`,
    ].join('\r\n'),
  )
  const payload = JSON.stringify({
    type: 'email.received',
    data: { email_id: id, to: [to] },
  })
  const eventId = `msg_${id}`
  const timestamp = Math.floor(Date.now() / 1000).toString()
  const signature = createHmac('sha256', WEBHOOK_KEY)
    .update(`${eventId}.${timestamp}.${payload}`)
    .digest('base64')
  const request = {
    method: 'POST',
    body: payload,
    headers: {
      'svix-id': eventId,
      'svix-timestamp': timestamp,
      'svix-signature': `v1,${signature}`,
    },
  }
  return { id, to, raw, request, messageId }
}

function queued(admissions: InboundAdmission[], duplicate: boolean) {
  return admissions.map(admission => {
    if (admission.kind !== 'queued')
      throw new Error(`Expected queued mail, got ${admission.kind}`)
    expect(admission.duplicate).toBe(duplicate)
    return admission.slot
  })
}

it('restores a populated Resend checkpoint and replays the original paid threads without spending again', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'rapture-resend-restore-'))
  const source = join(temp, 'source')
  const restored = join(temp, 'restored')
  const rootFile = join(temp, 'roots.json')
  const backupDir = join(temp, 'operator-backup')
  const walletConfig = (store: string) =>
    ({
      chainIdentifier: 'monad-testnet',
      rpcChain: 'monad-testnet',
      networkId: 'monad-testnet',
      ...registrySpendRule('monad-testnet'),
      networkTag: 'MONT',
      chainId: 10143,
      walletStorageLocation: join(store, 'wallet'),
      requireBoundWalletState: true,
      walletStateExists: existsSync,
      relayBaseUrl: 'http://127.0.0.1:1',
      stampBurnAddress: '0x000000000000000000000000000000000000dEaD',
      defaultStampValueWei: STAMP,
      defaultTopicVoteValueWei: 1n,
      subAccountPoolSize: 2,
    }) as const

  let gateway: Awaited<ReturnType<typeof openGatewayWallet>> | undefined
  let activeLedger: CreditLedger | undefined
  let webhook: ResendWebhookHttp | undefined

  async function stop() {
    try {
      await webhook?.stop()
    } finally {
      webhook = undefined
      try {
        activeLedger?.sqlite?.close()
      } finally {
        activeLedger = undefined
        await gateway?.close()
        gateway = undefined
      }
    }
  }

  try {
    mkdirSync(backupDir, { mode: 0o700 })
    const identity = generateGatewayRoots({
      primaryFile: rootFile,
      backupFile: join(backupDir, 'roots.json'),
    })
    const roots = loadGatewayWalletRoots(rootFile)
    try {
      const created = await createEvmChain(walletConfig(source)).createWallet(
        roots,
      )
      await created.close()
    } finally {
      for (const root of Object.values(roots)) root.bytes.fill(0)
    }
    const initial = await provisionGatewayWalletAdmission({
      rootFile,
      expectedIdentityAddress: identity,
      chain: walletConfig(source),
    })
    const salt = initial.replyAliasSalt()
    await initial.close()

    const aliasA = replyAlias(salt, CUSTOMER, THREAD_A)
    const aliasB = replyAlias(salt, CUSTOMER, THREAD_B)
    const first = fixture('first', `${aliasA}@${DOMAIN}`)
    const mail = [
      first,
      fixture('second', `${aliasB}@${DOMAIN}`),
      fixture('reply', `${aliasA}@${DOMAIN}`, first.messageId),
    ]
    const receiving = new Map(mail.map(item => [item.id, item]))

    const payments: {
      messageId: string | Uint8Array | undefined
      stamp: bigint | undefined
    }[] = []
    let pendingDigest: string | undefined
    // The wallet and journal are real. Only the transport that would submit an
    // envelope and spend testnet funds is substituted.
    const send = jest.fn(
      async (request: Parameters<DirectMessageClient['send']>[0]) => {
        const payloadDigest = sha256(String(request.messageId))
        await request.onEnvelopeDurable?.(payloadDigest)
        payments.push({
          messageId: request.messageId,
          stamp: request.stampValue,
        })
        const item = request.items[0]
        if (item.type === 'email' && item.messageId === mail[2].messageId)
          pendingDigest = payloadDigest
        return {
          payloadDigest,
          stampValueWei: STAMP,
          stampPayments: [],
          preparationTxHashes: [],
        }
      },
    )
    const reconcileAttempts = jest.fn(
      async ({
        payloadDigests,
      }: Parameters<DirectMessageClient['reconcileAttempts']>[0]) =>
        Object.fromEntries(
          payloadDigests.map(digest => [
            digest,
            digest === pendingDigest
              ? ('live' as const)
              : ('delivered' as const),
          ]),
        ),
    )

    async function open(store: string) {
      gateway = await openGatewayWallet({
        rootFile,
        expectedIdentityAddress: identity,
        chain: walletConfig(store),
      })
      const blobStore = new LocalFsBlobStore({
        storageDir: join(store, 'blobs'),
      })
      const ledger = (activeLedger = new CreditLedger(
        join(store, 'mail.sqlite'),
        blobStore,
      ))
      const journal = new MailJournal(ledger, {
        chainIdentifier: 'monad-testnet',
        gatewayAccount: gateway.identityAddress.toLowerCase(),
        gatewayDomain: DOMAIN,
      })
      const sender = new JournaledInboundSend({
        chain: {
          ...gateway.chain,
          directMessages: {
            ...gateway.chain.directMessages,
            send,
            reconcileAttempts,
          },
        },
        wallet: gateway.wallet,
        ledger,
        journal,
        blobStore,
      })
      const admissions = jest.spyOn(sender, 'admit')
      const importer = new ResendInboundWebhook({
        port: {
          verify: createResendInboundPort('re_local_fixture').verify,
          retrieve: async id => {
            const item = receiving.get(id)
            if (!item) throw new Error('No local receiving fixture')
            return {
              id,
              from: SENDER,
              received_for: [item.to],
              authentication: { dmarc: 'pass' },
              raw: { download_url: `${RAW_ORIGIN}/${id}` },
            }
          },
        },
        webhookSecret: `whsec_${WEBHOOK_KEY.toString('base64')}`,
        gatewayDomain: DOMAIN,
        rawOrigins: [RAW_ORIGIN],
        issuedMailboxLookup: createIssuedMailboxLookup(journal),
        sender,
        stampValue: STAMP,
        fetcher: async url => {
          const item = receiving.get(new URL(String(url)).pathname.slice(1))
          if (!item) throw new Error('No local raw fixture')
          return new Response(Uint8Array.from(item.raw))
        },
      })
      const http = (webhook = new ResendWebhookHttp({
        importer,
        host: '127.0.0.1',
        port: 0,
      }))
      await http.start()
      return { ledger, journal, blobStore, sender, http, admissions }
    }

    let host = await open(source)
    host.journal.issueMailbox({
      localPart: aliasA,
      scopeAccount: CUSTOMER,
      conversationId: THREAD_A,
    })
    host.journal.issueMailbox({
      localPart: aliasB,
      scopeAccount: CUSTOMER,
      conversationId: THREAD_B,
    })
    host.ledger.addCredits(SENDER, 1, 'fixture-opening-credit')
    const post = (request: typeof first.request) =>
      fetch(`${host.http.address()}/webhooks/resend`, request)
    expect(
      (await post({ ...first.request, body: `${first.request.body} ` })).status,
    ).toBe(401)
    expect(host.admissions).not.toHaveBeenCalled()
    for (const item of mail) expect((await post(item.request)).status).toBe(204)
    const original = queued(
      host.admissions.mock.results.map(result => result.value),
      false,
    )
    expect(original.map(slot => slot.conversationId)).toEqual([
      THREAD_A,
      THREAD_B,
      THREAD_A,
    ])
    for (const [index, slot] of original.entries()) {
      await expect(host.sender.resume(slot.slotId)).resolves.toBe(
        index === 2 ? 'pending' : 'delivered',
      )
    }
    const recorded = original.map(slot =>
      host.journal.findFrankSend(slot.slotId),
    )
    expect(recorded.map(slot => slot?.state)).toEqual([
      'delivered',
      'delivered',
      'linked',
    ])
    expect(recorded.map(slot => slot?.payloadDigest)).toEqual(
      original.map(slot => sha256(slot.frankMessageId)),
    )
    expect(payments).toEqual(
      original.map(slot => ({ messageId: slot.frankMessageId, stamp: STAMP })),
    )

    // Webhook imports keep RFC822 bytes inline. Add a real blob-backed row
    // through the journal API to exercise both supported storage forms.
    const blob = fixture('blob', first.to).raw
    const blobDigest = sha256(blob)
    const blobMailKey = mailKey(blob)
    await host.blobStore.put(blobDigest, blob)
    expect(
      host.journal.admitInboundEmail({
        scopeAccount: CUSTOMER,
        mailKey: blobMailKey,
        dataSha256: blobDigest,
        senderEmail: SENDER,
        stampValue: String(STAMP),
        raw: { kind: 'blob', sha256: blobDigest },
      }).kind,
    ).toBe('admitted')

    const credits = host.ledger.getBalance(SENDER)
    expect(credits).toBe(1)
    const counts = () =>
      host.ledger
        .sqlite!.prepare(
          'SELECT (SELECT COUNT(*) FROM inbound_email) AS mail, (SELECT COUNT(*) FROM frank_send) AS slots, ' +
            '(SELECT COUNT(*) FROM mail_thread) AS threads, (SELECT COUNT(*) FROM transactions) AS credits',
        )
        .get()
    const expectedCounts = { mail: 4, slots: 3, threads: 2, credits: 2 }
    expect(counts()).toEqual(expectedCounts)

    await stop()
    cpSync(source, restored, { recursive: true })
    renameSync(source, join(temp, 'retired-source'))
    host = await open(restored)

    expect(gateway!.identityAddress).toBe(identity)
    expect(gateway!.replyAliasSalt()).toEqual(salt)
    expect(host.ledger.sqlite!.prepare('PRAGMA quick_check').get()).toEqual({
      quick_check: 'ok',
    })
    expect(host.journal.findInboundEmail(CUSTOMER, blobMailKey)?.raw).toEqual({
      kind: 'blob',
      sha256: blobDigest,
    })
    expect(await host.blobStore.get(blobDigest)).toEqual(Uint8Array.from(blob))
    expect(counts()).toEqual(expectedCounts)

    for (const item of mail) expect((await post(item.request)).status).toBe(204)
    expect(
      queued(
        host.admissions.mock.results.map(result => result.value),
        true,
      ),
    ).toEqual(recorded)
    expect(
      host.journal.findConversationByThreadHeaders({
        scopeAccount: CUSTOMER,
        inReplyTo: mail[2].messageId,
      }),
    ).toBe(THREAD_A)
    expect(
      host.journal.findConversationByThreadHeaders({
        scopeAccount: CUSTOMER,
        inReplyTo: mail[1].messageId,
      }),
    ).toBe(THREAD_B)
    for (const [index, slot] of original.entries()) {
      const key = slot.sourceKey.split(':')[1]
      const raw = host.journal.findInboundEmail(CUSTOMER, key)?.raw
      expect(raw).toEqual({
        kind: 'inline',
        bytes: Uint8Array.from(mail[index].raw),
      })
      expect(host.journal.findMailMessage(CUSTOMER, key)).toMatchObject({
        conversationId: slot.conversationId,
        rfcMessageId: mail[index].messageId,
        ...(index === 2 ? { inReplyTo: first.messageId } : {}),
      })
    }
    pendingDigest = undefined
    await expect(host.sender.recover()).resolves.toMatchObject({
      attempted: 1,
      delivered: 1,
      errors: [],
    })
    expect(reconcileAttempts).toHaveBeenLastCalledWith(
      expect.objectContaining({
        payloadDigests: [recorded[2]?.payloadDigest],
      }),
    )
    for (const slot of original)
      await expect(host.sender.resume(slot.slotId)).resolves.toBe('delivered')
    await expect(host.sender.recover()).resolves.toMatchObject({
      attempted: 0,
      errors: [],
    })
    expect(counts()).toEqual(expectedCounts)
    expect(host.ledger.getBalance(SENDER)).toBe(credits)
    expect(send).toHaveBeenCalledTimes(3)
    expect(reconcileAttempts).toHaveBeenCalledTimes(4)
    expect(payments).toHaveLength(3)
  } finally {
    try {
      await stop()
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }
})
