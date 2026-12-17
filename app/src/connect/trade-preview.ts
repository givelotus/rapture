/**
 * Structured plain-English market trade approval previews (`swap` & `prediction`)
 * for Rapture's wallet-connect approval UI.
 *
 * Formats concise summaries verified against on-chain intent parameters:
 * - Swap:
 *   `Pay 10,000 XPI → Receive ~420.50 TOKEN (min 418.40 · 0.5% slippage · 0.3% LP fee · ~0.002 XPI network fee)`
 *   + Verified Token badge (`StandardTransferRules` branch-root match)
 * - Prediction:
 *   `Buy YES @ 41¢ · Pay 100 XPI → Win 243.90 XPI if YES · Resolves Oct 31 via Oracle X`
 */

export interface SwapTradePreview {
  readonly kind: 'swap'
  readonly payAmount: string
  readonly paySymbol: string
  readonly receiveAmount: string
  readonly receiveSymbol: string
  readonly minReceiveAmount?: string
  /** Slippage tolerance in basis points (e.g. 50 = 0.5%). */
  readonly slippageBps?: number
  /** LP / pool fee in basis points (e.g. 30 = 0.3%). */
  readonly lpFeeBps?: number
  readonly networkFeeAmount?: string
  readonly networkFeeSymbol?: string
  /** True when the token's branch root matches canonical `StandardTransferRules`. */
  readonly verifiedToken?: boolean
  readonly verifiedTokenLabel?: string
  readonly route?: 'AMM' | 'Limit Book' | 'Cross-Chain'
  readonly contractRoot?: string
}

export interface PredictionTradePreview {
  readonly kind: 'prediction'
  readonly side: 'BUY' | 'SELL'
  readonly outcome: 'YES' | 'NO'
  /** Implied share price in cents (1–99, e.g. 41 -> "41¢"). */
  readonly priceCents: number
  readonly payAmount: string
  readonly paySymbol: string
  readonly payoutAmount: string
  readonly payoutSymbol: string
  /** Human-readable resolution date/time (e.g. "Oct 31"). */
  readonly resolvesAt: string
  readonly oracleName: string
  readonly marketTitle?: string
  readonly networkFeeAmount?: string
  readonly networkFeeSymbol?: string
  readonly contractRoot?: string
}

export type TradePreview = SwapTradePreview | PredictionTradePreview

export interface TradePreviewBadge {
  readonly label: string
  readonly tone: 'verified' | 'info'
  readonly tooltip?: string
}

export interface TradePreviewDetailRow {
  readonly label: string
  readonly value: string
}

export interface FormattedTradePreview {
  readonly kind: TradePreview['kind']
  /** Single-line plain-English summary suitable for approval sheets and notifications. */
  readonly summary: string
  /** Primary action headline. */
  readonly headline: string
  /** Secondary metadata line (slippage, fees, resolution info). */
  readonly subtitle?: string
  readonly badges: readonly TradePreviewBadge[]
  readonly details: readonly TradePreviewDetailRow[]
}

function formatBpsPercent(bps: number): string {
  const pct = bps / 100
  const formatted = Number.isInteger(pct)
    ? pct.toString()
    : pct.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
  return `${formatted}%`
}

function formatPriceCents(cents: number): string {
  const formatted = Number.isInteger(cents)
    ? cents.toString()
    : cents.toFixed(1).replace(/\.0$/, '')
  return `${formatted}¢`
}

function formatSideLabel(side: 'BUY' | 'SELL'): string {
  return side === 'SELL' ? 'Sell' : 'Buy'
}

/**
 * Formats a structured `TradePreview` (`swap` or `prediction`) into plain-English
 * copy, badges, and key-value details for Rapture's approval UI.
 */
export function formatTradePreview(
  preview: TradePreview,
): FormattedTradePreview {
  if (preview.kind === 'swap') {
    const headline = `Pay ${preview.payAmount} ${preview.paySymbol} → Receive ~${preview.receiveAmount} ${preview.receiveSymbol}`
    const metaParts: string[] = []
    if (preview.minReceiveAmount) {
      metaParts.push(`min ${preview.minReceiveAmount}`)
    }
    if (
      typeof preview.slippageBps === 'number' &&
      Number.isFinite(preview.slippageBps) &&
      preview.slippageBps >= 0
    ) {
      metaParts.push(`${formatBpsPercent(preview.slippageBps)} slippage`)
    }
    if (
      typeof preview.lpFeeBps === 'number' &&
      Number.isFinite(preview.lpFeeBps) &&
      preview.lpFeeBps >= 0
    ) {
      metaParts.push(`${formatBpsPercent(preview.lpFeeBps)} LP fee`)
    }
    if (preview.networkFeeAmount) {
      const feeSymbol = preview.networkFeeSymbol ?? preview.paySymbol
      metaParts.push(`~${preview.networkFeeAmount} ${feeSymbol} network fee`)
    }

    const subtitle = metaParts.length > 0 ? metaParts.join(' · ') : undefined
    const summary = subtitle ? `${headline} (${subtitle})` : headline

    const badges: TradePreviewBadge[] = []
    if (preview.verifiedToken) {
      badges.push({
        label: preview.verifiedTokenLabel ?? 'Verified Token',
        tone: 'verified',
        tooltip:
          'StandardTransferRules branch-root match · No freeze · No transfer tax',
      })
    }
    if (preview.route) {
      badges.push({
        label: preview.route,
        tone: 'info',
      })
    }

    const details: TradePreviewDetailRow[] = [
      { label: 'Pay', value: `${preview.payAmount} ${preview.paySymbol}` },
      {
        label: 'Receive (est.)',
        value: `~${preview.receiveAmount} ${preview.receiveSymbol}`,
      },
    ]
    if (preview.minReceiveAmount) {
      details.push({
        label: 'Minimum received',
        value: `${preview.minReceiveAmount} ${preview.receiveSymbol}`,
      })
    }
    if (typeof preview.slippageBps === 'number') {
      details.push({
        label: 'Max slippage',
        value: formatBpsPercent(preview.slippageBps),
      })
    }
    if (typeof preview.lpFeeBps === 'number') {
      details.push({
        label: 'LP fee',
        value: formatBpsPercent(preview.lpFeeBps),
      })
    }
    if (preview.networkFeeAmount) {
      details.push({
        label: 'Network fee',
        value: `~${preview.networkFeeAmount} ${preview.networkFeeSymbol ?? preview.paySymbol}`,
      })
    }

    return {
      kind: 'swap',
      summary,
      headline,
      ...(subtitle !== undefined ? { subtitle } : {}),
      badges,
      details,
    }
  }

  const sideLabel = formatSideLabel(preview.side)
  const priceText = formatPriceCents(preview.priceCents)
  const actionVerb = preview.side === 'SELL' ? 'Receive' : 'Win'
  const headline = `${sideLabel} ${preview.outcome} @ ${priceText} · Pay ${preview.payAmount} ${preview.paySymbol} → ${actionVerb} ${preview.payoutAmount} ${preview.payoutSymbol} if ${preview.outcome}`
  const subtitle = `Resolves ${preview.resolvesAt} via ${preview.oracleName}`
  const summary = `${headline} · ${subtitle}`

  const badges: TradePreviewBadge[] = [
    {
      label: `${preview.outcome} ${priceText}`,
      tone: 'info',
    },
  ]

  const details: TradePreviewDetailRow[] = []
  if (preview.marketTitle) {
    details.push({ label: 'Market', value: preview.marketTitle })
  }
  details.push(
    {
      label: 'Position',
      value: `${sideLabel} ${preview.outcome} @ ${priceText}`,
    },
    { label: 'Pay', value: `${preview.payAmount} ${preview.paySymbol}` },
    {
      label:
        preview.side === 'SELL' ? 'Proceeds' : `Payout if ${preview.outcome}`,
      value: `${preview.payoutAmount} ${preview.payoutSymbol}`,
    },
    {
      label: 'Resolves',
      value: `${preview.resolvesAt} via ${preview.oracleName}`,
    },
  )
  if (preview.networkFeeAmount) {
    details.push({
      label: 'Network fee',
      value: `~${preview.networkFeeAmount} ${preview.networkFeeSymbol ?? preview.paySymbol}`,
    })
  }

  return {
    kind: 'prediction',
    summary,
    headline,
    subtitle,
    badges,
    details,
  }
}

/**
 * Renders a safe, DOM-only trade preview card (zero `innerHTML`) for Rapture's
 * `/connect` approval sheet.
 */
export function renderTradePreviewCard(
  doc: Document,
  preview: TradePreview,
): HTMLElement {
  const formatted = formatTradePreview(preview)
  const section = doc.createElement('section')
  section.className = 'connect-trade-preview'
  section.dataset.testid = 'connect-trade-preview'
  section.dataset.tradeKind = formatted.kind

  if (formatted.badges.length > 0) {
    const badgeRow = doc.createElement('div')
    badgeRow.className = 'connect-trade-badges'
    for (const badge of formatted.badges) {
      const pill = doc.createElement('span')
      pill.className = `connect-trade-badge connect-trade-badge--${badge.tone}`
      pill.textContent = badge.label
      if (badge.tooltip) {
        pill.title = badge.tooltip
      }
      badgeRow.append(pill)
    }
    section.append(badgeRow)
  }

  const summary = doc.createElement('p')
  summary.className = 'connect-trade-summary'
  summary.dataset.testid = 'connect-trade-summary'
  summary.textContent = formatted.summary
  section.append(summary)

  if (formatted.details.length > 0) {
    const list = doc.createElement('dl')
    list.className = 'connect-trade-details'
    for (const row of formatted.details) {
      const item = doc.createElement('div')
      item.className = 'connect-trade-detail-row'
      const dt = doc.createElement('dt')
      dt.textContent = row.label
      const dd = doc.createElement('dd')
      dd.textContent = row.value
      item.append(dt, dd)
      list.append(item)
    }
    section.append(list)
  }

  return section
}
