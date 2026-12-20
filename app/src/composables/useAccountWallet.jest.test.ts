import { peekAccountWallet } from './useAccountWallet'
import { accountSession } from '../accounts/session'

jest.mock('../accounts/session', () => ({
  accountSession: { peekWallet: jest.fn(), getWallet: jest.fn() },
}))

it('reads an existing public-query wallet without initializing custody', () => {
  const ready = { chainIdentifier: 'ethereum-sepolia' }
  ;(accountSession.peekWallet as jest.Mock).mockReturnValueOnce(ready)
  expect(peekAccountWallet()).toBe(ready)
  ;(accountSession.peekWallet as jest.Mock).mockReturnValueOnce(undefined)
  expect(peekAccountWallet()).toBeUndefined()
  expect(accountSession.getWallet).not.toHaveBeenCalled()
})
