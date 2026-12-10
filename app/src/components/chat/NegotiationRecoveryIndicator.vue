<template>
  <span
    v-if="
      status.snapshot &&
      status.snapshot.state !== 'ready' &&
      status.snapshot.state !== 'unsupported' &&
      status.snapshot.state !== 'restoring' &&
      status.snapshot.state !== 'scanning'
    "
    class="negotiation-recovery-indicator"
  >
    <UiTooltip :content="$t(`negotiationRecovery.${status.snapshot.state}`)">
      <UiButton
        flat
        dense
        round
        size="sm"
        icon="sync_problem"
        color="warning"
        :aria-label="$t(`negotiationRecovery.${status.snapshot.state}`)"
      />
    </UiTooltip>
    <span
      data-testid="negotiation-recovery-status"
      class="q-sr-only"
      role="status"
      aria-live="polite"
      >{{ $t(`negotiationRecovery.${status.snapshot.state}`) }}</span
    >
  </span>
</template>
<script lang="ts">
import { defineComponent } from 'vue'
import { UiButton, UiTooltip } from 'src/components/ui'
import { negotiationRecoveryStatus as status } from '../../utils/negotiation-recovery'
export default defineComponent({
  name: 'NegotiationRecoveryIndicator',
  components: { UiButton, UiTooltip },
  setup: () => ({ status }),
})
</script>
<style scoped>
.negotiation-recovery-indicator {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}
</style>
