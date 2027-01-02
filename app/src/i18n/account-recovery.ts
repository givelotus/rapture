export const en = {
  offline_reconnecting:
    "You're offline — reconnecting when your connection returns",
  passkey_title: 'Passkey',
  passkey_choose:
    'Use an existing passkey on this device, or create a new account protected by a passkey.',
  passkey_existing: 'Use existing passkey',
  passkey_new: 'Create new passkey',
  passkey_create: 'Create with Passkey',
  passkey_login: 'Log in with Passkey',
  log_in: 'Log in',
  login_username: 'Username',
  login_password: 'Password',
  sign_in_with_password: 'Sign in with Username & Password',
  restore_backup_codes: 'Restore backup codes',
  passkey_verification_unreachable:
    'Could not verify your existing account. Your passkey account is ready for confirmation; check your connection before continuing.',
  passkey_description:
    'A new passkey protects your own wallet (only you hold the keys) on this device. Back up your 3-part backup codes (any 2 restore your wallet) or pair another device to restore your account anywhere.',
  passkey_unsupported:
    'Passkeys require a secure website and a supported browser. Use account creation or recovery shares instead.',
  passkey_cancelled:
    'The passkey request was cancelled or timed out. No account was activated. Try again when ready.',
  passkey_prf:
    'This passkey or browser did not provide the required PRF secret. No account was activated. Try a supported passkey provider and browser, or use recovery shares.',
  passkey_not_found:
    'No local account or cloud backup was found for that Passkey. Sign in with your username and password, restore from backup codes, or pair from another device.',
  passkey_not_found_sheet_title: 'No account found for that Passkey',
  passkey_not_found_sheet_body:
    'No local account or cloud backup was found for that Passkey. Sign in with your username and password, restore from backup codes, or pair from another device.',
  passkey_not_found_pair_device: 'Pair from another device',
  pair_from_another_device: 'Pair from another device',
  passkey_not_found_restore_code: 'Restore backup codes',
  passkey_failed:
    'The passkey request could not finish. No account was activated. Retry with your passkey or restore with your 3-part backup codes (any 2 restore your wallet).',
  wallet_chain_mismatch:
    'This saved wallet does not match the network or account configuration the app is using. Restore the previous network configuration and retry opening the existing account. Its saved data has not been changed.',
  profile_relay_unchecked:
    'Your published profile could not be checked yet: the relay did not answer. Frank keeps trying and shows your profile once it does.',
  profile_relay_unchecked_save_waits:
    'Saving is available once your published profile has been checked, so an edit does not replace it by mistake.',
  profile_restore_retry: 'Retry profile lookup',
  pending_outdated_cancel_and_redo:
    'This attempt was saved by an earlier version of Frank and cannot be activated. Cancel it, then create or restore the account again. The shares you wrote down still restore the account.',
  pending_retry:
    'Pending account cleanup could not finish. Your active account is unchanged. Retry or cancel this attempt before starting another.',
  balance_loading: 'Loading balance…',
  balance_unavailable: 'Balance unavailable. Retrying.',
  balance_stale:
    'Last known balance — refresh failed. This value may be out of date.',
  profile_unavailable:
    'Public profile publishing and direct messaging are not yet available for this account. No legacy directory identity will be published. Your local account name is unchanged.',
  open_navigation: 'Open navigation',
  frank_account: 'Frank account',
  saved_account_data_could_not_be_opened:
    'Saved account data could not be opened. It has not been replaced. You can retry, restore from your backup codes, or reset local storage.',
  account_startup_incomplete: 'Account startup incomplete.',
  wallet_state_open_failed:
    'Account keys opened, but saved wallet state could not be loaded. Your saved account has not been replaced. Retry opening the account.',
  application_restore_failed:
    'Account keys and wallet opened, but application data could not be restored. Your saved account has not been replaced. Retry opening the account.',
  app_updates: 'App updates',
  retry_opening_account: 'Retry',
  reset_account_storage: 'Reset storage',
  reset_account_storage_confirm:
    'Resetting damaged storage will clear the unopenable local account data. You can then restore your account from backup shares. Proceed?',
  a_saved_account_attempt_is_pending_it:
    'A saved account attempt is pending. It is not active until you choose Activate account.',
  account_found: 'Confirm identity',
  activate_account: 'Activate',
  pending_identity_address:
    'Activating opens the account with this identity address. Its published profile will be loaded separately:',
  pending_username: 'Username',
  pending_profile_loading: 'Checking the published profile…',
  pending_profile_unreachable:
    'The published profile could not be checked. Verify the relay connection and retry. You can still confirm the identity address.',
  pending_profile_unverified:
    'The returned profile could not be verified for this identity. Check the identity address before activating.',
  pending_identity_stop_if_unexpected:
    'If you are restoring an account and this is not the address you expect, stop: do not activate. Cancel the attempt instead.',
  the_attempt_is_incomplete_or_awaiting_cleanup:
    'The attempt is incomplete or awaiting cleanup. Cancel it explicitly before starting another account.',
  cancel_pending_attempt: 'Cancel',
  create_a_frank_account_backup_or_restore:
    'Create a Frank account, restore from your backup codes, or pair an existing device. No funds are needed to get started.',
  an_existing_legacy_account_is_quarantined_its:
    'An existing legacy account is quarantined. Its saved data remains untouched and is not opened as the normal account.',
  changing_accounts_replaces_the_active_local_account:
    'Changing accounts replaces the active local account after backup confirmation. Keep your existing backup.',
  i_understand_this_changes_the_active_local:
    'I understand this changes the active local identity and does not transfer funds or history.',
  new_account: 'Create New Account',
  restore_account: 'Restore account',
  legacy_recovery_migration: 'Legacy recovery',
  return_to_wallet: 'Back',
  this_identifies_your_old_account_locally_you:
    'Enter the BIP39 phrase saved for your Frank account. Review its identity address before activating. Your existing profile will be fetched after recovery.',
  legacy_bip39_recovery_phrase: 'Legacy BIP39 recovery phrase',
  identify_legacy_account_locally: 'Restore BIP39 account',
  old_account: 'Old account:',
  the_new_identity_is_different_no_funds:
    '. The new identity is different; no funds, history or remote keys are migrated.',
  choose_how_many_shares_you_must_retain:
    'Choose how many backup codes you must retain. Losing too many backup codes loses access permanently. Keep backup codes in separate safe places; anyone with the threshold can recover the account.',
  generate_frank_account_backups: 'Generate backups',
  frank_account_backup: 'Frank account backup',
  save_each_share_before_moving_on_exactly:
    '. Save each backup code before moving on. Exactly',
  consistent_shares_are_required_to_confirm:
    'consistent backup codes are required to confirm.',
  frank_account_backup_share: 'Frank account backup code',
  copy_this_share: 'Copy this backup code',
  save_two_independent_copies_of_this_public:
    'Save two independent copies of this public account descriptor with your recovery records. It matches a recovered account, but is not self-authenticating evidence of ownership. Use your independently saved copy when restoring.',
  public_frankdesc_descriptor: 'Public frankdesc descriptor',
  copy_public_descriptor: 'Copy public descriptor',
  i_saved_two_independent_copies_of_the:
    'I saved two independent copies of the public descriptor.',
  confirm_my_saved_backups: 'Confirm backups',
  enter_the_public_frankdesc_descriptor_from_an:
    'Enter the public frankdesc descriptor from an independent saved copy first. It is account matching metadata, not self-authenticating proof. Never use a descriptor inferred from the submitted backup codes.',
  independently_saved_frankdesc_descriptor:
    'Independently saved frankdesc descriptor',
  pin_expected_account: 'Pin expected account',
  re_enter_exactly: 'Re-enter exactly',
  saved_frank_account_backup_shares_we_reconstruct:
    'saved Frank account backup codes. We reconstruct and compare the complete account before staging.',
  enter_at_least_the_threshold_number_of_shares:
    'Enter at least the threshold number printed in your backup, one backup code per line. Extra backup codes from the same backup let the app detect a wrong one and tell you which.',
  share_report_title: 'What the app found in the backup codes you entered:',
  share_report_supports: 'Backup code {n} (index {index}): used.',
  share_report_inconsistent:
    'Backup code {n} (index {index}): does not belong to this backup. It is wrong or damaged.',
  share_report_different_set:
    'Backup code {n} (set {identifier}): from a different backup set.',
  share_report_duplicate: 'Backup code {n}: entered more than once.',
  share_report_invalid:
    'Backup code {n}: could not be read. Check it for a typing error.',
  restore_choose_explained:
    'These backup codes contain complete backups of more than one account. Frank will not choose for you. If you did not expect this, someone may have given you backup codes of an account they control. Restore only the address you recognise.',
  restore_choose_identity: 'Account with this identity address:',
  restore_choose_shares: 'Built from backup codes {shares}.',
  restore_choose_pick: 'Restore this account',
  expected_account: 'Expected account:',
  insufficient_share_set:
    'Backup {identifier}: {available} distinct backup codes available; {required} required.',
  saved_codex32_shares_one_per_line: 'Saved backup codes, one per line',
  display_name: 'Display name',
  display_name_required:
    'Required. This is the name people you message will see; you can change it later in your profile.',
  verify_backups_and_stage_account: 'Verify backups and stage account',
  cancel_and_start_again: 'Cancel',
  browser_preview_encrypted_local_storage_does_not:
    'Keep independent backups of your backup codes. Clearing browser data can remove local access.',
  messaging_is_unavailable_for_typed_accounts_in:
    'Messaging is unavailable for typed accounts in this preview.',
  main_wallet: 'Main wallet',
  frank_account_recovery: 'Frank account recovery',
  public_recovery_descriptor: 'Public recovery descriptor',
  fingerprint: 'Fingerprint:',
  create_or_restore_account: 'Create or restore account',
  browser_storage: 'Browser storage',
  browser_persistence_reduces_automatic_eviction_it_is:
    'Browser persistence reduces automatic eviction. It is not a backup or protection against malicious code or a stolen browser profile.',
  request_persistent_storage: 'Request persistent storage',
  keep_independent_account_backup:
    'Keep an independent backup of your account. Browser storage protection is not a backup.',
  import_bip39_seed: 'Import BIP39 seed',
  not_backed_up_tooltip:
    "You haven't backed up your wallet or identity yet. Tap to back up now.",
  backup_account_codex32: 'Backup account',
  threshold_of_total: '{threshold} of {count}',
  codex32_threshold_explainer:
    'Write down each backup code. Any {threshold} of these {count} backup codes restore your wallet and account.',
  codex32_backup_sets_do_not_mix:
    'This is a new set. Backup codes from different sets, including any set you made on this page before, cannot be combined. Changing the scheme or reopening this page makes a different set, so finish writing this one down first.',
  cancel_scheme: 'Cancel',
  recovery_shares_privacy:
    'Anyone who sees these backup codes can take this account. Make sure nobody else can see your screen.',
  codex32_backup_unavailable_for_account:
    'The original secret needed to issue backup codes is unavailable on this device. Your existing backup remains valid.',
  historical_share_keep_both_lines:
    'Keep the Seed and Check lines together as one paper backup code. Enter both lines together when restoring.',
  backup_seed_line: 'Seed',
  backup_check_line: 'Check',
  configure_scheme: 'Configure backup codes',
  custom_threshold_shares: 'Custom backup code settings',
  threshold: 'Required codes',
  total_shares: 'Total backup codes',
  apply: 'Apply',
  generating_codex32_backup_shares: 'Generating backup codes…',
  share: 'Backup code',
  copy_share: 'Copy',
  verify_shards_title: 'Verify backup codes',
  verify_shards_explainer:
    'Test your saved backup codes by entering at least the required number to verify they restore your account.',
  verify_shards_button: 'Verify backup codes',
  verify_shards_clear: 'Clear',
  verify_shards_success:
    'Backup codes verified successfully! Your backup is valid.',
  advanced_details: 'Advanced details',
  advanced_options: 'Advanced options',
  relay_server: 'Relay server',
  relay_server_url: 'Relay Server URL',
  relay_server_url_hint:
    'Home relay server for your encrypted mailbox and profile',
  reset_to_default_relay: 'Reset to default relay',
  invalid_relay_url: 'Please enter a valid HTTP or HTTPS URL',
  relay_discovered:
    'Discovered existing home relay: {url}. Automatically configured.',
  frank_is_open_in_another_tab: 'Frank is open in another tab',
  multi_tab_notice:
    'Your account is still saved on this device. Frank is active in another tab or window. To protect your wallet, only one can use the account at a time. Choose “Use Frank here” to continue here and pause the other tab.',
  use_frank_here: 'Use Frank here',
  switch_to_open_tab: 'Find open Frank tab',
  find_tab_waiting: 'Contacting your open Frank tab…',
  find_tab_focused:
    'Your open Frank tab responded. If it did not appear, select it in your browser.',
  find_tab_notified:
    'A notification was sent from your open Frank tab. Click it to return there. If it does not appear, select the tab in your browser.',
  find_tab_manual:
    'Your open Frank tab responded, but the browser could not switch to it automatically.',
  find_tab_unavailable:
    'Your open Frank tab did not respond. It may be suspended by your browser.',
  find_tab_idle: 'Find your open Frank tab or choose “Use Frank here”.',
  find_tab_notification_title: 'Your open Frank tab',
  find_tab_notification_body:
    'Click this notification to return to the Frank tab using your account.',
  manual_tab_switch_hint:
    'Select the Frank tab in your browser’s tab bar or tab overview. If you cannot find it, choose “Use Frank here” to move your account to this tab.',
  tab_yielded_notice: 'Frank is active in another tab or window.',
}

export const fr = {
  offline_reconnecting:
    'Vous êtes hors ligne — reconnexion automatique dès le retour du réseau',
  passkey_title: 'Clé d’accès',
  passkey_choose:
    'Utilisez une clé d’accès existante sur cet appareil ou créez un nouveau compte protégé par une clé d’accès.',
  passkey_existing: 'Utiliser une clé existante',
  passkey_new: 'Créer une nouvelle clé',
  passkey_create: 'Créer avec une clé d’accès',
  passkey_login: 'Se connecter avec une clé d’accès',
  log_in: 'Se connecter',
  login_username: 'Identifiant',
  login_password: 'Mot de passe',
  sign_in_with_password: 'Se connecter avec identifiant et mot de passe',
  restore_backup_codes: 'Restaurer des codes de secours',
  passkey_verification_unreachable:
    'Impossible de vérifier votre compte existant. Votre compte est prêt à être confirmé ; vérifiez votre connexion avant de continuer.',
  passkey_description:
    'Une nouvelle clé d’accès protège votre propre portefeuille sur cet appareil. Sauvegardez vos 3 codes de secours (2 suffisent pour restaurer votre compte) ou associez un autre appareil.',
  passkey_unsupported:
    'Les clés d’accès nécessitent un site sécurisé et un navigateur compatible. Utilisez la création de compte ou les parts de récupération.',
  passkey_cancelled:
    'La demande de clé d’accès a été annulée ou a expiré. Aucun compte n’a été activé. Réessayez lorsque vous êtes prêt.',
  passkey_prf:
    'Cette clé d’accès ou ce navigateur n’a pas fourni le secret PRF requis. Aucun compte n’a été activé. Essayez un fournisseur et un navigateur compatibles, ou utilisez les parts de récupération.',
  passkey_not_found:
    'Aucun compte local ni sauvegarde cloud n’a été trouvé pour cette clé d’accès. Connectez-vous avec votre identifiant et mot de passe, restaurez depuis vos codes de secours ou associez un autre appareil.',
  passkey_not_found_sheet_title: 'Aucun compte trouvé pour cette clé d’accès',
  passkey_not_found_sheet_body:
    'Aucun compte local ni sauvegarde cloud n’a été trouvé pour cette clé d’accès. Connectez-vous avec votre identifiant et mot de passe, restaurez depuis vos codes de secours ou associez un autre appareil.',
  passkey_not_found_pair_device: 'Associer depuis un autre appareil',
  pair_from_another_device: 'Associer depuis un autre appareil',
  passkey_not_found_restore_code: 'Restaurer des codes de secours',
  passkey_failed:
    'La demande de clé d’accès n’a pas abouti. Aucun compte n’a été activé. Réessayez avec votre clé ou restaurez avec vos 3 codes de secours (2 suffisent).',
  wallet_chain_mismatch:
    'Ce portefeuille enregistré ne correspond pas au réseau ou à la configuration de compte utilisé par l’application. Rétablissez la configuration réseau précédente puis réessayez d’ouvrir le compte existant. Les données enregistrées n’ont pas été modifiées.',
  profile_relay_unchecked:
    'Votre profil publié n’a pas encore pu être vérifié : le relais n’a pas répondu. Frank continue d’essayer et affichera votre profil dès qu’il répondra.',
  profile_relay_unchecked_save_waits:
    'L’enregistrement sera possible une fois votre profil publié vérifié, afin qu’une modification ne le remplace pas par erreur.',
  profile_restore_retry: 'Réessayer de charger le profil',
  pending_outdated_cancel_and_redo:
    'Cette tentative a été enregistrée par une version antérieure de Frank et ne peut pas être activée. Annulez-la, puis créez ou restaurez le compte à nouveau. Les parts que vous avez notées restaurent toujours le compte.',
  pending_retry:
    'Le nettoyage du compte en attente a échoué. Le compte actif est inchangé. Réessayez ou annulez cette tentative avant d’en commencer une autre.',
  balance_loading: 'Chargement du solde…',
  balance_unavailable: 'Solde indisponible. Nouvelle tentative.',
  balance_stale:
    'Dernier solde connu — l’actualisation a échoué. Cette valeur peut être périmée.',
  profile_unavailable:
    'La publication du profil et la messagerie directe ne sont pas encore disponibles pour ce compte. Aucune identité ne sera publiée dans l’ancien annuaire. Le nom local du compte reste inchangé.',
  open_navigation: 'Ouvrir la navigation',
  frank_account: 'Compte Frank',
  saved_account_data_could_not_be_opened:
    'Impossible d’ouvrir les données enregistrées du compte. Elles n’ont pas été remplacées. Vous pouvez réessayer, restaurer depuis vos codes de secours ou réinitialiser le stockage local.',
  account_startup_incomplete: 'Ouverture du compte incomplète.',
  wallet_state_open_failed:
    'Les clés du compte ont été ouvertes, mais les données du portefeuille n’ont pas pu être chargées. Votre compte enregistré n’a pas été remplacé. Réessayez d’ouvrir le compte.',
  application_restore_failed:
    'Les clés et le portefeuille ont été ouverts, mais les données de l’application n’ont pas pu être restaurées. Votre compte enregistré n’a pas été remplacé. Réessayez d’ouvrir le compte.',
  app_updates: 'Mises à jour de l’application',
  retry_opening_account: 'Réessayer',
  reset_account_storage: 'Réinitialiser le stockage',
  reset_account_storage_confirm:
    'La réinitialisation effacera les données de compte local illisibles. Vous pourrez ensuite restaurer votre compte depuis vos clés de secours. Continuer ?',
  a_saved_account_attempt_is_pending_it:
    'Une tentative de création enregistrée est en attente. Le compte ne sera actif qu’après avoir choisi Activer le compte.',
  account_found: 'Confirmer l’identité',
  activate_account: 'Activer',
  pending_identity_address:
    'L’activation ouvre le compte ayant cette adresse d’identité. Son profil publié sera chargé séparément :',
  pending_username: 'Identifiant',
  pending_profile_loading: 'Vérification du profil publié…',
  pending_profile_unreachable:
    'Le profil publié n’a pas pu être vérifié. Vérifiez la connexion au relais et réessayez. Vous pouvez toujours confirmer l’adresse d’identité.',
  pending_profile_unverified:
    'Le profil reçu n’a pas pu être vérifié pour cette identité. Vérifiez l’adresse avant de l’activer.',
  pending_identity_stop_if_unexpected:
    'Si vous restaurez un compte et que ce n’est pas l’adresse attendue, arrêtez : n’activez pas. Annulez plutôt la tentative.',
  the_attempt_is_incomplete_or_awaiting_cleanup:
    'La tentative est incomplète ou en attente de nettoyage. Annulez-la explicitement avant de créer un autre compte.',
  cancel_pending_attempt: 'Annuler',
  create_a_frank_account_backup_or_restore:
    'Créez un compte Frank, restaurez-le depuis vos codes de secours ou associez un appareil existant. Aucun fonds n’est nécessaire pour commencer.',
  an_existing_legacy_account_is_quarantined_its:
    'Un ancien compte est en quarantaine. Ses données enregistrées restent intactes et ne sont pas ouvertes comme compte courant.',
  changing_accounts_replaces_the_active_local_account:
    'Changer de compte remplace le compte local actif après confirmation des sauvegardes. Conservez votre sauvegarde existante.',
  i_understand_this_changes_the_active_local:
    'Je comprends que cela change l’identité locale active et ne transfère ni fonds ni historique.',
  new_account: 'Créer un nouveau compte',
  restore_account: 'Restaurer un compte',
  legacy_recovery_migration: 'Récupération',
  return_to_wallet: 'Retour',
  this_identifies_your_old_account_locally_you:
    'Entrez la phrase BIP39 enregistrée pour votre compte Frank. Vérifiez son adresse avant l’activation. Votre profil existant sera chargé après la récupération.',
  legacy_bip39_recovery_phrase:
    'Phrase de récupération BIP39 de l’ancien compte',
  identify_legacy_account_locally: 'Restaurer un compte BIP39',
  old_account: 'Ancien compte :',
  the_new_identity_is_different_no_funds:
    '. La nouvelle identité est différente ; aucun fonds, historique ou clé distante n’est migré.',
  choose_how_many_shares_you_must_retain:
    'Choisissez combien de parts conserver. La perte d’un trop grand nombre de parts entraîne la perte définitive de l’accès. Conservez-les dans des lieux sûrs distincts ; toute personne possédant le seuil requis peut récupérer le compte.',
  generate_frank_account_backups: 'Générer les sauvegardes',
  frank_account_backup: 'Sauvegarde du compte Frank',
  save_each_share_before_moving_on_exactly:
    '. Enregistrez chaque part avant de continuer. Exactement',
  consistent_shares_are_required_to_confirm:
    'parts cohérentes sont nécessaires à la confirmation.',
  frank_account_backup_share: 'Part de sauvegarde du compte Frank',
  copy_this_share: 'Copier cette part',
  save_two_independent_copies_of_this_public:
    'Enregistrez deux copies indépendantes de ce descripteur public avec vos documents de récupération. Il permet de comparer le compte récupéré, mais ne prouve pas à lui seul sa propriété. Utilisez votre copie indépendante lors de la restauration.',
  public_frankdesc_descriptor: 'Descripteur public frankdesc',
  copy_public_descriptor: 'Copier le descripteur public',
  i_saved_two_independent_copies_of_the:
    'J’ai enregistré deux copies indépendantes du descripteur public.',
  confirm_my_saved_backups: 'Confirmer mes sauvegardes',
  enter_the_public_frankdesc_descriptor_from_an:
    'Saisissez d’abord le descripteur public frankdesc depuis une copie enregistrée indépendante. Ces métadonnées servent à comparer le compte, sans constituer une preuve autonome. N’utilisez jamais un descripteur déduit des parts soumises.',
  independently_saved_frankdesc_descriptor:
    'Descripteur frankdesc enregistré indépendamment',
  pin_expected_account: 'Fixer le compte attendu',
  re_enter_exactly: 'Saisissez à nouveau exactement',
  saved_frank_account_backup_shares_we_reconstruct:
    'parts de sauvegarde enregistrées du compte Frank. Le compte complet est reconstruit et comparé avant sa préparation.',
  enter_at_least_the_threshold_number_of_shares:
    'Saisissez au moins le nombre seuil indiqué sur votre sauvegarde, une part par ligne. Des parts supplémentaires de la même sauvegarde permettent à l’application de détecter une part erronée et de vous dire laquelle.',
  share_report_title: 'Ce que l’application a trouvé dans les parts saisies :',
  share_report_supports: 'Part {n} (index {index}) : utilisée.',
  share_report_inconsistent:
    'Part {n} (index {index}) : n’appartient pas à cette sauvegarde. Elle est erronée ou endommagée.',
  share_report_different_set:
    'Part {n} (jeu {identifier}) : provient d’un autre jeu de sauvegarde.',
  share_report_duplicate: 'Part {n} : saisie plusieurs fois.',
  share_report_invalid:
    'Part {n} : illisible. Vérifiez qu’elle ne contient pas de faute de frappe.',
  restore_choose_explained:
    'Ces parts contiennent les sauvegardes complètes de plusieurs comptes. Frank ne choisira pas à votre place. Si vous ne vous y attendiez pas, quelqu’un vous a peut-être remis des parts d’un compte qu’il contrôle. Ne restaurez que l’adresse que vous reconnaissez.',
  restore_choose_identity: 'Compte ayant cette adresse d’identité :',
  restore_choose_shares: 'Construit à partir des parts {shares}.',
  restore_choose_pick: 'Restaurer ce compte',
  expected_account: 'Compte attendu :',
  insufficient_share_set:
    'Sauvegarde {identifier} : {available} parts distinctes disponibles ; {required} requises.',
  saved_codex32_shares_one_per_line:
    'Parts de récupération enregistrées, une par ligne',
  display_name: 'Nom affiché',
  display_name_required:
    'Obligatoire. C’est le nom que verront les personnes à qui vous écrivez ; vous pourrez le modifier plus tard dans votre profil.',
  verify_backups_and_stage_account:
    'Vérifier les sauvegardes et préparer le compte',
  cancel_and_start_again: 'Annuler',
  browser_preview_encrypted_local_storage_does_not:
    'Conservez des sauvegardes indépendantes de vos codes de secours. Effacer les données du navigateur peut supprimer l’accès local.',
  messaging_is_unavailable_for_typed_accounts_in:
    'La messagerie est indisponible pour les comptes typés dans cet aperçu.',
  main_wallet: 'Portefeuille principal',
  frank_account_recovery: 'Récupération du compte Frank',
  public_recovery_descriptor: 'Descripteur public de récupération',
  fingerprint: 'Empreinte :',
  create_or_restore_account: 'Créer ou restaurer un compte',
  browser_storage: 'Stockage du navigateur',
  browser_persistence_reduces_automatic_eviction_it_is:
    'La persistance du navigateur réduit l’effacement automatique. Ce n’est ni une sauvegarde ni une protection contre le code malveillant ou le vol du profil du navigateur.',
  request_persistent_storage: 'Demander le stockage persistant',
  keep_independent_account_backup:
    'Conservez une sauvegarde indépendante de votre compte. La protection du stockage du navigateur ne remplace pas une sauvegarde.',
  import_bip39_seed: 'Importer la graine BIP39',
  not_backed_up_tooltip:
    "Vous n'avez pas encore sauvegardé votre portefeuille ou identité. Appuyez pour sauvegarder maintenant.",
  backup_account_codex32: 'Sauvegarder le compte',
  threshold_of_total: '{threshold} sur {count}',
  codex32_threshold_explainer:
    'Notez chaque code de secours. N’importe quels {threshold} de ces {count} codes de secours restaurent votre portefeuille et votre compte.',
  codex32_backup_sets_do_not_mix:
    'Ceci est un nouveau jeu de codes de secours. Les codes de jeux différents, y compris ceux d’un jeu créé auparavant sur cette page, ne peuvent pas être combinés. Changer le schéma ou rouvrir cette page crée un jeu différent : terminez d’abord de noter celui-ci.',
  cancel_scheme: 'Annuler',
  recovery_shares_privacy:
    'Quiconque voit ces codes de secours peut s’emparer de ce compte. Assurez-vous que personne d’autre ne voit votre écran.',
  codex32_backup_unavailable_for_account:
    'Le secret d’origine nécessaire pour créer des codes de secours est indisponible sur cet appareil. Votre sauvegarde existante reste valide.',
  historical_share_keep_both_lines:
    'Conservez les lignes Graine et Vérification ensemble comme un seul code de secours papier. Saisissez les deux lignes ensemble lors de la restauration.',
  backup_seed_line: 'Graine',
  backup_check_line: 'Vérification',
  configure_scheme: 'Configurer les codes de secours',
  custom_threshold_shares: 'Paramètres personnalisés des codes de secours',
  threshold: 'Codes requis',
  total_shares: 'Nombre total de codes',
  apply: 'Appliquer',
  generating_codex32_backup_shares: 'Génération des codes de secours…',
  share: 'Code de secours',
  copy_share: 'Copier',
  verify_shards_title: 'Vérifier les codes de secours',
  verify_shards_explainer:
    'Testez vos codes de secours enregistrés en saisissant au moins le nombre requis pour vérifier qu’ils restaurent votre compte.',
  verify_shards_button: 'Vérifier les codes de secours',
  verify_shards_clear: 'Effacer',
  verify_shards_success:
    'Codes de secours vérifiés avec succès ! Votre sauvegarde est valide.',
  advanced_details: 'Détails avancés',
  advanced_options: 'Options avancées',
  relay_server: 'Serveur relais',
  relay_server_url: 'URL du serveur relais',
  relay_server_url_hint:
    'Serveur relais principal pour votre boîte aux lettres chiffrée et profil',
  reset_to_default_relay: 'Réinitialiser au relais par défaut',
  invalid_relay_url: 'Veuillez saisir une URL HTTP ou HTTPS valide',
  relay_discovered:
    'Serveur relais principal existant découvert : {url}. Configuré automatiquement.',
  frank_is_open_in_another_tab: 'Frank est ouvert dans un autre onglet',
  multi_tab_notice:
    'Votre compte est toujours enregistré sur cet appareil. Frank est actif dans un autre onglet ou une autre fenêtre. Pour protéger votre portefeuille, un seul peut utiliser le compte à la fois. Choisissez « Utiliser Frank ici » pour continuer ici et mettre l’autre onglet en pause.',
  use_frank_here: 'Utiliser Frank ici',
  switch_to_open_tab: 'Retrouver l’onglet Frank ouvert',
  find_tab_waiting: 'Recherche de votre onglet Frank ouvert…',
  find_tab_focused:
    'Votre onglet Frank ouvert a répondu. S’il ne s’affiche pas, sélectionnez-le dans votre navigateur.',
  find_tab_notified:
    'Une notification a été envoyée depuis votre onglet Frank ouvert. Cliquez dessus pour y revenir. Si elle ne s’affiche pas, sélectionnez l’onglet dans votre navigateur.',
  find_tab_manual:
    'Votre onglet Frank ouvert a répondu, mais le navigateur n’a pas pu l’afficher automatiquement.',
  find_tab_unavailable:
    'Votre onglet Frank ouvert n’a pas répondu. Il est peut-être suspendu par votre navigateur.',
  find_tab_idle:
    'Retrouvez votre onglet Frank ouvert ou choisissez « Utiliser Frank ici ».',
  find_tab_notification_title: 'Votre onglet Frank ouvert',
  find_tab_notification_body:
    'Cliquez sur cette notification pour revenir à l’onglet Frank qui utilise votre compte.',
  manual_tab_switch_hint:
    'Sélectionnez l’onglet Frank dans la barre d’onglets ou la vue d’ensemble du navigateur. Si vous ne le trouvez pas, choisissez « Utiliser Frank ici » pour déplacer votre compte vers cet onglet.',
  tab_yielded_notice:
    'Frank est actif dans un autre onglet ou une autre fenêtre.',
}
