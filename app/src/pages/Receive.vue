<template>
  <UiPageContainer>
    <UiPage class="q-ma-none q-pa-sm">
      <UiCard>
        <UiCardSection>
          <div class="text-h6" id="receive-balance-heading">
            {{ $t('receiveBitcoinDialog.walletStatus') }}
          </div>
        </UiCardSection>
        <UiCardSection>
          <div
            class="text-bold text-subtitle1 text-center"
            role="status"
            aria-live="polite"
            aria-labelledby="receive-balance-heading"
            data-testid="receive-balance"
            :title="loaded ? exactBalance : undefined"
          >
            {{ balanceText }}
          </div>
          <div
            v-if="hasError"
            class="text-negative text-caption text-center"
            data-testid="receive-balance-error"
          >
            {{ $t('receiveBitcoinDialog.balanceUnavailable') }}
          </div>
          <div
            v-if="isEmpty"
            class="text-caption text-center q-mt-sm"
            data-testid="receive-no-funds-hint"
          >
            {{ $t('receiveBitcoinDialog.noFundsHint', { ticker }) }}
          </div>
        </UiCardSection>
        <UiSeparator />
        <UiCardSection>
          <div class="row">
            <qrcode-vue
              v-if="displayAddress"
              style="margin-left: auto; margin-right: auto"
              :value="displayAddress"
              :size="300"
              level="H"
            />
          </div>
          <div class="row">
            <UiInput
              class="fit"
              filled
              autogrow
              :model-value="displayAddress"
              readonly
            >
              <template #after>
                <UiButton
                  dense
                  color="primary"
                  flat
                  icon="content_copy"
                  :aria-label="$t('a11y.copyAddress')"
                  :disable="!displayAddress"
                  data-testid="receive-copy-address"
                  @click="copyAddress"
                />
              </template>
            </UiInput>
          </div>
        </UiCardSection>
        <UiCardActions align="right">
          <UiButton :label="$t('close')" color="primary" @click="close" />
        </UiCardActions>
      </UiCard>
    </UiPage>
  </UiPageContainer>
</template>

<script lang="ts">
import { goBack } from 'src/utils/navigation'
import { computed, defineComponent } from 'vue'
import { useRouter } from 'vue-router'

import QrcodeVue from 'qrcode.vue'
import { copyToClipboard } from 'src/utils/clipboard'
import {
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiInput,
  UiPage,
  UiPageContainer,
  UiSeparator,
} from 'src/components/ui'
import { useMainBalance } from 'src/composables/useChainBalance'
import { useStampReceiveAddress } from 'src/composables/useStampReceiveAddress'
import { addressCopiedNotify, errorNotify } from 'src/utils/notifications'

export default defineComponent({
  setup() {
    const router = useRouter()
    // Follow the active Stamp chain's ChainAdapter for both balance and receive address.
    const {
      formattedBalance,
      exactBalance,
      loaded,
      hasError,
      balance,
      ticker,
    } = useMainBalance()
    const { address: stampAddress } = useStampReceiveAddress(() => true)
    // An em dash (not "0") until the first successful fetch: an unloaded or failed balance must
    // not look like a real zero.
    const balanceText = computed(() =>
      loaded.value ? formattedBalance.value : '\u2014',
    )
    const isEmpty = computed(() => loaded.value && balance.value === 0n)
    const displayAddress = computed(() => stampAddress.value)

    return {
      displayAddress,
      balanceText,
      exactBalance,
      loaded,
      isEmpty,
      hasError,
      ticker,
      close() {
        goBack(router, '/wallet')
      },
      async copyAddress() {
        if (!displayAddress.value) return
        try {
          await copyToClipboard(displayAddress.value)
          addressCopiedNotify()
        } catch (err) {
          errorNotify(err, {
            fallbackKey: 'receiveBitcoinDialog.unableCopyAddress',
          })
        }
      },
    }
  },
  components: {
    QrcodeVue,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiInput,
    UiPage,
    UiPageContainer,
    UiSeparator,
  },
})
</script>
