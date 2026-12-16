/** @jest-environment jsdom */

import { mount } from '@vue/test-utils'
import type { NativeTransferRecord } from '@frank/wallet/chain'
import type { EcashSend } from '@frank/wallet/ecash-wallet'
import EcashSendHistory from './EcashSendHistory.vue'
import enUS from '../../i18n/en-us'
import frFR from '../../i18n/fr-fr'

const lookup = (messages: unknown, key: string) =>
  key
    .split('.')
    .reduce<unknown>(
      (o, k) => (o as Record<string, unknown>)?.[k],
      messages,
    ) as string | undefined
const t = (key: string) => lookup(enUS, key) ?? key
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0))

const send = (overrides: Partial<EcashSend>): EcashSend => ({
  operationId: 'op-1',
  recipient: 'ecash:qrecipient',
  valueSats: '15000',
  feeSats: '226',
  txid: 'aa'.repeat(32),
  state: 'sent',
  conflictedTxids: [],
  ...overrides,
})

const mountHistory = (
  sends: readonly EcashSend[],
  retry: (operationId: string) => Promise<void> = jest.fn(),
  received: readonly NativeTransferRecord[] = [],
) =>
  mount(EcashSendHistory, {
    props: {
      chainIdentifier: 'xec-mainnet',
      sends,
      received,
      showEmpty: true,
      nativeUnit: 'XEC',
      nativeAmount: (value: string) => (Number(value) / 100).toFixed(2),
      transactionExplorerLink: () => undefined,
      retry,
    },
    global: {
      mocks: { $t: t },
      stubs: {
        UiCardSection: { template: '<div><slot /></div>' },
        UiList: { template: '<div><slot /></div>' },
        UiListItem: {
          template:
            '<div><slot name="avatar" /><slot /><slot name="side" /></div>',
        },
        UiBadge: { template: '<span><slot /></span>' },
        UiIcon: true,
        AddressText: {
          props: ['address'],
          template: '<span>{{ address }}</span>',
        },
        UiButton: {
          props: ['label', 'disable'],
          template:
            '<button :disabled="disable" @click="$emit(\'click\')">{{ label }}</button>',
        },
      },
    },
  })

describe('EcashSendHistory', () => {
  it('shows each send with its state, and a conflicted one as not gone through', () => {
    const wrapper = mountHistory([
      send({ operationId: 'a', state: 'confirmed' }),
      send({ operationId: 'b', state: 'conflicted' }),
      send({ operationId: 'c', state: 'pending' }),
    ])
    const rows = wrapper.findAll('[data-testid="ecash-send-row"]')
    // Newest first.
    expect(rows.map(row => row.attributes('data-operation-id'))).toEqual([
      'c',
      'b',
      'a',
    ])
    expect(
      rows.map(row => row.get('[data-testid="ecash-send-status"]').text()),
    ).toEqual(['Pending', "Didn't go through", 'Confirmed'])
    expect(rows[1]!.get('[data-testid="ecash-send-conflicted"]').text()).toBe(
      "Didn't go through: another of your devices spent the same coins. Nothing was paid.",
    )
    expect(rows[1]!.text()).toContain('150 XEC')
    expect(rows[1]!.text()).toContain('ecash:qrecipient')
    // Only the conflicted send offers Retry.
    expect(wrapper.findAll('[data-testid="ecash-send-retry"]')).toHaveLength(1)
  })

  it('retries only on click, once while it runs, and again only on a later click', async () => {
    let finish!: () => void
    const retry = jest.fn(
      () =>
        new Promise<void>(resolve => {
          finish = resolve
        }),
    )
    const wrapper = mountHistory(
      [send({ operationId: 'b', state: 'conflicted' })],
      retry,
    )
    await settle()
    expect(retry).not.toHaveBeenCalled()
    const button = wrapper.get('[data-testid="ecash-send-retry"]')
    await button.trigger('click')
    await button.trigger('click')
    expect(retry).toHaveBeenCalledTimes(1)
    expect(retry).toHaveBeenCalledWith('b')
    expect(button.attributes('disabled')).toBeDefined()
    finish()
    await settle()
    expect(
      wrapper.get('[data-testid="ecash-send-retry"]').attributes('disabled'),
    ).toBeUndefined()
  })

  it('says there is nothing yet when there are no sends', () => {
    const wrapper = mountHistory([])
    expect(wrapper.find('[data-testid="ecash-send-empty"]').exists()).toBe(true)
  })

  it('shows incoming eCash receipts alongside sends', () => {
    const wrapper = mountHistory([], jest.fn(), [
      {
        direction: 'received',
        txid: 'cc'.repeat(32),
        value: 25000n,
        state: 'confirmed',
        height: 900100,
        recordedAt: 2_000,
      },
    ])
    expect(wrapper.find('[data-testid="ecash-send-empty"]').exists()).toBe(
      false,
    )
    const row = wrapper.get('[data-testid="ecash-received-row"]')
    expect(row.get('[data-testid="ecash-received-amount"]').text()).toContain(
      '+250 XEC',
    )
    expect(row.get('[data-testid="ecash-received-status"]').text()).toBe(
      'Confirmed',
    )
  })

  it('has every string in French too', () => {
    for (const key of [
      'to',
      'status.pending',
      'status.sent',
      'status.confirmed',
      'status.conflicted',
      'conflicted',
      'retry',
      'retryNote',
      'retryFailed',
      'retryUnconfirmed',
    ])
      expect(typeof lookup(frFR, `walletHistory.ecashSend.${key}`)).toBe(
        'string',
      )
  })
})
