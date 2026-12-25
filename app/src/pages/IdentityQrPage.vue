<template>
  <UiPageContainer class="col full-height overflow-hidden">
    <UiPage
      class="q-ma-none q-pa-sm identity-qr-page"
      :style-fn="pageStyle"
      data-test="identity-qr-page"
    >
      <identity-qr-dialog
        :model-value="true"
        inline
        @update:model-value="onClose"
        @scan="onScan"
      />
    </UiPage>
  </UiPageContainer>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import IdentityQrDialog from '../components/dialogs/IdentityQrDialog.vue'
import { UiPage, UiPageContainer, type UiPageStyleFn } from 'src/components/ui'
import { viewportPageStyle } from '../utils/layout'
import { goBack } from '../utils/navigation'
import { extractClaimLinkRouteTarget } from '../utils/claim-link-target'

export default defineComponent({
  name: 'IdentityQrPage',
  components: {
    IdentityQrDialog,
    UiPage,
    UiPageContainer,
  },
  setup() {
    return {
      pageStyle: viewportPageStyle as UiPageStyleFn,
    }
  },
  methods: {
    onClose(val: boolean) {
      if (val) return
      const from = this.$route?.query?.from
      const returnPath =
        typeof from === 'string' &&
        from.startsWith('/') &&
        !from.startsWith('//')
          ? from
          : '/chat'
      goBack(this.$router, returnPath)
    },
    onScan(scanned: string) {
      const trimmed = (scanned || '').trim()
      if (!trimmed) return
      const claimTarget = extractClaimLinkRouteTarget(trimmed)
      if (claimTarget) {
        void this.$router.replace(claimTarget)
        return
      }
      const mode = this.$route?.query?.mode
      const basePath = mode === 'contact' ? '/add-contact' : '/new-conversation'
      // The scan is done: its result takes this screen's place.
      void this.$router.replace(`${basePath}?to=${encodeURIComponent(trimmed)}`)
    },
  },
})
</script>

<style scoped>
.identity-qr-page {
  max-width: 100%;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  padding-bottom: calc(64px + env(safe-area-inset-bottom, 0px));
}
.identity-qr-page :deep(.identity-qr-action-grid) {
  gap: 8px;
}
.identity-qr-page :deep(.identity-qr-action-grid .ui-btn) {
  min-width: 0;
  white-space: normal;
  height: auto;
  min-height: 36px;
  line-height: 1.25;
  padding: 6px 10px;
}
.identity-qr-page :deep(.identity-qr-action-grid .ui-btn__label) {
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: center;
}
@media (max-width: 520px) {
  .identity-qr-page :deep(.identity-qr-action-grid) {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }
  .identity-qr-page :deep(.identity-qr-action-grid .ui-btn) {
    width: 100%;
  }
}
</style>
