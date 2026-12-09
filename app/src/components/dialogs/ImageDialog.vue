<template>
  <div
    class="image-dialog relative-position"
    @mouseenter="showBtn = true"
    @mouseleave="showBtn = false"
  >
    <img :src="image" alt="" class="image-dialog__img" />
    <div v-if="showBtn" class="image-dialog__actions absolute-bottom">
      <UiButton
        size="md"
        color="primary"
        :label="$t('close')"
        @click="closeDialog"
      />
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { UiButton, usePopupClose } from 'src/components/ui'
import { dismissTopOverlay, quasarOverlayShowing } from 'src/utils/navigation'

export default defineComponent({
  components: {
    UiButton,
  },
  emits: ['close'],
  props: {
    image: {
      type: String,
      default: () => '',
    },
  },
  setup() {
    const popupClose = usePopupClose()
    return { popupClose }
  },
  data() {
    return {
      showBtn: false,
    }
  },
  methods: {
    closeDialog() {
      if (this.popupClose) {
        this.popupClose()
      }
      this.$emit('close')
      if (!this.popupClose && quasarOverlayShowing()) {
        dismissTopOverlay()
      }
    },
  },
})
</script>

<style scoped>
.image-dialog {
  display: inline-block;
  max-width: 90vw;
  max-height: 90vh;
}
.image-dialog__img {
  display: block;
  max-width: 100%;
  max-height: 85vh;
  object-fit: contain;
}
.image-dialog__actions {
  display: flex;
  justify-content: flex-end;
  padding: 0.5rem;
}
</style>
