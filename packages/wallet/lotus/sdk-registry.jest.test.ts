import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CHAINS } from "@frank/nakamoto";
import { LOTUS_V2_CHAINS } from "@frank/nakamoto/lotus-v2";

const registry = JSON.parse(
  readFileSync(resolve(__dirname, "../../../docs/protocol/chains/v1.json"), "utf8")
) as {
  schema_version: number;
  chains: Array<{ id: string }>;
};

test("the published SDK agrees with Rapture's canonical chain registry", () => {
  expect(registry.schema_version).toBe(1);
  const rows = new Map(registry.chains.map(row => [row.id, row]));
  for (const descriptor of [...CHAINS, ...LOTUS_V2_CHAINS]) {
    // External @frank/nakamoto/lotus-v2 0.0.2 still emits pre-rename `lotus-v2-*` protocolIds
    // until upstream givelotus/lotus publishes the canonical rename.
    const canonicalId = descriptor.protocolId.replace(/^lotus-v2-/, "lotus-");
    expect(rows.get(canonicalId)).toMatchObject({
      family: descriptor.proxyFamily,
      network: descriptor.network,
      allowed_proxy_capabilities: descriptor.allowedProxyCapabilities,
      identity_probes: descriptor.identityProbes,
    });
  }
});
