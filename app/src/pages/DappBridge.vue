<template>
  <div class="dapp-bridge-page-container column full-height overflow-hidden">
    <UiHeader>
      <UiToolbar class="q-pl-sm">
        <UiButton
          flat
          dense
          class="q-px-sm"
          icon="menu"
          :aria-label="$t('settings.openMenu')"
          data-test="dapp-bridge-menu"
          @click="$emit('toggleMyDrawerOpen')"
        />
        <UiIcon
          :name="plugIcon"
          size="18px"
          class="dapp-bridge-header-icon q-ml-xs q-mr-xs"
          data-test="dapp-bridge-header-icon"
        />
        <div class="h6 ellipsis">{{ $t('leftDrawer.dappBridge') }}</div>
        <div class="col" />
        <extension-popout-btn />
      </UiToolbar>
    </UiHeader>

    <UiPageContainer class="col full-height overflow-hidden">
      <UiPage
        class="dapp-bridge-page q-ma-none col full-height overflow-y-auto"
        :style-fn="pageStyle"
        data-test="dapp-bridge-page"
      >
        <div class="dapp-bridge-page-inner q-pa-md">
          <dapp-bridge-panel :chain-identifier="chainIdentifier" />
        </div>
      </UiPage>
    </UiPageContainer>
  </div>
</template>

<script lang="ts">
import { defineComponent, onBeforeUnmount, shallowRef } from 'vue'
import {
  getMessagingChain,
  onMessagingChainChange,
} from 'src/composables/useRelayClient'
import DappBridgePanel from 'src/components/panels/DappBridgePanel.vue'
import ExtensionPopoutBtn from 'src/components/navigation/ExtensionPopoutBtn.vue'
import {
  UiButton,
  UiHeader,
  UiIcon,
  UiPage,
  UiPageContainer,
  UiToolbar,
  type UiPageStyleFn,
} from 'src/components/ui'
import { viewportPageStyle } from 'src/utils/layout'
import { FA_PLUG_CIRCLE_PLUS_ICON } from 'src/utils/extension-download'

export default defineComponent({
  name: 'DappBridgePage',
  components: {
    DappBridgePanel,
    ExtensionPopoutBtn,
    UiButton,
    UiHeader,
    UiIcon,
    UiPage,
    UiPageContainer,
    UiToolbar,
  },
  emits: [
    'toggleMyDrawerOpen',
    'toggleContactDrawerOpen',
    'setupNavigationLocked',
    'setupCompleted',
  ],
  setup() {
    // The app's selected network; personas follow it when it changes.
    const chainIdentifier = shallowRef(getMessagingChain().chainIdentifier)
    onBeforeUnmount(
      onMessagingChainChange(chain => {
        chainIdentifier.value = chain.chainIdentifier
      }),
    )
    return {
      chainIdentifier,
      pageStyle: viewportPageStyle as UiPageStyleFn,
      plugIcon: FA_PLUG_CIRCLE_PLUS_ICON,
    }
  },
})
</script>

<style scoped>
.dapp-bridge-page-container {
  width: 100%;
  max-width: 100%;
  height: 100%;
  min-height: 0;
}

.dapp-bridge-page {
  width: 100%;
  max-width: 100%;
  height: 100%;
  min-height: 0 !important;
  overscroll-behavior-y: contain;
  padding-bottom: calc(5rem + env(safe-area-inset-bottom, 0px));
}

.dapp-bridge-page-inner {
  max-width: 760px;
  width: 100%;
  margin: 0 auto;
}

.dapp-bridge-header-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  color: var(--q-theme-header-text, inherit);
  fill: currentColor;
}

.dapp-bridge-header-icon :deep(svg) {
  display: block;
  width: 18px;
  height: 18px;
  fill: currentColor;
}

.dapp-bridge-header-icon :deep(path) {
  fill: currentColor;
}
</style>
