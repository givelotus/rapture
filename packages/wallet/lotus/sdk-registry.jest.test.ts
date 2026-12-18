import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { CHAINS } from '@frank/nakamoto'
import { LOTUS_CHAINS, LOTUS_TESTNET } from '@frank/nakamoto/lotus'

const registry = JSON.parse(
  readFileSync(
    resolve(__dirname, '../../../docs/protocol/chains/v1.json'),
    'utf8',
  ),
) as {
  schema_version: number
  chains: Array<{ id: string; identity_probes: unknown[] }>
}

test("the published SDK agrees with Rapture's canonical chain registry", () => {
  expect(registry.schema_version).toBe(1)
  const rows = new Map(registry.chains.map(row => [row.id, row]))
  for (const descriptor of [...CHAINS, ...LOTUS_CHAINS]) {
    expect(rows.get(descriptor.protocolId)).toMatchObject({
      family: descriptor.proxyFamily,
      network: descriptor.network,
      allowed_proxy_capabilities:
        descriptor === LOTUS_TESTNET
          ? ['chronik']
          : descriptor.allowedProxyCapabilities,
      // The Lotus testnet is temporary: it is reset onto a new genesis without an SDK release,
      // so its pinned blocks and Chronik proxy capability are the registry's alone (checked below
      // and in network.jest.test.ts). Every other network's probes must be the SDK's.
      ...(descriptor === LOTUS_TESTNET
        ? {}
        : { identity_probes: descriptor.identityProbes }),
    })
  }
})

test("the registry, not the SDK build, pins the Lotus testnet's blocks", () => {
  const row = registry.chains.find(
    chain => chain.id === LOTUS_TESTNET.protocolId,
  )!
  // Block one is the checkpoint (first, so every `find` of the Chronik checkpoint takes it);
  // the genesis block follows.
  expect(row.identity_probes).toEqual([
    {
      kind: 'block-hash',
      capability: 'chronik',
      height: 1,
      expected:
        '000000024ba67bff413d883b6c59bb6239481e55f040c3fe47eab39151bc0868',
    },
    {
      kind: 'block-hash',
      capability: 'chronik',
      height: 0,
      expected:
        '00000003bcd153666757a5cfe795200bf7655bc6a97a8b42c05a27855a554150',
    },
  ])
})
