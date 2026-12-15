<template>
  <div class="column no-wrap profile-component-root">
    <div
      class="col profile-splitter"
      :class="{ 'profile-splitter--horizontal': !isDesktopLayout }"
    >
      <div
        class="profile-splitter__before"
        :style="isDesktopLayout ? { width: `${splitterSize}px` } : undefined"
      >
        <UiTabs
          v-model="tab"
          :items="tabItems"
          :orientation="isDesktopLayout ? 'vertical' : 'horizontal'"
          decoupled
          class="text-primary profile-tabs"
        >
          <template #trigger="{ item }">
            <span
              class="profile-tab-trigger"
              :data-test="
                item.value === 'identity'
                  ? 'profile-tab-identity'
                  : 'profile-tab-edit'
              "
            >
              <UiIcon
                :name="item.value === 'identity' ? 'qr_code_2' : 'person'"
                size="20px"
              />
              <span class="profile-tab-label">{{ item.label }}</span>
            </span>
          </template>
        </UiTabs>
      </div>
      <div class="profile-splitter__after">
        <div class="profile-tab-panels" data-test="tab-panels">
          <div
            v-show="tab === 'profile'"
            class="profile-tab-panel q-pa-md"
            data-panel="profile"
          >
            <div class="row profile-edit-row">
              <div class="col-12 col-sm-8 profile-fields-col">
                <div class="row q-pa-md">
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
                <div class="row q-pa-md">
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
                <div class="row q-pa-md">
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
                <div class="row q-pa-md">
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
                <div class="row q-pa-md">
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
                  class="row q-pa-md"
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
                <div class="q-pa-md">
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
              <div class="col-12 col-sm-4 q-pa-md profile-avatar-col">
                <div
                  class="row items-center justify-between no-wrap bg-primary text-white shadow-2 profile-avatar-toolbar"
                  style="border-radius: 10px 10px 0px 0px"
                >
                  <div
                    class="profile-avatar-title"
                    data-test="profile-upload-avatar-title"
                  >
                    {{ $t('profile.uploadAvatar') }}
                  </div>
                  <UiInput
                    ref="filePicker"
                    v-model="avatarPath"
                    type="file"
                    accept="image/*"
                    filled
                    class="q-sr-only"
                    data-test="profile-avatar-file-input"
                  />
                  <UiButton
                    flat
                    round
                    dense
                    text-color="white"
                    icon="add_a_photo"
                    :aria-label="$t('a11y.choosePhoto')"
                    data-test="profile-choose-avatar-btn"
                    @click="chooseAvatar"
                  />
                </div>
                <div>
                  <img
                    :src="internalAvatar"
                    :alt="$t('profile.uploadAvatar')"
                    class="profile-avatar-img cursor-pointer"
                    @click="chooseAvatar"
                  />
                  <div class="text-center">
                    <UiButton
                      flat
                      icon="navigate_before"
                      :aria-label="$t('a11y.previousAvatar')"
                      @click="cycleAvatarLeft"
                    />
                    <UiButton
                      flat
                      icon="navigate_next"
                      :aria-label="$t('a11y.nextAvatar')"
                      @click="cycleAvatarRight"
                    />
                  </div>
                  <div class="q-mt-sm text-center">
                    <UiButton
                      outline
                      color="primary"
                      icon="qr_code_2"
                      :label="$t('profileDialog.viewIdentityQr')"
                      class="full-width"
                      data-test="profile-quick-qr-btn"
                      @click="tab = 'identity'"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div
            v-show="tab === 'identity'"
            class="profile-tab-panel q-pa-md"
            data-panel="identity"
            data-test="profile-panel-identity"
          >
            <div class="identity-layout">
              <div class="identity-qr-column text-center">
                <div
                  class="identity-qr-card q-pa-md bg-white rounded-borders shadow-2 inline-block"
                  data-test="profile-identity-qr-container"
                >
                  <qrcode-vue
                    v-if="resolvedIdentityAddress"
                    :value="resolvedIdentityAddress"
                    :size="240"
                    level="H"
                    data-test="profile-identity-qr"
                  />
                  <UiSkeleton v-else class="identity-qr-placeholder" square />
                </div>
                <div class="text-caption profile-muted-text q-mt-sm">
                  {{ $t('profileDialog.scanPrompt') }}
                </div>
              </div>
              <div class="identity-details">
                <div class="text-h5 text-weight-bold text-primary q-mb-xs">
                  {{ internalName || $t('profile.unnamed') }}
                </div>
                <div
                  v-if="internalUsername"
                  class="text-subtitle1 profile-muted-text q-mb-md"
                >
                  {{ internalUsername }}
                </div>

                <div class="q-mb-md">
                  <div class="text-subtitle2 text-weight-medium q-mb-xs">
                    {{ $t('profileDialog.identityAddressLabel') }}
                  </div>
                  <UiInput
                    outlined
                    readonly
                    :model-value="resolvedIdentityAddress"
                    class="identity-address-input"
                    data-test="profile-identity-address-input"
                  >
                    <template #append>
                      <UiButton
                        flat
                        round
                        dense
                        icon="content_copy"
                        color="primary"
                        :aria-label="$t('a11y.copyAddress')"
                        :disable="!resolvedIdentityAddress"
                        data-test="profile-copy-identity-btn"
                        @click="copyIdentityAddress"
                      />
                    </template>
                  </UiInput>
                  <div class="text-caption profile-muted-text q-mt-xs">
                    {{ $t('profileDialog.identityExplanation') }}
                  </div>
                </div>

                <UiCard
                  flat
                  bordered
                  class="q-pa-sm app-banner--neutral identity-explainer-card"
                  data-test="profile-identity-explainer-card"
                >
                  <div class="row items-center no-wrap">
                    <UiIcon
                      name="account_balance_wallet"
                      color="primary"
                      size="md"
                      class="q-mr-sm"
                    />
                    <div class="identity-explainer-text">
                      <div class="text-caption text-weight-bold">
                        {{ $t('profileDialog.receiveVsIdentityTitle') }}
                      </div>
                      <div class="text-caption identity-explainer-body">
                        {{ $t('profileDialog.receiveVsIdentityBody') }}
                      </div>
                    </div>
                  </div>
                  <div class="row justify-end q-mt-xs">
                    <UiButton
                      flat
                      dense
                      no-caps
                      color="primary"
                      icon-right="arrow_forward"
                      :label="$t('profileDialog.goToWallet')"
                      data-test="profile-goto-wallet"
                      @click="navigateToWallet"
                    />
                  </div>
                </UiCard>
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
  UiCard,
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
import { getOwnCanonicalAddress } from '../utils/own-address'
import { addressCopiedNotify, errorNotify } from '../utils/notifications'
import { isNarrowWidth } from '../utils/layout'
import { getEffectiveScreenWidth } from '../utils/mobile-viewport-scale'
import { navigationIdle, navigationPending } from '../utils/navigation'
import { useBreakpoints } from '../utils/platform'

export type ProfileLinkItem = {
  type: string
  url: string
  label?: string
}

function profileTabFromQuery(tab: unknown): 'profile' | 'identity' {
  return tab === 'identity' ? 'identity' : 'profile'
}

export default defineComponent({
  components: {
    QrcodeVue,
    UiButton,
    UiCard,
    UiIcon,
    UiInput,
    UiSelect,
    UiSkeleton,
    UiTabs,
  },
  setup() {
    const filePicker = ref<InstanceType<typeof UiInput> | null>(null)
    const chooseAvatar = (event: Event) => filePicker.value?.pickFiles(event)
    const breakpoints = useBreakpoints()
    return {
      filePicker,
      chooseAvatar,
      screenWidth: breakpoints.width,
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
      splitterSize: 168,
      internalAvatar: this.avatar,
      internalBio: this.bio,
      internalName: this.name,
      internalUsername: this.username,
      internalLocation: this.location,
      internalLinks: (this.links
        ? JSON.parse(JSON.stringify(this.links))
        : []) as ProfileLinkItem[],
      internalAcceptancePrice: this.acceptancePrice,
      internalIdentityAddress: this.identityAddress,
      internalAccountType: this.accountType ?? 0,
      internalBotRole: this.botRole,
      avatarPath: null as File | null,
      tab: profileTabFromQuery(
        (this as { $route?: { query?: { tab?: unknown } } }).$route?.query?.tab,
      ),
      defaultAvatarIndex: Math.floor(Math.random() * defaultAvatars.length),
    }
  },
  computed: {
    isDesktopLayout(): boolean {
      const rawWidth =
        typeof this.screenWidth === 'number' && this.screenWidth > 0
          ? this.screenWidth
          : typeof window !== 'undefined'
          ? window.innerWidth
          : 1024
      return (
        !isNarrowWidth(getEffectiveScreenWidth(rawWidth)) && rawWidth >= 600
      )
    },
    tabItems(): UiTabItem[] {
      return [
        { value: 'profile', label: this.$t('profileDialog.profile') },
        { value: 'identity', label: this.$t('profileDialog.identityQr') },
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
    resolvedIdentityAddress(): string {
      return this.identityAddress || this.internalIdentityAddress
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
    async copyIdentityAddress() {
      if (!this.resolvedIdentityAddress) return
      try {
        await copyToClipboard(this.resolvedIdentityAddress)
        addressCopiedNotify()
      } catch (err) {
        errorNotify(err, {
          fallbackKey: 'receiveBitcoinDialog.unableCopyAddress',
        })
      }
    },
    navigateToWallet() {
      if (this.$router) {
        void this.$router.push('/wallet')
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
      if (value === 'identity') query.tab = value
      else delete query.tab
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
    if (!this.internalIdentityAddress) {
      void getOwnCanonicalAddress().then(addr => {
        if (addr) {
          this.internalIdentityAddress = addr
        }
      })
    }
  },
})
</script>

<style scoped>
.profile-component-root {
  display: flex;
  flex-direction: column;
  flex-wrap: nowrap;
  flex: 1 1 0%;
  min-width: 0;
  max-width: 100%;
  min-height: 0;
  overflow: hidden;
}

.profile-splitter {
  display: flex;
  flex-wrap: nowrap;
  flex: 1 1 0%;
  min-width: 0;
  max-width: 100%;
  min-height: 0;
}

.profile-splitter--horizontal {
  flex-direction: column;
}

.profile-splitter__before {
  position: relative;
  z-index: 1;
  flex: 0 0 auto;
  background: var(--q-color-background);
  border-right: 1px solid
    color-mix(in srgb, var(--q-color-text) 12%, transparent);
}

.profile-splitter--horizontal .profile-splitter__before {
  width: 100%;
  height: auto;
  border-right: none;
  border-bottom: 1px solid
    color-mix(in srgb, var(--q-color-text) 12%, transparent);
}

.profile-splitter__after {
  flex: 1 1 0%;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-overflow-scrolling: touch;
}

.profile-tab-panels {
  position: relative;
  min-width: 0;
  max-width: 100%;
  min-height: 100%;
  background: var(--q-color-background);
}

.profile-tab-panel {
  padding-bottom: 24px;
  background: var(--q-color-background);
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
  align-items: center;
  justify-content: center;
  gap: 24px;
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
  grid-template-columns: minmax(112px, 1.1fr) minmax(0, 2fr) minmax(0, 1.1fr) auto;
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

@media (max-width: 599px) {
  .profile-link-row {
    grid-template-columns: minmax(0, 1fr) auto;
  }

  .profile-link-cell--type,
  .profile-link-cell--url {
    grid-column: 1 / -1;
  }
}

.profile-avatar-toolbar {
  min-height: 48px;
  padding: 6px 12px;
  gap: 8px;
}

.profile-avatar-title {
  font-size: 1rem;
  font-weight: 500;
  line-height: 1.25;
  padding: 0;
  white-space: normal;
  overflow: visible;
  text-overflow: clip;
}

.profile-tabs {
  width: 100%;
}

.profile-tabs :deep(.ui-tabs__trigger) {
  width: 100%;
  padding: 8px 14px;
}

.profile-tab-trigger {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}

.profile-tab-label {
  white-space: normal;
  text-align: center;
  line-height: 1.25;
}

.identity-explainer-text {
  min-width: 0;
}

.identity-explainer-body {
  opacity: 0.85;
}

@media (max-width: 800px) {
  .profile-splitter {
    flex-direction: column;
  }
  .profile-splitter__before {
    height: auto !important;
    width: 100% !important;
    border-right: none;
    border-bottom: 1px solid
      color-mix(in srgb, var(--q-color-text) 12%, transparent);
  }
  .profile-edit-row {
    flex-direction: column;
    flex-wrap: nowrap;
  }
  .profile-avatar-col {
    order: -1;
    width: 100%;
    max-width: 360px;
    margin: 0 auto;
  }
  .profile-fields-col {
    width: 100%;
    max-width: 100%;
  }
  .identity-layout {
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    gap: 16px;
  }
  .identity-qr-column {
    flex: 0 0 auto;
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  .identity-details {
    flex: 0 0 auto;
    width: 100%;
    text-align: center;
  }
  .identity-details :deep(.ui-card),
  .identity-details .q-mb-md {
    text-align: left;
  }
}
</style>
