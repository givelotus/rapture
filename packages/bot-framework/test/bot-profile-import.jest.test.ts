import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { deriveDomainRoot } from '@frank/domain-roots'
import { MonadIdentity } from '@frank/wallet/evm-identity'

import {
  importBotAccountRoot,
  provisionBotProfile,
} from '../src/bot-profile-admission'

describe('existing Rapture account import', () => {
  let directory: string

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'frank-bot-account-import-'))
  })

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  it('imports a protected account root and reopens the same identity', async () => {
    const rootHex = '11'.repeat(32)
    const source = join(directory, 'dany-account-root.hex')
    writeFileSync(source, `${rootHex}\n`, { mode: 0o600 })
    const stateDir = join(directory, 'bot-state')

    const imported = await importBotAccountRoot({
      stateDir,
      botId: 'dany',
      networkTag: 'MONT',
      accountRootFile: source,
    })
    const expected = MonadIdentity.fromDomainRoot(
      deriveDomainRoot(
        Uint8Array.from(Buffer.from(rootHex, 'hex')),
        'identity-authentication',
      ),
    )
    expect(imported.address.raw).toBe(expected.address.raw)
    expect(
      readFileSync(join(stateDir, 'bots', 'dany', 'account-root.hex'), 'utf8'),
    ).toBe(rootHex)

    const reopened = await provisionBotProfile({
      stateDir,
      botId: 'dany',
      networkTag: 'MONT',
    })
    expect(reopened.address.raw).toBe(imported.address.raw)
    await expect(
      importBotAccountRoot({
        stateDir,
        botId: 'dany',
        networkTag: 'MONT',
        accountRootFile: source,
      }),
    ).rejects.toThrow('requires an empty profile directory')
  })

  it('does not let ordinary provisioning adopt a foreign root-only profile', async () => {
    const stateDir = join(directory, 'bot-state')
    const profile = join(stateDir, 'bots', 'dany')
    mkdirSync(profile, { recursive: true, mode: 0o700 })
    writeFileSync(join(profile, 'account-root.hex'), '22'.repeat(32), {
      mode: 0o600,
    })

    await expect(
      provisionBotProfile({ stateDir, botId: 'dany', networkTag: 'MONT' }),
    ).rejects.toThrow('admission held')
  })

  it('rejects malformed roots before creating a profile', async () => {
    const source = join(directory, 'bad-root.hex')
    writeFileSync(source, 'not-a-root', { mode: 0o600 })
    const stateDir = join(directory, 'bot-state')

    await expect(
      importBotAccountRoot({
        stateDir,
        botId: 'dany',
        networkTag: 'MONT',
        accountRootFile: source,
      }),
    ).rejects.toThrow('exactly 64 hexadecimal characters')
    expect(existsSync(join(stateDir, 'bots', 'dany'))).toBe(false)
  })
})
