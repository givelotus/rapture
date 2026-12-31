<template>
  <div class="chat-input-root row full-width items-center">
    <div
      v-if="isMentionPopupOpen"
      role="listbox"
      :aria-label="$t('chatInput.mentionListAria')"
      class="chat-mention-popup"
      data-testid="chat-mention-popup"
    >
      <button
        v-for="(candidate, idx) in filteredMentionCandidates"
        :id="`chat-mention-opt-${idx}`"
        :key="candidate.address"
        type="button"
        role="option"
        :aria-selected="idx === mentionSelectedIndex"
        class="chat-mention-option"
        :class="{ 'chat-mention-option--active': idx === mentionSelectedIndex }"
        data-testid="chat-mention-option"
        @mouseenter="mentionSelectedIndex = idx"
        @mousedown.prevent
        @click="selectMentionCandidate(candidate)"
      >
        <span class="chat-mention-option__avatar" aria-hidden="true">{{
          mentionCandidateInitial(candidate)
        }}</span>
        <span class="chat-mention-option__name">{{
          candidate.displayName
        }}</span>
        <span class="chat-mention-option__meta">{{
          mentionCandidateMeta(candidate)
        }}</span>
      </button>
    </div>
    <!-- What one message to this group pays its host, shown before the member writes. -->
    <div
      v-if="groupMode && groupWritePrice"
      class="col-12 text-caption chat-input-muted q-px-md q-pt-xs"
      data-testid="group-write-price"
    >
      {{ $t('chatInput.groupWritePrice', { price: groupWritePrice }) }}
    </div>
    <!-- Pictures held for the next message. Each is referenced in the text where it shows. -->
    <div
      v-if="attachments.length > 0 || attachError || overBudget"
      class="col-12 row items-center q-gutter-xs q-px-md q-pt-sm"
      data-testid="chat-attachments"
    >
      <UiChip
        v-for="att in attachments"
        :key="att.id"
        removable
        dense
        color="primary"
        text-color="white"
        data-testid="chat-attachment-chip"
        :data-attachment-id="att.id"
        @remove="removeAttachment(att.id)"
      >
        <UiAvatar
          v-if="/^data:image\/(png|jpeg|gif|webp);/.test(att.dataUrl)"
          square
          size="20px"
          class="q-mr-xs rounded-borders"
        >
          <img :src="att.dataUrl" alt="" style="object-fit: cover" />
        </UiAvatar>
        <UiIcon v-else name="attach_file" class="q-mr-xs" />
        <span class="ellipsis" style="max-width: 140px">{{ att.name }}</span>
        <span class="q-ml-xs text-caption"
          >({{ formatAttachmentSize(att.sizeBytes) }})</span
        >
      </UiChip>
      <div
        v-if="overBudget"
        class="col-12 text-negative text-caption"
        role="alert"
        data-testid="chat-message-too-large"
      >
        {{ messageTooLargeText }}
      </div>
      <div
        v-if="attachError"
        class="col-12 text-negative text-caption"
        role="alert"
        data-testid="chat-attachment-refused"
      >
        {{ attachError }}
      </div>
    </div>
    <div
      v-if="replacedCharacter"
      class="col-12 text-caption q-px-md"
      role="status"
      data-testid="chat-input-replaced-character"
    >
      {{ $t('chatInput.brokenCharacterReplaced') }}
    </div>
    <div
      v-if="editingMessage"
      class="col-12 chat-edit-bar row items-center no-wrap q-px-md q-pt-xs q-gutter-x-sm"
      data-testid="chat-edit-bar"
    >
      <UiIcon name="edit" size="16px" color="primary" />
      <div class="col" style="min-width: 0">
        <div class="text-caption text-weight-bold text-primary">
          {{ $t('chatInput.editingLabel') }}
        </div>
        <div
          class="text-caption chat-input-muted ellipsis"
          data-testid="chat-edit-bar-preview"
        >
          {{ editingMessage.text }}
        </div>
      </div>
      <UiButton
        flat
        dense
        round
        size="sm"
        icon="close"
        data-testid="chat-edit-cancel"
        :aria-label="$t('chatInput.cancelEdit')"
        @click="$emit('cancelEdit')"
      />
    </div>
    <div
      v-if="voiceError"
      class="col-12 text-negative text-caption q-px-md q-pt-xs"
      role="alert"
      data-testid="chat-voice-error"
    >
      {{ voiceError }}
    </div>
    <div
      v-if="stampUnavailable && !stampUnavailablePending && !editingMessage"
      class="col-12 text-negative text-caption q-px-md"
      role="alert"
      data-testid="stamp-unavailable"
    >
      {{ stampUnavailable }}
    </div>
    <UiToolbar class="chat-input-toolbar full-width items-center column">
      <div
        class="chat-composer-row full-width row no-wrap items-end"
        data-testid="chat-composer-row"
      >
        <div
          v-if="!voiceRecording"
          class="chat-input-leading row no-wrap items-center"
          data-testid="chat-input-leading"
        >
          <UiMenu
            ref="attachMenu"
            v-model:open="attachMenuOpen"
            side="top"
            align="start"
          >
            <template #trigger>
              <UiButton
                dense
                flat
                round
                icon="unfold_more"
                class="chat-attach-btn"
                :aria-label="$t('a11y.attachmentOptions')"
                aria-haspopup="menu"
                :disable="disable"
              />
            </template>
            <template #default="{ close }">
              <UiList dense style="min-width: 220px" class="q-py-xs">
                <UiListItem
                  clickable
                  data-testid="attach-image-menu-item"
                  @click="
                    () => {
                      close()
                      pickImages()
                    }
                  "
                >
                  <template #avatar>
                    <UiIcon name="image" />
                  </template>
                  {{ $t('chatInput.attachImage') }}
                </UiListItem>

                <UiListItem
                  clickable
                  data-testid="attach-calendar-vcard-menu-item"
                  @click="
                    () => {
                      close()
                      pickImages()
                    }
                  "
                >
                  <template #avatar>
                    <UiIcon name="attach_file" />
                  </template>
                  {{ $t('chatInput.attachFile') }}
                </UiListItem>

                <!-- Send Stealth: encrypted transfer inside direct message payload -->
                <UiListItem
                  v-if="!groupMode"
                  clickable
                  data-testid="send-stealth-menu-item"
                  @click="
                    () => {
                      close()
                      sendStealthClicked()
                    }
                  "
                >
                  <template #avatar>
                    <UiIcon name="visibility_off" />
                  </template>
                  {{ $t('chatInput.sendStealth') }}
                </UiListItem>

                <UiListItem
                  v-if="!groupMode"
                  clickable
                  data-testid="webrtc-call-menu-item"
                  @click="
                    () => {
                      close()
                      emitAndClose('webrtcCallClicked', { withVideo: false })
                    }
                  "
                >
                  <template #avatar>
                    <UiIcon name="call" />
                  </template>
                  {{ $t('chatInput.phoneCall') }}
                </UiListItem>

                <UiListItem
                  v-if="!groupMode"
                  clickable
                  data-testid="webrtc-video-call-menu-item"
                  @click="
                    () => {
                      close()
                      emitAndClose('webrtcCallClicked', { withVideo: true })
                    }
                  "
                >
                  <template #avatar>
                    <UiIcon name="videocam" />
                  </template>
                  {{ $t('webrtcCall.mediaMode.video') }}
                </UiListItem>

                <div class="chat-menu-divider q-my-xs" role="separator" />

                <!-- Submenu: Payments & Docs (Invoices, Articles) -->
                <UiMenu
                  :open="attachSubmenu === 'documents'"
                  side="right"
                  align="start"
                  :side-offset="0"
                  @update:open="setAttachSubmenu('documents', $event)"
                >
                  <template #trigger>
                    <UiListItem
                      clickable
                      data-testid="more-actions-submenu-item"
                      @click.stop="toggleAttachSubmenu('documents')"
                      @keydown.right.prevent="
                        setAttachSubmenu('documents', true)
                      "
                      @pointerenter="hoverAttachSubmenu('documents', $event)"
                      @pointerleave="leaveAttachSubmenu('documents', $event)"
                    >
                      <template #avatar>
                        <UiIcon name="apps" />
                      </template>
                      {{ $t('chatInput.moreActionsSubmenu') }}
                      <template #side>
                        <UiIcon name="keyboard_arrow_right" />
                      </template>
                    </UiListItem>
                  </template>
                  <UiList
                    dense
                    style="min-width: 210px"
                    class="q-py-xs"
                    @pointerenter="hoverAttachSubmenu('documents', $event)"
                    @pointerleave="leaveAttachSubmenu('documents', $event)"
                  >
                    <UiListItem
                      v-if="!groupMode"
                      clickable
                      data-testid="invoice-menu-item"
                      @click="closeMenuAndEmit('invoiceClicked')"
                    >
                      <template #avatar>
                        <UiIcon name="receipt_long" />
                      </template>
                      {{ $t('chatInput.createInvoice') }}
                    </UiListItem>

                    <UiListItem
                      clickable
                      data-testid="article-menu-item"
                      @click="closeMenuAndEmit('articleClicked')"
                    >
                      <template #avatar>
                        <UiIcon name="article" />
                      </template>
                      {{ $t('chatInput.writeArticle') }}
                    </UiListItem>
                  </UiList>
                </UiMenu>

                <!-- Submenu: Games (Blackjack, Satoshi Dice, Rock-Paper-Scissors, Heads-Up Poker) -->
                <UiMenu
                  v-if="!groupMode"
                  :open="attachSubmenu === 'games'"
                  side="right"
                  align="start"
                  :side-offset="0"
                  @update:open="setAttachSubmenu('games', $event)"
                >
                  <template #trigger>
                    <UiListItem
                      clickable
                      data-testid="games-submenu-item"
                      @click.stop="toggleAttachSubmenu('games')"
                      @keydown.right.prevent="setAttachSubmenu('games', true)"
                      @pointerenter="hoverAttachSubmenu('games', $event)"
                      @pointerleave="leaveAttachSubmenu('games', $event)"
                    >
                      <template #avatar>
                        <UiIcon name="sports_esports" />
                      </template>
                      {{ $t('chatInput.gamesSubmenu') }}
                      <template #side>
                        <UiIcon name="keyboard_arrow_right" />
                      </template>
                    </UiListItem>
                  </template>
                  <UiList
                    dense
                    style="min-width: 220px"
                    class="q-py-xs"
                    @pointerenter="hoverAttachSubmenu('games', $event)"
                    @pointerleave="leaveAttachSubmenu('games', $event)"
                  >
                    <UiListItem
                      clickable
                      data-testid="blackjack-menu-item"
                      @click="
                        () => {
                          close()
                          blackjackClicked()
                        }
                      "
                    >
                      <template #avatar>
                        <UiIcon name="casino" />
                      </template>
                      {{ $t('chatInput.blackjackChallenge') }}
                    </UiListItem>

                    <UiListItem
                      clickable
                      data-testid="dice-menu-item"
                      @click="
                        () => {
                          close()
                          diceClicked()
                        }
                      "
                    >
                      <template #avatar>
                        <UiIcon name="casino" />
                      </template>
                      {{ $t('chatInput.diceChallenge') }}
                    </UiListItem>

                    <UiListItem
                      clickable
                      data-testid="rps-menu-item"
                      @click="
                        () => {
                          close()
                          rpsClicked()
                        }
                      "
                    >
                      <template #avatar>
                        <UiIcon name="sports_esports" />
                      </template>
                      {{ $t('chatInput.rpsChallenge') }}
                    </UiListItem>

                    <UiListItem
                      clickable
                      data-testid="mental-poker-menu-item"
                      @click="closeMenuAndEmit('mentalPokerClicked')"
                    >
                      <template #avatar>
                        <UiIcon name="style" />
                      </template>
                      {{ $t('chatInput.mentalPokerChallenge') }}
                    </UiListItem>
                  </UiList>
                </UiMenu>
              </UiList>
            </template>
          </UiMenu>
        </div>

        <div
          class="chat-composer-shell col row no-wrap items-end"
          :class="{
            'chat-composer-shell--focused': isInputFocused,
            'chat-composer-shell--recording': voiceRecording,
          }"
          data-testid="chat-composer-shell"
        >
          <div
            v-if="voiceRecording"
            class="col chat-voice-recording-bar full-width row no-wrap items-center justify-between q-px-sm"
            data-testid="chat-voice-recording-bar"
          >
            <div class="row items-center no-wrap q-gutter-x-sm">
              <span class="chat-voice-recording-dot" aria-hidden="true" />
              <span
                class="text-body2 text-weight-medium"
                data-testid="chat-voice-timer"
                >{{ formattedVoiceElapsed }}</span
              >
              <span class="text-caption chat-input-muted">{{
                $t('chatInput.voiceNoteRecording')
              }}</span>
            </div>
            <div class="row items-center no-wrap q-gutter-x-xs">
              <UiButton
                flat
                dense
                round
                color="negative"
                icon="delete"
                data-testid="chat-voice-cancel"
                :aria-label="$t('chatInput.cancelVoiceNote')"
                @click="cancelVoiceRecording"
              />
              <UiButton
                unelevated
                dense
                round
                color="primary"
                icon="send"
                data-testid="chat-voice-send"
                :aria-label="$t('chatInput.sendVoiceNote')"
                @click="finishVoiceRecording"
              />
            </div>
          </div>
          <template v-else>
            <div
              class="col chat-input-container row no-wrap items-center"
              :class="{ 'chat-input-container--focused': isInputFocused }"
              @focusin="isInputFocused = true"
              @focusout="onContainerFocusout"
            >
              <UiInput
                ref="inputBox"
                v-model="innerMessage"
                class="col chat-input-field"
                :class="{ 'chat-input-field--empty': !innerMessage }"
                dense
                borderless
                autogrow
                :rows="1"
                :placeholder="$t('chatInput.placeHolder')"
                @focus="isInputFocused = true"
                @blur="isInputFocused = false"
                @paste="pasted($event)"
                @drop.prevent="dropped($event)"
                @keydown.esc.exact="onEscapeKey"
                @keydown.enter.exact.prevent="onEnterKey"
                @keydown.up="onMentionArrowUp"
                @keydown.down="onMentionArrowDown"
                @keydown.tab="onMentionTab"
                @keyup="syncMentionCursor"
                @click="syncMentionCursor"
                @mousedown.self.stop
              />
            </div>

            <div
              v-if="!groupMode"
              class="chat-input-actions row no-wrap items-center"
              data-testid="chat-input-stamp-slot"
            >
              <UiMenu v-model:open="stampMenuOpen" side="top" align="end">
                <template #trigger>
                  <span class="chat-stamp-trigger inline-flex">
                    <UiTooltip>
                      <UiButton
                        dense
                        flat
                        rounded
                        no-caps
                        icon="local_post_office"
                        class="chat-stamp-btn"
                        :aria-label="$t('a11y.stampPayment')"
                        aria-haspopup="menu"
                        :disable="disable"
                      >
                        <!-- What the message will carry, in the compact form: the chip is a tight place. -->
                        <!-- AVU first, so people learn to read stamps in AVU; the coin amount beside it. -->
                        <span
                          v-if="stampAvu"
                          class="chat-stamp-pill-avu q-ml-xs"
                          :class="{
                            'chat-stamp-pill-avu--stale': stampAvu.stale,
                          }"
                          data-testid="stamp-pill-avu"
                          ><UiIcon
                            v-if="stampAvu.stale"
                            name="schedule"
                            size="12px"
                            class="chat-stamp-pill-stale q-mr-xs"
                            data-testid="stamp-pill-avu-stale"
                          />{{ stampAvu.figure }}</span
                        >
                        <span
                          class="chat-stamp-pill-text q-ml-xs"
                          :class="{
                            'chat-stamp-pill-text--secondary': stampAvu,
                          }"
                          >{{ stampPillText }}</span
                        >
                        <span
                          v-if="defaultStampMode && suggestedIncrease"
                          class="chat-stamp-pill-increase q-ml-xs text-warning text-weight-bold"
                          data-testid="stamp-pill-increase"
                          aria-hidden="true"
                          >↑</span
                        >
                        <span
                          v-if="
                            !stampAvu &&
                            stampMultiplier &&
                            stampMultiplier !== '1'
                          "
                          class="chat-stamp-pill-multiple q-ml-xs"
                          data-testid="stamp-pill-multiple"
                          >{{ stampMultiplier }}×</span
                        >
                      </UiButton>
                      <template #content>
                        <div style="max-width: 280px">
                          <div data-testid="stamp-tooltip-amount">
                            {{ stampLabel }}
                          </div>
                          <div v-if="stampAvu" data-testid="stamp-tooltip-avu">
                            {{
                              $t('chatInput.stampChipAvu', {
                                value: stampAvu.line,
                              })
                            }}
                          </div>
                          <div
                            v-if="defaultStampMode && suggestedIncrease"
                            data-testid="stamp-tooltip-increase"
                          >
                            {{ $t('chatInput.stampSuggestedIncreaseNotice') }}
                          </div>
                          <div>{{ $t('chatInput.stampWhat') }}</div>
                          <div
                            v-if="defaultStampMode && stampBasisNote"
                            data-testid="stamp-basis-note"
                          >
                            {{ stampBasisNote }}
                          </div>
                        </div>
                      </template>
                    </UiTooltip>
                  </span>
                </template>

                <div
                  class="q-pa-md"
                  style="
                    min-width: min(300px, 88vw);
                    max-width: calc(100vw - 24px);
                  "
                >
                  <div class="row items-center justify-between q-mb-xs">
                    <div class="text-subtitle2 text-weight-medium">
                      {{ $t('chatInput.stampPayment') }}
                    </div>
                    <UiBadge
                      outline
                      :color="isDefaultStamp ? 'primary' : 'warning'"
                      data-testid="stamp-mode-status"
                    >
                      {{
                        isDefaultStamp
                          ? $t('chatInput.stampSuggestedMode')
                          : $t('chatInput.stampOverriddenMode')
                      }}
                    </UiBadge>
                  </div>

                  <div
                    v-if="lastPeerStampText"
                    class="text-caption chat-input-muted q-mb-xs"
                    data-testid="stamp-last-peer-paid"
                  >
                    {{
                      $t('chatInput.stampPeerLastPaid', {
                        amount: lastPeerStampText,
                      })
                    }}
                  </div>

                  <div
                    v-if="isDefaultStamp && suggestedIncrease"
                    class="text-caption text-warning text-weight-medium q-mb-xs"
                    data-testid="stamp-suggested-increase"
                  >
                    ↑ {{ $t('chatInput.stampSuggestedIncreaseNotice') }}
                  </div>

                  <div
                    class="text-caption chat-stamp-explanation q-mb-sm"
                    data-testid="stamp-explanation"
                  >
                    <div>{{ $t('chatInput.stampWhat') }}</div>
                    <div
                      v-if="defaultStampMode && stampBasisNote"
                      data-testid="stamp-basis-note"
                    >
                      {{ stampBasisNote }}
                    </div>
                    <div class="q-mt-xs">{{ $t('chatInput.stampWhy') }}</div>
                  </div>

                  <UiInput
                    v-model="innerStampAmount"
                    dense
                    autofocus
                    type="number"
                    min="0"
                    step="any"
                    data-testid="chat-input-stamp-amount"
                    :suffix="chainUnit"
                    :label="$t('chatInput.stampPayment')"
                  />
                  <!-- An action, not the stamp's value: shown only while the stamp is not 0. -->
                  <UiButton
                    v-if="stampWei !== 0n"
                    flat
                    dense
                    no-caps
                    color="primary"
                    icon="money_off"
                    data-testid="chat-input-stamp-free"
                    :label="$t('chatInput.stampMakeFree')"
                    :disable="disable"
                    @click="chooseFreeStamp"
                  />
                  <!-- Multipliers use the current quote or network static fallback. -->
                  <div class="q-mt-sm q-px-md">
                    <UiSlider
                      v-model="decadeIndex"
                      class="q-mt-md"
                      :min="0"
                      :max="multiplierSteps.length - 1"
                      :disabled="disable"
                      :step="1"
                      :aria-label="$t('chatInput.stampPayment')"
                      data-testid="chat-input-stamp-slider"
                    />
                  </div>
                  <div
                    class="text-caption q-mt-sm"
                    style="overflow-wrap: anywhere"
                    data-testid="chat-input-stamp-selection"
                  >
                    {{ sliderLabelValue }}
                  </div>
                  <div class="text-caption chat-input-muted q-mt-sm">
                    {{ $t('chatInput.stampQuickSelection') }}
                  </div>

                  <div
                    v-if="!isDefaultStamp"
                    class="row items-center justify-between q-mt-sm"
                  >
                    <div class="text-caption chat-input-muted">
                      {{
                        $t('chatInput.defaultStamp', {
                          amount: defaultStampText,
                        })
                      }}
                    </div>
                    <UiButton
                      flat
                      dense
                      no-caps
                      size="sm"
                      color="primary"
                      icon="restart_alt"
                      class="q-px-xs"
                      data-testid="chat-input-reset-default"
                      :label="$t('chatInput.resetToDefault')"
                      @click="resetToDefault"
                    />
                  </div>
                </div>
              </UiMenu>
            </div>
          </template>
        </div>

        <div
          v-if="!voiceRecording"
          class="chat-input-trailing row no-wrap items-center"
          data-testid="chat-input-trailing"
        >
          <UiButton
            v-if="
              !editingMessage &&
              !innerMessage.trim() &&
              attachments.length === 0
            "
            dense
            flat
            round
            icon="mic"
            class="chat-attach-btn"
            data-testid="chat-voice-record-btn"
            :aria-label="$t('chatInput.recordVoiceNote')"
            :disable="disable || Boolean(stampUnavailable)"
            @click="startVoiceRecording"
          />
          <UiButton
            unelevated
            round
            color="primary"
            :icon="editingMessage ? 'check' : 'send'"
            class="chat-send-btn"
            :aria-label="
              editingMessage ? $t('chatInput.saveEdit') : $t('a11y.sendMessage')
            "
            :disable="
              disable ||
              (!editingMessage && Boolean(stampUnavailable)) ||
              overBudget ||
              (Boolean(editingMessage) && !innerMessage.trim())
            "
            :loading="disable"
            @mousedown.prevent="sendMessage"
            @keydown.enter.prevent="sendMessage"
            @keydown.space.prevent="sendMessage"
            @click="onSendClick"
          />
        </div>
      </div>
    </UiToolbar>
    <input
      ref="filePicker"
      type="file"
      accept="*/*"
      multiple
      style="display: none"
      data-testid="chat-attachment-picker"
      @change="filesPicked"
    />
  </div>
</template>

<script lang="ts">
import { attachmentByteLength } from '../../utils/chat-binary'
import { defineComponent, type PropType } from 'vue'
import emoji from 'node-emoji'
import {
  fitsOneMessage,
  hasLoneSurrogate,
  messageTooLargeText,
  prepareChatImage,
  replaceLoneSurrogates,
} from '../../utils/chat-attachments'
import {
  parseIcsToCalendarInvite,
  parseVcfToContactCard,
} from '../../utils/calendar-vcard'
import {
  formatAttachmentSize,
  insertImageMarkdown,
  removeAttachmentReferences,
  type PostAttachment,
} from '../../utils/post-editor'
import type { ChainAdapter } from '@frank/wallet/chain/chain-adapter'
import {
  getActiveStampChain,
  useStampChain,
} from '../../composables/useStampChain'
import {
  stampAvu as stampAvuOf,
  stampMultiplierText,
  type StampAvu,
} from '../../utils/stamp-display'
import { defaultStaticStampForChain } from '@frank/wallet/oracle'
import {
  UiAvatar,
  UiBadge,
  UiButton,
  UiChip,
  UiIcon,
  UiInput,
  UiList,
  UiListItem,
  UiMenu,
  UiSlider,
  UiToolbar,
  UiTooltip,
} from 'src/components/ui'
import {
  formatCompactAmount,
  formatDisplayAmount,
} from '../../utils/chain-amount'
import {
  formatVoiceNoteDuration,
  VOICE_NOTE_MAX_BYTES,
  VOICE_NOTE_MAX_DURATION_MS,
  VOICE_NOTE_WAVEFORM_BARS,
  voiceNoteItem,
  type VoiceNoteMimeType,
} from '@frank/wallet/message-item-plugins/voice-note'
import { MESSAGE_EDIT_MAX_TEXT_BYTES } from '@frank/wallet/message-item-plugins/message-edit'
import { utf8ByteLength } from '@frank/wallet/message-item-plugins/text/long-text'
import {
  applyMentionAutocomplete,
  detectActiveMentionQuery,
  filterMentionCandidates,
  type ActiveMentionQuery,
  type MentionCandidate,
} from '../../utils/mentions'

export interface EditingMessageTarget {
  payloadDigest: string
  text: string
}

const VOICE_RECORDER_CANDIDATES: ReadonlyArray<{
  recorderMime: string
  bareMime: VoiceNoteMimeType
  codec?: 'opus' | 'aac'
}> = [
  {
    recorderMime: 'audio/webm;codecs=opus',
    bareMime: 'audio/webm',
    codec: 'opus',
  },
  { recorderMime: 'audio/webm', bareMime: 'audio/webm', codec: 'opus' },
  {
    recorderMime: 'audio/ogg;codecs=opus',
    bareMime: 'audio/ogg',
    codec: 'opus',
  },
  {
    recorderMime: 'audio/mp4;codecs=mp4a.40.2',
    bareMime: 'audio/mp4',
    codec: 'aac',
  },
  { recorderMime: 'audio/mp4', bareMime: 'audio/mp4', codec: 'aac' },
]

export function normalizeRecorderMime(
  rawMime: string | undefined,
  fallback: VoiceNoteMimeType,
): VoiceNoteMimeType {
  const bare = (rawMime || '').split(';')[0].trim().toLowerCase()
  if (bare === 'audio/webm' || bare === 'audio/ogg' || bare === 'audio/mp4') {
    return bare
  }
  return fallback
}

export function quantizeWaveformSamples(
  samples: readonly number[],
  barCount = VOICE_NOTE_WAVEFORM_BARS,
): number[] {
  const out = new Array<number>(barCount).fill(0)
  if (samples.length === 0) return out
  for (let i = 0; i < barCount; i++) {
    const start = Math.floor((i * samples.length) / barCount)
    const end = Math.max(
      start + 1,
      Math.floor(((i + 1) * samples.length) / barCount),
    )
    let peak = 0
    for (let j = start; j < end && j < samples.length; j++) {
      if (samples[j] > peak) peak = samples[j]
    }
    out[i] = Math.max(0, Math.min(255, Math.round(peak)))
  }
  return out
}

function isCalendarOrVcardFile(f: File): boolean {
  const lower = f.name.toLowerCase()
  return (
    lower.endsWith('.ics') ||
    lower.endsWith('.vcf') ||
    f.type === 'text/calendar' ||
    f.type === 'text/vcard' ||
    f.type === 'text/x-vcard'
  )
}

/** Local files are admitted by the attachment preparer; plain pasted text stays in the editor. */
function supportedTransferFiles(data: DataTransfer | null | undefined): File[] {
  return Array.from(data?.files ?? [])
}

// Tenths keep fractional presets exact even when the quote exceeds Number's safe range.
export const STAMP_MULTIPLIER_TENTHS = [
  0, 1, 2, 5, 9, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000,
  50000, 100000,
]

type AttachSubmenu = 'documents' | 'games'

export default defineComponent({
  components: {
    UiAvatar,
    UiBadge,
    UiButton,
    UiChip,
    UiIcon,
    UiInput,
    UiList,
    UiListItem,
    UiMenu,
    UiSlider,
    UiToolbar,
    UiTooltip,
  },
  props: {
    groupMode: { type: Boolean, default: false },
    /** The group's price of one write, with its unit; empty until the host has said. */
    groupWritePrice: { type: String, default: '' },
    message: {
      type: String,
      default: () => '',
    },
    // The pictures held for the next message; the page owns them beside the text.
    attachments: {
      type: Array as PropType<PostAttachment[]>,
      default: () => [],
    },
    stampAmount: {
      type: String,
      default: () => '',
    },
    stampChain: {
      type: Object as PropType<ChainAdapter | undefined>,
      default: undefined,
    },
    /** The smallest stamp the wallet sends right now (`directMessages.minimumStamp`): the payment
     * floor, ten times what the chain charges to move it. The page reads it; until it has, the
     * configured default. */
    minimumStampWei: {
      type: BigInt as unknown as PropType<bigint>,
      default: () => 0n,
    },
    defaultStampWei: {
      type: BigInt as unknown as PropType<bigint>,
      default: undefined,
    },
    suggestedStampWei: {
      type: BigInt as unknown as PropType<bigint>,
      default: undefined,
    },
    lastPeerStampWei: {
      type: BigInt as unknown as PropType<bigint>,
      default: undefined,
    },
    suggestedIncrease: {
      type: Boolean,
      default: false,
    },
    defaultStampMode: { type: Boolean, default: true },
    stampUnavailable: { type: String, default: '' },
    stampUnavailablePending: { type: Boolean, default: false },
    stampBasisNote: { type: String, default: '' },
    // A send is in progress. Blocks sending (Enter, the send button) and the toolbar controls,
    // but deliberately NOT the text box itself (#396): disabling a focused textarea drops its
    // focus (seen in Chromium) and ignores keystrokes until the send ends, so the first characters
    // of the next message vanished. The submitted text has already left the box, so typing can
    // continue; Enter during a send is ignored and the text stays.
    disable: {
      type: Boolean,
      default: false,
    },
    editingMessage: {
      type: Object as PropType<EditingMessageTarget | null>,
      default: null,
    },
    mentionCandidates: {
      type: Array as PropType<MentionCandidate[]>,
      default: undefined,
    },
  },
  setup() {
    const { stampChain: sharedStampChain } = useStampChain()
    return { sharedStampChain }
  },
  data() {
    return {
      // Why the last picture could not be attached; empty when it could.
      attachError: '',
      voiceRecording: false,
      voiceElapsedMs: 0,
      voiceError: '',
      voiceRecorder: null as MediaRecorder | null,
      voiceStream: null as MediaStream | null,
      voiceChunks: [] as Blob[],
      voiceChunkBytes: 0,
      voiceStartedAt: 0,
      voiceTimerId: null as ReturnType<typeof setInterval> | null,
      voiceAudioCtx: null as AudioContext | null,
      voicePeakSamples: [] as number[],
      voiceChosenMime: 'audio/webm' as VoiceNoteMimeType,
      voiceChosenCodec: 'opus' as 'opus' | 'aac' | undefined,
      voiceSendOnStop: false,
      // The stamp as the user is typing it; shown while it still means the chosen amount.
      typedStamp: null as string | null,
      multiplierSteps: STAMP_MULTIPLIER_TENTHS,
      isInputFocused: false,
      attachMenuOpen: false,
      attachSubmenu: null as AttachSubmenu | null,
      attachHoverTimer: undefined as ReturnType<typeof setTimeout> | undefined,
      stampMenuOpen: false,
      // A lone surrogate (a broken emoji paste) was replaced with "�": said under the text.
      replacedCharacter: false,
      mentionCursorIndex: 0,
      mentionSelectedIndex: 0,
      dismissedMentionTriggerIndex: -1,
    }
  },
  watch: {
    attachMenuOpen(open: boolean) {
      if (!open) {
        clearTimeout(this.attachHoverTimer)
        this.attachSubmenu = null
      }
    },
    // Text the wallet cannot send is fixed here, before Send, the way messaging apps show broken
    // text: each half of a broken character becomes "�", and the composer says so. Before, the
    // wallet refused it only after Send (`lone surrogate in text`), leaving a failed message.
    message: {
      immediate: true,
      handler(text: string) {
        if (hasLoneSurrogate(text)) {
          this.replacedCharacter = true
          this.$emit('update:message', replaceLoneSurrogates(text))
        } else if (!text) this.replacedCharacter = false

        const ctrl = this.composerTextControl()
        if (
          ctrl &&
          typeof ctrl.selectionStart === 'number' &&
          typeof document !== 'undefined' &&
          document.activeElement === ctrl &&
          ctrl.value === text
        ) {
          this.mentionCursorIndex = ctrl.selectionStart
        } else {
          this.mentionCursorIndex = text.length
        }
        this.mentionSelectedIndex = 0
        const active = detectActiveMentionQuery(text, this.mentionCursorIndex)
        if (
          !active ||
          active.triggerIndex !== this.dismissedMentionTriggerIndex
        ) {
          this.dismissedMentionTriggerIndex = -1
        }
      },
    },
  },
  beforeUnmount() {
    clearTimeout(this.attachHoverTimer)
    this.teardownVoiceSession()
  },
  emits: [
    'update:message',
    'update:attachments',
    'update:stampAmount',
    'resetStampDefault',
    'sendMessage',
    'sendFollowUp',
    'submitEdit',
    'cancelEdit',
    'blackjackClicked',
    'diceClicked',
    'rpsClicked',
    'mentalPokerClicked',
    'articleClicked',
    'invoiceClicked',
    'webrtcCallClicked',
    'sendStealthClicked',
    'swapClicked',
  ],
  methods: {
    onContainerFocusout(e: FocusEvent) {
      const container = e.currentTarget as HTMLElement | null
      const next = e.relatedTarget as Node | null
      if (container && next && container.contains(next)) {
        return
      }
      this.isInputFocused = false
    },
    setAttachSubmenu(menu: AttachSubmenu, open: boolean) {
      clearTimeout(this.attachHoverTimer)
      if (open) this.attachSubmenu = menu
      else if (this.attachSubmenu === menu) this.attachSubmenu = null
    },
    toggleAttachSubmenu(menu: AttachSubmenu) {
      this.setAttachSubmenu(menu, this.attachSubmenu !== menu)
    },
    hoverAttachSubmenu(menu: AttachSubmenu, event: PointerEvent) {
      if (event.pointerType === 'mouse') this.setAttachSubmenu(menu, true)
    },
    leaveAttachSubmenu(menu: AttachSubmenu, event: PointerEvent) {
      if (event.pointerType !== 'mouse' || this.attachSubmenu !== menu) return
      clearTimeout(this.attachHoverTimer)
      this.attachHoverTimer = setTimeout(() => {
        this.setAttachSubmenu(menu, false)
      }, 180)
    },
    closeAttachMenu() {
      this.attachMenuOpen = false
      const menu = this.$refs.attachMenu as
        { hide?: () => void; close?: () => void } | undefined
      menu?.close?.()
      menu?.hide?.()
    },
    closeMenuAndEmit(
      event:
        | 'swapClicked'
        | 'invoiceClicked'
        | 'articleClicked'
        | 'mentalPokerClicked',
    ) {
      this.closeAttachMenu()
      this.$emit(event)
    },
    emitAndClose(
      event: 'webrtcCallClicked',
      payload?: { withVideo?: boolean },
    ) {
      this.closeAttachMenu()
      this.$emit(event, payload)
    },
    /** Scale the AVU quote, retaining the adapter floor for paid presets and explicit zero. */
    multipliedStamp(tenths: number): bigint {
      const base = this.effectiveDefaultStampWei
      const raw = (base * BigInt(tenths)) / 10n
      return tenths === 0
        ? 0n
        : raw < this.minimumStampWei
          ? this.minimumStampWei
          : raw
    },
    chooseFreeStamp() {
      if (this.disable) return
      this.typedStamp = '0'
      this.$emit('update:stampAmount', '0')
    },
    resetToDefault() {
      this.typedStamp = null
      this.$emit('resetStampDefault')
    },
    /** Public focus target for chat-level focus handoffs. */
    focus(options?: { forceRefocus?: boolean }) {
      const box = this.$refs.inputBox as
        | { focus?: () => void; nativeEl?: HTMLElement; $el?: HTMLElement }
        | undefined
      const el =
        box?.nativeEl ??
        (box?.$el?.querySelector?.('textarea, input') as
          HTMLTextAreaElement | HTMLInputElement | null | undefined)
      const fieldEl = box?.$el
      const inputFieldUnfocused =
        fieldEl instanceof HTMLElement &&
        fieldEl.classList.contains('ui-input') &&
        !fieldEl.classList.contains('ui-input--focused')
      if (
        el instanceof HTMLElement &&
        document.activeElement === el &&
        (options?.forceRefocus || inputFieldUnfocused || !this.isInputFocused)
      ) {
        // When a notification is clicked on macOS while the window is in the
        // background (or when the compose <textarea> remained the tab's
        // document.activeElement across a window blur / route reuse),
        // document.activeElement is already `el`, which causes both legacy UI's
        // QInput.focus() (`inputRef.value !== document.activeElement`) and
        // native el.focus() to no-op without firing `focusin` or restoring
        // QField's focused/highlighted state. Blurring first forces a clean
        // focus transition.
        el.blur()
      }
      box?.focus?.()
      if (el instanceof HTMLElement && document.activeElement !== el) {
        el.focus({ preventScroll: true })
      }
      if (el instanceof HTMLElement && document.activeElement === el) {
        this.isInputFocused = true
      }
    },
    // A pasted picture becomes an attachment; pasted text is left to the text box.
    pasted(e: ClipboardEvent) {
      const files = supportedTransferFiles(e.clipboardData)
      if (files.length === 0) return
      e.preventDefault()
      return this.attachImages(files)
    },
    // The template's `.prevent` already keeps the browser from navigating to a dropped file.
    dropped(e: DragEvent) {
      return this.attachImages(supportedTransferFiles(e.dataTransfer))
    },
    pickImages() {
      ;(this.$refs.filePicker as HTMLInputElement | undefined)?.click()
    },
    filesPicked(e: Event) {
      const input = e.target as HTMLInputElement
      const files = Array.from(input.files ?? [])
      // Picking the same file again must fire `change` again.
      input.value = ''
      return this.attachImages(files)
    },
    /**
     * Downscales each picture, holds it for the next message and writes its reference into the
     * text at the cursor. A picture that cannot be sent is refused here, with the reason,
     * before anything is paid. Also parses `.ics` and `.vcf` attachments into typed items.
     */
    async attachImages(files: File[]) {
      // The text box stays editable during a send (#396); nothing is attached to a message
      // that has already left it.
      if (this.disable || files.length === 0) return
      const box = this.textarea()
      let text = this.message
      let start = box?.selectionStart ?? text.length
      let end = box?.selectionEnd ?? text.length
      let attachments = this.attachments
      this.attachError = ''
      for (const file of files) {
        if (isCalendarOrVcardFile(file)) {
          try {
            const rawText = await file.text()
            const lower = file.name.toLowerCase()
            const item =
              lower.endsWith('.vcf') ||
              file.type === 'text/vcard' ||
              file.type === 'text/x-vcard'
                ? parseVcfToContactCard(rawText)
                : parseIcsToCalendarInvite(rawText)
            this.$emit('sendFollowUp', { items: [item] })
          } catch (err) {
            this.attachError = this.$t('calendarInvite.invalidFile', {
              name: file.name,
              reason: err instanceof Error ? err.message : String(err),
            })
          }
          continue
        }
        const prepared = await prepareChatImage(file)
        if (!prepared.ok) {
          this.attachError = this.$t('chatInput.imageRefused', {
            name: prepared.name,
            reason: this.$t(`chatImage.${prepared.reasonKey}`),
          })
          continue
        }
        const id = String(
          attachments.reduce((max, a) => Math.max(max, Number(a.id) || 0), 0) +
            1,
        )
        attachments = [
          ...attachments,
          {
            id,
            name: prepared.name,
            dataUrl: prepared.dataUrl,
            sizeBytes: attachmentByteLength(prepared.dataUrl),
          },
        ]
        const inserted = insertImageMarkdown(
          text,
          start,
          end,
          prepared.name.replace(/\.[^/.]+$/, ''),
          `attachment:${id}`,
        )
        text = inserted.text
        start = end = inserted.selectionStart
        this.$emit('update:attachments', attachments)
        this.$emit('update:message', text)
      }
      const caret = start
      void this.$nextTick(() => {
        const el = this.textarea()
        el?.focus?.()
        el?.setSelectionRange?.(caret, caret)
      })
    },
    removeAttachment(id: string) {
      this.attachError = ''
      this.$emit(
        'update:attachments',
        this.attachments.filter(a => a.id !== id),
      )
      this.$emit('update:message', removeAttachmentReferences(this.message, id))
    },
    textarea(): HTMLTextAreaElement | null {
      const root = (this.$refs.inputBox as { $el?: Element } | undefined)?.$el
      return root?.querySelector?.('textarea') ?? null
    },
    composerTextControl(): HTMLTextAreaElement | HTMLInputElement | null {
      const ta = this.textarea()
      if (ta) return ta
      const root = (this.$refs.inputBox as { $el?: Element } | undefined)?.$el
      if (
        root instanceof HTMLInputElement ||
        root instanceof HTMLTextAreaElement
      ) {
        return root
      }
      return (
        (root?.querySelector?.('textarea, input') as
          HTMLTextAreaElement | HTMLInputElement | null | undefined) ?? null
      )
    },
    syncMentionCursor() {
      const ctrl = this.composerTextControl()
      if (ctrl && typeof ctrl.selectionStart === 'number') {
        this.mentionCursorIndex = ctrl.selectionStart
      }
    },
    mentionCandidateInitial(candidate: MentionCandidate): string {
      const label = (candidate.displayName || candidate.address || '?').trim()
      return (label[0] || '@').toUpperCase()
    },
    mentionCandidateMeta(candidate: MentionCandidate): string {
      if (candidate.username) {
        const clean = candidate.username
          .trim()
          .replace(/^</, '')
          .replace(/>$/, '')
          .replace(/^@/, '')
        return clean.includes('@') ? `<${clean}>` : `@${clean}`
      }
      const addr = candidate.address.trim()
      return addr.length > 14 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr
    },
    selectMentionCandidate(candidate: MentionCandidate | undefined) {
      if (!candidate || !this.activeMentionQuery) return
      const applied = applyMentionAutocomplete(
        this.innerMessage,
        this.activeMentionQuery,
        candidate,
      )
      this.dismissedMentionTriggerIndex = -1
      this.mentionSelectedIndex = 0
      this.mentionCursorIndex = applied.cursorIndex
      this.$emit('update:message', applied.text)
      void this.$nextTick(() => {
        const ctrl = this.composerTextControl()
        ctrl?.focus?.()
        ctrl?.setSelectionRange?.(applied.cursorIndex, applied.cursorIndex)
      })
    },
    onEnterKey() {
      if (this.isMentionPopupOpen) {
        this.selectMentionCandidate(
          this.filteredMentionCandidates[this.mentionSelectedIndex],
        )
        return
      }
      this.sendMessage()
    },
    onMentionArrowDown(event: KeyboardEvent) {
      if (!this.isMentionPopupOpen) return
      event.preventDefault()
      const len = this.filteredMentionCandidates.length
      if (len > 0) {
        this.mentionSelectedIndex = (this.mentionSelectedIndex + 1) % len
      }
    },
    onMentionArrowUp(event: KeyboardEvent) {
      if (!this.isMentionPopupOpen) return
      event.preventDefault()
      const len = this.filteredMentionCandidates.length
      if (len > 0) {
        this.mentionSelectedIndex = (this.mentionSelectedIndex - 1 + len) % len
      }
    },
    onMentionTab(event: KeyboardEvent) {
      if (!this.isMentionPopupOpen) return
      event.preventDefault()
      this.selectMentionCandidate(
        this.filteredMentionCandidates[this.mentionSelectedIndex],
      )
    },
    formatAttachmentSize,
    sendMessage() {
      // A message too large to send is refused here, before anything is paid.
      if (this.disable || this.overBudget) {
        return
      }
      if (this.editingMessage) {
        const cleaned = replaceLoneSurrogates(this.innerMessage).trim()
        if (!cleaned) return
        this.attachError = ''
        this.replacedCharacter = false
        this.$emit('submitEdit', {
          payloadDigest: this.editingMessage.payloadDigest,
          text: cleaned,
        })
        return
      }
      if (this.stampUnavailable) {
        return
      }
      this.attachError = ''
      this.typedStamp = null
      this.replacedCharacter = false
      this.$emit('sendMessage', replaceLoneSurrogates(this.innerMessage))
    },
    onEscapeKey(event: KeyboardEvent) {
      if (this.isMentionPopupOpen && this.activeMentionQuery) {
        event.preventDefault()
        event.stopPropagation()
        this.dismissedMentionTriggerIndex = this.activeMentionQuery.triggerIndex
        return
      }
      if (this.editingMessage) {
        event.preventDefault()
        this.$emit('cancelEdit')
      }
    },
    teardownVoiceSession() {
      if (this.voiceTimerId !== null) {
        clearInterval(this.voiceTimerId)
        this.voiceTimerId = null
      }
      if (this.voiceRecorder && this.voiceRecorder.state !== 'inactive') {
        try {
          this.voiceRecorder.stop()
        } catch {
          // ignore
        }
      }
      this.voiceRecorder = null
      if (this.voiceStream) {
        for (const track of this.voiceStream.getTracks()) {
          try {
            track.stop()
          } catch {
            // ignore
          }
        }
        this.voiceStream = null
      }
      if (this.voiceAudioCtx) {
        try {
          void this.voiceAudioCtx.close()
        } catch {
          // ignore
        }
        this.voiceAudioCtx = null
      }
      this.voiceRecording = false
    },
    async startVoiceRecording() {
      if (this.disable || this.voiceRecording) return
      this.voiceError = ''
      if (
        typeof window === 'undefined' ||
        typeof MediaRecorder === 'undefined' ||
        !navigator.mediaDevices?.getUserMedia
      ) {
        this.voiceError = this.$t('chatInput.voiceNoteUnsupported')
        return
      }
      let stream: MediaStream
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      } catch {
        this.voiceError = this.$t('chatInput.voiceNotePermissionDenied')
        return
      }
      let chosen = VOICE_RECORDER_CANDIDATES[0]
      let recorderOptions:
        { mimeType?: string; audioBitsPerSecond?: number } | undefined
      if (typeof MediaRecorder.isTypeSupported === 'function') {
        const supported = VOICE_RECORDER_CANDIDATES.find(c =>
          MediaRecorder.isTypeSupported(c.recorderMime),
        )
        if (supported) {
          chosen = supported
          recorderOptions = {
            mimeType: supported.recorderMime,
            audioBitsPerSecond: 24_000,
          }
        }
      }
      let recorder: MediaRecorder
      try {
        recorder = new MediaRecorder(stream, recorderOptions)
      } catch {
        try {
          recorder = new MediaRecorder(stream)
        } catch {
          for (const t of stream.getTracks()) t.stop()
          this.voiceError = this.$t('chatInput.voiceNoteUnsupported')
          return
        }
      }

      this.voiceStream = stream
      this.voiceRecorder = recorder
      this.voiceChosenMime = chosen.bareMime
      this.voiceChosenCodec = chosen.codec
      this.voiceChunks = []
      this.voiceChunkBytes = 0
      this.voicePeakSamples = []
      this.voiceElapsedMs = 0
      this.voiceStartedAt = Date.now()
      this.voiceSendOnStop = false
      this.voiceRecording = true

      let analyser: AnalyserNode | null = null
      let sampleBuf: Uint8Array<ArrayBuffer> | null = null
      const AudioCtx =
        (window as unknown as { AudioContext?: typeof AudioContext })
          .AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext
      if (AudioCtx) {
        try {
          const ctx = new AudioCtx()
          const source = ctx.createMediaStreamSource(stream)
          analyser = ctx.createAnalyser()
          analyser.fftSize = 256
          source.connect(analyser)
          sampleBuf = new Uint8Array(new ArrayBuffer(analyser.fftSize))
          this.voiceAudioCtx = ctx
        } catch {
          analyser = null
        }
      }

      recorder.ondataavailable = (ev: BlobEvent) => {
        if (!ev.data || ev.data.size <= 0) return
        if (this.voiceChunkBytes + ev.data.size > VOICE_NOTE_MAX_BYTES) {
          this.voiceError = this.$t('chatInput.voiceNoteTooLarge')
          this.finishVoiceRecording()
          return
        }
        this.voiceChunks.push(ev.data)
        this.voiceChunkBytes += ev.data.size
      }

      recorder.onstop = () => {
        const shouldSend = this.voiceSendOnStop
        const chunks = this.voiceChunks.slice()
        const durationMs = Math.min(
          VOICE_NOTE_MAX_DURATION_MS,
          Math.max(100, Date.now() - this.voiceStartedAt),
        )
        const peaks = this.voicePeakSamples.slice()
        const rawMime = recorder.mimeType
        const fallbackMime = this.voiceChosenMime
        const codec = this.voiceChosenCodec
        this.teardownVoiceSession()
        if (!shouldSend || chunks.length === 0) return
        void (async () => {
          const blob = new Blob(chunks, {
            type: rawMime || fallbackMime,
          })
          const bytes = new Uint8Array(await blob.arrayBuffer())
          if (bytes.length === 0) return
          if (bytes.length > VOICE_NOTE_MAX_BYTES) {
            this.voiceError = this.$t('chatInput.voiceNoteTooLarge')
            return
          }
          const mimeType = normalizeRecorderMime(rawMime, fallbackMime)
          const waveform =
            peaks.length > 0
              ? quantizeWaveformSamples(peaks)
              : quantizeWaveformSamples(
                  Array.from(
                    { length: VOICE_NOTE_WAVEFORM_BARS },
                    (_, i) =>
                      bytes[
                        Math.floor(
                          (i * bytes.length) / VOICE_NOTE_WAVEFORM_BARS,
                        )
                      ] ?? 64,
                  ),
                )
          const item = voiceNoteItem({
            mimeType,
            data: bytes,
            durationMs,
            waveform,
            ...(codec ? { codec } : {}),
          })
          this.$emit('sendFollowUp', { items: [item] })
        })()
      }

      recorder.start(250)
      this.voiceTimerId = setInterval(() => {
        if (!this.voiceRecording) return
        this.voiceElapsedMs = Date.now() - this.voiceStartedAt
        if (analyser && sampleBuf) {
          analyser.getByteTimeDomainData(sampleBuf)
          let maxDev = 0
          for (let i = 0; i < sampleBuf.length; i++) {
            const dev = Math.abs(sampleBuf[i] - 128) * 2
            if (dev > maxDev) maxDev = dev
          }
          this.voicePeakSamples.push(Math.min(255, maxDev))
        }
        if (this.voiceElapsedMs >= VOICE_NOTE_MAX_DURATION_MS) {
          this.finishVoiceRecording()
        }
      }, 150)
    },
    cancelVoiceRecording() {
      this.voiceSendOnStop = false
      this.voiceChunks = []
      this.teardownVoiceSession()
    },
    finishVoiceRecording() {
      if (!this.voiceRecording || !this.voiceRecorder) return
      this.voiceSendOnStop = true
      try {
        if (this.voiceRecorder.state !== 'inactive') {
          this.voiceRecorder.stop()
        } else {
          this.teardownVoiceSession()
        }
      } catch {
        this.teardownVoiceSession()
      }
    },
    // Pointer and touch presses send on mousedown (default prevented so the textarea keeps focus
    // and the mobile keyboard stays open), and the browser then also fires a click with
    // detail >= 1. Keyboard (Enter/Space) and programmatic or assistive-technology clicks have no
    // preceding mousedown and a click detail of 0, so only those send here: once per activation.
    onSendClick(event?: Event) {
      if (event && (event as MouseEvent).detail > 0) return
      this.sendMessage()
    },
    blackjackClicked() {
      this.closeAttachMenu()
      this.$emit('blackjackClicked')
    },
    diceClicked() {
      this.closeAttachMenu()
      this.$emit('diceClicked')
    },
    rpsClicked() {
      this.closeAttachMenu()
      this.$emit('rpsClicked')
    },
    sendStealthClicked() {
      this.closeAttachMenu()
      this.$emit('sendStealthClicked')
    },
    addEmoji(value: { id: string }) {
      // TODO: This needs to be cursor position aware
      this.innerMessage += `:${value.id}:`
    },
  },
  computed: {
    formattedVoiceElapsed(): string {
      return formatVoiceNoteDuration(this.voiceElapsedMs)
    },
    overBudget(): boolean {
      if (this.editingMessage) {
        return utf8ByteLength(this.message) > MESSAGE_EDIT_MAX_TEXT_BYTES
      }
      return !fitsOneMessage(this.message, this.attachments)
    },
    /** Why Send is refused for an oversized message: the limit and this message's size. */
    messageTooLargeText(): string {
      return messageTooLargeText(this.message, this.attachments, this.$t)
    },
    effectiveStampChain(): ChainAdapter {
      return this.stampChain ?? this.sharedStampChain ?? getActiveStampChain()
    },
    chainUnit() {
      return this.effectiveStampChain.unit
    },
    decadeMarkerLabels(): Record<number, string> {
      return {
        0: this.$t('chatInput.stampFree'),
        5: '1×',
        8: '10×',
        11: '100×',
        14: '1k×',
        17: '10k×',
      }
    },
    fallbackStaticStampWei(): bigint {
      const chain = this.effectiveStampChain
      if (chain.defaultStampAtomic > 0n) {
        return chain.defaultStampAtomic
      }
      const fallbackCoin = defaultStaticStampForChain(chain.chainId)
      try {
        return chain.fromDisplayAmount(fallbackCoin)
      } catch {
        return 0n
      }
    },
    effectiveDefaultStampWei(): bigint {
      return this.defaultStampWei ?? this.fallbackStaticStampWei
    },
    decadeIndex: {
      get(): number {
        if (
          this.effectiveDefaultStampWei === undefined ||
          this.stampWei === undefined
        )
          return 0
        let closest = 0
        let distance: bigint | undefined
        for (let i = 0; i < STAMP_MULTIPLIER_TENTHS.length; i++) {
          const raw =
            (this.effectiveDefaultStampWei *
              BigInt(STAMP_MULTIPLIER_TENTHS[i])) /
            10n
          const delta =
            raw > this.stampWei ? raw - this.stampWei : this.stampWei - raw
          if (distance === undefined || delta < distance) {
            distance = delta
            closest = i
          }
        }
        return closest
      },
      set(index: number) {
        if (
          this.effectiveDefaultStampWei === undefined ||
          !Number.isFinite(index)
        )
          return
        const i = Math.max(
          0,
          Math.min(STAMP_MULTIPLIER_TENTHS.length - 1, Math.round(index)),
        )
        const raw = this.multipliedStamp(STAMP_MULTIPLIER_TENTHS[i])
        this.$emit(
          'update:stampAmount',
          this.effectiveStampChain.toDisplayAmount(raw),
        )
      },
    },
    sliderLabelValue(): string {
      if (this.stampWei === 0n) return this.$t('chatInput.stampFree')
      if (this.stampWei === undefined)
        return this.$t('chatInput.stampQuoteUnavailable')
      // Shortened for reading, as every amount the app shows (`formatDisplayAmount`).
      const amount = formatDisplayAmount(
        this.effectiveStampChain,
        this.stampWei,
      )
      // A typed amount need not equal a preset. The label always describes what will be sent.
      return this.stampMultiplier
        ? this.$t('chatInput.stampMultiplierValue', {
            multiplier: this.stampMultiplier,
            amount,
          })
        : amount
    },
    /** The stamp as a multiple of the default stamp ("≈1.0511"); the default is priced in
     * AVU, so a fixed coin amount drifts from 1× as the coin's price moves. */
    stampMultiplier(): string {
      return stampMultiplierText(this.stampWei, this.effectiveDefaultStampWei)
    },
    /** What the stamp is worth in AVU; undefined with no rate. */
    stampAvu(): StampAvu | undefined {
      const chain = this.effectiveStampChain
      return stampAvuOf(
        {
          chainIdentifier: chain.chainId,
          fromDisplayAmount: amount => chain.fromDisplayAmount(amount),
        },
        this.stampWei,
      )
    },
    /** The chosen stamp in base units; `undefined` while the field holds no amount. */
    stampWei(): bigint | undefined {
      try {
        return this.effectiveStampChain.fromDisplayAmount(this.stampAmount)
      } catch {
        return undefined
      }
    },
    isDefaultStamp(): boolean {
      return this.defaultStampMode
    },
    defaultStampText(): string {
      const stamp = this.suggestedStampWei ?? this.effectiveDefaultStampWei
      return stamp === undefined || stamp <= 0n
        ? this.$t('chatInput.stampQuoteUnavailable')
        : formatCompactAmount(this.effectiveStampChain, stamp)
    },
    lastPeerStampText(): string {
      if (this.lastPeerStampWei === undefined || this.lastPeerStampWei <= 0n) {
        return ''
      }
      return formatCompactAmount(
        this.effectiveStampChain,
        this.lastPeerStampWei,
      )
    },
    /** The stamp on the chip: the amount in the chain's unit, compact ("14.14 mMONT"); a
     * message with no stamp reads "Free". */
    stampPillText(): string {
      if (this.stampWei === 0n) return this.$t('chatInput.stampFree')
      const chain = this.effectiveStampChain
      try {
        return formatCompactAmount(
          chain,
          chain.fromDisplayAmount(this.stampAmount),
        )
      } catch {
        // Not a number yet (the field is being typed in): shown as typed.
        return `${this.stampAmount} ${chain.unit}`
      }
    },
    /** The chip's hover line: the amount in full and how it compares with the default. */
    stampLabel(): string {
      if (this.stampWei === 0n) return this.$t('chatInput.stampChipFree')
      const chain = this.effectiveStampChain
      let amount = `${this.stampAmount} ${chain.unit}`
      try {
        amount = formatDisplayAmount(
          chain,
          chain.fromDisplayAmount(this.stampAmount),
        )
      } catch {
        // Shown as typed.
      }
      return !this.stampMultiplier || this.stampMultiplier === '1'
        ? this.$t('chatInput.stampChip', { amount })
        : this.$t('chatInput.stampChipMultiple', {
            amount,
            multiplier: this.stampMultiplier,
          })
    },
    minimumStampAmount() {
      return this.effectiveStampChain.toDisplayAmount(this.minimumStampWei)
    },
    effectiveMentionCandidates(): MentionCandidate[] {
      if (this.mentionCandidates !== undefined) {
        return this.mentionCandidates
      }
      if (!this.groupMode) return []
      const pinia = (
        this.$?.appContext?.config?.globalProperties as
          | {
              $pinia?: {
                state?: { value?: Record<string, unknown> }
              }
            }
          | undefined
      )?.$pinia
      const rootState = pinia?.state?.value
      if (!rootState) return []
      const chatsState = rootState.chats as
        | {
            activeConversationId?: string | null
            conversations?: Record<
              string,
              {
                participants?: string[]
                groupState?: {
                  roster?: Array<{
                    address?: string
                    displayName?: string
                  }>
                }
              }
            >
          }
        | undefined
      const contactsState = rootState.contacts as
        | {
            contacts?: Record<
              string,
              {
                profile?: { name?: string; username?: string; avatar?: string }
              }
            >
          }
        | undefined
      const activeId = chatsState?.activeConversationId
      const conv = activeId ? chatsState?.conversations?.[activeId] : undefined
      if (!conv) return []

      const candidates: MentionCandidate[] = []
      const seen = new Set<string>()
      const addMember = (
        addrRaw: string | undefined,
        fallbackName?: string,
      ) => {
        const addr = addrRaw?.trim()
        if (!addr) return
        const lower = addr.toLowerCase()
        if (seen.has(lower)) return
        seen.add(lower)
        const contact =
          contactsState?.contacts?.[addr] ?? contactsState?.contacts?.[lower]
        const displayName =
          contact?.profile?.name?.trim() ||
          fallbackName?.trim() ||
          (addr.length > 14 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr)
        candidates.push({
          address: addr,
          displayName,
          ...(contact?.profile?.username
            ? { username: contact.profile.username }
            : {}),
          ...(contact?.profile?.avatar
            ? { avatar: contact.profile.avatar }
            : {}),
        })
      }

      for (const member of conv.groupState?.roster ?? []) {
        addMember(member.address, member.displayName)
      }
      for (const participant of conv.participants ?? []) {
        addMember(participant)
      }
      return candidates
    },
    activeMentionQuery(): ActiveMentionQuery | null {
      if (this.voiceRecording || this.effectiveMentionCandidates.length === 0) {
        return null
      }
      const detected = detectActiveMentionQuery(
        this.innerMessage,
        this.mentionCursorIndex,
      )
      if (!detected) return null
      if (detected.triggerIndex === this.dismissedMentionTriggerIndex) {
        return null
      }
      return detected
    },
    filteredMentionCandidates(): MentionCandidate[] {
      if (!this.activeMentionQuery) return []
      return filterMentionCandidates(
        this.effectiveMentionCandidates,
        this.activeMentionQuery.query,
      )
    },
    isMentionPopupOpen(): boolean {
      return (
        Boolean(this.activeMentionQuery) &&
        this.filteredMentionCandidates.length > 0
      )
    },
    innerMessage: {
      get() {
        return this.message
      },
      set(val: string) {
        if (!val.includes(':')) {
          this.$emit('update:message', val)
          return
        }
        const replacer = (match: string) => emoji.emojify(match)
        // TODO: Remove emojify
        const emojifiedValue = val.replace(/(:[a-zA-Z0-9_+-]+:)/g, replacer)
        this.$emit('update:message', emojifiedValue)
      },
    },
    /** The amount box. It keeps what the user typed for as long as that is the chosen amount
     * (so "0" stays "0" and "1" does not become "1.0" under the caret); any other change of the
     * amount (the slider, a reset, another chat) shows the chosen amount in its shortest form. */
    innerStampAmount: {
      get(): string {
        if (this.typedStamp !== null) {
          try {
            if (
              this.effectiveStampChain.fromDisplayAmount(this.typedStamp) ===
              this.stampWei
            ) {
              return this.typedStamp
            }
          } catch {
            // What is typed is not an amount: the chosen one is shown below.
          }
        }
        return this.stampAmount.includes('.')
          ? this.stampAmount.replace(/\.?0+$/, '')
          : this.stampAmount
      },
      set(val: string | number | null) {
        this.typedStamp = val === null ? '' : String(val)
        this.$emit('update:stampAmount', this.typedStamp)
      },
    },
  },
})
</script>

<style lang="scss" scoped>
.chat-input-root {
  position: relative;
}

.chat-mention-popup {
  position: absolute;
  bottom: calc(100% + 6px);
  left: 14px;
  right: 14px;
  max-width: 360px;
  max-height: 220px;
  overflow-y: auto;
  z-index: 40;
  padding: 4px;
  border-radius: 12px;
  background: var(--q-color-surface, #ffffff);
  border: 1px solid rgba(128, 128, 128, 0.22);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16);
}

.chat-mention-option {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  font-size: 14px;
  transition: background-color 0.12s ease;
}

.chat-mention-option:hover,
.chat-mention-option--active {
  background: rgba(33, 150, 243, 0.14);
}

.chat-mention-option__avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  font-size: 12px;
  font-weight: 700;
  background: rgba(33, 150, 243, 0.2);
}

.chat-mention-option__name {
  flex: 1 1 auto;
  min-width: 0;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-mention-option__meta {
  flex-shrink: 0;
  font-size: 12px;
  opacity: 0.68;
}

body.body--dark {
  .chat-mention-popup {
    background: var(--q-dark-page, #1e1e1e);
    border-color: rgba(255, 255, 255, 0.14);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
  }
}

.chat-input-root .chat-input-toolbar {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  min-height: 0;
  padding: 6px 12px;
  padding-top: 6px;
  padding-bottom: max(6px, env(safe-area-inset-bottom, 0px));
  padding-left: max(12px, env(safe-area-inset-left, 0px));
  padding-right: max(12px, env(safe-area-inset-right, 0px));
  overflow: visible;
}

html.frank-keyboard-open .chat-input-root .chat-input-toolbar {
  min-height: 0;
  padding-bottom: 4px !important;
}

.chat-composer-row {
  display: flex;
  flex-direction: row;
  align-items: flex-end;
  gap: 6px;
  width: 100%;
  min-width: 0;
}

.chat-input-leading,
.chat-input-trailing {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  min-height: 42px;
}

.chat-input-trailing {
  gap: 4px;
}

.chat-attach-btn {
  flex-shrink: 0;
  width: 34px;
  height: 34px;
  min-width: 34px;
  min-height: 34px;
  color: var(--q-color-text-muted, #757575);
  transition:
    color 0.15s ease,
    background-color 0.15s ease;

  &:hover:not(:disabled) {
    color: var(--q-primary);
  }
}

.chat-stamp-btn {
  min-height: 28px;
  height: auto;
  padding: 1px 8px;
}

.chat-composer-shell {
  display: flex;
  flex-direction: row;
  align-items: flex-end;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 42px;
  gap: 6px;
  padding: 4px 6px 4px 14px;
  border-radius: 24px;
  background-color: var(--q-chat-input-bg, rgba(0, 0, 0, 0.04));
  border: 1px solid var(--q-chat-input-border, rgba(0, 0, 0, 0.12));
  transition:
    border-color 0.2s ease,
    box-shadow 0.2s ease,
    background-color 0.2s ease;

  &:not(.chat-composer-shell--recording):focus-within,
  &.chat-composer-shell--focused:not(.chat-composer-shell--recording) {
    border-color: color-mix(in srgb, var(--q-primary) 55%, transparent);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--q-primary) 14%, transparent);
  }

  &.chat-composer-shell--recording {
    padding: 3px 4px;
    background-color: transparent;
    border-color: transparent;
    box-shadow: none;
  }
}

.chat-input-container {
  flex: 1 1 0%;
  min-width: 0;
  min-height: 32px;
  margin: 0;
  padding: 0 2px;
  background-color: transparent;
  border: none;
  border-radius: 0;
  box-shadow: none;
}

/* The inline stamp pill gives way before the send button: without a zero minimum width
 * a flex item never shrinks below its content. */
.chat-input-actions {
  display: flex;
  align-items: center;
  min-width: 0;
  min-height: 32px;
  flex: 0 1 auto;
}

.chat-input-muted {
  color: var(--q-color-text-secondary);
}

.chat-input-field {
  flex: 1 1 0%;
  min-width: 0;
  font-size: 16px;
  line-height: 1.35;

  :deep(.ui-input__control) {
    min-height: 32px;
    padding-top: 0;
    padding-bottom: 0;
  }

  :deep(.ui-input__native) {
    font-size: 16px;
    line-height: 1.35;
    padding: 5px 0;
    min-height: 32px;
    max-height: 140px;
    overflow-y: auto !important;
  }
}

.chat-input-field--empty {
  /* One line's height, matching a dense single-line textarea so the first
   * keystroke does not move the composer. */
  :deep(.ui-input__native) {
    height: 32px !important;
    min-height: 32px !important;
    max-height: 32px !important;
    overflow: hidden !important;
    white-space: nowrap !important;
    text-overflow: ellipsis !important;
  }
}

.chat-send-btn {
  align-self: center;
  flex-shrink: 0;
  width: 36px;
  height: 36px;
  min-width: 36px;
  min-height: 36px;
  padding: 0 !important;
  border-radius: 999px !important;
  background-color: var(--q-primary) !important;
  color: #ffffff !important;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.16);
  transition:
    transform 0.12s ease,
    box-shadow 0.12s ease,
    opacity 0.12s ease;

  :deep(.ui-icon) {
    font-size: 17px;
  }

  &:hover:not(:disabled) {
    transform: translateY(-1px);
    box-shadow: 0 4px 10px rgba(0, 0, 0, 0.22);
  }

  &:active:not(:disabled) {
    transform: translateY(0);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.16);
  }

  &:disabled {
    opacity: 0.45 !important;
    box-shadow: none !important;
  }
}

@media (max-width: 480px) {
  .chat-composer-row {
    gap: 4px;
  }

  .chat-input-leading,
  .chat-input-trailing {
    min-height: 40px;
  }

  .chat-composer-shell {
    flex-wrap: wrap;
    min-height: 40px;
    gap: 4px;
    padding: 4px 6px 4px 10px;
    border-radius: 22px;
  }

  .chat-input-container {
    flex: 1 1 140px;
  }

  .chat-input-actions {
    margin-left: auto;
  }

  .chat-attach-btn {
    width: 32px;
    height: 32px;
    min-width: 32px;
    min-height: 32px;
  }

  .chat-send-btn {
    width: 34px;
    height: 34px;
    min-width: 34px;
    min-height: 34px;
  }
}

@media (hover: none) and (pointer: coarse) {
  .chat-input-leading,
  .chat-input-trailing,
  .chat-composer-shell {
    min-height: 44px;
  }

  .chat-attach-btn {
    width: 36px;
    height: 36px;
    min-width: 36px;
    min-height: 36px;
  }

  .chat-send-btn {
    width: 36px;
    height: 36px;
    min-width: 36px;
    min-height: 36px;
    border-radius: 999px !important;

    :deep(.ui-icon) {
      font-size: 18px;
    }
  }
}

body.body--dark {
  .chat-attach-btn {
    color: rgba(255, 255, 255, 0.6);
  }

  .chat-stamp-btn {
    color: var(--q-theme-primary-text, var(--q-primary)) !important;
  }

  .chat-composer-shell:not(.chat-composer-shell--recording) {
    background-color: rgba(255, 255, 255, 0.055);
    border-color: rgba(255, 255, 255, 0.11);

    &:focus-within,
    &.chat-composer-shell--focused {
      border-color: color-mix(in srgb, var(--q-primary) 62%, transparent);
      box-shadow: 0 0 0 2px
        color-mix(in srgb, var(--q-primary) 18%, transparent);
    }
  }

  .chat-send-btn {
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);

    &:hover:not(:disabled) {
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
    }
  }
}

.chat-menu-divider {
  height: 1px;
  background: rgba(128, 128, 128, 0.2);
}

.chat-voice-recording-bar {
  min-height: 34px;
  border-radius: 14px;
  background-color: rgba(211, 47, 47, 0.08);
  border: 1px solid rgba(211, 47, 47, 0.28);
}

.chat-voice-recording-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--q-negative, #d32f2f);
}

.chat-input-field :deep(.ui-input__textarea:focus),
.chat-input-field :deep(.ui-input__textarea:focus-visible),
.chat-input-field :deep(.ui-input__control:focus-within) {
  outline: none;
  border-color: transparent;
  box-shadow: none;
}
</style>
