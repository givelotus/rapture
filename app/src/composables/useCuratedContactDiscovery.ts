import { watch } from 'vue'
import { usernamesOfAddresses } from '@frank/cashweb/relay/username-client'
import {
  decodeProfileBytes,
  fetchCuratedDefaultContacts,
} from '@frank/wallet/evm-identity'
import { accountStatus } from '../accounts/session'
import { useContactStore } from '../stores/contacts'
import { useStampCurrency } from './useStampCurrency'

/** Maintain the relay's official recommendations for the currently verified stamp network. */
export function useCuratedContactDiscovery(defer: () => boolean) {
  const contacts = useContactStore()
  const { confirmedStampScope } = useStampCurrency()
  watch(
    [
      () => accountStatus.status,
      () => accountStatus.revision,
      confirmedStampScope,
    ],
    ([status, , scope], _, onCleanup) => {
      if (contacts.curatedDefaults?.length) contacts.clearCuratedDefaults()
      if (status !== 'ready' || !scope) return
      const controller = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      onCleanup(() => {
        controller.abort()
        if (timer !== undefined) clearTimeout(timer)
      })
      const load = async () => {
        const entries = await fetchCuratedDefaultContacts({
          ...scope,
          signal: controller.signal,
        })
        if (controller.signal.aborted || entries.length === 0) return
        contacts.replaceCuratedDefaults(entries)
        // The relay's name table is the authority for handles. Curation names are only labels.
        const users = await usernamesOfAddresses({
          relayBaseUrl: scope.relayBaseUrl,
          addresses: entries.map(entry => entry.address),
          signal: controller.signal,
        }).catch(() => [])
        if (controller.signal.aborted) return
        const directory = new Map(users.map(user => [user.address, user]))
        for (const suggestion of contacts.curatedDefaults) {
          const entry = directory.get(suggestion.address.toLowerCase())
          if (!entry) continue
          suggestion.username = entry.username
          if (!entry.profile) continue
          try {
            const { name, bio, links } = decodeProfileBytes(entry.profile, {
              expectedAddress: suggestion.address,
            })
            suggestion.profile = { name, bio, links }
          } catch {
            // Keep the relay label and confirmed username when the signed profile cannot be read.
          }
        }
      }
      if (defer()) timer = setTimeout(() => void load(), 5_000)
      else void load()
    },
    { immediate: true, flush: 'sync' },
  )
}
