<template>
  <div class="q-py-sm" data-testid="dapp-swap-view">
    <template v-if="venue">
      <!-- Which venue is in use, and a choice when the chain has more than one. -->
      <div
        v-if="venue.label"
        class="row items-center justify-between q-px-xs q-pb-sm"
      >
        <div class="row items-center q-gutter-x-xs">
          <UiIcon name="swap_horiz" color="primary" size="18px" />
          <template v-if="venues.length > 1">
            <UiButton
              v-for="option in venues"
              :key="option.id"
              dense
              no-caps
              unelevated
              size="sm"
              :outline="option.id !== venue.id"
              :color="option.id === venue.id ? 'primary' : undefined"
              :label="option.label"
              :data-testid="`swap-venue-${option.id}`"
              @click="chosenVenueId = option.id"
            />
          </template>
          <span
            v-else
            class="text-subtitle2 text-weight-bold"
            data-testid="swap-venue"
          >
            {{ venue.label }}
          </span>
        </div>
        <span
          v-if="venue.note"
          class="text-caption dapp-swap-muted"
          data-testid="swap-venue-note"
        >
          {{ $t(venue.note.key, venue.note.params ?? {}) }}
        </span>
      </div>
      <component
        :is="venue.panel"
        :key="`${selectedWallet}:${venue.id}`"
        v-bind="venue.panelProps"
      />
    </template>
    <UiCard v-else flat bordered>
      <UiCardSection role="status" data-testid="swap-unavailable">
        <div class="text-subtitle1 text-weight-medium">
          {{ $t('walletPanel.swapUnavailable') }}
        </div>
        <p class="text-body2 dapp-swap-muted q-mt-sm q-mb-none">
          {{ $t('swap.unavailableNetwork') }}
        </p>
      </UiCardSection>
    </UiCard>
  </div>
</template>

<script lang="ts">
import { computed, defineComponent, ref, watch } from 'vue'
import { UiButton, UiCard, UiCardSection, UiIcon } from 'src/components/ui'
import { swapVenuesForWallet, type SwapPanels } from 'src/swap/venues'
import EvmSwapPanel from './EvmSwapPanel.vue'
import SolanaSwapPanel from './SolanaSwapPanel.vue'

// Which panel serves which adapter. A new exchange protocol adds its panel here.
const PANELS: SwapPanels = {
  evm: { 'uniswap-v4': EvmSwapPanel, 'hyperswap-v2': EvmSwapPanel },
  solana: SolanaSwapPanel,
}

/**
 * The swap shell. It knows a wallet's venues only through `SwapVenuePresentation` (an id, a
 * label, a note, a panel): it names the venue in use, offers a choice when there are several,
 * and mounts that venue's panel. What a swap is on any chain family is the panel's business.
 */
export default defineComponent({
  name: 'DAppSwapView',
  components: { UiButton, UiCard, UiCardSection, UiIcon },
  props: {
    // Which wallet and which of its networks are always given: there is no default network.
    selectedWallet: {
      type: String,
      required: true,
    },
    isTestnet: {
      type: Boolean,
      required: true,
    },
  },
  setup(props) {
    const venues = computed(() =>
      swapVenuesForWallet(props.selectedWallet, props.isTestnet, PANELS),
    )
    const chosenVenueId = ref<string>()
    watch(
      () => [props.selectedWallet, props.isTestnet],
      () => {
        chosenVenueId.value = undefined
      },
    )
    const venue = computed(
      () =>
        venues.value.find(option => option.id === chosenVenueId.value) ??
        venues.value[0],
    )
    return { venues, venue, chosenVenueId }
  },
})
</script>

<style lang="scss" scoped>
.dapp-swap-muted {
  color: var(--q-color-text-secondary);
}
</style>
