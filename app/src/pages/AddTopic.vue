<template>
  <q-page-container>
    <q-page class="q-ma-none q-pa-sm">
      <q-card>
        <q-card-section>
          <div class="text-h6">{{ $t('newTopicDialog.newTopic') }}</div>
        </q-card-section>
        <q-card-section>
          <q-input
            v-model="topic"
            outlined
            dense
            reactive-rules
            :rules="[
              val => val.length > 3 || $t('newTopicDialog.topicNameMinLength'),
              val =>
                /^[a-zA-Z0-9.]+$/.test(val) ||
                $t('newTopicDialog.topicNameRules'),
            ]"
            :placeholder="$t('newTopicDialog.enterTopic')"
            ref="topicInput"
            data-test="add-topic-input"
            @keydown.enter.prevent="addTopic()"
          />
        </q-card-section>
        <q-card-actions align="right">
          <q-btn
            flat
            no-caps
            :label="$t('newTopicDialog.cancel')"
            data-test="add-topic-cancel-btn"
            @click="cancel"
          />
          <q-btn
            :disable="topic === ''"
            unelevated
            no-caps
            :label="$t('newTopicDialog.add')"
            color="primary"
            data-test="add-topic-submit-btn"
            @click="addTopic()"
          />
        </q-card-actions>
      </q-card>
    </q-page>
  </q-page-container>
</template>

<script lang="ts">
import { goBack } from 'src/utils/navigation'
import { forumTopicLocation } from 'src/utils/forum-topic'
import { defineComponent, ref } from 'vue'
import { useRouter } from 'vue-router'
import { QInput } from 'quasar'

import { useTopicStore } from 'src/stores/topics'

export default defineComponent({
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
      topicInput: ref<QInput | null>(null),
      addTopic,
      cancel,
    }
  },
  mounted() {
    if (!this.topicInput) {
      return
    }
    this.topicInput.focus()
  },
})
</script>
