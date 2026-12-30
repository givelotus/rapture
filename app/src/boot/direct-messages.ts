import { startupRestoration } from './startup-state'
import { initializeMonadIdentity } from '../utils/identity-session'
import { useTabCoordinatorStore } from '../stores/tab-coordinator'

/** Opens custody, then publishes the account's own directory entry and starts messaging in the
 * background. No user step: creating or restoring an account is enough. */
export default async function bootDirectMessages(): Promise<void> {
  if (startupRestoration.value.phase !== 'restored') return
  try {
    if (useTabCoordinatorStore().isFollower) return
  } catch {
    // tab coordinator optional in isolated tests
  }
  await initializeMonadIdentity()
}
