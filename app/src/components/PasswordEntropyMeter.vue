<template>
  <div
    class="password-entropy-meter"
    role="status"
    aria-live="polite"
    data-test="password-entropy-meter"
    :data-tier="result.tier"
    :data-level="result.level"
  >
    <div class="password-entropy-meter__bars" aria-hidden="true">
      <span
        v-for="segment in 4"
        :key="segment"
        class="password-entropy-meter__segment"
        :class="segmentClass(segment)"
        data-test="password-entropy-segment"
      />
    </div>
    <div class="password-entropy-meter__meta">
      <span
        v-if="result.label"
        class="password-entropy-meter__label"
        :class="`password-entropy-meter__label--${result.tier}`"
        data-test="password-entropy-label"
      >
        {{ result.label }}
      </span>
      <span
        v-if="showEntropy && result.bitsDisplay"
        class="password-entropy-meter__bits"
        data-test="password-entropy-bits"
      >
        {{ result.bitsDisplay }}
      </span>
    </div>
    <p
      v-if="result.guidance"
      class="password-entropy-meter__guidance"
      data-test="password-entropy-guidance"
    >
      {{ result.guidance }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import {
  evaluatePasswordStrength,
  PASSWORD_MIN_LENGTH,
} from '../utils/password-entropy'

const props = withDefaults(
  defineProps<{
    password: string
    minLength?: number
    showEntropy?: boolean
  }>(),
  {
    minLength: PASSWORD_MIN_LENGTH,
    showEntropy: true,
  },
)

const result = computed(() =>
  evaluatePasswordStrength(props.password, props.minLength),
)

function segmentClass(segment: number): string {
  if (result.value.level < segment) {
    return 'password-entropy-meter__segment--empty'
  }
  return `password-entropy-meter__segment--${result.value.tier}`
}
</script>

<style scoped>
.password-entropy-meter {
  margin-top: 6px;
  margin-bottom: 8px;
}

.password-entropy-meter__bars {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 4px;
  height: 6px;
}

.password-entropy-meter__segment {
  border-radius: 3px;
  transition: background-color 150ms ease;
}

.password-entropy-meter__segment--empty {
  background-color: var(--ui-border-subtle, rgba(128, 128, 128, 0.25));
}

.password-entropy-meter__segment--short,
.password-entropy-meter__segment--weak {
  background-color: var(--q-negative, #d93025);
}

.password-entropy-meter__segment--fair {
  background-color: var(--q-warning, #e37400);
}

.password-entropy-meter__segment--good {
  background-color: var(--q-primary, #1a73e8);
}

.password-entropy-meter__segment--strong {
  background-color: var(--q-positive, #188038);
}

.password-entropy-meter__meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-top: 4px;
  font-size: 0.75rem;
  line-height: 1.3;
}

.password-entropy-meter__label {
  font-weight: 600;
}

.password-entropy-meter__label--short,
.password-entropy-meter__label--weak {
  color: var(--q-negative, #d93025);
}

.password-entropy-meter__label--fair {
  color: var(--q-warning, #e37400);
}

.password-entropy-meter__label--good {
  color: var(--q-primary, #1a73e8);
}

.password-entropy-meter__label--strong {
  color: var(--q-positive, #188038);
}

.password-entropy-meter__bits {
  opacity: 0.78;
  font-variant-numeric: tabular-nums;
}

.password-entropy-meter__guidance {
  margin: 2px 0 0;
  font-size: 0.75rem;
  line-height: 1.35;
  opacity: 0.8;
}
</style>
