/** @jest-environment jsdom */
import { mount } from '@vue/test-utils'
import PasswordEntropyMeter from '../components/PasswordEntropyMeter.vue'
import {
  estimatePasswordEntropyBits,
  evaluatePasswordStrength,
  formatPasswordBits,
  PASSWORD_MAX_DISPLAY_BITS,
  PASSWORD_MIN_LENGTH,
} from './password-entropy'

describe('password-entropy', () => {
  test('classifies empty password as level 0 empty with guidance', () => {
    const res = evaluatePasswordStrength('')
    expect(res.tier).toBe('empty')
    expect(res.level).toBe(0)
    expect(res.bits).toBe(0)
    expect(res.meetsMinLength).toBe(false)
    expect(res.guidance).toContain(`${PASSWORD_MIN_LENGTH}`)
  })

  test('enforces minimum 12-character length as short even with varied symbols', () => {
    const res = evaluatePasswordStrength('A9!xQ2#zK7$')
    expect(res.length).toBe(11)
    expect(res.tier).toBe('short')
    expect(res.level).toBe(1)
    expect(res.meetsMinLength).toBe(false)
    expect(res.guidance).toContain('1 more character')
  })

  test('penalizes common, repeated, and sequential 12+ char passwords as weak', () => {
    for (const weak of [
      'password1234',
      'aaaaaaaaaaaa',
      'abcdefghijkl',
      '123456789012',
    ]) {
      const res = evaluatePasswordStrength(weak)
      expect(res.meetsMinLength).toBe(true)
      expect(res.tier).toBe('weak')
      expect(res.level).toBe(1)
      expect(res.bits).toBeLessThan(48)
    }
  })

  test('classifies moderate, strong, and very strong passwords monotonically', () => {
    const fair = evaluatePasswordStrength('correct-horse-battery-staple')
    expect(fair.meetsMinLength).toBe(true)
    expect(['fair', 'good', 'strong']).toContain(fair.tier)
    expect(fair.level).toBeGreaterThanOrEqual(2)

    const good = evaluatePasswordStrength('k9!mP4#vR8@zQ2$')
    expect(good.level).toBeGreaterThanOrEqual(3)
    expect(good.bits).toBeGreaterThanOrEqual(70)

    const strong = evaluatePasswordStrength('V7#qL2!nX9@pB4$wZ8^kM3&tR6*hJ5')
    expect(strong.tier).toBe('strong')
    expect(strong.level).toBe(4)
    expect(strong.bits).toBeGreaterThanOrEqual(90)
  })

  test('caps display bit string at 128+ bits', () => {
    expect(formatPasswordBits(0)).toBe('~0 bits')
    expect(formatPasswordBits(64)).toBe('~64 bits')
    expect(formatPasswordBits(PASSWORD_MAX_DISPLAY_BITS)).toBe('128+ bits')
    expect(formatPasswordBits(256)).toBe('128+ bits')
    expect(estimatePasswordEntropyBits('')).toBe(0)
  })

  test('PasswordEntropyMeter.vue renders 4 segments and updates reactively', async () => {
    const wrapper = mount(PasswordEntropyMeter, {
      props: { password: '' },
    })
    expect(
      wrapper.findAll('[data-test="password-entropy-segment"]'),
    ).toHaveLength(4)
    expect(
      wrapper
        .get('[data-test="password-entropy-meter"]')
        .attributes('data-tier'),
    ).toBe('empty')

    await wrapper.setProps({ password: 'short' })
    expect(
      wrapper
        .get('[data-test="password-entropy-meter"]')
        .attributes('data-tier'),
    ).toBe('short')
    expect(wrapper.get('[data-test="password-entropy-label"]').text()).toBe(
      'Too short',
    )

    await wrapper.setProps({
      password: 'V7#qL2!nX9@pB4$wZ8^kM3&tR6*hJ5',
    })
    expect(
      wrapper
        .get('[data-test="password-entropy-meter"]')
        .attributes('data-tier'),
    ).toBe('strong')
    expect(
      wrapper
        .get('[data-test="password-entropy-meter"]')
        .attributes('data-level'),
    ).toBe('4')
    expect(wrapper.get('[data-test="password-entropy-bits"]').text()).toBe(
      '128+ bits',
    )
  })
})
