/** @jest-environment jsdom */
import fs from 'fs'
import path from 'path'
import { defineComponent, h, nextTick, provide, ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import {
  dismissTopOverlay,
  hasOpenOverlay,
  uiOverlayShowing,
} from 'src/utils/navigation'
import {
  POPUP_CLOSE_KEY,
  coordinateOverlayEscape,
  isTopMostOverlay,
  providePopupClose,
  useClosePopup,
  usePopupClose,
} from './popup-close'
import {
  UI_FORM_KEY,
  UiAccordion,
  UiCheckbox,
  UiCombobox,
  UiContextMenu,
  UiMenu,
  UiSlider,
  UiTabs,
  UiToast,
} from './index'
import {
  clearToasts,
  dismissToast,
  showToast,
  toastController,
  useToast,
} from './useToast'

const originalResizeObserver = global.ResizeObserver
const originalScrollIntoView = Element.prototype.scrollIntoView

beforeAll(() => {
  if (typeof global.ResizeObserver === 'undefined') {
    global.ResizeObserver = class ResizeObserver {
      observe() {
        return undefined
      }
      unobserve() {
        return undefined
      }
      disconnect() {
        return undefined
      }
    }
  }
  if (typeof Element.prototype.scrollIntoView !== 'function') {
    Element.prototype.scrollIntoView = () => undefined
  }
})

afterAll(() => {
  global.ResizeObserver = originalResizeObserver
  Element.prototype.scrollIntoView = originalScrollIntoView
})

const mountedEntries: Array<{
  wrapper: ReturnType<typeof mount>
  container: HTMLElement
}> = []

function mountInBody<T extends Parameters<typeof mount>[0]>(
  component: T,
  options: Parameters<typeof mount>[1] = {},
) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const wrapper = mount(component, { ...options, attachTo: container })
  mountedEntries.push({ wrapper, container })
  return wrapper
}

afterEach(() => {
  clearToasts()
  while (mountedEntries.length > 0) {
    const entry = mountedEntries.pop()
    if (!entry) continue
    entry.wrapper.unmount()
    entry.container.remove()
  }
})

describe('popup-close helper', () => {
  it('provides and injects POPUP_CLOSE_KEY across nested descendants', () => {
    const onClose = jest.fn()
    let injectedFn: (() => void) | null = null

    const Child = defineComponent({
      setup() {
        injectedFn = usePopupClose()
        const close = useClosePopup()
        return () =>
          h(
            'button',
            { 'type': 'button', 'data-test': 'close-child', 'onClick': close },
            'Close',
          )
      },
    })

    const Parent = defineComponent({
      setup() {
        providePopupClose(onClose)
        return () => h(Child)
      },
    })

    const wrapper = mountInBody(Parent)
    expect(injectedFn).toBe(onClose)
    expect(typeof POPUP_CLOSE_KEY).toBe('symbol')

    wrapper.get('[data-test="close-child"]').trigger('click')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('returns null outside a popup provider and useClosePopup is a safe no-op', () => {
    let injectedFn: (() => void) | null = jest.fn()
    const Standalone = defineComponent({
      setup() {
        injectedFn = usePopupClose()
        const close = useClosePopup()
        return () =>
          h(
            'button',
            { 'type': 'button', 'data-test': 'noop-btn', 'onClick': close },
            'Noop',
          )
      },
    })

    const wrapper = mountInBody(Standalone)
    expect(injectedFn).toBeNull()
    expect(() =>
      wrapper.get('[data-test="noop-btn"]').trigger('click'),
    ).not.toThrow()
  })

  it('coordinates top-most Escape across stacked [data-ui-overlay] portals and host extraSelector', () => {
    const lowerDialog = document.createElement('div')
    lowerDialog.setAttribute('data-ui-overlay', 'dialog')
    lowerDialog.setAttribute('data-state', 'open')
    document.body.appendChild(lowerDialog)

    const rekaMenu = document.createElement('div')
    rekaMenu.setAttribute('data-ui-overlay', 'menu')
    rekaMenu.setAttribute('data-state', 'open')
    document.body.appendChild(rekaMenu)

    try {
      expect(isTopMostOverlay(lowerDialog)).toBe(false)
      expect(isTopMostOverlay(rekaMenu)).toBe(true)

      const lowerEscape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      })
      expect(coordinateOverlayEscape(lowerEscape, lowerDialog)).toBe(false)
      expect(lowerEscape.defaultPrevented).toBe(true)

      const topEscape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      })
      const stopImmediateSpy = jest.spyOn(topEscape, 'stopImmediatePropagation')
      expect(coordinateOverlayEscape(topEscape, rekaMenu)).toBe(true)
      expect(stopImmediateSpy).toHaveBeenCalledTimes(1)
      expect(topEscape.defaultPrevented).toBe(false)

      const persistentEscape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      })
      expect(
        coordinateOverlayEscape(persistentEscape, rekaMenu, {
          persistent: true,
        }),
      ).toBe(false)
      expect(persistentEscape.defaultPrevented).toBe(true)
    } finally {
      lowerDialog.remove()
      rekaMenu.remove()
    }
  })
})

describe('UiMenu', () => {
  it('renders portaled menu with data-ui-overlay="menu", closes via POPUP_CLOSE_KEY and Escape', async () => {
    const onReply = jest.fn()

    const CloseChild = defineComponent({
      setup() {
        const close = useClosePopup()
        return () =>
          h(
            'button',
            {
              'type': 'button',
              'data-test': 'descendant-close',
              'onClick': close,
            },
            'Close via inject',
          )
      },
    })

    const Host = defineComponent({
      components: { UiMenu, CloseChild },
      setup() {
        const open = ref(true)
        const items = [
          { id: 'reply', label: 'Reply', onSelect: onReply },
          { separator: true },
          { id: 'delete', label: 'Delete', danger: true },
        ]
        return { open, items }
      },
      template: `
        <UiMenu v-model:open="open" :items="items" aria-label="Message actions">
          <template #trigger>
            <button type="button" data-test="menu-trigger">Actions</button>
          </template>
          <CloseChild />
        </UiMenu>
      `,
    })

    const wrapper = mountInBody(Host)
    await flushPromises()

    const menu = document.body.querySelector('[data-ui-overlay="menu"]')
    expect(menu).not.toBeNull()
    expect(menu?.getAttribute('data-state')).toBe('open')
    expect(menu?.textContent).toContain('Reply')
    expect(menu?.textContent).toContain('Delete')
    expect(hasOpenOverlay()).toBe(true)
    expect(uiOverlayShowing()).toBe(true)

    const closeBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-test="descendant-close"]',
    )
    expect(closeBtn).not.toBeNull()
    closeBtn?.click()
    await flushPromises()

    expect((wrapper.vm as unknown as { open: boolean }).open).toBe(false)
    ;(wrapper.vm as unknown as { open: boolean }).open = true
    await flushPromises()
    expect(
      document.body.querySelector('[data-ui-overlay="menu"]'),
    ).not.toBeNull()

    expect(dismissTopOverlay()).toBe(true)
    await flushPromises()
    expect((wrapper.vm as unknown as { open: boolean }).open).toBe(false)
  })

  it('prevents Escape bubbling to window listeners when UiMenu is top-most', async () => {
    const windowKeydown = jest.fn()
    window.addEventListener('keydown', windowKeydown)

    try {
      const open = ref(true)
      const Host = defineComponent({
        components: { UiMenu },
        setup() {
          return { open }
        },
        template: `
          <UiMenu v-model:open="open" :items="[{ id: 'copy', label: 'Copy' }]">
            <template #trigger>
              <button type="button">Open</button>
            </template>
          </UiMenu>
        `,
      })

      mountInBody(Host)
      await flushPromises()

      expect(dismissTopOverlay()).toBe(true)
      await flushPromises()

      expect(open.value).toBe(false)
      expect(windowKeydown).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', windowKeydown)
    }
  })
})

describe('UiContextMenu', () => {
  it('opens on contextmenu event with data-ui-overlay="context-menu" and invokes item callbacks', async () => {
    const onCopy = jest.fn()
    const Host = defineComponent({
      components: { UiContextMenu },
      setup() {
        const items = [
          { id: 'copy', label: 'Copy text', onSelect: onCopy },
          { separator: true },
          { id: 'delete', label: 'Delete message', danger: true },
        ]
        return { items }
      },
      template: `
        <UiContextMenu :items="items" aria-label="Chat message menu">
          <template #trigger>
            <div data-test="chat-bubble">Hello world</div>
          </template>
        </UiContextMenu>
      `,
    })

    const wrapper = mountInBody(Host)
    await flushPromises()

    expect(
      document.body.querySelector('[data-ui-overlay="context-menu"]'),
    ).toBeNull()

    await wrapper.get('[data-test="chat-bubble"]').trigger('contextmenu', {
      clientX: 40,
      clientY: 60,
    })
    await flushPromises()

    const menu = document.body.querySelector('[data-ui-overlay="context-menu"]')
    expect(menu).not.toBeNull()
    expect(menu?.textContent).toContain('Copy text')
    expect(menu?.textContent).toContain('Delete message')
    expect(hasOpenOverlay()).toBe(true)

    expect(dismissTopOverlay()).toBe(true)
    await flushPromises()
    expect(
      document.body.querySelector('[data-ui-overlay="context-menu"]'),
    ).toBeNull()
  })
})

describe('UiCombobox', () => {
  it('filters options, supports custom entry with allowCustom, and emits createValue', async () => {
    const created: string[] = []
    const Host = defineComponent({
      components: { UiCombobox },
      setup() {
        const topic = ref('')
        const topics = ['general', 'announcements', 'lotus']
        return {
          topic,
          topics,
          onCreate: (val: string) => created.push(val),
        }
      },
      template: `
        <UiCombobox
          v-model="topic"
          :options="topics"
          label="Topic"
          placeholder="Select or enter topic"
          :allow-custom="true"
          data-test="topic-combobox"
          @create-value="onCreate"
        />
      `,
    })

    const wrapper = mountInBody(Host)
    await flushPromises()

    const input = wrapper.get('[data-test="topic-combobox"]')
    await input.setValue('new-topic')
    await flushPromises()

    const content = document.body.querySelector('[data-ui-overlay="combobox"]')
    expect(content).not.toBeNull()
    expect(
      document.body.querySelector('[data-test="combobox-create-option"]'),
    ).not.toBeNull()

    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect(created).toEqual(['new-topic'])
    expect((wrapper.vm as unknown as { topic: string }).topic).toBe('new-topic')
  })

  it('participates in UiForm :rules validation via UI_FORM_KEY and expose validate()', async () => {
    const registeredFields: Array<{
      validate: () => Promise<boolean> | boolean
      resetValidation: () => void
    }> = []

    const Host = defineComponent({
      components: { UiCombobox },
      setup() {
        provide(UI_FORM_KEY, {
          registerField: (field: {
            validate: () => Promise<boolean> | boolean
            resetValidation: () => void
          }) => {
            registeredFields.push(field)
            return () => undefined
          },
        })
        const value = ref('')
        const rules = [
          (val: string) => val.trim().length > 0 || 'Topic is required',
        ]
        return { value, rules }
      },
      template: `
        <UiCombobox
          v-model="value"
          :options="['general']"
          :rules="rules"
          aria-label="Topic"
        />
      `,
    })

    const wrapper = mountInBody(Host)
    await flushPromises()

    expect(registeredFields).toHaveLength(1)
    expect(await registeredFields[0].validate()).toBe(false)
    await nextTick()
    expect(wrapper.get('[role="alert"]').text()).toBe('Topic is required')
    ;(wrapper.vm as unknown as { value: string }).value = 'general'
    await flushPromises()
    expect(await registeredFields[0].validate()).toBe(true)
    await nextTick()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })
})

describe('UiTabs', () => {
  it('supports vertical decoupled triggers with manual activationMode', async () => {
    const clicked: string[] = []
    const Host = defineComponent({
      components: { UiTabs },
      setup() {
        const tab = ref('chats')
        const items = [
          {
            value: 'chats',
            label: 'Chats',
            id: 'rail-tab-chats',
            ariaControls: 'rail-panel-chats',
            badge: 3,
          },
          {
            value: 'forum',
            label: 'Forum',
            id: 'rail-tab-forum',
            ariaControls: 'rail-panel-forum',
          },
        ]
        return { tab, items, onTabClick: (v: string) => clicked.push(v) }
      },
      template: `
        <UiTabs
          v-model="tab"
          :items="items"
          orientation="vertical"
          activation-mode="manual"
          :decoupled="true"
          aria-label="Navigation rail"
          @tab-click="onTabClick"
        />
      `,
    })

    const wrapper = mountInBody(Host)
    await flushPromises()

    const tablist = wrapper.get('[role="tablist"]')
    expect(tablist.attributes('aria-orientation')).toBe('vertical')
    expect(tablist.attributes('aria-label')).toBe('Navigation rail')
    expect(wrapper.find('[role="tabpanel"]').exists()).toBe(false)

    const chatsTab = wrapper.get('#rail-tab-chats')
    const forumTab = wrapper.get('#rail-tab-forum')
    expect(chatsTab.attributes('aria-selected')).toBe('true')
    expect(chatsTab.attributes('aria-controls')).toBe('rail-panel-chats')
    expect(chatsTab.text()).toContain('3')

    await forumTab.trigger('click')
    await nextTick()
    expect(clicked).toEqual(['forum'])
  })
})

describe('UiAccordion', () => {
  it('toggles single-section expansion item cleanly', async () => {
    const Host = defineComponent({
      components: { UiAccordion },
      setup() {
        const expanded = ref(false)
        return { expanded }
      },
      template: `
        <UiAccordion
          v-model="expanded"
          label="Advanced relay settings"
          caption="Optional custom endpoint"
        >
          <p data-test="accordion-body">Custom relay input</p>
        </UiAccordion>
      `,
    })

    const wrapper = mountInBody(Host)
    const trigger = wrapper.get('button.ui-accordion__trigger')
    expect(trigger.attributes('aria-expanded')).toBe('false')
    expect(wrapper.text()).toContain('Advanced relay settings')
    expect(wrapper.text()).toContain('Optional custom endpoint')

    await trigger.trigger('click')
    await flushPromises()
    await nextTick()

    expect(trigger.attributes('aria-expanded')).toBe('true')
    expect((wrapper.vm as unknown as { expanded: boolean }).expanded).toBe(true)
    expect(wrapper.get('[data-test="accordion-body"]').text()).toBe(
      'Custom relay input',
    )
  })
})

describe('UiSlider', () => {
  it('renders accessible slider with single-number v-model and forwards data-test', async () => {
    const wrapper = mountInBody(UiSlider, {
      props: {
        modelValue: 42,
        min: 0,
        max: 100,
        step: 1,
        dense: true,
        ariaLabel: 'Percentile filter',
      },
      attrs: {
        'data-test': 'forum-percentile-slider',
      },
    })
    await flushPromises()

    const root = wrapper.get('[data-test="forum-percentile-slider"]')
    expect(root.classes()).toContain('ui-slider--dense')

    const thumb = wrapper.get('[role="slider"]')
    expect(thumb.attributes('aria-label')).toBe('Percentile filter')
    expect(thumb.attributes('aria-valuenow')).toBe('42')
    expect(thumb.attributes('aria-valuemin')).toBe('0')
    expect(thumb.attributes('aria-valuemax')).toBe('100')
  })
})

describe('UiCheckbox', () => {
  it('toggles v-model state and associates label', async () => {
    const Host = defineComponent({
      components: { UiCheckbox },
      setup() {
        const checked = ref(false)
        return { checked }
      },
      template: `
        <UiCheckbox
          v-model="checked"
          id="confirm-backup"
          label="I saved my recovery phrase"
          description="Required before continuing"
        />
      `,
    })

    const wrapper = mountInBody(Host)
    const control = wrapper.get('button[role="checkbox"]')
    expect(control.attributes('id')).toBe('confirm-backup')
    expect(control.attributes('aria-checked')).toBe('false')
    expect(wrapper.get('label[for="confirm-backup"]').text()).toBe(
      'I saved my recovery phrase',
    )

    await control.trigger('click')
    await nextTick()

    expect(control.attributes('aria-checked')).toBe('true')
    expect((wrapper.vm as unknown as { checked: boolean }).checked).toBe(true)
  })
})

describe('UiToast and useToast', () => {
  it('supports imperative module-level controller, timeout: 0, multiple actions, onDismiss, returned dismiss(), and plain-text rendering', async () => {
    mountInBody(UiToast)
    await flushPromises()

    const onRetry = jest.fn()
    const onView = jest.fn()
    const onDismiss = jest.fn()

    const handle = toastController.show({
      title: 'Broadcast sent',
      message: '<img src=x onerror=alert(1)> safe text',
      tone: 'positive',
      timeout: 0,
      actions: [
        { label: 'View', onClick: onView },
        { label: 'Retry', onClick: onRetry },
      ],
      onDismiss,
    })
    await flushPromises()

    const { toasts } = useToast()
    expect(toasts.value).toHaveLength(1)
    expect(toasts.value[0].persistent).toBe(true)
    expect(toasts.value[0].duration).toBe(Number.POSITIVE_INFINITY)

    const toastEl = document.body.querySelector('[data-toast-id]')
    expect(toastEl).not.toBeNull()
    expect(toastEl?.getAttribute('data-tone')).toBe('positive')
    expect(toastEl?.querySelector('img')).toBeNull()
    expect(toastEl?.textContent).toContain(
      '<img src=x onerror=alert(1)> safe text',
    )

    const actionButtons = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.ui-toast__action'),
    )
    expect(actionButtons).toHaveLength(2)
    actionButtons[0].click()
    actionButtons[1].click()
    expect(onView).toHaveBeenCalledTimes(1)
    expect(onRetry).toHaveBeenCalledTimes(1)

    handle()
    await flushPromises()
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(toasts.value).toHaveLength(0)

    const second = showToast({ message: 'Transient', tone: 'negative' })
    expect(toasts.value).toHaveLength(1)
    dismissToast(second.id)
    expect(toasts.value).toHaveLength(0)
  })
})

describe('ui-overlays.scss z-index and brand token contract', () => {
  it('sets z-index layers above legacy UI 6000, respects mobile bottom-nav clearance, and avoids hardcoded Carnelian/Material colors', () => {
    const scss = fs.readFileSync(
      path.resolve(__dirname, 'ui-overlays.scss'),
      'utf8',
    )

    const menuZ = Number(scss.match(/--ui-z-menu:\s*(\d+)/)?.[1])
    const contextMenuZ = Number(scss.match(/--ui-z-context-menu:\s*(\d+)/)?.[1])
    const comboboxZ = Number(scss.match(/--ui-z-combobox:\s*(\d+)/)?.[1])
    const toastZ = Number(scss.match(/--ui-z-toast:\s*(\d+)/)?.[1])

    expect(menuZ).toBe(7100)
    expect(contextMenuZ).toBe(7100)
    expect(comboboxZ).toBe(7100)
    expect(toastZ).toBe(7200)

    expect(scss).toContain('--q-color-bg-surface')
    expect(scss).toContain('--q-color-background')
    expect(scss).toContain('--q-color-text')
    expect(scss).toContain('--q-theme-primary-text')
    expect(scss).toContain('--frank-bottom-nav-offset')
    expect(scss).toMatch(
      /@media\s*\(max-width:\s*768px\)\s*\{[\s\S]*?\.ui-toast__viewport\s*\{[\s\S]*?left:\s*max\([^)]*safe-area-inset-left[\s\S]*?right:\s*max\([^)]*safe-area-inset-right[\s\S]*?width:\s*auto;[\s\S]*?68px[\s\S]*?safe-area-inset-bottom/,
    )
    expect(scss).toMatch(
      /\.ui-toast\s*\{[^}]*box-sizing:\s*border-box;[^}]*max-width:\s*100%;/,
    )
    expect(scss).not.toMatch(/#c8431e/i)
  })

  it('keeps toast notifications clickable above modal dialogs with pointer-events rules', () => {
    const scss = fs.readFileSync(
      path.resolve(__dirname, 'ui-overlays.scss'),
      'utf8',
    )

    expect(scss).toMatch(
      /\.ui-toast__viewport\s*\{[^}]*pointer-events:\s*none;/,
    )
    expect(scss).toMatch(/\.ui-toast\s*\{[^}]*pointer-events:\s*auto;/)
  })
})
