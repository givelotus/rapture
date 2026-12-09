<template>
  <UiCard class="q-px-sm q-pb-md dialog-medium">
    <UiCardSection class="row items-center">
      <UiAvatar icon="signal_wifi_off" color="negative" text-color="white" />
      <span class="q-ml-sm"
        >Lost connection to relay server. Would you like to reconnect?</span
      >
    </UiCardSection>

    <UiCardActions align="right">
      <UiButton flat label="Close" color="primary" @click="closeDialog" />
      <UiButton flat label="Retry" color="primary" @click="onRetry" />
    </UiCardActions>
  </UiCard>
</template>

<script lang="ts">
import { useRelayClient, useWallet } from 'src/utils/clients'
import { defineComponent } from 'vue'
import {
  UiAvatar,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  usePopupClose,
} from 'src/components/ui'
import { dismissTopOverlay, quasarOverlayShowing } from 'src/utils/navigation'

export default defineComponent({
  components: {
    UiAvatar,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
  },
  emits: ['close'],
  setup(_props, { emit }) {
    const wallet = useWallet()
    const relayClient = useRelayClient()
    const popupClose = usePopupClose()

    const closeDialog = () => {
      if (popupClose) {
        popupClose()
      }
      emit('close')
      if (!popupClose && quasarOverlayShowing()) {
        dismissTopOverlay()
      }
    }

    const connect = () => {
      if (!wallet.myAddress) {
        return
      }
      relayClient.setUpWebsocket(wallet.myAddress)
    }

    const onRetry = () => {
      connect()
      closeDialog()
    }

    return {
      closeDialog,
      connect,
      onRetry,
    }
  },
})
</script>
