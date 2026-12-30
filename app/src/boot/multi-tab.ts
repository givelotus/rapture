import { accountSession } from '../accounts/session'
import { closeMessageStore } from '../adapters/level-message-store'
import {
  resumeLeaderBalancePolling,
  setBalanceTabRpcClient,
} from '../composables/useBalance'
import {
  resumeLeaderChainBalancePolling,
  setChainBalanceTabRpcClient,
} from '../composables/useChainBalance'
import { attachFollowerActivityForwarder } from '../stores/leader'
import type { useTabCoordinatorStore } from '../stores/tab-coordinator'
import { initializeMonadIdentity } from '../utils/identity-session'
import { createTabRpcClient, type TabRpcClientHandle } from '../utils/tab-rpc'
import {
  getFollowerRpcClient,
  registerFollowerRpcClient,
} from '../utils/tab-rpc-client'
import {
  startLeaderRpcServer,
  stopLeaderRpcServer,
} from '../utils/tab-rpc-handlers'
import {
  startFollowerStateSync,
  startLeaderStateSync,
  type FollowerStateSyncHandle,
  type LeaderStateSyncHandle,
} from '../utils/tab-state-sync'
import {
  activateLeaderPiniaStorage,
  rehydratePromotedPiniaStores,
  setPiniaFollowerMode,
} from './pinia'

type TabCoordinatorStore = ReturnType<typeof useTabCoordinatorStore>

let activeLeaderStateSync: LeaderStateSyncHandle | null = null
let activeFollowerStateSync: FollowerStateSyncHandle | null = null
let activeFollowerActivityForwarder: { stop: () => void } | null = null
let activeFollowerRpcClient: TabRpcClientHandle | null = null

export function isExtensionSurface(): boolean {
  if (typeof window === 'undefined') return false
  const extMode =
    typeof window.location?.search === 'string'
      ? new URLSearchParams(window.location.search).get('extMode')
      : null
  return (
    Boolean(extMode) ||
    /^(chrome-extension|moz-extension|safari-web-extension):$/i.test(
      window.location?.protocol || '',
    )
  )
}

export function stopFollowerRuntime(): void {
  if (activeFollowerStateSync) {
    const sync = activeFollowerStateSync
    activeFollowerStateSync = null
    sync.stop()
  }
  if (activeFollowerActivityForwarder) {
    const forwarder = activeFollowerActivityForwarder
    activeFollowerActivityForwarder = null
    forwarder.stop()
  }
  if (activeFollowerRpcClient) {
    const client = activeFollowerRpcClient
    activeFollowerRpcClient = null
    client.close()
  }
  registerFollowerRpcClient(null)
  setBalanceTabRpcClient(null)
  setChainBalanceTabRpcClient(null)
}

export function startFollowerRuntime(tabCoordinator: TabCoordinatorStore): {
  client: TabRpcClientHandle
  stateSync: FollowerStateSyncHandle
} {
  stopFollowerRuntime()

  const client = createTabRpcClient({
    tabId: tabCoordinator.tabId,
    getExpectedEpoch: () => tabCoordinator.leaderEpoch,
  })
  activeFollowerRpcClient = client
  registerFollowerRpcClient(client)
  setBalanceTabRpcClient(client)
  setChainBalanceTabRpcClient(client)

  const stateSync = startFollowerStateSync({
    tabId: tabCoordinator.tabId,
    getExpectedEpoch: () => tabCoordinator.leaderEpoch,
  })
  activeFollowerStateSync = stateSync

  activeFollowerActivityForwarder = attachFollowerActivityForwarder(() => {
    void getFollowerRpcClient()
      ?.call('leader.noteUserActivity', {})
      .catch(() => undefined)
  })

  return { client, stateSync }
}

export function stopLeaderRuntime(): void {
  if (activeLeaderStateSync) {
    const sync = activeLeaderStateSync
    activeLeaderStateSync = null
    sync.stop()
  }
  stopLeaderRpcServer()
}

export function startLeaderRuntime(tabCoordinator: TabCoordinatorStore): void {
  stopLeaderRuntime()

  activeLeaderStateSync = startLeaderStateSync({
    leaderTabId: tabCoordinator.tabId,
    getLeaderEpoch: () => tabCoordinator.leaderEpoch,
  })

  startLeaderRpcServer({
    tabId: tabCoordinator.tabId,
    getEpoch: () => tabCoordinator.leaderEpoch,
    isLeader: () => tabCoordinator.isLeader,
  })
}

export async function handlePromoteToLeader(
  tabCoordinator: TabCoordinatorStore,
): Promise<void> {
  stopFollowerRuntime()
  setPiniaFollowerMode(false)
  await Promise.resolve(activateLeaderPiniaStorage())
  await rehydratePromotedPiniaStores()
  await accountSession.promoteFromFollower()
  resumeLeaderBalancePolling()
  resumeLeaderChainBalancePolling()
  await initializeMonadIdentity()
  startLeaderRuntime(tabCoordinator)
}

export async function handleDemoteToFollower(
  tabCoordinator: TabCoordinatorStore,
): Promise<void> {
  setPiniaFollowerMode(true)
  stopLeaderRuntime()
  await closeMessageStore()
  accountSession.enterFollowerMode()
  startFollowerRuntime(tabCoordinator)
}

export function handleLeaderChange(
  _leaderTabId: string | null,
  epoch: number,
): void {
  getFollowerRpcClient()?.notifyEpochChange(epoch)
}

export async function initMultiTabBoot(
  tabCoordinator: TabCoordinatorStore,
): Promise<void> {
  let initialElectionSettled = false
  await tabCoordinator.initMultiTab({
    onPromote: async () => {
      if (!initialElectionSettled) return
      await handlePromoteToLeader(tabCoordinator)
    },
    onDemote: async () => {
      await handleDemoteToFollower(tabCoordinator)
    },
    onLeaderChange: (leaderTabId, epoch) => {
      handleLeaderChange(leaderTabId, epoch)
    },
  })
  initialElectionSettled = true
}

export function resetMultiTabRuntimeForTesting(): void {
  stopFollowerRuntime()
  stopLeaderRuntime()
}
