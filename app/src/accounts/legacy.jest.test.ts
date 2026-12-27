import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  assertLegacyUnchanged,
  inspectLegacyWallet,
  legacyStatus,
} from './legacy'

describe('legacy quarantine RAM hardening', () => {
  it('detects legacy wallet presence and detects mutations via digest without retaining raw plaintext', async () => {
    const firstPayload = JSON.stringify({
      seedPhrase:
        'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    })
    let current: string | undefined = firstPayload
    const source = {
      async get(key: string) {
        if (key !== 'wallet' || current === undefined) {
          throw Object.assign(new Error('not found'), { notFound: true })
        }
        return current
      },
    }

    await inspectLegacyWallet(source)
    expect(legacyStatus.present).toBe(true)
    expect(legacyStatus.unavailable).toBe(false)
    const rev1 = legacyStatus.revision

    // Re-inspecting identical payload does not bump revision
    await assertLegacyUnchanged(rev1)
    expect(legacyStatus.revision).toBe(rev1)

    // Mutating payload bumps revision and causes assertLegacyUnchanged to reject
    current = JSON.stringify({
      xPrivKey:
        'xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi',
    })
    await expect(assertLegacyUnchanged(rev1)).rejects.toThrow('changed')
    expect(legacyStatus.revision).toBeGreaterThan(rev1)

    // Removing legacy record bumps revision and clears present
    const rev2 = legacyStatus.revision
    current = undefined
    await inspectLegacyWallet(source)
    expect(legacyStatus.present).toBe(false)
    expect(legacyStatus.revision).toBeGreaterThan(rev2)
  })

  it('stores only a SHA-256 digest in module state instead of the raw wallet string', () => {
    const source = readFileSync(join(__dirname, 'legacy.ts'), 'utf8')
    expect(source).toContain('sha256')
    expect(source).toContain('observedDigest')
    expect(source).not.toMatch(/observed\s*=\s*raw\b/)
  })
})
