import type { WalletConnectErrorCode } from '@givelotus/browser-connect/wallet'

export const en = {
  title: 'Sign in with {brand}',
  consent: 'Share your site-specific identifier to sign in to this site.',
  consent_signup:
    'Share your site-specific identifier to create an account on this site.',
  consent_link:
    'Share your site-specific identifier to link your account on this site.',
  remember_origin: 'Remember this site for 30 days',
  approve: 'Sign in',
  cancel: 'Cancel',
  close: 'Close',
  working: 'Opening your {brand} account…',
  waiting: 'Waiting for the website connection…',
  open_wallet: 'Open {brand}',
  no_opener:
    'Start sign-in from the website you want to connect to, or open {brand} directly.',
  user_rejected: 'You cancelled the sign-in.',
  expired: 'This sign-in expired. Start a new sign-in on the website.',
  wallet_locked:
    'Your {brand} account is locked or not set up yet. Open or restore your account in {brand}, then start a new sign-in.',
  origin_mismatch: '{brand} could not verify the website origin.',
  invalid_request: '{brand} could not verify this sign-in request.',
  unsupported_method: '{brand} does not support this sign-in request.',
  unauthorized: '{brand} could not authorize this sign-in request.',
  disconnected:
    'The browser session or account changed. Start a new sign-in on the website.',
  account_unsupported:
    'This saved account cannot sign in to websites. Restore it from your account backup in {brand} and try again.',
  busy: 'Another sign-in request is already open in {brand}. Finish or cancel it first.',
  unavailable:
    'Your {brand} account could not be opened. Open or restore your account in {brand}, then start a new sign-in.',
  popup_blocked:
    'The browser blocked the {brand} sign-in window. Allow popups for this site and try again.',
  window_closed: 'The {brand} sign-in window was closed before finishing.',
} satisfies Record<
  | WalletConnectErrorCode
  | 'title'
  | 'consent'
  | 'consent_signup'
  | 'consent_link'
  | 'remember_origin'
  | 'approve'
  | 'cancel'
  | 'close'
  | 'working'
  | 'waiting'
  | 'open_wallet'
  | 'no_opener',
  string
>

export const fr: Record<keyof typeof en, string> = {
  title: 'Se connecter avec {brand}',
  consent:
    'Partagez votre identifiant propre à ce site pour vous y connecter.',
  consent_signup:
    'Partagez votre identifiant propre à ce site pour y créer un compte.',
  consent_link:
    'Partagez votre identifiant propre à ce site pour y associer votre compte.',
  remember_origin: 'Mémoriser ce site pendant 30 jours',
  approve: 'Se connecter',
  cancel: 'Annuler',
  close: 'Fermer',
  working: 'Ouverture de votre compte {brand}…',
  waiting: 'En attente de la connexion du site…',
  open_wallet: 'Ouvrir {brand}',
  no_opener:
    'Démarrez la connexion depuis le site auquel vous souhaitez vous connecter, ou ouvrez {brand} directement.',
  user_rejected: 'Vous avez annulé la connexion.',
  expired: 'Cette demande a expiré. Recommencez la connexion sur le site.',
  wallet_locked:
    'Votre compte {brand} est verrouillé ou non configuré. Ouvrez ou restaurez votre compte dans {brand}, puis recommencez la connexion.',
  origin_mismatch: '{brand} n’a pas pu vérifier l’origine de ce site.',
  invalid_request: '{brand} n’a pas pu vérifier cette demande de connexion.',
  unsupported_method:
    '{brand} ne prend pas en charge cette demande de connexion.',
  unauthorized: '{brand} n’a pas pu autoriser cette demande de connexion.',
  disconnected:
    'La session du navigateur ou le compte a changé. Recommencez la connexion sur le site.',
  account_unsupported:
    'Ce compte enregistré ne peut pas se connecter aux sites web. Restaurez-le à partir de votre sauvegarde dans {brand}, puis réessayez.',
  busy: 'Une autre demande de connexion est déjà ouverte dans {brand}. Terminez-la ou annulez-la d’abord.',
  unavailable:
    'Impossible d’ouvrir votre compte {brand}. Ouvrez ou restaurez votre compte dans {brand}, puis recommencez la connexion.',
  popup_blocked:
    'Le navigateur a bloqué la fenêtre de connexion {brand}. Autorisez les fenêtres contextuelles pour ce site et réessayez.',
  window_closed:
    'La fenêtre de connexion {brand} a été fermée avant la fin.',
}

export type ConnectLocaleKey = keyof typeof en
export type ConnectLocaleMessages = Record<ConnectLocaleKey, string>

export function formatConnectLocale(
  language: string,
  brandName: string,
): ConnectLocaleMessages {
  const raw = language.toLowerCase().startsWith('fr') ? fr : en
  const formatted = {} as ConnectLocaleMessages
  for (const key of Object.keys(raw) as ConnectLocaleKey[]) {
    formatted[key] = raw[key].replaceAll('{brand}', brandName)
  }
  return formatted
}

export function signInLocale(
  language: string,
  brandName = 'Rapture',
): ConnectLocaleMessages {
  return formatConnectLocale(language, brandName)
}
