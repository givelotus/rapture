import { createMasterPayload } from '@frank/codex32'
import { deriveRecoveryPublicMetadata } from '@frank/account-recovery'
import { openLocalAccountCustody } from '../../src/accounts/custody'

/** Hosted test fixture only. Seed the same synthetic recovery material on both origins. */
Object.assign(window, {
  async seedCashWebSignInTestAccount(format: 'root32' | 'bip39') {
    const custody = await openLocalAccountCustody()
    const bytes = Uint8Array.from(
      { length: format === 'root32' ? 32 : 64 },
      (_, i) => i,
    )
    try {
      const initial = await custody.snapshot()
      if (initial.pending?.status === 'discarding') {
        await custody.reconcile(initial.pending.account.receipt.operationId)
      }
      const current = await custody.snapshot()
      const expectedActive = {
        revision: current.revision,
        accountId: current.active?.receipt.context.accountId ?? null,
      }
      const attemptId = 'test-account-' + current.revision
      const common = {
        attemptId,
        accountId: attemptId,
        displayName: '',
        expectedActive,
        custodyEpoch: current.revision + 1,
      }
      if (format === 'root32') {
        const payload = createMasterPayload(bytes)
        if (!payload.ok) throw new Error('Invalid fixture root')
        try {
          await custody.stage({
            ...common,
            accountRoot: bytes,
            metadata: deriveRecoveryPublicMetadata(payload.value),
          })
        } finally {
          payload.value.fill(0)
        }
      } else {
        await custody.stage({ ...common, bip39Seed: bytes })
      }
      const activated = await custody.activate(attemptId, expectedActive)
      if (activated.pending?.status === 'discarding') {
        await custody.reconcile(activated.pending.account.receipt.operationId)
      }
    } finally {
      bytes.fill(0)
      custody.close()
    }
  },
})
