import fs from 'node:fs'
import path from 'node:path'
import {
  getMessagingChain as walletGetMessagingChain,
  getRelayClient as walletGetRelayClient,
  relayProtocol,
} from '@frank/wallet/chain'
import * as activeChainShim from '@frank/wallet/chain/active-chain'
import * as protocolTypes from '@frank/wallet/chain/protocol-types'
import {
  getMessagingChain,
  getRelayClient,
  useRelayClient,
} from './useRelayClient'

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      collectSourceFiles(full, out)
    } else if (
      (entry.name.endsWith('.ts') || entry.name.endsWith('.vue')) &&
      !entry.name.includes('.test.') &&
      !entry.name.includes('.spec.') &&
      !entry.name.endsWith('.d.ts')
    ) {
      out.push(full)
    }
  }
  return out
}

describe('useRelayClient and activeChain consolidation boundary', () => {
  test('getRelayClient and useRelayClient return the dedicated relay protocol client', () => {
    const client = getRelayClient()
    expect(client).toBe(useRelayClient())
    expect(client).toBe(walletGetRelayClient())
    expect(typeof client.fetchProfile).toBe('function')
    expect(typeof client.directMessages?.send).toBe('function')
    expect(typeof client.topics?.discoverTopics).toBe('function')
    expect(typeof client.parseAddress).toBe('function')
    expect(typeof client.formatAddress).toBe('function')
    expect(typeof client.addressToString).toBe('function')
    expect(relayProtocol.chainIdentifier).toBe(client.chainIdentifier)
    expect(relayProtocol.directMessages).toBe(client.directMessages)
    expect(relayProtocol.topics).toBe(client.topics)
  })

  test('getMessagingChain returns the configured messaging chain adapter', () => {
    const chain = getMessagingChain()
    expect(chain).toBe(walletGetMessagingChain())
    expect(typeof chain.chainIdentifier).toBe('string')
    expect(typeof chain.createWallet).toBe('function')
  })

  test('active-chain.ts compatibility shim re-exports every runtime symbol from protocol-types.ts', () => {
    for (const key of Object.keys(protocolTypes)) {
      expect((activeChainShim as Record<string, unknown>)[key]).toBe(
        (protocolTypes as Record<string, unknown>)[key],
      )
    }
  })

  test('no app/src production file outside useRelayClient.ts imports legacy activeChain accessors', () => {
    const srcRoot = path.resolve(__dirname, '..')
    const relayClientPath = path.resolve(__dirname, 'useRelayClient.ts')
    const offenders: string[] = []
    const importRe =
      /import\s*\{[^}]*\b(?:activeChain|setActiveChain|getActiveChain|onActiveChainChange)\b[^}]*\}\s*from\s*['"]@frank\/wallet\/chain['"]/s

    for (const file of collectSourceFiles(srcRoot)) {
      if (path.resolve(file) === relayClientPath) continue
      const content = fs.readFileSync(file, 'utf8')
      if (importRe.test(content)) {
        offenders.push(path.relative(srcRoot, file))
      }
    }

    expect(offenders).toEqual([])
  })
})
