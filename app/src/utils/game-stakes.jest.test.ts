import { stakeChipsWei } from './game-stakes'

describe('stakeChipsWei', () => {
  it('returns empty when paymentFloorWei is zero', () => {
    expect(stakeChipsWei(0n)).toEqual([])
    expect(
      stakeChipsWei(0n, { avuPerCoin: 0.0000003015437201522035, decimals: 6 }),
    ).toEqual([])
  })

  it('falls back to [min, 2*min, 5*min] when no AVU rate is available', () => {
    const floor = 21_420_000_000_000_000n
    const min = 2n * floor
    expect(stakeChipsWei(floor)).toEqual([min, 2n * min, 5n * min])
    expect(
      stakeChipsWei(floor, { avuPerCoin: undefined, decimals: 18 }),
    ).toEqual([min, 2n * min, 5n * min])
  })

  it('computes 0.01, 0.05, and 0.1 AVU chips rounded to 2 significant digits for Lotus mainnet', () => {
    // 1 XPI ≈ 0.0000003015437201522035 AVU (6 decimals) -> 33k, 170k, 330k XPI
    const floor = 43_124n // 0.043124 XPI
    const chips = stakeChipsWei(floor, {
      avuPerCoin: 0.0000003015437201522035,
      decimals: 6,
    })
    expect(chips).toEqual([33_000_000_000n, 170_000_000_000n, 330_000_000_000n])
  })

  it('clamps chips to the minimum and deduplicates when AVU targets fall below floor', () => {
    // High-value coin where 0.01 and 0.05 AVU are both below 2 * floor
    const floor = 1_000_000_000_000_000_000n // 1 coin, min = 2 coins
    const chips = stakeChipsWei(floor, {
      avuPerCoin: 0.04, // 0.01 AVU = 0.25, 0.05 AVU = 1.25, 0.1 AVU = 2.5
      decimals: 18,
    })
    expect(chips).toEqual([
      2_000_000_000_000_000_000n,
      2_500_000_000_000_000_000n,
    ])
  })
})
