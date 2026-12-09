<template>
  <div class="col q-gutter-y-md" data-test="eula-step">
    <div class="row justify-center p-mx-sm text-h6">
      {{ $t('setup.welcomeToStampChat') }}
    </div>

    <UiBanner
      rounded
      class="bg-primary text-white"
      data-test="eula-testnet-banner"
    >
      <template #avatar>
        <UiIcon name="info" color="white" />
      </template>
      <div class="text-subtitle2 text-weight-bold">
        {{ $t('setup.networkTitle') }}
      </div>
      <div>
        {{ $t('setup.testnetDisclaimer') }}
      </div>
    </UiBanner>

    <UiCard flat bordered class="q-pa-sm" data-test="eula-economic-disclosure">
      <UiCardSection class="q-pb-xs">
        <div class="text-subtitle1 text-weight-bold">
          {{ $t('setup.economicModelTitle') }}
        </div>
        <div class="text-body2 q-mt-xs" data-test="eula-costs-explanation">
          {{ $t('setup.costsDisclaimer') }}
        </div>
      </UiCardSection>

      <UiCardSection class="q-pt-xs">
        <UiList dense>
          <UiListItem data-test="eula-dm-payment">
            <template #avatar>
              <UiIcon name="send" color="primary" />
            </template>
            <div class="text-weight-medium">
              {{ $t('setup.directMessagesTitle') }}
            </div>
            <div class="text-caption">
              {{ $t('setup.directMessagesDesc') }}
            </div>
          </UiListItem>

          <UiListItem data-test="eula-topic-burn">
            <template #avatar>
              <UiIcon name="local_fire_department" color="negative" />
            </template>
            <div class="text-weight-medium">
              {{ $t('setup.topicActionsTitle') }}
            </div>
            <div class="text-caption">
              {{ $t('setup.topicActionsDesc') }}
            </div>
          </UiListItem>
        </UiList>
      </UiCardSection>

      <UiSeparator />

      <UiCardSection data-test="eula-funding-info">
        <div class="text-subtitle2 text-weight-medium">
          {{ $t('setup.fundingTitle') }}
        </div>
        <div class="text-caption">
          {{ $t('setup.fundingDesc') }}
        </div>
      </UiCardSection>
    </UiCard>

    <div class="row q-gutter-y-md text-body2" data-test="eula-disclaimer">
      {{ $t('setup.eulaDisclaimer') }}
    </div>

    <div class="row q-gutter-y-md text-body2" data-test="eula-understand">
      {{ $t('setup.eulaYouUnderstand') }}
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import {
  UiBanner,
  UiCard,
  UiCardSection,
  UiIcon,
  UiList,
  UiListItem,
  UiSeparator,
} from 'src/components/ui'

export default defineComponent({
  components: {
    UiBanner,
    UiCard,
    UiCardSection,
    UiIcon,
    UiList,
    UiListItem,
    UiSeparator,
  },
})
</script>
