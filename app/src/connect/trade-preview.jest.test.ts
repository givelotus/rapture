/** @jest-environment jsdom */

import { formatTradePreview, renderTradePreviewCard } from './trade-preview'
import { promptConnectApproval } from './approval'

describe('tradePreview formatting and approval rendering', () => {
  it('formats swap previews with plain-English summary and Verified Token badge', () => {
    const formatted = formatTradePreview({
      kind: 'swap',
      payAmount: '10,000',
      paySymbol: 'XPI',
      receiveAmount: '420.50',
      receiveSymbol: 'TOKEN',
      minReceiveAmount: '418.40',
      slippageBps: 50,
      lpFeeBps: 30,
      networkFeeAmount: '0.002',
      networkFeeSymbol: 'XPI',
      verifiedToken: true,
      route: 'AMM',
    })

    expect(formatted.summary).toBe(
      'Pay 10,000 XPI → Receive ~420.50 TOKEN (min 418.40 · 0.5% slippage · 0.3% LP fee · ~0.002 XPI network fee)',
    )
    expect(formatted.badges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Verified Token', tone: 'verified' }),
        expect.objectContaining({ label: 'AMM', tone: 'info' }),
      ]),
    )
  })

  it('formats prediction previews with plain-English YES/NO payout summary', () => {
    const formatted = formatTradePreview({
      kind: 'prediction',
      side: 'BUY',
      outcome: 'YES',
      priceCents: 41,
      payAmount: '100',
      paySymbol: 'XPI',
      payoutAmount: '243.90',
      payoutSymbol: 'XPI',
      resolvesAt: 'Oct 31',
      oracleName: 'Oracle X',
      marketTitle: 'Will XPI surpass $0.05 by Oct 31?',
    })

    expect(formatted.summary).toBe(
      'Buy YES @ 41¢ · Pay 100 XPI → Win 243.90 XPI if YES · Resolves Oct 31 via Oracle X',
    )
    expect(formatted.details).toEqual(
      expect.arrayContaining([
        { label: 'Market', value: 'Will XPI surpass $0.05 by Oct 31?' },
        { label: 'Payout if YES', value: '243.90 XPI' },
      ]),
    )
  })

  it('renders a DOM-safe trade preview card inside promptConnectApproval', () => {
    const root = document.createElement('main')
    const controller = new AbortController()
    const card = renderTradePreviewCard(document, {
      kind: 'swap',
      payAmount: '100',
      paySymbol: 'XPI',
      receiveAmount: '50',
      receiveSymbol: 'USDX',
      verifiedToken: true,
    })
    expect(card.dataset.testid).toBe('connect-trade-preview')
    expect(card.textContent).toContain('Verified Token')

    void promptConnectApproval(
      root,
      {
        origin: 'https://clearforecasts.lotus.net',
        action: 'login',
      },
      controller.signal,
      {
        brandName: 'Rapture',
        tradePreview: {
          kind: 'prediction',
          side: 'BUY',
          outcome: 'YES',
          priceCents: 41,
          payAmount: '100',
          paySymbol: 'XPI',
          payoutAmount: '243.90',
          payoutSymbol: 'XPI',
          resolvesAt: 'Oct 31',
          oracleName: 'Oracle X',
        },
      },
    ).catch(() => undefined)

    const summaryEl = root.querySelector(
      '[data-testid="connect-trade-summary"]',
    )
    expect(summaryEl?.textContent).toContain(
      'Buy YES @ 41¢ · Pay 100 XPI → Win 243.90 XPI if YES · Resolves Oct 31 via Oracle X',
    )
    controller.abort()
  })
})
