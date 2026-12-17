import { defineStore } from 'pinia'
import { LevelDB } from 'level'

import { getActiveBrand } from 'src/config/brand'
import { defaultLocale } from 'src/i18n'
import { getDefaultTheme, type ThemeChoice } from 'src/utils/theme'
import {
  isColorScheme,
  schemeIsDark,
  type ColorScheme,
} from 'src/utils/color-scheme'
import {
  DEFAULT_UI_SCALE,
  UiScaleSetting,
  getSavedUiScaleSetting,
  normalizeUiScaleSetting,
  saveUiScaleSetting,
} from 'src/utils/mobile-viewport-scale'

export interface State {
  /** Follow the system, or always show light or dark. */
  colorScheme: ColorScheme
  lastDismissed: number
  /** The committed (Saved) UI locale -- ticket #156. Never written directly from a Settings
   * draft in progress; only `save()` in `Settings.vue` commits a new value here. */
  locale: string
  /** The committed UI palette. A new store starts with the active brand’s default. */
  theme: ThemeChoice
  /** The committed UI display scale ('auto' | 85 | 100 | 115 | 130 | 150). */
  uiScale: UiScaleSetting
}

/** Extracted from the `storage` option below (same behavior) so it's directly unit-testable --
 * `boot/pinia.ts`'s generic persistence plugin is what actually wires these into the store's
 * lifecycle, which isn't worth reproducing in a unit test just to exercise this logic. */
export function saveAppearance(storage: LevelDB, state: State): Promise<void> {
  return storage.put('appearance', JSON.stringify(state))
}

export async function restoreAppearance(
  storage: LevelDB,
): Promise<Partial<State>> {
  let appearance = '{}'
  try {
    appearance = await storage.get('appearance')
  } catch {
    // Missing or unreadable saved appearance falls back to defaults.
  }
  const deserializedProfile = JSON.parse(appearance) as Partial<State>
  // A saved value that is not a scheme (an older format) is not restored: the default applies.
  if (!isColorScheme(deserializedProfile.colorScheme))
    delete deserializedProfile.colorScheme
  // `darkMode` is derived now (a getter), never restored.
  delete (deserializedProfile as Record<string, unknown>).darkMode
  if (deserializedProfile.uiScale !== undefined) {
    saveUiScaleSetting(normalizeUiScaleSetting(deserializedProfile.uiScale))
  }
  return deserializedProfile
}

export const useAppearanceStore = defineStore('appearance', {
  state: (): State => ({
    colorScheme: getActiveBrand().defaultColorScheme ?? 'system',
    lastDismissed: 0,
    locale: defaultLocale,
    theme: getDefaultTheme(),
    uiScale: getSavedUiScaleSetting() || DEFAULT_UI_SCALE,
  }),
  getters: {
    /** Whether the app shows dark now: the chosen scheme, or the system's when following it. */
    darkMode: (state): boolean => schemeIsDark(state.colorScheme),
  },
  actions: {
    setColorScheme(scheme: ColorScheme) {
      if (isColorScheme(scheme)) this.colorScheme = scheme
    },
    setTheme(theme: ThemeChoice) {
      this.theme = theme
    },
    setUiScale(uiScale: UiScaleSetting) {
      const normalized = normalizeUiScaleSetting(uiScale)
      this.uiScale = normalized
      saveUiScaleSetting(normalized)
    },
  },
  storage: {
    save(storage, _mutation, state): Promise<void> {
      return saveAppearance(storage, state)
    },
    restore(storage): Promise<Partial<State>> {
      return restoreAppearance(storage)
    },
  },
})
