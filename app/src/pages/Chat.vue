<template>
  <div class="chat-container column full-height overflow-hidden">
    <UiPageContainer class="col full-height overflow-hidden">
      <!-- Banners sit inside the page container, which the layout pads below its fixed
      header: outside it they were drawn under the header and hidden on a phone. -->
      <div class="chat-banners">
        <notification-permission-offer-banner :ready="notificationOfferReady" />
        <UiBanner
          v-if="
            conversation?.kind === 'group' &&
            conversation.membershipStatus === 'invited'
          "
          class="q-pa-md"
          data-testid="group-invite-banner"
        >
          {{ $t('groupChat.inviteBannerTitle', { name: conversation.name }) }}
          <div class="text-caption">
            {{
              $t('groupChat.inviteBannerSubtitle', {
                epoch: conversation.groupState?.epoch ?? 0,
                relay:
                  conversation.groupState?.homeRelay ??
                  conversation.groupRelayUrl,
              })
            }}
          </div>
          <template #action>
            <UiButton
              color="primary"
              :label="$t('groupChat.acceptInviteBtn')"
              data-testid="accept-group-invite"
              @click="decideGroupInvite(true)"
            />
            <UiButton
              flat
              :label="$t('groupChat.declineInviteBtn')"
              data-testid="decline-group-invite"
              @click="decideGroupInvite(false)"
            />
          </template>
        </UiBanner>
        <UiBanner
          v-if="
            conversation?.kind === 'group' &&
            conversation.membershipStatus === 'removed'
          "
          class="q-pa-sm"
          data-testid="group-removed-banner"
          role="status"
        >
          {{ $t('groupChat.removedBanner') }}
        </UiBanner>
        <UiBanner
          v-if="
            conversation?.kind === 'group' &&
            conversation.membershipStatus === 'joined' &&
            (conversation.groupState?.syncFailed ||
              conversation.groupState?.pendingEpoch)
          "
          class="q-pa-sm"
          data-testid="group-sync-failure"
          role="status"
        >
          {{
            conversation.groupState?.pendingEpoch
              ? $t('groupChat.epochPending')
              : $t('groupChat.syncFailed')
          }}
          <template #action
            ><UiButton
              flat
              :label="$t('groupChat.retryUpdates')"
              data-testid="retry-group-updates"
              @click="retryGroupUpdates"
          /></template>
        </UiBanner>
        <UiBanner
          v-if="
            conversation?.kind === 'group' &&
            conversation.membershipStatus === 'joined' &&
            conversation.groupState?.supersededMemberChange
          "
          class="q-pa-sm"
          data-testid="group-member-change-superseded"
          role="alert"
        >
          {{
            $t(
              conversation.groupState.supersededMemberChange.action ===
                'add-member'
                ? 'groupChat.memberAddSuperseded'
                : 'groupChat.memberRemoveSuperseded',
              {
                member: shortAddress(
                  conversation.groupState.supersededMemberChange.address,
                ),
              },
            )
          }}
          <template #action
            ><UiButton
              flat
              :label="$t('groupChat.retryMemberChange')"
              data-testid="retry-group-member-change"
              @click="retrySupersededMemberChange" /><UiButton
              flat
              :label="$t('groupChat.dismissMemberChange')"
              data-testid="dismiss-group-member-change"
              @click="dismissSupersededMemberChange"
          /></template>
        </UiBanner>
        <UiBanner
          v-if="showPendingJoinRequestsBanner"
          class="chat-join-requests-banner q-pa-sm"
          data-testid="group-join-requests-banner"
          role="status"
        >
          <div class="chat-join-requests-banner__content">
            <div class="chat-join-requests-banner__header">
              <span class="text-caption text-weight-medium">
                {{
                  pendingJoinRequestCount === 1
                    ? $t('groupChat.pendingJoinRequestBannerSingle')
                    : $t('groupChat.pendingJoinRequestBannerMultiple', {
                        count: pendingJoinRequestCount,
                      })
                }}
              </span>
              <div class="chat-join-requests-banner__header-controls">
                <label class="chat-join-fund-inline">
                  <span class="text-caption chat-join-fund-inline__label">
                    {{ $t('groupChat.starterCoinsInlineLabel') }}
                  </span>
                  <input
                    v-model="inlineJoinFundInput"
                    type="text"
                    inputmode="decimal"
                    class="chat-join-fund-inline__input"
                    :aria-label="$t('groupChat.starterCoinsLabel')"
                    data-testid="chat-join-fund-input"
                    @change="persistInlineJoinFundAmount"
                  />
                  <span class="text-caption chat-join-fund-inline__unit">
                    {{ lotusUnit }}
                  </span>
                </label>
                <UiButton
                  flat
                  dense
                  no-caps
                  size="sm"
                  class="chat-join-requests-banner__review"
                  :label="$t('groupChat.reviewJoinRequestsBtn')"
                  data-testid="review-group-join-requests"
                  @click="openGroupInfo"
                />
              </div>
            </div>
            <div
              class="chat-join-requests-list"
              data-testid="chat-join-requests-list"
            >
              <div
                v-for="req in visiblePendingJoinRequests"
                :key="req.requestId"
                class="chat-join-request-row"
                data-testid="chat-join-request-row"
              >
                <div class="chat-join-request-identity">
                  <span
                    v-if="formatJoinRequestName(req.identityPubKey)"
                    class="text-caption text-weight-medium chat-join-request-name"
                    data-testid="chat-join-request-name"
                  >
                    {{ formatJoinRequestName(req.identityPubKey) }}
                  </span>
                  <span
                    class="font-mono text-caption chat-join-request-address"
                    data-testid="chat-join-request-address"
                  >
                    {{ formatJoinRequestAddress(req.identityPubKey) }}
                  </span>
                </div>
                <div class="chat-join-request-actions">
                  <UiButton
                    v-if="effectiveInlineJoinFundAtoms > 0n"
                    unelevated
                    dense
                    no-caps
                    size="sm"
                    color="primary"
                    class="chat-join-request-action-btn"
                    :disable="Boolean(joinRequestBusyIds[req.requestId])"
                    :loading="Boolean(joinRequestBusyIds[req.requestId])"
                    :label="inlineApproveAndFundLabel"
                    data-testid="chat-approve-and-fund-join-request"
                    @click="
                      approveGroupJoinRequestInline(
                        req,
                        effectiveInlineJoinFundAtoms,
                      )
                    "
                  />
                  <UiButton
                    :unelevated="effectiveInlineJoinFundAtoms === 0n"
                    :flat="effectiveInlineJoinFundAtoms > 0n"
                    dense
                    no-caps
                    size="sm"
                    color="primary"
                    class="chat-join-request-action-btn"
                    :disable="Boolean(joinRequestBusyIds[req.requestId])"
                    :loading="Boolean(joinRequestBusyIds[req.requestId])"
                    :label="$t('groupChat.approveJoinRequestBtn')"
                    data-testid="chat-approve-join-request"
                    @click="approveGroupJoinRequestInline(req)"
                  />
                  <UiButton
                    flat
                    dense
                    no-caps
                    size="sm"
                    color="negative"
                    class="chat-join-request-action-btn"
                    :disable="Boolean(joinRequestBusyIds[req.requestId])"
                    :label="$t('groupChat.declineJoinRequestBtn')"
                    data-testid="chat-decline-join-request"
                    @click="declineGroupJoinRequestInline(req.requestId)"
                  />
                </div>
              </div>
              <div
                v-if="hiddenPendingJoinRequestCount > 0"
                class="text-caption chat-join-requests-more"
                data-testid="chat-join-requests-more"
              >
                {{
                  $t('groupChat.pendingJoinRequestMore', {
                    count: hiddenPendingJoinRequestCount,
                  })
                }}
              </div>
            </div>
          </div>
        </UiBanner>
        <UiBanner
          v-for="request in participantRequests"
          :key="request.senderAddress"
          data-testid="participant-request-banner"
          class="q-pa-sm"
        >
          {{
            $t('groupChat.participantRequest', {
              address: shortAddress(request.senderAddress),
            })
          }}
          <template #action>
            <UiButton
              flat
              :label="$t('groupChat.viewDirect')"
              data-testid="participant-request-view"
              @click="viewParticipantRequest(request.senderConversationId)"
            />
            <UiButton
              flat
              :label="$t('groupChat.createGroupBtn')"
              data-testid="participant-request-group"
              @click="createGroupFromRequest(request.senderAddress)"
            />
            <UiButton
              flat
              :label="$t('groupChat.dismissRequest')"
              data-testid="participant-request-dismiss"
              @click="dismissParticipantRequest(request.senderAddress)"
            />
          </template>
        </UiBanner>
        <!-- Screener Triage Banner for Inbound Paid-Stranger Requests -->
        <div
          v-if="isScreenerThread"
          class="screener-triage-banner q-px-md q-py-sm row wrap items-center justify-between"
          data-test="screener-triage-banner"
          data-testid="screener-triage-banner"
        >
          <div class="screener-triage-banner__title row items-center col">
            <span
              class="text-caption text-weight-medium"
              data-test="screener-stamp-summary"
            >
              {{
                $t('chatList.screenerBannerTitle', {
                  value: screenerStampSummary.combinedDisplay,
                })
              }}
            </span>
          </div>
          <div
            class="screener-triage-banner__actions row wrap items-center q-gutter-xs col-auto"
          >
            <UiButton
              dense
              unelevated
              no-caps
              size="sm"
              color="positive"
              :label="$t('chatList.screenerApprove')"
              data-test="screener-approve"
              data-testid="screener-approve"
              @click="approveScreenerThread"
            />
            <UiButton
              dense
              outline
              no-caps
              size="sm"
              color="primary"
              :label="$t('chatList.screenerReplyOnce')"
              data-test="screener-reply"
              data-testid="screener-reply"
              @click="replyOnceScreenerThread"
            />
            <UiButton
              dense
              flat
              no-caps
              size="sm"
              color="negative"
              :label="$t('chatList.screenerDismissKeepStamp')"
              data-test="screener-dismiss"
              data-testid="screener-dismiss"
              @click="dismissScreenerThread"
            />
          </div>
        </div>
        <!-- Collapsible Pinned Message Banner -->
        <div
          v-if="activePinnedDigest"
          class="chat-pinned-banner q-px-md q-py-xs row items-center no-wrap q-gutter-x-xs"
          data-testid="chat-pinned-banner"
        >
          <UiIcon :name="pushPinIcon" size="16px" color="primary" />
          <template v-if="!pinnedBannerCollapsed">
            <button
              type="button"
              class="chat-pinned-banner__jump col text-left"
              data-testid="chat-pinned-banner-jump"
              @click="scrollToPinnedMessage"
            >
              <div class="text-caption text-weight-bold text-primary">
                {{
                  visiblePinnedDigests.length > 1
                    ? $t('chat.pinnedMessagesCount', {
                        index: effectivePinnedIndex + 1,
                        total: visiblePinnedDigests.length,
                      })
                    : $t('chat.pinnedMessageLabel')
                }}
              </div>
              <div
                class="text-caption ellipsis"
                data-testid="chat-pinned-banner-preview"
              >
                {{ activePinnedPreview }}
              </div>
            </button>
            <UiButton
              v-if="visiblePinnedDigests.length > 1"
              flat
              dense
              round
              size="sm"
              icon="expand_more"
              data-testid="chat-pinned-banner-next"
              :aria-label="$t('chat.nextPinnedMessage')"
              @click="cyclePinnedBanner"
            />
            <UiButton
              v-if="canPinInCurrentChat"
              flat
              dense
              round
              size="sm"
              :icon="pushPinIcon"
              data-testid="chat-pinned-banner-unpin"
              :aria-label="$t('chat.unpinMessage')"
              @click="
                handlePinAction({
                  payloadDigest: activePinnedDigest,
                  action: 'unpin',
                })
              "
            />
            <UiButton
              flat
              dense
              round
              size="sm"
              icon="close"
              data-testid="chat-pinned-banner-collapse"
              :aria-label="$t('chat.collapsePinnedBanner')"
              @click="pinnedBannerCollapsed = true"
            />
          </template>
          <template v-else>
            <button
              type="button"
              class="chat-pinned-banner__jump col text-left text-caption text-primary"
              data-testid="chat-pinned-banner-expand"
              @click="pinnedBannerCollapsed = false"
            >
              {{ $t('chat.expandPinnedBanner') }}
            </button>
          </template>
        </div>
      </div>
      <email-thread-view
        v-if="isEmailThread"
        ref="emailThreadView"
        :key="conversation?.id"
        :conversation="conversation"
        :messages="messages"
        :sending="sendingMessage"
        :stamp-status="stampPreparationStatus"
        :recipient-address="recipientAddress"
        v-model:stamp-amount="stampAmount"
        :minimum-stamp-wei="minimumStampWei"
        :default-stamp-wei="effectiveDefaultStampWei"
        :available-balance-wei="availableBalanceWei"
        :stamp-basis-note="defaultStampBasisNote"
        :default-stamp-mode="isDefaultStampMode"
        :stamp-unavailable="stampUnavailable"
        @resetStampDefault="resetStampDefault"
        @sendReply="sendEmailReply"
        @navigateThread="navigateEmailThread"
        @archiveThread="archiveCurrentThread"
      />
      <article-reader-pane
        v-else-if="activeReaderArticle"
        :article="activeReaderArticle"
        @close="closeArticleReader"
      />
      <UiPage v-else class="chat-page-background column no-wrap">
        <div class="col relative-position">
          <!-- A conversation keeps its own place (its newest message, or its history anchor):
          Back and Forward do not restore this scroll (utils/scroll-memory). -->
          <UiScrollArea
            ref="chatScroll"
            @scroll="scrollHandler"
            class="q-px-none absolute full-width full-height column"
            data-scroll-restore="off"
          >
            <!-- Clearance tracks the overlay height so a wrapped banner cannot cover the
            oldest bubble. q-py-md is the gap when the overlay is empty. -->
            <div
              ref="messageListEl"
              class="chat-message-list row q-px-lg q-py-md"
              :style="bannerClearanceStyle"
            >
              <!-- A bubble can grow after it arrived (a blackjack hand renders its result a
              moment later); a view that was following the newest message stays on it. -->
              <template
                v-for="(msg, index) in chunkedMessages"
                :key="msg.payloadDigest"
              >
                <chat-message-component
                  :index="index"
                  :message="msg"
                  :address="recipientAddress"
                  :name="messageSenderName(msg, index)"
                  :attribution="attributions[index]"
                  :chat-width="chatWidth"
                  :payload-digest="msg.payloadDigest"
                  :style="messageScrollMarginStyle"
                  :ref="msg.payloadDigest"
                  :focus-after-retry="focusComposerAfterRetry"
                  :reactions="messageReactions(msg.payloadDigest)"
                  :edited-text="messageEditedText(msg.payloadDigest)"
                  :is-edited="isMessageEdited(msg.payloadDigest)"
                  :recall-info="messageRecallInfo(msg.payloadDigest)"
                  :is-pinned="isMessagePinned(msg.payloadDigest)"
                  :can-pin="canPinInCurrentChat"
                  :can-admin-delete="canAdminDeleteInCurrentChat"
                  :system-event-authorized="
                    isSystemEventAuthorized(msg.payloadDigest)
                  "
                  :own-address="ownAddress"
                  @replyClicked="({ payloadDigest }) => setReply(payloadDigest)"
                  @forwardClicked="handleForwardClicked"
                  @replyDivClick="scrollToMessage"
                  @sendFollowUp="sendFollowUpItems"
                  @openReader="openArticleReader"
                  @playAgain="blackjackDialog = true"
                  @senderClicked="openSenderProfile"
                  @reactClicked="handleReactionAction"
                  @pinClicked="handlePinAction"
                  @editClicked="startMessageEdit"
                  @recallClicked="handleRecallAction"
                />
              </template>
            </div>
          </UiScrollArea>
          <!-- Overlaying the bounded viewport keeps banner changes from resizing the scroll box. -->
          <div
            ref="bannerOverlayEl"
            class="chat-banner-overlay absolute-top full-width no-pointer-events"
            :class="{ 'shadow-2': bannerClearance > 0 }"
          >
            <chat-banner-stack :stamp-status="stampPreparationStatus" />
          </div>
          <div
            v-if="detachedActiveCallController"
            class="chat-floating-webrtc-call"
            data-testid="chat-floating-webrtc-call"
          >
            <chat-message-web-rtc-call
              :controller="detachedActiveCallController"
              :address="detachedActiveCallController.getRemotePeerId()"
              :cleanup-on-unmount="false"
              @sendFollowUp="sendDetachedCallFollowUp"
            />
          </div>
        </div>
        <UiPageSticky
          position="bottom-right"
          :offset="[-18, -18]"
          v-show="!bottom"
        >
          <UiButton
            round
            size="md"
            icon="arrow_downward"
            :aria-label="$t('a11y.scrollToLatest')"
            @mousedown.prevent="buttonScrollBottom"
            @click="onScrollBottomClick"
            color="accent"
          />
        </UiPageSticky>
        <UiInnerLoading
          :showing="!!scrollDigest"
          size="md"
          label="Loading more messages..."
        />
      </UiPage>
    </UiPageContainer>
    <UiFooter
      v-if="
        !isEmailThread &&
        !activeReaderArticle &&
        (conversation?.kind !== 'group' ||
          conversation.membershipStatus === 'joined')
      "
      bordered
      :height-hint="64"
      class="chat-footer chat-input-bar"
    >
      <div v-if="!!replyDigest" class="q-px-md q-pt-sm" ref="replyBox">
        <!-- Reply box -->
        <div class="row justify-end">
          <div class="col-auto">
            <UiButton
              dense
              flat
              color="accent"
              icon="close"
              :aria-label="$t('a11y.cancelReply')"
              @click="setReply(null)"
            />
          </div>
        </div>
        <div class="row q-px-sm q-pt-sm">
          <div class="col-12">
            <chat-message-reply :payload-digest="replyDigest" />
          </div>
        </div>
      </div>
      <!-- Others have posted into this conversation, but what is sent from here still goes to
      its one peer. Say so, so a reply is not taken for a message to everyone. -->
      <div
        v-if="isGroup && conversation?.kind !== 'group'"
        class="q-px-md q-pt-xs text-caption chat-group-recipient"
        data-testid="chat-group-recipient"
        role="note"
      >
        <UiIcon name="info" size="14px" class="q-mr-xs" />{{
          recipientIsSelf
            ? $t('chat.groupRecipientNoticeSelf')
            : $t('chat.groupRecipientNotice', { name: recipientName })
        }}
      </div>
      <!-- Inline expandable composer/action sheet (replaces modal dialogs) -->
      <div
        v-if="
          blackjackDialog ||
          rpsDialog ||
          articleDialog ||
          invoiceDialog ||
          swapDialog ||
          (forwardDialogOpen && messageToForward)
        "
        class="chat-inline-sheet q-pa-sm"
        data-testid="chat-inline-sheet"
      >
        <UiCard
          v-if="blackjackDialog"
          data-testid="blackjack-dialog"
          class="chat-inline-sheet-card"
        >
          <blackjack-challenge-form
            :busy="sendingMessage || blackjackPreparing"
            @submit="sendBlackjackChallenge"
            @cancel="cancelBlackjackPreparation"
          />
        </UiCard>
        <UiCard
          v-if="rpsDialog"
          data-testid="rps-dialog"
          class="chat-inline-sheet-card"
        >
          <rps-challenge-form
            :busy="sendingMessage"
            @submit="sendRpsChallenge"
            @cancel="rpsDialog = false"
          />
        </UiCard>
        <article-compose-form
          v-if="articleDialog"
          :initial-author-name="getProfile.profile?.name || ''"
          @send="sendArticle"
          @cancel="articleDialog = false"
        />
        <UiCard
          v-if="invoiceDialog"
          data-testid="invoice-dialog"
          class="chat-inline-sheet-card"
        >
          <invoice-compose-form
            :payee-identity="ownAddress ?? ''"
            :receive-address="stampReceiveAddress || ownAddress || ''"
            :chain-key="activeChainKey"
            :network-id="activeNetworkId"
            :native-symbol="activeNativeSymbol"
            :native-decimals="activeNativeDecimals"
            :busy="sendingMessage"
            @submit="sendInvoice"
            @cancel="invoiceDialog = false"
          />
        </UiCard>
        <offer-swap-dialog
          v-if="swapDialog"
          :contact="contact"
          :address="recipientAddress"
          :conversation-id="conversation?.id || ''"
          :conversation-name="conversation?.name || conversation?.topic || ''"
          :stamp-value="swapStampValue"
          :stamp-unavailable="stampUnavailable"
          @close="swapDialog = false"
        />
        <forward-message-dialog
          v-if="forwardDialogOpen && messageToForward"
          :message="messageToForward"
          @forward="handleForwardToContact"
          @close="forwardDialogOpen = false"
        />
      </div>
      <!-- Message box -->
      <div
        v-if="zeroBalanceFreeStampHint"
        class="row items-center justify-center q-gutter-xs text-caption text-center q-px-md q-py-xs"
        role="note"
        data-test="zero-balance-free-stamp-hint"
      >
        <span>{{ $t('chat.zeroBalanceFreeStampHint') }}</span>
        <UiButton
          flat
          dense
          no-caps
          size="sm"
          color="primary"
          to="/wallet"
          :label="$t('chat.receiveFundsAction')"
          data-test="zero-balance-receive-btn"
        />
      </div>
      <chat-input
        :group-mode="conversation?.kind === 'group'"
        :group-write-price="groupWritePriceLabel"
        :editing-message="editingMessage"
        @giveLotusClicked="$emit('giveLotusClicked')"
        @blackjackClicked="openBlackjackDialog"
        @mentalPokerClicked="sendMentalPokerChallenge"
        @diceClicked="sendDiceChallenge"
        @rpsClicked="openRpsDialog"
        @articleClicked="openArticleDialog"
        @invoiceClicked="openInvoiceDialog"
        @sendStealthClicked="openStealthDialog"
        @swapClicked="openSwapDialog"
        @webrtcCallClicked="sendWebRtcCallInvite"
        ref="chatInput"
        v-model:message="message"
        v-model:attachments="attachments"
        v-model:stamp-amount="stampAmount"
        :stamp-chain="activeStampChain"
        :minimum-stamp-wei="minimumStampWei"
        :default-stamp-wei="effectiveDefaultStampWei"
        :suggested-stamp-wei="suggestedStampWei"
        :last-peer-stamp-wei="lastPeerStampWei"
        :suggested-increase="isSuggestedIncrease"
        :stamp-basis-note="defaultStampBasisNote"
        :default-stamp-mode="isDefaultStampMode"
        :stamp-unavailable="stampUnavailable"
        :stamp-unavailable-pending="isStampUnavailablePending"
        @resetStampDefault="resetStampDefault"
        @sendMessage="sendMessage"
        @sendFollowUp="sendFollowUpItems"
        @submitEdit="submitMessageEdit"
        @cancelEdit="cancelMessageEdit"
      />
    </UiFooter>
    <UiDialog
      :open="stealthDialog"
      :title="$t('sendStealthDialog.sendStealthTo')"
      size="md"
      hide-header
      :dismissible="!sendingMessage"
      content-class="send-stealth-modal"
      @update:open="onStealthDialogOpenChange"
    >
      <send-stealth-dialog
        v-if="stealthDialog"
        :contact="contact"
        :address="recipientAddress"
        :busy="sendingMessage"
        :options="stealthAssets"
        :quote="stealthQuote"
        :load-available="loadStealthAvailable"
        @review="reviewStealthPayment"
        @send="sendStealthPayment"
        @cancel="stealthDialog = false"
      />
    </UiDialog>
  </div>
</template>

<script lang="ts">
import { computed, defineComponent, ref, onUnmounted, markRaw } from 'vue'
import { useTabCoordinatorStore } from '../stores/tab-coordinator'
import NotificationPermissionOfferBanner from '../components/chat/NotificationPermissionOfferBanner.vue'
import { accountStatus } from '../accounts/session'
import { messagingState } from '../utils/messaging-state'
import { useSafeOracleStore } from '../stores/oracle'

import ChatMessageComponent from '../components/chat/messages/ChatMessage.vue'
import EmailThreadView, {
  type EmailReply,
} from '../components/chat/email/EmailThreadView.vue'
import ChatBannerStack from '../components/chat/ChatBannerStack.vue'
import ChatInput, {
  type EditingMessageTarget,
} from '../components/chat/ChatInput.vue'
import { projectConversationActions } from '../utils/conversation-actions'
import { messageItems } from '../utils/message-items'
import BlackjackChallengeForm from '../components/chat/BlackjackChallengeForm.vue'
import RpsChallengeForm from '../components/chat/RpsChallengeForm.vue'
import ArticleReaderPane from '../components/chat/ArticleReaderPane.vue'
import ArticleComposeForm from '../components/chat/ArticleComposeForm.vue'
import InvoiceComposeForm from '../components/chat/InvoiceComposeForm.vue'
import SendStealthDialog from '../components/dialogs/SendStealthDialog.vue'
import { configuredStealthAssets } from '../stealth-payments/configured-assets'
import { relayServesWalletRoute } from '../accounts/relay-wallet-route'
import { loadMonadChainConfigFromEnv } from '@frank/wallet/chain/evm-chain'
import {
  reviewStealthPayment,
  sendReviewedStealthPayment,
  type CapturedStealthReview,
} from '../stealth-payments/review-payment'
import { stealthAvailableBalance } from '../stealth-payments/available'
import {
  notSentFailureMessage,
  refusedForPendingSend,
  sendFailureKey,
  StealthPaymentNotSentError,
} from '../stealth-payments/failure'
import {
  sameStealthRequest,
  type StealthAssetOption,
  type StealthDialogQuoteState,
  type StealthDialogRequest,
  type ReviewedStealthDialogIntent,
} from '../stealth-payments/options'

import OfferSwapDialog from '../components/dialogs/OfferSwapDialog.vue'
import ForwardMessageDialog from '../components/dialogs/ForwardMessageDialog.vue'
import ChatMessageReply from '../components/chat/messages/ChatMessageReply.vue'
import { openChat, openContactProfile } from '../utils/routes'
import {
  attributeMessages,
  conversationSenders,
  isGroupConversation,
  senderOf,
  type BubbleAttribution,
  type SenderIdentity,
} from '../utils/chat-attribution'
import { isSilentActionOnlyMessage } from '../utils/conversation-actions'
import {
  isRawEvmAddress,
  isShortenedRawEvmAddress,
  profilePubKey,
  shortDisplayAddress,
} from '../utils/short-address'
import { PAYMENT_FLOOR_INJECTION } from '../utils/game-stakes'
import { withStampOfferNetwork } from '@frank/wallet/message-item-plugins/stamp-offer-network'
import { blackjackItems } from '@frank/wallet/message-item-plugins/blackjack/payment-network'
import { stakeMinimumWei } from '@frank/wallet/message-item-plugins/shared/stake-minimum'
import { isChainAddress, toChainDisplayAddress } from '../utils/chain-address'
import { resolveIdentityKeyInRecord } from '../utils/pubkey-identity'
import type { GroupJoinRequestWire } from '@frank/cashweb/groups/group-relay-client'
import {
  formatJoinRequestAddress as resolveJoinRequestAddress,
  formatJoinRequestName as resolveJoinRequestName,
  joinRequestDirectoryAddress,
} from '../utils/group-join-request'
import { getRelayEnrollmentPolicy } from '../accounts/lotus-enrollment'
import {
  activeLotusUnit,
  defaultJoinRequestFundAtoms,
  formatXpiAtoms,
  parseNonNegativeXpiAtoms,
  resolveGroupJoinFundAtoms,
} from '../utils/group-join-funding'

import { errorNotify, insufficientStampNotify } from '../utils/notifications'
import { defaultAcceptancePrice } from '../utils/constants'
import { useSettingsStore } from '../stores/settings'
import {
  handItemStillNext,
  blackjackFeeReserve,
  storedOutgoingMessages,
  resumeHandMessages,
  type HandResumeStore,
  newGameId,
  newSeed,
  saveSeed,
} from '../utils/blackjack-hand'
import {
  automaticGameSteps,
  automaticStepOperationId,
  isAutomaticGameItem,
  runWithAutomaticGameStepLease,
} from '../utils/automatic-game-steps'
import { useLeaderStore } from '../stores/leader'
import { buildDiceChallenge, buildRpsChallenge } from '../utils/p2p-games'
import { buildMentalPokerChallenge } from '../utils/p2p-mental-poker'
import type { RpsMove } from '@frank/wallet/message-item-plugins/rps/fair'
import {
  toArticleApplicationItem,
  type ArticlePayload,
} from '@frank/wallet/message-item-plugins/article'
import { extractWebRtcCallPayload } from '@frank/wallet/message-item-plugins/webrtc-call'
import ChatMessageWebRtcCall from '../components/chat/messages/ChatMessageWebRtcCall.vue'
import {
  WebRtcCallSessionController,
  formatCallErrorMessage,
  getActiveCallSessionControllers,
  registerCallSessionController,
  subscribeActiveCallControllers,
  unregisterCallSessionController,
} from '../utils/webrtc-call-controller'
import {
  getOwnCanonicalAddress,
  sameCanonicalAddress,
  useReactiveOwnCanonicalAddress,
} from '../utils/own-address'
import {
  buildChallenge,
  soleHandItem,
  type HandRole,
} from '@frank/wallet/message-item-plugins/blackjack/hand'
import { useMonadWallet } from '../utils/clients'
import { type DirectMessagePreparationProgress } from '@frank/wallet/chain'
import { getRelayClient } from 'src/composables/useRelayClient'
import { getChainConfig } from '@frank/wallet/chain/chains-registry'
import { formatDisplayNumber } from '../utils/chain-amount'
import { nextFollowBottom } from '../utils/follow-bottom'
import {
  composeChatItems,
  fitsOneMessage,
  messageTooLargeText,
} from '../utils/chat-attachments'
import type { PostAttachment } from '../utils/post-editor'
import {
  clearChatDraft,
  loadChatDraft,
  saveChatDraft,
} from '../utils/draft-storage'
import type {
  ApplicationMessageItem,
  MessageItem,
  EmailItem,
} from '@frank/cashweb/types/messages'

import { debounce } from 'src/utils/debounce'
import {
  PUSH_PIN_ICON,
  UiBanner,
  UiButton,
  UiCard,
  UiDialog,
  UiFooter,
  UiIcon,
  UiInnerLoading,
  UiPage,
  UiPageContainer,
  UiPageSticky,
  UiScrollArea,
  toastController,
} from 'src/components/ui'

import { useContactStore } from 'src/stores/contacts'
import { useProfileStore } from 'src/stores/my-profile'
import { ChatMessage, type Conversation, useChatStore } from 'src/stores/chats'
import { byDisplayTime } from 'src/stores/chats-domain'
import type { OutgoingOutcome } from 'src/stores/chats'
import { groupWritePriceViewLabel } from 'src/utils/group-write-price'
import { hasOpenOverlay } from 'src/utils/navigation'
import { useBalance } from 'src/composables/useBalance'
import { fetchChainBalance } from 'src/composables/useChainBalance'
import type { ChainAdapter } from '@frank/wallet/chain/chain-adapter'
import {
  avuToRawCeil,
  DEFAULT_STAMP_TARGET_AVU,
} from '@frank/wallet/oracle/stamp-policy'
import {
  getActiveStampChain,
  getStampOracleRate,
  setStampOracleRate,
  useStampChain,
} from 'src/composables/useStampChain'
import {
  estimateLotusStampFeeAtomic,
  selectOutgoingDmStampRoute,
} from '../accounts/lotus-payments'
import {
  approveScreenerConversation,
  dismissScreenerConversation,
  formatScreenerStampValue,
  getPendingScreenerStampValueWei,
  isScreenerConversation,
  type FormattedScreenerStamp,
} from '../utils/screener-triage'
import {
  computePeerStampSuggestion,
  type PeerStampSuggestionResult,
} from '@frank/wallet/stamp-suggestion'

const scrollDuration = 0

function stampChainOf(vm?: { stampChain?: ChainAdapter }): ChainAdapter {
  return vm?.stampChain ?? getActiveStampChain()
}

const DEFAULT_STAMP_MINIMUM_MULTIPLIER = 4n

function defaultStampForAdapter(
  chain: ChainAdapter,
  minimumAtomic: bigint | undefined,
): bigint {
  const minimum = minimumAtomic ?? 0n
  const floor = minimum * DEFAULT_STAMP_MINIMUM_MULTIPLIER
  let amount = chain.defaultStampAtomic
  const oracleRate = getStampOracleRate()
  if (
    oracleRate !== undefined &&
    Number.isFinite(oracleRate) &&
    oracleRate > 0
  ) {
    try {
      const quoted = avuToRawCeil(
        DEFAULT_STAMP_TARGET_AVU,
        oracleRate,
        chain.decimals,
      )
      amount = quoted > floor ? quoted : floor
    } catch {
      amount = chain.defaultStampAtomic
    }
  }
  return amount > floor ? amount : floor
}

/** Map known send preconditions (unready/unpublished messaging or insufficient balance)
 * to actionable plain-English toasts; unknown provider/relay errors stay generic. */
function notifySendFailure(
  err: unknown,
  chain: ChainAdapter,
  context?: {
    messagingState?: { status?: string }
    accountStatus?: { status?: string }
  },
) {
  const error = err instanceof Error ? err : new Error(String(err))
  const rawMessage = error.message || ''
  if (
    /not published|publish(?:ed|ing)?\s+(?:is\s+)?pending|profile.*publish/i.test(
      rawMessage,
    )
  ) {
    errorNotify(error, {
      safeMessage:
        'Your messaging profile is not published yet. Open Settings to publish it, then try again.',
    })
    return
  }
  if (
    (context?.messagingState && context.messagingState.status !== 'ready') ||
    (context?.accountStatus && context.accountStatus.status !== 'ready') ||
    /not ready|not initialized|not unlocked|no active wallet|wallet.*unavailable|messaging.*pending/i.test(
      rawMessage,
    )
  ) {
    errorNotify(error, {
      safeMessage:
        'Your messaging account is still connecting. Wait a moment and try again.',
    })
    return
  }
  if (
    /insufficient[\s_-]?(?:funds|balance)|not enough|exceeds balance/i.test(
      rawMessage,
    )
  ) {
    errorNotify(error, {
      safeMessage: `Not enough ${chain.unit} to cover this stamp. Add funds in Wallet or lower the stamp amount.`,
    })
    return
  }
  errorNotify(error)
}

/** Estimate the minimum network fee for sending a stamp on `chain`.
 * Uses `ChainAdapter.estimateFee` chain-agnostically and, for Lotus networks with an opened
 * wallet, also reads the live 1-input/1-output wallet fee quote so preflight checks never
 * under-estimate against the node's current relay fee rate. Never throws. */
async function estimateStampNetworkFee(
  chain: ChainAdapter,
  recipient: string,
  stampValue: bigint,
): Promise<bigint | undefined> {
  if (stampValue <= 0n) return 0n
  let estimated: bigint | undefined
  if (typeof chain.estimateFee === 'function') {
    try {
      const result = await chain.estimateFee({
        recipient,
        value: stampValue,
      })
      if (
        typeof result?.estimatedFee === 'bigint' &&
        result.estimatedFee > 0n
      ) {
        estimated = result.estimatedFee
      }
    } catch {
      // Non-fatal: fall back to live wallet quote or send-time check.
    }
  }
  if (chain.chainId && typeof estimateLotusStampFeeAtomic === 'function') {
    const liveLotusFee = await estimateLotusStampFeeAtomic(chain.chainId).catch(
      () => undefined,
    )
    if (
      liveLotusFee !== undefined &&
      (estimated === undefined || liveLotusFee > estimated)
    ) {
      estimated = liveLotusFee
    }
  }
  return estimated
}

/** Show a negative toast with a 1-click Receive CTA when a send fails for lack of funds. */
function notifyInsufficientFundsWithReceive(
  text: string,
  vm?: {
    $t?: (key: string) => string
    $router?: { push: (path: string) => unknown }
  },
) {
  const translated = vm?.$t?.('chat.receiveFundsAction')
  const receiveLabel =
    translated && translated !== 'chat.receiveFundsAction'
      ? translated
      : 'Receive'
  toastController.show({
    message: text,
    tone: 'negative',
    actions: [
      {
        label: receiveLabel,
        onClick: () => {
          void vm?.$router?.push('/wallet')
        },
      },
    ],
  })
}

/** Surface an actionable plain-English toast when `sendDirectMessage` returns a failed outcome
 * instead of throwing (e.g. insufficient funds for stamp + network fee). */
function notifyOutgoingFailureOutcome(
  reason: string | undefined,
  chain: ChainAdapter,
  translate?: (key: string, params?: Record<string, unknown>) => string,
  vm?: {
    $t?: (key: string) => string
    $router?: { push: (path: string) => unknown }
  },
) {
  let text: string
  if (reason === 'insufficient-funds') {
    const translated = translate?.('chat.insufficientFundsActionable', {
      unit: chain.unit,
    })
    text =
      translated && translated !== 'chat.insufficientFundsActionable'
        ? translated
        : `Not enough ${chain.unit} to cover this stamp and its network fee. Add funds in Receive or lower the stamp amount.`
    notifyInsufficientFundsWithReceive(text, vm)
    return
  } else if (reason === 'funds-in-pending-send') {
    text =
      translate?.('outgoing.reasonFundsInPendingSendNoAmount') ??
      'Your funds are still waiting on an earlier send. Try again once it finishes.'
  } else if (reason === 'blocked') {
    text =
      translate?.('outgoing.reasonBlocked') ??
      'An earlier message is holding your funds. Retry or discard it first.'
  } else if (reason === 'stamp-below-fee') {
    text =
      translate?.('chatInput.emailSendStampBelowFee') ??
      'Stamp amount is below the minimum relay fee.'
  } else if (reason === 'fee-exceeded') {
    text =
      'The network fee went up before this message was sent. Tap Retry to send with the updated fee.'
  } else {
    text = 'Message could not be sent. Tap Retry to try again.'
  }
  errorNotify(new Error(text), { safeMessage: text })
}

export default defineComponent({
  components: {
    NotificationPermissionOfferBanner,
    ChatMessageComponent,
    ChatMessageWebRtcCall,
    EmailThreadView,
    ChatMessageReply,
    ChatInput,
    BlackjackChallengeForm,
    RpsChallengeForm,
    ArticleReaderPane,
    ArticleComposeForm,
    InvoiceComposeForm,
    SendStealthDialog,
    OfferSwapDialog,
    ForwardMessageDialog,
    ChatBannerStack,
    UiBanner,
    UiButton,
    UiCard,
    UiDialog,
    UiFooter,
    UiIcon,
    UiInnerLoading,
    UiPage,
    UiPageContainer,
    UiPageSticky,
    UiScrollArea,
  },
  inject: {
    registerWebRtcCallHandler: {
      default: null,
    },
  },
  provide() {
    // Game cards offer no stake below the payment floor of this chain (`stakeChipsWei`): the
    // smallest stamp the wallet sends right now, read by `refreshMinimumStamp`.
    return {
      [PAYMENT_FLOOR_INJECTION]: (): bigint => {
        const chain = stampChainOf(this)
        if (this.stampMinimumAtomic !== undefined) {
          return this.stampMinimumAtomic
        }
        return this.minimumStampNetwork === chain.chainId
          ? this.minimumStampWei
          : 0n
      },
    }
  },
  beforeUnmount() {
    this.messageListResizeObserver?.disconnect()
    this.messageListResizeObserver = null
    this.observedMessageListEl = null
    this.bannerResizeObserver?.disconnect()
    this.bannerResizeObserver = null
    this.observedBannerOverlayEl = null
    this.cancelHistoryAnchor()
    if (
      typeof (
        this as unknown as {
          registerWebRtcCallHandler?: ((fn: null) => void) | null
        }
      ).registerWebRtcCallHandler === 'function'
    ) {
      ;(
        this as unknown as { registerWebRtcCallHandler: (fn: null) => void }
      ).registerWebRtcCallHandler(null)
    }
    this.unsubscribeActiveCalls?.()
    this.unsubscribeActiveCalls = null
    this.cancelBlackjackPreparation()
    window.removeEventListener('resize', this.resizeHandler)
    window.visualViewport?.removeEventListener(
      'resize',
      this.onVisualViewportResize,
    )
    window.removeEventListener('focus', this.onWindowFocus)
    window.removeEventListener('frank:blind-wakeup-sync', this.onWindowFocus)
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    window.removeEventListener('keydown', this.handleTriageKeydown)
    this.clearComposeFocusTimers()
    if (this.stampQuoteTimer) clearInterval(this.stampQuoteTimer)
    if (this.groupJoinRequestsTimer) clearInterval(this.groupJoinRequestsTimer)
    this.stampQuoteSequence++
  },
  data() {
    const initialAddress = (this.$route.params.address as string) || ''
    const initialDraft = loadChatDraft(initialAddress)
    return {
      address: initialAddress,
      pushPinIcon: PUSH_PIN_ICON,
      restoringDraft: false,
      lastHandledFocusNonce: 0,
      composeFocusTimers: [] as ReturnType<typeof setTimeout>[],
      expectingWindowFocusUntil: 0,
      bottom: true as boolean,
      // Overlay height plus the 16px q-py-md gap. Zero keeps the stylesheet pad
      // when no banner is showing.
      bannerClearance: 0,
      // While a clearance change settles, stay pinned instead of flashing jump-to-bottom.
      keepBottomForBanner: false,
      // Whether the view follows the newest message; see `nextFollowBottom`.
      followBottom: true,
      lastScrollPosition: 0,
      messagesToShow: 30,
      historyAnchorGeneration: 0,
      historyAnchorPending: false,
      replyDigest: (initialDraft?.replyDigest ?? null) as string | null,
      scrollDigest: null as string | null,
      chatWidth: 0,
      message: initialDraft?.message ?? '',
      // Pictures held by the composer for the next message (see utils/chat-attachments.ts).
      attachments: (initialDraft?.attachments ?? []) as PostAttachment[],
      stampPreparationStatus: null as string | null,
      // The smallest stamp the wallet sends right now, read from it (`refreshMinimumStamp`).
      // Until a fresh quote arrives, the default remains unavailable.
      minimumStampWei: 0n as bigint,
      minimumStampNetwork: undefined as string | undefined,
      defaultStampWei: undefined as bigint | undefined,
      defaultStampFailure: '' as string,
      defaultStampBasisNote: '',
      stampQuoteSequence: 0,
      // Conversations whose free (0) stamp this page chose itself for a zero-balance wallet.
      autoFreeStampTargets: new Set<string>(),
      stampQuoteTimer: undefined as ReturnType<typeof setInterval> | undefined,
      groupJoinRequestsTimer: undefined as
        ReturnType<typeof setInterval> | undefined,
      joinRequestBusyIds: {} as Record<string, boolean>,
      defaultJoinFundAtoms: defaultJoinRequestFundAtoms(),
      inlineJoinFundInput: formatXpiAtoms(defaultJoinRequestFundAtoms()),
      sendingMessage: false,
      activeSendCount: 0,
      blackjackDialog: false,
      blackjackPreparing: false,
      blackjackPreparationSequence: 0,
      rpsDialog: false,
      articleDialog: false,
      invoiceDialog: false,
      activeReaderArticle: null as ArticlePayload | null,
      savedScrollPositionBeforeReader: 0,
      stealthDialog: false,
      stealthAssets: [] as StealthAssetOption[],
      stealthQuote: { status: 'idle' } as StealthDialogQuoteState,
      stealthReview: null as CapturedStealthReview | null,
      stealthReviewedRequest: null as StealthDialogRequest | null,
      stealthReviewSequence: 0,
      swapDialog: false,
      forwardDialogOpen: false,
      messageToForward: null as ChatMessage | null,
      editingMessage: null as EditingMessageTarget | null,
      savedDraftBeforeEdit: '' as string,
      pinnedBannerCollapsed: false,
      pinnedCursorOffset: 0,
      // Automatic dealer steps already attempted in this page session.
      blackjackAttempted: new Set<string>(),
      // An own undelivered hand message is being resumed; no automatic step meanwhile.
      resumingHand: false,
      screenerReplyOnceIds: new Set<string>(),
      activeCallRegistryTick: 0,
      unsubscribeActiveCalls: null as (() => void) | null,
      messageListResizeObserver: null as ResizeObserver | null,
      observedMessageListEl: null as HTMLElement | null,
      bannerResizeObserver: null as ResizeObserver | null,
      observedBannerOverlayEl: null as HTMLElement | null,
    }
  },
  setup() {
    const tabCoordinator = useTabCoordinatorStore()
    const notificationOfferReady = computed(
      () =>
        accountStatus.status === 'ready' &&
        !tabCoordinator.isYielded &&
        (!tabCoordinator.isMultiTabEnabled || tabCoordinator.isLeader),
    )
    const oracle = useSafeOracleStore()
    const releaseOracle = oracle.acquire()
    onUnmounted(releaseOracle)
    const chats = useChatStore()
    const contacts = useContactStore()
    const myProfile = useProfileStore()
    const { refresh: refreshBalance, balance: activeWalletBalance } =
      useBalance()
    const {
      stampChain,
      stampBalanceAtomic,
      stampMinimumAtomic,
      stampReceiveAddress,
      refresh: refreshStampChain,
    } = useStampChain()

    const attemptedGroupSenderRefreshes = new Set<string>()

    return {
      notificationOfferReady,
      oracle,
      accountStatus,
      messagingState,
      refreshBalance,
      activeWalletBalance,
      stampChain,
      stampBalanceAtomic,
      stampMinimumAtomic,
      stampReceiveAddress,
      refreshStampChain,
      attemptedGroupSenderRefreshes,
      getAcceptancePrice: contacts.getAcceptancePrice,
      getContactVuex: contacts.getContact,
      contactStore: contacts,
      ownAddress: useReactiveOwnCanonicalAddress(),
      getProfile: myProfile,
      getMessageByPayload: chats.getMessageByPayload,
      sendDirectMessage: chats.sendMessage,
      chatStore: chats,
      chatScroll: ref<InstanceType<typeof UiScrollArea> | null>(null),
    }
  },
  emits: ['giveLotusClicked'],
  mounted() {
    if (
      typeof (
        this as unknown as {
          registerWebRtcCallHandler?:
            ((fn: (options: { withVideo: boolean }) => void) => void) | null
        }
      ).registerWebRtcCallHandler === 'function'
    ) {
      ;(
        this as unknown as {
          registerWebRtcCallHandler: (
            fn: (options: { withVideo: boolean }) => void,
          ) => void
        }
      ).registerWebRtcCallHandler((options: { withVideo: boolean }) => {
        void this.sendWebRtcCallInvite(options)
      })
    }
    this.unsubscribeActiveCalls = subscribeActiveCallControllers(() => {
      this.activeCallRegistryTick += 1
    })
    void this.refreshMinimumStamp()
    this.stampQuoteTimer = setInterval(
      () => void this.refreshMinimumStamp(),
      60_000,
    )
    void this.refreshGroupJoinRequestsIfAdmin()
    this.groupJoinRequestsTimer = setInterval(
      () => void this.refreshGroupJoinRequestsIfAdmin(),
      30_000,
    )
    if (
      this.address &&
      typeof this.chatStore?.setActiveConversation === 'function'
    ) {
      if (
        isChainAddress(this.address) &&
        typeof this.chatStore?.setActiveChat === 'function'
      ) {
        this.chatStore.setActiveChat(this.address)
      } else {
        this.chatStore.setActiveConversation(this.address)
      }
    }
    this.scrollBottom()
    // set the chat width
    this.resizeHandler()
    this.syncResizeObservers()
    // Adjust the chat width when window resizes
    window.addEventListener('resize', debounce(this.resizeHandler, 50))
    window.visualViewport?.addEventListener(
      'resize',
      this.onVisualViewportResize,
      { passive: true },
    )
    window.addEventListener('focus', this.onWindowFocus)
    window.addEventListener('frank:blind-wakeup-sync', this.onWindowFocus)
    document.addEventListener('visibilitychange', this.onVisibilityChange)
    window.addEventListener('keydown', this.handleTriageKeydown)
    const req = this.chatStore?.composeFocusRequest
    if (
      req &&
      req.nonce > this.lastHandledFocusNonce &&
      this.matchesConversation(req.conversationId)
    ) {
      this.lastHandledFocusNonce = req.nonce
      this.focusComposeOnOpen(true)
    } else {
      this.focusComposeOnOpen()
    }
    void this.runBlackjackDealer()
  },
  updated() {
    this.syncResizeObservers()
    this.$nextTick(() => {
      if (!this.scrollDigest) {
        return
      }
      this.scrollToMessage(this.scrollDigest)
    })
  },
  methods: {
    shortAddress(address: string): string {
      const rosterEntry = this.conversation?.groupState?.roster?.find(member =>
        sameCanonicalAddress(member.address, address),
      )
      const pubKey =
        rosterEntry?.identityPubKeyHex ??
        profilePubKey(this.contactStore?.getContactProfile?.(address))
      return shortDisplayAddress(
        address,
        pubKey,
        this.$t('groupChat.unnamedMember'),
      )
    },
    dismissParticipantRequest(senderAddress: string) {
      if (!this.conversation) return
      this.chatStore.dismissPendingParticipantRequest(
        this.conversation.id,
        senderAddress,
      )
    },
    viewParticipantRequest(conversationId: string) {
      const target = this.chatStore.conversations[conversationId]
      if (target) openChat(this.$router, target.id)
    },
    createGroupFromRequest(senderAddress: string) {
      void this.$router.push({
        path: '/new-group',
        query: {
          member: [this.conversation!.address, senderAddress],
          from: this.$route.fullPath,
        },
      })
    },
    // Opening a chat (mount or a reused route) places the caret (#411). On this
    // turn, before MainLayout's narrow-overlay restore (one tick later) treats a
    // still-unfocused page as focus lost and moves focus to the opener (#277).
    // One later attempt covers an overlay that is still inert on this turn.
    onWindowFocus() {
      void this.refreshGroupJoinRequestsIfAdmin()
      const req = this.chatStore?.composeFocusRequest
      if (
        req &&
        req.nonce > this.lastHandledFocusNonce &&
        this.matchesConversation(req.conversationId)
      ) {
        this.lastHandledFocusNonce = req.nonce
        this.scheduleComposeFocus(true)
        return
      }
      if (Date.now() < this.expectingWindowFocusUntil) {
        this.scheduleComposeFocus(true)
      }
    },
    onVisibilityChange() {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible'
      ) {
        this.onWindowFocus()
      }
    },
    matchesConversation(idOrAddress: string | null | undefined): boolean {
      if (!idOrAddress) return true
      if (this.address && this.address === idOrAddress) return true
      if (this.conversation?.id && this.conversation.id === idOrAddress)
        return true
      const storeConv =
        this.chatStore?.conversations?.[idOrAddress] ??
        (isChainAddress(idOrAddress)
          ? (this.chatStore?.chats?.[toChainDisplayAddress(idOrAddress)] ??
            resolveIdentityKeyInRecord(
              this.chatStore?.chats ?? {},
              toChainDisplayAddress(idOrAddress),
            )?.value)
          : null)
      if (storeConv) {
        if (this.conversation?.id && storeConv.id === this.conversation.id)
          return true
        if (
          this.conversation?.id &&
          storeConv.id &&
          storeConv.id !== this.conversation.id
        )
          return false
        if (
          storeConv.address &&
          storeConv.address !== idOrAddress &&
          this.matchesConversation(storeConv.address)
        )
          return true
      }
      if (this.recipientAddress && this.recipientAddress === idOrAddress)
        return true
      if (
        isChainAddress(idOrAddress) &&
        ((this.address &&
          isChainAddress(this.address) &&
          sameCanonicalAddress(this.address, idOrAddress)) ||
          (this.recipientAddress &&
            isChainAddress(this.recipientAddress) &&
            sameCanonicalAddress(this.recipientAddress, idOrAddress)) ||
          (this.conversation?.address &&
            isChainAddress(this.conversation.address) &&
            sameCanonicalAddress(this.conversation.address, idOrAddress)))
      ) {
        return true
      }
      return false
    },
    clearComposeFocusTimers() {
      for (const timer of this.composeFocusTimers) {
        clearTimeout(timer)
      }
      this.composeFocusTimers = []
    },
    hasComposeFocus() {
      const active = document.activeElement
      const root = this.$el as HTMLElement | undefined
      return (
        (active instanceof HTMLTextAreaElement ||
          active instanceof HTMLInputElement) &&
        (root ? root.contains(active) : true)
      )
    },
    hasActiveComposeHighlight() {
      if (!this.hasComposeFocus()) return false
      if (typeof document.hasFocus === 'function' && !document.hasFocus()) {
        return false
      }
      const active = document.activeElement
      const qField = active?.closest?.('.q-field')
      if (qField && !qField.classList.contains('q-field--focused')) {
        return false
      }
      return true
    },
    // Opening a chat (mount or a reused route) places the caret (#411). On this
    // turn, before MainLayout's narrow-overlay restore (one tick later) treats a
    // still-unfocused page as focus lost and moves focus to the opener (#277).
    // One later attempt covers an overlay that is still inert on this turn.
    focusComposeOnOpen(force = false) {
      this.scheduleComposeFocus(force)
    },
    scheduleComposeFocus(force = false) {
      this.clearComposeFocusTimers()
      if (force) {
        this.expectingWindowFocusUntil = Date.now() + 2000
      }
      const effectiveForce =
        force || Date.now() < this.expectingWindowFocusUntil
      const immediateFocused = this.focusComposeNow(effectiveForce)
      if (immediateFocused && !effectiveForce) {
        return
      }
      void this.$nextTick(() => {
        if (
          effectiveForce
            ? !this.hasActiveComposeHighlight()
            : !this.hasComposeFocus()
        ) {
          this.focusComposeNow(effectiveForce)
        }
      })
      for (const delayMs of [50, 150, 350]) {
        const timer = setTimeout(() => {
          if (
            effectiveForce
              ? !this.hasActiveComposeHighlight()
              : !this.hasComposeFocus()
          ) {
            this.focusComposeNow(effectiveForce)
          }
        }, delayMs)
        this.composeFocusTimers.push(timer)
      }
    },
    focusComposeNow(force = false) {
      if (!this.composeAutofocusAllowed(force)) return false
      if (this.isEmailThread) {
        const emailView = this.$refs.emailThreadView as
          { focusReply?: () => void } | undefined
        emailView?.focusReply?.()
        return this.hasComposeFocus()
      }
      ;(
        this.$refs.chatInput as
          { focus?: (options?: { forceRefocus?: boolean }) => void } | undefined
      )?.focus?.({ forceRefocus: force })
      return this.hasComposeFocus()
    },
    finePointer() {
      return (
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(pointer: fine)').matches
      )
    },
    composeAutofocusAllowed(force = false) {
      if (!this.finePointer()) return false
      if (hasOpenOverlay()) return false
      const root = this.$el as HTMLElement | undefined
      if (!root?.isConnected || root.closest('[inert]')) return false
      if (force) return true
      const active = document.activeElement
      if (!(active instanceof HTMLElement)) return true
      if (
        active === document.body ||
        active === document.documentElement ||
        active.hasAttribute('data-ui-layout') ||
        active.hasAttribute('data-ui-page-container') ||
        active.closest('[data-ui-drawer]') !== null ||
        active.classList.contains('q-layout') ||
        active.classList.contains('q-page-container') ||
        active.closest('.q-drawer') !== null
      ) {
        return true
      }
      // A control already chosen in this chat stays put, except the composer.
      if (root.contains(active)) {
        return active.tagName === 'TEXTAREA' || active.tagName === 'INPUT'
      }
      return false
    },
    focusComposerAfterRetry() {
      void this.$nextTick(() => {
        // A connected control chosen while Retry was pending is still the user's focus.
        if (!this.retryFocusLost()) return
        ;(this.$refs.chatInput as { focus?: () => void } | undefined)?.focus?.()
      })
    },
    /** True when keyed removal left focus on the viewport, not on a live control. */
    retryFocusLost() {
      const active = document.activeElement
      if (
        active == null ||
        active === document.body ||
        active === document.documentElement
      ) {
        return true
      }
      return !active.isConnected
    },
    resizeHandler() {
      const chatScroll = this.chatScroll
      if (!chatScroll || !chatScroll.$el) {
        return
      }
      this.chatWidth = chatScroll.$el.scrollWidth
    },
    onVisualViewportResize() {
      this.resizeHandler()
      if (this.bottom || this.followBottom || this.hasComposeFocus()) {
        this.pinScrollToBottom()
        this.$nextTick(() => {
          this.pinScrollToBottom()
        })
      }
    },
    /** The route now names `nextAddress`: start that conversation at its latest messages. */
    openRouteAddress(nextAddress: string) {
      this.cancelHistoryAnchor()
      this.messagesToShow = 30
      if (this.address !== nextAddress) {
        this.address = nextAddress
      }
    },
    cancelHistoryAnchor() {
      this.historyAnchorGeneration++
      this.historyAnchorPending = false
    },
    expandHistoryWindow() {
      if (this.historyAnchorPending) return
      const scrollArea = this.chatScroll
      const target = scrollArea?.getScrollTarget()
      if (!scrollArea || !target) return
      const viewport = scrollArea.$el as HTMLElement
      const viewportTop = viewport.getBoundingClientRect().top
      const anchor = this.chunkedMessages
        .map(message => {
          const ref = this.$refs[message.payloadDigest] as
            { $el: HTMLElement }[] | undefined
          return ref?.[0]?.$el
        })
        .find(
          element =>
            element && element.getBoundingClientRect().bottom >= viewportTop,
        )
      const offset = anchor
        ? anchor.getBoundingClientRect().top - viewportTop
        : 0
      const generation = ++this.historyAnchorGeneration
      const address = this.address
      this.historyAnchorPending = true
      this.messagesToShow += 30
      this.$nextTick(() => {
        if (generation !== this.historyAnchorGeneration) return
        if (
          this.address === address &&
          this.chatScroll === scrollArea &&
          scrollArea.getScrollTarget() === target &&
          anchor?.isConnected &&
          viewport.contains(anchor)
        ) {
          const delta =
            anchor.getBoundingClientRect().top -
            viewport.getBoundingClientRect().top -
            offset
          scrollArea.setScrollPosition('vertical', target.scrollTop + delta, 0)
          this.lastScrollPosition = target.scrollTop
        }
        // legacy UI reports resize-triggered scrolls on the next frame. Keep the
        // expansion guard until those and the restored position have settled.
        requestAnimationFrame(() => {
          if (generation === this.historyAnchorGeneration)
            this.historyAnchorPending = false
        })
      })
    },
    scrollHandler(details: {
      verticalSize: number
      verticalContainerSize: number
      verticalPosition: number
    }) {
      if (this.historyAnchorPending) return
      this.followBottom = nextFollowBottom(
        this.followBottom,
        this.lastScrollPosition,
        details.verticalPosition,
        details.verticalSize -
          details.verticalPosition -
          details.verticalContainerSize,
      )
      this.lastScrollPosition = details.verticalPosition
      const gap =
        details.verticalSize -
        details.verticalPosition -
        details.verticalContainerSize
      this.bottom = gap <= 10
      if (
        // Ten pixels from top
        details.verticalPosition <= 10 &&
        this.messagesToShow < this.messages.length
      ) {
        this.expandHistoryWindow()
        return
      }
      // Banner clearance grows the content above the viewport. Re-pin once so
      // the jump button does not flash while that height settles.
      if (this.keepBottomForBanner && gap > 10) {
        this.keepBottomForBanner = false
        this.bottom = true
        this.pinScrollToBottom()
        return
      }
      this.keepBottomForBanner = false
      // Set this afterwards, incase we were at the bottom already.
      // We want to ensure that we scroll!
      this.bottom = gap <= 10
    },
    syncResizeObservers() {
      if (typeof ResizeObserver === 'undefined') return
      const msgEl =
        (this.$refs.messageListEl as HTMLElement | undefined) ?? null
      if (msgEl !== this.observedMessageListEl) {
        this.messageListResizeObserver?.disconnect()
        this.messageListResizeObserver = null
        this.observedMessageListEl = msgEl
        if (msgEl) {
          this.messageListResizeObserver = new ResizeObserver(() => {
            this.onMessageListResize()
          })
          this.messageListResizeObserver.observe(msgEl)
        }
      }
      const bannerEl =
        (this.$refs.bannerOverlayEl as HTMLElement | undefined) ?? null
      if (bannerEl !== this.observedBannerOverlayEl) {
        this.bannerResizeObserver?.disconnect()
        this.bannerResizeObserver = null
        this.observedBannerOverlayEl = bannerEl
        if (bannerEl) {
          this.bannerResizeObserver = new ResizeObserver(entries => {
            const entry = entries[0]
            if (entry) {
              this.onBannerResize({ height: entry.contentRect.height })
            }
          })
          this.bannerResizeObserver.observe(bannerEl)
        }
      }
    },
    onBannerResize({ height }: { height: number }) {
      const next = height > 0 ? Math.ceil(height) + 16 : 0
      if (next === this.bannerClearance) return
      // Inline clearance replaces q-py-md's 16px. The visible shift is the
      // change in that used padding, not the raw clearance value.
      const prevPad = this.bannerClearance > 0 ? this.bannerClearance : 16
      const nextPad = next > 0 ? next : 16
      const delta = nextPad - prevPad
      const target = this.chatScroll?.getScrollTarget?.()
      const prevTop = target ? target.scrollTop : 0
      const pinBottom = this.bottom
      this.keepBottomForBanner = pinBottom
      this.bannerClearance = next
      this.$nextTick(() => {
        if (pinBottom) {
          this.pinScrollToBottom()
          return
        }
        // Reading history: grow the top pad without shifting the visible bubbles.
        if (target && prevTop > 10) target.scrollTop = prevTop + delta
      })
    },
    onMessageListResize() {
      if (this.followBottom) this.pinScrollToBottom()
    },
    pinScrollToBottom() {
      this.cancelHistoryAnchor()
      const scrollArea = this.chatScroll
      const target = scrollArea?.getScrollTarget?.()
      if (!scrollArea || !target) return
      scrollArea.setScrollPosition('vertical', target.scrollHeight, 0)
      this.bottom = true
    },
    // Used by sticky QButton to scroll to bottom
    // Pointer presses scroll on mousedown; keyboard and programmatic clicks (detail 0) land here.
    onScrollBottomClick(event?: Event) {
      if (event && (event as MouseEvent).detail > 0) return
      this.buttonScrollBottom()
    },
    buttonScrollBottom() {
      this.cancelHistoryAnchor()
      const scrollArea = this.chatScroll
      if (!scrollArea) {
        // Not mounted yet
        return
      }
      const scrollTarget = scrollArea.getScrollTarget()
      if (!scrollTarget) return
      const pin = () => {
        scrollArea.setScrollPosition(
          'vertical',
          scrollTarget.scrollHeight,
          scrollDuration,
        )
      }
      this.$nextTick(() => {
        pin()
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(pin)
        }
      })
    },
    scrollBottom() {
      const scrollArea = this.chatScroll
      if (!scrollArea) {
        // Not mounted yet
        return
      }
      const scrollTarget = scrollArea.getScrollTarget()
      if (!scrollTarget) return
      // A new message must not pull someone out of history reading, including
      // when they are at the very top and the scroll position is zero.
      if (!this.bottom) return
      const pin = () => {
        if (!this.bottom) return
        scrollArea.setScrollPosition(
          'vertical',
          scrollTarget.scrollHeight,
          scrollDuration,
        )
      }
      this.$nextTick(() => {
        pin()
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(pin)
        }
      })
    },
    scrollToMessage(digest: string) {
      this.cancelHistoryAnchor()
      return debounce(() => {
        console.log('scrollToMessage', digest)
        // if no digest, it means message was deleted or otherwise can't be found
        if (!digest) {
          return
        }

        const message = (this.$refs[digest] as (typeof ChatMessageComponent)[])
          .slice()
          .shift()

        if (
          !message &&
          !this.messages.some(message => message.payloadDigest === digest)
        ) {
          console.log('Reply was not found in messages')
          this.scrollDigest = null
          return
        }

        // if no message, load more, then try again
        if (!message) {
          this.scrollDigest = digest
          this.messagesToShow += 30
          return
        }
        // Scroll the message into view
        this.scrollDigest = null
        this.$nextTick(() => message.$el.scrollIntoView({ behavior: 'smooth' }))
      }, 50)()
    },
    /** Refresh the shared AVU default and its live adapter floor for this messaging session. */
    async refreshMinimumStamp() {
      const sequence = ++this.stampQuoteSequence
      const relay = getRelayClient()
      const client = relay.directMessages
      const chainIdentifier = relay.chainIdentifier
      const revision = accountStatus.revision
      const initialChain = stampChainOf(this)
      const usesDirectMessagesQuote = (chain: ChainAdapter) =>
        chain.chainId === chainIdentifier &&
        typeof client.defaultStampQuote === 'function'
      if (!usesDirectMessagesQuote(initialChain)) {
        // Seed the active stamp chain default immediately so pressing Return on cold start
        // does not get silently dropped while the wallet finishes syncing.
        this.minimumStampWei = this.stampMinimumAtomic ?? 0n
        this.minimumStampNetwork = initialChain.chainId
        this.defaultStampWei = defaultStampForAdapter(
          initialChain,
          this.stampMinimumAtomic,
        )
        this.defaultStampFailure = ''
        this.defaultStampBasisNote = ''
      } else {
        this.defaultStampWei = undefined
        this.defaultStampBasisNote = ''
      }
      if (typeof this.refreshStampChain === 'function') {
        try {
          await this.refreshStampChain()
        } catch {
          // Discovery failure falls back cleanly to the active chain quote path below.
        }
        if (
          sequence !== this.stampQuoteSequence ||
          revision !== accountStatus.revision
        )
          return
      }
      const chain = stampChainOf(this)
      if (!usesDirectMessagesQuote(chain)) {
        this.minimumStampWei = this.stampMinimumAtomic ?? 0n
        this.minimumStampNetwork = chain.chainId
        this.defaultStampWei = defaultStampForAdapter(
          chain,
          this.stampMinimumAtomic,
        )
        this.defaultStampFailure = ''
        this.defaultStampBasisNote = ''
        return
      }
      let wallet: ReturnType<typeof useMonadWallet> | undefined
      try {
        wallet = useMonadWallet()
        const quote = await client.defaultStampQuote?.({ wallet })
        if (
          sequence !== this.stampQuoteSequence ||
          revision !== accountStatus.revision ||
          client !== getRelayClient().directMessages ||
          chainIdentifier !== getRelayClient().chainIdentifier ||
          wallet !== useMonadWallet()
        )
          return
        if (quote?.status === 'available') {
          this.minimumStampWei = quote.minimumStamp
          this.minimumStampNetwork = chain.chainId
          this.defaultStampWei = quote.amount
          this.defaultStampFailure = ''
          if (quote.pricingBasis === 'configured-fallback') {
            this.defaultStampBasisNote = this.$t(
              'chatInput.fixedStampFallback',
              {
                amount: chain.toDisplayAmount(quote.amount),
                unit: chain.unit,
              },
            )
          } else {
            this.defaultStampBasisNote =
              quote.rateFeeCoverage && quote.rateFeeCoverage !== 'included'
                ? this.$t('walletPanel.avuFeesExcluded')
                : ''
          }
        } else {
          this.defaultStampWei = undefined
          this.defaultStampFailure = quote?.reason ?? 'unsupported'
        }
      } catch {
        if (
          sequence !== this.stampQuoteSequence ||
          revision !== accountStatus.revision ||
          client !== getRelayClient().directMessages ||
          chainIdentifier !== getRelayClient().chainIdentifier
        )
          return
        if (wallet && messagingState.status === 'ready') {
          try {
            if (wallet !== useMonadWallet()) return
          } catch {
            return
          }
        }
        this.defaultStampWei = undefined
        this.defaultStampFailure =
          messagingState.status === 'ready'
            ? 'missing-fee'
            : 'messaging-pending'
      }
    },
    /**
     * A brand-new account with nothing to spend that writes to someone it knows (the inviter,
     * an existing contact) sends a free (0) stamp instead of being blocked on the default.
     * Only an unset choice is filled, and it is taken back once money arrives.
     */
    syncZeroBalanceFreeStamp() {
      const target = this.conversation?.id || this.recipientAddress
      if (!target) return
      const explicit = this.chatStore?.getStampWei?.(target)
      const balance = this.availableBalanceWei
      if (this.autoFreeStampTargets.has(target)) {
        if (explicit !== 0n) {
          // Someone chose an amount since: it is theirs now.
          this.autoFreeStampTargets.delete(target)
        } else if (balance !== undefined && balance > 0n) {
          this.chatStore?.setStampWei?.({
            address: target,
            stampWei: undefined,
          })
          this.autoFreeStampTargets.delete(target)
        }
        return
      }
      if (
        explicit !== undefined ||
        balance !== 0n ||
        this.conversation?.kind === 'group' ||
        this.isEmailThread
      )
        return
      const peer = this.recipientAddress || this.address
      if (!peer || !this.contactStore?.isContact?.(peer)) return
      this.chatStore?.setStampWei?.({ address: target, stampWei: 0n })
      this.autoFreeStampTargets.add(target)
    },
    resetStampDefault() {
      const target = this.conversation?.id || this.recipientAddress
      if (target)
        this.chatStore?.setStampWei?.({ address: target, stampWei: undefined })
    },
    sanitizeStaleEmailStampOverride() {
      if (!this.isEmailThread) return
      const target = this.conversation?.id || this.recipientAddress
      const explicit = target
        ? this.chatStore?.getStampWei?.(target)
        : undefined
      if (explicit === undefined || explicit <= 0n) return
      const available = this.availableBalanceWei
      const base = this.defaultStampWei ?? 0n
      if (
        available !== undefined &&
        explicit > available &&
        explicit > base * 10n
      ) {
        this.resetStampDefault?.()
      }
    },
    async sendMessage(message: string) {
      if (this.stampUnavailable) {
        errorNotify(new Error(this.stampUnavailable), {
          safeMessage: this.stampUnavailable,
        })
        return
      }
      let wallet: ReturnType<typeof useMonadWallet>
      let recipient: string
      const chain = stampChainOf(this)
      let stampValue: bigint
      try {
        wallet = useMonadWallet()
        recipient = this.recipientAddress || this.address
        stampValue =
          this.conversation?.kind === 'group'
            ? 0n
            : chain.fromDisplayAmount(this.stampAmount)
      } catch (err) {
        notifySendFailure(err, chain, this)
        return
      }
      // The composer's default stamp is only the delivery fee; a stamp the user set is theirs.
      const stampIsDeliveryFee = this.isDefaultStampMode
      if (
        stampIsDeliveryFee &&
        stampValue > 0n &&
        this.minimumStampWei > 0n &&
        stampValue < this.minimumStampWei
      ) {
        stampValue = this.minimumStampWei
      }
      if (
        this.availableBalanceWei !== undefined &&
        stampValue > 0n &&
        stampValue > this.availableBalanceWei
      ) {
        const text = this.$t('chatInput.insufficientBalanceForStamp', {
          unit: chain.unit,
          need: formatDisplayNumber(chain, stampValue, 'up'),
          have: formatDisplayNumber(chain, this.availableBalanceWei, 'down'),
        })
        notifyInsufficientFundsWithReceive(text, this)
        return
      }
      const attachmentsToSend = this.attachments
      if (!message.trim() && attachmentsToSend.length === 0) {
        return
      }
      // The text and its pictures must fit one message. Refused here, before anything is paid:
      // the wallet would refuse an oversized message only after funding it.
      if (!fitsOneMessage(message, attachmentsToSend)) {
        const text = messageTooLargeText(message, attachmentsToSend, this.$t)
        errorNotify(new Error(text), { safeMessage: text })
        return
      }
      // Preflight fee check: refuse before queuing a Failed bubble or clearing the composer
      // when the known balance covers the stamp alone but not stamp + estimated network fee.
      if (this.availableBalanceWei !== undefined && stampValue > 0n) {
        const estimatedFee = await estimateStampNetworkFee(
          chain,
          recipient,
          stampValue,
        )
        if (
          estimatedFee !== undefined &&
          estimatedFee > 0n &&
          stampValue + estimatedFee > this.availableBalanceWei
        ) {
          notifyOutgoingFailureOutcome(
            'insufficient-funds',
            chain,
            this.$t,
            this,
          )
          return
        }
      }
      const rawPrice = this.getAcceptancePrice(recipient)
      const acceptancePrice =
        typeof rawPrice === 'number' && Number.isFinite(rawPrice)
          ? BigInt(Math.trunc(rawPrice))
          : typeof rawPrice === 'bigint'
            ? rawPrice
            : BigInt(defaultAcceptancePrice)
      // A message deliberately sent free is not a stamp that fell short: nothing is said.
      if (stampValue > 0n && stampValue < acceptancePrice) {
        insufficientStampNotify()
      }
      // Move the submitted text into the optimistic outbox bubble immediately. The user should
      // never be editing the contents of a message whose accounts and stamp payments are already
      // being prepared.
      const submittedMessage = message
      const replyDigestToSend = this.replyDigest
      this.activeSendCount = (this.activeSendCount || 0) + 1
      this.sendingMessage = true
      let releasedSending = false
      const releaseSending = () => {
        if (releasedSending) return
        releasedSending = true
        this.activeSendCount = Math.max(0, (this.activeSendCount || 1) - 1)
        if (this.activeSendCount === 0) {
          this.sendingMessage = false
        }
      }
      this.restoringDraft = true
      this.message = ''
      this.attachments = []
      this.replyDigest = null
      this.restoringDraft = false
      clearChatDraft(this.address)
      if (this.conversation?.id && this.conversation.id !== this.address) {
        clearChatDraft(this.conversation.id)
      }
      if (!this.isDefaultStampMode) {
        this.resetStampDefault?.()
      }

      // The reply, the text, then the pictures the text refers to by position.
      const items = composeChatItems(
        submittedMessage,
        attachmentsToSend,
        replyDigestToSend,
      )

      try {
        const sendPromise = this.sendDirectMessage({
          wallet,
          address: recipient,
          conversationId: this.conversation?.id,
          items,
          stampValue,
          ...(stampValue > 0n ? { stampNetwork: chain.chainId } : {}),
          stampIsDeliveryFee,
          discardOnPreflightInsufficientFunds: true,
          onPreparationProgress: (
            progress: DirectMessagePreparationProgress,
          ) => {
            this.showStampPreparation(progress)
            if (
              progress.stage === 'waiting-for-chain' ||
              progress.stage === 'waiting-for-payment'
            ) {
              releaseSending()
            }
          },
        })
        // Scroll immediately once the optimistic outbox bubble is inserted, rather than
        // waiting for the network send/confirmation round-trip to finish.
        this.bottom = true
        if (typeof this.pinScrollToBottom === 'function') {
          this.pinScrollToBottom()
        } else {
          this.scrollBottom?.()
        }
        const outcome = await sendPromise
        if (outcome && outcome.state === 'failed') {
          if (outcome.reason === 'insufficient-funds') {
            // Restore the composer draft if the user hasn't started typing a replacement
            // (and hasn't switched conversations) so they can adjust the stamp and resend.
            const stillSameTarget =
              (this.recipientAddress || this.address) === recipient
            if (
              stillSameTarget &&
              !this.message &&
              (!this.attachments || this.attachments.length === 0)
            ) {
              this.restoringDraft = true
              this.message = submittedMessage
              this.attachments = attachmentsToSend
              this.replyDigest = replyDigestToSend
              this.restoringDraft = false
              saveChatDraft(this.conversation?.id || this.address, {
                message: submittedMessage,
                attachments: attachmentsToSend,
                replyDigest: replyDigestToSend,
              })
            }
          }
          notifyOutgoingFailureOutcome(outcome.reason, chain, this.$t, this)
        }
      } catch (err) {
        // Send failures do not throw: the message stays in the conversation, marked failed with a
        // Retry and Discard (#269/#270). Only a precondition failure (e.g. an invalid recipient)
        // or a failure to store an already delivered message arrives here.
        notifySendFailure(err, chain, this)
        return
      } finally {
        releaseSending()
        if (this.activeSendCount === 0) {
          this.stampPreparationStatus = null
          this.sendingMessage = false
        }
        if (typeof this.refreshStampChain === 'function') {
          void this.refreshStampChain()
        }
        void Promise.resolve(fetchChainBalance(chain.chainId, true)).catch(
          () => undefined,
        )
      }
      // After message send, scroll to bottom if not already there
      if (!this.bottom) {
        this.$nextTick(this.buttonScrollBottom)
      }
    },
    async sendEmailReply(payload: EmailReply) {
      if (this.sendingMessage) {
        return
      }
      const conversation = this.chatStore.conversations[payload.conversationId]
      if (
        !conversation ||
        conversation.deletedAt ||
        this.conversation?.id !== conversation.id
      ) {
        const text = this.$t('chatInput.emailConversationUnavailable')
        errorNotify(new Error(text), { safeMessage: text })
        return
      }
      const originalName = conversation.name
      const recipient =
        payload.targetAddress || this.recipientAddress || this.address
      if (
        (conversation.verifiedGateway === true || payload.targetAddress) &&
        (!useSettingsStore().emailGatewayAddress ||
          !sameCanonicalAddress(
            recipient,
            useSettingsStore().emailGatewayAddress,
          ))
      ) {
        const text = this.$t('chatInput.emailGatewayUnavailableToSend')
        errorNotify(new Error(text), { safeMessage: text })
        return
      }
      if (this.stampUnavailable) {
        errorNotify(new Error(this.stampUnavailable), {
          safeMessage: this.stampUnavailable,
        })
        return
      }
      const chain = stampChainOf(this)
      let stampValue = chain.fromDisplayAmount(this.stampAmount)
      // The composer's default stamp is only the delivery fee; a stamp the user set is theirs.
      const stampIsDeliveryFee = this.isDefaultStampMode
      if (
        stampIsDeliveryFee &&
        stampValue > 0n &&
        this.minimumStampWei > 0n &&
        stampValue < this.minimumStampWei
      ) {
        stampValue = this.minimumStampWei
      }
      if (
        this.availableBalanceWei !== undefined &&
        stampValue > 0n &&
        stampValue > this.availableBalanceWei
      ) {
        const text = this.$t('chatInput.insufficientBalanceForStamp', {
          unit: chain.unit,
          need: formatDisplayNumber(chain, stampValue, 'up'),
          have: formatDisplayNumber(chain, this.availableBalanceWei, 'down'),
        })
        notifyInsufficientFundsWithReceive(text, this)
        return
      }
      this.activeSendCount = (this.activeSendCount || 0) + 1
      this.sendingMessage = true
      let releasedSending = false
      const releaseSending = () => {
        if (releasedSending) return
        releasedSending = true
        this.activeSendCount = Math.max(0, (this.activeSendCount || 1) - 1)
        if (this.activeSendCount === 0) {
          this.sendingMessage = false
        }
      }
      if (!this.isDefaultStampMode) {
        this.resetStampDefault?.()
      }
      let renamedDraft = false
      const applyDraftSubjectRename = () => {
        if (renamedDraft) return
        const emailItem = payload.items.find(it => it.type === 'email') as
          EmailItem | undefined
        const owner = this.chatStore.conversations[conversation.id]
        if (
          owner === conversation &&
          !owner.deletedAt &&
          owner.name === originalName &&
          emailItem?.subject?.trim() &&
          (!originalName ||
            originalName.includes('@') ||
            originalName === 'New Email' ||
            originalName.startsWith('Draft to'))
        ) {
          renamedDraft = true
          this.chatStore.renameConversation(conversation.id, emailItem.subject)
        }
      }
      try {
        const wallet = useMonadWallet()
        const outcome = await this.sendDirectMessage({
          wallet,
          address: recipient,
          conversationId: conversation.id,
          items: payload.items,
          stampValue,
          ...(stampValue > 0n ? { stampNetwork: chain.chainId } : {}),
          stampIsDeliveryFee,
          onPreparationProgress: (
            progress: DirectMessagePreparationProgress,
          ) => {
            this.showStampPreparation(progress)
            if (
              progress.stage === 'waiting-for-chain' ||
              progress.stage === 'waiting-for-payment'
            ) {
              applyDraftSubjectRename()
              releaseSending()
            }
          },
        })
        const sendOutcome = outcome as
          { state?: string; reason?: string } | null | undefined
        if (
          sendOutcome &&
          sendOutcome.state === 'failed' &&
          sendOutcome.reason === 'funds-in-pending-send'
        ) {
          // The money is in an earlier send's change that has not gone out yet: said plainly;
          // the email stays failed until the user retries it.
          const text = this.$t('outgoing.reasonFundsInPendingSendNoAmount')
          errorNotify(new Error(text), { safeMessage: text })
        } else if (sendOutcome && sendOutcome.state === 'failed') {
          const reason = sendOutcome.reason
          if (reason === 'insufficient-funds') {
            const text = this.$t('chatInput.emailSendInsufficientFunds', {
              unit: chain.unit,
            })
            notifyInsufficientFundsWithReceive(text, this)
          } else {
            // Only the reasons this app words are shown; any other reason stays generic.
            const text =
              reason === 'blocked'
                ? // An earlier stuck message holds the funds: the words a chat bubble shows.
                  this.$t('outgoing.reasonBlocked')
                : reason === 'stamp-below-fee'
                  ? this.$t('chatInput.emailSendStampBelowFee')
                  : undefined
            errorNotify(
              new Error(text ?? 'Failed to send email'),
              text ? { safeMessage: text } : {},
            )
          }
        } else {
          applyDraftSubjectRename()
        }
      } catch (err) {
        notifySendFailure(err, chain, this)
      } finally {
        releaseSending()
        if (this.activeSendCount === 0) {
          this.stampPreparationStatus = null
          this.sendingMessage = false
        }
        if (typeof this.refreshStampChain === 'function') {
          void this.refreshStampChain()
        }
        void Promise.resolve(fetchChainBalance(chain.chainId, true)).catch(
          () => undefined,
        )
      }
    },
    closeInlineComposerSheets(): boolean {
      const hadOpen =
        this.articleDialog ||
        this.invoiceDialog ||
        this.stealthDialog ||
        this.swapDialog ||
        this.blackjackDialog ||
        this.rpsDialog
      this.articleDialog = false
      this.invoiceDialog = false
      this.stealthDialog = false
      this.swapDialog = false
      this.blackjackDialog = false
      this.rpsDialog = false
      return hadOpen
    },
    openArticleDialog() {
      this.closeInlineComposerSheets()
      this.articleDialog = true
    },
    openInvoiceDialog() {
      this.closeInlineComposerSheets()
      this.invoiceDialog = true
    },
    openBlackjackDialog() {
      this.closeInlineComposerSheets()
      this.blackjackDialog = true
    },
    openRpsDialog() {
      this.closeInlineComposerSheets()
      this.rpsDialog = true
    },
    onStealthDialogOpenChange(open: boolean) {
      if (!open && !this.sendingMessage) {
        this.stealthDialog = false
      }
    },
    async openStealthDialog() {
      this.closeInlineComposerSheets()
      this.stealthReviewSequence += 1
      const sequence = this.stealthReviewSequence
      this.stealthReview = null
      this.stealthReviewedRequest = null
      this.stealthQuote = { status: 'pending' }
      this.stealthDialog = true
      try {
        const relayBaseUrl = loadMonadChainConfigFromEnv().relayBaseUrl
        const isTestnet = useSettingsStore().networkMode === 'testnet'
        const { options, unavailable } = await configuredStealthAssets({
          activeBalance: this.activeWalletBalance ?? undefined,
          isTestnet,
          // Only networks this relay serves: another could be neither checked nor sent.
          relayServes: chainIdentifier =>
            relayServesWalletRoute(relayBaseUrl, chainIdentifier),
        })
        if (!this.stealthDialog || sequence !== this.stealthReviewSequence)
          return
        this.stealthAssets = options
        if (options.length === 0 && unavailable.length > 0)
          console.error('No stealth payment asset is available', unavailable)
        this.stealthQuote =
          options.length > 0
            ? { status: 'idle' }
            : {
                status: 'error',
                message: this.$t('sendStealthDialog.notSent'),
              }
      } catch (error) {
        console.error(error)
        if (sequence === this.stealthReviewSequence)
          this.stealthQuote = {
            status: 'error',
            message: this.$t('sendStealthDialog.notSent'),
          }
      }
    },
    loadStealthAvailable(option: StealthAssetOption) {
      return stealthAvailableBalance(option)
    },
    async reviewStealthPayment(request: StealthDialogRequest) {
      const sequence = ++this.stealthReviewSequence
      const recipient = this.recipientAddress || this.address
      const conversationId = this.conversation?.id
      this.stealthReview = null
      this.stealthReviewedRequest = null
      if (request.address !== recipient || this.stampUnavailable) {
        // Both are app-authored and already localized.
        this.stealthQuote = {
          status: 'error',
          message: this.stampUnavailable || this.$t('chat.sendContextChanged'),
        }
        return
      }
      this.stealthQuote = { status: 'pending' }
      try {
        const chain = stampChainOf(this)
        let stampValue = 0n
        try {
          stampValue = chain.fromDisplayAmount(this.stampAmount || '0')
        } catch {
          stampValue = this.defaultStampWei ?? 0n
        }
        const contactKey = this.contact?.profile?.pubKey?.toBuffer?.()
        const effectiveRequest: StealthDialogRequest = {
          ...request,
          recipientSpendPublicKey:
            request.recipientSpendPublicKey ?? contactKey,
        }
        const captured = await reviewStealthPayment({
          request: effectiveRequest,
          stampValue,
          isCurrent: () =>
            sequence === this.stealthReviewSequence &&
            recipient === (this.recipientAddress || this.address) &&
            conversationId === this.conversation?.id,
        })
        if (!this.stealthDialog || sequence !== this.stealthReviewSequence)
          return
        this.stealthReview = markRaw(captured)
        this.stealthReviewedRequest = {
          ...request,
          asset: { ...request.asset },
        }
        this.stealthQuote = {
          status: 'ready',
          request: this.stealthReviewedRequest,
          payment: captured.quote,
          maxNativeFeeAtomic: captured.maxNativeFeeAtomic,
          stampValueAtomic: captured.stampValue,
          stampFeeAtomic: captured.stampFeeAtomic,
          stampUnit: chain.unit,
          stampDecimals: chain.decimals,
        }
      } catch (error) {
        // Reviewing only reads (quotes, balances, fees): nothing is signed or handed to anyone.
        // The provider's own text stays in the console; the dialog says what it means.
        console.error(error)
        if (sequence === this.stealthReviewSequence)
          this.stealthQuote = {
            status: 'error',
            message: notSentFailureMessage(
              error,
              () =>
                this.stealthAssets.find(
                  option => option.key === request.assetKey,
                ),
              (key, params) => this.$t(key, params ?? {}),
            ),
          }
      }
    },
    /** The financial owner saves the original signed payment; the message owner then binds
     * its complete sealed envelope before delivery and submits that same authorized operation. */
    async sendStealthPayment(
      intentOrRequest: ReviewedStealthDialogIntent | StealthDialogRequest,
    ) {
      if (this.sendingMessage) return
      let intent: ReviewedStealthDialogIntent
      if (!('quote' in intentOrRequest)) {
        this.sendingMessage = true
        try {
          await this.reviewStealthPayment(intentOrRequest)
        } finally {
          this.sendingMessage = false
        }
        const capturedFromReview = this.stealthReview
        const reviewedReq = this.stealthReviewedRequest
        if (
          !capturedFromReview ||
          !reviewedReq ||
          this.stealthQuote.status !== 'ready'
        ) {
          if (this.stealthQuote.status === 'error') {
            errorNotify(new Error(this.stealthQuote.message), {
              safeMessage: this.stealthQuote.message,
            })
          }
          return
        }
        intent = {
          ...reviewedReq,
          quote: capturedFromReview.quote,
          maxNativeFeeAtomic: capturedFromReview.maxNativeFeeAtomic,
          stampValue: capturedFromReview.stampValue,
        }
      } else {
        intent = intentOrRequest
      }
      const captured = this.stealthReview
      if (this.sendingMessage || !captured || !this.stealthReviewedRequest)
        return
      if (
        !sameStealthRequest(intent, this.stealthReviewedRequest) ||
        intent.quote.operationId !== captured.quote.operationId ||
        intent.maxNativeFeeAtomic !== captured.maxNativeFeeAtomic ||
        intent.stampValue !== captured.stampValue
      )
        return
      this.sendingMessage = true
      const recipient = this.recipientAddress || this.address
      const conversationId = this.conversation?.id
      let notSentMessage: string | undefined
      try {
        await sendReviewedStealthPayment(
          captured,
          intent.memo || undefined,
          async (prepared, item) => {
            this.stealthDialog = false
            return this.sendDirectMessage({
              wallet: captured.messagingWallet,
              address: recipient,
              conversationId,
              items: [item],
              stampValue: captured.stampValue,
              financialOperations: [
                {
                  chainIdentifier: prepared.chainIdentifier,
                  operationId: prepared.operationId,
                },
              ],
              onPreparationProgress: this.showStampPreparation,
            })
          },
        )
      } catch (error) {
        const key = sendFailureKey(error)
        // Money still in an earlier send's change: says how much, in the payment's native unit.
        const tiedUp = refusedForPendingSend(error)
          ? notSentFailureMessage(
              error,
              () =>
                this.stealthAssets.find(
                  option => option.key === intent.assetKey,
                ),
              (key, params) => this.$t(key, params ?? {}),
            )
          : undefined
        errorNotify(
          error,
          tiedUp ? { safeMessage: tiedUp } : { fallbackKey: key },
        )
        if (tiedUp) notSentMessage = tiedUp
        else if (error instanceof StealthPaymentNotSentError)
          notSentMessage = this.$t(key)
      } finally {
        this.stealthReview = null
        this.stealthReviewedRequest = null
        this.stealthQuote = { status: 'idle' }
        this.stampPreparationStatus = null
        this.sendingMessage = false
      }
      // Released before messaging adopted it: the dialog is still open and says why.
      if (notSentMessage && this.stealthDialog)
        this.stealthQuote = { status: 'error', message: notSentMessage }
      if (!this.bottom) this.$nextTick(this.buttonScrollBottom)
    },
    openSwapDialog() {
      this.closeInlineComposerSheets()
      this.swapDialog = true
    },
    messageReactions(payloadDigest: string) {
      return (
        this.conversationActions.reactions.get(
          (payloadDigest || '').toLowerCase(),
        ) ?? []
      )
    },
    messageEditedText(payloadDigest: string): string | undefined {
      const list = this.conversationActions.edits.get(
        (payloadDigest || '').toLowerCase(),
      )
      return list && list.length > 0 ? list[list.length - 1].text : undefined
    },
    isMessageEdited(payloadDigest: string): boolean {
      const list = this.conversationActions.edits.get(
        (payloadDigest || '').toLowerCase(),
      )
      return Boolean(list && list.length > 0)
    },
    messageRecallInfo(payloadDigest: string) {
      return this.conversationActions.recalls.get(
        (payloadDigest || '').toLowerCase(),
      )
    },
    isMessagePinned(payloadDigest: string): boolean {
      const lower = (payloadDigest || '').toLowerCase()
      return this.visiblePinnedDigests.some(d => d.toLowerCase() === lower)
    },
    isSystemEventAuthorized(payloadDigest: string): boolean {
      return this.conversationActions.authorizedSystemEvents.has(payloadDigest)
    },
    scrollToPinnedMessage() {
      const digest = this.activePinnedDigest
      if (!digest) return
      const found = this.messages.find(
        m => m.payloadDigest.toLowerCase() === digest.toLowerCase(),
      )
      this.scrollToMessage(found ? found.payloadDigest : digest)
    },
    cyclePinnedBanner() {
      if (this.visiblePinnedDigests.length <= 1) return
      this.pinnedCursorOffset =
        (this.pinnedCursorOffset + 1) % this.visiblePinnedDigests.length
    },
    async handleReactionAction({
      payloadDigest,
      emoji,
    }: {
      payloadDigest: string
      emoji: string
    }) {
      if (!payloadDigest || !emoji) return
      const own = this.ownAddress
      const pills = this.messageReactions(payloadDigest)
      const current = pills.find(p => p.emoji === emoji)
      const alreadyReacted = Boolean(
        own && current?.senders.some(s => sameCanonicalAddress(s, own)),
      )
      await this.sendFollowUpItems({
        items: [
          {
            type: 'reaction',
            targetDigest: payloadDigest.toLowerCase(),
            emoji,
            action: alreadyReacted ? 'remove' : 'add',
          },
        ],
        stampValueWei: 0n,
      })
    },
    async handlePinAction({
      payloadDigest,
      action,
    }: {
      payloadDigest: string
      action: 'pin' | 'unpin'
    }) {
      if (!payloadDigest || !this.canPinInCurrentChat) return
      const items: MessageItem[] = [
        {
          type: 'message-pin',
          targetDigest: payloadDigest.toLowerCase(),
          action,
        },
      ]
      if (this.conversation?.kind === 'group' && action === 'pin') {
        items.push({
          type: 'group-system-event',
          kind: 'message-pinned',
          ...(this.conversation.groupState?.epoch !== undefined
            ? { epoch: this.conversation.groupState.epoch }
            : {}),
        })
      }
      if (action === 'pin') {
        this.pinnedBannerCollapsed = false
        this.pinnedCursorOffset = 0
      }
      await this.sendFollowUpItems({ items, stampValueWei: 0n })
    },
    startMessageEdit({
      payloadDigest,
      text,
    }: {
      payloadDigest: string
      text: string
    }) {
      if (!payloadDigest) return
      if (!this.editingMessage) {
        this.savedDraftBeforeEdit = this.message
      }
      this.editingMessage = { payloadDigest, text }
      this.replyDigest = null
      this.restoringDraft = true
      this.message = text
      this.restoringDraft = false
      void this.$nextTick(() => this.focusComposeNow(true))
    },
    cancelMessageEdit() {
      if (!this.editingMessage) return
      const restored = this.savedDraftBeforeEdit
      this.editingMessage = null
      this.savedDraftBeforeEdit = ''
      this.restoringDraft = true
      this.message = restored
      this.restoringDraft = false
    },
    async submitMessageEdit({
      payloadDigest,
      text,
    }: {
      payloadDigest: string
      text: string
    }) {
      const trimmed = text.trim()
      if (!payloadDigest || !trimmed) return
      const sent = await this.sendFollowUpItems({
        items: [
          {
            type: 'message-edit',
            targetDigest: payloadDigest.toLowerCase(),
            text: trimmed,
          },
        ],
        stampValueWei: 0n,
      })
      if (sent) {
        const restored = this.savedDraftBeforeEdit
        this.editingMessage = null
        this.savedDraftBeforeEdit = ''
        this.restoringDraft = true
        this.message = restored
        this.restoringDraft = false
      }
    },
    async handleRecallAction({
      payloadDigest,
      reason,
    }: {
      payloadDigest: string
      reason: 'author-delete' | 'admin-delete'
    }) {
      if (!payloadDigest) return
      if (this.editingMessage?.payloadDigest === payloadDigest) {
        this.cancelMessageEdit()
      }
      await this.sendFollowUpItems({
        items: [
          {
            type: 'message-recall',
            targetDigest: payloadDigest.toLowerCase(),
            reason,
          },
        ],
        stampValueWei: 0n,
      })
    },
    // Shows the preparation stage of a send in the composer status line, translated --
    // only when a background on-chain funding transaction is genuinely in-flight.
    showStampPreparation(progress: DirectMessagePreparationProgress) {
      if (progress.stage === 'funding') {
        const chain = stampChainOf(this)
        this.stampPreparationStatus = this.$t('chat.stampPreparationFunding', {
          completed: progress.completed,
          total: progress.total,
          feeReserve: formatDisplayNumber(chain, progress.feeReserveWei),
          unit: chain.unit,
        })
      } else if (progress.stage === 'waiting-for-chain') {
        // The chain's node cannot be reached: a visible warning, and the send is queued.
        this.stampPreparationStatus = this.$t('chat.chainUnreachable')
      } else {
        this.stampPreparationStatus = null
      }
    },
    // Handles a plugin renderer's `sendFollowUp` emit (see ChatMessage.vue's own relay of it --
    // e.g. blackjack's Hit/Stand buttons, or the vendor-bot catalog's own Buy buttons) by feeding
    // arbitrary items through the exact same prepare-and-send pipeline `sendMessage` uses for free
    // text: same sendingMessage/stampPreparationStatus UX, same error handling. Deliberately
    // simpler than `sendMessage` in one respect -- no recovered-draft-confirmation flow, since a
    // button click isn't a resendable "draft" the way typed text is; a recovered-attempt error
    // here just surfaces as a plain notification instead.
    //
    // `stampValueWei` is all the money the message carries, as the renderer or game names it: a
    // bet, a purchase price (see `DigitalGoodsItem` on `@frank/cashweb/types/messages`), a
    // payout, or 0n for a move or command that pays nothing. A game or bot button always names
    // it; it is never the conversation's stamp, whose suggestion follows typed mail. Only content
    // a person writes (an attachment, a call invite, an article) leaves it out and is stamped
    // like typed text.
    async sendFollowUpItems({
      items,
      stampValueWei,
      stampNetwork,
      settled,
      operationId,
    }: {
      items: MessageItem[]
      stampValueWei?: bigint
      stampNetwork?: string
      /** The local key the message is sent under, when its sender derives one (an automatic
       * game step); otherwise a fresh one. */
      operationId?: string
      /** Called exactly once with whether the message was sent, so a renderer that spent money
       * on the click (a purchase) can hold its own in-flight guard until then. */
      settled?: (sent: boolean) => void
    }): Promise<boolean> {
      let sent = false
      try {
        sent = await this.sendFollowUpItemsUnsettled({
          items,
          stampValueWei,
          stampNetwork,
          operationId,
        })
        return sent
      } finally {
        // Exactly once, even if the send throws (a throw counts as not sent).
        settled?.(sent)
      }
    },
    async sendFollowUpItemsUnsettled({
      items,
      stampValueWei,
      stampNetwork,
      operationId,
    }: {
      items: MessageItem[]
      stampValueWei?: bigint
      stampNetwork?: string
      operationId?: string
    }): Promise<boolean> {
      if (this.sendingMessage) {
        return false
      }
      this.sendingMessage = true
      let outcome: OutgoingOutcome
      // Set only for a refusal this app words itself; wallet and relay failures stay generic.
      let appAuthoredFailure: string | undefined
      try {
        // Capture the displayed decision and its session before hand validation opens storage.
        if (stampValueWei === undefined && this.stampUnavailable) {
          appAuthoredFailure = this.stampUnavailable
          throw new Error(this.stampUnavailable)
        }
        const wallet = useMonadWallet()
        const relay = getRelayClient()
        const chainIdentifier = relay.chainIdentifier
        const client = relay.directMessages
        const revision = accountStatus.revision
        const peer = this.recipientAddress || this.address
        const conversationId = this.conversation?.id
        // A group message carries no stamp. A follow-up whose meaning is a payment (a purchase
        // priced as its stamp) is refused rather than silently sent for free.
        const groupConversation = this.conversation?.kind === 'group'
        if (groupConversation && (stampValueWei ?? 0n) !== 0n) {
          appAuthoredFailure = this.$t('chat.groupPaymentsUnsupported')
          throw new Error(appAuthoredFailure)
        }
        const chain = stampChainOf(this)
        if (stampNetwork !== undefined && stampNetwork !== chain.chainId) {
          appAuthoredFailure = this.$t('chat.sendContextChanged')
          throw new Error(appAuthoredFailure)
        }
        const stampValue = groupConversation
          ? 0n
          : (stampValueWei ?? chain.fromDisplayAmount(this.stampAmount))
        // Content a person writes is stamped like typed text: at the composer's default, only
        // the delivery fee. An amount the renderer or game names is the message's own.
        const stampIsDeliveryFee =
          stampValueWei === undefined && this.isDefaultStampMode
        const capturedItems = withStampOfferNetwork(
          items.slice(),
          chain.chainId,
        )
        const contextCurrent = () =>
          chain.chainId === stampChainOf(this).chainId &&
          revision === accountStatus.revision &&
          chainIdentifier === getRelayClient().chainIdentifier &&
          client === getRelayClient().directMessages &&
          wallet === useMonadWallet() &&
          peer === (this.recipientAddress || this.address) &&
          conversationId === this.conversation?.id
        const requireCurrentContext = () => {
          if (!contextCurrent()) {
            appAuthoredFailure = this.$t('chat.sendContextChanged')
            throw new Error(appAuthoredFailure)
          }
        }
        // Only the next saved hand action may leave this session. A changed session must
        // review the action again rather than choose another wallet after these awaits.
        const handItem = soleHandItem(capturedItems)
        if (handItem) {
          const memory = this.peerMessages
          const own = await getOwnCanonicalAddress()
          requireCurrentContext()
          const stillNext =
            !!own &&
            (await handItemStillNext({
              item: handItem,
              stampWei: stampValue,
              stampNetwork,
              own,
              peer,
              memory,
              stored: () => storedOutgoingMessages(peer),
            }))
          requireCurrentContext()
          if (!stillNext) {
            errorNotify(new Error(this.$t('blackjackP2p.notNext')), {
              safeMessage: this.$t('blackjackP2p.notNext'),
            })
            return false
          }
        }
        if (
          stampNetwork &&
          stampValue > 0n &&
          chain.chainId !== getRelayClient().chainIdentifier
        ) {
          const route = await selectOutgoingDmStampRoute()
          requireCurrentContext()
          if (route.kind !== 'lotus' || route.network !== stampNetwork) {
            appAuthoredFailure = this.$t('chat.sendContextChanged')
            throw new Error(appAuthoredFailure)
          }
          // A stamp funds a single native keyhash output. Quote that output shape with the
          // current coin selection before queuing; signing checks the actual fee again.
          await route.wallet.estimateFee({
            recipient: route.wallet.localReceiveAddress(),
            value: stampValue,
          })
        }
        requireCurrentContext()
        outcome = await this.sendDirectMessage({
          wallet,
          address: peer,
          conversationId,
          items: capturedItems,
          stampValue,
          ...(stampNetwork === undefined ? {} : { stampNetwork }),
          stampIsDeliveryFee,
          ...(operationId === undefined ? {} : { operationId }),
          onPreparationProgress: this.showStampPreparation,
        })
      } catch (err) {
        if (appAuthoredFailure) {
          errorNotify(err instanceof Error ? err : new Error(String(err)), {
            safeMessage: appAuthoredFailure,
          })
        } else {
          notifySendFailure(err, stampChainOf(this), this)
        }
        return false
      } finally {
        this.stampPreparationStatus = null
        this.sendingMessage = false
        if (typeof this.refreshStampChain === 'function') {
          void this.refreshStampChain()
        }
        void Promise.resolve(
          fetchChainBalance(stampChainOf(this).chainId, true),
        ).catch(() => undefined)
      }
      if (!this.bottom) {
        this.$nextTick(this.buttonScrollBottom)
      }
      // A failed send no longer throws (the message stays in the chat as failed, with Retry), so
      // the caller's "was it sent" answer must come from the outcome: only a delivered message,
      // or one whose payment is safely pending and will deliver on its own, counts. A failed one
      // is "not sent", which keeps a bet's unsent-wager record and a purchase's guard honest.
      return outcome.state === 'sent' || outcome.state === 'payment-pending'
    },
    // The challenge form's submit: build the challenge against this wallet's spendable balance
    // and send it as an ordinary message. A dealer's seed is kept on this device before its
    // commitment leaves it.
    cancelBlackjackPreparation() {
      this.blackjackPreparationSequence++
      this.blackjackPreparing = false
      this.blackjackDialog = false
    },
    async sendBlackjackChallenge({
      role,
      maxBetWei,
    }: {
      role: HandRole
      maxBetWei: bigint
    }) {
      if (
        this.blackjackPreparing ||
        this.sendingMessage ||
        !this.blackjackDialog
      )
        return
      const sequence = ++this.blackjackPreparationSequence
      this.blackjackPreparing = true
      const revision = accountStatus.revision
      const status = accountStatus.status
      const peer = this.recipientAddress || this.address
      const conversationId = this.conversation?.id
      const chain = getRelayClient()
      const currentStampChain = stampChainOf(this)
      const current = () =>
        sequence === this.blackjackPreparationSequence &&
        this.blackjackDialog &&
        revision === accountStatus.revision &&
        status === accountStatus.status &&
        chain === getRelayClient() &&
        currentStampChain.chainId === stampChainOf(this).chainId &&
        peer === (this.recipientAddress || this.address) &&
        conversationId === this.conversation?.id
      try {
        const wallet = useMonadWallet()
        const own = await getOwnCanonicalAddress()
        if (!current() || wallet !== useMonadWallet()) return
        if (role === 'dealer' && !own) {
          errorNotify(new Error(this.$t('blackjackP2p.challengeRefused')), {
            safeMessage: this.$t('blackjackP2p.challengeRefused'),
          })
          return
        }
        if (typeof this.refreshStampChain === 'function') {
          await this.refreshStampChain()
        }
        const usesActiveEvmChain =
          currentStampChain.chainId === getRelayClient().chainIdentifier
        const spendableWei = usesActiveEvmChain
          ? await wallet.getSpendableBalance?.()
          : (this.stampBalanceAtomic ?? undefined)
        if (!current() || wallet !== useMonadWallet()) return
        if (spendableWei === undefined) {
          errorNotify(new Error(this.$t('blackjackP2p.balanceUnknown')), {
            safeMessage: this.$t('blackjackP2p.balanceUnknown'),
          })
          return
        }
        const gameId = newGameId()
        const seed =
          role === 'dealer' ? newSeed(gameId, own ?? undefined) : undefined
        // A dealer's offer names its smallest bet (the stake rule every game shares) next to its
        // largest, so the player's app refuses a bet outside them before paying.
        const minimum = stakeMinimumWei(this.minimumStampWei)
        const built = buildChallenge({
          gameId,
          role,
          maxBetWei,
          paymentNetwork: currentStampChain.chainId || undefined,
          ...(role === 'dealer' && minimum > 0n && minimum <= maxBetWei
            ? { minBetWei: minimum }
            : {}),
          spendableWei,
          reserveWei: blackjackFeeReserve(
            usesActiveEvmChain ? 'evm' : 'lotus',
            this.minimumStampWei,
          ),
          seed,
        })
        if ('error' in built) {
          errorNotify(new Error(this.$t('blackjackP2p.challengeRefused')), {
            safeMessage: this.$t('blackjackP2p.challengeRefused'),
          })
          return
        }
        if (seed && own) saveSeed(own, peer, gameId, seed)
        // Stop preparation before closing: dialog hide may cancel preparation, never a message
        // already handed to the normal captured-context send/reconciliation pipeline.
        this.blackjackPreparing = false
        this.blackjackDialog = false
        // A challenge carries no money: the bet is the player's own later message.
        await this.sendFollowUpItems({
          items: blackjackItems(built.item),
          stampValueWei: 0n,
        })
      } catch (err) {
        if (current())
          errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        if (sequence === this.blackjackPreparationSequence)
          this.blackjackPreparing = false
      }
    },
    async sendDiceChallenge() {
      if (this.sendingMessage) return
      const peer = this.recipientAddress || this.address
      const own = (await getOwnCanonicalAddress()) ?? 'self'
      if (
        this.sendingMessage ||
        peer !== (this.recipientAddress || this.address)
      )
        return
      const built = buildDiceChallenge(own, peer)
      await this.sendFollowUpItems({ items: [built.item], stampValueWei: 0n })
    },
    async sendMentalPokerChallenge() {
      if (this.sendingMessage) return
      const peer = this.recipientAddress || this.address
      const own = (await getOwnCanonicalAddress()) ?? 'self'
      if (
        this.sendingMessage ||
        peer !== (this.recipientAddress || this.address)
      )
        return
      const built = buildMentalPokerChallenge({ own, peer, stakeWei: 0n })
      await this.sendFollowUpItems({ items: [built.item], stampValueWei: 0n })
    },
    async sendWebRtcCallInvite(options?: { withVideo?: boolean }) {
      if (this.sendingMessage) return
      const peer = this.recipientAddress || this.address
      const own = (await getOwnCanonicalAddress()) ?? 'self'
      if (
        this.sendingMessage ||
        peer !== (this.recipientAddress || this.address)
      )
        return
      const relayBaseUrl =
        loadMonadChainConfigFromEnv().relayBaseUrl?.trim() || undefined
      const controller = new WebRtcCallSessionController({
        localPeerId: own,
        remotePeerId: peer,
        relayBaseUrl,
      })
      let registeredCallId: string | null = null
      try {
        const { item, payload } = await controller.startOutgoingCall({
          withVideo: Boolean(options?.withVideo),
        })
        registeredCallId = payload.callId
        registerCallSessionController(payload.callId, controller)
        await this.sendFollowUpItems({ items: [item] })
      } catch (err) {
        if (registeredCallId) {
          unregisterCallSessionController(registeredCallId, controller)
        }
        controller.cleanup()
        const safeMessage = formatCallErrorMessage(err)
        errorNotify(err instanceof Error ? err : new Error(String(err)), {
          safeMessage,
        })
      }
    },
    async sendDetachedCallFollowUp({
      items,
      stampValueWei,
    }: {
      items: MessageItem[]
      stampValueWei?: bigint
    }) {
      const ctrl = this.detachedActiveCallController
      const peer =
        ctrl?.getRemotePeerId() || this.recipientAddress || this.address
      if (!peer || !items.length) return
      if (sameCanonicalAddress(peer, this.recipientAddress || this.address)) {
        await this.sendFollowUpItems({ items, stampValueWei })
        return
      }
      try {
        const wallet = useMonadWallet()
        const detachedStampValue = stampValueWei ?? this.minimumStampWei ?? 0n
        await this.sendDirectMessage({
          wallet,
          address: peer,
          items,
          stampValue: detachedStampValue,
          ...(detachedStampValue > 0n
            ? { stampNetwork: stampChainOf(this).chainId }
            : {}),
        })
      } catch (err) {
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      }
    },
    async sendRpsChallenge({
      move,
      wagerWei,
      stampNetwork,
    }: {
      move: RpsMove
      wagerWei?: bigint
      stampNetwork: string
    }) {
      if (this.sendingMessage || !this.rpsDialog) return
      const peer = this.recipientAddress || this.address
      const own = (await getOwnCanonicalAddress()) ?? 'self'
      if (
        this.sendingMessage ||
        !this.rpsDialog ||
        peer !== (this.recipientAddress || this.address) ||
        stampNetwork !== stampChainOf(this).chainId
      )
        return
      const built = buildRpsChallenge(
        own,
        peer,
        move,
        undefined,
        wagerWei ?? 0n,
      )
      this.rpsDialog = false
      // The challenge states the stake; the opponent's move pays it. The challenge pays nothing.
      await this.sendFollowUpItems({
        items: [built.item],
        stampValueWei: 0n,
        stampNetwork,
      })
    },
    async sendArticle(payload: ArticlePayload) {
      if (this.sendingMessage || !this.articleDialog) return
      const item = toArticleApplicationItem(payload)
      this.articleDialog = false
      await this.sendFollowUpItems({ items: [item] })
    },
    async sendInvoice({ item }: { item: ApplicationMessageItem }) {
      if (this.sendingMessage || !this.invoiceDialog) return
      this.invoiceDialog = false
      await this.sendFollowUpItems({ items: [item] })
    },
    openArticleReader(payload: ArticlePayload) {
      this.savedScrollPositionBeforeReader = this.lastScrollPosition
      this.activeReaderArticle = payload
    },
    closeArticleReader() {
      const savedScroll = this.savedScrollPositionBeforeReader
      this.activeReaderArticle = null
      void this.$nextTick(() => {
        const scrollArea = this.chatScroll
        if (scrollArea && savedScroll > 0) {
          scrollArea.setScrollPosition('vertical', savedScroll, 0)
        }
      })
    },
    // Dealer steps that involve no choice and pay nothing (deal, card, a reveal that owes
    // nothing) are sent without asking. Each position of a hand is attempted once per page
    // session; a failed send stays in the chat with its Retry.
    async runBlackjackDealer() {
      if (this.sendingMessage || this.resumingHand) return
      if (!this.peerMessages.some(m => m.items?.some(isAutomaticGameItem)))
        return
      const hasBlackjack = this.peerMessages.some(m =>
        m.items?.some(it => it.type === 'blackjack-hand'),
      )
      const own = await getOwnCanonicalAddress()
      if (!own || this.sendingMessage || this.resumingHand) return
      const peer = this.recipientAddress || this.address
      if (hasBlackjack) {
        // First finish what this user already decided: a hand message that was cut off (the
        // window closed mid-send) or failed counts as sent in the hand, so nothing else can
        // happen until it is delivered. Free steps are sent again; money is only settled.
        // While that is awaited no other trigger (watchers, a finished send) may pick a step.
        let wallet: ReturnType<typeof useMonadWallet>
        try {
          wallet = useMonadWallet()
        } catch {
          return
        }
        this.resumingHand = true
        let resumed: number
        try {
          resumed = await resumeHandMessages({
            store: this.chatStore as unknown as HandResumeStore,
            wallet,
            address: peer,
            own,
            messages: this.peerMessages,
            attempted: this.blackjackAttempted,
            // Without a quote, every positive stamp is money: settle its original attempt.
            // Free recovery still proceeds; no new default is invented.
            ordinaryStampWei:
              this.stampUnavailable || !this.stampAmount
                ? 0n
                : stampChainOf(this).fromDisplayAmount(this.stampAmount),
          })
        } finally {
          this.resumingHand = false
        }
        if (resumed > 0) {
          void this.runBlackjackDealer()
          return
        }
      }
      // Only the account's active device sends a step: every device computes the same one.
      const step = automaticGameSteps(this.peerMessages, own, peer, {
        activeDevice: this.activeDevice,
      }).find(candidate => !this.blackjackAttempted.has(candidate.key))
      const conversationId = this.conversation?.id
      if (!step || !conversationId || this.sendingMessage || this.resumingHand)
        return
      this.blackjackAttempted.add(step.key)
      // Acquire an ephemeral cross-device relay lease on `game:<conversationId>` so only one
      // open device/tab sends this automatic step. If another device already holds the lease,
      // skip cleanly and allow this device to retry later if needed.
      const leaseResult = await runWithAutomaticGameStepLease(
        { conversationId },
        async () => {
          if (this.sendingMessage || this.resumingHand) return false
          // Every automatic step pays nothing (see above), so it carries no stamp either. Its
          // message ID is derived from the step, so another device's copy of it is the same message.
          await this.sendFollowUpItems({
            items: [step.item],
            stampValueWei: 0n,
            operationId: automaticStepOperationId(conversationId, step.key),
          })
          return true
        },
      )
      if (!leaseResult.executed || !leaseResult.value) {
        this.blackjackAttempted.delete(step.key)
      }
    },
    /** The name of whoever sent this message: this user, or the message's own sender. */
    messageSenderName(msg: ChatMessage, index: number): string {
      if (this.chunkedMessages[index] === msg) {
        return this.chunkedMessageSenderNames[index] ?? 'unknown'
      }
      if (msg.outbound) return this.getProfile.profile?.name ?? 'unknown'
      return (
        this.attributions[index]?.sender.label ??
        this.getContactVuex(msg.senderAddress)?.profile?.name ??
        'unknown'
      )
    },
    openSenderProfile(address: string) {
      if (this.$router) void openContactProfile(this.$router, address)
    },
    setReply(payloadDigest: string | null) {
      this.replyDigest = payloadDigest
      if (payloadDigest) {
        this.$nextTick(() => {
          ;(
            this.$refs.chatInput as { focus?: () => void } | undefined
          )?.focus?.()
        })
      }
    },
    handleForwardClicked({
      payloadDigest,
    }: {
      address: string
      payloadDigest: string
    }) {
      const msg =
        this.messages.find(m => m.payloadDigest === payloadDigest) ||
        this.chatStore.messages[payloadDigest]
      if (msg) {
        this.messageToForward = msg
        this.forwardDialogOpen = true
      }
    },
    async handleForwardToContact(targetAddress: string) {
      this.forwardDialogOpen = false
      if (!this.messageToForward) {
        return
      }
      const itemsToSend = this.messageToForward.items
        .filter(item => item.type !== 'reply')
        .map(item => ({ ...item }))
      if (itemsToSend.length === 0) {
        return
      }
      this.sendingMessage = true
      try {
        const stampValue = this.chatStore.getStampWei(targetAddress)
        await this.sendDirectMessage({
          wallet: useMonadWallet(),
          address: targetAddress,
          items: itemsToSend,
          stampValue,
          onPreparationProgress: this.showStampPreparation,
        })
        const peer = this.recipientAddress || this.address
        if (targetAddress !== peer) {
          await openChat(this.$router, targetAddress)
        }
      } catch (err) {
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        this.stampPreparationStatus = null
        this.sendingMessage = false
        this.messageToForward = null
      }
      if (!this.bottom) {
        this.$nextTick(this.buttonScrollBottom)
      }
    },
    async retrySupersededMemberChange() {
      if (!this.conversation) return
      try {
        await this.chatStore.retrySupersededMemberChange(this.conversation.id)
      } catch (error) {
        errorNotify(error instanceof Error ? error : new Error(String(error)))
      }
    },
    async dismissSupersededMemberChange() {
      if (!this.conversation) return
      try {
        await this.chatStore.dismissSupersededMemberChange(this.conversation.id)
      } catch (error) {
        errorNotify(error instanceof Error ? error : new Error(String(error)))
      }
    },
    async retryGroupUpdates() {
      if (!this.conversation) return
      try {
        await this.chatStore.syncGroupConversation(this.conversation.id)
      } catch (error) {
        errorNotify(error, { fallbackKey: 'groupChat.syncFailed' })
      }
    },
    openGroupInfo(): void {
      if (this.conversation?.kind !== 'group' || !this.$router) return
      void Promise.resolve(
        this.$router.push({
          name: 'group-info',
          params: { address: this.conversation.id },
        }),
      ).catch(() => undefined)
    },
    refreshGroupJoinRequestsIfAdmin(): void {
      if (
        !this.canManageGroupJoinRequests ||
        !this.conversation?.id ||
        typeof this.chatStore?.refreshGroupJoinRequests !== 'function'
      ) {
        return
      }
      void this.chatStore
        .refreshGroupJoinRequests({ conversationId: this.conversation.id })
        .catch(() => undefined)
    },
    formatJoinRequestName(identityPubKeyHex: string): string | null {
      return resolveJoinRequestName(identityPubKeyHex, addr =>
        this.contactStore?.getContact?.(addr),
      )
    },
    formatJoinRequestAddress(identityPubKeyHex: string): string {
      return resolveJoinRequestAddress(identityPubKeyHex)
    },
    async refreshJoinFundPolicy() {
      const convId = this.conversation?.id
      if (!convId || !this.canManageGroupJoinRequests) return
      const homeRelay = this.conversation?.groupState?.homeRelay
      try {
        const policy = await getRelayEnrollmentPolicy(
          typeof homeRelay === 'string' ? homeRelay : undefined,
        )
        if (this.conversation?.id !== convId) return
        this.defaultJoinFundAtoms = defaultJoinRequestFundAtoms(policy)
      } catch {
        if (this.conversation?.id !== convId) return
        this.defaultJoinFundAtoms = defaultJoinRequestFundAtoms()
      }
      this.syncInlineJoinFundInput()
    },
    syncInlineJoinFundInput() {
      const resolved = resolveGroupJoinFundAtoms(
        this.conversation?.groupState?.joinRequestFundAtoms,
        this.defaultJoinFundAtoms,
      )
      this.inlineJoinFundInput = formatXpiAtoms(resolved)
    },
    async persistInlineJoinFundAmount() {
      const conversationId = this.conversation?.id
      if (!conversationId) return
      const trimmed = this.inlineJoinFundInput.trim()
      if (!trimmed) {
        if (typeof this.chatStore.setGroupJoinRequestFundAtoms === 'function') {
          await this.chatStore
            .setGroupJoinRequestFundAtoms({
              conversationId,
              fundAtoms: undefined,
            })
            .catch(() => undefined)
        }
        this.syncInlineJoinFundInput()
        return
      }
      const parsed = parseNonNegativeXpiAtoms(trimmed)
      if (parsed === null) {
        this.syncInlineJoinFundInput()
        return
      }
      if (typeof this.chatStore.setGroupJoinRequestFundAtoms === 'function') {
        await this.chatStore
          .setGroupJoinRequestFundAtoms({
            conversationId,
            fundAtoms: parsed.toString(),
          })
          .catch(() => undefined)
      }
      this.inlineJoinFundInput = formatXpiAtoms(parsed)
    },
    async approveGroupJoinRequestInline(
      req: GroupJoinRequestWire,
      fundAmountAtoms?: bigint,
    ) {
      const conversationId = this.conversation?.id
      if (!conversationId || this.joinRequestBusyIds[req.requestId]) return
      this.joinRequestBusyIds = {
        ...this.joinRequestBusyIds,
        [req.requestId]: true,
      }
      try {
        const memberAddress = joinRequestDirectoryAddress(req.identityPubKey)
        if (!memberAddress) throw new Error('Invalid joiner identity key')
        await this.chatStore.approveGroupJoinRequest({
          conversationId,
          request: req,
          memberAddress,
          ...(fundAmountAtoms !== undefined && fundAmountAtoms > 0n
            ? { fundAmountAtoms }
            : {}),
        })
      } catch (err) {
        if (
          err &&
          typeof err === 'object' &&
          (err as { name?: string }).name === 'GroupJoinRequestFundingError'
        ) {
          const cause = (err as { cause?: unknown }).cause
          const reason =
            cause instanceof Error ? cause.message : String(cause ?? '')
          const msg = this.$t('groupChat.approveFundedPartialError', {
            amount: formatXpiAtoms(fundAmountAtoms ?? 0n),
            unit: this.lotusUnit,
            reason,
          })
          errorNotify(new Error(msg))
        } else {
          errorNotify(err instanceof Error ? err : new Error(String(err)))
        }
      } finally {
        const next = { ...this.joinRequestBusyIds }
        delete next[req.requestId]
        this.joinRequestBusyIds = next
      }
    },
    async declineGroupJoinRequestInline(requestId: string) {
      const conversationId = this.conversation?.id
      if (!conversationId || this.joinRequestBusyIds[requestId]) return
      this.joinRequestBusyIds = {
        ...this.joinRequestBusyIds,
        [requestId]: true,
      }
      try {
        await this.chatStore.rejectGroupJoinRequest({
          conversationId,
          requestId,
        })
      } catch (err) {
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        const next = { ...this.joinRequestBusyIds }
        delete next[requestId]
        this.joinRequestBusyIds = next
      }
    },
    async decideGroupInvite(approve: boolean) {
      if (!this.conversation) return
      try {
        if (approve)
          await this.chatStore.approveGroupInvite(this.conversation.id)
        else await this.chatStore.declineGroupInvite(this.conversation.id)
      } catch (err) {
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      }
    },
    approveScreenerThread() {
      if (!this.conversation) return
      approveScreenerConversation(
        this.conversation,
        this.chatStore,
        this.contactStore,
      )
    },
    replyOnceScreenerThread() {
      if (!this.conversation) return
      this.screenerReplyOnceIds.add(this.conversation.id)
      this.focusReplyComposer()
    },
    dismissScreenerThread() {
      if (!this.conversation) return
      const nextTargetId = this.findAdjacentThreadId(1)
      dismissScreenerConversation(this.conversation, this.chatStore)
      // The dismissed thread gives way to the next one (as archiving does in a mail app): Back
      // does not reopen what was just dismissed.
      if (nextTargetId) {
        void openChat(this.$router, nextTargetId, { replace: true })
      }
    },
    focusReplyComposer() {
      if (this.isEmailThread) {
        const emailView = this.$refs.emailThreadView as
          { focusReply?: () => void } | undefined
        emailView?.focusReply?.()
        return
      }
      ;(this.$refs.chatInput as { focus?: () => void } | undefined)?.focus?.()
    },
    findAdjacentThreadId(direction: -1 | 1): string | null {
      const list = this.chatStore.getSortedChatOrder.filter(
        conversation => conversation.screenerStatus !== 'dismissed',
      )
      if (list.length === 0) return null
      const currentId = this.conversation?.id || this.address
      const currentIdx = list.findIndex(item => item.id === currentId)
      if (currentIdx === -1) {
        return list[0]?.id ?? null
      }
      const nextIdx = currentIdx + direction
      if (nextIdx < 0 || nextIdx >= list.length) return null
      return list[nextIdx]?.id ?? null
    },
    // Next/previous thread (j/k, the email thread arrows) is a conversation the user asked for,
    // as picking it in the list is: pushed, so Back walks back through the threads read.
    navigateThread(direction: -1 | 1) {
      const nextId = this.findAdjacentThreadId(direction)
      if (nextId) {
        void openChat(this.$router, nextId)
      }
    },
    navigateEmailThread(direction: 'next' | 'prev') {
      if (direction === 'next') this.navigateThread(1)
      else if (direction === 'prev') this.navigateThread(-1)
    },
    archiveCurrentThread() {
      if (this.isScreenerThread) {
        this.dismissScreenerThread()
        return
      }
      this.navigateThread(1)
    },
    handleTriageKeydown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (this.closeInlineComposerSheets()) {
          event.preventDefault()
          return
        }
        if (this.editingMessage) {
          event.preventDefault()
          this.cancelMessageEdit()
          return
        }
        if (this.replyDigest) {
          event.preventDefault()
          this.replyDigest = null
          return
        }
      }
      if (this.isEmailThread) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target) {
        const tag = target.tagName
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target.isContentEditable
        ) {
          return
        }
      }
      const key = event.key.toLowerCase()
      if (key === 'j') {
        event.preventDefault()
        this.navigateThread(1)
      } else if (key === 'k') {
        event.preventDefault()
        this.navigateThread(-1)
      } else if (key === 'r') {
        event.preventDefault()
        this.focusReplyComposer()
      } else if (key === 'e') {
        event.preventDefault()
        this.archiveCurrentThread()
      }
    },
  },
  computed: {
    activeStampChain(): ChainAdapter {
      return stampChainOf(this)
    },
    activeChainKey(): string {
      return stampChainOf(this).chainId
    },
    activeNetworkId(): string {
      // The network's native chain ID where its protocol has one; otherwise its canonical
      // identifier. Never another network's.
      const id = stampChainOf(this).chainId
      const nativeChainId = getChainConfig(id)?.nativeChainId
      return nativeChainId === undefined ? id : String(nativeChainId)
    },
    activeNativeSymbol(): string {
      return stampChainOf(this).unit
    },
    activeNativeDecimals(): number {
      return (
        getChainConfig(stampChainOf(this).chainId)?.nativeDecimals ??
        stampChainOf(this).decimals
      )
    },
    swapStampValue(): string {
      try {
        return stampChainOf(this)
          .fromDisplayAmount(this.stampAmount || '0')
          .toString()
      } catch {
        return ''
      }
    },
    participantRequests() {
      return this.conversation?.kind === 'direct'
        ? Object.values(this.conversation.pendingParticipantRequests ?? {})
        : []
    },
    isScreenerThread(): boolean {
      if (!this.conversation) return false
      if (this.screenerReplyOnceIds.has(this.conversation.id)) return false
      return isScreenerConversation(
        this.conversation,
        addr => Boolean(this.contactStore?.isContact?.(addr)),
        this.ownAddress,
      )
    },
    screenerStampSummary(): FormattedScreenerStamp {
      const totalWei = this.conversation
        ? getPendingScreenerStampValueWei(this.conversation)
        : 0n
      const chain = stampChainOf(this)
      const asset = chain.oracleAsset as
        keyof NonNullable<typeof this.oracle.current>['rates'] | undefined
      return formatScreenerStampValue(totalWei, {
        chain: {
          chainIdentifier: chain.chainId,
          unit: chain.unit,
          toDisplayAmount: atomic => chain.toDisplayAmount(atomic),
          fromDisplayAmount: display => chain.fromDisplayAmount(display),
        },
        avuRate: asset ? this.oracle?.current?.rates?.[asset] : undefined,
      })
    },
    effectiveDefaultStampWei(): bigint | undefined {
      const chain = stampChainOf(this)
      if (
        this.minimumStampNetwork !== undefined &&
        this.minimumStampNetwork !== chain.chainId
      ) {
        return undefined
      }
      return this.defaultStampWei
    },
    isDefaultStampMode(): boolean {
      const target = this.conversation?.id || this.recipientAddress
      return (
        !target ||
        this.chatStore.getStampWei(target, stampChainOf(this).chainId) ===
          undefined
      )
    },
    stampUnavailable(): string {
      if (this.conversation?.kind === 'group') return ''
      const target = this.conversation?.id || this.recipientAddress
      const chain = stampChainOf(this)
      const explicit = target
        ? this.chatStore.getStampWei(target, chain.chainId)
        : undefined
      if (
        explicit !== undefined &&
        explicit > 0n &&
        explicit < this.minimumStampWei
      ) {
        return this.$t('chatInput.stampBelowMinimum', {
          amount: chain.toDisplayAmount(this.minimumStampWei),
          unit: chain.unit,
        })
      }
      if (
        !this.isDefaultStampMode ||
        this.effectiveDefaultStampWei !== undefined
      )
        return ''
      // A fresh quote can be pending before it has supplied a failure reason.
      if (!this.defaultStampFailure)
        return this.$t('chatInput.stampQuoteUnavailable')
      return this.$t('chatInput.stampQuoteUnavailableReason', {
        reason: this.$t(
          `chatInput.stampQuoteReasons.${this.defaultStampFailure}`,
        ),
      })
    },
    isStampUnavailablePending(): boolean {
      const target = this.conversation?.id || this.recipientAddress
      const explicit = target
        ? this.chatStore.getStampWei(target, stampChainOf(this).chainId)
        : undefined
      if (
        explicit !== undefined &&
        explicit > 0n &&
        explicit < this.minimumStampWei
      ) {
        return false
      }
      if (
        !this.isDefaultStampMode ||
        this.effectiveDefaultStampWei !== undefined
      ) {
        return false
      }
      if (!this.defaultStampFailure) {
        return true
      }
      if (
        this.defaultStampFailure === 'messaging-pending' &&
        !this.messagingState.reason
      ) {
        return true
      }
      return false
    },
    zeroBalanceFreeStampHint(): boolean {
      const target = this.conversation?.id || this.recipientAddress
      return (
        Boolean(target) &&
        this.autoFreeStampTargets.has(target) &&
        this.chatStore?.getStampWei?.(target) === 0n
      )
    },
    isEmailThread(): boolean {
      if (this.conversation?.kind === 'email') {
        return true
      }
      // An email item makes this an email thread only when we or the peer sent it.
      return this.peerMessages.some(m => m.items?.some(i => i.type === 'email'))
    },
    bannerClearanceStyle(): { paddingTop: string } | undefined {
      return this.bannerClearance > 0
        ? { paddingTop: `${this.bannerClearance}px` }
        : undefined
    },
    messageScrollMarginStyle(): { scrollMarginTop: string } | undefined {
      return this.bannerClearance > 0
        ? { scrollMarginTop: `${this.bannerClearance}px` }
        : undefined
    },
    /** What one message to this group pays its host, with its unit; empty for a direct chat
     * or until the host has said. */
    groupWritePriceLabel(): string {
      const conv = this.conversation
      return conv?.kind === 'group'
        ? groupWritePriceViewLabel(conv.groupState?.writePrice)
        : ''
    },
    conversation(): Conversation | null {
      const byIdOrAddress =
        this.chatStore.conversations[this.address] ??
        (isChainAddress(this.address)
          ? (this.chatStore.chats[toChainDisplayAddress(this.address)] ??
            resolveIdentityKeyInRecord(
              this.chatStore.chats,
              toChainDisplayAddress(this.address),
            )?.value)
          : null)
      if (byIdOrAddress) return byIdOrAddress
      const active = this.chatStore.activeConversation
      if (
        active &&
        (active.id === this.address ||
          (isChainAddress(this.address) &&
            sameCanonicalAddress(active.address, this.address)))
      ) {
        return active
      }
      return null
    },
    recipientAddress(): string {
      if (this.conversation?.address) {
        return this.conversation.address
      }
      if (
        this.conversation?.participants &&
        this.conversation.participants.length > 0
      ) {
        const nonSelf = this.conversation.participants.find(
          p => !sameCanonicalAddress(p, this.ownAddress),
        )
        return nonSelf || this.conversation.participants[0]
      }
      const isEmailWithoutAddress =
        this.conversation?.kind === 'email' ||
        this.messages.some(
          m =>
            (m.outbound ||
              sameCanonicalAddress(m.senderAddress, this.address)) &&
            m.items?.some(i => i.type === 'email'),
        )
      if (isEmailWithoutAddress) {
        try {
          const settingsStore = useSettingsStore()
          return settingsStore.emailGatewayAddress
        } catch {
          return ''
        }
      }
      return this.address
    },
    contact() {
      return this.getContactVuex(this.recipientAddress)
    },
    conversationTopic(): string {
      return this.conversation?.topic || this.conversation?.name || ''
    },
    peerName(): string {
      if (this.conversation?.name) {
        return this.conversation.name
      }
      if (this.conversation?.topic) {
        return this.conversation.topic
      }
      return this.getContactVuex(this.recipientAddress)?.profile?.name ?? ''
    },
    messages(): ChatMessage[] {
      return this.conversation?.messages ?? []
    },
    conversationActions() {
      return projectConversationActions(this.conversation)
    },
    isCurrentUserGroupAdmin(): boolean {
      if (
        this.conversation?.kind !== 'group' ||
        !this.conversation.groupState ||
        !this.ownAddress
      ) {
        return false
      }
      return (
        this.conversation.groupState.roster?.some(
          m =>
            m.role === 'admin' &&
            sameCanonicalAddress(m.address, this.ownAddress),
        ) === true
      )
    },
    canManageGroupJoinRequests(): boolean {
      return Boolean(
        this.conversation?.kind === 'group' &&
        this.conversation.membershipStatus === 'joined' &&
        (this.isCurrentUserGroupAdmin ||
          this.conversation.groupState?.groupSecretKeyHex),
      )
    },
    pendingJoinRequests(): GroupJoinRequestWire[] {
      return this.conversation?.groupState?.pendingJoinRequests ?? []
    },
    visiblePendingJoinRequests(): GroupJoinRequestWire[] {
      return this.pendingJoinRequests.slice(0, 3)
    },
    hiddenPendingJoinRequestCount(): number {
      return Math.max(
        0,
        this.pendingJoinRequests.length -
          this.visiblePendingJoinRequests.length,
      )
    },
    pendingJoinRequestCount(): number {
      return this.pendingJoinRequests.length
    },
    showPendingJoinRequestsBanner(): boolean {
      return this.canManageGroupJoinRequests && this.pendingJoinRequestCount > 0
    },
    lotusUnit(): string {
      return activeLotusUnit()
    },
    effectiveInlineJoinFundAtoms(): bigint {
      const parsed = parseNonNegativeXpiAtoms(this.inlineJoinFundInput)
      if (parsed !== null) return parsed
      return resolveGroupJoinFundAtoms(
        this.conversation?.groupState?.joinRequestFundAtoms,
        this.defaultJoinFundAtoms,
      )
    },
    inlineApproveAndFundLabel(): string {
      return this.$t('groupChat.approveAndFundJoinRequestBtn', {
        amount: formatXpiAtoms(this.effectiveInlineJoinFundAtoms),
        unit: this.lotusUnit,
      })
    },
    canPinInCurrentChat(): boolean {
      if (!this.conversation) return true
      if (this.conversation.kind === 'group') {
        return (
          this.conversation.membershipStatus === 'joined' &&
          this.isCurrentUserGroupAdmin
        )
      }
      return !this.isEmailThread
    },
    canAdminDeleteInCurrentChat(): boolean {
      return (
        this.conversation?.kind === 'group' &&
        this.conversation.membershipStatus === 'joined' &&
        this.isCurrentUserGroupAdmin
      )
    },
    visiblePinnedDigests(): string[] {
      return this.conversationActions.pinnedDigests.filter(
        d => !this.conversationActions.recalls.has(d.toLowerCase()),
      )
    },
    effectivePinnedIndex(): number {
      const len = this.visiblePinnedDigests.length
      if (len === 0) return 0
      const newestIdx = len - 1
      return (((newestIdx - this.pinnedCursorOffset) % len) + len) % len
    },
    activePinnedDigest(): string | null {
      if (this.visiblePinnedDigests.length === 0) return null
      return this.visiblePinnedDigests[this.effectivePinnedIndex] ?? null
    },
    activePinnedPreview(): string {
      const digest = this.activePinnedDigest
      if (!digest) return ''
      const edited = this.messageEditedText(digest)
      if (edited) return edited
      const target = this.messages.find(
        m => m.payloadDigest.toLowerCase() === digest.toLowerCase(),
      )
      if (
        !target ||
        !Array.isArray(target.items) ||
        target.items.length === 0
      ) {
        return digest.slice(0, 12)
      }
      const textItem = target.items.find(it => it.type === 'text')
      if (textItem && textItem.type === 'text') return textItem.text
      return messageItems.previewText(target.items[0])
    },
    visibleMessages(): ChatMessage[] {
      const hidden = this.conversationActions.hiddenActionDigests
      const filtered = this.messages.filter(
        m =>
          !hidden.has(m.payloadDigest) && !isSilentActionOnlyMessage(m.items),
      )
      // Keep failed/pending outgoing bubbles at their chronological timestamp so newly sent
      // messages do not jump upward above older failed bubbles when they confirm.
      return filtered.length <= 1 ? filtered : [...filtered].sort(byDisplayTime)
    },
    /** This is the account's active device (`stores/leader.ts`). */
    activeDevice(): boolean {
      return useLeaderStore().isActiveMaster
    },
    /** What this user and the conversation's peer sent. A game is between those two; what
     * anyone else posted into the conversation is not one of its moves. */
    peerMessages(): ChatMessage[] {
      const peer = this.recipientAddress || this.address
      return this.messages.filter(
        message =>
          message.outbound || sameCanonicalAddress(message.senderAddress, peer),
      )
    },
    /** More than two people are in this conversation, so each message must say who sent it. */
    isGroup(): boolean {
      return isGroupConversation(
        this.conversation?.participants,
        this.ownAddress,
        this.conversation?.address,
      )
    },
    senders(): Map<string, SenderIdentity> {
      if (!this.isGroup) return new Map()
      return conversationSenders(
        this.conversation,
        this.ownAddress,
        this.contactStore,
        this.chunkedMessages,
        this.$t('groupChat.unnamedMember'),
      )
    },
    unknownGroupSenderAddresses(): string[] {
      if (!this.isGroup) return []
      const candidates = new Set<string>()
      for (const participant of this.conversation?.participants ?? []) {
        if (
          participant &&
          !sameCanonicalAddress(participant, this.ownAddress)
        ) {
          candidates.add(participant)
        }
      }
      for (const msg of this.chunkedMessages) {
        if (
          !msg.outbound &&
          msg.senderAddress &&
          !sameCanonicalAddress(msg.senderAddress, this.ownAddress)
        ) {
          candidates.add(msg.senderAddress)
        }
      }
      return Array.from(candidates).filter(addr => {
        if (this.contactStore.isContact?.(addr)) return false
        const name = this.contactStore.getContactProfile?.(addr)?.name?.trim()
        return (
          !name ||
          name === 'Loading...' ||
          isRawEvmAddress(name) ||
          isShortenedRawEvmAddress(name)
        )
      })
    },
    /** One entry per shown message; all empty in a two-person chat. */
    attributions(): Array<BubbleAttribution | undefined> {
      if (!this.isGroup) return []
      return attributeMessages(this.chunkedMessages, this.senders)
    },
    /** Precomputed sender display names per shown message so keystrokes in Chat.vue do not re-run contact lookups for every message row. */
    chunkedMessageSenderNames(): string[] {
      const ownName = this.getProfile.profile?.name ?? 'unknown'
      const names = new Array<string>(this.chunkedMessages.length)
      const bySender = new Map<string, string>()
      for (let i = 0; i < this.chunkedMessages.length; i++) {
        const msg = this.chunkedMessages[i]
        if (msg.outbound) {
          names[i] = ownName
          continue
        }
        const attributed = this.attributions[i]?.sender.label
        if (attributed) {
          names[i] = attributed
          continue
        }
        const addr = msg.senderAddress
        let cached = bySender.get(addr)
        if (cached === undefined) {
          cached = this.getContactVuex(addr)?.profile?.name ?? 'unknown'
          bySender.set(addr, cached)
        }
        names[i] = cached
      }
      return names
    },
    /** These are this user's own notes: what is sent from here goes to nobody else. */
    recipientIsSelf(): boolean {
      return sameCanonicalAddress(this.recipientAddress, this.ownAddress)
    },
    /** Who a message sent from here goes to. */
    recipientName(): string {
      return (
        senderOf(this.senders, this.recipientAddress)?.label ??
        this.shortAddress(this.recipientAddress)
      )
    },
    chunkedMessages() {
      // TODO: Improve stacking logic e.g. long durations between messages prevent stacking
      // TODO: Optimize this by progressively constructing it
      if (!this.visibleMessages) {
        return []
      }

      const length = Math.min(this.visibleMessages.length, this.messagesToShow)
      const start = this.visibleMessages.length - length
      const end = this.visibleMessages.length

      return this.visibleMessages.slice(start, end)
    },
    detachedActiveCallController(): WebRtcCallSessionController | null {
      void this.activeCallRegistryTick
      const activeControllers = getActiveCallSessionControllers()
      if (activeControllers.length === 0) return null
      const visibleCallIds = new Set<string>()
      for (const msg of this.chunkedMessages) {
        if (!Array.isArray(msg.items)) continue
        for (const item of msg.items) {
          const payload = extractWebRtcCallPayload(item)
          if (payload?.callId && payload.action === 'invite') {
            visibleCallIds.add(payload.callId)
          }
        }
      }
      for (const ctrl of activeControllers) {
        const callId = ctrl.getSnapshot().callId
        if (!visibleCallIds.has(callId)) {
          return ctrl
        }
      }
      return null
    },
    /** What the active stamp wallet reports as its balance (its own send checks use it);
     * undefined while unknown. */
    availableBalanceWei(): bigint | undefined {
      if (
        this.stampBalanceAtomic !== null &&
        this.stampBalanceAtomic !== undefined
      ) {
        return this.stampBalanceAtomic
      }
      if (stampChainOf(this).chainId === getRelayClient().chainIdentifier) {
        return this.activeWalletBalance ?? undefined
      }
      return undefined
    },
    peerStampSuggestion(): PeerStampSuggestionResult | undefined {
      if (this.isEmailThread || this.effectiveDefaultStampWei === undefined)
        return undefined
      // What a bot's messages carry is the money of its games and shop (payouts, refunds, a
      // faucet's grant), and a bot never pays more for an answer than it was paid: there is no
      // stamp level to converge with, so a bot is offered the default stamp.
      const peerIsBot = this.contact?.profile?.isBot === true
      return computePeerStampSuggestion({
        messages: peerIsBot ? [] : (this.peerMessages ?? []),
        defaultStampWei: this.effectiveDefaultStampWei,
        minimumStampWei: this.minimumStampWei ?? 0n,
      })
    },
    suggestedStampWei(): bigint | undefined {
      return (
        this.peerStampSuggestion?.suggestedStampWei ??
        this.effectiveDefaultStampWei
      )
    },
    lastPeerStampWei(): bigint | undefined {
      return this.peerStampSuggestion?.lastReceivedWei
    },
    isSuggestedIncrease(): boolean {
      return Boolean(
        this.isDefaultStampMode &&
        this.peerStampSuggestion?.isSuggestedIncrease,
      )
    },
    /** The stamp the next message carries, in the chain's display unit. It is the user's own
     * per-message override for this conversation (zero is a free message), else the converged
     * geometric suggestion for the peer (#820). */
    stampAmount: {
      set(stampAmount: string | number | null | undefined) {
        // An empty box or half-typed text is not an amount: the last valid one stands.
        const text = String(stampAmount ?? '').trim()
        if (!text) return
        const chain = stampChainOf(this)
        let rawAmount: bigint
        try {
          rawAmount = chain.fromDisplayAmount(text)
        } catch {
          return
        }
        if (rawAmount < 0n) return
        const target = this.conversation?.id || this.recipientAddress
        if (!target) return
        this.chatStore.setStampWei({
          address: target,
          stampWei: rawAmount,
          stampNetwork: chain.chainId,
        })
      },
      get(): string {
        const target = this.conversation?.id || this.recipientAddress
        const chain = stampChainOf(this)
        const explicit = target
          ? this.chatStore.getStampWei(target, chain.chainId)
          : undefined
        const chosen = explicit ?? this.suggestedStampWei
        return chosen === undefined ? '' : chain.toDisplayAmount(chosen)
      },
    },
  },
  watch: {
    // Another conversation in the same page (/chat/<a> -> /chat/<b>). A watcher, not
    // `beforeRouteUpdate`: the router calls that guard on whatever instance its record holds
    // when the guard's turn comes, and ChatLayout can unmount this page earlier in the same
    // navigation (it shows the info view or the "conversation not found" page instead), so the
    // guard ran with `this` null. A watcher stops with the page.
    '$route.params.address'(next: unknown) {
      if (typeof next === 'string' && next) this.openRouteAddress(next)
    },
    'conversation.id': {
      immediate: true,
      handler(_id: string | undefined, previous: string | undefined) {
        if (previous !== undefined) {
          this.sanitizeStaleEmailStampOverride()
          this.attemptedGroupSenderRefreshes.clear()
          if (typeof this.contactStore?.refresh === 'function') {
            for (const addr of this.unknownGroupSenderAddresses) {
              const key = addr.trim().toLowerCase()
              if (!key || this.attemptedGroupSenderRefreshes.has(key)) continue
              this.attemptedGroupSenderRefreshes.add(key)
              void this.contactStore.refresh(addr)
            }
          }
        }
        this.syncZeroBalanceFreeStamp()
        // Opening a group asks its host what one write costs now.
        const conv = this.conversation
        if (conv?.kind === 'group' && conv.groupState)
          void this.chatStore
            .refreshGroupWritePrice(conv.id)
            .catch(() => undefined)
      },
    },
    'availableBalanceWei': {
      immediate: true,
      handler() {
        this.sanitizeStaleEmailStampOverride()
        this.syncZeroBalanceFreeStamp()
      },
    },
    'contact'() {
      this.syncZeroBalanceFreeStamp()
    },
    'unknownGroupSenderAddresses': {
      immediate: true,
      handler(addresses: string[]) {
        if (
          !addresses.length ||
          typeof this.contactStore?.refresh !== 'function'
        ) {
          return
        }
        for (const addr of addresses) {
          const key = addr.trim().toLowerCase()
          if (!key || this.attemptedGroupSenderRefreshes.has(key)) continue
          this.attemptedGroupSenderRefreshes.add(key)
          void this.contactStore.refresh(addr)
        }
      },
    },
    'recipientAddress'() {
      this.syncZeroBalanceFreeStamp()
    },
    'defaultStampWei'() {
      this.sanitizeStaleEmailStampOverride()
    },
    'messagingState.status'() {
      void this.refreshMinimumStamp()
    },
    'accountStatus.revision'() {
      void this.refreshMinimumStamp()
    },
    'accountStatus.status'() {
      void this.refreshMinimumStamp()
    },
    'oracle.current': {
      immediate: true,
      handler(_next: unknown, prev: unknown) {
        const asset = stampChainOf(this).oracleAsset as
          keyof NonNullable<typeof this.oracle.current>['rates'] | undefined
        setStampOracleRate(
          asset ? this.oracle?.current?.rates?.[asset] : undefined,
        )
        if (prev !== undefined) void this.refreshMinimumStamp()
      },
    },
    'activeStampChain.chainId'() {
      void this.refreshMinimumStamp()
    },
    'chatStore.composeFocusRequest': {
      deep: true,
      handler(
        req:
          { conversationId: string | null; nonce: number } | null | undefined,
      ) {
        if (!req || req.nonce <= this.lastHandledFocusNonce) return
        this.expectingWindowFocusUntil = Date.now() + 2000
        if (this.matchesConversation(req.conversationId)) {
          this.lastHandledFocusNonce = req.nonce
          this.scheduleComposeFocus(true)
        }
      },
    },
    'chatStore.activeConversationId'(newActiveId: string | null | undefined) {
      if (newActiveId && this.matchesConversation(newActiveId)) {
        const req = this.chatStore?.composeFocusRequest
        const force = Boolean(
          req &&
          req.nonce > this.lastHandledFocusNonce &&
          this.matchesConversation(req.conversationId),
        )
        if (force && req) {
          this.lastHandledFocusNonce = req.nonce
        }
        this.scheduleComposeFocus(force)
      }
    },
    'address'(newAddr: string, oldAddr: string) {
      if (oldAddr && oldAddr !== newAddr && !this.restoringDraft) {
        saveChatDraft(oldAddr, {
          message: this.message,
          attachments: this.attachments,
          replyDigest: this.replyDigest,
        })
      }
      const nextDraft = loadChatDraft(newAddr)
      this.restoringDraft = true
      this.message = nextDraft?.message ?? ''
      this.attachments = nextDraft?.attachments ?? []
      this.replyDigest = nextDraft?.replyDigest ?? null
      this.restoringDraft = false
      // Selection follows the committed route (the router's afterEach), in one place: a second
      // writer here raced the AppRuntime watcher that opens the selected conversation.
      void this.refreshMinimumStamp()
      void this.refreshGroupJoinRequestsIfAdmin()
      this.syncInlineJoinFundInput()
      void this.refreshJoinFundPolicy()
      // Another conversation opens on its newest message, wherever the last one was left.
      this.editingMessage = null
      this.savedDraftBeforeEdit = ''
      this.pinnedBannerCollapsed = false
      this.pinnedCursorOffset = 0
      this.followBottom = true
      this.$nextTick(() => this.pinScrollToBottom())
      const req = this.chatStore?.composeFocusRequest
      const force = Boolean(
        req &&
        req.nonce > this.lastHandledFocusNonce &&
        this.matchesConversation(req.conversationId),
      )
      if (force && req) {
        this.lastHandledFocusNonce = req.nonce
      }
      this.focusComposeOnOpen(force)
      void this.runBlackjackDealer()
    },
    'message'() {
      if (this.restoringDraft) return
      saveChatDraft(this.address, {
        message: this.message,
        attachments: this.attachments,
        replyDigest: this.replyDigest,
      })
    },
    'replyDigest'() {
      if (this.restoringDraft) return
      saveChatDraft(this.address, {
        message: this.message,
        attachments: this.attachments,
        replyDigest: this.replyDigest,
      })
    },
    'attachments': {
      deep: true,
      handler() {
        if (this.restoringDraft) return
        saveChatDraft(this.address, {
          message: this.message,
          attachments: this.attachments,
          replyDigest: this.replyDigest,
        })
      },
    },
    'messages.length'(newLen: number, oldLen: number) {
      // Scroll to bottom if user was already there.
      this.scrollBottom()
      void this.runBlackjackDealer()
      if (newLen && oldLen !== undefined && newLen > oldLen) {
        const newMsgs = this.messages.slice(oldLen)
        const hasIncomingConfirmedStamps = newMsgs.some(
          msg =>
            !msg.outbound &&
            msg.status === 'confirmed' &&
            ((msg.stampValueWei !== undefined && msg.stampValueWei > 0n) ||
              (msg.stampPayments !== undefined &&
                msg.stampPayments.length > 0)),
        )
        if (hasIncomingConfirmedStamps) {
          void this.refreshBalance?.()
        }
      }
    },
    'sendingMessage'(sending: boolean) {
      if (!sending) void this.runBlackjackDealer()
    },
    // This device became the account's active one: it sends the steps still owed.
    'activeDevice'(active: boolean) {
      if (active) void this.runBlackjackDealer()
    },
    'canManageGroupJoinRequests': {
      immediate: true,
      handler(canManage: boolean) {
        if (canManage) {
          void this.refreshGroupJoinRequestsIfAdmin()
          void this.refreshJoinFundPolicy()
        }
      },
    },
    'conversation.groupState.joinRequestFundAtoms'() {
      this.syncInlineJoinFundInput()
    },
    'conversation.groupState.homeRelay'() {
      if (this.canManageGroupJoinRequests) {
        void this.refreshJoinFundPolicy()
      }
    },
    'pendingJoinRequests': {
      immediate: true,
      handler(requests: GroupJoinRequestWire[]) {
        if (typeof this.contactStore?.refresh !== 'function') return
        for (const req of requests) {
          const addr = joinRequestDirectoryAddress(req.identityPubKey)
          if (addr) {
            void this.contactStore.refresh(addr).catch(() => undefined)
          }
        }
      },
    },
    'active'(newActive) {
      if (!newActive) {
        return
      }
      // Scroll to bottom only if the view was effectively in it's initial state.
      this.scrollBottom()
      // TODO: Scroll to last unread
    },
  },
})
</script>

<style lang="scss" scoped>
:deep() .message-color {
  background-color: var(--q-message-color);
}
:deep() .message-color-sent {
  background-color: var(--q-message-color-sent);
}
.chat-container {
  display: flex;
  flex-direction: column;
  // legacy UI's `.column` wraps. With the phone keyboard up, a footer (an open action sheet and
  // the composer) taller than what is left wrapped into a second column off to the right,
  // outside the clipped chat: the sheet vanished and only the messages stayed in view.
  flex-wrap: nowrap;
  flex: 1 1 0%;
  width: 100%;
  height: 100%;
  max-height: 100%;
  min-height: 0;
  overflow: hidden;
}

.chat-container > :deep(.ui-page-container) {
  display: flex;
  flex-direction: column;
  flex: 1 1 0% !important;
  min-height: 0 !important;
  height: auto !important;
  max-height: 100% !important;
  padding-bottom: 0 !important;
  overflow: hidden;
}

.chat-pinned-banner {
  border-bottom: 1px solid rgba(128, 128, 128, 0.2);
  background: var(--q-chat-pinned-bg, rgba(25, 118, 210, 0.06));
}

.chat-pinned-banner__jump {
  background: none;
  border: 0;
  padding: 2px 4px;
  color: inherit;
  font: inherit;
  cursor: pointer;
  min-width: 0;
}

// The banners take what they need; the conversation (chat page, email thread, reader) the rest.
.chat-banners {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.chat-container > :deep(.ui-page-container > :not(.chat-banners)) {
  flex: 1 1 0%;
  min-height: 0;
}

.chat-container > :deep(.ui-page-container > .ui-page) {
  height: auto !important;
  max-height: 100% !important;
  min-height: 0 !important;
}

.chat-banner-overlay {
  z-index: 1;
}

.chat-floating-webrtc-call {
  position: absolute;
  top: 12px;
  right: 16px;
  z-index: 1400;
  max-width: min(380px, calc(100% - 32px));
}

.chat-group-recipient {
  display: flex;
  align-items: center;
  opacity: 0.85;
}

// The composer is in the chat column, which the shell already positions beside the drawer.
// Scoped, `.chat-container > .chat-footer` is (0,3,0): it must outrank the global
// `.q-layout .q-footer { bottom: var(--frank-kb-offset) !important }` (0,2,0), or with the iOS
// keyboard open that `bottom` would lift the in-flow composer a keyboard-height too high.
.chat-container > .chat-footer,
.chat-container > .chat-input-bar {
  position: relative !important;
  top: auto !important;
  bottom: auto !important;
  left: auto !important;
  right: auto !important;
  // It may shrink (never below the composer): with an action sheet open and the phone keyboard
  // up, the sheet scrolls inside what is left instead of pushing the footer out of the column.
  flex: 0 1 auto !important;
  display: flex;
  flex-direction: column;
  max-height: 100%;
  width: auto !important;
  min-height: 64px;
  box-sizing: border-box;
  transform: none !important;
}

.chat-inline-sheet {
  max-height: min(72vh, 560px);
  // In the footer's column: gives up height first, then scrolls (a scroll box's minimum is 0).
  flex: 0 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  border-top: 1px solid rgba(128, 128, 128, 0.2);
}

.chat-inline-sheet-card {
  width: 100%;
  max-width: 560px;
  margin: 0 auto;
  border-radius: 14px;
}

:deep(.chat-input-toolbar) {
  min-height: 64px;
  padding-top: 8px;
  padding-bottom: max(8px, env(safe-area-inset-bottom, 0px));
  padding-left: max(14px, env(safe-area-inset-left, 0px));
  padding-right: max(14px, env(safe-area-inset-right, 0px));
  align-items: center;
  overflow: visible;
}

// Plain descendant selectors: in scoped styles `:global(x) .y` compiles to just `x`, which
// styled <html> itself. The composer toolbar's own keyboard rule lives in ChatInput.vue.
html.frank-keyboard-open .chat-footer,
html.frank-keyboard-open .chat-input-bar {
  min-height: 52px;
}

:deep(.chat-send-btn) {
  align-self: center;
}

:deep() .q-message-text--sent {
  border-radius: 18px 18px 4px 18px !important;
}

:deep() .q-message-text--received {
  border-radius: 18px 18px 18px 4px !important;
}

.screener-triage-banner {
  background: rgba(245, 158, 11, 0.12);
  border-top: 1px solid rgba(245, 158, 11, 0.25);
  border-bottom: 1px solid rgba(245, 158, 11, 0.35);
  z-index: 2;
  min-width: 0;
  flex-wrap: wrap;
  row-gap: 6px;
  column-gap: 8px;
}

.screener-triage-banner__title {
  min-width: 0;
  flex: 1 1 180px;
}

.screener-triage-banner__actions {
  min-width: 0;
  flex-wrap: wrap;
}

.chat-join-requests-banner__content {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  min-width: 0;
}

.chat-join-requests-banner__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.chat-join-requests-banner__header-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.chat-join-fund-inline {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.chat-join-fund-inline__label,
.chat-join-fund-inline__unit {
  white-space: nowrap;
  opacity: 0.82;
}

.chat-join-fund-inline__input {
  width: 56px;
  padding: 2px 6px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, currentColor 24%, transparent);
  background: transparent;
  color: inherit;
  font-size: 12px;
  text-align: right;
}

.chat-join-requests-banner__review {
  flex-shrink: 0;
  white-space: nowrap;
}

.chat-join-requests-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.chat-join-request-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  padding: 2px 0;
}

.chat-join-request-identity {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
}

.chat-join-request-name,
.chat-join-request-address {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.chat-join-request-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  flex-shrink: 0;
}

.chat-join-request-action-btn {
  flex-shrink: 0;
  white-space: nowrap;
}

.chat-join-requests-more {
  opacity: 0.78;
}
</style>
