<template>
  <div
    v-if="
      (status === 'confirmed' && feeReview) ||
      status === 'error' ||
      status === 'payment-pending' ||
      status === 'pending'
    "
    class="suffix-buttons"
  >
    <UiTooltip
      v-if="
        (status === 'error' && retryable) ||
        (status === 'confirmed' && feeReview)
      "
      :content="$t('outgoing.reviewRecoveryFee')"
      :disabled="!feeReview"
    >
      <UiButton
        :icon="feeReview ? 'receipt_long' : 'replay'"
        dense
        flat
        size="xs"
        :loading="retrying"
        :disable="retrying"
        class="suffix-action-btn"
        :aria-label="
          $t(feeReview ? 'outgoing.reviewRecoveryFee' : 'a11y.resendMessage')
        "
        data-testid="outgoing-retry"
        @click="$emit('resendClick')"
      />
    </UiTooltip>
    <UiButton
      v-if="status !== 'confirmed'"
      icon="delete"
      dense
      flat
      size="xs"
      class="suffix-action-btn"
      :aria-label="$t('outgoing.discard')"
      data-testid="outgoing-discard"
      @click="$emit('discardClick')"
    />
  </div>
  <!-- Select mode (see this file's script header): a message has exactly one action while
  selecting -- delete -- shown plainly rather than behind a hover/tap reveal, since select mode
  itself is already the explicit "I'm here to delete things" gesture. -->
  <div v-else-if="status === 'confirmed' && selectMode" class="suffix-buttons">
    <UiButton
      icon="delete"
      dense
      flat
      size="xs"
      class="suffix-action-btn"
      color="negative"
      :aria-label="$t('a11y.deleteMessage')"
      @click.stop="buttonClicked('delete')"
    />
  </div>
  <div
    v-else-if="status === 'confirmed'"
    class="suffix-buttons suffix-buttons--confirmed"
    :class="{ 'suffix-buttons--open': showMenu || mouseOver }"
    @mouseover="mouseoverCheckMobile()"
    @mouseleave="mouseOver = false"
  >
    <UiButton
      v-show="!showMenu && !mouseOver"
      dense
      flat
      size="xs"
      icon="more_vert"
      class="suffix-action-btn suffix-action-btn--overflow"
      :aria-label="$t('a11y.messageActions')"
      @click.stop="menuClicked"
    />
    <template v-for="button in buttonNames" :key="button">
      <UiButton
        v-show="mouseOver || showMenu"
        :icon="button"
        dense
        flat
        size="xs"
        class="suffix-action-btn"
        :aria-label="$t(buttonLabelKeys[button])"
        @click.stop="buttonClicked(button)"
      />
    </template>
  </div>
</template>

<script lang="ts">
import { defineComponent, inject, ref, type Ref } from 'vue'
import { UiButton, UiTooltip } from '../../ui'

// Direct user feedback (2026-09-28): delete used to sit in this same always-there hover row
// alongside reply/forward/info, one destructive click away during ordinary browsing. It's now
// exclusive to "select mode" (`chatSelectMode`, provided by ChatLayout.vue and toggled from its
// overflow menu -- see that file) -- everyday hover only ever offers reply/forward/info, and
// delete only ever appears once the user has explicitly opted into a delete-focused view.
const ButtonNames = ['reply', 'forward', 'info'] as const
const ButtonLabelKeys = {
  reply: 'a11y.replyToMessage',
  forward: 'a11y.forwardMessage',
  info: 'a11y.messageInfo',
} as const
const AllButtonEvents = ['delete', 'reply', 'forward', 'info'].map(
  buttonName => `${buttonName}Click` as const,
)
type ButtonType = (typeof ButtonNames)[number] | 'delete'

function isTouchPrimary(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(hover: none) and (pointer: coarse)').matches
  )
}

export default defineComponent({
  name: 'ChatMessageSuffixButtons',
  components: {
    UiButton,
    UiTooltip,
  },
  emits: [...AllButtonEvents, 'resendClick', 'discardClick'],
  props: {
    feeReview: { type: Boolean, default: false },
    retrying: { type: Boolean, default: false },
    status: {
      type: String,
      required: true,
    },
    /** A failed message the same send would refuse again (too large to send) has no Retry. */
    retryable: {
      type: Boolean,
      required: false,
      default: true,
    },
  },
  setup(props, { emit }) {
    const showMenu = ref(false)
    const mouseOver = ref(false)
    // Falls back to "never in select mode" for any usage outside ChatLayout.vue's provide (e.g. a
    // future test harness) rather than throwing on a missing injection.
    const selectMode = inject<Ref<boolean>>('chatSelectMode', ref(false))
    return {
      mouseOver,
      showMenu,
      selectMode,
      buttonNames: ButtonNames,
      buttonLabelKeys: ButtonLabelKeys,
      mouseoverCheckMobile() {
        // only set mouseover if not on touch-only mobile
        mouseOver.value = !isTouchPrimary()
      },
      menuClicked() {
        showMenu.value = !showMenu.value
      },
      buttonClicked(button: ButtonType) {
        const clickEvent = `${button}Click` as const
        emit(clickEvent)
        // Only flip boolean state if using 3-dot menu button on mobile
        if (isTouchPrimary()) {
          showMenu.value = !showMenu.value
        }
      },
    }
  },
})
</script>

<style scoped>
.suffix-buttons {
  display: inline-flex;
  align-items: center;
  margin-inline-start: 4px;
}
.suffix-buttons--confirmed {
  max-width: 0;
  max-height: 0;
  margin-inline-start: 0;
  overflow: hidden;
  opacity: 0;
  transition:
    max-width 140ms ease,
    max-height 140ms ease,
    margin-inline-start 140ms ease,
    opacity 140ms ease;
}
.suffix-buttons--confirmed:hover,
.suffix-buttons--confirmed:focus-within,
.suffix-buttons--open {
  max-width: 120px;
  max-height: 24px;
  margin-inline-start: 2px;
  opacity: 1;
}
.suffix-action-btn {
  padding: 0 2px;
  min-width: 20px;
  min-height: 20px;
  line-height: 1;
  color: inherit;
}

.suffix-action-btn--overflow {
  opacity: 0;
  transition: opacity 140ms ease;
}

.suffix-buttons--confirmed:hover .suffix-action-btn--overflow,
.suffix-buttons--confirmed:focus-within .suffix-action-btn--overflow,
.suffix-buttons--open .suffix-action-btn--overflow {
  opacity: 1;
}

@media (hover: none) {
  .suffix-buttons--confirmed {
    max-width: none;
    max-height: none;
    margin-inline-start: 2px;
    overflow: visible;
    opacity: 1;
  }

  .suffix-action-btn--overflow {
    opacity: 1;
  }
}
</style>
