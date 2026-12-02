const { existsSync, lstatSync } = require('fs')
const assert = require('assert/strict')

const packagedChrome = '/opt/google/chrome/chrome'

function chromeLaunchSettings(env, files = { existsSync, lstatSync }) {
  const sandbox = env.FRANK_REQUIRE_CHROME_SANDBOX
  if (sandbox === undefined) {
    return {
      chrome: [
        env.FRANK_CHROME,
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
      ]
        .filter(Boolean)
        .find(candidate => files.existsSync(candidate)),
      requireSandbox: false,
    }
  }

  assert.equal(
    sandbox,
    '1',
    'Set FRANK_REQUIRE_CHROME_SANDBOX to 1 or unset it',
  )
  assert.equal(
    env.FRANK_CHROME,
    packagedChrome,
    `Sandboxed Chromium requires FRANK_CHROME=${packagedChrome}`,
  )
  assert.equal(
    env.CHROME_DEVEL_SANDBOX,
    undefined,
    'Sandboxed Chromium requires the packaged sandbox helper',
  )
  const browser = files.lstatSync(packagedChrome, { throwIfNoEntry: false })
  assert(
    browser?.isFile() &&
      browser.uid === 0 &&
      (browser.mode & 0o022) === 0 &&
      (browser.mode & 0o111) !== 0,
    'Sandboxed Chromium requires the root-owned packaged browser executable',
  )
  return { chrome: packagedChrome, requireSandbox: true }
}

function assertChromeLaunchAllowed(chrome) {
  const env = process.env
  if (env.FRANK_REQUIRE_CHROME_SANDBOX === undefined) return
  assert.equal(
    chrome,
    chromeLaunchSettings(env).chrome,
    'Sandboxed Chromium cannot launch an alternate browser',
  )
}

module.exports = { assertChromeLaunchAllowed, chromeLaunchSettings }
