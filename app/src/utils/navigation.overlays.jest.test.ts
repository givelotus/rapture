/** @jest-environment jsdom */
/**
 * Back and Reka UI overlays (`UiDialog`, `UiMenu`, `UiSelect`) on a real hash-mode router over
 * jsdom's session history. Every dismissible overlay is closed by the phone's Back, whether or not
 * its component registered anything; a persistent dialog stays open and Back does nothing (phone
 * web and Android Back button alike); Forward never closes anything.
 */
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, nextTick, ref } from 'vue'
import type { Router } from 'vue-router'
import type { ArticlePayload } from '@frank/wallet/message-item-plugins/article'

import ArticleReaderPane from '../components/chat/ArticleReaderPane.vue'
import { UiDialog, UiMenu, UiSelect } from '../components/ui'

import {
  handleHardwareBack,
  resetNavigationForTests,
  uiOverlayShowing,
  useBackDismiss,
} from './navigation'
import {
  flushHistory,
  historyPosition,
  openApp,
  userBack,
  userForward,
} from '../../test/jest/navigation-harness'

jest.mock(
  require.resolve('@vue/devtools-api', {
    paths: [require.resolve('vue-router')],
  }),
  () => ({ setupDevtoolsPlugin: () => undefined }),
)
jest.mock('nostics', () => ({
  createConsoleReporter: () => ({}),
  defineDiagnostics: () => new Proxy({}, { get: () => () => undefined }),
}))

if (typeof Element.prototype.scrollTo !== 'function')
  Element.prototype.scrollTo = () => undefined
if (typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class ResizeObserver {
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

let router: Router
let destroy: () => void = () => undefined
let wrapper: ReturnType<typeof mount> | undefined

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  destroy()
  resetNavigationForTests()
  document.body.innerHTML = ''
})

async function settleOverlay() {
  await flushPromises()
  await nextTick()
  await flushPromises()
}

const overlayShowing = () => uiOverlayShowing()

async function page(overlay: 'dialog' | 'persistent' | 'menu') {
  ;({ router, destroy } = await openApp(['/chat', '/chat/:id'], '/chat'))
  await router.push('/chat/a')
  const open = ref(false)
  const Page = defineComponent({
    setup: () => () =>
      overlay === 'menu'
        ? h(
            UiMenu,
            {
              'open': open.value,
              'onUpdate:open': (v: boolean) => (open.value = v),
            },
            {
              trigger: () => h('button', { type: 'button' }, 'more'),
              default: () => h('div', 'menu item'),
            },
          )
        : h(
            UiDialog,
            {
              'open': open.value,
              'onUpdate:open': (v: boolean) => (open.value = v),
              'dismissible': overlay !== 'persistent',
            },
            {
              default: () => h('div', 'Send again?'),
            },
          ),
  })
  wrapper = mount(Page, {
    attachTo: document.body,
    global: { plugins: [router] },
  })
  open.value = true
  await settleOverlay()
  expect(overlayShowing()).toBe(true)
  return open
}

async function mountPage(render: () => ReturnType<typeof h>) {
  ;({ router, destroy } = await openApp(['/chat', '/chat/:id'], '/chat'))
  await router.push('/chat/a')
  wrapper = mount(defineComponent({ setup: () => render }), {
    attachTo: document.body,
    global: { plugins: [router] },
  })
  await settleOverlay()
}

describe('phone web Back', () => {
  it.each(['dialog', 'menu'] as const)(
    'closes an open Reka UI %s that registered nothing, in the same entry',
    async overlay => {
      const open = await page(overlay)
      const position = historyPosition()
      await userBack(router)
      await settleOverlay()
      expect(open.value).toBe(false)
      expect(router.currentRoute.value.path).toBe('/chat/a')
      expect(historyPosition()).toBe(position)
      // Nothing open: Back navigates again.
      await userBack(router)
      expect(router.currentRoute.value.path).toBe('/chat')
    },
  )

  it('leaves a persistent dialog open and goes nowhere', async () => {
    const open = await page('persistent')
    const position = historyPosition()
    await userBack(router)
    await settleOverlay()
    expect(open.value).toBe(true)
    expect(overlayShowing()).toBe(true)
    expect(router.currentRoute.value.path).toBe('/chat/a')
    expect(historyPosition()).toBe(position)
  })
})

describe('phone web Back, every kind of Reka UI overlay', () => {
  it("closes a UiSelect's popup in the same entry", async () => {
    const value = ref('English')
    await mountPage(() =>
      h(UiSelect, {
        'modelValue': value.value,
        'onUpdate:modelValue': (v: string | number | null) => {
          if (typeof v === 'string') value.value = v
        },
        'options': ['English', 'Deutsch', 'Français'],
        'label': 'Language',
      }),
    )
    const position = historyPosition()
    const trigger = wrapper?.find('button[role="combobox"]')
    expect(trigger?.exists()).toBe(true)
    await trigger?.trigger('keydown', { key: 'Enter' })
    await settleOverlay()
    expect(overlayShowing()).toBe(true)
    await userBack(router)
    await settleOverlay()
    expect(overlayShowing()).toBe(false)
    expect(value.value).toBe('English')
    expect(router.currentRoute.value.path).toBe('/chat/a')
    expect(historyPosition()).toBe(position)
  })

  it('closes a menu inside a dialog first, then the dialog, then goes back', async () => {
    const dialog = ref(true)
    const menu = ref(false)
    await mountPage(() =>
      h(
        UiDialog,
        {
          'open': dialog.value,
          'onUpdate:open': (v: boolean) => (dialog.value = v),
        },
        {
          default: () =>
            h('div', [
              h(
                UiMenu,
                {
                  'open': menu.value,
                  'onUpdate:open': (v: boolean) => (menu.value = v),
                },
                {
                  trigger: () => h('button', { type: 'button' }, 'more'),
                  default: () => h('div', 'menu item'),
                },
              ),
            ]),
        },
      ),
    )
    menu.value = true
    await settleOverlay()
    expect(
      document.querySelector('[data-ui-overlay="menu"][data-state="open"]'),
    ).not.toBeNull()

    const position = historyPosition()
    await userBack(router)
    await settleOverlay()
    expect(menu.value).toBe(false)
    expect(dialog.value).toBe(true)
    expect(historyPosition()).toBe(position)

    await userBack(router)
    await settleOverlay()
    expect(dialog.value).toBe(false)
    expect(historyPosition()).toBe(position)

    await userBack(router)
    expect(router.currentRoute.value.path).toBe('/chat')
  })
})

describe('the article reader and Back', () => {
  const article: ArticlePayload = {
    schemaVersion: 1,
    articleId: 'article-001',
    title: 'Reader',
    summary: 'A summary.',
    markdownBody: '# Heading\n\nText.',
    authorName: 'Grace Hopper',
    publishedAtIso: '2026-10-17T12:30:00.000Z',
    tags: [],
  }

  it('a Back that closes a menu over the reader leaves the reader open', async () => {
    const menu = ref(false)
    const closed = jest.fn()
    await mountPage(() =>
      h('div', [
        h(ArticleReaderPane, { article, onClose: closed }),
        h(
          UiMenu,
          {
            'open': menu.value,
            'onUpdate:open': (v: boolean) => (menu.value = v),
          },
          {
            trigger: () => h('button', { type: 'button' }, 'more'),
            default: () => h('div', 'menu item'),
          },
        ),
      ]),
    )
    expect(
      document.querySelector('[data-testid="article-reader-pane"]'),
    ).not.toBeNull()
    menu.value = true
    await settleOverlay()
    await userBack(router)
    await settleOverlay()
    expect(menu.value).toBe(false)
    expect(closed).not.toHaveBeenCalled()
    // With nothing above it, Escape still closes the reader.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(closed).toHaveBeenCalledTimes(1)
  })
})

describe('phone web Forward', () => {
  it('navigates, with a Reka UI dialog or a drawer open', async () => {
    ;({ router, destroy } = await openApp(['/chat', '/chat/:id'], '/chat'))
    await router.push('/chat/a')
    await userBack(router)
    const dialog = ref(false)
    const drawer = ref(false)
    wrapper = mount(
      defineComponent({
        setup() {
          useBackDismiss(
            () => drawer.value,
            () => {
              drawer.value = false
            },
          )
          return () =>
            h(
              UiDialog,
              {
                'open': dialog.value,
                'onUpdate:open': (v: boolean) => (dialog.value = v),
              },
              {
                default: () => h('div', 'image'),
              },
            )
        },
      }),
      { attachTo: document.body, global: { plugins: [router] } },
    )
    dialog.value = true
    drawer.value = true
    await settleOverlay()
    const position = historyPosition()
    await userForward(router)
    expect(router.currentRoute.value.path).toBe('/chat/a')
    expect(historyPosition()).toBe(position + 1)
    // Forward is not a dismissal: the drawer was not closed by it.
    expect(drawer.value).toBe(true)
  })
})

describe('Android Back button', () => {
  it('closes a Reka UI dialog first', async () => {
    const open = await page('dialog')
    const exitApp = jest.fn()
    handleHardwareBack(router, exitApp)
    await settleOverlay()
    await flushHistory()
    expect(open.value).toBe(false)
    expect(router.currentRoute.value.path).toBe('/chat/a')
    expect(exitApp).not.toHaveBeenCalled()
  })

  it('does nothing while a persistent dialog is open', async () => {
    const open = await page('persistent')
    const position = historyPosition()
    const exitApp = jest.fn()
    handleHardwareBack(router, exitApp)
    await settleOverlay()
    await flushHistory()
    expect(open.value).toBe(true)
    expect(router.currentRoute.value.path).toBe('/chat/a')
    expect(historyPosition()).toBe(position)
    expect(exitApp).not.toHaveBeenCalled()
  })
})
