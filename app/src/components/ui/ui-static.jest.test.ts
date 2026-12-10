/** @jest-environment jsdom */

import fs from 'fs'
import path from 'path'
import { defineComponent, h, nextTick, ref } from 'vue'
import { createMemoryHistory, createRouter, RouterLink } from 'vue-router'
import { mount } from '@vue/test-utils'
import {
  UI_LAYOUT_SHELL_KEY,
  UiAvatar,
  UiBadge,
  UiBanner,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiChip,
  UiFooter,
  UiForm,
  UiHeader,
  UiInnerLoading,
  UiInput,
  UiList,
  UiListItem,
  UiPage,
  UiPageContainer,
  UiPageSticky,
  UiProgress,
  UiScrollArea,
  UiSeparator,
  UiSkeleton,
  UiSpinner,
  UiToolbar,
  provideUiContext,
} from './index'

describe('Wave 2A Static UI Primitives (C3, C9, C10, C12)', () => {
  describe('UiButton', () => {
    it('renders label, icons, tooltip attribute, and enforces non-pill sentence-case defaults', async () => {
      const onClick = jest.fn()
      const wrapper = mount(UiButton, {
        props: {
          label: 'Send message',
          icon: 'send',
          color: 'primary',
          tooltip: 'Send now',
        },
        attrs: {
          onClick,
        },
      })

      expect(wrapper.classes()).toContain('ui-btn')
      expect(wrapper.classes()).toContain('ui-btn--filled-primary')
      expect(wrapper.classes()).not.toContain('ui-btn--rounded')
      expect(wrapper.attributes('data-no-caps')).toBe('true')
      expect(wrapper.attributes('title')).toBe('Send now')
      expect(wrapper.find('.ui-btn__label').text()).toBe('Send message')
      expect(wrapper.find('.ui-icon').exists()).toBe(true)

      await wrapper.trigger('click')
      expect(onClick).toHaveBeenCalledTimes(1)
      wrapper.unmount()
    })

    it('suppresses click events and renders spinner when loading or disabled', async () => {
      const wrapper = mount(UiButton, {
        props: { label: 'Save', loading: true },
      })
      expect(wrapper.find('.ui-spinner').exists()).toBe(true)
      expect(wrapper.attributes('aria-busy')).toBe('true')
      await wrapper.trigger('click')
      expect(wrapper.emitted('click')).toBeUndefined()
      wrapper.unmount()
    })

    it('renders RouterLink when `to` is set and not disabled, and falls back to disabled button when disabled', async () => {
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/', component: { template: '<div />' } },
          { path: '/setup', component: { template: '<div />' } },
        ],
      })
      await router.push('/')
      await router.isReady()

      const active = mount(UiButton, {
        props: { label: 'Get started', to: '/setup' },
        global: { plugins: [router] },
      })
      expect(active.element.tagName).toBe('A')
      expect(active.attributes('href')).toBe('/setup')
      await active.trigger('click')
      await nextTick()
      await router.isReady()
      expect(router.currentRoute.value.path).toBe('/setup')
      active.unmount()

      await router.push('/')
      const disabled = mount(UiButton, {
        props: { label: 'Get started', to: '/setup', disable: true },
        global: { plugins: [router] },
      })
      expect(disabled.element.tagName).toBe('BUTTON')
      expect(disabled.attributes('disabled')).toBeDefined()
      expect(disabled.attributes('aria-disabled')).toBe('true')
      expect(disabled.attributes('to')).toBeUndefined()
      await disabled.trigger('click')
      await nextTick()
      expect(router.currentRoute.value.path).toBe('/')
      disabled.unmount()
    })

    it('wires RouterLink and localized labels via provideUiContext', async () => {
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/', component: { template: '<div />' } },
          { path: '/wallet', component: { template: '<div />' } },
        ],
      })
      await router.push('/')
      await router.isReady()

      const Host = defineComponent({
        setup() {
          provideUiContext({
            linkComponent: RouterLink,
            translate: (key: string) =>
              key === 'remove' ? 'Supprimer' : key,
          })
          return () =>
            h('div', [
              h(UiButton, { label: 'Open wallet', to: '/wallet' }),
              h(UiChip, { label: 'Tag', removable: true }),
            ])
        },
      })

      const wrapper = mount(Host, {
        global: { plugins: [router] },
      })
      const link = wrapper.find('a.ui-btn')
      expect(link.exists()).toBe(true)
      expect(link.attributes('href')).toBe('/wallet')
      await link.trigger('click')
      await nextTick()
      expect(router.currentRoute.value.path).toBe('/wallet')

      const removeBtn = wrapper.find('.ui-chip__remove')
      expect(removeBtn.attributes('aria-label')).toBe('Supprimer')
      wrapper.unmount()
    })
  })

  describe('UiCard, UiList, and display primitives', () => {
    it('renders UiCard with sections and aligned actions', () => {
      const wrapper = mount({
        components: { UiCard, UiCardSection, UiCardActions },
        template: `
          <UiCard flat bordered>
            <UiCardSection>Body</UiCardSection>
            <UiCardActions align="right">Action</UiCardActions>
          </UiCard>
        `,
      })
      expect(wrapper.find('.ui-card--flat.ui-card--bordered').exists()).toBe(
        true,
      )
      expect(wrapper.find('.ui-card__section').text()).toBe('Body')
      expect(wrapper.find('.ui-card__actions--align-right').text()).toBe(
        'Action',
      )
      wrapper.unmount()
    })

    it('renders UiList and clickable UiListItem with keyboard activation', async () => {
      const onClick = jest.fn()
      const wrapper = mount({
        components: { UiList, UiListItem },
        setup: () => ({ onClick }),
        template: `
          <UiList bordered separator>
            <UiListItem clickable active @click="onClick">
              <template #avatar>A</template>
              Main
              <template #side>S</template>
            </UiListItem>
          </UiList>
        `,
      })

      const item = wrapper.find('.ui-list-item')
      expect(item.classes()).toContain('ui-list-item--active')
      expect(item.attributes('role')).toBe('button')
      await item.trigger('keydown.enter')
      expect(onClick).toHaveBeenCalledTimes(1)
      wrapper.unmount()
    })

    it('renders UiBadge, UiChip (with remove), UiBanner, UiAvatar, UiSeparator, UiSkeleton, UiSpinner, UiProgress, UiInnerLoading', async () => {
      const badge = mount(UiBadge, { props: { label: '3', rounded: true } })
      expect(badge.text()).toBe('3')
      expect(badge.classes()).toContain('ui-badge--rounded')
      badge.unmount()

      const chip = mount(UiChip, {
        props: { label: 'Topic', removable: true, icon: 'forum' },
      })
      await chip.find('.ui-chip__remove').trigger('click')
      expect(chip.emitted('remove')).toHaveLength(1)
      chip.unmount()

      const banner = mount(UiBanner, {
        props: { tone: 'warning', dense: true },
        slots: { default: 'Network offline' },
      })
      expect(banner.classes()).toContain('ui-banner--warning')
      expect(banner.text()).toContain('Network offline')
      banner.unmount()

      const avatar = mount(UiAvatar, {
        props: { icon: 'person', size: '32px' },
      })
      expect(avatar.find('.ui-icon').exists()).toBe(true)
      avatar.unmount()

      const sep = mount(UiSeparator, { props: { vertical: true } })
      expect(sep.attributes('aria-orientation')).toBe('vertical')
      sep.unmount()

      const skel = mount(UiSkeleton, {
        props: { type: 'circle', size: '40px' },
      })
      expect(skel.classes()).toContain('ui-skeleton--circle')
      skel.unmount()

      const spin = mount(UiSpinner, { props: { size: 'sm' } })
      expect(spin.attributes('role')).toBe('progressbar')
      spin.unmount()

      const prog = mount(UiProgress, { props: { value: 0.45, rounded: true } })
      expect(prog.attributes('aria-valuenow')).toBe('45')
      prog.unmount()

      const loading = mount(UiInnerLoading, {
        props: { showing: true, label: 'Syncing...' },
      })
      expect(loading.find('.ui-spinner').exists()).toBe(true)
      expect(loading.text()).toContain('Syncing...')
      loading.unmount()
    })
  })

  describe('UiForm & UiInput (C9)', () => {
    it('validates :rules via provide/inject and blocks/emits submit via .submit()', async () => {
      const onSubmit = jest.fn()
      const nameVal = ref('')
      const formRef = ref<{
        submit: () => Promise<boolean>
        resetValidation: () => void
      } | null>(null)

      const Host = defineComponent({
        components: { UiForm, UiInput },
        setup() {
          const rules = [
            (val: unknown) =>
              (typeof val === 'string' && val.trim().length > 0) ||
              'Name is required',
          ]
          return { nameVal, rules, onSubmit, formRef }
        },
        template: `
          <UiForm ref="formRef" @submit="onSubmit">
            <UiInput v-model="nameVal" label="Display name" :rules="rules" />
          </UiForm>
        `,
      })

      const wrapper = mount(Host)
      const firstResult = await formRef.value?.submit()
      await nextTick()

      expect(firstResult).toBe(false)
      expect(onSubmit).not.toHaveBeenCalled()
      expect(wrapper.find('.ui-input__error').text()).toBe('Name is required')
      expect(wrapper.find('input').attributes('aria-invalid')).toBe('true')

      nameVal.value = 'Alice'
      await nextTick()

      const secondResult = await formRef.value?.submit()
      await nextTick()

      expect(secondResult).toBe(true)
      expect(onSubmit).toHaveBeenCalledTimes(1)
      expect(wrapper.find('.ui-input__error').exists()).toBe(false)
      wrapper.unmount()
    })

    it('forwards .focus(), .openPicker(), and supports autogrow textarea', async () => {
      const textWrapper = mount(UiInput, {
        props: {
          modelValue: 'Line 1\nLine 2',
          type: 'textarea',
          autogrow: true,
        },
        attachTo: document.body,
      })

      const textarea = textWrapper.find('textarea')
        .element as HTMLTextAreaElement
      Object.defineProperty(textarea, 'scrollHeight', {
        configurable: true,
        value: 84,
      })
      await textWrapper.setProps({ modelValue: 'Line 1\nLine 2\nLine 3' })
      await nextTick()
      expect(textarea.style.height).toBe('84px')

      const vm = textWrapper.vm as unknown as { focus: () => void }
      vm.focus()
      expect(document.activeElement).toBe(textarea)
      textWrapper.unmount()

      const fileWrapper = mount(UiInput, {
        props: { type: 'file', accept: 'image/*' },
      })
      const fileInput = fileWrapper.find('input[type="file"]')
        .element as HTMLInputElement
      const clickSpy = jest.spyOn(fileInput, 'click').mockImplementation(() => {
        // noop
      })
      const fileVm = fileWrapper.vm as unknown as { openPicker: () => void }
      fileVm.openPicker()
      expect(clickSpy).toHaveBeenCalledTimes(1)
      fileWrapper.unmount()
    })

    it('assigns unique ids to multiple UiInput instances and links each label', () => {
      const Host = defineComponent({
        components: { UiInput },
        template: `
          <div>
            <UiInput label="Display name" model-value="" />
            <UiInput label="Location" model-value="" />
          </div>
        `,
      })
      const wrapper = mount(Host)
      const labels = wrapper.findAll('label.ui-input__label')
      const inputs = wrapper.findAll('input.ui-input__native')
      expect(labels).toHaveLength(2)
      expect(inputs).toHaveLength(2)

      const firstId = inputs[0].attributes('id')
      const secondId = inputs[1].attributes('id')
      expect(firstId).toBeTruthy()
      expect(secondId).toBeTruthy()
      expect(firstId).not.toBe(secondId)
      expect(labels[0].attributes('for')).toBe(firstId)
      expect(labels[1].attributes('for')).toBe(secondId)
      wrapper.unmount()
    })
  })

  describe('UiScrollArea (C10)', () => {
    it('exposes [data-scroll-target], getScrollTarget(), setScrollPosition(), and normalized @scroll metrics', async () => {
      const wrapper = mount(UiScrollArea, {
        props: { dataScrollKey: 'chat-main' },
        slots: { default: '<div class="inner">Messages</div>' },
      })

      const target = wrapper.find('[data-scroll-target]')
      expect(target.exists()).toBe(true)
      expect(target.attributes('data-scroll-key')).toBe('chat-main')

      const vm = wrapper.vm as unknown as {
        getScrollTarget: () => HTMLElement | null
        setScrollPosition: (
          axis: 'vertical' | 'horizontal',
          offset: number,
          duration?: number,
        ) => void
      }

      const el = vm.getScrollTarget()
      expect(el).toBe(target.element)

      Object.defineProperty(el, 'scrollHeight', {
        configurable: true,
        value: 1200,
      })
      Object.defineProperty(el, 'clientHeight', {
        configurable: true,
        value: 400,
      })

      vm.setScrollPosition('vertical', 320, 0)
      expect(el?.scrollTop).toBe(320)

      await target.trigger('scroll')
      const emitted = wrapper.emitted('scroll')
      expect(emitted).toHaveLength(1)
      expect(emitted?.[0][0]).toMatchObject({
        verticalPosition: 320,
        verticalSize: 1200,
        verticalContainerSize: 400,
        verticalPercentage: 0.4,
      })
      wrapper.unmount()
    })
  })

  describe('Native semantic structural shell wrappers (C12 / Wave 4)', () => {
    it('renders native semantic shell elements and invokes :style-fn on UiPage', () => {
      const styleFn = jest.fn((offset: number, vh: number) => ({
        height: `${vh - offset}px`,
      }))

      const wrapper = mount({
        components: {
          UiHeader,
          UiToolbar,
          UiPageContainer,
          UiPage,
          UiFooter,
          UiPageSticky,
        },
        setup: () => ({ styleFn }),
        template: `
          <div>
            <UiHeader><UiToolbar>Header</UiToolbar></UiHeader>
            <UiPageContainer>
              <UiPage :style-fn="styleFn">
                Body
                <UiPageSticky position="bottom-right">FAB</UiPageSticky>
              </UiPage>
            </UiPageContainer>
            <UiFooter>Footer</UiFooter>
          </div>
        `,
      })

      expect(wrapper.find('header.ui-header[data-ui-header]').exists()).toBe(
        true,
      )
      expect(wrapper.find('.ui-toolbar').exists()).toBe(true)
      expect(
        wrapper.find('.ui-page-container[data-ui-page-container]').exists(),
      ).toBe(true)
      expect(wrapper.find('main.ui-page[data-ui-page]').exists()).toBe(true)
      expect(styleFn).toHaveBeenCalled()
      expect(wrapper.find('footer.ui-footer[data-ui-footer]').exists()).toBe(
        true,
      )
      expect(
        wrapper.find('.ui-page-sticky.ui-page-sticky--bottom-right').exists(),
      ).toBe(true)
      wrapper.unmount()
    })

    it('renders semantic native elements when Wave 4 shell provides isNativeShell=true', () => {
      const styleFn = (offset: number, vh: number) => ({
        minHeight: `${Math.max(0, vh - offset)}px`,
      })

      const wrapper = mount(
        {
          components: {
            UiHeader,
            UiToolbar,
            UiPageContainer,
            UiPage,
            UiFooter,
          },
          setup: () => ({ styleFn }),
          template: `
            <div>
              <UiHeader><UiToolbar>Top</UiToolbar></UiHeader>
              <UiPageContainer>
                <UiPage :style-fn="styleFn">Main</UiPage>
              </UiPageContainer>
              <UiFooter>Bottom</UiFooter>
            </div>
          `,
        },
        {
          global: {
            provide: {
              [UI_LAYOUT_SHELL_KEY as symbol]: {
                headerHeight: ref(56),
                footerHeight: ref(48),
                leftDrawerWidth: ref(0),
                rightDrawerWidth: ref(0),
                isNativeShell: true,
                setHeaderHeight: jest.fn(),
                setFooterHeight: jest.fn(),
                setLeftDrawerWidth: jest.fn(),
                setRightDrawerWidth: jest.fn(),
              },
            },
          },
        },
      )

      expect(wrapper.find('header.ui-header').exists()).toBe(true)
      expect(wrapper.find('.ui-toolbar').exists()).toBe(true)
      expect(wrapper.find('.ui-page-container').exists()).toBe(true)
      expect(wrapper.find('main.ui-page').exists()).toBe(true)
      expect(wrapper.find('footer.ui-footer').exists()).toBe(true)
      wrapper.unmount()
    })
  })

  describe('Stylesheet & Token Hygiene (ui-static.scss)', () => {
    it('contains zero hardcoded Carnelian hexes or Material light-mode palette classes and preserves non-pill 10px button geometry', () => {
      const scss = fs.readFileSync(
        path.resolve(__dirname, 'ui-static.scss'),
        'utf8',
      )
      expect(scss).not.toMatch(/#c8431e|#e25732|#d24e27/i)
      expect(scss).not.toMatch(/\bbg-(?:amber|orange|red)-1\b/)
      expect(scss).toMatch(/\.ui-btn\s*\{[\s\S]*?border-radius:\s*10px/)
      expect(scss).toMatch(/\.ui-btn\s*\{[\s\S]*?text-transform:\s*none/)
      expect(scss).toContain('@media (prefers-reduced-motion: reduce)')
    })
  })
})
