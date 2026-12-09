<template>
  <UiDialog
    :open="modelValue"
    hide-header
    :show-close="false"
    size="sm"
    data-test="rename-wallet-dialog"
    @update:open="$emit('update:modelValue', $event)"
  >
    <UiCard
      style="min-width: 320px; max-width: 450px"
      data-test="rename-wallet-card"
    >
      <UiCardSection>
        <div class="text-h6">{{ $t('walletPanel.renameWallet') }}</div>
      </UiCardSection>

      <UiCardSection class="q-pt-none">
        <UiInput
          v-model="inputName"
          dense
          outlined
          autofocus
          :label="$t('walletPanel.walletName')"
          :placeholder="defaultName"
          data-test="rename-wallet-input"
          @keyup="onInputKeyup"
        />
      </UiCardSection>

      <UiCardActions align="between">
        <UiButton
          v-if="currentName"
          flat
          dense
          no-caps
          class="rename-wallet-muted-btn"
          :label="$t('walletPanel.resetDefault')"
          data-test="rename-wallet-reset-btn"
          @click="handleReset"
        />
        <div v-else />
        <div class="row q-gutter-xs">
          <UiButton
            flat
            no-caps
            :label="$t('walletPanel.cancel')"
            color="primary"
            data-test="rename-wallet-cancel-btn"
            @click="handleClose"
          />
          <UiButton
            unelevated
            no-caps
            :label="$t('walletPanel.saveName')"
            color="primary"
            data-test="rename-wallet-save-btn"
            @click="handleSave"
          />
        </div>
      </UiCardActions>
    </UiCard>
  </UiDialog>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import {
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiDialog,
  UiInput,
} from 'src/components/ui'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    chain?: string
    currentName?: string
    defaultName?: string
  }>(),
  {
    chain: '',
    currentName: '',
    defaultName: '',
  },
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'save', name: string): void
  (e: 'reset'): void
}>()

const inputName = ref('')

watch(
  () => props.modelValue,
  open => {
    if (open) {
      inputName.value = props.currentName || ''
    }
  },
  { immediate: true },
)

function onInputKeyup(event: KeyboardEvent) {
  if (event.key === 'Enter') {
    handleSave()
  }
}

function handleSave() {
  emit('save', inputName.value.trim())
  emit('update:modelValue', false)
}

function handleReset() {
  emit('reset')
  emit('update:modelValue', false)
}

function handleClose() {
  emit('update:modelValue', false)
}
</script>

<style lang="scss" scoped>
.rename-wallet-muted-btn {
  color: var(--q-color-text-secondary);
}
</style>
