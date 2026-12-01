/* This script is served by the RP directly, with per-page configuration and a CSP nonce. */
function cashWebBrowser(config) {
  const fragment = window.location.hash
  if (fragment) window.history.replaceState(null, '', window.location.pathname)

  const status = document.getElementById('status')
  const show = text => {
    status.textContent = text
  }
  const post = async (path, value, method) => {
    const response = await fetch(path, {
      method: 'POST',
      mode: 'cors',
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: {
        'Content-Type': 'application/json',
        'X-CashWeb-CSRF': config.csrf,
        ...(method ? { 'X-CashWeb-Method': method } : {}),
      },
      body: typeof value === 'string' ? value : JSON.stringify(value),
    })
    if (!response.ok) throw new Error('Sign-in was refused')
    return response.json()
  }
  const navigate = (endpoint, fields) =>
    window.location.replace(endpoint + '#' + new URLSearchParams(fields))
  const fail = () =>
    show('Could not finish sign-in. Return to this website and start again.')
  function fragmentValues() {
    if (
      fragment.length > 8192 ||
      new TextEncoder().encode(fragment).length > 8192
    )
      throw new Error('Invalid sign-in fragment')
    return new URLSearchParams(fragment.slice(1))
  }
  function fragmentFields(names) {
    const values = fragmentValues()
    if (
      Array.from(values).length !== names.length ||
      names.some(name => values.getAll(name).length !== 1)
    )
      throw new Error('Invalid sign-in fragment')
    return Object.fromEntries(names.map(name => [name, values.get(name)]))
  }
  function decodeAssertion(encoded) {
    if (encoded.length > 5462 || !/^[A-Za-z0-9_-]+$/.test(encoded))
      throw new Error('Invalid assertion')
    const standard = encoded.replaceAll('-', '+').replaceAll('_', '/')
    const binary = atob(standard)
    if (
      binary.length > 4096 ||
      btoa(binary)
        .replace(/=+$/, '')
        .replaceAll('+', '-')
        .replaceAll('/', '_') !== encoded
    )
      throw new Error('Invalid assertion')
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      Uint8Array.from(binary, char => char.charCodeAt(0)),
    )
  }
  function finish(value) {
    // The RP created and validated this continuation at issuance.
    window.location.replace(value.continuation)
  }
  function continueExtension(request, provider) {
    if (navigator.userActivation?.isActive)
      return provider
        .signIn(request)
        .then(assertion => post(config.returnPath, assertion, 'extension'))
        .then(finish)
    // A slow issue request may outlast browser activation. A fresh click invokes the same pending request.
    const button = document.createElement('button')
    button.textContent = 'Approve in Rapture extension'
    button.addEventListener('click', event => {
      if (!event.isTrusted || button.disabled) return
      button.disabled = true
      void provider
        .signIn(request)
        .then(assertion => post(config.returnPath, assertion, 'extension'))
        .then(finish)
        .catch(fail)
    })
    status.append(button)
    return Promise.resolve()
  }

  if (config.page === 'bind') {
    void (async () => {
      const binding = fragmentFields(['nonce', 'binding'])
      await post(config.bindPath, binding)
      navigate(config.walletEndpoint, {
        rp: config.origin,
        nonce: binding.nonce,
      })
    })().catch(fail)
  } else if (config.page === 'return') {
    void (async () => {
      if (fragmentValues().has('error')) {
        const { nonce, error } = fragmentFields(['nonce', 'error'])
        if (
          !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(nonce) ||
          ![
            'invalid_request',
            'unsupported',
            'unavailable',
            'denied',
            'expired',
            'cancelled',
          ].includes(error)
        )
          throw new Error('Invalid sign-in error')
        show(
          'The sign-in was cancelled. Return to this website to start again.',
        )
        return
      }
      const { assertion } = fragmentFields(['assertion'])
      // Forward the original JSON bytes without normalizing away duplicate members.
      finish(await post(config.returnPath, decodeAssertion(assertion), 'web'))
    })().catch(fail)
  } else {
    const primary = document.getElementById('continue')
    const web = document.getElementById('continue-web')
    function start(preferExtension) {
      return event => {
        if (!event.isTrusted || primary.disabled) return
        primary.disabled = web.disabled = true
        const provider =
          preferExtension && typeof window.cashweb?.signIn === 'function'
            ? window.cashweb
            : undefined
        const method = provider ? 'extension' : 'web'
        void post(config.issuePath, { method, continuation: '/account' })
          .then(request => {
            if (provider) return continueExtension(request, provider)
            navigate(config.walletEndpoint, {
              rp: config.origin,
              nonce: request.nonce,
            })
          })
          .catch(() => {
            fail()
            primary.disabled = web.disabled = false
          })
      }
    }
    primary.addEventListener('click', start(config.page !== 'start-web'))
    web.addEventListener('click', start(false))
  }
}
