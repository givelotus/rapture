import { readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { createCashWebSignInRp } from './rp.mts'

const origin = process.env.CASHWEB_RP_ORIGIN
const certificate = process.env.CASHWEB_TLS_CERT
const privateKey = process.env.CASHWEB_TLS_KEY
const walletEndpoint =
  process.env.CASHWEB_WALLET_ENDPOINT ?? 'https://app.rapture.im/sign-in'
if (!origin || !certificate || !privateKey)
  throw new Error(
    'Set CASHWEB_RP_ORIGIN, CASHWEB_TLS_CERT, and CASHWEB_TLS_KEY',
  )
const handler = createCashWebSignInRp({ origin, walletEndpoint })
const url = new URL(origin)
const listener = createServer(
  { cert: readFileSync(certificate), key: readFileSync(privateKey) },
  handler,
)
listener.requestTimeout = 10_000
listener.headersTimeout = 8_000
listener.listen(Number(url.port || 443), () => {
  console.log('CashWeb Sign-In example listening at ' + origin)
})
