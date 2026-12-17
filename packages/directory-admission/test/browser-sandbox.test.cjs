const assert = require('assert/strict')
const nodeTest = require('node:test')
const { chromeArguments } = require('../scripts/test-browser.cjs')
const {
  chromeLaunchSettings,
} = require('../../../scripts/chrome-launch-settings.cjs')

const packagedChrome = '/opt/google/chrome/chrome'
const strictEnv = {
  FRANK_REQUIRE_CHROME_SANDBOX: '1',
  FRANK_CHROME: packagedChrome,
}
const packagedFile = { uid: 0, mode: 0o755, isFile: () => true }

function strictFiles(browser) {
  return {
    existsSync() {
      assert.fail('Strict mode must never fall back to another executable')
    },
    lstatSync(candidate) {
      assert.equal(candidate, packagedChrome)
      return browser
    },
  }
}

nodeTest(
  'the approved native executable is launched with sandbox bypass omitted',
  () => {
    const settings = chromeLaunchSettings(strictEnv, strictFiles(packagedFile))
    assert.deepEqual(settings, { chrome: packagedChrome, requireSandbox: true })
    const args = chromeArguments('/test/profile', settings.requireSandbox)
    assert(args.includes('--user-data-dir=/test/profile'))
    assert(args.includes('--headless=new'))
    assert(!args.some(arg => arg.includes('sandbox')))
  },
)

nodeTest(
  'strict environment overrides and invalid sandbox modes fail closed',
  () => {
    for (const override of [
      { FRANK_CHROME: '/usr/bin/google-chrome' },
      { FRANK_CHROME: undefined },
      { CHROME_DEVEL_SANDBOX: '/tmp/custom-helper' },
      { FRANK_REQUIRE_CHROME_SANDBOX: 'true' },
    ]) {
      assert.throws(
        () =>
          chromeLaunchSettings(
            { ...strictEnv, ...override },
            strictFiles(packagedFile),
          ),
        /Sandboxed Chromium requires|FRANK_REQUIRE_CHROME_SANDBOX to 1/,
      )
    }
  },
)

nodeTest(
  'missing, nonregular and untrusted native executables fail closed',
  () => {
    for (const browser of [
      undefined,
      { ...packagedFile, isFile: () => false },
      { ...packagedFile, uid: 1000 },
      { ...packagedFile, mode: 0o775 },
      { ...packagedFile, mode: 0o644 },
    ]) {
      assert.throws(
        () => chromeLaunchSettings(strictEnv, strictFiles(browser)),
        /root-owned packaged browser executable/,
      )
    }
  },
)

nodeTest(
  'existing callers retain the legacy Chrome selection and flags',
  () => {
    const env = { FRANK_CHROME: '/test/chrome' }
    const settings = chromeLaunchSettings(env, {
      existsSync: candidate => candidate === '/test/chrome',
    })
    assert.deepEqual(settings, {
      chrome: '/test/chrome',
      requireSandbox: false,
    })
    assert(
      chromeArguments('/test/profile', settings.requireSandbox).includes(
        '--no-sandbox',
      ),
    )
  },
)
