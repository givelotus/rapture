import fs from 'node:fs'
import path from 'node:path'
import {
  createChainAdapter,
  getPrimaryStampChainId,
  type ChainId,
} from '@frank/wallet/chain/chain-adapter'
import {
  getStampChainAdapter,
  getStampChainId,
  resolveStampChainId,
  setStampChainId,
} from '../accounts/base-wallet'
import { resetStampChainStateForTest } from './useStampChain'

const APP_SRC_DIR = path.resolve(__dirname, '..')
const SELF_PATH = path.resolve(__filename)
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.vue'])

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walkSourceFiles(full, out)
    } else if (
      entry.isFile() &&
      SOURCE_EXTENSIONS.has(path.extname(entry.name))
    ) {
      out.push(full)
    }
  }
  return out
}

function relativeSrcPath(filePath: string): string {
  return path.relative(APP_SRC_DIR, filePath).split(path.sep).join('/')
}

describe('Stamp Chain Unification boundary guard', () => {
  afterEach(() => {
    resetStampChainStateForTest()
  })

  it('has 0 occurrences of isLotusStamp, useStampCurrency, or StampCurrencyDescriptor in app/src/', () => {
    const forbidden = [
      { label: 'isLotusStamp', pattern: /\bisLotusStamp\b/ },
      { label: 'useStampCurrency', pattern: /\buseStampCurrency\b/ },
      {
        label: 'StampCurrencyDescriptor',
        pattern: /\bStampCurrencyDescriptor\b/,
      },
    ]
    const violations: string[] = []

    for (const filePath of walkSourceFiles(APP_SRC_DIR)) {
      if (path.resolve(filePath) === SELF_PATH) continue
      const content = fs.readFileSync(filePath, 'utf8')
      const lines = content.split('\n')
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]
        for (const rule of forbidden) {
          if (rule.pattern.test(line)) {
            violations.push(
              `${relativeSrcPath(filePath)}:${i + 1} [${rule.label}] ${line.trim()}`,
            )
          }
        }
      }
    }

    expect(violations).toEqual([])
  })

  it("has 0 hardcoded 'Lotus' : 'Monad' or 'lotus' : 'monad' ternaries in app/src/pages/ and app/src/components/", () => {
    const ternaryPattern =
      /(['"])(Lotus|lotus)\1\s*:\s*(['"])(Monad|monad)\3|(['"])(Monad|monad)\5\s*:\s*(['"])(Lotus|lotus)\7/
    const violations: string[] = []

    for (const subdir of ['pages', 'components']) {
      for (const filePath of walkSourceFiles(path.join(APP_SRC_DIR, subdir))) {
        const content = fs.readFileSync(filePath, 'utf8')
        const lines = content.split('\n')
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i]
          if (ternaryPattern.test(line)) {
            violations.push(
              `${relativeSrcPath(filePath)}:${i + 1} ${line.trim()}`,
            )
          }
        }
      }
    }

    expect(violations).toEqual([])
  })

  it('flipping QCLI_FRANK_BASE_CHAIN / setStampChainId between lotus-testnet, lotus-mainnet, and monad-testnet yields valid ChainAdapters with distinct metadata', () => {
    const cases: ReadonlyArray<{
      readonly chainId: ChainId
      readonly messaging: {
        readonly chainIdentifier: string
        readonly isTestnet: boolean
      }
      readonly expectedUnit: string
      readonly expectedDecimals: number
      readonly expectedDisplayName: string
      readonly expectedOracleAsset: string
    }> = [
      {
        chainId: 'lotus-testnet',
        messaging: { chainIdentifier: 'monad-testnet', isTestnet: true },
        expectedUnit: 'tXPI',
        expectedDecimals: 6,
        expectedDisplayName: 'Lotus',
        expectedOracleAsset: 'lotus',
      },
      {
        chainId: 'lotus-mainnet',
        messaging: { chainIdentifier: 'monad-mainnet', isTestnet: false },
        expectedUnit: 'XPI',
        expectedDecimals: 6,
        expectedDisplayName: 'Lotus',
        expectedOracleAsset: 'lotus',
      },
      {
        chainId: 'monad-testnet',
        messaging: { chainIdentifier: 'monad-testnet', isTestnet: true },
        expectedUnit: 'MONT',
        expectedDecimals: 18,
        expectedDisplayName: 'Monad',
        expectedOracleAsset: 'monad',
      },
    ]

    const adapters = cases.map(entry => {
      // 1. QCLI_FRANK_BASE_CHAIN resolution for registry-backed live networks
      if (entry.chainId !== 'lotus-mainnet') {
        expect(
          resolveStampChainId(entry.chainId, entry.messaging, 'rapture'),
        ).toBe(entry.chainId)
      }

      // 2. Active Stamp chain flip via setStampChainId()
      const flipped = setStampChainId(entry.chainId)
      expect(getStampChainId()).toBe(entry.chainId)
      expect(getPrimaryStampChainId()).toBe(entry.chainId)
      expect(getStampChainAdapter().chainId).toBe(entry.chainId)
      expect(flipped.isPrimaryStampChain).toBe(true)

      // 3. Direct factory instantiation via createChainAdapter()
      const adapter = createChainAdapter(entry.chainId)
      expect(adapter.chainId).toBe(entry.chainId)
      expect(adapter.unit).toBe(entry.expectedUnit)
      expect(adapter.decimals).toBe(entry.expectedDecimals)
      expect(adapter.displayName).toBe(entry.expectedDisplayName)
      expect(adapter.oracleAsset).toBe(entry.expectedOracleAsset)
      expect(adapter.isPrimaryStampChain).toBe(true)
      expect(adapter.fromDisplayAmount('1')).toBe(
        10n ** BigInt(entry.expectedDecimals),
      )
      expect(
        adapter.toDisplayAmount(10n ** BigInt(entry.expectedDecimals)),
      ).toBe('1')
      return adapter
    })

    // Distinct units across all 3 chains, and distinct decimals/displayName/oracleAsset across Lotus vs Monad
    expect(new Set(adapters.map(a => a.unit)).size).toBe(3)
    expect(new Set(adapters.map(a => a.decimals)).size).toBe(2)
    expect(new Set(adapters.map(a => a.displayName)).size).toBe(2)
    expect(new Set(adapters.map(a => a.oracleAsset)).size).toBe(2)
  })
})
