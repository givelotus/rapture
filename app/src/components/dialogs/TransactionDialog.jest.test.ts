/** @jest-environment jsdom */

import { mount } from '@vue/test-utils'
import TransactionDialog from './TransactionDialog.vue'
import { activeChain } from '@frank/wallet/chain'
import enUS from '../../i18n/en-us'
import frFR from '../../i18n/fr-fr'
import * as explorer from 'src/utils/explorer'
import { copyToClipboard } from 'src/utils/clipboard'

jest.mock('src/utils/clipboard', () => ({
  copyToClipboard: jest.fn().mockResolvedValue(undefined),
}))

jest.mock('src/utils/notifications', () => ({
  infoNotify: jest.fn(),
}))

function translator(messages: unknown) {
  return (key: string, params?: Record<string, unknown>) => {
    let value: unknown = key
      .split('.')
      .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], messages)
    if (typeof value === 'string' && params) {
      for (const [k, v] of Object.entries(params)) {
        value = value.replace(`{${k}}`, String(v))
      }
    }
    return typeof value === 'string' ? value : key
  }
}

describe('TransactionDialog', () => {
  const stampPayments = [
    {
      txHash: '0x71f8b14d1234567890abcdef',
      destinationAddress: '0xrecipient',
      valueWei: 10000000000000000n,
    },
  ]

  it('uses the stamp payment’s network for the explorer and the amount', () => {
    const txHash = 'ab'.repeat(32)
    const wrapper = mount(TransactionDialog, {
      props: {
        stampPayments: [
          {
            txHash,
            network: 'lotus-testnet',
            destinationAddress: 'txpi1recipient',
            valueWei: 50_000n,
          },
        ],
      },
      global: {
        mocks: { $t: translator(enUS) },
        directives: { 'close-popup': {} },
      },
    })
    expect(wrapper.get('.stamp-summary-card').text()).toContain('0.05 tXPI')
    expect(wrapper.text().match(/0\.05 tXPI/g)).toHaveLength(2)
    expect(
      wrapper
        .get(
          `a[href="https://explorer.lotus.net/#/transactions/by-id/${txHash}"]`,
        )
        .text(),
    ).toBe(txHash)
  })

  it('renders external explorer link when explorer is available', () => {
    jest
      .spyOn(explorer, 'transactionExplorerUrl')
      .mockReturnValue(
        'https://testnet.monadscan.com/tx/0x71f8b14d1234567890abcdef',
      )

    const wrapper = mount(TransactionDialog, {
      props: {
        title: 'Transaction Details',
        stampPayments,
        stampStatus: 'failed',
        stealthGroups: [
          {
            chainIdentifier: activeChain.chainIdentifier,
            state: 'paid',
            transactions: [
              {
                txHash: '0x' + 'aa'.repeat(32),
                valueWei: 1000000000000000000n,
              },
              {
                txHash: '0x' + 'bb'.repeat(32),
                valueWei: 2000000000000000000n,
              },
            ],
          },
        ],
      },
      global: {
        mocks: { $t: translator(enUS) },
        directives: { 'close-popup': {} },
        stubs: {
          QCard: { template: '<div><slot /></div>' },
          QCardSection: { template: '<div><slot /></div>' },
          QCardActions: { template: '<div><slot /></div>' },
          QList: { template: '<div><slot /></div>' },
          QItem: { template: '<div><slot /></div>' },
          QItemSection: { template: '<div><slot /></div>' },
          QItemLabel: { template: '<div><slot /></div>' },
          QTabs: { template: '<div />' },
          QTab: { template: '<div />' },
          QTabPanels: { template: '<div />' },
          QTabPanel: { template: '<div />' },
          QBtn: { template: '<button><slot /></button>' },
          QTooltip: { template: '<span />' },
        },
      },
    })

    const link = wrapper.find(
      'a[href="https://testnet.monadscan.com/tx/0x71f8b14d1234567890abcdef"]',
    )
    expect(link.exists()).toBe(true)
    expect(
      wrapper.get('[data-testid="stealth-transaction-status"]').text(),
    ).toBe('Paid')
    expect(
      wrapper.get('[data-testid="stealth-transaction-total"]').text(),
    ).toBe(
      `${activeChain.toDisplayAmount(3000000000000000000n)} ${
        activeChain.unit
      }`,
    )
    expect(
      wrapper.get('[data-testid="stealth-transaction-group"]').text(),
    ).toContain('0x' + 'aa'.repeat(32))
    expect(
      wrapper.get('[data-testid="stealth-transaction-group"]').text(),
    ).toContain('0x' + 'bb'.repeat(32))
    expect(
      wrapper.get('[data-testid="stamp-transaction-status"]').text(),
    ).toContain('Failed')
    expect(wrapper.find('[data-testid="local-chain-notice"]').exists()).toBe(
      false,
    )
  })

  it('handles local chain gracefully by displaying notice and offering copy button', async () => {
    jest.spyOn(explorer, 'transactionExplorerUrl').mockReturnValue(undefined)

    const wrapper = mount(TransactionDialog, {
      props: {
        title: 'Transaction Details',
        stampPayments,
      },
      global: {
        mocks: { $t: translator(enUS) },
        directives: { 'close-popup': {} },
        stubs: {
          QCard: { template: '<div><slot /></div>' },
          QCardSection: { template: '<div><slot /></div>' },
          QCardActions: { template: '<div><slot /></div>' },
          QList: { template: '<div><slot /></div>' },
          QItem: { template: '<div><slot /></div>' },
          QItemSection: { template: '<div><slot /></div>' },
          QItemLabel: { template: '<div><slot /></div>' },
          QTabs: { template: '<div />' },
          QTab: { template: '<div />' },
          QTabPanels: { template: '<div />' },
          QTabPanel: { template: '<div />' },
          QBtn: {
            template: '<button @click="$emit(\'click\')"><slot /></button>',
          },
          QTooltip: { template: '<span />' },
        },
      },
    })

    expect(wrapper.find('a').exists()).toBe(false)
    const notice = wrapper.get('[data-testid="local-chain-notice"]')
    expect(notice.text()).toContain('Local stack / chain shim')
    expect(notice.text()).toContain('0x71f8b14d1234567890abcdef')

    const copyBtn = wrapper.get('button[aria-label="Copy transaction hash"]')
    await copyBtn.trigger('click')
    expect(copyToClipboard).toHaveBeenCalledWith('0x71f8b14d1234567890abcdef')
  })

  it('renders a single full-width frame without nested UiCard or dialog-medium shrinkage', () => {
    const wrapper = mount(TransactionDialog, {
      props: {
        title: 'Backing Transactions',
        stampPayments,
      },
      global: {
        mocks: { $t: translator(enUS) },
        directives: { 'close-popup': {} },
      },
    })

    const root = wrapper.get('[data-testid="transaction-dialog"]')
    expect(root.classes()).toContain('full-width')
    expect(root.classes()).not.toContain('dialog-medium')
    expect(wrapper.find('.ui-card').exists()).toBe(false)
    expect(wrapper.find('.dialog-medium').exists()).toBe(false)
  })

  it('renders a Lotus burn transaction with burn label, explorer link, and copy button', async () => {
    jest.restoreAllMocks()
    const txHash = 'cd'.repeat(32)
    const wrapper = mount(TransactionDialog, {
      props: {
        title: 'Backing Transactions',
        stampPayments: [
          {
            txHash,
            network: 'lotus-mainnet',
            destinationAddress: '',
            valueWei: 100_000n,
            kind: 'burn',
          },
        ],
      },
      global: {
        mocks: { $t: translator(enUS) },
        directives: { 'close-popup': {} },
      },
    })

    expect(wrapper.get('.stamp-summary-card').text()).toContain('Total burned')
    expect(wrapper.get('.stamp-summary-card').text()).toContain('0.1 XPI')
    expect(wrapper.text()).toContain('Burn transaction 1')
    expect(wrapper.get('[data-testid="burn-payment-label"]').text()).toBe(
      'Burned on network (no recipient)',
    )
    expect(wrapper.text()).not.toContain('To ')
    expect(
      wrapper
        .get(
          `a[href="https://explorer.lotus.net/#/transactions/by-id/${txHash}"]`,
        )
        .text(),
    ).toBe(txHash)

    const copyBtn = wrapper.get('button[aria-label="Copy transaction hash"]')
    await copyBtn.trigger('click')
    expect(copyToClipboard).toHaveBeenCalledWith(txHash)
  })

  it('renders mixed burn and relay stamp payments with combined total and per-kind numbering', () => {
    jest.restoreAllMocks()
    const burnTxHash = 'cd'.repeat(32)
    const stampTxHash = 'ef'.repeat(32)
    const wrapper = mount(TransactionDialog, {
      props: {
        title: 'Backing Transactions',
        stampPayments: [
          {
            txHash: burnTxHash,
            network: 'lotus-mainnet',
            destinationAddress: '',
            valueWei: 100_000n,
            kind: 'burn',
          },
          {
            txHash: stampTxHash,
            network: 'lotus-mainnet',
            destinationAddress: '91'.repeat(32),
            valueWei: 50_000n,
            kind: 'stamp',
          },
        ],
      },
      global: {
        mocks: { $t: translator(enUS) },
        directives: { 'close-popup': {} },
      },
    })

    expect(wrapper.get('.stamp-summary-card').text()).toContain('Total paid')
    expect(wrapper.get('.stamp-summary-card').text()).not.toContain(
      'Total stamp payment',
    )
    expect(wrapper.get('.stamp-summary-card').text()).toContain('0.15 XPI')
    expect(wrapper.text()).toContain('Burn transaction 1')
    expect(wrapper.text()).toContain('Stamp payment 1')
    expect(wrapper.text()).not.toContain('Stamp payment 2')
    expect(wrapper.get('[data-testid="burn-payment-label"]').text()).toBe(
      'Burned on network (no recipient)',
    )
    expect(wrapper.text()).toContain(`To ${'91'.repeat(32)}`)
  })

  it('renders a localized empty state when no backing transactions are recorded', () => {
    const enWrapper = mount(TransactionDialog, {
      props: {
        title: 'Backing Transactions',
      },
      global: {
        mocks: { $t: translator(enUS) },
        directives: { 'close-popup': {} },
      },
    })

    expect(
      enWrapper.get('[data-testid="transaction-dialog-empty"]').text(),
    ).toBe('No backing transactions are recorded for this message.')
    expect(enWrapper.find('.stamp-summary-card').exists()).toBe(false)

    const frWrapper = mount(TransactionDialog, {
      props: {
        title: 'Transactions',
      },
      global: {
        mocks: { $t: translator(frFR) },
        directives: { 'close-popup': {} },
      },
    })

    expect(
      frWrapper.get('[data-testid="transaction-dialog-empty"]').text(),
    ).toBe('Aucune transaction associée n’est enregistrée pour ce message.')
  })
})
