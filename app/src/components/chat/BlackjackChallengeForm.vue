<template>
  <UiCardSection
    data-testid="blackjack-challenge-form"
    style="min-width: 280px"
  >
    <div class="text-subtitle2">{{ $t('blackjackP2p.challengeTitle') }}</div>
    <div role="radiogroup" class="column q-gutter-xs q-my-xs">
      <label class="row items-center q-gutter-xs cursor-pointer">
        <input v-model="role" type="radio" value="dealer" :disabled="busy" />
        <span>{{ $t('blackjackP2p.roleDealer') }}</span>
      </label>
      <label class="row items-center q-gutter-xs cursor-pointer">
        <input v-model="role" type="radio" value="player" :disabled="busy" />
        <span>{{ $t('blackjackP2p.rolePlayer') }}</span>
      </label>
    </div>
    <UiInput
      v-model="maxBet"
      :disable="busy"
      dense
      data-testid="blackjack-challenge-max"
      :label="$t('blackjackP2p.challengeBetLimit')"
      :suffix="unit"
      inputmode="decimal"
    />
    <div class="text-caption" data-testid="blackjack-challenge-limit">
      {{
        role === 'dealer'
          ? $t('blackjackP2p.limitDealer', { amount: limitDisplay })
          : $t('blackjackP2p.limitPlayer', { amount: limitDisplay })
      }}
    </div>
    <div
      v-if="error"
      role="status"
      class="text-caption text-negative"
      data-testid="blackjack-challenge-error"
    >
      {{ error }}
    </div>
    <div class="text-caption q-mt-xs" data-testid="blackjack-challenge-review">
      {{
        $t(
          role === 'dealer'
            ? 'blackjackP2p.challengeDealerReview'
            : 'blackjackP2p.challengeBeforeBet',
        )
      }}
    </div>
    <div
      v-if="busy"
      role="status"
      class="text-caption q-mt-xs"
      data-testid="blackjack-challenge-pending"
    >
      {{ $t('blackjackP2p.preparingChallenge') }}
    </div>
    <UiButton
      no-caps
      class="q-mt-sm"
      dense
      color="primary"
      data-testid="blackjack-challenge-send"
      :label="$t('blackjackP2p.sendChallenge')"
      :disable="!!error || busy"
      :loading="busy"
      @click="submit"
    />
    <UiButton
      flat
      no-caps
      dense
      class="q-mt-sm q-ml-sm"
      data-testid="blackjack-challenge-cancel"
      :label="$t('blackjackP2p.cancel')"
      @click="$emit('cancel')"
    />
  </UiCardSection>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { formatDisplayAmount } from '../../utils/chain-amount'
import {
  challengeLimitWei,
  type HandRole,
} from '@frank/wallet/message-item-plugins/blackjack/hand'
import { getRelayClient } from '../../composables/useRelayClient'
import { useBalance } from '../../composables/useBalance'
import { useStampChain } from '../../composables/useStampChain'
import { blackjackFeeReserve } from '../../utils/blackjack-hand'
import { stakeMinimumWei } from '@frank/wallet/message-item-plugins/shared/stake-minimum'
import { UiButton, UiCardSection, UiInput } from 'src/components/ui'
import { PAYMENT_FLOOR_INJECTION } from '../../utils/game-stakes'

/**
 * The challenge form opened from the composer's message-type menu, in any chat with any contact.
 * The challenger picks a role and a max bet. The max bet is limited by what this wallet can
 * actually spend: a dealer must cover the worst case from its own balance, a player its own bet.
 */
export default defineComponent({
  name: 'BlackjackChallengeForm',
  components: { UiButton, UiCardSection, UiInput },
  props: {
    busy: { type: Boolean, default: false },
  },
  emits: ['submit', 'cancel'],
  inject: {
    /** The wallet's payment floor for this chain (`PAYMENT_FLOOR_INJECTION`), zero if unknown. */
    paymentFloorWei: {
      from: PAYMENT_FLOOR_INJECTION,
      default: () => (): bigint => 0n,
    },
  },
  setup() {
    const { available, availableLoaded, availableError, availableSupported } =
      useBalance()
    const { stampChain, stampBalanceAtomic } = useStampChain()
    return {
      available,
      availableLoaded,
      availableError,
      availableSupported,
      stampChain,
      stampBalanceAtomic,
    }
  },
  data() {
    // The player role first: it is the one the hosted dealer bot can answer.
    return { role: 'player' as HandRole, maxBet: '' }
  },
  computed: {
    /** The smallest bet: twice the payment floor (`stakeMinimumWei`, the rule every game
     * shares; the dealer bot applies the same rule and returns a smaller bet undealt). */
    minimumStake(): bigint {
      return stakeMinimumWei(
        (this.paymentFloorWei as unknown as () => bigint)(),
      )
    },
    unit(): string {
      return this.stampChain.unit
    },
    limitWei(): bigint | null {
      const usesActiveEvmChain =
        this.stampChain.chainId === getRelayClient().chainIdentifier
      const balance = usesActiveEvmChain
        ? this.availableSupported &&
          this.availableLoaded &&
          !this.availableError
          ? this.available
          : null
        : this.stampBalanceAtomic
      if (balance === null) return null
      const reserve = blackjackFeeReserve(
        usesActiveEvmChain ? 'evm' : 'lotus',
        (this.paymentFloorWei as unknown as () => bigint)(),
      )
      return challengeLimitWei(this.role, balance, reserve)
    },
    limitDisplay(): string {
      return this.limitWei === null
        ? '…'
        : formatDisplayAmount(this.stampChain, this.limitWei)
    },
    maxBetWei(): bigint | null {
      try {
        return this.stampChain.fromDisplayAmount(this.maxBet)
      } catch {
        return null
      }
    },
    error(): string {
      if (this.limitWei === null) return this.$t('blackjackP2p.balanceUnknown')
      if (this.maxBet.trim() === '') return this.$t('blackjackP2p.enterAmount')
      if (this.maxBetWei === null || this.maxBetWei <= 0n)
        return this.$t('blackjackP2p.enterAmount')
      if (this.maxBetWei < this.minimumStake)
        return this.$t('blackjackP2p.belowMinimumBet', {
          amount: formatDisplayAmount(this.stampChain, this.minimumStake),
        })
      if (this.maxBetWei > this.limitWei)
        return this.$t('blackjackP2p.aboveOwnLimit', {
          amount: this.limitDisplay,
        })
      return ''
    },
  },
  watch: {
    'stampChain.chainId'() {
      this.maxBet = ''
    },
  },
  methods: {
    submit() {
      if (this.busy || this.error || this.maxBetWei === null) return
      this.$emit('submit', { role: this.role, maxBetWei: this.maxBetWei })
    },
  },
})
</script>
