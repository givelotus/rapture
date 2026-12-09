<template>
  <TabsRoot
    :model-value="modelValue"
    :default-value="modelValue === undefined ? defaultValue : undefined"
    :orientation="orientation"
    :activation-mode="activationMode"
    class="ui-tabs"
    :class="`ui-tabs--${orientation}`"
    @update:model-value="val => emit('update:modelValue', String(val))"
  >
    <TabsList :aria-label="ariaLabel" class="ui-tabs__list" :class="listClass">
      <slot name="list">
        <TabsTrigger
          v-for="item in items"
          :key="item.value"
          :value="item.value"
          :disabled="item.disabled"
          as-child
        >
          <button
            :id="item.id"
            type="button"
            :aria-label="item.ariaLabel"
            v-bind="
              item.ariaControls ? { 'aria-controls': item.ariaControls } : {}
            "
            class="ui-tabs__trigger"
            :class="item.class"
            @click="emit('tabClick', item.value)"
          >
            <slot
              name="trigger"
              :item="item"
              :active="modelValue === item.value"
            >
              <span class="ui-tabs__trigger-label">{{
                item.label ?? item.value
              }}</span>
              <span
                v-if="
                  item.badge !== undefined &&
                  item.badge !== null &&
                  item.badge !== ''
                "
                class="ui-tabs__badge"
                aria-hidden="true"
              >
                {{ item.badge }}
              </span>
            </slot>
          </button>
        </TabsTrigger>
      </slot>
    </TabsList>

    <slot name="panels">
      <template v-if="!decoupled">
        <TabsContent
          v-for="item in items"
          :key="item.value"
          :value="item.value"
          class="ui-tabs__panel"
        >
          <slot :name="`panel-${item.value}`" :item="item">
            <slot name="panel" :item="item" />
          </slot>
        </TabsContent>
      </template>
    </slot>
  </TabsRoot>
</template>

<script setup lang="ts">
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'

export interface UiTabItem {
  value: string
  label?: string
  id?: string
  ariaLabel?: string
  ariaControls?: string
  disabled?: boolean
  badge?: string | number
  class?: string
}

withDefaults(
  defineProps<{
    items?: UiTabItem[]
    modelValue?: string
    defaultValue?: string
    orientation?: 'horizontal' | 'vertical'
    activationMode?: 'automatic' | 'manual'
    /**
     * When true, renders only the `TabsList` + triggers so external sibling
     * panels (e.g. `LeftDrawer.vue` `#rail-panel-*`) stay decoupled in layout.
     */
    decoupled?: boolean
    ariaLabel?: string
    listClass?: string
  }>(),
  {
    items: () => [],
    modelValue: undefined,
    defaultValue: undefined,
    orientation: 'horizontal',
    activationMode: 'automatic',
    decoupled: false,
    ariaLabel: undefined,
    listClass: undefined,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  'tabClick': [value: string]
}>()
</script>
