<template>
  <div class="column no-wrap profile-component-root">
    <div class="profile-layout">
      <div class="profile-navigation">
        <div v-if="narrow" class="q-px-md q-pt-sm">
          <select
            v-model="tab"
            class="profile-tab-select full-width"
            :aria-label="$t('profile.sectionLabel')"
            data-test="profile-tab-select"
          >
            <option
              v-for="item in tabItems"
              :key="item.value"
              :value="item.value"
            >
              {{ item.label }}
            </option>
          </select>
        </div>
        <UiTabs
          v-else
          v-model="tab"
          :items="tabItems"
          decoupled
          class="text-primary profile-tabs"
        >
          <template #trigger="{ item }">
            <span
              class="profile-tab-trigger"
              :data-test="
                item.value === 'profile'
                  ? 'profile-tab-edit'
                  : `profile-tab-${item.value}`
              "
            >
              <UiIcon
                :name="
                  item.value === 'identity'
                    ? 'qr_code_2'
                    : item.value === 'receive'
                      ? 'account_balance_wallet'
                      : 'person'
                "
                size="20px"
              />
              <span class="profile-tab-label">{{ item.label }}</span>
            </span>
          </template>
        </UiTabs>
      </div>
      <div class="profile-content">
        <div class="profile-tab-panels" data-test="tab-panels">
          <div
            v-show="tab === 'profile'"
            id="profile-edit-panel"
            role="tabpanel"
            aria-labelledby="profile-edit-tab"
            class="profile-tab-panel"
            data-panel="profile"
          >
            <div class="profile-edit-form" data-test="profile-edit-form">
              <div class="profile-edit-top" data-test="profile-edit-top">
                <div class="profile-identity-col">
                  <div class="profile-field">
                    <UiInput
                      outlined
                      v-model="internalName"
                      :label="$t('profile.name')"
                      :hint="$t('profile.nameHint')"
                      lazy-rules
                      style="width: 100%"
                      :rules="[nameRule]"
                      data-test="profile-input-name"
                    />
                  </div>
                  <div class="profile-field">
                    <UiInput
                      outlined
                      v-model="internalUsername"
                      :label="$t('profile.username')"
                      :hint="usernameHint"
                      lazy-rules
                      style="width: 100%"
                      :rules="[usernameRule]"
                      :error="usernameError !== ''"
                      :error-message="usernameError"
                      data-test="profile-input-username"
                    />
                  </div>
                  <div v-show="!narrow || showMore" class="profile-field">
                    <UiInput
                      outlined
                      v-model="internalLocation"
                      :label="$t('profile.location')"
                      :hint="$t('profile.locationHint')"
                      style="width: 100%"
                      maxlength="100"
                      data-test="profile-input-location"
                    >
                      <template #prepend>
                        <UiIcon name="place" />
                      </template>
                    </UiInput>
                  </div>
                </div>
                <div class="profile-avatar-col">
                  <UiInput
                    ref="filePicker"
                    v-model="avatarPath"
                    type="file"
                    accept="image/*"
                    filled
                    class="q-sr-only"
                    data-test="profile-avatar-file-input"
                  />
                  <img
                    :src="internalAvatar"
                    :alt="$t('profile.avatarPreview')"
                    class="profile-avatar-img"
                  />
                  <div v-show="!narrow || showMore" class="column items-center">
                    <div class="row justify-center">
                      <UiButton
                        flat
                        round
                        icon="navigate_before"
                        :aria-label="$t('a11y.previousAvatar')"
                        @click="cycleAvatarLeft"
                      />
                      <UiButton
                        flat
                        round
                        icon="navigate_next"
                        :aria-label="$t('a11y.nextAvatar')"
                        @click="cycleAvatarRight"
                      />
                    </div>
                    <UiButton
                      outline
                      color="primary"
                      icon="add_a_photo"
                      :label="$t('profile.uploadAvatar')"
                      data-test="profile-choose-avatar-btn"
                      @click="chooseAvatar"
                    />
                  </div>
                </div>
              </div>
              <UiButton
                v-if="narrow"
                flat
                dense
                no-caps
                color="primary"
                class="profile-more-toggle"
                :icon-right="showMore ? 'expand_less' : 'expand_more'"
                :label="$t('profile.additionalDetails')"
                :aria-expanded="showMore"
                data-test="profile-more-toggle"
                @click="showMore = !showMore"
              />
              <div
                v-show="!narrow || showMore"
                class="profile-edit-details"
                data-test="profile-edit-details"
              >
                <div class="profile-field">
                  <UiInput
                    v-model="internalBio"
                    :label="$t('profile.bio')"
                    :hint="$t('profile.bioHint')"
                    outlined
                    style="width: 100%"
                    autogrow
                    data-test="profile-input-bio"
                  />
                </div>
                <div class="profile-field">
                  <div class="profile-select-field">
                    <label class="ui-input__label">{{
                      $t('profile.accountType')
                    }}</label>
                    <UiSelect
                      :model-value="String(internalAccountType)"
                      :options="accountTypeOptions"
                      :aria-label="$t('profile.accountType')"
                      trigger-class="full-width"
                      data-test="profile-select-account-type"
                      @update:model-value="internalAccountType = Number($event)"
                    />
                    <div class="ui-input__bottom">
                      <div class="ui-input__hint">
                        {{ $t('profile.accountTypeHint') }}
                      </div>
                    </div>
                  </div>
                </div>
                <div
                  v-if="internalAccountType === 1 || internalAccountType === 2"
                  class="profile-field"
                >
                  <div class="profile-select-field">
                    <label class="ui-input__label">{{
                      $t('profile.botRole')
                    }}</label>
                    <div class="row items-center no-wrap q-gutter-xs">
                      <UiSelect
                        :model-value="
                          internalBotRole !== undefined
                            ? String(internalBotRole)
                            : undefined
                        "
                        :options="botRoleOptions"
                        :placeholder="$t('profile.botRole')"
                        :aria-label="$t('profile.botRole')"
                        trigger-class="col"
                        data-test="profile-select-bot-role"
                        @update:model-value="internalBotRole = Number($event)"
                      />
                      <UiButton
                        v-if="internalBotRole !== undefined"
                        flat
                        round
                        dense
                        size="sm"
                        icon="close"
                        :aria-label="$t('close')"
                        data-test="profile-clear-bot-role"
                        @click="internalBotRole = undefined"
                      />
                    </div>
                    <div class="ui-input__bottom">
                      <div class="ui-input__hint">
                        {{ $t('profile.botRoleHint') }}
                      </div>
                    </div>
                  </div>
                </div>
                <div class="profile-field">
                  <div class="row items-center justify-between q-mb-sm">
                    <span class="text-subtitle2 text-weight-medium">{{
                      $t('profile.links')
                    }}</span>
                    <UiButton
                      outline
                      dense
                      size="sm"
                      color="primary"
                      icon="add"
                      :label="$t('profile.addLink')"
                      no-caps
                      class="profile-add-link-btn"
                      data-test="profile-add-link"
                      @click="addLink"
                    />
                  </div>
                  <div
                    v-for="(link, index) in internalLinks"
                    :key="index"
                    class="q-mb-sm profile-link-row"
                    data-test="profile-link-row"
                  >
                    <div class="profile-link-cell profile-link-cell--type">
                      <UiSelect
                        v-model="link.type"
                        :options="linkTypeOptions"
                        :aria-label="$t('profile.linkType')"
                        trigger-class="full-width profile-link-type-trigger"
                        data-test="profile-link-type"
                      />
                    </div>
                    <div class="profile-link-cell profile-link-cell--url">
                      <UiInput
                        outlined
                        dense
                        v-model="link.url"
                        :placeholder="$t('profile.linkUrl')"
                        data-test="profile-link-url"
                      />
                    </div>
                    <div class="profile-link-cell profile-link-cell--label">
                      <UiInput
                        outlined
                        dense
                        v-model="link.label"
                        :placeholder="$t('profile.linkLabel')"
                        data-test="profile-link-label"
                      />
                    </div>
                    <div class="profile-link-cell profile-link-cell--remove">
                      <UiButton
                        flat
                        round
                        dense
                        color="negative"
                        icon="delete"
                        :aria-label="$t('profile.removeLink')"
                        data-test="profile-remove-link"
                        @click="removeLink(index)"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div
            v-show="tab !== 'profile'"
            id="profile-share-panel"
            role="tabpanel"
            :aria-labelledby="
              tab === 'receive' ? 'profile-receive-tab' : 'profile-contact-tab'
            "
            class="profile-tab-panel"
            :data-panel="tab === 'receive' ? 'receive' : 'identity'"
            :data-test="
              tab === 'receive'
                ? 'profile-panel-receive'
                : 'profile-panel-identity'
            "
          >
            <div class="identity-layout">
              <div
                v-if="sharingAddress || (tab === 'receive' && receiveLoading)"
                class="identity-qr-column text-center"
              >
                <div
                  class="identity-qr-card q-pa-md bg-white rounded-borders shadow-2 inline-block"
                  data-test="profile-identity-qr-container"
                >
                  <qrcode-vue
                    v-if="sharingAddress"
                    :value="sharingAddress"
                    :size="240"
                    level="H"
                    :data-test="
                      tab === 'receive'
                        ? 'profile-receive-qr'
                        : 'profile-identity-qr'
                    "
                  />
                  <UiSkeleton
                    v-else-if="tab === 'identity' || receiveLoading"
                    class="identity-qr-placeholder"
                    square
                  />
                </div>
                <div class="text-caption profile-muted-text q-mt-sm">
                  {{
                    tab === 'receive'
                      ? $t('profileDialog.receiveScanPrompt', {
                          currency: stampChain.unit,
                        })
                      : $t('profileDialog.scanPrompt')
                  }}
                </div>
              </div>
              <div class="identity-details">
                <div v-if="tab === 'identity'" class="text-h6 q-mb-xs">
                  {{ internalName || $t('profile.unnamed') }}
                </div>
                <div
                  v-if="
                    tab === 'identity' &&
                    internalUsername &&
                    internalUsername !== internalName
                  "
                  class="text-subtitle1 profile-muted-text q-mb-md"
                >
                  {{ internalUsername }}
                </div>

                <div class="q-mb-md">
                  <div class="text-subtitle2 text-weight-medium q-mb-xs">
                    {{
                      tab === 'receive'
                        ? $t('profileDialog.receiveAddress', {
                            currency: stampChain.unit,
                          })
                        : $t('profileDialog.identityAddressLabel')
                    }}
                  </div>
                  <UiInput
                    outlined
                    readonly
                    :model-value="sharingAddress"
                    :placeholder="
                      tab === 'receive' && !receiveLoading
                        ? $t('profileDialog.receiveUnavailable')
                        : undefined
                    "
                    :aria-label="
                      tab === 'receive'
                        ? $t('profileDialog.receiveAddress', {
                            currency: stampChain.unit,
                          })
                        : $t('profileDialog.identityAddressLabel')
                    "
                    class="identity-address-input"
                    :data-test="
                      tab === 'receive'
                        ? 'profile-receive-address-input'
                        : 'profile-identity-address-input'
                    "
                  >
                    <template #append>
                      <UiButton
                        flat
                        round
                        dense
                        icon="content_copy"
                        color="primary"
                        :aria-label="$t('a11y.copyAddress')"
                        :disable="!sharingAddress"
                        :data-test="
                          tab === 'receive'
                            ? 'profile-copy-receive-btn'
                            : 'profile-copy-identity-btn'
                        "
                        @click="copySharingAddress"
                      />
                    </template>
                  </UiInput>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, ref, type PropType } from 'vue'
import QrcodeVue from 'qrcode.vue'
import { copyToClipboard } from 'src/utils/clipboard'

import {
  UiButton,
  UiIcon,
  UiInput,
  UiSelect,
  UiSkeleton,
  UiTabs,
  type UiSelectOption,
  type UiTabItem,
} from './ui'
import { normalizedProfileName, profileNameRule } from '../utils/profile-name'
import { defaultAvatars } from '../utils/constants'
import { resizeAndCompressImage, compressAvatarFile } from '../utils/avatar'
import { validateProfileUsername } from '@frank/wallet/evm-identity'
import { useReactiveOwnCanonicalAddress } from '../utils/own-address'
import { useStampReceiveAddress } from '../composables/useStampReceiveAddress'
import { addressCopiedNotify, errorNotify } from '../utils/notifications'
import { navigationIdle, navigationPending } from '../utils/navigation'
import { isNarrowWidth } from '../utils/layout'
import { useBreakpoints } from '../utils/platform'
import { getEffectiveScreenWidth } from '../utils/mobile-viewport-scale'

export type ProfileLinkItem = {
  type: string
  url: string
  label?: string
}

function profileTabFromQuery(tab: unknown): 'profile' | 'identity' | 'receive' {
  return tab === 'identity' || tab === 'receive' ? tab : 'profile'
}

export default defineComponent({
  components: {
    QrcodeVue,
    UiButton,
    UiIcon,
    UiInput,
    UiSelect,
    UiSkeleton,
    UiTabs,
  },
  setup() {
    const breakpoints = useBreakpoints()
    const filePicker = ref<InstanceType<typeof UiInput> | null>(null)
    const chooseAvatar = (event: Event) => filePicker.value?.pickFiles(event)
    const {
      address: receiveAddress,
      loading: receiveLoading,
      stampChain,
    } = useStampReceiveAddress()
    return {
      screenWidth: breakpoints.width,
      filePicker,
      chooseAvatar,
      receiveAddress,
      receiveLoading,
      stampChain,
      ownIdentityAddress: useReactiveOwnCanonicalAddress(),
    }
  },
  props: {
    name: {
      type: String,
      default: () => '',
    },
    username: {
      type: String,
      default: () => '',
    },
    /** Why the relay refused this username (taken, not valid), shown under the field. */
    usernameError: {
      type: String,
      default: '',
    },
    /** The name the relay confirms this account holds; '' when it holds none. */
    heldUsername: {
      type: String,
      default: '',
    },
    location: {
      type: String,
      default: () => '',
    },
    bio: {
      type: String,
      default: () => '',
    },
    avatar: {
      type: String,
      default: () => '',
    },
    acceptancePrice: {
      type: Number,
      default: () => 0,
    },
    links: {
      type: Array as PropType<ProfileLinkItem[]>,
      default: () => [],
    },
    identityAddress: {
      type: String,
      default: '',
    },
    accountType: {
      type: Number,
      default: 0,
    },
    botRole: {
      type: Number,
      default: undefined,
    },
  },
  emits: [
    'update:name',
    'update:username',
    'update:location',
    'update:bio',
    'update:avatar',
    'update:acceptancePrice',
    'update:links',
    'update:accountType',
    'update:botRole',
  ],
  data() {
    return {
      internalAvatar: this.avatar,
      internalBio: this.bio,
      internalName: this.name,
      internalUsername: this.username,
      internalLocation: this.location,
      internalLinks: (this.links
        ? JSON.parse(JSON.stringify(this.links))
        : []) as ProfileLinkItem[],
      internalAcceptancePrice: this.acceptancePrice,
      internalAccountType: this.accountType ?? 0,
      internalBotRole: this.botRole,
      avatarPath: null as File | null,
      tab: profileTabFromQuery(
        (this as { $route?: { query?: { tab?: unknown } } }).$route?.query?.tab,
      ),
      defaultAvatarIndex: Math.floor(Math.random() * defaultAvatars.length),
      showMore: false,
    }
  },
  computed: {
    narrow(): boolean {
      return isNarrowWidth(getEffectiveScreenWidth(this.screenWidth))
    },
    tabItems(): UiTabItem[] {
      return [
        {
          value: 'profile',
          label: this.$t('profileDialog.editProfile'),
          id: 'profile-edit-tab',
          ariaControls: 'profile-edit-panel',
        },
        {
          value: 'identity',
          label: this.$t('profileDialog.identityQr'),
          id: 'profile-contact-tab',
          ariaControls: 'profile-share-panel',
        },
        {
          value: 'receive',
          label: this.$t('profileDialog.stampWallet'),
          id: 'profile-receive-tab',
          ariaControls: 'profile-share-panel',
        },
      ]
    },
    /** Under the username field: what the account holds on the relay, when that differs from
     * what is typed. A held name cannot be given up, only replaced by claiming another. */
    usernameHint(): string {
      const typed = (this.internalUsername ?? '').trim().replace(/^@/, '')
      if (this.heldUsername && typed.toLowerCase() !== this.heldUsername) {
        return this.$t('profile.usernameStillHeld', {
          username: this.heldUsername,
        })
      }
      return this.$t('profile.usernameHint')
    },
    sharingAddress(): string {
      return this.tab === 'receive'
        ? this.receiveAddress
        : this.identityAddress || this.ownIdentityAddress || ''
    },
    accountTypeOptions(): UiSelectOption[] {
      return [
        { value: '0', label: this.$t('profile.accountTypePerson') },
        { value: '1', label: this.$t('profile.accountTypeBot') },
        { value: '2', label: this.$t('profile.accountTypeService') },
        { value: '3', label: this.$t('profile.accountTypeOrganization') },
      ]
    },
    botRoleOptions(): UiSelectOption[] {
      return [
        { value: '0', label: this.$t('profile.botRoleGeneric') },
        { value: '1', label: this.$t('profile.botRoleAssistant') },
        { value: '2', label: this.$t('profile.botRoleFaucet') },
        { value: '3', label: this.$t('profile.botRoleGame') },
        { value: '4', label: this.$t('profile.botRoleBridge') },
        { value: '5', label: this.$t('profile.botRoleMerchant') },
        { value: '6', label: this.$t('profile.botRoleModerator') },
        { value: '7', label: this.$t('profile.botRoleAnnouncer') },
      ]
    },
    linkTypeOptions(): UiSelectOption[] {
      return [
        { value: 'website', label: this.$t('profile.linkTypeWebsite') },
        { value: 'x', label: this.$t('profile.linkTypeX') },
        { value: 'github', label: this.$t('profile.linkTypeGithub') },
        { value: 'nostr', label: this.$t('profile.linkTypeNostr') },
        { value: 'telegram', label: this.$t('profile.linkTypeTelegram') },
        { value: 'discord', label: this.$t('profile.linkTypeDiscord') },
        { value: 'other', label: this.$t('profile.linkTypeOther') },
      ]
    },
  },
  methods: {
    selectLocalAvatar(name: string) {
      const img = new Image()
      img.crossOrigin = 'Anonymous'
      img.onload = (e: Event) => {
        const target = e.target as HTMLImageElement
        if (!target) {
          console.error(
            'err finding target in Profile.vue image onload handler',
          )
          return
        }
        const dataURL = resizeAndCompressImage(target)
        if (dataURL) {
          this.internalAvatar = dataURL
        }
      }
      img.onerror = () => {
        console.warn('Failed to load local avatar image', name)
      }
      // Ticket #51's Vite migration missed this: webpack's dynamic `require()` for a resolved
      // asset URL has no equivalent under Vite (no global `require` exists in dev at all) --
      // `new URL(..., import.meta.url)` is Vite's native replacement, statically analyzable
      // for a bounded-directory template literal like this one.
      img.src = new URL(`../assets/avatars/${name}`, import.meta.url).href
      if (img.complete && (img.naturalWidth !== 0 || img.width !== 0)) {
        const dataURL = resizeAndCompressImage(img)
        if (dataURL) {
          this.internalAvatar = dataURL
        }
      }
    },
    cycleAvatarLeft() {
      this.defaultAvatarIndex =
        (this.defaultAvatarIndex - 1 + defaultAvatars.length) %
        defaultAvatars.length
      this.selectLocalAvatar(defaultAvatars[this.defaultAvatarIndex])
    },
    nameRule(val: unknown): true | string {
      if (typeof val !== 'string') {
        return profileNameRule(String(val ?? ''), (key, params) =>
          this.$t(key, params ?? {}),
        )
      }
      return profileNameRule(val, (key, params) => this.$t(key, params ?? {}))
    },
    usernameRule(val: unknown): true | string {
      const text = typeof val === 'string' ? val : ''
      if (!text || !text.trim()) {
        return true
      }
      const res = validateProfileUsername(text)
      if (!res.valid) {
        return this.$t('profile.invalidUsername')
      }
      return true
    },
    addLink() {
      this.internalLinks = [
        ...this.internalLinks,
        {
          type: 'website',
          url: '',
          label: '',
        },
      ]
      this.$emit('update:links', this.internalLinks)
    },
    removeLink(index: number) {
      this.internalLinks = this.internalLinks.filter((_, i) => i !== index)
      this.$emit('update:links', this.internalLinks)
    },
    cycleAvatarRight() {
      this.defaultAvatarIndex =
        (this.defaultAvatarIndex + 1) % defaultAvatars.length
      this.selectLocalAvatar(defaultAvatars[this.defaultAvatarIndex])
    },
    async copySharingAddress() {
      if (!this.sharingAddress) return
      try {
        await copyToClipboard(this.sharingAddress)
        addressCopiedNotify()
      } catch (err) {
        errorNotify(err, {
          fallbackKey: 'receiveBitcoinDialog.unableCopyAddress',
        })
      }
    },
  },
  watch: {
    // Settings' profile row links to /profile?tab=identity; the page may already be mounted
    // (desktop drawer, back/forward), so the query is followed, not read once.
    '$route.query.tab'(value: unknown) {
      this.tab = profileTabFromQuery(value)
    },
    // And written back in place (a replace: switching tabs adds no history entry), so Back,
    // Forward and a reload return to the tab that was open. Only once any navigation under way
    // (the user's Back) has settled: a write then would cancel it.
    async 'tab'() {
      if (!this.$router) return
      await navigationIdle()
      if (navigationPending()) return
      const value = this.tab
      const route = this.$route
      if (!route || route.path !== '/profile') return
      if (profileTabFromQuery(route.query.tab) === value) return
      const query = { ...route.query }
      if (value === 'profile') delete query.tab
      else query.tab = value
      void this.$router.replace({ path: route.path, query, hash: route.hash })
    },
    'internalName'(value: string) {
      this.$emit('update:name', normalizedProfileName(value))
    },
    'internalUsername'(value: string) {
      const res = validateProfileUsername(value)
      this.$emit('update:username', res.normalized ?? value.trim())
    },
    'internalLocation'(value: string) {
      this.$emit('update:location', value)
    },
    'internalBio'(value: string) {
      this.$emit('update:bio', value)
    },
    'internalAvatar'(value) {
      this.$emit('update:avatar', value)
    },
    'internalAcceptancePrice'(value) {
      this.$emit('update:acceptancePrice', value)
    },
    'internalLinks': {
      handler(value) {
        this.$emit('update:links', value)
      },
      deep: true,
    },
    'name'(val: string) {
      if (val !== this.internalName) this.internalName = val
    },
    'username'(val: string) {
      if (val !== this.internalUsername) this.internalUsername = val
    },
    'location'(val: string) {
      if (val !== this.internalLocation) this.internalLocation = val
    },
    'bio'(val: string) {
      if (val !== this.internalBio) this.internalBio = val
    },
    'avatar'(val: string) {
      if (val !== this.internalAvatar) this.internalAvatar = val
    },
    'links': {
      handler(val: ProfileLinkItem[] | undefined) {
        if (JSON.stringify(val ?? []) !== JSON.stringify(this.internalLinks)) {
          this.internalLinks = val ? JSON.parse(JSON.stringify(val)) : []
        }
      },
      deep: true,
    },
    'internalAccountType'(newVal: number) {
      this.$emit('update:accountType', newVal)
      if (newVal !== 1 && newVal !== 2) {
        this.internalBotRole = undefined
        this.$emit('update:botRole', undefined)
      }
    },
    'internalBotRole'(newVal: number | undefined) {
      this.$emit('update:botRole', newVal)
    },
    'accountType'(newVal: number) {
      if (newVal !== this.internalAccountType) {
        this.internalAccountType = newVal ?? 0
      }
    },
    'botRole'(newVal: number | undefined) {
      if (newVal !== this.internalBotRole) {
        this.internalBotRole = newVal
      }
    },
    async 'avatarPath'(val: File | null) {
      if (val == null) {
        return
      }
      try {
        // Compress once from the selected original, rather than re-encoding a thumbnail.
        const compressed = await compressAvatarFile(val)
        if (compressed) this.internalAvatar = compressed
      } catch (err) {
        console.error('Failed to process avatar file upload', err)
      }
    },
  },
  created() {
    if (!this.avatar) {
      this.selectLocalAvatar(defaultAvatars[this.defaultAvatarIndex])
    }
  },
})
</script>

<style scoped>
.profile-component-root {
  display: flex;
  flex-direction: column;
  flex-wrap: nowrap;
  flex: 1 1 auto;
  min-width: 0;
  max-width: 100%;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}

.profile-layout {
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  min-height: 0;
}

.profile-navigation {
  border-bottom: 1px solid
    color-mix(in srgb, var(--q-color-text) 12%, transparent);
}

.profile-content {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  container-type: inline-size;
}

.profile-tab-panels {
  position: relative;
  min-width: 0;
  max-width: 100%;
  min-height: 100%;
  background: var(--q-color-background);
}

.profile-tab-panel {
  box-sizing: border-box;
  width: 100%;
  max-width: 1120px;
  margin-inline: 0;
  padding: clamp(12px, 2cqi, 20px);
  padding-bottom: calc(48px + env(safe-area-inset-bottom, 0px));
  background: var(--q-color-background);
}

.profile-edit-form {
  display: grid;
  gap: 20px;
  min-width: 0;
}

.profile-edit-top {
  display: grid;
  grid-template-columns: minmax(0, 440px) clamp(156px, 26cqi, 200px);
  gap: clamp(16px, 3cqi, 24px);
  align-items: start;
  min-width: 0;
}

.profile-identity-col {
  display: grid;
  gap: 20px;
  min-width: 0;
}

.profile-edit-details {
  display: grid;
  gap: 20px;
  width: 100%;
  min-width: 0;
}

.profile-more-toggle {
  justify-self: start;
}

.profile-field {
  min-width: 0;
}

.profile-avatar-col {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.profile-select-field {
  width: 100%;
}

.profile-muted-text {
  color: var(--q-color-text-secondary);
}

.profile-avatar-img {
  display: block;
  width: 100%;
  aspect-ratio: 1;
  object-fit: cover;
  border-radius: 12px;
}

.identity-address-input {
  width: 100%;
  min-width: 0;
}

.identity-address-input :deep(.ui-input__control) {
  gap: 8px;
}

.identity-address-input :deep(.ui-input__native) {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding-right: 4px;
}

.identity-address-input :deep(.ui-input__append) {
  flex: 0 0 auto;
  padding-left: 4px;
}

.identity-layout {
  display: flex;
  flex-wrap: wrap;
  align-items: start;
  justify-content: center;
  gap: clamp(16px, 4cqi, 32px);
  min-width: 0;
}

.identity-qr-column {
  flex: 0 1 280px;
  min-width: 0;
  max-width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.identity-qr-card {
  box-sizing: border-box;
  max-width: 100%;
  margin: 0 auto;
}

.identity-qr-card :deep(canvas),
.identity-qr-placeholder {
  display: block;
  width: min(240px, 100%) !important;
  height: auto !important;
  aspect-ratio: 1;
  margin: 0 auto;
}

.identity-details {
  flex: 1 1 320px;
  min-width: 0;
}

.profile-add-link-btn {
  padding: 4px 12px !important;
}

.profile-add-link-btn :deep(.ui-btn__content) {
  gap: 6px;
}

.profile-link-row {
  display: grid;
  grid-template-columns:
    minmax(112px, 1.1fr) minmax(0, 2fr) minmax(0, 1.1fr)
    auto;
  gap: 8px;
  align-items: center;
  width: 100%;
  min-width: 0;
}

.profile-link-cell {
  min-width: 0;
  max-width: 100%;
}

.profile-link-cell :deep(.ui-select__trigger) {
  min-width: 0;
  width: 100%;
  max-width: 100%;
  box-sizing: border-box;
}

.profile-link-cell :deep(.ui-input) {
  width: 100%;
  min-width: 0;
}

.profile-link-cell--remove {
  display: flex;
  justify-content: center;
}

@container (max-width: 690px) {
  .profile-link-row {
    grid-template-columns: minmax(0, 1fr) auto;
  }

  .profile-link-cell--type,
  .profile-link-cell--url {
    grid-column: 1 / -1;
  }
}

.profile-tabs {
  padding-inline: clamp(6px, 2vw, 16px);
}

.profile-tabs :deep(.ui-tabs__trigger) {
  padding-inline: clamp(8px, 2vw, 14px);
}

@media (max-width: 767px) {
  .profile-tabs :deep(.ui-tabs__trigger) {
    min-height: 44px;
  }
  .profile-select-field :deep(.ui-select__trigger) {
    min-height: 44px;
  }
  .profile-edit-top {
    gap: 24px;
  }
}

.profile-tab-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.profile-tab-label {
  white-space: normal;
  text-align: left;
  line-height: 1.25;
}

@container (max-width: 599px) {
  .profile-edit-top {
    grid-template-columns: minmax(0, 1fr);
  }
  .profile-avatar-col {
    grid-row: 1;
    width: min(100%, 180px);
    justify-self: center;
  }
}

.profile-more-summary {
  cursor: pointer;
  min-height: 44px;
  display: flex;
  align-items: center;
  padding: 8px 0;
  color: var(--ui-text-muted, inherit);
  user-select: none;
}

.profile-tab-select {
  min-height: 44px;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--ui-overlay-border, rgba(128, 128, 128, 0.35));
  background: var(--q-color-bg-surface, transparent);
  color: inherit;
  font: inherit;
}
</style>
