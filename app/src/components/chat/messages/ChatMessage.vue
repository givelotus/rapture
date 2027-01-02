<template>
  <div style="width: 100%" v-bind="runAttrs">
    <!-- Transaction Dialog -->
    <UiDialog
      :open="transactionDialog"
      hide-header
      @update:open="transactionDialog = $event"
    >
      <!-- Switch to outpoints -->
      <transaction-dialog
        :title="$t('transactionDialog.backingTransactions')"
        :outpoints="message.outpoints"
        :stamp-payments="backingStampPayments"
        :stamp-status="paymentSummary"
        :stealth-groups="stealthTransactionGroups"
      />
    </UiDialog>

    <!-- Delete Dialog -->
    <UiDialog
      :open="deleteDialog"
      hide-header
      @update:open="deleteDialog = $event"
    >
      <delete-message-dialog
        :address="address"
        :payload-digest="payloadDigest"
        :index="index"
      />
    </UiDialog>

    <!-- A picture shown inside the text, opened by a click on it -->
    <UiDialog
      :open="imageDialog"
      hide-header
      @update:open="imageDialog = $event"
    >
      <image-dialog :image="openedImage" />
    </UiDialog>

    <!-- A record of a group invitation or membership change, not something said: one line. -->
    <chat-message-system-event
      v-if="payloadDigest && soleAuthorizedSystemEvent"
      :item="soleAuthorizedSystemEvent"
      :sender-address="message.senderAddress"
    />
    <div
      v-else-if="payloadDigest && systemLine"
      class="chat-system-line text-caption text-center full-width q-my-xs"
      data-testid="chat-system-line"
      role="note"
    >
      <!-- A line about a group this account has: tapping it opens that group. -->
      <button
        v-if="systemLineConversationId"
        type="button"
        class="chat-system-line-link"
        data-testid="chat-system-line-link"
        :title="$t('groupChat.openGroup')"
        @click="openSystemLineConversation"
      >
        {{ systemLine }}
      </button>
      <template v-else>{{ systemLine }}</template>
    </div>
    <template v-else-if="payloadDigest">
      <div
        class="q-message"
        :class="message.outbound ? 'q-message-sent' : 'q-message-received'"
        @touchstart.passive="onTouchStart"
        @touchend.passive="onTouchEnd"
      >
        <div
          class="q-message-container"
          :class="
            message.outbound
              ? 'q-message-container--sent'
              : 'q-message-container--received'
          "
        >
          <!-- With more than two people in the conversation, a message that is not ours says
          who sent it: the avatar beside the last bubble of a run, the name in the first. -->
          <template v-if="attribution">
            <button
              v-if="attribution.showAvatar"
              type="button"
              class="chat-sender-avatar"
              data-testid="chat-sender-avatar"
              :aria-label="$t('chatMessage.openSender', { name: senderLabel })"
              @click="senderClicked"
            >
              <UiAvatar rounded size="32px" :style="senderRingStyle">
                <img :src="senderAvatar" alt="" />
              </UiAvatar>
            </button>
            <div
              v-else
              class="chat-sender-avatar chat-sender-avatar--spacer"
              data-testid="chat-sender-avatar-spacer"
              aria-hidden="true"
            />
          </template>
          <div class="chat-bubble-col" :style="bubbleColStyle">
            <div
              class="q-message-text"
              :class="
                message.outbound
                  ? 'q-message-text--sent'
                  : 'q-message-text--received'
              "
            >
              <div
                class="q-message-text-content"
                :class="
                  message.outbound
                    ? 'q-message-text-content--sent'
                    : 'q-message-text-content--received'
                "
              >
                <div data-testid="chat-message-body" class="chat-message-body">
                  <div
                    v-if="attribution && attribution.showName"
                    class="chat-sender-name"
                    data-testid="chat-sender-name"
                  >
                    <button
                      type="button"
                      class="chat-sender-name__label"
                      :style="senderNameStyle"
                      @click="senderClicked"
                    >
                      {{ senderLabel }}
                    </button>
                    <span
                      v-if="!attribution.sender.inContacts"
                      class="chat-sender-name__unknown"
                      data-testid="chat-sender-unknown"
                      >{{ $t('chatMessage.notInContacts') }}</span
                    >
                  </div>
                  <chat-message-menu
                    :address="address"
                    :message="message"
                    :payload-digest="payloadDigest"
                    :index="index"
                    :can-pin="canPin"
                    :is-pinned="isPinned"
                    :can-edit="canEditOwnMessage"
                    :can-delete-for-everyone="canDeleteForEveryone"
                    :can-admin-delete="canAdminDelete"
                    :is-recalled="Boolean(recallInfo)"
                    :active-reactions="activeReactionEmojis"
                    :edited-text="editedText"
                    @replyClick="replyClicked({ address, payloadDigest })"
                    @forwardClick="forwardClicked({ address, payloadDigest })"
                    @txClick="transactionDialog = true"
                    @deleteClick="deleteDialog = true"
                    @resendClick="resend()"
                    @discardClick="confirmDiscard()"
                    @reactClick="
                      emoji => $emit('reactClicked', { payloadDigest, emoji })
                    "
                    @pinClick="
                      $emit('pinClicked', {
                        payloadDigest,
                        action: isPinned ? 'unpin' : 'pin',
                      })
                    "
                    @editClick="emitEditClicked()"
                    @recallClick="
                      $emit('recallClicked', {
                        payloadDigest,
                        reason: 'author-delete',
                      })
                    "
                    @adminDeleteClick="
                      $emit('recallClicked', {
                        payloadDigest,
                        reason: 'admin-delete',
                      })
                    "
                  />
                  <div
                    v-if="recallInfo"
                    class="chat-message-recalled text-italic q-py-xs"
                    data-testid="chat-message-recalled"
                  >
                    {{ recalledTombstoneText }}
                  </div>
                  <!-- A long text travels as consecutive text items, shown as one text; `subIndex` is
          each shown item's first index in `message.items`. -->
                  <template v-else>
                    <template
                      v-for="(
                        { item, index: subIndex }, itemPos
                      ) in displayedItems"
                      :key="subIndex"
                    >
                      <chat-message-reply
                        v-if="item.type == 'reply'"
                        :payload-digest="item.payloadDigest"
                        @replyDivClick="handleReplyDivClick"
                      />
                      <chat-message-stealth
                        v-else-if="item.type == 'stealth'"
                        :amount="item.amount"
                        :chain-id="item.chainId"
                        :network-tag="item.networkTag"
                        :amount-wei="item.amountWei"
                        :ephemeral-pub-key="item.ephemeralPubKey"
                        :transactions="item.transactions"
                        :memo="item.memo"
                        :outbound="message.outbound"
                        :outbound-state="
                          stealthTransactionGroups.find(
                            group => group.itemIndex === subIndex,
                          )?.state
                        "
                        :outbound-payment="
                          stealthTransactionGroups.find(
                            group => group.itemIndex === subIndex,
                          )?.payment
                        "
                        :stamp-wei="
                          message.outbound ? message.stampValueWei : undefined
                        "
                      />
                      <chat-message-stealth
                        v-else-if="
                          item.type == 'stealth-asset' && stealthAssetCard(item)
                        "
                        v-bind="stealthAssetCard(item)!"
                        :outbound="message.outbound"
                        :outbound-state="
                          message.outbound
                            ? sentStealthAsset(item).state
                            : undefined
                        "
                        :outbound-payment="
                          message.outbound
                            ? sentStealthAsset(item).payment
                            : undefined
                        "
                        :stamp-wei="
                          message.outbound ? message.stampValueWei : undefined
                        "
                      />
                      <!-- A picture the text shows where it is referenced is not shown a second time. -->
                      <template v-else-if="item.type == 'blob'">
                        <chat-message-blob
                          v-if="!inlineImageItems.has(subIndex)"
                          :item="item"
                        />
                      </template>
                      <chat-message-text
                        v-else-if="item.type == 'text'"
                        :text="effectiveItemText(item.text)"
                        :attachments="shownAttachments"
                        @imageClick="openImage"
                      />
                      <chat-message-voice-note
                        v-else-if="item.type == 'voice-note'"
                        :item="item"
                      />
                      <chat-message-system-event
                        v-else-if="item.type == 'group-system-event'"
                        :item="item"
                        :sender-address="message.senderAddress"
                      />
                      <chat-message-blackjack
                        v-else-if="
                          item.type == 'blackjack-hand' && blackjackItem
                        "
                        :class="{
                          'chat-interactive-card--spaced': itemPos > 0,
                        }"
                        :item="blackjackItem"
                        :address="address"
                        :stamp-network="messageStampNetwork"
                        :payload-digest="payloadDigest"
                        @sendFollowUp="handleSendFollowUp"
                        @retry="resend()"
                        @playAgain="$emit('playAgain')"
                      />
                      <chat-message-digital-goods
                        v-else-if="item.type == 'digital-goods'"
                        :class="{
                          'chat-interactive-card--spaced': itemPos > 0,
                        }"
                        :item="item"
                        :address="address"
                        :recipient-name="name"
                        @sendFollowUp="handleSendFollowUp"
                      />
                      <chat-message-raffle
                        v-else-if="item.type == 'raffle'"
                        :class="{
                          'chat-interactive-card--spaced': itemPos > 0,
                        }"
                        :item="item"
                        :offer-network="offerNetwork"
                        :address="address"
                        @sendFollowUp="handleSendFollowUp"
                      />
                      <component
                        :is="applicationRenderer(item.itemType)"
                        v-else-if="
                          item.type === 'application' &&
                          applicationRenderer(item.itemType)
                        "
                        :item="item"
                        :address="address"
                        :conversation-id="message.conversationId || ''"
                        :sender-address="message.senderAddress"
                        :outbound="message.outbound"
                        @sendFollowUp="handleSendFollowUp"
                        @openReader="$emit('openReader', $event)"
                      />
                      <span
                        v-else-if="item.type === 'swap-offer'"
                        class="text-caption"
                        >{{ $t('signedSwap.legacy') }}</span
                      >
                      <chat-message-rps
                        v-else-if="item.type == 'rps'"
                        :class="{
                          'chat-interactive-card--spaced': itemPos > 0,
                        }"
                        :item="item"
                        :offer-network="offerNetwork"
                        :address="address"
                        :outbound="message.outbound"
                        @sendFollowUp="handleSendFollowUp"
                      />
                      <chat-message-dice
                        v-else-if="item.type == 'dice'"
                        :class="{
                          'chat-interactive-card--spaced': itemPos > 0,
                        }"
                        :item="item"
                        :offer-network="offerNetwork"
                        :address="address"
                        :outbound="message.outbound"
                        @sendFollowUp="handleSendFollowUp"
                      />
                      <chat-message-poker
                        v-else-if="item.type == 'poker'"
                        :class="{
                          'chat-interactive-card--spaced': itemPos > 0,
                        }"
                        :item="item"
                        :offer-network="escrowNetwork"
                        :address="address"
                        @sendFollowUp="handleSendFollowUp"
                      />
                      <chat-message-liars-dice
                        v-else-if="item.type == 'liars-dice'"
                        :class="{
                          'chat-interactive-card--spaced': itemPos > 0,
                        }"
                        :item="item"
                        :offer-network="escrowNetwork"
                        :address="address"
                        @sendFollowUp="handleSendFollowUp"
                      />
                      <chat-message-channel
                        v-else-if="item.type == 'channel-update'"
                        :item="item"
                        :address="address"
                        :payload-digest="payloadDigest"
                        @sendFollowUp="handleSendFollowUp"
                      />
                      <chat-message-calendar-invite
                        v-else-if="item.type == 'calendar-invite'"
                        :item="item"
                        :address="address"
                        @sendFollowUp="handleSendFollowUp"
                      />
                      <template v-else-if="item.type == 'contact-card'">
                        <chat-message-contact-card
                          v-if="!isWakeupCapabilitySidecar(item)"
                          :item="item"
                          :address="address"
                        />
                      </template>
                      <!-- Previously silently unrendered (no branch existed at all for this or any other
            unhandled type) -- a real preview string instead, via the same registry `chats.ts` now
            uses for the sidebar/notifications, so this can never silently go blank again as new
            types get added. -->
                      <span v-else class="text-caption text-italic">
                        {{ getMessageItemPreview(item) }}
                      </span>
                    </template>
                  </template>
                  <div
                    v-if="isEdited && !recallInfo"
                    class="chat-message-edited-badge text-caption"
                    data-testid="chat-message-edited"
                  >
                    {{ $t('chatMessage.editedLabel') }}
                  </div>
                  <!-- One footer position across delivery states; status and failure copy live above it. -->
                  <chat-message-suffix
                    ref="suffix"
                    :inline="usesInlineFooter"
                    :status="message.status"
                    :stamp="shortTimestamp"
                    :stamp-datetime="stampDatetime"
                    :amount="stampAmount"
                    :amount-exact="stampAmountExact"
                    :outbound="message.outbound"
                    :failure-reason="message.delivery?.failureReason ?? ''"
                    :failure-detail="message.delivery?.detail ?? ''"
                    :payment-state="paymentState"
                    :waiting-for-previous-payment="waitingForPreviousPayment"
                    :waiting-for-chain="waitingForChain"
                    :waiting-blocks="waitingBlocks"
                    :payment-summary="paymentSummary"
                    :recovery-fee-required="recoveryFeeRequired"
                    :retrying="retrying"
                    @infoClick="transactionDialog = true"
                    @deleteClick="deleteDialog = true"
                    @replyClick="replyClicked({ address, payloadDigest })"
                    @forwardClick="forwardClicked({ address, payloadDigest })"
                    @resendClick="resend()"
                    @discardClick="confirmDiscard()"
                  />
                </div>
              </div>
            </div>
            <div
              v-if="reactions && reactions.length > 0 && !recallInfo"
              class="chat-reaction-pills row items-center q-gutter-xs q-mt-xs"
              :class="{ 'justify-end': message.outbound }"
              data-testid="chat-reaction-pills"
            >
              <button
                v-for="pill in reactions"
                :key="pill.emoji"
                type="button"
                class="chat-reaction-pill"
                :class="{
                  'chat-reaction-pill--active': isOwnReaction(pill),
                }"
                :data-testid="`reaction-pill-${pill.emoji}`"
                :aria-pressed="isOwnReaction(pill)"
                :aria-label="
                  $t('chatMessage.reactWithEmoji', { emoji: pill.emoji })
                "
                @click="
                  $emit('reactClicked', { payloadDigest, emoji: pill.emoji })
                "
              >
                <span class="chat-reaction-pill__emoji">{{ pill.emoji }}</span>
                <span
                  class="chat-reaction-pill__count"
                  data-testid="reaction-pill-count"
                  >{{ pill.senders.length }}</span
                >
              </button>
            </div>
          </div>
        </div>
      </div>
    </template>
    <div class="col" v-else-if="!payloadDigest">
      {{ $t('chatMessage.noPayloadFound') }}
    </div>
    <UiDialog
      :open="confirmDialog !== null"
      :dismissible="false"
      :hide-header="true"
      data-test="chat-message-confirm-dialog"
      @update:open="
        open => {
          if (!open) confirmDialog = null
        }
      "
    >
      <UiCard v-if="confirmDialog">
        <UiCardSection>
          <div class="text-h6">{{ confirmDialog.title }}</div>
        </UiCardSection>
        <UiCardSection>
          <p class="q-ma-none">{{ confirmDialog.message }}</p>
        </UiCardSection>
        <UiCardActions align="right">
          <UiButton
            flat
            :label="$t('SettingPanel.cancel')"
            data-test="chat-message-confirm-cancel"
            @click="confirmDialog = null"
          />
          <UiButton
            flat
            :color="confirmDialog.okColor || 'primary'"
            :label="confirmDialog.okLabel"
            data-test="chat-message-confirm-ok"
            @click="runConfirmDialog"
          />
        </UiCardActions>
      </UiCard>
    </UiDialog>
  </div>
</template>

<script lang="ts">
import { soleHandItem } from '@frank/wallet/message-item-plugins/blackjack/hand'
import {
  isStampOfferNetwork,
  stampOfferNetwork,
} from '@frank/wallet/message-item-plugins/stamp-offer-network'
import { isBlackjackPaymentNetwork } from '@frank/wallet/message-item-plugins/blackjack/payment-network'
import { isWakeupCapabilitySidecar } from '@frank/wallet/message-item-plugins/contact-card/plugin'
import { computed, defineComponent, PropType } from 'vue'
import {
  STAMP_NONE_PATIENCE_MS,
  useStampReceipt,
} from '../../../composables/useStampReceipt'

import { useChatStore } from '../../../stores/chats'
import {
  sendsWaitingForChain,
  sendsWaitingForPreviousPayment,
} from '../../../utils/outgoing-waiting'
import {
  outgoingPaymentSummaries,
  outgoingRecoveryFeeReviews,
  sendsWaitingBlocks,
} from 'src/utils/outgoing-payments'

import { useSentContactPayments } from 'src/composables/useSentContactPayments'
import {
  contactPaymentState,
  sentStealthAssetDetail,
  stealthAssetCard,
  stealthTransactionDetails,
} from 'src/utils/stealth-transaction-details'
import {
  outgoingStealthPayments,
  sentMessageDigest,
} from 'src/utils/outgoing-stealth-payments'
import { resolveChainIdentifier } from '@frank/wallet/chain/chains-registry'
import moment from 'moment'
import ChatMessageReply from './ChatMessageReply.vue'
import ChatMessageText from './ChatMessageText.vue'
import ChatMessageBlob from './ChatMessageBlob.vue'
import ChatMessageVoiceNote from './ChatMessageVoiceNote.vue'
import ChatMessageSystemEvent from './ChatMessageSystemEvent.vue'
import ChatMessageStealth from './ChatMessageStealth.vue'
import ChatMessageBlackjack from './ChatMessageBlackjack.vue'
import ChatMessageDigitalGoods from './ChatMessageDigitalGoods.vue'
import ChatMessageRaffle from './ChatMessageRaffle.vue'
import { applicationRenderer } from '../../../utils/application-renderers'
import ChatMessageRps from './ChatMessageRps.vue'
import ChatMessageDice from './ChatMessageDice.vue'
import ChatMessagePoker from './ChatMessagePoker.vue'
import ChatMessageLiarsDice from './ChatMessageLiarsDice.vue'
import ChatMessageChannel from './ChatMessageChannel.vue'
import ChatMessageCalendarInvite from '../ChatMessageCalendarInvite.vue'
import ChatMessageContactCard from '../ChatMessageContactCard.vue'
import ChatMessageMenu from '../../context_menus/ChatMessageMenu.vue'
import ChatMessageSuffix from './ChatMessageSuffix.vue'
import DeleteMessageDialog from '../../dialogs/DeleteMessageDialog.vue'
import ImageDialog from '../../dialogs/ImageDialog.vue'
import TransactionDialog from '../../dialogs/TransactionDialog.vue'
import {
  UiAvatar,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiDialog,
} from '../../ui'
import { isDarkTheme } from '../../../utils/theme'
import { stampPrice } from '@frank/cashweb/legacy-wallet/helpers'
import {
  getMessagingChain,
  getRelayClient,
} from '../../../composables/useRelayClient'
import {
  formatDisplayAmount,
  formatRawAmount,
  registryAmountAdapter,
} from '../../../utils/chain-amount'
import {
  Message,
  MessageItem,
  GroupSystemEventItem,
} from '@frank/cashweb/types/messages'
import { stampPaymentsFromGroupWritePayment } from '@frank/cashweb/groups/group-write-payment'
import type { ReactionTally } from '@frank/wallet/message-item-plugins/reaction'
import type { MessageRecall } from '@frank/wallet/message-item-plugins/message-recall'
import { sameCanonicalAddress } from '../../../utils/own-address'
import { useMonadWallet } from '../../../utils/clients'
import { errorNotify, infoNotify } from '../../../utils/notifications'
import {
  conversationSystemLine,
  getMessageItemRenderer,
  systemLineText,
  type SystemLine,
} from '../../../utils/message-item-renderers'
import { openChat } from '../../../utils/routes'
import { messageItems } from '../../../utils/message-items'
import {
  failedBeforePayment,
  outgoingFailureReasonText,
} from '../../../utils/outgoing-failure'
import { joinConsecutiveTextItemsIndexed } from '@frank/wallet/message-item-plugins/text/long-text'
import { profileAvatar } from '../../../utils/avatar'
import {
  readableKeyColor,
  type BubbleAttribution,
} from '../../../utils/chat-attribution'
import {
  isRawEvmAddress,
  isShortenedRawEvmAddress,
} from '../../../utils/short-address'
import {
  inlinePositions,
  shownAttachments,
} from '../../../utils/chat-attachments'
import type { ChatImageAttachment } from '../../../utils/chat-binary'

/** Re-exported for the bubble's own tests: how long it keeps reading a stamp it holds no coin for. */
export { STAMP_NONE_PATIENCE_MS }

const INTERACTIVE_CARD_TYPES = new Set([
  'rps',
  'dice',
  'blackjack-hand',
  'raffle',
  'poker',
  'liars-dice',
  'digital-goods',
])

const WIDE_CARD_TYPES = new Set([
  'rps',
  'dice',
  'blackjack-hand',
  'raffle',
  'poker',
  'liars-dice',
  'digital-goods',
  'stealth',
  'stealth-asset',
  'channel-update',
  'calendar-invite',
  'contact-card',
  'application',
])

export default defineComponent({
  name: 'ChatMessage',
  components: {
    ChatMessageMenu,
    ChatMessageReply,
    ChatMessageText,
    ChatMessageBlackjack,
    ChatMessageDigitalGoods,
    ChatMessageRaffle,
    ChatMessageRps,
    ChatMessageDice,
    ChatMessagePoker,
    ChatMessageLiarsDice,
    ChatMessageChannel,
    ChatMessageCalendarInvite,
    ChatMessageContactCard,
    ChatMessageBlob,
    ChatMessageVoiceNote,
    ChatMessageSystemEvent,
    ChatMessageStealth,
    ChatMessageSuffix,
    TransactionDialog,
    DeleteMessageDialog,
    ImageDialog,
    UiAvatar,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiDialog,
  },
  emits: [
    'replyClicked',
    'forwardClicked',
    'replyDivClick',
    'sendFollowUp',
    'playAgain',
    'senderClicked',
    'openReader',
    'reactClicked',
    'pinClicked',
    'editClicked',
    'recallClicked',
  ],
  data() {
    return {
      transactionDialog: false,
      deleteDialog: false,
      imageDialog: false,
      openedImage: '',
      touchStartX: 0,
      touchStartY: 0,
      touchStartTime: 0,
      touchTracking: false,
      retrying: false,
      confirmDialog: null as {
        title: string
        message: string
        okLabel: string
        okColor?: string
        onConfirm: () => void
      } | null,
    }
  },
  setup(props) {
    const { sentContactPayments } = useSentContactPayments(
      () =>
        props.message.outbound &&
        props.message.items.some(item => item.type === 'stealth'),
    )
    const chats = useChatStore()
    // A received stamp is the payer's signed transfer; it is shown as claimed until the
    // messaging wallet saw it arrive on chain (`useStampReceipt`, the same evidence a game
    // card's payout is verified by).
    const stampReceipt = useStampReceipt(() => ({
      payloadDigest: props.payloadDigest,
      stampValueWei: props.message.stampValueWei,
      stampPayments: props.message.stampPayments,
      outbound: props.message.outbound,
    }))
    const stampSettled = computed(
      () => stampReceipt.value?.status === 'received',
    )
    return {
      stampSettled,
      chats,
      applicationRenderer,
      stealthAssetCard,
      sentContactPayments,
      deleteMessage: chats.deleteMessage,
      sendDirectMessage: chats.sendMessage,
      retryOutgoing: chats.retryOutgoing,
      isWakeupCapabilitySidecar,
      getMessageItemPreview: (item: MessageItem) =>
        messageItems.previewText(item),
    }
  },
  props: {
    address: {
      type: String,
      required: true,
    },
    // A message as the chat store holds it: keyed by its payload digest.
    message: {
      type: Object as PropType<Message & { payloadDigest: string }>,
      required: true,
    },
    name: {
      type: String,
      required: true,
    },
    chatWidth: {
      type: Number,
      required: true,
    },
    /** Who sent this message, given only in a conversation with more than two people and only
     * for a message that is not ours. Without it the bubble is drawn as in a two-person chat. */
    attribution: {
      type: Object as PropType<BubbleAttribution>,
      required: false,
      default: undefined,
    },
    // Payload digest and index are not passed when nested in a reply
    payloadDigest: {
      type: String,
      required: false,
      default: () => '',
    },
    index: {
      type: Number,
      required: false,
      default: () => -1,
    },
    /** Stable parent callback: a successful retry may unmount this keyed component before its
     * awaited action returns, so a component event is no longer deliverable at that point. */
    focusAfterRetry: {
      type: Function as PropType<() => void>,
      required: false,
      default: undefined,
    },
    reactions: {
      type: Array as PropType<ReactionTally[]>,
      required: false,
      default: () => [],
    },
    editedText: {
      type: String as PropType<string | undefined>,
      required: false,
      default: undefined,
    },
    isEdited: {
      type: Boolean,
      required: false,
      default: false,
    },
    recallInfo: {
      type: Object as PropType<MessageRecall | undefined>,
      required: false,
      default: undefined,
    },
    isPinned: {
      type: Boolean,
      required: false,
      default: false,
    },
    canPin: {
      type: Boolean,
      required: false,
      default: false,
    },
    canAdminDelete: {
      type: Boolean,
      required: false,
      default: false,
    },
    systemEventAuthorized: {
      type: Boolean,
      required: false,
      default: false,
    },
    ownAddress: {
      type: String as PropType<string | null | undefined>,
      required: false,
      default: undefined,
    },
  },
  methods: {
    openSystemLineConversation() {
      const id = this.systemLineConversationId
      if (id) void openChat(this.$router, id)
    },
    /** A sent `stealth-asset` payment as its paying wallet's journal shows it (see
     * `outgoingStealthPayments`, refreshed by the outgoing tick and read again after a reload). */
    sentStealthAsset(item: {
      transfers: readonly { chainIdentifier: string; txId: string }[]
    }) {
      return sentStealthAssetDetail(
        outgoingStealthPayments.get(
          sentMessageDigest(this.message).toLowerCase(),
        ),
        item,
      )
    },
    openImage(image: string) {
      this.openedImage = image
      this.imageDialog = true
    },
    handleReplyDivClick(args: string) {
      this.$emit('replyDivClick', args)
    },
    // Relayed up to Chat.vue the same way replyClicked/replyDivClick already are -- a plugin
    // renderer (e.g. blackjack's Hit/Stand buttons) emits this to request a new message be sent
    // as this conversation's natural next turn, without needing its own parallel send pipeline
    // (stamp-prep status, error handling, disabled-while-sending -- all free-text sends already
    // get this via Chat.vue's own sendMessage, this reuses it rather than duplicating it).
    handleSendFollowUp(payload: {
      items: MessageItem[]
      stampValueWei?: bigint
      stampNetwork?: string
      settled?: (sent: boolean) => void
    }) {
      this.$emit('sendFollowUp', payload)
    },
    onTouchStart(event: TouchEvent) {
      if (event.touches.length !== 1) {
        this.touchTracking = false
        return
      }
      const touch = event.touches[0]
      this.touchStartX = touch.clientX
      this.touchStartY = touch.clientY
      this.touchStartTime = Date.now()
      this.touchTracking = true
    },
    onTouchEnd(event: TouchEvent) {
      if (!this.touchTracking || event.changedTouches.length === 0) return
      this.touchTracking = false
      const touch = event.changedTouches[0]
      const dx = touch.clientX - this.touchStartX
      const dy = touch.clientY - this.touchStartY
      const dt = Date.now() - this.touchStartTime
      if (dx >= 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && dt <= 600) {
        this.swipeRight()
      }
    },
    swipeRight() {
      this.replyClicked({
        address: this.address,
        payloadDigest: this.payloadDigest,
      })
    },
    /** Manual Retry of a failed message. It never deletes the message first: the store asks
     * the wallet whether the earlier payment is still live and re-sends the same bytes if so
     * (see `stores/chats.ts`, `sendMessage`); a new payment happens only if the earlier one can
     * no longer be delivered. */
    async resend(confirmed = false) {
      if (this.retrying) return
      // The Retry button unmounts as soon as the state changes; keep focus on this message.
      ;(
        this.$refs.suffix as { focusStatus?: () => void } | undefined
      )?.focusStatus?.()
      this.retrying = true
      try {
        if (this.recoveryFeeRequired) {
          const digest =
            this.message.delivery?.attemptDigest ?? this.payloadDigest
          if (!digest)
            throw new Error(this.$t('outgoing.recoveryFeeUnavailable'))
          const relay = getRelayClient()
          const review = await relay.directMessages.recoveryFeeReview?.({
            wallet: useMonadWallet(),
            payloadDigest: digest,
          })
          if (!review || review.chainIdentifier !== relay.chainIdentifier)
            throw new Error(this.$t('outgoing.recoveryFeeUnavailable'))
          await this.$router.push({
            path: '/send-contact',
            query: { recovery: digest, chain: review.chainIdentifier },
          })
          return
        }
        const outcome = await this.retryOutgoing({
          wallet: useMonadWallet(),
          address: this.address,
          payloadDigest: this.payloadDigest,
          confirmed,
        })
        if (outcome.state === 'needs-confirmation') {
          this.confirmDialog = {
            title: this.$t('outgoing.sendAgainTitle'),
            message:
              outcome.reason === 'recovered'
                ? this.$t('outgoing.sendAgainRecovered')
                : this.$t('outgoing.sendAgainUnverified'),
            okLabel: this.$t('outgoing.sendAgain'),
            onConfirm: () => {
              void this.resend(true)
            },
          }
        } else if (outcome.state === 'sent') {
          // The store rekeys this bubble from its optimistic id to the final payload digest.
          // Ask the stable Chat parent to take focus after this component unmounts.
          this.focusAfterRetry?.()
        } else if (outcome.state === 'failed') {
          const chain = this.stampAmountAdapter ?? getMessagingChain()
          const reasonText = chain
            ? outgoingFailureReasonText(
                outcome.reason,
                this.message.delivery?.detail,
                (key, params) => this.$t(key, params ?? {}),
                chain,
              )
            : undefined
          errorNotify(
            new Error(
              reasonText
                ? `${this.$t('chatMessage.failedToSend')} — ${reasonText}`
                : this.$t('chatMessage.failedToSend'),
            ),
          )
        } else if (outcome.state === 'busy') {
          infoNotify(this.$t('outgoing.sending'))
        }
      } catch (error) {
        errorNotify(error instanceof Error ? error : new Error(String(error)))
      } finally {
        this.retrying = false
      }
    },
    confirmDiscard() {
      const groupWrite = this.groupWriteConversationId
      const doDelete = async () => {
        if (groupWrite) {
          await this.discardGroupWrite(groupWrite)
          return
        }
        try {
          await this.deleteMessage({
            address: this.address,
            payloadDigest: this.payloadDigest,
            ...(this.message.delivery?.attemptDigest
              ? { attemptDigest: this.message.delivery.attemptDigest }
              : {}),
          })
        } catch (error) {
          console.error('Failed to discard message:', error)
          errorNotify(error instanceof Error ? error : new Error(String(error)))
        }
      }

      const message = groupWrite
        ? this.$t('outgoing.discardGroupWriteConfirmMessage')
        : this.message.status === 'error'
          ? this.$t('outgoing.discardFailedConfirmMessage')
          : this.$t('outgoing.discardConfirmMessage')

      this.confirmDialog = {
        title: this.$t('outgoing.discardConfirmTitle'),
        message,
        okLabel: this.$t('outgoing.discard'),
        okColor: 'negative',
        onConfirm: () => {
          void doDelete()
        },
      }
    },
    runConfirmDialog() {
      const pending = this.confirmDialog
      this.confirmDialog = null
      pending?.onConfirm()
    },
    /** A group write is discarded through its payment: the coin comes back only after the
     * wallet read the chain; otherwise the write is kept and the reason shown. */
    async discardGroupWrite(conversationId: string) {
      try {
        const outcome = await this.chats.discardGroupMessage(
          conversationId,
          this.payloadDigest,
        )
        if (outcome.state === 'kept') {
          const keys = {
            delivered: 'outgoing.discardKeptDelivered',
            paid: 'outgoing.discardKeptPaid',
            uncertain: 'outgoing.discardKeptUncertain',
            unavailable: 'outgoing.discardKeptUnavailable',
          } as const
          infoNotify(this.$t(keys[outcome.reason]))
        }
      } catch (error) {
        console.error('Failed to discard group message:', error)
        errorNotify(error instanceof Error ? error : new Error(String(error)))
      }
    },
    replyClicked(args: { address: string; payloadDigest: string }) {
      this.$emit('replyClicked', args)
    },
    senderClicked() {
      if (this.attribution)
        this.$emit('senderClicked', this.attribution.sender.address)
    },
    forwardClicked(args: { address: string; payloadDigest: string }) {
      this.$emit('forwardClicked', args)
    },
    effectiveItemText(rawText: string): string {
      return typeof this.editedText === 'string' ? this.editedText : rawText
    },
    isOwnReaction(pill: ReactionTally): boolean {
      const own =
        this.ownAddress ||
        (this.message.outbound ? this.message.senderAddress : '')
      if (!own) return false
      return pill.senders.some(s => sameCanonicalAddress(s, own))
    },
    emitEditClicked() {
      const current =
        typeof this.editedText === 'string'
          ? this.editedText
          : this.displayedItems.find(entry => entry.item.type === 'text')?.item
                .type === 'text'
            ? (
                this.displayedItems.find(entry => entry.item.type === 'text')!
                  .item as { text: string }
              ).text
            : ''
      this.$emit('editClicked', {
        payloadDigest: this.payloadDigest,
        text: current,
      })
    },
  },
  computed: {
    /** The group this outgoing message is a write of, when it is one. */
    soleAuthorizedSystemEvent(): GroupSystemEventItem | undefined {
      if (!this.systemEventAuthorized) return undefined
      const items = (this.message.items ?? []).filter(
        it => !isWakeupCapabilitySidecar(it),
      )
      if (items.length === 1 && items[0].type === 'group-system-event') {
        return items[0]
      }
      return undefined
    },
    recalledTombstoneText(): string {
      return this.recallInfo?.reason === 'admin-delete'
        ? this.$t('chatMessage.recalledAdminTombstone')
        : this.$t('chatMessage.recalledAuthorTombstone')
    },
    activeReactionEmojis(): string[] {
      return (this.reactions ?? [])
        .filter(pill => this.isOwnReaction(pill))
        .map(pill => pill.emoji)
    },
    canEditOwnMessage(): boolean {
      if (!this.message.outbound || this.message.status !== 'confirmed') {
        return false
      }
      const meaningful = (this.message.items ?? []).filter(
        it => !isWakeupCapabilitySidecar(it),
      )
      const hasText = meaningful.some(it => it.type === 'text')
      const onlyTextAndReply = meaningful.every(
        it => it.type === 'text' || it.type === 'reply',
      )
      return hasText && onlyTextAndReply
    },
    canDeleteForEveryone(): boolean {
      return (
        Boolean(this.message.outbound) && this.message.status === 'confirmed'
      )
    },
    groupWriteConversationId(): string | undefined {
      const id = this.message.conversationId
      return this.message.outbound &&
        this.message.groupEnvelope &&
        id &&
        this.chats.conversations?.[id]?.kind === 'group'
        ? id
        : undefined
    },
    systemLineRecord(): SystemLine | undefined {
      return conversationSystemLine(
        this.message.items ?? [],
        this.message.outbound,
        this.chats.conversations,
      )
    },
    systemLine(): string | undefined {
      const line = this.systemLineRecord
      return line ? systemLineText(line, this.$t) : undefined
    },
    systemLineConversationId(): string | undefined {
      return this.systemLineRecord?.conversationId
    },
    /** Not the last bubble of its sender's run: it sits closer to the next one. Nothing at
     * all in a two-person chat, so that markup stays as it was. */
    runAttrs(): { class?: string } {
      return this.attribution && !this.attribution.showAvatar
        ? { class: 'chat-message--in-run' }
        : {}
    },
    senderAvatar(): string {
      const sender = this.attribution?.sender
      return sender ? profileAvatar(sender.avatar, sender.address) : ''
    },
    senderLabel(): string {
      const raw = this.attribution?.sender.label ?? ''
      if (!raw || isRawEvmAddress(raw) || isShortenedRawEvmAddress(raw)) {
        return this.$t('groupChat.unnamedMember')
      }
      return raw
    },
    // The same key colour, in the same two places (ring and name), as the chat header and the
    // contact list. No key known, no colour.
    senderRingStyle(): Record<string, string> {
      const color = this.attribution?.sender.color
      return color ? { boxShadow: `0 0 0 2px ${color}` } : {}
    },
    // As text the key colour keeps its hue but is shaded until it reads on the bubble.
    senderNameStyle(): Record<string, string> {
      const color = this.attribution?.sender.color
      return color ? { color: readableKeyColor(color, isDarkTheme.value) } : {}
    },
    blackjackItem() {
      return soleHandItem(this.message.items)
    },
    /** The items as shown, each with its index in `message.items`: consecutive text items are
     * one text. When a message mixes text with interactive game/catalog cards, replies stay first
     * and text renders above the cards so explanations are read first. */
    displayedItems(): { item: MessageItem; index: number }[] {
      const items = joinConsecutiveTextItemsIndexed(this.message.items).filter(
        ({ item }) =>
          !isBlackjackPaymentNetwork(item) && !isStampOfferNetwork(item),
      )
      const bubbleTexts = items
        .filter(
          (
            entry,
          ): entry is {
            item: Extract<MessageItem, { type: 'text' }>
            index: number
          } => entry.item.type === 'text',
        )
        .map(entry => this.effectiveItemText(entry.item.text).trim())
        .filter(Boolean)
      const deduped = items.filter(({ item }) => {
        if (item.type !== 'digital-goods' || item.action !== 'error') {
          return true
        }
        const errorText = (item.message ?? '').trim()
        if (!errorText) return true
        return !bubbleTexts.some(
          text => text === errorText || text.startsWith(errorText),
        )
      })
      const hasText = deduped.some(({ item }) => item.type === 'text')
      const hasCard = deduped.some(({ item }) =>
        INTERACTIVE_CARD_TYPES.has(item.type),
      )
      if (!hasText || !hasCard) return deduped
      const replies = deduped.filter(({ item }) => item.type === 'reply')
      const textItems = deduped.filter(({ item }) => item.type === 'text')
      const rest = deduped.filter(
        ({ item }) => item.type !== 'reply' && item.type !== 'text',
      )
      return [...replies, ...textItems, ...rest]
    },
    // This message's pictures that passed vetting, by position among its image items.
    shownAttachments(): ChatImageAttachment[] {
      return shownAttachments(this.message.items)
    },
    // Indexes into `message.items` of the pictures the text shows inline.
    inlineImageItems(): Set<number> {
      const inline = inlinePositions(this.message.items, this.shownAttachments)
      const indexes = new Set<number>()
      let position = 0
      this.message.items.forEach((item, index) => {
        if (item.type !== 'blob') return
        position += 1
        if (inline.has(position)) indexes.add(index)
      })
      return indexes
    },
    waitingForChain(): boolean {
      return sendsWaitingForChain.has(this.payloadDigest)
    },
    waitingForPreviousPayment(): boolean {
      return sendsWaitingForPreviousPayment.has(this.payloadDigest)
    },
    /** Blocks this send still waits before its coin may be spent; -1 when not known. */
    waitingBlocks(): number {
      return sendsWaitingBlocks.get(this.payloadDigest) ?? -1
    },
    /** What the chain has shown of this sent message's payment, in one word; '' if unknown. */
    stealthTransactionGroups() {
      return this.message.items.flatMap((item, itemIndex) => {
        if (item.type !== 'stealth') return []
        const chain = resolveChainIdentifier(
          item.networkTag || item.chainId || '',
        )
        const transactions = stealthTransactionDetails(
          item.transactions ?? [],
        ).map(tx => ({
          ...tx,
          state:
            this.message.outbound &&
            chain?.id === getRelayClient().chainIdentifier
              ? contactPaymentState(
                  this.sentContactPayments,
                  item.ephemeralPubKey ?? '',
                  [tx.txHash],
                )
              : 'unknown',
        }))
        const recorded =
          this.message.outbound &&
          chain?.id === getRelayClient().chainIdentifier
            ? contactPaymentState(
                this.sentContactPayments,
                item.ephemeralPubKey ?? '',
                transactions.map(tx => tx.txHash),
              )
            : 'unknown'
        // No record of it here (another device of the account sent it): what the chain shows
        // of its transfers, as a payment in a chat sent from another device reads.
        const digest = (
          this.message.delivery?.attemptDigest ?? this.message.payloadDigest
        )?.toLowerCase()
        // What the paying wallet's journal (or, from another device, the chain and the
        // account's notes) shows of it: its breakdown, with the network fee History shows.
        const sent =
          this.message.outbound && chain && digest !== undefined
            ? sentStealthAssetDetail(outgoingStealthPayments.get(digest), {
                transfers: transactions.map(tx => ({
                  chainIdentifier: chain.id,
                  txId: tx.txHash,
                })),
              })
            : undefined
        const state =
          recorded === 'unknown' && sent !== undefined ? sent.state : recorded
        return [
          {
            itemIndex,
            ephemeralPubKey: item.ephemeralPubKey,
            chainIdentifier: chain?.id,
            unit: chain?.unit,
            state,
            payment: sent?.payment,
            transactions,
          },
        ]
      })
    },
    recoveryFeeRequired(): boolean {
      return (
        this.message.outbound &&
        ((this.message.status !== 'confirmed' &&
          this.message.delivery?.failureReason ===
            'stamp-recovery-fee-required') ||
          outgoingRecoveryFeeReviews.has(
            this.message.delivery?.attemptDigest ?? this.payloadDigest,
          ))
      )
    },
    paymentSummary(): string {
      if (!this.message.outbound) return ''
      return (
        outgoingPaymentSummaries.get(
          this.message.delivery?.attemptDigest ?? this.payloadDigest,
        ) ?? ''
      )
    },
    paymentState(): string {
      const delivery = this.message.delivery
      if (delivery?.attemptDigest === undefined)
        return delivery?.failureReason === 'unreachable'
          ? 'unreachable'
          : 'queued'
      return delivery.live === true ? 'live' : 'checking'
    },
    bubbleSize() {
      // Default chatbubble size; assume small screen
      let base = 9
      let textLen = 50
      // Reduce base chatbubble size as chat width increases
      if (this.chatWidth > 720 && this.chatWidth <= 1080) {
        base = 6
      } else if (this.chatWidth > 1080 && this.chatWidth <= 1440) {
        base = 4
        textLen = 70
      } else if (this.chatWidth > 1440) {
        base = 3
        textLen = 70
      }
      // Was two more hand-written per-type checks (text-length-or-image, else reply) before the
      // renderer registry existed -- `some()` over every item preserves the exact original
      // precedence (large always wins over small, never nets out to a no-op when a message somehow
      // has both).
      const wantsLarge = this.message.items.some(item =>
        getMessageItemRenderer(item.type)?.wantsLargeBubble?.(item, {
          textLen,
        }),
      )
      const wantsSmall = this.message.items.some(item =>
        getMessageItemRenderer(item.type)?.wantsSmallBubble?.(item),
      )
      if (wantsLarge) {
        base += 1
      } else if (wantsSmall) {
        base -= 1
      }
      return String(base)
    },
    hasWideCard(): boolean {
      return (this.message.items ?? []).some(
        item =>
          WIDE_CARD_TYPES.has(item.type) && !isWakeupCapabilitySidecar(item),
      )
    },
    bubbleColStyle(): Record<string, string> {
      const cols = Math.min(12, Math.max(1, Number(this.bubbleSize) || 9))
      const maxWidth = `${(cols / 12) * 100}%`
      if (this.hasWideCard) {
        return { width: maxWidth, maxWidth }
      }
      return { maxWidth }
    },
    shortTimestamp() {
      const timestamp = this.message.serverTime
      if (
        timestamp === undefined ||
        timestamp === null ||
        !Number.isFinite(timestamp)
      )
        return ''
      return moment(timestamp).calendar(null, {
        sameDay: 'HH:mm:ss',
        nextDay: '[Tomorrow] HH:mm:ss',
        nextWeek: '[Next] ddd',
        lastDay: '[Yest.] HH:mm',
        lastWeek: 'ddd HH:mm',
        sameElse: 'DD/MM/YYYY',
      })
    },
    usesInlineFooter(): boolean {
      return ['confirmed', 'pending', 'payment-pending', 'error'].includes(
        this.message.status,
      )
    },
    stampDatetime(): string {
      const timestamp = this.message.serverTime
      if (timestamp === undefined || timestamp === null) return ''
      const parsed = new Date(timestamp)
      return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString()
    },
    messageStampNetwork(): string | undefined {
      return (
        this.message.stampNetwork ??
        this.message.stampPayments?.find(payment => payment.network)?.network
      )
    },
    offerNetwork(): string | undefined {
      return stampOfferNetwork(this.message.items, [
        this.message.stampNetwork,
        ...(this.message.stampPayments ?? []).map(payment => payment.network),
      ])
    },
    escrowNetwork(): string | undefined {
      return stampOfferNetwork(this.message.items)
    },
    stampAmountAdapter() {
      return this.messageStampNetwork
        ? registryAmountAdapter(this.messageStampNetwork)
        : getMessagingChain()
    },
    stampAmount() {
      if (this.message.stampValueWei === 0n && !this.messageStampNetwork)
        return ''
      if (this.message.stampValueWei !== undefined) {
        if (!this.stampAmountAdapter) return ''
        const amount = formatDisplayAmount(
          this.stampAmountAdapter,
          this.message.stampValueWei,
        )
        // Refused before its stamp was paid, with no earlier attempt that may have paid it:
        // the amount is not shown as if it had been.
        if (
          this.message.outbound &&
          this.message.status === 'error' &&
          this.message.stampValueWei > 0n &&
          failedBeforePayment(this.message.delivery)
        )
          return this.$t('outgoing.amountNotPaid', { amount })
        return !this.message.outbound &&
          this.message.stampValueWei > 0n &&
          !this.stampSettled
          ? `${amount} (${this.$t('chatMessageStealth.claimedAmount')})`
          : amount
      }
      const groupPayment = this.groupWritePaymentAmount
      if (groupPayment) {
        const amount = formatDisplayAmount(...groupPayment)
        // Another device's payment funded the write, and this device's landed too.
        return this.message.groupWritePayment?.fundedElsewhere
          ? this.$t('outgoing.amountPaidTwice', { amount })
          : amount
      }
      // Lotus-origin stamps are the only ones carried as outpoints. A message with neither
      // (a group message, a received one whose payment this device does not hold, a note to
      // self) shows no amount rather than a zero in some default network's unit.
      if (!this.message.outpoints?.length) return ''
      const amount = stampPrice(this.message.outpoints)
      return Number(amount / 1000000).toFixed(2) + ' XPI'
    },
    /** Every digit of the stamp, shown on hover; the bubble shows the shortened amount. */
    stampAmountExact(): string {
      if (this.message.stampValueWei === 0n && !this.messageStampNetwork)
        return ''
      if (this.message.stampValueWei !== undefined)
        return this.stampAmountAdapter
          ? formatRawAmount(this.stampAmountAdapter, this.message.stampValueWei)
          : ''
      const groupPayment = this.groupWritePaymentAmount
      return groupPayment ? formatRawAmount(...groupPayment) : ''
    },
    backingStampPayments() {
      if (this.message.stampPayments?.length) return this.message.stampPayments
      return (
        stampPaymentsFromGroupWritePayment(this.message.groupWritePayment) ?? []
      )
    },
    /** What this device's own group write pays its hosting relay, in the unit of the network
     * the payment names; undefined when there is no such payment, it was released (nothing was
     * paid), another device's payment funded the write and this one is not shown spent, or its
     * network is unknown here. */
    groupWritePaymentAmount():
      | [NonNullable<ReturnType<typeof registryAmountAdapter>>, bigint]
      | undefined {
      const payment = this.message.groupWritePayment
      if (
        !payment ||
        payment.released ||
        payment.releasing ||
        (payment.fundedElsewhere && !payment.spent)
      )
        return undefined
      const chain = registryAmountAdapter(payment.network)
      if (!chain) return undefined
      try {
        return [chain, BigInt(payment.amountWei)]
      } catch {
        return undefined
      }
    },
    // Named hooks into `--q-message-color-sent`/`--q-message-color` (app.scss's own header on
    // these classes explains the currentColor mechanism) -- was hardcoded to fixed legacy UI palette
    // swatches ('deep-purple'/'blue-grey-8') that never actually reflected this app's own brand
    // colors, and couldn't be tuned per light/dark mode independently of those swatches.
    bgColor() {
      return this.message.outbound ? 'message-sent' : 'message-received'
    },
    // Sent bubbles are always a bold, filled brand color in both light and dark mode, so their
    // text is always white; received bubbles are a neutral surface that itself flips with the
    // mode, so their text follows suit.
    textColor() {
      return this.message.outbound
        ? 'message-sent-text'
        : 'message-received-text'
    },
  },
})
</script>

<style scoped>
.q-message {
  margin-bottom: 8px;
}
.q-message-container {
  display: flex;
  align-items: flex-end;
  flex-wrap: nowrap;
}
.q-message-container--sent {
  flex-direction: row-reverse;
}
.chat-bubble-col {
  flex: 0 1 auto;
  width: fit-content;
  max-width: 100%;
  min-width: 0;
}
.q-message-text {
  word-break: break-word;
  padding: 8px 12px;
  line-height: 1.35;
  position: relative;
}
.q-message-text--sent {
  background: var(--q-message-color-sent);
  color: var(--q-message-text-sent);
}
.q-message-text--received {
  background: var(--q-message-color);
  color: var(--q-message-text-received);
}
.q-message-text-content--sent {
  color: var(--q-message-text-sent);
}
.q-message-text-content--received {
  color: var(--q-message-text-received);
}
.chat-system-line-link {
  font: inherit;
  color: var(--q-primary);
  background: none;
  border: 0;
  padding: 4px 8px;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.chat-system-line-link:focus-visible {
  outline: 2px solid var(--q-primary);
  outline-offset: 2px;
}
.chat-message-recalled {
  opacity: 0.72;
  font-size: 0.92em;
}
.chat-message-edited-badge {
  opacity: 0.7;
  font-size: 0.75rem;
  margin-top: 2px;
}
.chat-interactive-card--spaced {
  margin-top: 10px;
}
.chat-reaction-pills {
  flex-wrap: wrap;
}
.chat-reaction-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba(128, 128, 128, 0.25);
  background: var(--q-message-color, rgba(128, 128, 128, 0.1));
  color: var(--q-message-text-received, inherit);
  font-size: 12px;
  line-height: 1.3;
  cursor: pointer;
  transition:
    background-color 0.12s ease,
    border-color 0.12s ease;
}
.chat-reaction-pill:hover {
  border-color: var(--q-primary);
}
.chat-reaction-pill--active {
  border-color: var(--q-primary);
  background: rgba(25, 118, 210, 0.14);
  font-weight: 600;
}
</style>
