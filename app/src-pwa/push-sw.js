/*
 * PWA Blind WebPush Wakeup & Smart Notification Deduplication Worker (#384, #1574).
 *
 * Imported by the generated Workbox Service Worker (`sw.js`) via `importScripts('push-sw.js')`.
 *
 * Security & Privacy Invariants:
 * 1. Content-free wakeup: Only `{ "type": "sync" }` (or empty payload) is processed; no sender,
 *    subject, or payment metadata ever travels over OS push infrastructure.
 * 2. Smart foreground/background deduplication:
 *    - If any client window is focused or visible, it is woken via `postMessage` to pull
 *      and decrypt new inbox messages over E2EE HTTP/WS, and the generic OS push notification
 *      is suppressed.
 *    - If client windows exist only in the background, `postMessage` wakes them and waits a short
 *      grace window (650ms) so the client can decrypt the message and either display a rich local
 *      notification (using the same tag `'frank-blind-wakeup-sync'`) or acknowledge via
 *      `FRANK_BLIND_WAKEUP_HANDLED`, preventing duplicate notifications.
 *    - If no client window is open (or backgrounded tabs are frozen by the mobile OS), displays
 *      the privacy-preserving notification using the configured product name.
 */
/* global appProductName */
;(function (sw, productName) {
  if (!sw || typeof sw.addEventListener !== 'function') {
    return
  }

  const BLIND_WAKEUP_MESSAGE_TYPE = 'FRANK_BLIND_WAKEUP_SYNC'
  const BLIND_WAKEUP_HANDLED_TYPE = 'FRANK_BLIND_WAKEUP_HANDLED'
  const BLIND_WAKEUP_NOTIFICATION_TITLE = productName
  const BLIND_WAKEUP_NOTIFICATION_BODY =
    'New encrypted activity — open ' + productName + ' to sync your inbox.'
  const BLIND_WAKEUP_NOTIFICATION_TAG = 'frank-blind-wakeup-sync'
  const BACKGROUND_DEDUP_GRACE_MS = 650

  let lastClientHandledAtMs = 0

  sw.addEventListener('message', function (event) {
    const data = event && event.data
    if (data && data.type === BLIND_WAKEUP_HANDLED_TYPE) {
      lastClientHandledAtMs = Date.now()
    }
  })

  function parseBlindPushPayload(rawText) {
    if (!rawText || !String(rawText).trim()) {
      return { type: 'sync' }
    }
    try {
      const parsed = JSON.parse(String(rawText))
      if (parsed && parsed.type === 'sync') {
        return { type: 'sync' }
      }
      return null
    } catch (_err) {
      return null
    }
  }

  function delay(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms)
    })
  }

  async function handlePushWakeup(rawPayloadText) {
    const payload = parseBlindPushPayload(rawPayloadText)
    const nowMs = Date.now()
    const clients =
      sw.clients && typeof sw.clients.matchAll === 'function'
        ? await sw.clients.matchAll({
            type: 'window',
            includeUncontrolled: true,
          })
        : []

    let anyVisible = false
    if (payload) {
      for (let i = 0; i < clients.length; i++) {
        const client = clients[i]
        if (client.focused || client.visibilityState === 'visible') {
          anyVisible = true
        }
        try {
          client.postMessage({
            type: BLIND_WAKEUP_MESSAGE_TYPE,
            payload: { type: 'sync' },
            timestampMs: nowMs,
          })
        } catch (_err) {
          // Ignore postMessage errors on closing tabs
        }
      }

      if (!anyVisible && clients.length > 0) {
        await delay(BACKGROUND_DEDUP_GRACE_MS)
      }
    }

    const handledByClient =
      !payload ||
      anyVisible ||
      (clients.length > 0 && lastClientHandledAtMs >= nowMs)

    // Unconditionally call showNotification on every push event for strict
    // iOS/WebKit `userVisibleOnly: true` compliance (C8). Uses a replaceable
    // tag with `renotify: false` and `silent: true` when handled by a visible
    // foreground client (or acknowledged background client), and a full alert
    // when backgrounded/closed.
    if (
      sw.registration &&
      typeof sw.registration.showNotification === 'function'
    ) {
      await sw.registration.showNotification(BLIND_WAKEUP_NOTIFICATION_TITLE, {
        body: BLIND_WAKEUP_NOTIFICATION_BODY,
        tag: BLIND_WAKEUP_NOTIFICATION_TAG,
        renotify: false,
        silent: handledByClient,
        data: { type: 'sync', timestampMs: nowMs },
      })
    }
  }

  sw.addEventListener('push', function (event) {
    let rawText = null
    try {
      rawText = event && event.data ? event.data.text() : null
    } catch (_err) {
      rawText = null
    }
    const task = handlePushWakeup(rawText)
    if (event && typeof event.waitUntil === 'function') {
      event.waitUntil(task)
    }
  })

  sw.addEventListener('notificationclick', function (event) {
    if (
      event &&
      event.notification &&
      typeof event.notification.close === 'function'
    ) {
      event.notification.close()
    }
    const tag =
      event &&
      event.notification &&
      typeof event.notification.tag === 'string' &&
      event.notification.tag
        ? event.notification.tag
        : undefined
    const dataConversationId =
      event &&
      event.notification &&
      event.notification.data &&
      typeof event.notification.data.conversationId === 'string' &&
      event.notification.data.conversationId
        ? event.notification.data.conversationId
        : undefined
    const focusOrOpen = (async function () {
      const clients =
        sw.clients && typeof sw.clients.matchAll === 'function'
          ? await sw.clients.matchAll({
              type: 'window',
              includeUncontrolled: true,
            })
          : []
      for (let i = 0; i < clients.length; i++) {
        const client = clients[i]
        try {
          client.postMessage({
            type: BLIND_WAKEUP_MESSAGE_TYPE,
            payload: {
              type: 'sync',
              notificationClick: true,
              ...(tag ? { tag: tag } : {}),
              ...(dataConversationId
                ? { conversationId: dataConversationId }
                : {}),
            },
            timestampMs: Date.now(),
          })
        } catch (_err) {
          // Ignore
        }
        if (typeof client.focus === 'function') {
          await client.focus()
          return
        }
      }
      if (sw.clients && typeof sw.clients.openWindow === 'function') {
        const targetUrl = dataConversationId
          ? '/#/chat/' + encodeURIComponent(dataConversationId)
          : '/?notificationClick=1'
        await sw.clients.openWindow(targetUrl)
      }
    })()

    if (event && typeof event.waitUntil === 'function') {
      event.waitUntil(focusOrOpen)
    }
  })
})(typeof self !== 'undefined' ? self : globalThis, appProductName)
