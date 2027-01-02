<template>
  <div class="column full-height overflow-hidden">
    <UiPageContainer class="col full-height overflow-hidden">
      <UiPage class="group-info-page q-pa-sm" :style-fn="pageStyle">
        <UiBanner
          v-if="!conversation"
          role="alert"
          data-test="group-info-unavailable"
        >
          {{ $t('chatList.conversationNotFound') }}
        </UiBanner>
        <UiCard v-if="conversation" flat bordered data-test="group-info-page">
          <UiCardSection class="row items-center justify-between q-pb-sm">
            <div class="row items-center q-gutter-sm">
              <UiAvatar
                rounded
                :color="displayedAvatarSrc ? undefined : 'primary'"
                :text-color="displayedAvatarSrc ? undefined : 'white'"
                :icon="displayedAvatarSrc ? undefined : 'group'"
                size="44px"
                data-test="group-info-avatar"
              >
                <img
                  v-if="displayedAvatarSrc"
                  :src="displayedAvatarSrc"
                  data-test="group-info-avatar-img"
                />
              </UiAvatar>
              <div>
                <div class="text-h6" data-test="group-info-name">
                  {{ conversation.name || $t('groupChat.groupInfoTitle') }}
                </div>
                <div
                  v-if="conversation.groupState?.description"
                  class="text-caption group-info-muted"
                  data-test="group-info-description"
                >
                  {{ conversation.groupState.description }}
                </div>
                <UiBadge
                  color="primary"
                  outline
                  :label="$t('groupChat.epochBadge', { epoch: currentEpoch })"
                  data-test="group-info-epoch"
                />
              </div>
            </div>
            <UiButton
              v-if="isSelfAdmin && conversation.membershipStatus === 'joined'"
              flat
              dense
              no-caps
              size="sm"
              icon="edit"
              color="primary"
              :label="$t('groupChat.editProfileBtn')"
              data-test="group-edit-profile-toggle"
              @click="toggleEditProfile"
            />
          </UiCardSection>

          <UiCardSection
            v-if="editingProfile && isSelfAdmin"
            class="group-info-section"
            data-test="group-edit-profile-section"
          >
            <div
              class="group-edit-avatar-row"
              data-test="group-edit-avatar-row"
            >
              <button
                type="button"
                class="group-edit-avatar-trigger"
                :disabled="busy"
                :aria-label="$t('groupChat.changeAvatarBtn')"
                data-test="group-edit-avatar-preview-btn"
                @click="triggerAvatarPicker"
              >
                <UiAvatar
                  rounded
                  :color="pendingAvatarSrc ? undefined : 'primary'"
                  :text-color="pendingAvatarSrc ? undefined : 'white'"
                  :icon="pendingAvatarSrc ? undefined : 'group'"
                  size="56px"
                  data-test="group-edit-avatar-preview"
                >
                  <img
                    v-if="pendingAvatarSrc"
                    :src="pendingAvatarSrc"
                    data-test="group-edit-avatar-preview-img"
                  />
                </UiAvatar>
                <span class="group-edit-avatar-badge" aria-hidden="true">
                  <UiIcon name="add_a_photo" size="14px" />
                </span>
              </button>
              <div class="group-edit-avatar-controls">
                <input
                  ref="avatarFileInput"
                  type="file"
                  accept="image/webp,image/png,image/jpeg"
                  class="hidden"
                  data-test="group-avatar-file-input"
                  @change="onAvatarFileSelected"
                />
                <UiButton
                  outline
                  dense
                  no-caps
                  size="sm"
                  color="primary"
                  icon="add_a_photo"
                  :disable="busy"
                  :label="$t('groupChat.changeAvatarBtn')"
                  data-test="group-avatar-upload-btn"
                  @click="triggerAvatarPicker"
                />
                <UiButton
                  v-if="pendingAvatarSrc"
                  flat
                  dense
                  no-caps
                  size="sm"
                  color="negative"
                  icon="delete"
                  :disable="busy"
                  :label="$t('groupChat.removeAvatarBtn')"
                  data-test="group-avatar-remove-btn"
                  @click="removePendingAvatar"
                />
              </div>
            </div>
            <UiInput
              v-model="editName"
              filled
              dense
              :label="$t('groupChat.groupNameLabel')"
              data-test="group-edit-name-input"
            />
            <UiInput
              v-model="editDescription"
              filled
              dense
              :label="$t('groupChat.groupDescriptionLabel')"
              :placeholder="$t('groupChat.groupDescriptionPlaceholder')"
              maxlength="512"
              data-test="group-edit-description-input"
            />
            <div
              class="group-edit-actions"
              data-test="group-edit-profile-actions"
            >
              <UiButton
                color="primary"
                unelevated
                dense
                no-caps
                size="sm"
                :disable="busy || !editName.trim()"
                :loading="busy"
                :label="$t('groupChat.saveProfileBtn')"
                data-test="group-save-profile-btn"
                @click="saveProfile"
              />
              <UiButton
                flat
                dense
                no-caps
                size="sm"
                :label="$t('groupChat.cancel')"
                data-test="group-edit-profile-cancel"
                @click="cancelEditProfile"
              />
            </div>
          </UiCardSection>

          <UiSeparator />
          <UiBanner
            v-if="conversation.membershipStatus === 'removed'"
            class="q-pa-sm"
            role="status"
            data-test="group-info-removed"
          >
            {{ $t('groupChat.removedBanner') }}
          </UiBanner>
          <UiBanner
            v-else-if="
              conversation.groupState?.pendingEpoch ||
              conversation.groupState?.syncFailed
            "
            class="q-pa-sm"
            role="status"
          >
            {{
              conversation.groupState?.pendingEpoch
                ? $t('groupChat.epochPending')
                : $t('groupChat.syncFailed')
            }}
          </UiBanner>
          <UiCardSection class="group-info-meta">
            <div class="group-info-field">
              <div class="text-caption group-info-muted">
                {{ $t('groupChat.groupIdLabel') }}
              </div>
              <div
                class="font-mono text-caption break-word"
                data-test="group-info-id"
              >
                {{ groupIdDisplay }}
              </div>
            </div>

            <div class="group-info-field">
              <div class="text-caption group-info-muted">
                {{ $t('groupChat.hostingRelayLabel') }}
              </div>
              <div
                class="font-mono text-caption break-word"
                data-test="group-info-relay"
              >
                {{ hostingRelayDisplay }}
              </div>
            </div>

            <div class="group-info-field">
              <div class="row items-center justify-between no-wrap">
                <div>
                  <div class="text-caption group-info-muted">
                    {{ $t('groupChat.writePriceLabel') }}
                  </div>
                  <div class="text-caption" data-test="group-info-write-price">
                    {{ writePriceDisplay || $t('groupChat.writePriceUnknown') }}
                  </div>
                </div>
                <UiButton
                  v-if="canSetPrice && !editingPrice"
                  flat
                  dense
                  no-caps
                  size="sm"
                  icon="edit"
                  color="primary"
                  :label="$t('groupChat.editWritePriceBtn')"
                  data-test="group-write-price-edit-toggle"
                  @click="startEditPrice"
                />
              </div>
            </div>

            <div
              v-if="canSetPrice && editingPrice"
              class="group-info-inline-action items-end"
              data-test="group-write-price-row"
            >
              <UiInput
                v-model="newPrice"
                :disable="confirmingRaise"
                filled
                dense
                class="group-info-inline-action__input"
                inputmode="decimal"
                :label="
                  $t('groupChat.changeWritePriceLabel', { unit: priceUnit })
                "
                :error="Boolean(priceError)"
                :error-message="
                  priceError ? $t(priceError.key, priceError.values ?? {}) : ''
                "
                data-test="group-write-price-input"
                @keydown.enter.prevent="requestPriceChange"
              />
              <UiButton
                color="primary"
                unelevated
                dense
                no-caps
                class="group-info-inline-action__btn"
                :disable="newPriceWei === undefined || busy"
                :loading="busy"
                :label="$t('groupChat.saveWritePriceBtn')"
                data-test="group-write-price-btn"
                @click="requestPriceChange"
              />
              <UiButton
                flat
                dense
                no-caps
                class="group-info-inline-action__btn"
                :disable="busy"
                :label="$t('groupChat.cancel')"
                data-test="group-write-price-cancel-btn"
                @click="cancelEditPrice"
              />
            </div>
            <!-- The typed price, read back in the network's unit with what it is now. -->
            <div
              v-if="canSetPrice && editingPrice && newPriceWei !== undefined"
              class="text-caption"
              data-test="group-write-price-preview"
            >
              {{
                $t('groupChat.writePricePreview', {
                  price: newPriceDisplay,
                  current: writePriceDisplay,
                })
              }}
            </div>
            <div
              v-if="refusalText"
              class="text-caption text-negative"
              role="alert"
              data-test="group-info-price-refused"
            >
              {{ $t(refusalText.key, refusalText.values ?? {}) }}
            </div>

            <!-- A large raise is confirmed first: every member pays it for every message. -->
            <section v-if="confirmingRaise" aria-live="polite">
              <UiCard flat bordered data-test="group-write-price-confirm">
                <UiCardSection class="text-h6">
                  {{ $t('groupChat.writePriceRaiseTitle') }}
                </UiCardSection>
                <UiCardSection class="q-pt-none">
                  {{
                    $t('groupChat.writePriceRaiseBody', {
                      current: writePriceDisplay,
                      price: newPriceDisplay,
                    })
                  }}
                </UiCardSection>
                <UiCardActions align="right">
                  <UiButton
                    flat
                    no-caps
                    :label="$t('groupChat.cancel')"
                    data-test="group-write-price-confirm-cancel"
                    @click="confirmingRaise = false"
                  />
                  <UiButton
                    flat
                    no-caps
                    color="primary"
                    :label="$t('groupChat.changeWritePriceBtn')"
                    data-test="group-write-price-confirm-btn"
                    @click="confirmRaise"
                  />
                </UiCardActions>
              </UiCard>
            </section>
          </UiCardSection>

          <UiSeparator />

          <UiCardSection>
            <div class="row items-center justify-between q-mb-sm">
              <div class="text-subtitle2" data-test="group-members-heading">
                {{
                  $t('groupChat.membersHeading', { count: memberRows.length })
                }}
              </div>
              <UiButton
                flat
                dense
                no-caps
                size="sm"
                icon="sync"
                color="primary"
                :loading="busy"
                :label="$t('groupChat.syncGroupBtn')"
                data-test="sync-group-btn"
                @click="syncGroup"
              />
            </div>

            <UiList bordered separator dense class="rounded-borders">
              <UiListItem
                v-for="member in memberRows"
                :key="member.address"
                class="group-info-member-row"
                data-test="group-member-row"
              >
                <button
                  v-if="!member.isSelf"
                  type="button"
                  class="group-info-member-trigger"
                  data-test="group-member-info-btn"
                  @click="openMemberProfile(member.address)"
                >
                  <div class="row items-center q-gutter-xs">
                    <span class="text-weight-medium">{{
                      member.label || $t('groupChat.unnamedMember')
                    }}</span>
                    <UiBadge
                      v-if="member.isAdmin"
                      color="secondary"
                      :label="$t('groupChat.adminBadge')"
                      data-test="group-member-admin-badge"
                    />
                  </div>
                  <div
                    v-if="member.shortAddr"
                    class="text-caption font-mono group-info-muted"
                    data-test="group-member-address"
                  >
                    {{ member.shortAddr }}
                  </div>
                </button>
                <div v-else>
                  <div class="row items-center q-gutter-xs">
                    <span class="text-weight-medium">{{
                      member.label || $t('groupChat.unnamedMember')
                    }}</span>
                    <span class="text-caption group-info-muted">
                      {{ $t('groupChat.youSuffix') }}
                    </span>
                    <UiBadge
                      v-if="member.isAdmin"
                      color="secondary"
                      :label="$t('groupChat.adminBadge')"
                      data-test="group-member-admin-badge"
                    />
                  </div>
                  <div
                    v-if="member.shortAddr"
                    class="text-caption font-mono group-info-muted"
                    data-test="group-member-address"
                  >
                    {{ member.shortAddr }}
                  </div>
                </div>
                <template v-if="!member.isSelf" #side>
                  <div class="group-info-member-actions">
                    <UiButton
                      flat
                      dense
                      no-caps
                      size="sm"
                      color="primary"
                      icon="chat"
                      :label="$t('groupChat.messageMemberBtn')"
                      data-test="message-member-btn"
                      @click.stop="messageMember(member.address)"
                    />
                    <UiButton
                      flat
                      dense
                      no-caps
                      size="sm"
                      icon="person"
                      :label="$t('groupChat.viewMemberProfileBtn')"
                      data-test="view-member-profile-btn"
                      @click.stop="openMemberProfile(member.address)"
                    />
                    <UiButton
                      v-if="canPromoteMember(member)"
                      flat
                      dense
                      no-caps
                      size="sm"
                      color="primary"
                      icon="verified_user"
                      :disable="busy"
                      :label="$t('groupChat.promoteAdminBtn')"
                      data-test="promote-group-admin-btn"
                      @click.stop="promoteAdmin(member.address)"
                    />
                    <UiButton
                      v-if="canDemoteMember(member)"
                      flat
                      dense
                      no-caps
                      size="sm"
                      color="warning"
                      icon="shield"
                      :disable="busy"
                      :label="$t('groupChat.demoteAdminBtn')"
                      data-test="demote-group-admin-btn"
                      @click.stop="demoteAdmin(member.address)"
                    />
                    <UiButton
                      v-if="canRemoveMember(member)"
                      flat
                      dense
                      no-caps
                      size="sm"
                      color="negative"
                      icon="person_remove"
                      :disable="busy"
                      :label="$t('groupChat.removeMemberBtn')"
                      data-test="remove-group-member-btn"
                      @click.stop="pendingRemoval = member"
                    />
                  </div>
                </template>
              </UiListItem>
            </UiList>

            <!-- Removing a member cannot be undone from here: the user confirms it first. -->
            <section v-if="pendingRemoval" aria-live="polite">
              <UiCard flat bordered data-test="remove-member-confirm">
                <UiCardSection class="text-h6">
                  {{ $t('groupChat.removeMemberConfirmTitle') }}
                </UiCardSection>
                <UiCardSection class="q-pt-none">
                  {{
                    $t('groupChat.removeMemberConfirmBody', {
                      member:
                        pendingRemoval?.label || $t('groupChat.unnamedMember'),
                      group: conversation.name || $t('groupChat.unnamedGroup'),
                    })
                  }}
                </UiCardSection>
                <UiCardActions align="right">
                  <UiButton
                    flat
                    no-caps
                    :label="$t('groupChat.cancel')"
                    data-test="remove-member-cancel"
                    @click="pendingRemoval = null"
                  />
                  <UiButton
                    flat
                    no-caps
                    color="negative"
                    :label="$t('groupChat.removeMemberConfirmBtn')"
                    data-test="remove-member-confirm-btn"
                    @click="confirmRemoval"
                  />
                </UiCardActions>
              </UiCard>
            </section>

            <div
              v-if="conversation.membershipStatus === 'joined' && isSelfAdmin"
              class="group-info-inline-action items-end q-mt-md"
              data-test="group-invite-member-row"
            >
              <ContactAddressInput
                v-model="inviteeAddress"
                mode="picker"
                :entries="inviteDirectoryEntries"
                :exclude-addresses="conversation.participants ?? []"
                :label="$t('groupChat.inviteMemberLabel')"
                :action-label="$t('groupChat.inviteMemberBtn')"
                :busy="busy"
                input-data-test="invite-group-member-input"
                button-data-test="invite-group-member-btn"
                @select="onSelectInvitee"
              />
            </div>
          </UiCardSection>

          <template
            v-if="isSelfAdmin && conversation.membershipStatus === 'joined'"
          >
            <UiSeparator />

            <UiCardSection
              class="group-info-section"
              data-test="group-invite-link-section"
            >
              <div class="row items-center justify-between">
                <div class="text-subtitle2">
                  {{ $t('groupChat.inviteLinkHeading') }}
                </div>
                <UiButton
                  v-if="!activeInvite"
                  flat
                  dense
                  no-caps
                  size="sm"
                  color="primary"
                  icon="link"
                  :disable="busy"
                  :label="$t('groupChat.createInviteLinkBtn')"
                  data-test="create-group-invite-btn"
                  @click="createInviteLink"
                />
              </div>

              <div
                v-if="activeInvite"
                class="group-invite-link-row"
                data-test="group-invite-link-row"
              >
                <div
                  class="group-invite-link-pill font-mono text-caption"
                  :title="activeInvite.url"
                  data-test="group-invite-url"
                >
                  {{ activeInvite.url }}
                </div>
                <UiButton
                  class="group-invite-link-action"
                  flat
                  round
                  dense
                  size="sm"
                  color="primary"
                  icon="content_copy"
                  :aria-label="$t('groupChat.copyInviteLinkBtn')"
                  :title="$t('groupChat.copyInviteLinkBtn')"
                  data-test="copy-group-invite-btn"
                  @click="copyInviteLink"
                />
                <UiButton
                  class="group-invite-link-action"
                  flat
                  round
                  dense
                  size="sm"
                  color="primary"
                  icon="qr_code_2"
                  :aria-label="$t('groupChat.showInviteQrBtn')"
                  :title="$t('groupChat.showInviteQrBtn')"
                  data-test="show-group-invite-qr-btn"
                  @click="showInviteQrDialog = true"
                />
                <UiButton
                  class="group-invite-link-action"
                  flat
                  dense
                  no-caps
                  size="sm"
                  color="negative"
                  icon="delete"
                  :disable="busy"
                  :label="$t('groupChat.revokeInviteLinkShortBtn')"
                  data-test="revoke-group-invite-btn"
                  @click="revokeInviteLink"
                />
              </div>

              <div
                v-if="activeInvite"
                class="group-invite-auto-approve-row"
                data-test="group-invite-auto-approve-row"
              >
                <UiSwitch
                  :model-value="autoApproveInviteLink"
                  :disable="busy"
                  :label="$t('groupChat.autoApproveInviteLinkLabel')"
                  :aria-label="$t('groupChat.autoApproveInviteLinkLabel')"
                  data-test="group-auto-approve-toggle"
                  @update:model-value="toggleAutoApproveInviteLink"
                />
                <div class="text-caption group-info-muted">
                  {{ $t('groupChat.autoApproveInviteLinkHint') }}
                </div>
              </div>

              <div
                class="group-join-fund-setting"
                data-test="group-join-fund-setting"
              >
                <UiInput
                  v-model="joinFundInput"
                  dense
                  outlined
                  inputmode="decimal"
                  :disable="busy"
                  :label="$t('groupChat.starterCoinsLabel')"
                  :suffix="lotusUnit"
                  :error="Boolean(joinFundError)"
                  :error-message="joinFundError"
                  data-test="group-join-fund-input"
                  @blur="saveJoinRequestFundAmount"
                  @keyup.enter="saveJoinRequestFundAmount"
                />
                <div class="text-caption group-info-muted">
                  {{ $t('groupChat.starterCoinsHint') }}
                </div>
              </div>

              <div class="row items-center justify-between">
                <div class="text-subtitle2">
                  {{
                    $t('groupChat.pendingJoinRequestsHeading', {
                      count: pendingJoinRequests.length,
                    })
                  }}
                </div>
                <UiButton
                  flat
                  dense
                  no-caps
                  size="sm"
                  icon="refresh"
                  :disable="busy"
                  :label="$t('groupChat.refreshJoinRequestsBtn')"
                  data-test="refresh-join-requests-btn"
                  @click="refreshJoinRequests"
                />
              </div>

              <UiList
                v-if="pendingJoinRequests.length > 0"
                bordered
                separator
                dense
                class="rounded-borders"
                data-test="group-join-requests-list"
              >
                <UiListItem
                  v-for="req in pendingJoinRequests"
                  :key="req.requestId"
                  data-test="group-join-request-row"
                >
                  <button
                    v-if="joinRequestAddress(req.identityPubKey)"
                    type="button"
                    class="group-info-member-trigger"
                    data-test="group-join-request-info-btn"
                    @click="openJoinRequestProfile(req.identityPubKey)"
                  >
                    <div
                      v-if="formatJoinRequestName(req.identityPubKey)"
                      class="text-body2 text-weight-medium"
                      data-test="group-join-request-name"
                    >
                      {{ formatJoinRequestName(req.identityPubKey) }}
                    </div>
                    <div
                      class="font-mono text-caption"
                      data-test="group-join-request-address"
                    >
                      {{ formatJoinRequestAddress(req.identityPubKey) }}
                    </div>
                  </button>
                  <div v-else>
                    <div
                      v-if="formatJoinRequestName(req.identityPubKey)"
                      class="text-body2 text-weight-medium"
                      data-test="group-join-request-name"
                    >
                      {{ formatJoinRequestName(req.identityPubKey) }}
                    </div>
                    <div
                      class="font-mono text-caption"
                      data-test="group-join-request-address"
                    >
                      {{ formatJoinRequestAddress(req.identityPubKey) }}
                    </div>
                  </div>
                  <template #side>
                    <div class="group-join-request-actions">
                      <UiButton
                        v-if="effectiveFundAtoms > 0n"
                        unelevated
                        dense
                        no-caps
                        size="sm"
                        color="primary"
                        class="group-join-request-action-btn"
                        :disable="busy"
                        :label="approveAndFundLabel"
                        data-test="approve-and-fund-join-request-btn"
                        @click.stop="
                          approveJoinRequest(req, effectiveFundAtoms)
                        "
                      />
                      <UiButton
                        flat
                        dense
                        no-caps
                        size="sm"
                        color="primary"
                        class="group-join-request-action-btn"
                        :disable="busy"
                        :label="$t('groupChat.approveJoinRequestBtn')"
                        data-test="approve-join-request-btn"
                        @click.stop="approveJoinRequest(req)"
                      />
                      <UiButton
                        flat
                        dense
                        no-caps
                        size="sm"
                        color="negative"
                        class="group-join-request-action-btn"
                        :disable="busy"
                        :label="$t('groupChat.declineJoinRequestBtn')"
                        data-test="reject-join-request-btn"
                        @click.stop="rejectJoinRequest(req.requestId)"
                      />
                    </div>
                  </template>
                </UiListItem>
              </UiList>
            </UiCardSection>
          </template>

          <UiSeparator />

          <UiCardActions align="between" class="q-px-md q-py-sm">
            <UiButton
              v-if="conversation.membershipStatus === 'joined'"
              flat
              no-caps
              color="negative"
              icon="logout"
              :disable="busy"
              :label="$t('groupChat.leaveGroupBtn')"
              data-test="leave-group-btn"
              @click="leaveGroup"
            />
            <div class="col" />
            <UiButton
              flat
              no-caps
              :label="$t('groupChat.close')"
              data-test="close-group-info-btn"
              @click="requestBack"
            />
          </UiCardActions>
        </UiCard>

        <UiDialog
          :open="showInviteQrDialog && Boolean(activeInvite)"
          :title="$t('groupChat.inviteQrDialogTitle')"
          size="sm"
          data-test="group-invite-qr-dialog"
          @update:open="showInviteQrDialog = $event"
        >
          <div v-if="activeInvite" class="group-invite-qr-modal">
            <div class="group-invite-qr-frame">
              <qrcode-vue
                :value="activeInvite.url"
                :size="220"
                level="M"
                data-test="group-invite-qr"
              />
            </div>
            <div
              class="font-mono text-caption break-word group-invite-qr-url"
              data-test="group-invite-qr-url"
            >
              {{ activeInvite.url }}
            </div>
          </div>
          <template #footer="{ close }">
            <div
              class="row items-center justify-between full-width q-gutter-xs"
            >
              <UiButton
                flat
                dense
                no-caps
                color="negative"
                icon="delete"
                :disable="busy"
                :label="$t('groupChat.revokeInviteLinkBtn')"
                data-test="group-invite-qr-revoke-btn"
                @click="revokeInviteLink"
              />
              <div class="row items-center q-gutter-xs">
                <UiButton
                  color="primary"
                  unelevated
                  dense
                  no-caps
                  icon="content_copy"
                  :label="$t('groupChat.copyInviteLinkBtn')"
                  data-test="group-invite-qr-copy-btn"
                  @click="copyInviteLink"
                />
                <UiButton
                  flat
                  dense
                  no-caps
                  :label="$t('groupChat.close')"
                  data-test="group-invite-qr-close-btn"
                  @click="close()"
                />
              </div>
            </div>
          </template>
        </UiDialog>

        <UiDialog
          :open="showUnsavedChangesDialog"
          :title="$t('groupChat.unsavedChangesTitle')"
          size="sm"
          data-test="group-unsaved-changes-dialog"
          @update:open="onUnsavedDialogOpenChange"
        >
          <div class="text-body2">
            {{ $t('groupChat.unsavedChangesBody') }}
          </div>
          <template #footer>
            <div class="row items-center justify-end full-width q-gutter-xs">
              <UiButton
                flat
                dense
                no-caps
                :label="$t('groupChat.keepEditingBtn')"
                data-test="unsaved-changes-keep-btn"
                @click="keepEditing"
              />
              <UiButton
                color="negative"
                unelevated
                dense
                no-caps
                :label="$t('groupChat.discardChangesBtn')"
                data-test="unsaved-changes-discard-btn"
                @click="confirmDiscardChanges"
              />
            </div>
          </template>
        </UiDialog>
      </UiPage>
    </UiPageContainer>
  </div>
</template>

<script lang="ts">
import { computed, defineComponent, onBeforeUnmount, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import {
  UiAvatar,
  UiBadge,
  UiBanner,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiDialog,
  UiIcon,
  UiInput,
  UiList,
  UiListItem,
  UiPage,
  UiPageContainer,
  UiSeparator,
  UiSwitch,
  type UiPageStyleFn,
} from '../components/ui'
import ContactAddressInput, {
  type ContactAddressSelection,
} from '../components/common/ContactAddressInput.vue'
import {
  buildContactDirectoryEntries,
  type ContactDirectoryEntry,
} from '../utils/contact-directory-entries'
import { getRelayClient } from '../composables/useRelayClient'
import { accountStatus } from '../accounts/session'
import { goBack } from '../utils/navigation'
import { openChat, openContactProfile } from '../utils/routes'
import { viewportPageStyle } from '../utils/layout'
import { useChatStore, type Conversation } from '../stores/chats'
import {
  isBlankName,
  pendingRelayData,
  useContactStore,
} from '../stores/contacts'
import { useProfileStore } from '../stores/my-profile'
import {
  isChainAddress,
  safeToChainDisplayAddress,
} from '../utils/chain-address'
import {
  formatContactDisplayAddress,
  sameCanonicalAddress,
  useReactiveOwnCanonicalAddress,
  useReactiveOwnLotusIdentityAddress,
} from '../utils/own-address'
import { shortAddress } from '../utils/short-address'
import { errorNotify } from '../utils/notifications'
import { registryAmountAdapter } from '../utils/chain-amount'
import QrcodeVue from 'qrcode.vue'
import { directoryAddress } from '@frank/cashweb/relay/open-directory'
import type { GroupAvatar } from '@frank/cashweb/groups/group-crypto'
import type { GroupJoinRequestWire } from '@frank/cashweb/groups/group-relay-client'
import { compressGroupAvatarFile } from '../utils/group-avatar'
import { useTranslate } from '../composables/useTranslate'
import { groupAvatarDataUrl } from '../utils/group-invite-link'
import {
  formatJoinRequestAddress,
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
import {
  groupWritePriceLabel,
  groupWritePriceRefusalMessage,
  groupWritePriceViewLabel,
  parseGroupWritePriceInput,
} from '../utils/group-write-price'

const isRawEvmAddress = (value: string): boolean =>
  /^0x[0-9a-f]{40}$/i.test(value.trim())

/** A new price this many times the current one or more is confirmed before it is set. */
const LARGE_RAISE_FACTOR = 10n

interface MemberRow {
  address: string
  label: string
  shortAddr: string
  isAdmin: boolean
  isSelf: boolean
}

export default defineComponent({
  name: 'GroupInfoPage',
  components: {
    ContactAddressInput,
    QrcodeVue,
    UiAvatar,
    UiBadge,
    UiBanner,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiDialog,
    UiIcon,
    UiInput,
    UiList,
    UiListItem,
    UiPage,
    UiPageContainer,
    UiSeparator,
    UiSwitch,
  },
  props: {
    conversationId: {
      type: String,
      required: true,
    },
  },
  setup(props) {
    const router = useRouter()
    const t = useTranslate()
    const chatStore = useChatStore()
    let contactStore: ReturnType<typeof useContactStore> | null = null
    try {
      contactStore = useContactStore()
    } catch {
      contactStore = null
    }
    let profileStore: ReturnType<typeof useProfileStore> | null = null
    try {
      profileStore = useProfileStore()
    } catch {
      profileStore = null
    }
    const ownAddress = useReactiveOwnCanonicalAddress()
    const ownLotusAddress =
      typeof useReactiveOwnLotusIdentityAddress === 'function'
        ? useReactiveOwnLotusIdentityAddress()
        : ref<string | null>(null)
    const inviteeAddress = ref('')
    const busy = ref(false)
    const pendingRemoval = ref<MemberRow | null>(null)
    const editingProfile = ref(false)
    const editName = ref('')
    const editDescription = ref('')
    const pendingAvatar = ref<GroupAvatar | null | undefined>(undefined)
    const avatarFileInput = ref<HTMLInputElement | null>(null)
    const editingPrice = ref(false)
    const showInviteQrDialog = ref(false)
    const showUnsavedChangesDialog = ref(false)
    let pendingDiscardAction: 'cancel-edit' | 'back' | 'route-leave' | null =
      null
    let routeLeaveResolver: ((allow: boolean) => void) | null = null

    const conversation = computed<Conversation | null>(() => {
      const candidate = chatStore.conversations[props.conversationId]
      return candidate?.kind === 'group' ? candidate : null
    })

    watch(
      () => props.conversationId,
      id => {
        const candidate = chatStore.conversations[id]
        const isDirect =
          (candidate && candidate.kind !== 'group') ||
          (!candidate && isChainAddress(id))
        if (isDirect && typeof router?.replace === 'function') {
          void router.replace({
            path: `/chat/${encodeURIComponent(id)}`,
            query: { info: 'true' },
          })
        }
      },
      { immediate: true },
    )

    const currentEpoch = computed<number>(() => {
      return conversation.value?.groupState?.epoch ?? 0
    })

    const groupIdDisplay = computed<string>(() => {
      const conv = conversation.value
      if (!conv) return ''
      if (conv.id.startsWith('group:')) return conv.id
      if (conv.groupState?.groupIdHex)
        return `group:${conv.groupState.groupIdHex}`
      return conv.id
    })

    const hostingRelayDisplay = computed<string>(() => {
      return conversation.value?.groupState?.homeRelay || ''
    })

    const groupAvatarSrc = computed<string | null>(() =>
      groupAvatarDataUrl(conversation.value?.groupState?.avatar),
    )

    const founderAddress = computed<string>(() => {
      return (
        conversation.value?.groupState?.roster.find(
          member => member.role === 'admin',
        )?.address || ''
      )
    })

    const isSelfFounder = computed<boolean>(() => {
      return Boolean(conversation.value?.groupState?.groupSecretKeyHex)
    })

    const isSelfAdmin = computed<boolean>(() => {
      if (isSelfFounder.value) return true
      if (!ownAddress.value) return false
      return Boolean(
        conversation.value?.groupState?.roster.some(
          member =>
            member.role === 'admin' &&
            sameCanonicalAddress(member.address, ownAddress.value!),
        ),
      )
    })

    const memberRows = computed<MemberRow[]>(() => {
      const conv = conversation.value
      if (!conv) return []
      const participants = conv.participants ?? []
      const roster = conv.groupState?.roster ?? []
      return participants.map(address => {
        const isSelf = Boolean(
          ownAddress.value && sameCanonicalAddress(address, ownAddress.value),
        )
        const rosterEntry = roster.find(member =>
          sameCanonicalAddress(member.address, address),
        )
        const contact = isSelf ? undefined : contactStore?.getContact?.(address)
        // This user's own name is their profile's; a contact entry for a member is a
        // placeholder ("Loading...") until its profile arrives, and never named the member.
        const name = isSelf
          ? profileStore?.profile?.name
          : contact?.profile?.name
        const pubKey =
          rosterEntry?.identityPubKeyHex ?? contact?.profile?.pubKey
        let display = ''
        if (
          isSelf &&
          ownLotusAddress.value &&
          !isRawEvmAddress(ownLotusAddress.value)
        ) {
          display = ownLotusAddress.value
        } else if (
          pubKey &&
          typeof formatContactDisplayAddress === 'function'
        ) {
          display = formatContactDisplayAddress(address, pubKey)
        } else {
          display = safeToChainDisplayAddress(address) ?? address
        }
        // Never leak raw 0x... EVM addresses in the member list.
        let shortAddr = ''
        if (display && !isRawEvmAddress(display)) {
          try {
            shortAddr = shortAddress(display)
          } catch {
            shortAddr = display
          }
        }
        const resolvedName =
          name &&
          !isBlankName(name) &&
          // The name a contact entry carries while its profile is being fetched.
          name !== pendingRelayData?.profile?.name
            ? name
            : ''
        return {
          address,
          label: resolvedName || shortAddr,
          shortAddr: resolvedName ? shortAddr : '',
          isAdmin:
            rosterEntry?.role === 'admin' ||
            Boolean(
              founderAddress.value &&
              sameCanonicalAddress(address, founderAddress.value),
            ),
          isSelf,
        }
      })
    })

    const canPromoteMember = (member: MemberRow): boolean => {
      if (conversation.value?.membershipStatus !== 'joined') return false
      return isSelfFounder.value && !member.isSelf && !member.isAdmin
    }

    const canDemoteMember = (member: MemberRow): boolean => {
      if (conversation.value?.membershipStatus !== 'joined') return false
      return isSelfFounder.value && !member.isSelf && member.isAdmin
    }

    const canRemoveMember = (member: MemberRow): boolean => {
      if (conversation.value?.membershipStatus !== 'joined') return false
      if (!isSelfAdmin.value || member.isSelf) return false
      // Co-admins cannot remove other admins or the founder.
      if (!isSelfFounder.value && member.isAdmin) return false
      return true
    }

    const openMemberProfile = (address: string) => {
      if (!address) return
      if (
        accountStatus.status === 'ready' &&
        typeof contactStore?.refresh === 'function'
      ) {
        void contactStore.refresh(address).catch(() => undefined)
      }
      void openContactProfile(router, address)
    }

    const messageMember = (address: string) => {
      if (!address) return
      if (
        accountStatus.status === 'ready' &&
        typeof contactStore?.refresh === 'function'
      ) {
        void contactStore.refresh(address).catch(() => undefined)
      }
      void openChat(router, address)
    }

    const inviteDirectoryEntries = computed<ContactDirectoryEntry[]>(() => {
      const contacts = (contactStore?.contacts ??
        contactStore?.getContacts ??
        {}) as Record<
        string,
        import('../stores/contacts').ContactState | undefined
      >
      return buildContactDirectoryEntries({
        contacts,
        conversations: chatStore.conversations,
        getContact: contactStore?.getContact,
        ownAddress: ownAddress.value,
      })
    })

    const canInvite = computed<boolean>(() => {
      const trimmed = inviteeAddress.value.trim()
      return Boolean(
        conversation.value?.membershipStatus === 'joined' &&
        isSelfAdmin.value &&
        trimmed &&
        isChainAddress(trimmed),
      )
    })

    const newPrice = ref('')
    const priceError = ref<{ key: string; values?: Record<string, string> }>()
    const writePrice = computed(
      () => conversation.value?.groupState?.writePrice,
    )
    const writePriceDisplay = computed(() =>
      groupWritePriceViewLabel(writePrice.value),
    )
    const priceUnit = computed(() =>
      writePrice.value
        ? (registryAmountAdapter(writePrice.value.network)?.unit ?? '')
        : '',
    )
    // Only the group's founding administrator signs its write price (`C1`).
    const canSetPrice = computed(
      () =>
        conversation.value?.membershipStatus === 'joined' &&
        isSelfFounder.value &&
        Boolean(priceUnit.value),
    )
    const newPriceWei = computed(() =>
      writePrice.value
        ? parseGroupWritePriceInput(writePrice.value.network, newPrice.value)
        : undefined,
    )
    const newPriceDisplay = computed(() =>
      writePrice.value && newPriceWei.value !== undefined
        ? groupWritePriceLabel(writePrice.value.network, newPriceWei.value)
        : '',
    )
    const confirmingRaise = ref(false)
    const requestPriceChange = () => {
      const price = newPriceWei.value
      if (price === undefined || busy.value) return
      const current = writePrice.value ? BigInt(writePrice.value.priceWei) : 0n
      if (current > 0n && price >= current * LARGE_RAISE_FACTOR)
        confirmingRaise.value = true
      else void changePrice()
    }
    const confirmRaise = () => {
      confirmingRaise.value = false
      void changePrice()
    }
    // The host refused the last price an administrator signed (at creation, too).
    const refusalText = computed<
      { key: string; values?: Record<string, string> } | undefined
    >(() => {
      const refusal = conversation.value?.groupState?.writePriceRefusal
      if (!refusal) return undefined
      if (refusal.minPriceWei !== undefined && writePrice.value)
        return {
          key: 'groupChat.writePriceBelowMinimum',
          values: {
            minimum: groupWritePriceLabel(
              writePrice.value.network,
              refusal.minPriceWei,
            ),
          },
        }
      return { key: 'groupChat.writePriceNotSet' }
    })
    const startEditPrice = () => {
      newPrice.value = ''
      priceError.value = undefined
      confirmingRaise.value = false
      editingPrice.value = true
    }
    const cancelEditPrice = () => {
      newPrice.value = ''
      priceError.value = undefined
      confirmingRaise.value = false
      editingPrice.value = false
    }
    const changePrice = async () => {
      const conv = conversation.value
      const price = newPriceWei.value
      if (!conv || price === undefined || busy.value) return
      const started = context()
      busy.value = true
      priceError.value = undefined
      try {
        await chatStore.setGroupWritePrice(conv.id, price)
        if (isCurrent(started)) {
          newPrice.value = ''
          confirmingRaise.value = false
          editingPrice.value = false
        }
      } catch (err) {
        if (!isCurrent(started)) return
        const refusal = groupWritePriceRefusalMessage(
          err,
          writePrice.value?.network ?? '',
        )
        if (refusal) priceError.value = refusal
        else errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        if (isCurrent(started)) busy.value = false
      }
    }

    let generation = 0
    const context = () => ({
      generation,
      id: props.conversationId,
      revision: accountStatus.revision,
      account: accountStatus.account,
      chainIdentifier: getRelayClient().chainIdentifier,
    })
    const isCurrent = (started: ReturnType<typeof context>) =>
      started.generation === generation &&
      started.id === props.conversationId &&
      started.revision === accountStatus.revision &&
      started.account === accountStatus.account &&
      started.chainIdentifier === getRelayClient().chainIdentifier
    const back = () =>
      goBack(router, `/chat/${encodeURIComponent(props.conversationId)}`)
    watch(
      () => [
        props.conversationId,
        conversation.value,
        accountStatus.revision,
        accountStatus.account,
        accountStatus.status,
        getRelayClient().chainIdentifier,
      ],
      () => {
        generation++
        inviteeAddress.value = ''
        newPrice.value = ''
        priceError.value = undefined
        pendingRemoval.value = null
        confirmingRaise.value = false
        editingPrice.value = false
        editingProfile.value = false
        pendingAvatar.value = undefined
        showInviteQrDialog.value = false
        showUnsavedChangesDialog.value = false
        pendingDiscardAction = null
        if (routeLeaveResolver) {
          routeLeaveResolver(false)
          routeLeaveResolver = null
        }
        busy.value = false
        const conv = conversation.value
        // The existing price read belongs to this exact group; opening Info never selects it.
        if (accountStatus.status === 'ready' && conv?.groupState)
          void chatStore.refreshGroupWritePrice(conv.id).catch(() => undefined)
      },
      { immediate: true, flush: 'sync' },
    )
    watch(
      () => [
        props.conversationId,
        conversation.value?.id,
        isSelfAdmin.value,
        accountStatus.revision,
        accountStatus.account,
        accountStatus.status,
        getRelayClient().chainIdentifier,
      ],
      () => {
        const conv = conversation.value
        if (
          accountStatus.status === 'ready' &&
          conv?.groupState &&
          isSelfAdmin.value &&
          typeof chatStore.refreshGroupJoinRequests === 'function'
        ) {
          void chatStore
            .refreshGroupJoinRequests({ conversationId: conv.id })
            .catch(() => undefined)
        }
      },
      { immediate: true, flush: 'sync' },
    )
    onBeforeUnmount(() => {
      generation++
    })

    const syncGroup = async () => {
      if (!conversation.value || busy.value) return
      const started = context()
      busy.value = true
      try {
        await chatStore.syncGroupConversation(started.id)
      } catch (err) {
        if (!isCurrent(started)) return
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        if (isCurrent(started)) busy.value = false
      }
    }

    const inviteMember = async (resolvedAddress?: string) => {
      const targetAddress = (resolvedAddress ?? inviteeAddress.value).trim()
      if (!conversation.value || !targetAddress || busy.value) return
      if (!resolvedAddress && !canInvite.value) return
      const started = context()
      busy.value = true
      try {
        await chatStore.inviteMemberToGroup({
          conversationId: started.id,
          memberAddress: targetAddress,
        })
        if (isCurrent(started)) inviteeAddress.value = ''
      } catch (err) {
        if (!isCurrent(started)) return
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        if (isCurrent(started)) busy.value = false
      }
    }

    const onSelectInvitee = (selection: ContactAddressSelection) => {
      void inviteMember(selection.address)
    }

    const removeMember = async (memberAddress: string) => {
      if (!conversation.value || busy.value) return
      const started = context()
      busy.value = true
      try {
        await chatStore.removeMemberFromGroup({
          conversationId: started.id,
          memberAddress,
        })
      } catch (err) {
        if (!isCurrent(started)) return
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        if (isCurrent(started)) busy.value = false
      }
    }

    const confirmRemoval = async () => {
      const member = pendingRemoval.value
      pendingRemoval.value = null
      if (member) await removeMember(member.address)
    }

    const leaveGroup = async () => {
      if (!conversation.value || busy.value) return
      const started = context()
      busy.value = true
      try {
        const conversationId = started.id
        await chatStore.leaveGroupConversation(conversationId)
        if (isCurrent(started)) back()
      } catch (err) {
        if (!isCurrent(started)) return
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        if (isCurrent(started)) busy.value = false
      }
    }

    const pendingAvatarSrc = computed<string | null>(() => {
      if (pendingAvatar.value === null) return null
      if (pendingAvatar.value !== undefined)
        return groupAvatarDataUrl(pendingAvatar.value)
      return groupAvatarSrc.value
    })
    const displayedAvatarSrc = computed<string | null>(() =>
      editingProfile.value ? pendingAvatarSrc.value : groupAvatarSrc.value,
    )
    const isProfileDirty = computed<boolean>(() => {
      if (!editingProfile.value || !conversation.value) return false
      const currentName = conversation.value.name || ''
      const currentDesc = conversation.value.groupState?.description || ''
      return (
        editName.value !== currentName ||
        editDescription.value !== currentDesc ||
        pendingAvatar.value !== undefined
      )
    })
    const openUnsavedPrompt = (
      action: 'cancel-edit' | 'back' | 'route-leave',
    ) => {
      pendingDiscardAction = action
      showUnsavedChangesDialog.value = true
    }
    const keepEditing = () => {
      showUnsavedChangesDialog.value = false
      pendingDiscardAction = null
      if (routeLeaveResolver) {
        routeLeaveResolver(false)
        routeLeaveResolver = null
      }
    }
    const onUnsavedDialogOpenChange = (open: boolean) => {
      if (!open) keepEditing()
    }
    const confirmDiscardChanges = () => {
      const action = pendingDiscardAction
      const resolveLeave = routeLeaveResolver
      showUnsavedChangesDialog.value = false
      pendingDiscardAction = null
      routeLeaveResolver = null
      editingProfile.value = false
      pendingAvatar.value = undefined
      if (action === 'back') {
        back()
      } else if (action === 'route-leave' && resolveLeave) {
        resolveLeave(true)
      }
    }
    const requestBack = () => {
      if (isProfileDirty.value) {
        openUnsavedPrompt('back')
        return
      }
      back()
    }
    if (typeof onBeforeRouteLeave === 'function') {
      onBeforeRouteLeave(() => {
        if (!isProfileDirty.value) return true
        return new Promise<boolean>(resolve => {
          routeLeaveResolver = resolve
          openUnsavedPrompt('route-leave')
        })
      })
    }
    const toggleEditProfile = () => {
      if (editingProfile.value) {
        cancelEditProfile()
        return
      }
      editingProfile.value = true
      editName.value = conversation.value?.name || ''
      editDescription.value = conversation.value?.groupState?.description || ''
      pendingAvatar.value = undefined
    }
    const cancelEditProfile = () => {
      if (isProfileDirty.value) {
        openUnsavedPrompt('cancel-edit')
        return
      }
      editingProfile.value = false
      pendingAvatar.value = undefined
    }
    const triggerAvatarPicker = () => {
      avatarFileInput.value?.click()
    }
    const onAvatarFileSelected = async (event: Event) => {
      const target = event.target as HTMLInputElement | null
      const file = target?.files?.[0]
      if (!file) return
      try {
        pendingAvatar.value = await compressGroupAvatarFile(file)
      } catch (err) {
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        if (target) target.value = ''
      }
    }
    const removePendingAvatar = () => {
      pendingAvatar.value = null
    }
    const saveProfile = async () => {
      if (!conversation.value || busy.value || !editName.value.trim()) return
      const started = context()
      busy.value = true
      try {
        await chatStore.updateGroupProfile({
          conversationId: started.id,
          name: editName.value.trim(),
          description: editDescription.value.trim(),
          ...(pendingAvatar.value !== undefined
            ? { avatar: pendingAvatar.value }
            : {}),
        })
        if (isCurrent(started)) {
          editingProfile.value = false
          pendingAvatar.value = undefined
        }
      } catch (err) {
        if (!isCurrent(started)) return
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        if (isCurrent(started)) busy.value = false
      }
    }

    const promoteAdmin = async (memberAddress: string) => {
      if (!conversation.value || busy.value) return
      const started = context()
      busy.value = true
      try {
        await chatStore.promoteGroupAdmin({
          conversationId: started.id,
          memberAddress,
        })
      } catch (err) {
        if (!isCurrent(started)) return
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        if (isCurrent(started)) busy.value = false
      }
    }

    const demoteAdmin = async (memberAddress: string) => {
      if (!conversation.value || busy.value) return
      const started = context()
      busy.value = true
      try {
        await chatStore.demoteGroupAdmin({
          conversationId: started.id,
          memberAddress,
        })
      } catch (err) {
        if (!isCurrent(started)) return
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        if (isCurrent(started)) busy.value = false
      }
    }

    const activeInvite = computed(
      () => conversation.value?.groupState?.activeInvite,
    )
    const autoApproveInviteLink = computed(
      () => conversation.value?.groupState?.autoApproveInviteLink === true,
    )
    const pendingJoinRequests = computed(
      () => conversation.value?.groupState?.pendingJoinRequests ?? [],
    )
    const defaultFundAtoms = ref<bigint>(defaultJoinRequestFundAtoms())
    const joinFundInput = ref(formatXpiAtoms(defaultFundAtoms.value))
    const joinFundError = ref('')
    const lotusUnit = computed(() => activeLotusUnit())
    const effectiveFundAtoms = computed<bigint>(() => {
      const parsed = parseNonNegativeXpiAtoms(joinFundInput.value)
      if (parsed !== null) return parsed
      return resolveGroupJoinFundAtoms(
        conversation.value?.groupState?.joinRequestFundAtoms,
        defaultFundAtoms.value,
      )
    })
    const approveAndFundLabel = computed(() =>
      t('groupChat.approveAndFundJoinRequestBtn', {
        amount: formatXpiAtoms(effectiveFundAtoms.value),
        unit: lotusUnit.value,
      }),
    )
    const syncJoinFundInputFromState = () => {
      const resolved = resolveGroupJoinFundAtoms(
        conversation.value?.groupState?.joinRequestFundAtoms,
        defaultFundAtoms.value,
      )
      joinFundInput.value = formatXpiAtoms(resolved)
      joinFundError.value = ''
    }
    watch(
      () => [
        conversation.value?.id,
        conversation.value?.groupState?.homeRelay,
        isSelfAdmin.value,
      ],
      async ([convId, homeRelay, admin]) => {
        if (!convId || !admin) return
        try {
          const policy = await getRelayEnrollmentPolicy(
            typeof homeRelay === 'string' ? homeRelay : undefined,
          )
          if (conversation.value?.id !== convId) return
          defaultFundAtoms.value = defaultJoinRequestFundAtoms(policy)
        } catch {
          if (conversation.value?.id !== convId) return
          defaultFundAtoms.value = defaultJoinRequestFundAtoms()
        }
        syncJoinFundInputFromState()
      },
      { immediate: true },
    )
    watch(
      () => conversation.value?.groupState?.joinRequestFundAtoms,
      () => {
        syncJoinFundInputFromState()
      },
    )
    const saveJoinRequestFundAmount = async () => {
      if (!conversation.value || busy.value) return
      const trimmed = joinFundInput.value.trim()
      if (!trimmed) {
        joinFundError.value = ''
        const started = context()
        try {
          if (typeof chatStore.setGroupJoinRequestFundAtoms === 'function') {
            await chatStore.setGroupJoinRequestFundAtoms({
              conversationId: started.id,
              fundAtoms: undefined,
            })
          } else if (conversation.value.groupState) {
            conversation.value.groupState.joinRequestFundAtoms = undefined
          }
          if (isCurrent(started)) syncJoinFundInputFromState()
        } catch (err) {
          if (!isCurrent(started)) return
          errorNotify(err instanceof Error ? err : new Error(String(err)))
        }
        return
      }
      const parsed = parseNonNegativeXpiAtoms(trimmed)
      if (parsed === null) {
        joinFundError.value = t('groupChat.starterCoinsInvalid')
        return
      }
      joinFundError.value = ''
      const atomsStr = parsed.toString()
      if (conversation.value.groupState?.joinRequestFundAtoms === atomsStr) {
        joinFundInput.value = formatXpiAtoms(parsed)
        return
      }
      const started = context()
      try {
        if (typeof chatStore.setGroupJoinRequestFundAtoms === 'function') {
          await chatStore.setGroupJoinRequestFundAtoms({
            conversationId: started.id,
            fundAtoms: atomsStr,
          })
        } else if (conversation.value.groupState) {
          conversation.value.groupState.joinRequestFundAtoms = atomsStr
        }
        if (isCurrent(started)) joinFundInput.value = formatXpiAtoms(parsed)
      } catch (err) {
        if (!isCurrent(started)) return
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      }
    }
    watch(
      () => [
        accountStatus.status,
        pendingJoinRequests.value.map(req => req.identityPubKey).join(','),
      ],
      () => {
        if (
          accountStatus.status !== 'ready' ||
          typeof contactStore?.refresh !== 'function'
        )
          return
        for (const req of pendingJoinRequests.value) {
          const addr = joinRequestDirectoryAddress(req.identityPubKey)
          if (addr) {
            void contactStore.refresh(addr).catch(() => undefined)
          }
        }
      },
      { immediate: true },
    )
    const joinRequestAddress = (identityPubKeyHex: string): string | null =>
      joinRequestDirectoryAddress(identityPubKeyHex)
    const openJoinRequestProfile = (identityPubKeyHex: string) => {
      const addr = joinRequestAddress(identityPubKeyHex)
      if (addr) openMemberProfile(addr)
    }
    const formatJoinRequestName = (identityPubKeyHex: string): string | null =>
      resolveJoinRequestName(identityPubKeyHex, addr =>
        contactStore?.getContact?.(addr),
      )
    const toggleAutoApproveInviteLink = async (enabled: boolean) => {
      if (!conversation.value || busy.value) return
      const started = context()
      busy.value = true
      try {
        if (typeof chatStore.setGroupAutoApproveInviteLink === 'function') {
          await chatStore.setGroupAutoApproveInviteLink({
            conversationId: started.id,
            enabled: Boolean(enabled),
          })
        } else if (conversation.value.groupState) {
          conversation.value.groupState.autoApproveInviteLink = Boolean(enabled)
        }
      } catch (err) {
        if (!isCurrent(started)) return
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        if (isCurrent(started)) busy.value = false
      }
    }
    const createInviteLink = async () => {
      if (!conversation.value || busy.value) return
      const started = context()
      busy.value = true
      try {
        await chatStore.createGroupInviteLink({ conversationId: started.id })
      } catch (err) {
        if (!isCurrent(started)) return
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        if (isCurrent(started)) busy.value = false
      }
    }
    const copyInviteLink = async () => {
      const url = activeInvite.value?.url
      if (!url || !navigator.clipboard?.writeText) return
      try {
        await navigator.clipboard.writeText(url)
      } catch {
        // Ignore clipboard errors
      }
    }
    const revokeInviteLink = async () => {
      const inviteId = activeInvite.value?.inviteId
      if (!conversation.value || !inviteId || busy.value) return
      const started = context()
      busy.value = true
      try {
        await chatStore.revokeGroupInviteLink({
          conversationId: started.id,
          inviteId,
        })
        if (isCurrent(started)) showInviteQrDialog.value = false
      } catch (err) {
        if (!isCurrent(started)) return
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        if (isCurrent(started)) busy.value = false
      }
    }
    const refreshJoinRequests = async () => {
      if (!conversation.value || busy.value) return
      const started = context()
      busy.value = true
      try {
        await chatStore.refreshGroupJoinRequests({ conversationId: started.id })
      } catch (err) {
        if (!isCurrent(started)) return
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        if (isCurrent(started)) busy.value = false
      }
    }
    const approveJoinRequest = async (
      req: GroupJoinRequestWire,
      fundAmountAtoms?: bigint,
    ) => {
      if (!conversation.value || busy.value) return
      const started = context()
      busy.value = true
      try {
        const memberAddress = directoryAddress(req.identityPubKey)
        if (!memberAddress) throw new Error('Invalid joiner identity key')
        await chatStore.approveGroupJoinRequest({
          conversationId: started.id,
          request: req,
          memberAddress,
          ...(fundAmountAtoms !== undefined && fundAmountAtoms > 0n
            ? { fundAmountAtoms }
            : {}),
        })
      } catch (err) {
        if (!isCurrent(started)) return
        if (
          err &&
          typeof err === 'object' &&
          (err as { name?: string }).name === 'GroupJoinRequestFundingError'
        ) {
          const cause = (err as { cause?: unknown }).cause
          const reason =
            cause instanceof Error ? cause.message : String(cause ?? '')
          const msg = t('groupChat.approveFundedPartialError', {
            amount: formatXpiAtoms(fundAmountAtoms ?? 0n),
            unit: lotusUnit.value,
            reason,
          })
          errorNotify(new Error(msg))
        } else {
          errorNotify(err instanceof Error ? err : new Error(String(err)))
        }
      } finally {
        if (isCurrent(started)) busy.value = false
      }
    }
    const rejectJoinRequest = async (requestId: string) => {
      if (!conversation.value || busy.value) return
      const started = context()
      busy.value = true
      try {
        await chatStore.rejectGroupJoinRequest({
          conversationId: started.id,
          requestId,
        })
      } catch (err) {
        if (!isCurrent(started)) return
        errorNotify(err instanceof Error ? err : new Error(String(err)))
      } finally {
        if (isCurrent(started)) busy.value = false
      }
    }

    return {
      conversation,
      groupAvatarSrc,
      displayedAvatarSrc,
      isSelfAdmin,
      isSelfFounder,
      editingProfile,
      isProfileDirty,
      editName,
      editDescription,
      pendingAvatarSrc,
      avatarFileInput,
      editingPrice,
      startEditPrice,
      cancelEditPrice,
      showInviteQrDialog,
      showUnsavedChangesDialog,
      keepEditing,
      onUnsavedDialogOpenChange,
      confirmDiscardChanges,
      requestBack,
      inviteDirectoryEntries,
      onSelectInvitee,
      toggleEditProfile,
      cancelEditProfile,
      triggerAvatarPicker,
      onAvatarFileSelected,
      removePendingAvatar,
      saveProfile,
      canPromoteMember,
      canDemoteMember,
      promoteAdmin,
      demoteAdmin,
      activeInvite,
      autoApproveInviteLink,
      toggleAutoApproveInviteLink,
      joinFundInput,
      joinFundError,
      lotusUnit,
      effectiveFundAtoms,
      approveAndFundLabel,
      saveJoinRequestFundAmount,
      pendingJoinRequests,
      joinRequestAddress,
      openJoinRequestProfile,
      formatJoinRequestName,
      formatJoinRequestAddress,
      createInviteLink,
      copyInviteLink,
      revokeInviteLink,
      refreshJoinRequests,
      approveJoinRequest,
      rejectJoinRequest,
      currentEpoch,
      groupIdDisplay,
      hostingRelayDisplay,
      writePriceDisplay,
      priceUnit,
      canSetPrice,
      newPrice,
      newPriceWei,
      priceError,
      changePrice,
      requestPriceChange,
      confirmRaise,
      confirmingRaise,
      newPriceDisplay,
      refusalText,
      memberRows,
      inviteeAddress,
      busy,
      canRemoveMember,
      openMemberProfile,
      messageMember,
      canInvite,
      pendingRemoval,
      confirmRemoval,
      back,
      pageStyle: viewportPageStyle as UiPageStyleFn,
      syncGroup,
      inviteMember,
      removeMember,
      leaveGroup,
    }
  },
})
</script>

<style scoped>
.group-info-page {
  overflow-x: hidden;
  overflow-y: auto;
}

.group-info-muted {
  color: var(--q-color-text-secondary, currentColor);
  opacity: 0.78;
}

.break-word {
  word-break: break-all;
}

.group-info-meta {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.group-info-field {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.group-info-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.group-info-subsection {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.group-info-inline-action {
  display: flex;
  align-items: flex-end;
  flex-wrap: nowrap;
  gap: 8px;
}

.group-info-inline-action__input {
  flex: 1 1 auto;
  min-width: 0;
}

.group-info-inline-action__btn {
  flex: 0 0 auto;
  height: 34px;
  min-height: 34px;
}

.group-info-btn-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.group-info-member-row {
  flex-wrap: wrap;
}

.group-info-member-row :deep(.ui-list-item__main) {
  flex: 1 1 160px;
  min-width: 0;
}

.group-info-member-row :deep(.ui-list-item__side) {
  flex: 0 1 auto;
  max-width: 100%;
  margin-left: auto;
}

.group-info-member-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
}

.group-info-member-trigger {
  appearance: none;
  background: transparent;
  border: 0;
  color: inherit;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  max-width: 100%;
  min-width: 0;
  text-align: left;
  padding: 4px 6px;
  margin: -4px -6px;
  border-radius: 6px;
  font: inherit;
  transition: background-color 120ms ease;
}

.group-info-member-trigger:hover {
  background-color: color-mix(in srgb, currentColor 8%, transparent);
}

.group-info-member-trigger:focus-visible {
  outline: 2px solid var(--q-primary, currentColor);
  outline-offset: 2px;
}

.group-edit-avatar-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.group-edit-avatar-trigger {
  position: relative;
  appearance: none;
  background: transparent;
  border: 0;
  padding: 0;
  cursor: pointer;
  border-radius: 10px;
  line-height: 0;
}

.group-edit-avatar-trigger:disabled {
  cursor: default;
  opacity: 0.6;
}

.group-edit-avatar-badge {
  position: absolute;
  right: -4px;
  bottom: -4px;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--q-primary, #1976d2);
  color: #ffffff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
}

.group-edit-avatar-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.group-edit-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.group-invite-link-row {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 6px;
  min-width: 0;
}

.group-invite-link-pill {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  user-select: all;
  padding: 6px 10px;
  border-radius: 8px;
  background: color-mix(in srgb, currentColor 6%, transparent);
}

.group-invite-link-action {
  flex-shrink: 0;
  white-space: nowrap;
}

.group-invite-auto-approve-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.group-join-fund-setting {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.group-join-request-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  flex-shrink: 0;
}

.group-join-request-action-btn {
  flex-shrink: 0;
  white-space: nowrap;
}

.group-invite-qr-modal {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.group-invite-qr-frame {
  padding: 12px;
  border-radius: 12px;
  background: #ffffff;
  display: inline-flex;
}

.group-invite-qr-url {
  width: 100%;
  text-align: center;
  user-select: all;
}
</style>
