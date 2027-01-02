/** @jest-environment jsdom */

import { mount } from '@vue/test-utils'
import TransactionDialog, {
  formatDestinationAddress,
} from './TransactionDialog.vue'
import { encodeLotusRawAddress } from '@frank/nakamoto/lotus'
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
    const wireTxHash =
      '2229f1c2aa4fb4b9d14cf43b2c8ae8ec9a01fdc21b99271caf64806b549f4530'
    const displayTxHash =
      '30459f546b8064af1c27991bc2fd019aece88a2c3bf44cd1b9b44faac2f12922'
    const wrapper = mount(TransactionDialog, {
      props: {
        stampPayments: [
          {
            txHash: wireTxHash,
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
        .get(`a[href="https://explorer.lotus.net/tx/${displayTxHash}"]`)
        .text(),
    ).toBe(displayTxHash)
    const explorerBtn = wrapper.get(
      'a[aria-label="Open transaction in block explorer"]',
    )
    expect(explorerBtn.attributes('href')).toBe(
      `https://explorer.lotus.net/tx/${displayTxHash}`,
    )
    expect(explorerBtn.attributes('target')).toBe('_blank')
    expect(explorerBtn.attributes('rel')).toBe('noopener noreferrer')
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

  it('renders a Lotus burn transaction with burn label, display-order explorer link, and copy button', async () => {
    jest.restoreAllMocks()
    const wireTxHash =
      '2229f1c2aa4fb4b9d14cf43b2c8ae8ec9a01fdc21b99271caf64806b549f4530'
    const displayTxHash =
      '30459f546b8064af1c27991bc2fd019aece88a2c3bf44cd1b9b44faac2f12922'
    const wrapper = mount(TransactionDialog, {
      props: {
        title: 'Backing Transactions',
        stampPayments: [
          {
            txHash: wireTxHash,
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
        .get(`a[href="https://explorer.lotus.net/tx/${displayTxHash}"]`)
        .text(),
    ).toBe(displayTxHash)

    const copyBtn = wrapper.get('button[aria-label="Copy transaction hash"]')
    await copyBtn.trigger('click')
    expect(copyToClipboard).toHaveBeenCalledWith(displayTxHash)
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
    const expectedLotusAddress = encodeLotusRawAddress(
      'xpi',
      0,
      new Uint8Array(32).fill(0x91),
    )
    expect(wrapper.text()).toContain(`To ${expectedLotusAddress}`)
    expect(wrapper.text()).not.toContain('91'.repeat(32))
  })

  it('separates payment label and amount in a spaced flex header row', () => {
    const txHash = '12'.repeat(32)
    const wrapper = mount(TransactionDialog, {
      props: {
        title: 'Backing Transactions',
        stampPayments: [
          {
            txHash,
            network: 'lotus-mainnet',
            destinationAddress: 'ab'.repeat(32),
            valueWei: 1_000_000n,
            kind: 'stamp',
          },
        ],
      },
      global: {
        mocks: { $t: translator(enUS) },
        directives: { 'close-popup': {} },
      },
    })

    const header = wrapper.get('.transaction-dialog__payment-header')
    expect(header.get('.transaction-dialog__payment-label').text()).toBe(
      'Stamp payment 1',
    )
    expect(header.get('.transaction-dialog__payment-amount').text()).toBe(
      '1 XPI',
    )
  })

  it('encodes raw Lotus hex destination addresses to Lotus address format', () => {
    const txHash = '34'.repeat(32)
    const branchRootHex = '8a96fc071587df3880'.padEnd(64, 'a')
    const legacyKeyhashHex = 'b50b86a893d80c9e2ee72b199612374b7b4c1cd8'

    const wrapper = mount(TransactionDialog, {
      props: {
        title: 'Backing Transactions',
        stampPayments: [
          {
            txHash,
            network: 'lotus-mainnet',
            destinationAddress: branchRootHex,
            valueWei: 1_000_000n,
            kind: 'stamp',
          },
          {
            txHash: '56'.repeat(32),
            network: 'lotus-mainnet',
            destinationAddress: `0x${legacyKeyhashHex}`,
            valueWei: 500_000n,
            kind: 'stamp',
          },
        ],
      },
      global: {
        mocks: { $t: translator(enUS) },
        directives: { 'close-popup': {} },
      },
    })

    const destinations = wrapper.findAll(
      '[data-testid="stamp-payment-destination"]',
    )
    expect(destinations).toHaveLength(2)
    expect(destinations[0]?.text()).toMatch(/^To xpi1q[0-9a-z]+$/)
    expect(destinations[0]?.text()).not.toContain(branchRootHex)
    expect(destinations[1]?.text()).toBe(
      'To lotus_16PSJNf1EDEfGvaYzaXJCJZrXH4pgiTo7kyW61iGi',
    )
    expect(destinations[1]?.text()).not.toContain(legacyKeyhashHex)

    expect(formatDestinationAddress(branchRootHex, 'lotus-testnet')).toMatch(
      /^txpi1q[0-9a-z]+$/,
    )
    expect(formatDestinationAddress(branchRootHex, 'lotus-regtest')).toMatch(
      /^rxpi1q[0-9a-z]+$/,
    )
    expect(
      formatDestinationAddress('0x' + legacyKeyhashHex, 'monad-testnet'),
    ).toBe('0x' + legacyKeyhashHex)
    expect(formatDestinationAddress('txpi1recipient', 'lotus-testnet')).toBe(
      'txpi1recipient',
    )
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
