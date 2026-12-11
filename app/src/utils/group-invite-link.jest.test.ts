import {
  buildGroupInviteUrl,
  createFreshGroupInviteMaterial,
  decryptGroupInvitePreview,
  encryptGroupInvitePreview,
  groupAvatarDataUrl,
  parseGroupInvitePayload,
} from './group-invite-link'
import {
  deleteGroupPushSubscription,
  getOrCreateGroupPushSecretHex,
  setCachedBlindPushSubscription,
  syncGroupPushSubscription,
} from './webpush-sync'
import type { GroupRelayClient } from '@frank/cashweb/groups/group-relay-client'

describe('group-invite-link and blinded group webpush helpers', () => {
  const groupId = 'ab'.repeat(32)
  const homeRelay = 'https://relay.rapture.im'

  test('builds and parses single-hash /#/join-group?p=... invite URLs', () => {
    const material = createFreshGroupInviteMaterial()
    const url = buildGroupInviteUrl(
      {
        groupId,
        homeRelay,
        inviteToken: material.inviteTokenHex,
        previewKey: material.previewKeyHex,
      },
      'https://rapture.im',
    )
    expect(url).toMatch(
      /^https:\/\/rapture\.im\/#\/join-group\?p=[A-Za-z0-9_-]+$/,
    )
    const encoded = url.split('?p=')[1]!
    const parsed = parseGroupInvitePayload(encoded)
    expect(parsed).toEqual({
      groupId,
      homeRelay,
      inviteToken: material.inviteTokenHex,
      previewKey: material.previewKeyHex,
    })
    expect(() => parseGroupInvitePayload('not-valid-base64-json')).toThrow()
  })

  test('encrypts and decrypts group invite previews and rejects tampered ciphertexts', () => {
    const material = createFreshGroupInviteMaterial()
    const preview = {
      groupName: 'Core Engineers',
      description: 'Encrypted preview',
      avatar: { mimeType: 'image/webp' as const, dataBase64: 'AAAA' },
      memberCount: 7,
    }
    const encrypted = encryptGroupInvitePreview(
      groupId,
      preview,
      material.previewKeyHex,
    )
    expect(
      decryptGroupInvitePreview(groupId, encrypted, material.previewKeyHex),
    ).toEqual(preview)
    expect(() =>
      decryptGroupInvitePreview(
        'ff'.repeat(32),
        encrypted,
        material.previewKeyHex,
      ),
    ).toThrow()
    expect(groupAvatarDataUrl(preview.avatar)).toBe(
      'data:image/webp;base64,AAAA',
    )
    expect(groupAvatarDataUrl(undefined)).toBeNull()
  })

  test('syncs and deletes blinded group push subscriptions using per-device secret', async () => {
    const putMock = jest.fn().mockResolvedValue(undefined)
    const delMock = jest.fn().mockResolvedValue(undefined)
    const relayClient = {
      putGroupPushSubscription: putMock,
      deleteGroupPushSubscription: delMock,
    } as unknown as GroupRelayClient

    setCachedBlindPushSubscription({
      endpoint: 'https://push.example/group-sub-1',
      p256dh: 'p256dh-val',
      auth: 'auth-val',
    })

    const secret1 = getOrCreateGroupPushSecretHex(groupId)
    const secret2 = getOrCreateGroupPushSecretHex(groupId)
    expect(secret1).toBe(secret2)
    expect(secret1).toHaveLength(64)

    const synced = await syncGroupPushSubscription({
      groupIdHex: groupId,
      homeRelay,
      readTokenHex: '11'.repeat(32),
      muted: true,
      relayClient,
    })
    expect(synced).toBe(true)
    expect(putMock).toHaveBeenCalledWith(groupId, '11'.repeat(32), {
      endpoint: 'https://push.example/group-sub-1',
      p256dh: 'p256dh-val',
      auth: 'auth-val',
      subscriptionSecretHex: secret1,
      muted: true,
    })

    const deleted = await deleteGroupPushSubscription({
      groupIdHex: groupId,
      homeRelay,
      relayClient,
    })
    expect(deleted).toBe(true)
    expect(delMock).toHaveBeenCalledWith(groupId, {
      endpoint: 'https://push.example/group-sub-1',
      subscriptionSecretHex: secret1,
    })
  })
})
