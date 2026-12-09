<template>
  <div class="settings-root">
    <UiTabs
      v-model="tab"
      :items="tabItems"
      orientation="vertical"
      class="settings-tabs"
      list-class="settings-tabs__list"
    >
      <template #trigger="{ item }">
        <span class="settings-tabs__trigger">
          <UiIcon
            :name="item.value === 'networking' ? 'cloud' : 'color_lens'"
            size="18px"
          />
          <span>{{ item.label }}</span>
        </span>
      </template>

      <template #panel-networking>
        <div class="row q-pa-md">
          <UiInput
            outlined
            v-model="updateInterval"
            :label="$t('settings.contactRefreshInterval')"
            type="number"
            :hint="$t('settings.contactRefreshIntervalHint')"
            style="width: 100%"
            ref="contactRefreshInterval"
          />
        </div>
      </template>

      <template #panel-appearance>
        <div class="row q-pa-md">
          <UiSwitch :label="$t('settings.darkMode')" v-model="darkMode" />
        </div>
      </template>
    </UiTabs>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType, ref } from 'vue'

import { defaultUpdateInterval } from 'src/utils/constants'
import { UiIcon, UiInput, UiSwitch, UiTabs, type UiTabItem } from './ui'

interface ModelValueType {
  appearance: { darkMode: boolean }
  networking: { updateInterval: number }
}

export default defineComponent({
  components: { UiIcon, UiInput, UiSwitch, UiTabs },
  setup() {
    return {
      contactRefreshInterval: ref<InstanceType<typeof UiInput> | null>(null),
    }
  },
  props: {
    modelValue: {
      type: Object as PropType<ModelValueType>,
      default: () => ({
        appearance: { darkMode: false },
        networking: { updateInterval: defaultUpdateInterval },
      }),
    },
  },
  emits: ['update:modelValue'],
  data() {
    return {
      tab: 'networking',
      darkMode: this.modelValue.appearance.darkMode,
      updateInterval: this.modelValue.networking.updateInterval,
    }
  },
  computed: {
    tabItems(): UiTabItem[] {
      return [
        { value: 'networking', label: this.$t('settings.networking') },
        { value: 'appearance', label: this.$t('settings.appearance') },
      ]
    },
    constructSettings() {
      return {
        networking: {
          updateInterval: this.updateInterval,
        },
        appearance: {
          darkMode: this.darkMode,
        },
      }
    },
  },
  watch: {
    updateInterval() {
      this.$emit('update:modelValue', this.constructSettings)
    },
    darkMode() {
      this.$emit('update:modelValue', this.constructSettings)
    },
  },
  mounted() {
    this.contactRefreshInterval?.focus()
  },
})
</script>

<style scoped>
.settings-tabs__trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.settings-tabs :deep(.settings-tabs__list) {
  min-width: 110px;
}
</style>
