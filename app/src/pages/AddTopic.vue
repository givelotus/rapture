<template>
  <UiPageContainer>
    <UiPage class="q-ma-none q-pa-sm">
      <UiCard>
        <UiCardSection>
          <div class="text-h6">{{ $t('newTopicDialog.newTopic') }}</div>
        </UiCardSection>
        <UiCardSection>
          <UiInput
            ref="topicInput"
            v-model="topic"
            outlined
            dense
            :rules="[
              val =>
                String(val ?? '').length > 3 ||
                $t('newTopicDialog.topicNameMinLength'),
              val =>
                /^[a-zA-Z0-9.]+$/.test(String(val ?? '')) ||
                $t('newTopicDialog.topicNameRules'),
            ]"
            :placeholder="$t('newTopicDialog.enterTopic')"
            data-test="add-topic-input"
            @keydown.enter.prevent="addTopic()"
          />
        </UiCardSection>
        <UiCardActions align="right">
          <UiButton
            flat
            no-caps
            :label="$t('newTopicDialog.cancel')"
            data-test="add-topic-cancel-btn"
            @click="cancel"
          />
          <UiButton
            :disable="topic === ''"
            unelevated
            no-caps
            :label="$t('newTopicDialog.add')"
            color="primary"
            data-test="add-topic-submit-btn"
            @click="addTopic()"
          />
        </UiCardActions>
      </UiCard>
    </UiPage>
  </UiPageContainer>
</template>

<script lang="ts">
import { goBack } from 'src/utils/navigation'
import { forumTopicLocation } from 'src/utils/forum-topic'
import { defineComponent, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiInput,
  UiPage,
  UiPageContainer,
} from 'src/components/ui'

import { useTopicStore } from 'src/stores/topics'

export default defineComponent({
  components: {
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiInput,
    UiPage,
    UiPageContainer,
  },
  setup() {
    const topicStore = useTopicStore()
    const router = useRouter()
    const topic = ref('')

    const cancel = () => {
      goBack(router, '/forum')
    }
    const addTopic = () => {
      if (!topic.value) {
        return
      }
      topicStore.ensureTopic(topic.value.toLowerCase())
      router.replace(forumTopicLocation(topic.value))
    }
    return {
      topic,
      topicInput: ref<{ focus?: () => void } | null>(null),
      addTopic,
      cancel,
    }
  },
  mounted() {
    if (!this.topicInput) {
      return
    }
    this.topicInput.focus?.()
  },
})
</script>
