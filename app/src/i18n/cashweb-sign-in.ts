import type { CashWebSignInFailureCode } from '@frank/codec/cashweb-sign-in'

export const en = {
  title: 'Sign in with Rapture',
  consent: 'Share your site-specific identifier to sign in to this site.',
  approve: 'Sign in',
  cancel: 'Cancel',
  working: 'Opening your Rapture account…',
  open_wallet: 'Open Rapture',
  invalid_request: 'Rapture could not verify this sign-in request.',
  unsupported:
    'This saved account cannot sign in to websites. Restore it from your account backup in Rapture and try again.',
  unavailable:
    'Your Rapture account could not be opened. Open or restore your account in Rapture, then start a new sign-in.',
  denied: 'You cancelled the sign-in.',
  expired: 'This sign-in expired. Start a new sign-in on the website.',
  cancelled:
    'The browser session or account changed. Start a new sign-in in a regular browser tab.',
} satisfies Record<
  | CashWebSignInFailureCode
  | 'title'
  | 'consent'
  | 'approve'
  | 'cancel'
  | 'working'
  | 'open_wallet',
  string
>

export const fr: Record<keyof typeof en, string> = {
  title: 'Se connecter avec Rapture',
  consent: 'Partagez votre identifiant propre à ce site pour vous y connecter.',
  approve: 'Se connecter',
  cancel: 'Annuler',
  working: 'Ouverture de votre compte Rapture…',
  open_wallet: 'Ouvrir Rapture',
  invalid_request: 'Rapture n’a pas pu vérifier cette demande de connexion.',
  unsupported:
    'Ce compte enregistré ne peut pas se connecter aux sites web. Restaurez-le à partir de votre sauvegarde dans Rapture, puis réessayez.',
  unavailable:
    'Impossible d’ouvrir votre compte Rapture. Ouvrez ou restaurez votre compte dans Rapture, puis recommencez la connexion.',
  denied: 'Vous avez annulé la connexion.',
  expired: 'Cette demande a expiré. Recommencez la connexion sur le site.',
  cancelled:
    'La session du navigateur ou le compte a changé. Recommencez la connexion dans un onglet de navigateur ordinaire.',
}

export function signInLocale(language: string) {
  return language.toLowerCase().startsWith('fr') ? fr : en
}
