import {
  orderOfMagnitude2,
  orderOfMagnitude10,
  computeGeometricRadixChangeSplits,
  planGeometricRadixChangeSplits,
  shuffleOutputsCsprng,
  calculateDecoyJitterDelayMs,
} from './evm-change-distribution'

describe('Monad Change Distribution & Geometric Radix Splitting (Issue #1180)', () => {
  describe('orderOfMagnitude2 and orderOfMagnitude10', () => {
    it('computes exact base-2 order of magnitude floor(log2(amount))', () => {
      expect(orderOfMagnitude2(1n)).toBe(0)
      expect(orderOfMagnitude2(2n)).toBe(1)
      expect(orderOfMagnitude2(3n)).toBe(1)
      expect(orderOfMagnitude2(4n)).toBe(2)
      expect(orderOfMagnitude2(7n)).toBe(2)
      expect(orderOfMagnitude2(8n)).toBe(3)
      expect(orderOfMagnitude2(1024n)).toBe(10)
      expect(orderOfMagnitude2(1025n)).toBe(10)
      expect(orderOfMagnitude2(1n << 60n)).toBe(60)
      expect(orderOfMagnitude2((1n << 60n) - 1n)).toBe(59)
    })

    it('computes exact base-10 order of magnitude floor(log10(amount))', () => {
      expect(orderOfMagnitude10(1n)).toBe(0)
      expect(orderOfMagnitude10(9n)).toBe(0)
      expect(orderOfMagnitude10(10n)).toBe(1)
      expect(orderOfMagnitude10(99n)).toBe(1)
      expect(orderOfMagnitude10(100n)).toBe(2)
      expect(orderOfMagnitude10(999n)).toBe(2)
      expect(orderOfMagnitude10(1_000_000_000n)).toBe(9)
      expect(orderOfMagnitude10(100_000_000_000_000_000n)).toBe(17)
    })

    it('throws RangeError for non-positive amounts', () => {
      expect(() => orderOfMagnitude2(0n)).toThrow(RangeError)
      expect(() => orderOfMagnitude2(-5n)).toThrow(RangeError)
      expect(() => orderOfMagnitude10(0n)).toThrow(RangeError)
      expect(() => orderOfMagnitude10(-100n)).toThrow(RangeError)
    })
  })

  describe('computeGeometricRadixChangeSplits', () => {
    const totalAvailableWei = 100_000_000_000_000_000n // 0.1 MON
    const dustThresholdWei = 42_000_000_000_000n // 42,000 gwei
    const minFeePerTxWei = 21_000_000_000_000n // 21,000 gwei

    it('generates outputs that follow a geometric exponential decay spanning multiple orders of magnitude', () => {
      const splits = computeGeometricRadixChangeSplits({
        totalAvailableWei,
        dustThresholdWei,
        minFeePerTxWei,
      })

      // For 0.1 MON with ~42,000 gwei dust, geometric splitting produces multiple outputs
      expect(splits.length).toBeGreaterThanOrEqual(4)

      // Verify span across multiple base-2 orders of magnitude
      const ooms2 = splits.map(orderOfMagnitude2)
      const minOOM2 = Math.min(...ooms2)
      const maxOOM2 = Math.max(...ooms2)
      expect(maxOOM2 - minOOM2).toBeGreaterThanOrEqual(3)

      // Verify span across multiple base-10 orders of magnitude
      const ooms10 = splits.map(orderOfMagnitude10)
      const minOOM10 = Math.min(...ooms10)
      const maxOOM10 = Math.max(...ooms10)
      expect(maxOOM10 - minOOM10).toBeGreaterThanOrEqual(2)

      // Check exponential distribution: when sorted descending, outputs show step-down decay
      const sorted = [...splits].sort((a, b) => (b > a ? 1 : b < a ? -1 : 0))
      for (let i = 0; i < sorted.length - 1; i++) {
        // Higher outputs should generally be larger than lower outputs
        expect(sorted[i]).toBeGreaterThanOrEqual(sorted[i + 1])
      }
    })

    it('injects continuous multiplicative entropy jitter so outputs are neither round powers of 2 nor round decimals', () => {
      for (let run = 0; run < 10; run++) {
        const splits = computeGeometricRadixChangeSplits({
          totalAvailableWei,
          dustThresholdWei,
          minFeePerTxWei,
        })

        for (const out of splits) {
          // Output is not an exact power of 2: (x & (x - 1)) !== 0
          const isPowerOfTwo = (out & (out - 1n)) === 0n
          expect(isPowerOfTwo).toBe(false)

          // Output is not a round decimal multiple (e.g. rounded to millions or billions of wei)
          expect(out % 1_000_000_000n).not.toBe(0n)
          expect(out % 10_000_000n).not.toBe(0n)
        }
      }
    })

    it('avoids recipient payment order of magnitude when recipientAmountWei is provided', () => {
      // Test across multiple recipient amounts and multiple iterations
      const recipientAmounts = [
        50_000_000_000_000_000n, // ~0.05 MON (OOM2 = 55)
        25_000_000_000_000_000n, // ~0.025 MON (OOM2 = 54)
        12_500_000_000_000_000n, // ~0.0125 MON (OOM2 = 53)
        3_000_000_000_000_000n, // ~0.003 MON (OOM2 = 51)
      ]

      for (const recipientAmountWei of recipientAmounts) {
        const targetOOM = orderOfMagnitude2(recipientAmountWei)

        for (let iteration = 0; iteration < 20; iteration++) {
          const splits = computeGeometricRadixChangeSplits({
            totalAvailableWei,
            recipientAmountWei,
            dustThresholdWei,
            minFeePerTxWei,
          })

          expect(splits.length).toBeGreaterThan(0)
          for (const out of splits) {
            const outOOM = orderOfMagnitude2(out)
            expect(outOOM).not.toBe(targetOOM)
          }
        }
      }
    })

    it('conserves available funds with zero lost wei (sum of outputs + sum of fees === totalAvailableWei)', () => {
      // Test different configurations: varying available amounts, fee levels, and output caps
      const testCases = [
        {
          total: 100_000_000_000_000_000n,
          fee: 21_000_000_000_000n,
          dust: 42_000_000_000_000n,
        },
        { total: 50_000_000_000_000_000n, fee: 0n, dust: 1_000_000_000_000n },
        {
          total: 1_000_000_000_000_000n,
          fee: 10_000_000_000_000n,
          dust: 20_000_000_000_000n,
        },
        {
          total: 200_000_000_000_000n,
          fee: 21_000_000_000_000n,
          dust: 42_000_000_000_000n,
        },
        {
          total: 123_456_789_012_345_678n,
          fee: 21_000_000_000_000n,
          dust: 42_000_000_000_000n,
        },
      ]

      for (const tc of testCases) {
        for (let run = 0; run < 10; run++) {
          const splits = computeGeometricRadixChangeSplits({
            totalAvailableWei: tc.total,
            dustThresholdWei: tc.dust,
            minFeePerTxWei: tc.fee,
          })

          const totalOutputs = splits.reduce((acc, val) => acc + val, 0n)
          const totalFees = BigInt(splits.length) * tc.fee
          expect(totalOutputs + totalFees).toBe(tc.total)
        }
      }
    })

    it('enforces dust protection: never produces outputs below dustThresholdWei', () => {
      const splits = computeGeometricRadixChangeSplits({
        totalAvailableWei,
        dustThresholdWei,
        minFeePerTxWei,
      })

      for (const out of splits) {
        expect(out).toBeGreaterThanOrEqual(dustThresholdWei)
      }
    })

    it('returns empty array when total available amount is below dust + fee', () => {
      const belowDust = dustThresholdWei + minFeePerTxWei - 1n
      const splits = computeGeometricRadixChangeSplits({
        totalAvailableWei: belowDust,
        dustThresholdWei,
        minFeePerTxWei,
      })
      expect(splits).toEqual([])
    })

    it('creates single change output when balance is slightly above dust but insufficient for multiple splits', () => {
      const tightAvailable = dustThresholdWei + minFeePerTxWei + 1_000_000_000n
      const splits = computeGeometricRadixChangeSplits({
        totalAvailableWei: tightAvailable,
        dustThresholdWei,
        minFeePerTxWei,
      })

      expect(splits).toHaveLength(1)
      expect(splits[0]).toBe(tightAvailable - minFeePerTxWei)
      expect(splits[0] + minFeePerTxWei).toBe(tightAvailable)
    })

    it('respects maxOutputs parameter when specified', () => {
      const maxOutputs = 3
      const splits = computeGeometricRadixChangeSplits({
        totalAvailableWei,
        dustThresholdWei,
        minFeePerTxWei,
        maxOutputs,
      })

      expect(splits.length).toBeLessThanOrEqual(maxOutputs)
      const totalOutputs = splits.reduce((acc, val) => acc + val, 0n)
      const totalFees = BigInt(splits.length) * minFeePerTxWei
      expect(totalOutputs + totalFees).toBe(totalAvailableWei)
    })

    it('shuffles outputs so they are not monotonically descending', () => {
      let isShuffled = false
      for (let run = 0; run < 10; run++) {
        const splits = computeGeometricRadixChangeSplits({
          totalAvailableWei,
          dustThresholdWei,
          minFeePerTxWei,
        })

        if (splits.length >= 3) {
          // Check if at least one adjacent pair is in ascending order
          for (let i = 0; i < splits.length - 1; i++) {
            if (splits[i] < splits[i + 1]) {
              isShuffled = true
              break
            }
          }
        }
        if (isShuffled) break
      }
      expect(isShuffled).toBe(true)
    })
  })

  describe('calculateDecoyJitterDelayMs (Issue #1220)', () => {
    it('produces values within [0, maxDelayMs] with default parameters', () => {
      for (let i = 0; i < 100; i++) {
        const delay = calculateDecoyJitterDelayMs()
        expect(delay).toBeGreaterThanOrEqual(0)
        expect(delay).toBeLessThanOrEqual(120_000)
      }
    })

    it('produces values within [0, maxDelayMs] with custom parameters', () => {
      const meanDelayMs = 15_000
      const maxDelayMs = 45_000
      for (let i = 0; i < 100; i++) {
        const delay = calculateDecoyJitterDelayMs(meanDelayMs, maxDelayMs)
        expect(delay).toBeGreaterThanOrEqual(0)
        expect(delay).toBeLessThanOrEqual(maxDelayMs)
      }
    })

    it('returns 0 for non-positive meanDelayMs or maxDelayMs', () => {
      expect(calculateDecoyJitterDelayMs(0, 100_000)).toBe(0)
      expect(calculateDecoyJitterDelayMs(-5000, 100_000)).toBe(0)
      expect(calculateDecoyJitterDelayMs(30_000, 0)).toBe(0)
      expect(calculateDecoyJitterDelayMs(30_000, -10_000)).toBe(0)
    })

    it('generates an exponential distribution within [0, maxDelayMs]', () => {
      const meanDelayMs = 30_000
      const maxDelayMs = 120_000
      const sampleCount = 10_000
      const samples: number[] = []

      for (let i = 0; i < sampleCount; i++) {
        const delay = calculateDecoyJitterDelayMs(meanDelayMs, maxDelayMs)
        expect(delay).toBeGreaterThanOrEqual(0)
        expect(delay).toBeLessThanOrEqual(maxDelayMs)
        samples.push(delay)
      }

      // Check sample mean: theoretical capped mean is mean * (1 - e^(-max/mean)) = 30000 * (1 - e^-4) ≈ 29450
      const sum = samples.reduce((acc, val) => acc + val, 0)
      const sampleMean = sum / sampleCount
      expect(sampleMean).toBeGreaterThan(27_000)
      expect(sampleMean).toBeLessThan(32_000)

      // Check exponential distribution property: right-skewed with median ≈ mean * ln(2) ≈ 20794
      const sorted = [...samples].sort((a, b) => a - b)
      const sampleMedian = sorted[Math.floor(sampleCount / 2)]
      expect(sampleMedian).toBeGreaterThan(18_000)
      expect(sampleMedian).toBeLessThan(23_000)
      expect(sampleMedian).toBeLessThan(sampleMean)

      // In an exponential distribution, approx 1 - 1/e ≈ 63.2% of samples fall below the mean
      const belowMeanCount = samples.filter(s => s < sampleMean).length
      const proportionBelowMean = belowMeanCount / sampleCount
      expect(proportionBelowMean).toBeGreaterThan(0.58)
      expect(proportionBelowMean).toBeLessThan(0.68)
    })

    it('correctly uses inverse transform sampling with deterministic Math.random', () => {
      const meanDelayMs = 30_000
      const maxDelayMs = 120_000

      const randomSpy = jest.spyOn(Math, 'random')
      try {
        // u = 1 - 0 = 1 => -30000 * ln(1) = 0
        randomSpy.mockReturnValue(0)
        expect(calculateDecoyJitterDelayMs(meanDelayMs, maxDelayMs)).toBe(0)

        // u = 1 - 0.5 = 0.5 => -30000 * ln(0.5) = 30000 * ln(2) ≈ 20794
        randomSpy.mockReturnValue(0.5)
        expect(calculateDecoyJitterDelayMs(meanDelayMs, maxDelayMs)).toBe(
          Math.round(meanDelayMs * Math.LN2),
        )

        // Very large raw delay => clamped to maxDelayMs
        randomSpy.mockReturnValue(0.999999)
        expect(calculateDecoyJitterDelayMs(meanDelayMs, maxDelayMs)).toBe(
          maxDelayMs,
        )
      } finally {
        randomSpy.mockRestore()
      }
    })
  })

  describe('planGeometricRadixChangeSplits and shuffleOutputsCsprng', () => {
    it('excludes the payment OOM bucket when alternatives exist and conserves exact value', () => {
      const totalAvailable = 250_000n
      const paymentAmount = 20_000n // OOM2 = 14 ([16384, 32767])
      const dustLimit = 546n
      const marginalOutputFee = 34n
      const splits = planGeometricRadixChangeSplits({
        totalAvailable,
        paymentAmount,
        dustLimit,
        marginalOutputFee,
        maxSplits: 5,
      })
      expect(splits.length).toBeGreaterThan(1)
      expect(splits.length).toBeLessThanOrEqual(5)
      const excludedOom = orderOfMagnitude2(paymentAmount)
      for (const split of splits) {
        expect(split).toBeGreaterThanOrEqual(dustLimit)
        expect(orderOfMagnitude2(split)).not.toBe(excludedOom)
      }
      expect(
        splits.reduce((sum, s) => sum + s, 0n) +
          BigInt(splits.length) * marginalOutputFee,
      ).toBe(totalAvailable)
    })

    it('gracefully falls back to a single output or zero when change is small', () => {
      // Below dust + marginalOutputFee => zero outputs
      expect(
        planGeometricRadixChangeSplits({
          totalAvailable: 579n,
          paymentAmount: 1000n,
          dustLimit: 546n,
          marginalOutputFee: 34n,
          maxSplits: 5,
        }),
      ).toEqual([])

      // Small change squarely inside payment OOM bucket [512, 1023] with no room to split
      const small = planGeometricRadixChangeSplits({
        totalAvailable: 900n,
        paymentAmount: 800n,
        dustLimit: 546n,
        marginalOutputFee: 34n,
        maxSplits: 5,
      })
      expect(small).toEqual([900n - 34n])
    })

    it('shuffles movable outputs with CSPRNG while pinning fixed protocol indices (OP_RETURN)', () => {
      const items = [
        { tag: 'op_return', fixed: true },
        { tag: 'payment', fixed: false },
        { tag: 'change-0', fixed: false },
        { tag: 'change-1', fixed: false },
        { tag: 'change-2', fixed: false },
      ]
      const paymentPositions = new Set<number>()
      for (let i = 0; i < 40; i++) {
        const shuffled = shuffleOutputsCsprng(items, item => item.fixed)
        expect(shuffled[0]).toEqual(items[0])
        expect(shuffled).toHaveLength(items.length)
        paymentPositions.add(shuffled.findIndex(x => x.tag === 'payment'))
      }
      expect(paymentPositions.size).toBeGreaterThan(1)
      expect(paymentPositions.has(0)).toBe(false)
    })
  })
})
