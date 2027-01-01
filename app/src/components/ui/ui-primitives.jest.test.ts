/** @jest-environment jsdom */
import fs from 'fs'
import path from 'path'
import { defineComponent, nextTick, ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { TooltipProvider } from 'reka-ui'
import {
  dismissTopOverlay,
  hasOpenOverlay,
  uiOverlayShowing,
} from 'src/utils/navigation'
import { UiDialog, UiSelect, UiSwitch, UiTooltip } from './index'
import { usePopupClose } from './popup-close'

const originalResizeObserver = global.ResizeObserver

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
})

afterAll(() => {
  global.ResizeObserver = originalResizeObserver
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
  while (mountedEntries.length > 0) {
    const entry = mountedEntries.pop()
    if (!entry) continue
    entry.wrapper.unmount()
    entry.container.remove()
  }
})

describe('UiDialog', () => {
  it('renders accessible dialog content in portal when open and hides when closed', async () => {
    const wrapper = mountInBody(UiDialog, {
      props: {
        open: false,
        title: 'Confirm Action',
        description: 'This cannot be undone.',
        size: 'sm',
        closeLabel: 'Dismiss dialog',
      },
      slots: {
        default: '<p data-test="body-copy">Dialog body</p>',
        footer: '<button data-test="footer-ok">OK</button>',
      },
    })

    expect(document.body.querySelector('[role="dialog"]')).toBeNull()

    await wrapper.setProps({ open: true })
    await flushPromises()

    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.classList.contains('ui-dialog__content--sm')).toBe(true)
    expect(dialog?.getAttribute('aria-labelledby')).toBeTruthy()
    expect(dialog?.getAttribute('aria-describedby')).toBeTruthy()
    expect(dialog?.textContent).toContain('Confirm Action')
    expect(dialog?.textContent).toContain('This cannot be undone.')
    expect(dialog?.textContent).toContain('Dialog body')
    expect(dialog?.querySelector('[data-test="footer-ok"]')).not.toBeNull()

    const closeBtn = dialog?.querySelector<HTMLButtonElement>(
      'button[aria-label="Dismiss dialog"]',
    )
    expect(closeBtn).not.toBeNull()
    closeBtn?.click()
    await nextTick()

    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })

  it('closes on Escape when dismissible', async () => {
    const dismissibleWrapper = mountInBody(UiDialog, {
      props: {
        open: true,
        title: 'Dismissible',
        description: 'Press Escape to close.',
        dismissible: true,
      },
    })
    await flushPromises()

    const dialogEl = document.body.querySelector('[role="dialog"]')
    expect(dialogEl).not.toBeNull()
    dialogEl?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()
    expect(dismissibleWrapper.emitted('update:open')).toEqual([[false]])
  })

  it('blocks Escape dismissal when dismissible is false', async () => {
    const persistentWrapper = mountInBody(UiDialog, {
      props: {
        open: true,
        title: 'Persistent',
        description: 'Cannot dismiss with Escape.',
        dismissible: false,
      },
    })
    await flushPromises()

    const persistentDialog = document.body.querySelector('[role="dialog"]')
    expect(persistentDialog).not.toBeNull()
    expect(persistentDialog?.querySelector('.ui-dialog__close')).toBeNull()
    persistentDialog?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()
    expect(persistentWrapper.emitted('update:open')).toBeUndefined()
  })

  it('dismissTopOverlay closes dismissible UiDialog and preserves non-dismissible UiDialog', async () => {
    const dismissibleWrapper = mountInBody(UiDialog, {
      props: {
        open: true,
        title: 'Dismissible Back Test',
        description: 'Back should close this dialog.',
        dismissible: true,
      },
    })
    await flushPromises()

    expect(hasOpenOverlay()).toBe(true)
    expect(uiOverlayShowing()).toBe(true)
    expect(dismissTopOverlay()).toBe(true)
    await nextTick()
    expect(dismissibleWrapper.emitted('update:open')).toEqual([[false]])
    await dismissibleWrapper.setProps({ open: false })
    await flushPromises()
    expect(hasOpenOverlay()).toBe(false)

    const persistentWrapper = mountInBody(UiDialog, {
      props: {
        open: true,
        title: 'Persistent Back Test',
        description: 'Back should keep this dialog open.',
        dismissible: false,
      },
    })
    await flushPromises()

    expect(hasOpenOverlay()).toBe(true)
    expect(dismissTopOverlay()).toBe(true)
    await nextTick()
    expect(persistentWrapper.emitted('update:open')).toBeUndefined()
  })

  it('silences Reka UI a11y warnings when hide-header or title/description are omitted', async () => {
    const warnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined)
    try {
      const hiddenHeaderWrapper = mountInBody(UiDialog, {
        props: {
          open: true,
          hideHeader: true,
        },
        slots: {
          default: '<p data-test="hidden-body">Hidden header content</p>',
        },
      })
      await flushPromises()

      const dialog = document.body.querySelector('[role="dialog"]')
      expect(dialog).not.toBeNull()
      const labelledBy = dialog?.getAttribute('aria-labelledby')
      const describedBy = dialog?.getAttribute('aria-describedby')
      expect(labelledBy).toBeTruthy()
      expect(describedBy).toBeTruthy()
      const titleEl = labelledBy ? document.getElementById(labelledBy) : null
      const descEl = describedBy ? document.getElementById(describedBy) : null
      expect(titleEl).not.toBeNull()
      expect(titleEl?.textContent?.trim()).toBe('Dialog')
      expect(descEl).not.toBeNull()
      expect(dialog?.querySelector('[data-test="hidden-body"]')).not.toBeNull()
      expect(warnSpy).not.toHaveBeenCalled()

      hiddenHeaderWrapper.unmount()
      await flushPromises()

      mountInBody(UiDialog, {
        props: {
          open: true,
          hideHeader: true,
          title: 'Custom Hidden Title',
        },
        slots: {
          default: '<p>Body</p>',
        },
      })
      await flushPromises()

      const titledDialog = document.body.querySelector('[role="dialog"]')
      const customLabelId = titledDialog?.getAttribute('aria-labelledby')
      expect(
        customLabelId
          ? document.getElementById(customLabelId)?.textContent?.trim()
          : undefined,
      ).toBe('Custom Hidden Title')
      expect(warnSpy).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('provides popup close context to dialog children via usePopupClose()', async () => {
    const ChildButton = defineComponent({
      setup() {
        const closePopup = usePopupClose()
        return { closePopup }
      },
      template:
        '<button type="button" data-test="child-close" @click="closePopup?.()">Done</button>',
    })

    const Host = defineComponent({
      components: { UiDialog, ChildButton },
      setup() {
        const open = ref(true)
        return { open }
      },
      template: `
        <UiDialog v-model:open="open" hide-header>
          <ChildButton />
        </UiDialog>
      `,
    })

    const hostWrapper = mountInBody(Host)
    await flushPromises()

    const btn = document.body.querySelector<HTMLButtonElement>(
      '[data-test="child-close"]',
    )
    expect(btn).not.toBeNull()
    btn?.click()
    await flushPromises()

    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(hostWrapper.vm.open).toBe(false)
  })
})

describe('UiTooltip', () => {
  it('renders trigger and portaled tooltip content inside a TooltipProvider', async () => {
    const Host = defineComponent({
      components: { TooltipProvider, UiTooltip },
      template: `
        <TooltipProvider :delay-duration="0">
          <UiTooltip content="Full address details" :open="true">
            <button type="button" data-test="trigger">Hover me</button>
          </UiTooltip>
        </TooltipProvider>
      `,
    })

    const wrapper = mountInBody(Host)
    await flushPromises()

    expect(wrapper.get('[data-test="trigger"]').text()).toBe('Hover me')
    const tooltip = document.body.querySelector('[role="tooltip"]')
    expect(tooltip).not.toBeNull()
    expect(tooltip?.textContent).toContain('Full address details')
  })

  it('works standalone without an explicit ancestor TooltipProvider', async () => {
    const wrapper = mountInBody(UiTooltip, {
      props: {
        content: 'Standalone tooltip',
        open: true,
      },
      slots: {
        default: '<button type="button">Trigger</button>',
      },
    })
    await flushPromises()

    expect(wrapper.find('button').text()).toBe('Trigger')
    expect(document.body.textContent).toContain('Standalone tooltip')
  })

  it('suppresses tooltip content when disabled', async () => {
    mountInBody(UiTooltip, {
      props: {
        content: 'Hidden tooltip',
        open: true,
        disabled: true,
      },
      slots: {
        default: '<button type="button">Trigger</button>',
      },
    })
    await flushPromises()

    expect(document.body.querySelector('[role="tooltip"]')).toBeNull()
  })
})

describe('UiSwitch', () => {
  it('toggles v-model state and associates accessible label and description', async () => {
    const Host = defineComponent({
      components: { UiSwitch },
      setup() {
        const enabled = ref(false)
        return { enabled }
      },
      template: `
        <UiSwitch
          v-model="enabled"
          id="dark-mode-toggle"
          label="Dark Mode"
          description="Use low-light palette"
        />
      `,
    })

    const wrapper = mountInBody(Host)
    const control = wrapper.get('button[role="switch"]')
    const label = wrapper.get('label[for="dark-mode-toggle"]')

    expect(control.attributes('id')).toBe('dark-mode-toggle')
    expect(control.attributes('aria-checked')).toBe('false')
    expect(control.attributes('data-state')).toBe('unchecked')
    expect(label.text()).toBe('Dark Mode')
    expect(wrapper.text()).toContain('Use low-light palette')

    await control.trigger('click')
    await nextTick()

    expect(control.attributes('aria-checked')).toBe('true')
    expect(control.attributes('data-state')).toBe('checked')
    expect((wrapper.vm as unknown as { enabled: boolean }).enabled).toBe(true)
  })

  it('does not toggle when disabled and supports ariaLabel without visible label', async () => {
    const wrapper = mountInBody(UiSwitch, {
      props: {
        modelValue: false,
        disabled: true,
        ariaLabel: 'Mute notifications',
      },
    })

    const control = wrapper.get('button[role="switch"]')
    expect(control.attributes('aria-label')).toBe('Mute notifications')
    expect(control.attributes('disabled')).toBeDefined()

    await control.trigger('click')
    await nextTick()

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})

describe('UiSelect', () => {
  const options = [
    { value: 'en-us', label: 'English' },
    { value: 'fr-fr', label: 'Français' },
  ]

  it('renders combobox trigger with selected label and accessible attributes', async () => {
    const wrapper = mountInBody(UiSelect, {
      props: {
        modelValue: 'fr-fr',
        options,
        ariaLabel: 'Language',
        placeholder: 'Choose language',
      },
    })
    await flushPromises()

    const trigger = wrapper.get('button[role="combobox"]')
    expect(trigger.attributes('aria-label')).toBe('Language')
    expect(trigger.text()).toContain('Français')
  })

  it('renders placeholder when empty and disables trigger when disabled', async () => {
    const wrapper = mountInBody(UiSelect, {
      props: {
        options,
        placeholder: 'Select language',
        disabled: true,
        ariaLabel: 'Language',
      },
    })
    await flushPromises()

    const trigger = wrapper.get('button[role="combobox"]')
    expect(trigger.attributes('disabled')).toBeDefined()
    expect(trigger.text()).toContain('Select language')
  })

  it('forwards fallthrough attributes like data-test onto the trigger button', async () => {
    const wrapper = mountInBody(UiSelect, {
      props: {
        modelValue: 'en-us',
        options,
        ariaLabel: 'Language',
      },
      attrs: {
        'data-test': 'locale-select',
      },
    })
    await flushPromises()

    const trigger = wrapper.get('[data-test="locale-select"]')
    expect(trigger.attributes('role')).toBe('combobox')
    expect(trigger.text()).toContain('English')
  })

  it('dismissTopOverlay closes an open UiSelect listbox', async () => {
    const wrapper = mountInBody(UiSelect, {
      props: {
        modelValue: 'en-us',
        options,
        ariaLabel: 'Language',
      },
    })
    await flushPromises()

    const trigger = wrapper.get('button[role="combobox"]')
    await trigger.trigger('keydown', { key: 'ArrowDown' })
    await flushPromises()

    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull()
    expect(hasOpenOverlay()).toBe(true)
    expect(uiOverlayShowing()).toBe(true)

    expect(dismissTopOverlay()).toBe(true)
    await flushPromises()

    expect(document.body.querySelector('[role="listbox"]')).toBeNull()
    expect(hasOpenOverlay()).toBe(false)
  })

  it('opens listbox options and emits update:modelValue on selection', async () => {
    const wrapper = mountInBody(UiSelect, {
      props: {
        modelValue: 'en-us',
        options: [
          { value: 'en-us', label: 'English', group: 'Supported' },
          { value: 'fr-fr', label: 'Français', group: 'Supported' },
        ],
        ariaLabel: 'Language',
      },
    })
    await flushPromises()

    const trigger = wrapper.get('button[role="combobox"]')
    await trigger.trigger('keydown', { key: 'ArrowDown' })
    await flushPromises()

    const listbox = document.body.querySelector('[role="listbox"]')
    expect(listbox).not.toBeNull()
    expect(listbox?.textContent).toContain('Supported')

    const items = Array.from(
      document.body.querySelectorAll<HTMLElement>('[role="option"]'),
    )
    expect(items).toHaveLength(2)

    const frenchOption = items.find(el => el.textContent?.includes('Français'))
    expect(frenchOption).toBeDefined()
    frenchOption?.dispatchEvent(
      new MouseEvent('pointerup', { bubbles: true, cancelable: true }),
    )
    frenchOption?.click()
    await flushPromises()

    expect(wrapper.emitted('update:modelValue')).toContainEqual(['fr-fr'])
  })
})

describe('legacy UI / Reka UI coexistence z-index hierarchy', () => {
  it('places Reka UI portals strictly above legacy UI q-dialog (6000)', () => {
    const scss = fs.readFileSync(
      path.resolve(__dirname, '../../css/ui-primitives.scss'),
      'utf8',
    )
    const dialogOverlay = Number(
      scss.match(/--ui-z-dialog-overlay:\s*(\d+)/)?.[1],
    )
    const dialogContent = Number(
      scss.match(/--ui-z-dialog-content:\s*(\d+)/)?.[1],
    )
    const selectZ = Number(scss.match(/--ui-z-select:\s*(\d+)/)?.[1])
    const tooltipZ = Number(scss.match(/--ui-z-tooltip:\s*(\d+)/)?.[1])

    expect(dialogOverlay).toBe(7000)
    expect(dialogContent).toBeGreaterThan(dialogOverlay)
    expect(selectZ).toBe(7100)
    expect(tooltipZ).toBe(7200)
  })
})
