import {
  getChainRegistryEntry,
  installDefaultStampResolver,
} from '@frank/wallet/chain'
import {
  createStampDefaultResolver,
  defaultStaticStampForChain,
  stampPolicyConfig,
} from '@frank/wallet/oracle'
import { useOracleStore } from '../stores/oracle'

/** Bind the already-configured chain before restoration starts any account runtime effects. */
import { getMessagingChain } from '../composables/useRelayClient'

export default function bootStampPricing(): void {
  const chain = getMessagingChain()
  const entry = getChainRegistryEntry(chain.chainIdentifier)
  if (!entry)
    throw new Error('Stamp pricing requires a configured canonical chain')
  const oracle = useOracleStore()
  const fallbackCoin = defaultStaticStampForChain(chain.chainIdentifier)
  installDefaultStampResolver(
    chain.chainIdentifier,
    createStampDefaultResolver({
      chainIdentifier: chain.chainIdentifier,
      asset: entry.kind,
      supportsDirectMessages: chain.capabilities.directMessages,
      baseUnitsPerCoin: chain.fromDisplayAmount('1'),
      fallbackStamp: chain.fromDisplayAmount(fallbackCoin),
      config: stampPolicyConfig(
        import.meta.env.QCLI_FRANK_DM_DEFAULT_STAMP_AVU,
      ),
      getRates: async () => {
        await oracle.restored
        return oracle.current
      },
    }),
  )
}
