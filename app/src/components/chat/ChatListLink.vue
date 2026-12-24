<template>
  <!-- TODO: We need a better way to handle multiple pages and types of chats. -->
  <UiListItem
    :active="isActive"
    active-class="active-chat-list-item"
    clickable
    class="chat-list-link-item"
    @click="setRoute()"
  >
    <template #avatar>
      <div class="chat-list-link-avatar-section">
        <UiAvatar rounded size="32px">
          <UiIcon v-if="icon" :name="icon" size="24px" />
          <img v-else-if="lightIcon && !isDarkTheme" :src="lightIcon" />
          <img v-else src="@brand-sidebar-logo" />
        </UiAvatar>
      </div>
    </template>
    <span>{{ title }}</span>
  </UiListItem>
</template>

<script lang="ts">
import { computed, defineComponent } from 'vue'
import { useRouter } from 'vue-router'
import { UiAvatar, UiIcon, UiListItem } from 'src/components/ui'
import { isDarkTheme } from 'src/utils/theme'
import { getActiveBrand } from '../../config/brand'
import lightIcon from '@brand-light-icon.png'

export default defineComponent({
  components: { UiAvatar, UiIcon, UiListItem },
  setup(props) {
    const router = useRouter()
    return {
      isDarkTheme,
      lightIcon: getActiveBrand().lightArtwork ? lightIcon : undefined,
      isActive: computed(() => {
        return router.currentRoute.value.path === props.route
      }),
      setRoute() {
        router.push(props.route).catch(() => {
          // Don't care. Probably duplicate route
        })
      },
    }
  },
  props: {
    title: {
      type: String,
      required: true,
    },
    route: {
      type: String,
      required: true,
    },
    icon: {
      type: String,
      required: false,
      default: () => null,
    },
  },
})
</script>
<style lang="scss" scoped>
.active-chat-list-item {
  background: color-mix(
    in srgb,
    var(--q-primary, #c8431e) 10%,
    var(--q-color-bg-active, #2a201c)
  );
  color: var(--q-color-text);
  font-weight: 600;
  box-shadow: inset -3px 0 0 0 var(--q-primary, #c8431e);
}

.chat-list-link-item {
  min-height: 50px;
  height: 50px;
  max-height: 50px;
  box-sizing: border-box;
  padding: 0 16px;
}

.chat-list-link-avatar-section {
  min-width: 36px;
  padding-right: 12px;
}
</style>
