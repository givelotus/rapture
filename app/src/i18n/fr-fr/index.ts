// This is just an example,
// so you can safely delete all default props below

import { applyBrandToLocaleMessages } from '../../config/brand'
import { fr as cashWebSignIn } from '../cashweb-sign-in'
import { fr as accountRecovery } from '../account-recovery'

export const rawFrFR = {
  cashWebSignIn,
  dappRecovery: {
    pending: 'Une transaction dApp précédente doit encore être récupérée :',
    retry: 'Réessayer',
  },
  negotiationRecovery: {
    'restoring': 'Restauration des échanges',
    'scanning': 'Vérification des échanges',
    'ready': 'Historique des échanges restauré',
    'unsupported': 'Récupération des échanges indisponible sur ce réseau',
    'incomplete': 'Vérification des échanges incomplète',
    'capacity': 'Stockage des échanges plein',
    'storage-error': 'Impossible de restaurer les échanges',
  },

  qrScanner: {
    paymentHint:
      'Pour un paiement, scannez le code QR Recevoir du portefeuille. Un code QR de profil identifie un contact de messagerie et ne désigne pas une adresse de dépôt du portefeuille.',
    open: 'Scanner un code QR',
    title: 'Scanner une adresse',
    network: 'Réseau : {network}',
    addressOnly:
      'Scannez une adresse brute de ce réseau. Vérifiez-la avant de confirmer. Les liens de paiement ne sont pas pris en charge.',
    starting: 'Démarrage de la caméra…',
    scanning: 'Pointez la caméra vers le code QR.',
    invalid:
      'Ce code QR ne contient pas une adresse prise en charge sur ce réseau.',
    denied:
      'Accès à la caméra refusé. Autorisez-le ou saisissez l’adresse manuellement.',
    unavailable:
      'Caméra indisponible. Utilisez HTTPS et un navigateur compatible ou saisissez l’adresse manuellement.',
    retry: 'Réessayer',
    manual: 'Saisir manuellement',
  },
  notificationPermission: {
    title: 'Notifications',
    default: 'Les notifications du navigateur ne sont pas activées.',
    granted: 'Les notifications du navigateur sont activées.',
    denied:
      'Les notifications sont bloquées. Autorisez-les dans les paramètres du site de votre navigateur, puis revenez dans Frank.',
    unsupported:
      'Ce navigateur ne prend pas en charge les notifications de bureau.',
    enable: 'Activer les notifications',
    notNow: 'Plus tard',
    offer: 'Soyez averti de l’arrivée des messages',
    offerHint:
      'Activez les notifications maintenant ou plus tard dans Paramètres → Notifications.',
    contactHint:
      'La préférence de notification de chaque contact est distincte de cette autorisation du navigateur.',
    failed:
      'Impossible d’activer les notifications. Vérifiez les paramètres du site dans votre navigateur.',
  },
  startupFailure: {
    title: 'Impossible de charger les données enregistrées',
    message:
      'Le démarrage a été interrompu. Vos données enregistrées n’ont pas été réinitialisées.',
    loading: 'Chargement des données enregistrées',
  },
  tempoPayment: {
    interrupted:
      'Un paiement Tempo doit être vérifié. Revenez au compte qui l’a commencé et consultez l’activité des paiements. Reprenez ce même paiement si nécessaire ; n’en créez pas un autre.',
    dismiss: 'Fermer',
  },
  accountRecovery,
  forum: {
    pullToRefresh: 'Tirez vers le bas pour actualiser',
    releaseToRefresh: 'Relâchez pour actualiser',
    refreshing: 'Actualisation…',
    refreshed: 'Actualisé',
    refreshFailed: 'Actualisation impossible',

    postsLabel: 'messages',
    noPosts: 'Aucun message pour le moment.',
    previousTestnet:
      'Vous consultez le forum de l’ancien réseau de test Lotus. Les publications et les votes y sont suspendus.',
    outageTitle: 'Forum indisponible',
    outageDescription:
      'Impossible de se connecter au relais du forum. Veuillez vérifier votre connexion ou réessayer.',
    outageBanner:
      'Le relais du forum est actuellement inaccessible. Affichage des messages enregistrés.',
    degradedTitle: 'Connexion dégradée',
    degradedBanner: 'Certains sujets du forum n’ont pas pu être mis à jour.',
    retry: 'Réessayer',
    loginSignUp: 'Connexion / Inscription',
    thread: 'Fil de discussion',
    newPost: 'Nouvelle publication',
    allTopics: 'Tous les sujets',
    filteredBy: 'Filtré par sujet',
    clearTopicFilter: 'Effacer le filtre',
    percentileFilter: 'Filtre par percentile',
    allPosts: 'Tous les messages',
    voteFilter: 'Filtre par votes',
    topPercent: 'Top {percent} %',
    minVoteWeight: 'au moins {amount} {unit}',
    hiddenCount: '{count} masqué(s)',
    clearVoteFilter: 'Tout afficher',
    replyTo: 'Réponse à {parent}',
    offering: 'Offrande',
    topic: 'Sujet',
    noResults: 'Aucun résultat',
    postTitle: 'Titre de la publication',
    url: 'URL',
    invalidUrl: 'URL invalide',
    message: 'Message',
    messagePreview: 'Aperçu du message',
    back: 'Retour',
    post: 'Publier',
    replyingTo: 'En réponse à :',
    invalidAmount: 'Montant invalide',
    topicInvalidChars:
      'Seuls les chiffres, lettres minuscules, points et tirets sont autorisés',
    topicEmptySegment: 'Les segments de sujet ne peuvent pas être vides',
    editor: {
      toolbar: 'Outils de mise en forme',
      bold: 'Gras',
      italic: 'Italique',
      heading: 'Titre',
      quote: 'Citation',
      code: 'Code',
      bullet: 'Liste à puces',
      link: 'Lien',
      attachImage: 'Attacher une image',
      imageProcessing: 'Traitement de l’image…',
      imageTooLarge:
        'L’image est trop volumineuse pour le message (doit être inférieure à 120 Kio après compression)',
      imageError: 'Échec du traitement de la pièce jointe',
      invalidImageType:
        'Veuillez sélectionner un fichier image valide (PNG, JPEG, WebP, GIF)',
      removeAttachment: 'Supprimer la pièce jointe',
    },
  },
  agree: "D'accord",
  chat: {
    groupRecipientNoticeSelf:
      'Les messages envoyés ici sont des notes pour vous-même. Les autres personnes qui ont écrit ici ne les reçoivent pas.',
    groupRecipientNotice:
      'Vos messages ici sont envoyés uniquement à {name}, et non à tous les participants de cette conversation.',
    sendMessage: 'Envoyer le message',
    stampPreparationChecking: 'Vérification des comptes de timbre privés…',
    stampPreparationFunding:
      'Préparation des comptes de timbre privés ({completed}/{total} transactions on-chain ; jusqu’à {feeReserve} {unit} de réserve de frais chacune)…',
    stampPreparationReady: 'Comptes de timbre privés prêts ; envoi du message…',
    stampPreparationWaiting:
      'En attente de la confirmation du paiement précédent…',
    stampPreparationWaitingBlocks:
      'En attente de la confirmation du paiement précédent (encore {blocks} blocs)…',
    groupPaymentsUnsupported:
      'Les paiements ne peuvent pas être envoyés dans une conversation de groupe. Rien n’a été envoyé.',
    sendContextChanged:
      'Le compte, la chaîne ou la conversation a changé. Vérifiez à nouveau cette action.',
    zeroBalanceFreeStampHint:
      'Votre solde est vide : ce message est envoyé sans timbre. Il sera tout de même remis aux personnes que vous connaissez.',
    receiveFundsAction: 'Recevoir',
    insufficientFundsActionable:
      'Pas assez de {unit} pour couvrir ce timbre et les frais réseau. Ajoutez des fonds dans Recevoir ou réduisez le montant du timbre.',
    pinnedMessageLabel: 'Message épinglé',
    pinnedMessagesCount: 'Message épinglé ({index}/{total})',
    nextPinnedMessage: 'Message épinglé suivant',
    unpinMessage: 'Désépingler le message',
    collapsePinnedBanner: 'Masquer la bannière épinglée',
    expandPinnedBanner: 'Afficher le message épinglé',
    chainUnreachable:
      'Le réseau est injoignable. Les messages payants sont mis en file et partiront à son retour.',
    donationMessage:
      "Merci de participer à notre vision du futur des communications. Merci de considérer contribuer en envoyant une donation en BCH à l'adresse suivante : bitcoincash:qq7vt04md0pt6fk5szhcx4cgsfuzmppy5u4hxshr4a",
  },
  stampPreparation: {
    refreshStatus: 'Actualiser le statut',
    posting: 'Publication en cours…',
    voting: 'Vote en cours…',
    sendingVote: 'Envoi du vote…',
    postCreated: 'Message publié dans {topic} !',
    replyParentLoading: 'Chargement du message auquel vous répondez…',
    replyParentUnavailable:
      'Le message auquel vous répondez n’a pas pu être chargé. Vous pouvez réessayer.',
    retryReplyParent: 'Réessayer',
    postedRefreshFailed:
      'Votre message a été publié, mais l’actualisation a échoué. Rechargez pour le voir. Ne le publiez pas à nouveau.',
    postOutcomeUnknown:
      'Votre message a peut-être été publié. Rechargez pour le vérifier. Ne le publiez pas à nouveau.',
    postStatusCheckFailed:
      'Impossible de vérifier si votre message a été publié. Réessayez.',
    votedRefreshFailed:
      'Votre vote a été envoyé, mais l’actualisation a échoué. Rechargez pour le voir. Ne votez pas à nouveau.',
    voteOutcomeUnknown:
      'Votre vote n’a pas été confirmé. Votre portefeuille le garde en attente et il peut encore compter. Rechargez plus tard pour vérifier. Ne votez pas à nouveau.',
    forumNotCounted:
      'Ceci n’a pas été compté : son paiement n’est pas arrivé sur la chaîne. Vérifiez votre solde avant de recommencer.',
    voteSlow:
      'Vote toujours en cours. Le réseau est lent ; votre vote est conservé et sera envoyé.',
    postSlow:
      'Publication toujours en cours. Le réseau est lent ; votre publication est conservée et sera envoyée.',
    failedNoFunds:
      'Fonds insuffisants pour payer. C’est conservé et sera envoyé quand des fonds arriveront.',
    failedPostNotOnRelay:
      'Le relais n’a pas encore cette publication. Votre vote est conservé et sera renvoyé.',
    failedRelayRefused: 'Le relais l’a refusé. C’est conservé et sera renvoyé.',
    failedNetwork: 'Le réseau est injoignable. C’est conservé et sera renvoyé.',
    failedUnknown:
      'Ce n’est pas encore passé. C’est conservé et sera renvoyé ; ne l’envoyez pas deux fois.',
  },
  chatLayout: {
    invalidSubject:
      'Utilisez un sujet de 512 octets UTF-8 maximum sans caractères de contrôle.',
    participantCountOne: '1 personne',
    participantCount: '{count} personnes',
    editSubject: 'Modifier le sujet',
    subject: 'Sujet',
    saveSubject: 'Enregistrer',
    cancelSubject: 'Annuler',
    info: 'Infos',
    infoTitle: 'Infos',
    mute: 'Muet',
    unmute: 'Réactiver le son',
    selectMessages: 'Supprimer des messages',
    selectMessagesTitle: 'Supprimer des messages',
  },
  chatInput: {
    insufficientBalanceForStamp:
      'Solde insuffisant en {unit} : {need} {unit} requis, {have} {unit} disponibles',
    emailConversationUnavailable:
      'La conversation e-mail sélectionnée n’est plus disponible',
    emailGatewayUnavailableToSend:
      'La passerelle e-mail de ce relais est indisponible ou a changé. Vérifiez son adresse dans les paramètres avant d’envoyer.',
    emailSendInsufficientFunds:
      'Solde insuffisant en {unit} pour couvrir les frais du timbre',
    emailSendStampBelowFee:
      'Le montant du timbre est inférieur aux frais minimaux du relais',
    groupWritePrice: 'Chaque message dans ce groupe brûle {price}.',
    giveLotusSecretly: 'Donner des Lotus secrètement',
    sendStealth: 'Envoi furtif',
    offerSwap: 'Proposer un échange atomique',
    attachImage: 'Attacher une image',
    attachFile: 'Joindre un fichier',
    removeAttachment: 'Retirer {name}',
    imageRefused: '{name} ne peut pas être envoyée : {reason}.',
    brokenCharacterReplaced:
      'Un caractère invalide de votre message a été remplacé par �.',
    messageTooLarge:
      'Ce message est trop volumineux pour être envoyé : un message contient au plus {limit}, et celui-ci fait {size}. Retirez une image ou raccourcissez le texte.',
    blackjackChallenge: 'Défi de blackjack',
    diceChallenge: 'Défi de Satoshi Dice',
    rpsChallenge: 'Défi Pierre-Feuille-Ciseaux',
    mentalPokerChallenge: 'Défi de Poker Heads-Up',
    writeArticle: 'Écrire un article Markdown',
    createInvoice: 'Envoyer une facture native',
    voiceVideoCall: 'Appel vocal / vidéo',
    phoneCall: 'Appel téléphonique',
    gamesSubmenu: 'Jeux',
    moreActionsSubmenu: 'Paiements et docs',
    placeHolder: 'Écrire un message...',
    editingLabel: 'Modification du message',
    cancelEdit: 'Annuler la modification',
    saveEdit: 'Enregistrer la modification',
    recordVoiceNote: 'Enregistrer un message vocal',
    cancelVoiceNote: 'Annuler l’enregistrement vocal',
    sendVoiceNote: 'Envoyer le message vocal',
    voiceNoteRecording: 'Enregistrement…',
    voiceNoteUnsupported:
      'L’enregistrement vocal n’est pas pris en charge par ce navigateur.',
    voiceNotePermissionDenied: 'L’accès au microphone a été refusé.',
    mentionListAria: 'Mentionner un membre',
    voiceNoteTooLarge: 'Le message vocal a atteint la taille limite.',
    emojiPickerTitle: 'Choisir un emoji',
    stampPrice: 'Prix du timbre',
    stampPayment: 'Paiement du timbre',
    stampQuickSelection:
      'Sélection rapide : gratuit, fractions ou multiples du montant par défaut',
    stampMultiplierValue: '{multiplier}× par défaut ({amount})',
    defaultStamp: 'Par défaut : {amount}',
    stampBelowMinimum:
      'Ce montant est inférieur au minimum actuel de {amount} {unit}. Choisissez un autre montant ou un message gratuit.',
    stampQuoteUnavailable: 'Timbre par défaut indisponible',
    fixedStampFallback:
      'Montant temporaire : {amount} {unit}, calculé à partir d’un montant de base fixe et du minimum lié aux frais actuels. Le taux AVU est indisponible.',
    stampQuoteUnavailableReason:
      'Timbre par défaut indisponible : {reason}. Choisissez un montant explicite ou un message gratuit.',
    stampQuoteReasons: {
      'messaging-pending': 'connexion du compte en cours',
      'missing-rate': 'taux de conversion absent',
      'stale-rate': 'taux de conversion périmé',
      'missing-fee': 'estimation des frais indisponible',
      'unsupported': 'messagerie non prise en charge',
    },
    resetToDefault: 'Revenir au montant par défaut',
    stampReset: 'Par défaut',
    stampFree: 'Gratuit',
    stampMakeFree: 'Rendre gratuit',
    stampChipFree: 'Sans timbre : ce message est gratuit',
    stampChip: 'Timbre : {amount}',
    stampChipMultiple: 'Timbre : {amount}, {multiplier}× le montant par défaut',
    stampChipAvu: 'Vaut {value} (1 AVU = 1 kWh)',
    stampWhat:
      'Un timbre est un petit paiement envoyé avec votre message à la personne à qui vous écrivez. Il paie son attention.',
    stampWhy:
      'Chaque message porte le timbre par défaut, sauf si vous choisissez un autre montant pour cette conversation. Saisissez 0 pour envoyer des messages gratuits.',
    stampSuggestedMode: 'Timbre suggéré pour cette conversation',
    stampOverriddenMode: 'Modifié pour ce message uniquement',
    stampPeerLastPaid: 'Dernier timbre reçu : {amount}',
    stampSuggestedIncreaseNotice:
      'Supérieur à votre timbre précédent pour ce contact',
  },
  digitalGoods: {
    catalog: 'Catalogue',
    buy: 'Acheter',
    confirmPrompt: 'Payer {price} à {name} ({address}) pour « {item} » ?',
    confirmBuy: 'Confirmer et payer {price}',
    cancel: 'Annuler',
    confirmGroupLabel: 'Confirmer l’achat de {item}',
    priceUnavailable: 'prix indisponible',
    hiddenOne: '{count} autre article non affiché',
    hiddenMany: '{count} autres articles non affichés',
    requested: 'Demandé : {itemId}',
    fulfilled: 'Voici votre achat ({itemId}) :',
  },
  chatImage: {
    downloadAttachment: 'Télécharger la pièce jointe',
    onePhoto: '📷 Photo',
    manyPhotos: '📷 {count} photos',
    notShown: 'Image non affichée ({reason})',
    reasonNotAnImage: "ce n'est pas une image",
    reasonTooLarge: 'trop volumineuse',
    reasonNotInline: 'pas une image intégrée',
    reasonUnreadableHeader: "en-tête d'image illisible",
    reasonEmpty: 'image vide',
    reasonDimensionsTooLarge: 'dimensions trop grandes',
    externalLabel: 'Image externe',
    externalWarning:
      "Charger cette image permet à l'expéditeur de voir que vous avez ouvert le message, ainsi que votre adresse IP. Cliquez pour la charger.",
  },
  raffle: {
    enter: 'Participer',
    confirmGroupLabel: 'Confirmer la participation à la tombola',
    confirmPrompt: 'Payer {amount} pour participer ?',
    confirm: 'Confirmer',
    cancel: 'Annuler',
    insufficient:
      'C’est plus que ce que vous pouvez dépenser maintenant ({balance}).',
    balanceUnknown: 'Votre solde n’est pas encore connu.',
    leave: 'Quitter',
    leaveAriaLabel: 'Quitter la manche de tombola {raffleId}',
    leftAction: 'A quitté la tombola',
    leftStatus:
      'Tombola quittée : {count}/{max} inscrits. Votre participation a été remboursée.',
  },
  tableBuyIn: {
    join: 'S’asseoir à la table (bloque {amount})',
    sendJoin: 'Renvoyer la demande de place',
    checkAgain: 'Vérifier à nouveau le blocage de la mise',
    refund: 'Me rembourser la mise',
    startGame: 'Commencer la partie',
    viewTransaction: 'Voir la transaction',
    lockOpen:
      'Votre mise de {amount} est bloquée sur la chaîne. Si la table ne paie pas, remboursez-la à partir du {deadline}.',
    lockRefunded: 'Votre mise à cette table a été remboursée.',
    lockPaidOut: 'Votre mise à cette table a été versée par la table.',
    checking: 'Vérification de votre mise…',
    funding:
      'Transfert de {amount} vers votre compte principal pour la mise et ses frais…',
    fundingEarlier:
      'En attente de l’inclusion du transfert précédent vers votre compte principal…',
    locking: 'Blocage de votre mise sur la chaîne…',
    lockSent: 'Blocage de la mise envoyé. En attente de son inclusion…',
    joining: 'Mise bloquée. Envoi de votre demande de place…',
    refundSent: 'Remboursement envoyé. En attente de son inclusion…',
    pending:
      'Votre transaction n’est pas encore dans un bloc. Elle peut encore aboutir ; vérifier à nouveau ne bloque jamais deux fois.',
    joinFailed:
      'Votre mise est bloquée, mais la demande de place n’a pas été envoyée. Renvoyez-la, ou remboursez la mise après son échéance.',
    joinSent:
      'Demande de place envoyée. La réponse de la table dit si vous êtes assis.',
    errors: {
      'insufficient-funds':
        'Pas assez dans votre portefeuille pour la mise et ses frais de réseau.',
      'lock-reverted':
        'Le blocage de la mise n’a pas abouti sur la chaîne. Rien n’a été bloqué ; vous pouvez réessayer.',
      'lock-closed': 'Votre mise à cette table est déjà clôturée.',
      'refund-reverted': 'Le remboursement a échoué sur la chaîne. Réessayez.',
      'unavailable':
        'Les mises de table ne sont pas disponibles sur ce réseau.',
      'other': 'Cela n’a pas fonctionné. Réessayez.',
    },
  },
  gameFairness: {
    offerNetworkUnavailable:
      'Demandez une nouvelle offre pour payer avec votre portefeuille actuel.',
    diceRejected: 'Aucun lancer n’a été effectué.',
    diceRejectionReasons: {
      'roll-not-offered': 'Ce lancer n’a pas été proposé.',
      'commitment-mismatch':
        'L’engagement ne correspond pas au lancer proposé.',
      'invalid-client-seed': 'La valeur aléatoire du joueur est invalide.',
      'invalid-target': 'La cible du lancer est invalide.',
      'invalid-wager': 'La mise est invalide.',
      'below-minimum': 'La mise est inférieure au minimum.',
      'payout-limit': 'Le gain possible dépasse la limite de la table.',
      'payment-not-confirmed': 'Le paiement de la mise n’a pas été confirmé.',
    },
    dicePractice: 'Entraînement',
    stakeMinimum: 'Minimum : {amount}.',
    stakeBelowMinimum:
      'Cette mise est inférieure à la mise minimale de {amount}. Misez au moins {amount}, ou jouez gratuitement.',
    diceAboveTableLimit:
      'Un gain paierait {payout}, plus que la limite de {limit} par lancer de cette table : le bot refuserait la mise. Baissez la mise ou choisissez une cible plus haute.',
    dicePracticeDescription:
      'Mise nulle, aucun gain. L’entraînement utilise les mêmes règles de tirage sans miser de fonds.',
    dicePracticeRoll: 'Lancer d’entraînement',
    diceRoll: 'Lancer',

    moveNotSent:
      'Non envoyé. Utilisez Réessayer sur votre message ci-dessous, ou supprimez-le pour choisir à nouveau.',
    notVerified: 'NON VÉRIFIÉ.',
    diceVerified: 'Équité vérifiée.',
    diceHow: 'Comment cela a été vérifié',
    diceCommitment: 'Engagement (avant votre mise) : {value}',
    diceSecret: 'Secret (révélé) : {value}',
    diceSeed: 'Votre valeur aléatoire : {value}',
    diceRule:
      'SHA-256(secret) doit être égal à l’engagement ; le tirage correspond aux 16 premiers bits de HMAC-SHA256(secret, votre valeur).',
    rpsVerified: 'Équité vérifiée.',
    rpsVerifiedPeer:
      'Vérifié : le coup et le sel révélés par votre adversaire correspondent à l’engagement envoyé avant votre coup.',
    rpsVerifiedOwn:
      'Vérifié : le coup et le sel que vous avez révélés correspondent à l’engagement que vous avez envoyé avant le coup de votre adversaire.',
    payoutClaimed:
      'Gain : {amount}. Le bot indique que ce message le transporte ; ce n’est pas encore vérifié sur la chaîne.',
    payoutClaimedPeer:
      'Gain : {amount}. Votre adversaire indique que ce message le transporte ; ce n’est pas encore vérifié sur la chaîne.',
    payoutVerified:
      'Gain : {amount}. Vérifié sur la chaîne : il est arrivé dans votre portefeuille.',
    payoutMissing:
      'Gain : {amount}, mais ce message transportait {carried}. Vous n’avez pas été payé en totalité.',
    awaiting: 'En attente de la révélation du bot ({seconds} s).',
    awaitingPeer:
      'En attente de la révélation de votre adversaire ({seconds} s).',
    noAnswer:
      'Le bot n’a pas répondu après {seconds} s. Votre mise est chez le bot et rien n’a été révélé.',
    noAnswerPeer: 'Votre adversaire n’a pas répondu après {seconds} s.',
    diceOwnCommitted:
      'Vous vous êtes engagé sur un secret pour ce lancer. En attente du lancer de votre pair.',
    dicePeerBet: 'Le pair a misé {amount} sur un lancer inférieur à {target}.',
    diceDealerReveal: 'Révéler le lancer ({rolled})',
    diceDealerPay: 'Révéler et payer {amount} (lancer {rolled})',
    diceDealerRefund: 'Rembourser la mise ({amount})',
    rpsBotCommitted: 'Le bot a verrouillé son coup.',
    rpsPeerCommitted: 'Votre adversaire s’est engagé sur son coup.',
    rpsOwnCommitted:
      'Vous vous êtes engagé sur un coup caché. En attente du coup de votre pair.',
    rpsOwnCommittedStaked:
      'Vous vous êtes engagé sur un coup caché (mise : {amount}). En attente du coup de votre pair.',
    rpsOwnCommittedMove:
      'Votre coup caché : {move}. En attente du coup de votre pair.',
    rpsOwnCommittedMoveStaked:
      'Votre coup caché : {move} (mise : {amount}). En attente du coup de votre pair.',
    rpsFixedStake: 'Mise du défi : {amount}',
    rpsFixedStakeHint:
      'Votre mise équivalente ({amount}) est payée avec votre coup. Une victoire rapporte le double de la mise, une égalité la restitue.',
    rpsFixedStakeFree: 'Mise du défi : Gratuit',
    rpsFixedStakeFreeHint:
      'Manche gratuite : aucune mise n’est payée avec votre coup.',
    rpsPeerMove: 'Le pair a joué {move}.',
    rpsPeerMoveStaked: 'Le pair a joué {move} pour {amount}.',
    rpsDealerReveal: 'Révéler le coup ({move})',
    rpsDealerPay: 'Révéler ({move}) et payer {amount}',
    rpsYouLabel: 'Vous :',
    rpsBotLabel: 'Bot :',
    rpsOpponentLabel: 'Adversaire :',
    rpsChallengeTitle: 'Défi Pierre-Feuille-Ciseaux',
    rpsChallengeHint:
      'Choisissez votre coup caché et la mise. Son engagement SHA-256 est envoyé en premier ; votre coup est révélé après celui de votre pair.',
    rpsStakeLabel: 'Mise',
    rpsStakeFree: 'Gratuit',
    rpsInvalidStake: 'Saisissez la mise sous forme de nombre.',
    rpsMoveRock: 'Pierre',
    rpsMovePaper: 'Feuille',
    rpsMoveScissors: 'Ciseaux',
    rpsSendChallenge: 'Envoyer le défi',
    rpsCancel: 'Annuler',
  },
  raffleDraw: {
    verified: "Le tirage correspond à l'engagement de la graine",
    failed: 'Échec de la vérification : {reason}',
    explainerToggle: 'Que montre ceci ?',
    explainerShows:
      "Montre : l'opérateur n'a pas changé la graine après s'y être engagé, et le gagnant découle des participants listés et de cette graine.",
    explainerNotShown:
      "Ne montre pas : que les participants listés sont de vrais paiements on-chain, ni qu'aucune participation n'a été écartée.",
    explainerCountUnverified:
      "Le tirage n'a pas annoncé sa taille : le nombre de participants n'est pas vérifié.",
  },
  persistentStorage: {
    tab: 'Stockage',
    heading: 'Stockage persistant\u00a0',
    granted: 'Accordé',
    notGranted: 'Non accordé',
    unsupported: 'Indisponible',
    unknown: 'Vérification…',
    explainGranted:
      'Votre navigateur a accepté de protéger les données enregistrées de Frank contre l’effacement automatique. Effacer les données du site peut toujours les supprimer. Conservez une sauvegarde indépendante du compte.',
    explainNotGranted:
      'Frank enregistre déjà les données sur cet appareil. Cette autorisation les protège contre l’effacement automatique ; elle n’ajoute pas d’espace disque. Sans elle, le navigateur peut supprimer les données enregistrées. Conservez une sauvegarde indépendante du compte.',
    explainUnsupported:
      'Ce navigateur ou ce contexte ne propose pas de protection contre l’effacement automatique. Frank peut toujours enregistrer les données, mais le navigateur peut les supprimer. Conservez une sauvegarde indépendante du compte.',
    request: 'Demander au navigateur de conserver mes données',
    confirmSeed: 'Confirmer ma phrase de récupération',
    seedConfirmed: 'Votre phrase de récupération est confirmée.',
    safariTip:
      'Safari sur Mac (macOS Sonoma 14 ou version ultérieure) : choisissez Fichier > Ajouter au Dock, ouvrez Frank depuis le Dock, puis redemandez la protection. Sur iPhone ou iPad, utilisez Partager > Sur l’écran d’accueil, puis ouvrez Frank depuis celui-ci. Le navigateur décide toujours d’accorder ou non la protection ; un favori seul ne la garantit pas.',
    grantedToast: 'Stockage persistant accordé par le navigateur.',
    declinedToast:
      'Le navigateur n’a pas accordé la protection contre l’effacement automatique. Vos données restent enregistrées. Consultez les conseils d’installation ci-dessous et réessayez ; la protection n’est pas garantie.',
  },
  blackjackP2p: {
    cancel: 'Annuler',
    challengeDealerReview: 'L’autre joueur choisit une mise dans cette limite.',
    challengeBetLimit: 'Limite de mise',
    challengeBeforeBet:
      'Ceci ouvre une main. Vérifiez et confirmez votre mise après acceptation du croupier.',
    preparingChallenge: 'Préparation du défi…',
    betSummary: 'Mise : {amount}',
    changeBet: 'Modifier',
    confirmBet: 'Miser {amount}',
    notDeliveredYet:
      'L’autre joueur n’a pas encore ce message : l’envoi est en cours.',
    notDelivered:
      'L’autre joueur n’a pas ce message : il n’a pas été envoyé. {reason}',
    retry: 'Renvoyer',
    notNext:
      'Ce coup de blackjack a déjà été envoyé ou n’est plus possible. Rien n’a été envoyé.',
    cardDealtN: 'Carte : {card}',
    playAgain: 'Rejouer',
    challengeTitle: 'Défier pour une main de blackjack',
    roleDealer: 'Je distribue',
    rolePlayer: 'Je joue, l’autre distribue',
    maxBet: 'Mise maximale',
    limitDealer:
      'Vous pouvez proposer jusqu’à {amount} : le donneur doit pouvoir payer un gain doublé (4× la mise) avec son propre solde.',
    limitPlayer:
      'Vous pouvez miser jusqu’à {amount} : ce que vous pouvez dépenser maintenant.',
    sendChallenge: 'Envoyer le défi',
    challengeRefused:
      'Ce défi dépasse ce que votre solde couvre. Rien n’a été envoyé.',
    balanceUnknown: 'Votre solde n’est pas encore chargé.',
    enterAmount: 'Saisissez un montant supérieur à zéro.',
    belowMinimumBet:
      'Une mise ne peut pas être inférieure à la plus petite mise de {amount}.',
    offerNetworkUnknown:
      'Demandez un nouveau défi pour jouer sur votre réseau actuel.',
    aboveOwnLimit:
      'C’est plus que ce que vous pouvez couvrir (au plus {amount}).',
    aboveMaxBet:
      'C’est au-dessus de la mise maximale de cette main ({amount}).',
    lineUnpricedChallenge: 'Défi de blackjack',
    lineUnpricedAccept: 'Défi de blackjack accepté',
    lineChallengeDealer:
      'Défi de blackjack : l’expéditeur distribue. Mise maximale {amount}.',
    lineChallengePlayer:
      'Défi de blackjack : l’expéditeur joue, vous distribuez. Mise maximale {amount}.',
    lineAccept: 'Défi accepté. Mise maximale {amount}.',
    lineChallengeDealerLimits:
      'Défi de blackjack : l’expéditeur distribue. Mises de {min} à {max}.',
    lineAcceptLimits: 'Défi accepté. Mises de {min} à {max}.',
    tableLimits: 'Cette table accepte les mises de {min} à {max}.',
    outsideTableLimits:
      'Cette table accepte les mises de {min} à {max}. Une mise en dehors serait rendue, pas jouée : rien n’est envoyé.',
    tableMaxBelowMinimum:
      'La mise la plus forte de cette table ({max}) est inférieure à la plus petite mise que ce réseau permet ({min}) : aucune mise n’y est possible.',
    supersededOffer:
      'Le croupier a fait une offre plus récente. Misez sur la plus récente : ses limites sont les limites actuelles.',
    line: {
      bet: 'Mise placée : le timbre de ce message est la mise.',
      deal: 'Cartes distribuées.',
      hit: 'Carte.',
      stand: 'Reste.',
      double: 'Double : le timbre de ce message est la seconde mise.',
      split: 'Séparation : le timbre de ce message est la seconde mise.',
      card: 'Carte distribuée.',
      reveal:
        'Main révélée : le timbre de ce message est le paiement, s’il y en a un.',
      refund: 'Remboursement : le timbre de ce message est l’argent rendu.',
    },
    playerHand: 'Joueur : {cards} ({total})',
    splitHand1: 'Main 1 : {cards} ({total})',
    splitHand2: 'Main 2 : {cards} ({total})',
    dealerHand: 'Donneur : {cards} ({total})',
    dealerShows: 'Le donneur montre : {card}',
    rowPlayer: 'Joueur',
    rowHand1: 'Main 1',
    rowHand2: 'Main 2',
    rowHand1Active: 'Main 1 (active)',
    rowHand2Active: 'Main 2 (active)',
    rowDealer: 'Donneur',
    rowCard: 'Carte',
    wager: 'En jeu : {amount}',
    accept: 'Accepter et distribuer',
    betAmountNoLimits: 'Votre mise',
    betAmount: 'Votre mise (de {min} à {max})',
    bet: 'Miser',
    hit: 'Carte',
    stand: 'Rester',
    double: 'Doubler (+{amount})',
    split: 'Séparer (+{amount})',
    payAndReveal: 'Payer {amount} et révéler',
    refund: 'Rembourser {amount}',
    refundBet: 'Rendre la mise ({amount}) au lieu de distribuer',
    waitAccept: 'En attente de l’acceptation de l’autre partie.',
    waitBet: 'En attente de la mise.',
    waitDealer: 'En attente du donneur.',
    waitPlayer: 'En attente du coup du joueur.',
    waitReveal: 'En attente de la révélation et du paiement du donneur.',
    dealing: 'Distribution…',
    verified:
      'Les cartes proviennent des engagements des deux joueurs, vérifiés sur cet appareil.',
    badReveal:
      'Le donneur a envoyé une révélation qui ne correspond pas à son engagement. La main n’est pas réglée.',
    noSeed:
      'Cet appareil ne détient pas la graine de cette main et ne peut donc pas distribuer. Vous pouvez rendre la mise.',
    noSeedPlayer:
      'Cet appareil ne détient pas votre graine pour cette main et ne peut donc pas jouer votre coup. Utilisez l’appareil sur lequel vous avez misé.',
    refundOwed: 'Le donneur vous doit un remboursement de {amount}.',
    refunded: 'Le donneur a rendu la mise ({amount}).',
    noPayout: 'Rien n’est payé.',
    paid: 'Le donneur a payé {amount}.',
    shortPaid: 'Le donneur devait {owed} mais a payé {paid}.',
    outcome: {
      player: {
        player_win: 'Vous gagnez.',
        dealer_win: 'Le donneur gagne.',
        push: 'Égalité : votre mise vous revient.',
        player_blackjack: 'Blackjack ! Vous gagnez 3:2.',
      },
      dealer: {
        player_win: 'Le joueur gagne.',
        dealer_win: 'Vous gagnez.',
        push: 'Égalité : la mise est rendue.',
        player_blackjack: 'Le joueur a un blackjack et gagne 3:2.',
      },
    },
  },
  a11y: {
    contactActions: 'Options du contact {name}',
    openNavigation: 'Ouvrir le menu de navigation',
    addContact: 'Ajouter un contact',
    deleteContact: 'Supprimer le contact {name}',
    sendMessage: 'Envoyer le message',
    voteUp: 'Voter pour',
    voteDown: 'Voter contre',
    forumRefresh: 'Actualiser le forum',
    newPost: 'Nouvelle publication',
    forumSettings: 'Paramètres du forum',
    chatMenu: 'Options de la conversation',
    closeInfo: 'Retour à la conversation',
    exitSelectMode: 'Quitter la suppression de messages',
    attachmentOptions: 'Options de pièce jointe',
    stampPayment: 'Paiement du timbre',
    messageActions: 'Afficher les actions du message',
    replyToMessage: 'Répondre au message',
    forwardMessage: 'Transférer le message',
    messageInfo: 'Infos du message',
    deleteMessage: 'Supprimer le message',
    resendMessage: 'Renvoyer le message',
    cancelReply: 'Annuler la réponse',
    scrollToLatest: 'Aller aux derniers messages',
    copyAddress: "Copier l'adresse",
    connectRelay: 'Se connecter au relais',
    previousAvatar: 'Avatar précédent',
    nextAvatar: 'Avatar suivant',
    openInExplorer: "Ouvrir la transaction dans l'explorateur de blocs",
    copyTxHash: 'Copier le hash de transaction',
    backToForum: 'Retour au forum',
    backToChats: 'Retour aux discussions',
    formatBold: 'Formater en gras',
    formatItalic: 'Formater en italique',
    formatHeading: 'Formater en titre',
    formatQuote: 'Formater en citation',
    formatCode: 'Formater en code',
    formatBullet: 'Formater en liste à puces',
    formatLink: 'Insérer un lien',
    attachPostImage: 'Attacher une image au message',
    formatting: 'Mise en forme',
    playVoiceNote: 'Lire le message vocal',
    pauseVoiceNote: 'Mettre en pause le message vocal',
    voiceNoteSpeed: 'Vitesse de lecture {speed}',
    voiceNoteSeek: 'Position dans le message vocal',
  },
  leftDrawer: {
    openFullPage: 'Ouvrir en pleine page',
    noForums: 'Aucun forum découvert pour le moment.',
    settings: 'Paramètres',
    chats: 'Messages directs',
    contacts: 'Contacts',
    forum: 'Forum',
    wallet: 'Portefeuille',
    dappBridge: 'Connexion dApp',
    messagesTab: 'Messages',
    qrTab: 'QR',
    railLabel: 'Sections de la barre latérale',
    chatsUnreadOne: 'Messages directs, {count} message non lu',
    chatsUnreadOther: 'Messages directs, {count} messages non lus',
    contactsUnreadOne: 'Contacts, {count} message non lu',
    contactsUnreadOther: 'Contacts, {count} messages non lus',
    loginSignUp: 'Connexion / Inscription',
    welcome: 'Présentation',
  },
  welcome: {
    title: 'Bienvenue sur Frank',
    tagline: "La liberté d'expression n'est pas gratuite.",
    subtitle:
      'Messagerie privée et résistante au spam économique sur {network}.',
    introText:
      'Frank combine des identités cryptographiques sans permission avec de véritables enjeux économiques. Les expéditeurs paient pour capter l’attention, les publications publiques brûlent de la valeur et la vie privée est préservée par des transactions furtives ambiantes.',
    createAccount: 'Créer un compte',
    restoreBackup: 'Restaurer une sauvegarde',
    pairDevice: 'Associer / Lier un appareil existant',
    pairWithPin: 'Copier le compte avec un code PIN',
    openExtensionTab: 'Ouvrir l’extension dans un onglet',
    createAccountSubtitle:
      'Générez une identité cryptographique locale en quelques secondes sans aucun identifiant personnel.',
    browseForum: 'Parcourir le forum',
    browseForumSubtitle:
      'Consultez les sujets publics et les discussions sans avoir besoin de compte.',
    readDocs: 'Lire la documentation',
    getBrowserExtension: 'Télécharger l’extension navigateur',
    howItWorks: 'Comment fonctionne Frank',
    pillarFreeSpeechTitle: "La liberté d'expression n'est pas gratuite",
    pillarFreeSpeechDesc:
      'Quand envoyer un message ne coûte rien, les robots s’imposent et les plateformes censurent. Frank remplace les gardiens par des règles économiques : les messages directs paient le destinataire et les sujets publics brûlent de la valeur.',
    pillarPrivacyTitle: 'Confidentialité ambiante et DKSAP',
    pillarPrivacyDesc:
      'Les paiements sont acheminés vers des adresses furtives éphémères. Les transactions se fondent dans le trafic ordinaire de gaz, créant une confidentialité collective sur la blockchain.',
    pillarIdentityTitle: 'Identité souveraine sans données personnelles',
    pillarIdentityDesc:
      'Aucun numéro de téléphone, code SMS ou courriel requis. Votre identité est une paire de clés secp256k1 générée localement sur votre appareil.',
    pillarRelayTitle: 'Relais de boîtes aux lettres fédérés',
    pillarRelayDesc:
      'Les relais acheminent et stockent des enveloppes chiffrées de bout en bout sans jamais accéder au texte en clair ni agir comme autorités centrales.',
  },
  docs: {
    title: 'Documentation',
    header: 'Documentation et protocole',
    openInTab: 'Ouvrir la documentation',
    externalDescription:
      'Les spécifications du protocole, les guides d’architecture et la documentation des SDK de Frank sont publiés sur le web.',
  },
  walletPanel: {
    title: 'Portefeuilles',
    mainWallet: 'Portefeuille principal',
    renameWallet: 'Renommer le portefeuille',
    walletName: 'Nom du portefeuille',
    saveName: 'Enregistrer',
    cancel: 'Annuler',
    resetDefault: 'Rétablir par défaut',
    testnet: 'Testnet',
    monad: 'Monad',
    monadTestnet: 'Monad Testnet',
    send: 'Envoyer des MON',
    receive: 'Recevoir des MON',
    sendMont: 'Envoyer des MONT',
    receiveMont: 'Recevoir des MONT',
    showSeed: 'Afficher la phrase de récupération',
    confirmSeed: 'Confirmer la phrase de récupération',
    balanceLoading: 'Chargement du solde…',
    balancePending: 'En attente',
    relayUnavailable: 'Indisponible via ce relais.',
    relayUnavailableGroup: 'Indisponibles via ce relais ({count})',
    balanceUnavailable: 'Solde indisponible.',
    balanceUnsupported: 'Le solde de ce réseau n’est pas encore affiché.',
    walletUnsupported:
      'Ce réseau n’est pas encore pris en charge. Aucune adresse n’est affichée, car l’application ne pourrait pas voir l’argent qui y serait envoyé.',
    notSupported: 'Non pris en charge',
    tokenBalancesLoading: 'Chargement des soldes de jetons…',
    tokenBalancesUnavailable: 'Soldes de jetons indisponibles.',
    tokenBalancesStale:
      'Soldes de jetons indisponibles. Affichage des derniers soldes connus.',
    balanceStale: '{balance} (dernière valeur connue)',
    unconfirmedIncomingNote: 'Inclut {amount} en attente de confirmation',
    failedLoadAddress: 'Impossible de dériver l’adresse du portefeuille',
    receiveDiscoveryUnavailable:
      'La prochaine adresse de réception inutilisée n’a pas pu être vérifiée via le relais. Réessayez lorsque la connexion est disponible.',
    receiveAddressUnavailable:
      'L’adresse de réception est indisponible pour ce compte et ce réseau. Réessayez de l’ouvrir.',
    retryAddress: 'Réessayer l’adresse',
    unableCopyAddress: 'Impossible de copier l’adresse du portefeuille',
    ecash: 'eCash',
    ecashTestnet: 'eCash Testnet',
    solana: 'Solana',
    solanaTestnet: 'Solana Testnet',
    tempo: 'Tempo',
    tempoTestnet: 'Tempo Moderato',
    ethereum: 'Ethereum',
    ethereumTestnet: 'Sepolia',
    hyperliquid: 'Hyperliquid',
    hyperliquidTestnet: 'Hyperliquid Testnet',
    bitcoin: 'Bitcoin',
    bitcoinTestnet: 'Bitcoin Testnet',
    bitcoincash: 'Bitcoin Cash',
    bitcoincashTestnet: 'Bitcoin Cash Chipnet',
    dogecoin: 'Dogecoin',
    dogecoinTestnet: 'Dogecoin Testnet',
    litecoin: 'Litecoin',
    litecoinTestnet: 'Litecoin Testnet',
    bnb: 'BNB Chain',
    bnbTestnet: 'BNB Testnet',
    polygon: 'Polygon',
    polygonTestnet: 'Polygon Amoy',
    base: 'Base',
    baseTestnet: 'Base Sepolia',
    arbitrum: 'Arbitrum One',
    arbitrumTestnet: 'Arbitrum Sepolia',
    zeroXec: '0 XEC',
    zeroTxec: '0 tXEC',
    zeroSol: '0 SOL',
    zeroTsol: '0 tSOL',
    zeroUsd: '0 USD',
    zeroTusd: '0 tUSD',
    zeroEth: '0 ETH',
    zeroHype: '0 HYPE',
    zeroThype: '0 tHYPE',
    zeroBtc: '0 BTC',
    zeroTbtc: '0 tBTC',
    zeroBch: '0 BCH',
    zeroTbch: '0 tBCH',
    zeroDoge: '0 DOGE',
    zeroTdoge: '0 tDOGE',
    zeroLtc: '0 LTC',
    zeroTltc: '0 tLTC',
    zeroBnb: '0 BNB',
    zeroTbnb: '0 tBNB',
    zeroPol: '0 POL',
    zeroTpol: '0 tPOL',
    receiveXec: 'Recevoir des XEC',
    receiveTxec: 'Recevoir des tXEC',
    sendAsset: 'Envoyer des {unit}',
    sendSol: 'Envoyer des SOL',
    receiveSol: 'Recevoir des SOL',
    sendTsol: 'Envoyer des tSOL',
    receiveTsol: 'Recevoir des tSOL',
    sendToContact: 'Envoyer au contact',
    legacySend: 'Envoi hérité',
    avuDialogTitle: 'Unité de Valeur Arbitraire (AVU)',
    avuDialogSubtitle: '1 AVU ≡ 1 Kilowattheure (kWh) d’énergie physique',
    avuDialogDesc:
      'Frank tient les monnaies fiduciaires hors de l’interface. Les soldes sont comparés en AVU, une unité de compte : 1 AVU vaut 1 kWh d’énergie. La quantité d’énergie que vaut une unité de valeur est lue sur le minage par preuve de travail (prix, récompense de bloc, difficulté et efficacité du matériel d’un panier de monnaies minées), et la valeur en AVU d’une monnaie est son prix multiplié par ce nombre. Ce n’est ni une monnaie ni un jeton ; elle permet de comparer deux monnaies par un seul nombre.',
    avuMemeHeading: 'Refuser le mème du dollar (USD)',
    avuMemeDesc:
      'Le dollar américain est un mème social entretenu par les logiciels par défaut et les décrets des banques centrales. Refuser d’afficher l’USD dans les portefeuilles auto-détenus brise ce monopole psychologique et affaiblit ce mème, réancrant la valeur dans les lois invariantes de la thermodynamique.',
    avuSupplyChainHeading: 'La base de chaque chaîne d’approvisionnement',
    avuSupplyChainDesc:
      'Chaque bien physique — nourriture, eau potable, logement, semi-conducteurs et transport — est fondamentalement de l’énergie organisée. En libellant la valeur en énergie physique, le pouvoir d’achat est mesuré par rapport au coût fondamental de la réalité physique.',
    avuCpiHeading: 'Contourner l’IPC pour révéler la valeur réelle du dollar',
    avuCpiDesc:
      'L’indice des prix à la consommation (IPC) gouvernemental masque l’inflation par le biais de biais de substitution et d’ajustements hédoniques. Un billet de 100 $ affiche toujours « 100 $ », dissimulant son érosion. En 1960, 1 $ achetait environ 91 kWh d’électricité industrielle américaine ; en 2025, environ 12 kWh (EIA). Suivre l’énergie au fil du temps expose le taux de dépréciation de la monnaie fiduciaire.',
    avuOracleLessHeading: 'Véritablement « sans oracle »',
    avuOracleLessDesc:
      'Contrairement aux oracles DeFi traditionnels qui dépendent de flux tiers de confiance, la difficulté de minage et les calendriers d’émission du Proof-of-Work sont vérifiés directement sur la chaîne par les nœuds complets et ancrés dans la thermodynamique concurrentielle.',
    avuDialogClose: 'Fermer',
    avuDrawerHeader: '1 AVU ≡ 1 kWh (?)',
    avuRatesTitle: 'Ce que vaut une unité de chaque monnaie en AVU',
    avuRatesAsset: 'Actif',
    avuRatesRate: 'Calcul physique (AVU / kWh)',
    tabsLabel: 'Détails du portefeuille',
    tabBalance: 'Solde & Transfert',
    priceHistoryTitle: 'Historique du prix de {symbol}',
    priceHistoryUnavailable:
      'Aucun historique de prix disponible pour {symbol}.',
    priceHistoryAxisHash: 'AVU (Hash) par {symbol}',
    priceHistoryAxisSpot: 'AVU (Spot) par {symbol}',
    priceHistoryAxisGold: 'Onces troy d’or par {symbol}',
    priceHistoryHash: 'AVU (Hash)',
    priceHistorySpot: 'AVU (Spot)',
    priceHistoryGold: 'Or',
    priceHistoryPoints: '{count} observations de prix depuis le {first}.',
    priceHistoryCoverageSingular:
      '{count} observation de prix disponible du {first} au {last}. Période demandée : {range}.',
    priceHistoryCoverage:
      '{count} observations de prix disponibles du {first} au {last}. Période demandée : {range}.',
    priceHistorySinglePoint:
      'Une seule observation de prix est disponible sur cette période ; aucune ligne n’est tracée.',
    priceHistoryGoldUnavailable:
      'Aucun prix daté récent de l’or n’est disponible pour ces observations.',
    priceHistorySource: 'Source du prix : {source}.',
    priceSourceMedianPublic: 'médiane des fournisseurs de prix publics',
    priceSourceChainlinkGold: 'Chainlink XAU/USD (Arbitrum)',
    priceHistoryBenchmarkUnavailable:
      'Aucune évaluation en {benchmark} n’est disponible pour cette monnaie sur cette période.',
    avuReferenceTitle: 'Valeur de l’AVU en dollars américains',
    avuReferenceAxis: 'USD par AVU',
    avuReferenceHash: '1 AVU (Hash)',
    avuReferenceSpot: '1 AVU (Spot)',
    avuReferenceNoHistory:
      'Aucun historique de référence de l’AVU n’est disponible sur cette période.',
    avuReferenceSinglePoint:
      'Une seule observation est disponible pour une référence ; aucune ligne n’est tracée pour elle.',
    avuReferencePointCount: '{count} observations',
    avuReferenceMethod: 'Comment l’AVU est calculé',
    avuReferenceMethodText:
      'AVU (Hash) évalue l’énergie à travers le minage par preuve de travail ; AVU (Spot) utilise les prix de gros de l’électricité. Leur valeur en dollars est l’inverse de leur énergie par dollar. Les données manquantes restent indisponibles.',
    aboutAvu: 'À propos de l’AVU',
    tabHistory: 'Historique',
    historyEmpty: 'Aucune activité enregistrée sur ce réseau.',
    historyPending: 'En attente ou non résolu',
    historyUndated: 'Date indisponible',
    backToWallet: 'Retour au portefeuille',
    avuReferenceMeasurement:
      'Un AVU représente un kilowattheure. Ces courbes montrent sa valeur en dollars américains selon les mesures du minage et des prix de gros de l’électricité.',
    avuReferenceSampling:
      'La mesure du minage utilise les prix des monnaies, les recettes de minage et le taux de hachage observés, l’efficacité du matériel et les pondérations par capitalisation. Les données historiques incluent des moyennes mensuelles et des changements datés ; chaque valeur reste valable jusqu’à l’observation suivante. Les variations peuvent provenir de chacun de ces paramètres, et pas seulement de la difficulté.',
    tabParity: 'Historique des prix',
    tabSwap: 'Échange instantané',
    swapUnavailable: 'Échange instantané indisponible',
    swapUnavailableDescription:
      'Les échanges ne sont pas encore pris en charge. Aucun devis ni aucune transaction ne sont disponibles.',
    assetsAndTokens: 'Actifs & Jetons',
    assetCountSingular: '{count} actif',
    assetCountPlural: '{count} actifs',
    receiveQrCode: 'Afficher le code QR de réception',
    switchNetworkAria: 'Changer de réseau du portefeuille',
    switchNetworkTooltip: 'Changer de réseau / chaîne',
    faucetHint:
      'Écrivez à Rapture Faucet dans Contacts pour recevoir des pièces de test gratuites.',
    nativeCoin: 'Pièce native',
    splToken: 'Jeton SPL',
    tokenMint: 'Adresse de contrat (Mint)',
    tokenContract: 'Contrat du jeton',
    recentActivity: 'Échanges récents',
    noRecentActivity: 'Aucun échange sur cette chaîne pour le moment.',
    swapAction: 'Échanger',
    viewInExplorer: 'Voir dans l’explorateur',
    avuTooltip:
      '1 AVU ≡ 1 kWh (3,6 MJ) d’énergie physique. Un étalon thermodynamique infalsifiable de pouvoir d’achat réel.',
    avuHashLabel: 'AVU_hash : énergie par unité de valeur, d’après le minage',
    avuHashNote:
      'Moyenne sur le panier de monnaies minées, pondérée par la capitalisation avec Bitcoin plafonné à 60 % : {weights}. Litecoin et Dogecoin sont minés ensemble et comptent pour une entrée. L’efficacité du matériel est une donnée choisie : l’estimation par Cambridge des machines réellement en service pour SHA-256, la meilleure machine en vente pour scrypt et RandomX. La meilleure machine est plus efficace qu’un parc entier : ces deux entrées ressortent donc plus haut par kWh qu’avec une estimation de parc comparable.',
    avuSpotLabel:
      'AVU_spot : l’électricité de gros, évaluée comme le minage évalue l’énergie',
    avuSpotNote:
      'À 1 AVU le réseau et le minage concordent. Prix : moyenne par région du prix de la veille sur les {window} jours précédant le {latest}, régions à poids égal : {regions}.',
    avuUnitLabel: 'L’unité',
    avuUnitNote:
      'Une unité de compte, ni monnaie ni jeton : rien n’est détenu ni échangé en AVU.',
    avuUnavailable: 'Indisponible',
    sourceEfficiency:
      'Efficacité du matériel (donnée choisie, pas une mesure en direct) : {sources}.',
    avuHashVsSpotNote:
      'Ce que rapporte un kWh de minage face à ce que coûte un kWh au prix de gros. Les deux devraient à peu près concorder.',
    avuHashVsSpotLabel: 'Rémunération du minage face au prix du réseau',
    avuHashStale: 'Périmé : la donnée la plus ancienne date de {age}.',
    avuHashLeftOutEfficiency: 'pas de donnée d’efficacité du matériel',
    avuHashLeftOutPrice: 'pas de prix',
    avuHashLeftOutChain: 'pas de statistiques de chaîne',
    avuHashLeftOut: 'Omis : {coins}.',
    avuHashUnavailableNote:
      'AVU_hash n’a pas pu être calculé : aucune monnaie minée du panier n’a de prix et de statistiques de chaîne. Aucune valeur en AVU n’est affichée tant que ce n’est pas le cas.',
    avuPriceFreshNote: 'Prix reçu il y a {age}.',
    avuPriceStaleNote: 'Périmé : dernier prix reçu il y a {age}.',
    avuStalePrice: '{rate} (vieux de {age})',
    resetZoom: 'Réinitialiser le zoom',
    chartGoldAvu: 'Or (AVU par once)',
    rangeAll: 'Tout',
    range5Y: '5 ans',
    range1Y: '1 an',
    range30D: '30 j',
    range7D: '7 j',
    range24H: '24 h',
    rangeNetworks: 'Réseaux',
    chartNoteNoHistory:
      'Il n’y a pas encore d’historique pour cette période : aucune courbe n’est tracée.',
    chartNoteNetworks:
      'Ce que rapporte un kWh de minage pour chaque entrée du panier, en AVU, avec le poids de l’entrée : prix × récompense de bloc du mineur ÷ hachages attendus par bloc × hachages par kWh, évalué par le panier. Le pourcentage le compare au panier entier (1 AVU par kWh).',
    chartNoteNetworksUnavailable:
      'AVU_hash n’a pas pu être calculé : rien n’est tracé.',
    sourcesTitle: 'Méthodologie et sources de données',
    sourceUnit:
      'AVU : 1 AVU = 1 kWh. AVU_hash est l’énergie que vaut une unité de valeur, en moyenne sur un panier de monnaies minées pondéré par la capitalisation avec Bitcoin plafonné à 60 % ; pour chaque entrée, rémunération par kWh = prix × récompense de bloc du mineur ÷ hachages attendus par bloc × hachages par kWh. Toute valeur en AVU est un prix multiplié par AVU_hash.',
    avuHashValue: '{used} entrées du panier sur {total}',
    avuFeesExcluded:
      'Les frais de minage sont indisponibles pour une partie de cette estimation ; ces données utilisent uniquement la subvention des mineurs.',
    avuHashEstimated:
      'Une entrée repose sur une efficacité matérielle estimée.',
    avuSpotValue: 'Un kWh de gros coûte {avu} AVU',
    avuSpotStale: 'Non actualisé : le dernier prix date de {age}.',
    avuSpotNotPositive:
      'Le prix de gros moyen n’est pas supérieur à zéro : il n’a pas d’inverse.',
    avuSpotNoData: 'Aucun prix de gros de l’électricité n’a été reçu.',
    avuUnitValue: '1 AVU = 1 kWh',
    avuNoPrice:
      'L’oracle n’a pas de prix pour cette monnaie : elle n’a pas de valeur en AVU.',
    avuTestnetValue: '{rate} · testnet',
    chartGridAvu: 'Un kWh d’électricité de gros (AVU)',
    chartNoteLines:
      '{count} points depuis {first}. Chacun est calculé pour sa propre date par la même formule que les chiffres du jour, à partir des prix, des statistiques de chaîne, de l’efficacité du matériel et du prix de l’électricité alors en vigueur. Là où une donnée manque, il n’y a pas de point.',
    chartNoteNoTokenPrice:
      'Il n’y a pas d’historique de prix pour {symbol} sur cette période.',
    chartNoteEstimated:
      'L’efficacité du matériel pour Monero avant le premier ASIC (septembre 2023) est une estimation : un processeur de bureau à sa limite de puissance, sans le reste de l’ordinateur.',
    chartNoteTestnet:
      'Les monnaies de testnet sont évaluées au prix de la monnaie du réseau principal.',
    chartNoteNoFeed: 'L’historique des prix n’a pas encore été chargé.',
    sourcePrices: 'Prix : {sources}.',
    sourceChains:
      'Difficulté, récompense de bloc et offre : {sources}. La difficulté de Dogecoin est sa valeur sur 24 heures.',
    sourceElectricity: 'Électricité de gros : {sources}.',
    sourceGold:
      'Or : World Bank Commodity Price Data (Pink Sheet), annuel, évalué à l’AVU_hash du milieu de l’année.',
    avuSpotRegionsLeftOut:
      'Hors de ce chiffre, trop peu de prix récents : {regions}.',
    avuSpotRegionLast: '{region} (dernière prise en compte le {day})',
    avuHashVsSpotLess:
      'Le minage rapporte {percent} % de moins par kWh que ce que facture le réseau.',
    avuHashVsSpotMore:
      'Le minage rapporte {percent} % de plus par kWh que ce que facture le réseau.',
    sourceEcashShare:
      'Les mineurs d’eCash reçoivent {share} de la récompense de bloc depuis le {since} ({previous} auparavant), lu sur la chaîne.',
    activeTokenCardTitle: '{symbol} en AVU',
    inspectingDate: 'Inspection',
    latestValue: 'Dernière valeur',
  },
  chatList: {
    senderPrefix: '{name} : {text}',
    noContactMessage:
      'Aucune conversation pour l’instant. Commencez-en une avec le bouton + ci-dessus.',
    loadingConversations: 'Chargement des conversations…',
    initialConversationsFailed:
      'Impossible de charger les conversations. La boîte de réception réessaiera.',
    youPrefix: 'Vous : {text}',
    themPrefix: 'Contact : {text}',
    balance: 'Solde',
    balanceStale: '(dernière valeur connue)',
    balancePending: '(+{amount} en attente)',
    directMessages: 'Messages privés',
    composeEmail: 'Rédiger un e-mail',
    openingConversation: 'Ouverture de la conversation…',
    conversationNotFound: 'Conversation introuvable',
    conversationNotFoundDetail:
      'Ce lien mène à une conversation que ce compte ne possède pas. Elle a peut-être été supprimée, ou le lien est erroné.',
    backToConversations: 'Retour aux conversations',
    selectChatOrAddContact:
      'Sélectionnez une conversation ou ajoutez un contact pour commencer à échanger.',
    searchPlaceholder: 'Rechercher…',
    searchShortcut: '{placeholder} (raccourci ⌘K)',
    clearSearch: 'Effacer la recherche',
    noSearchResults: 'Aucun message ou conversation correspondant trouvé.',
    screenerFilterLabel: 'Filtrage ({count}) · {value}',
    screenerFilterEmpty: 'Aucune demande payante d’inconnu en attente.',
    allConversationsFilter: 'Tous',
    screenerBannerTitle:
      'Demande de message : L’expéditeur a payé {value} en timbres pour vous joindre',
    screenerApprove: 'Approuver et ajouter aux contacts',
    screenerReplyOnce: 'Répondre une fois',
    screenerDismissKeepStamp: 'Ignorer et garder le timbre',
    unreadMentionAria: 'Mention non lue',
  },
  selfChat: {
    you: 'Vous',
  },
  outgoing: {
    sending: 'Envoi…',
    paymentPending:
      'Paiement en attente, nouvelle tentative automatique. Vous ne serez pas débité à nouveau.',
    paymentQueued: 'En attente. Il sera envoyé automatiquement.',
    paymentQueuedUnreachable:
      'En attente : le relais ou le réseau est injoignable. Il sera envoyé automatiquement.',
    paymentChecking: "Vérification de l'état du paiement…",
    waitingForPreviousPayment:
      'En attente de la confirmation du paiement précédent…',
    waitingForChain: 'En file : le réseau est injoignable.',
    waitingFundsOrChain: 'En attente de fonds ou de la chaîne…',
    reasonWaitingFundsOrChain:
      'Le serveur du groupe ne voit pas encore que son paiement peut passer : des fonds ou un paiement précédent ne sont pas encore sur la chaîne, ou la chaîne ne peut pas être lue. Il sera renvoyé automatiquement, avec le même paiement.',
    waitingBlocks:
      'Encore {blocks} blocs à attendre après le paiement précédent avant de payer…',
    paymentSent: 'Envoyé',
    paymentInMempool: 'Timbre du message dans le mempool',
    paymentPaid: 'Timbre payé',
    paymentReverted:
      'Timbre du message annulé par le réseau, nouveau paiement en cours',
    paymentRepaid: 'Timbre annulé par le réseau, payé de nouveau',
    paymentFailed: 'Échec du timbre du message',
    paymentUnsent: 'Timbre du message non payé',
    amountNotPaid: '{amount}, non payé',
    amountPaidTwice:
      '{amount}, payé deux fois (un autre de vos appareils a aussi payé)',
    reasonUnreachable: 'Impossible de joindre le serveur.',
    reasonUnavailable: 'Ce relais ne propose pas la messagerie.',
    reasonRejected: 'Le relais a refusé le message.',
    reasonRejectedPaid:
      'Le relais a refusé le message après le départ de son paiement.',
    reasonInterrupted: "L'envoi a été interrompu avant son terme.",
    reasonUnverified: "La remise n'a pas pu être confirmée.",
    reasonRecovered: 'Un message précédent a été remis entre-temps.',
    reasonInsufficientFunds:
      'Les fonds sont insuffisants pour envoyer ce message.',
    reasonFundsInPendingSend:
      'La monnaie de votre dernier paiement n’est pas encore partie ({amount}). Réessayez dans un instant.',
    reasonFundsInPendingSendNoAmount:
      'La monnaie de votre dernier paiement n’est pas encore partie. Réessayez dans un instant.',
    reasonRecipientUnregistered:
      "Le destinataire n'est pas enregistré sur ce relais.",
    reasonStampBelowFee:
      'Son paiement est inférieur au minimum autorisé par le réseau. Rien n’a été payé.',
    reasonGroupPriceChanged:
      'Le prix du groupe est passé à {amount} {unit} par message. Rien n’a été payé ; Réessayer l’envoie au nouveau prix.',
    reasonGroupPriceChangedNoAmount:
      'Le prix du groupe par message a changé. Rien n’a été payé ; Réessayer l’envoie au nouveau prix.',
    reasonStampBelowFeeAmount:
      'Son paiement est inférieur au minimum de {amount} {unit} : dix fois ce que le réseau facture pour le déplacer. Rien n’a été payé.',
    reasonFeeExceeded:
      'L’envoyer coûterait plus de frais de réseau que vous n’en avez approuvé. Rien n’a été payé ; ses fonds sont de nouveau disponibles.',
    reasonRefusedUnpaid:
      "Le relais l'a refusé avant que quoi que ce soit ne soit payé. Réessayer l'envoie à nouveau.",
    reasonPaymentTaken:
      'Un autre appareil de ce compte a dépensé les mêmes fonds au même moment. Rien n’a été payé ni envoyé ; ses fonds sont de nouveau disponibles. Envoyez-le de nouveau.',
    reasonStampRecoveryFeeRequired:
      'Le paiement au contact est déjà sur la chaîne. Vérifiez les frais de réseau supplémentaires pour terminer la livraison de ce même message.',
    reviewRecoveryFee: 'Vérifier les frais de livraison',
    recoveryFeeUnavailable:
      'La récupération de ce paiement est indisponible dans le portefeuille ou le réseau actuel. Le paiement initial reste enregistré.',
    recoveryTitle: 'Terminer la livraison du paiement',
    deliveredStampFeeRequired:
      'Livré. Vérifiez les frais du timbre restant dû.',
    repayStampTitle: 'Terminer le paiement du timbre du message livré',
    repayStampExplanation:
      'Votre message est livré et le paiement au contact est déjà sur la chaîne. Approuvez les frais réseau du timbre restant dû à sa destination d’origine.',
    stampAlreadyPaid: 'Timbre déjà reçu',
    stampStillOwed: 'Timbre restant dû',
    stampPartBeingResumed: 'Paiement de timbre repris',
    repayStampPartTotal: 'Pour ce paiement de timbre',
    contactAlreadyPaid: 'Déjà payé au contact',
    recoveryRemainingTotal: 'Pour terminer la livraison',
    recoveryMaximumNetworkFees: 'Frais réseau maximum pour ce message',
    approveAndResume: 'Approuver les frais et reprendre',
    blockedBy: 'Il attend votre message « {preview} » ({time}).',
    reasonBlocked:
      "Un message précédent dont le paiement est bloqué retient les fonds nécessaires à celui-ci. Rien n'a été payé pour celui-ci. Réessayez une fois ce message parti.",
    reasonTooLarge:
      'Il dépasse ce qu’un message peut contenir ({limit}). Rien n’a été payé. Raccourcissez-le et envoyez-le de nouveau.',
    reasonUnencodable:
      'Il contient quelque chose qui ne peut pas être envoyé dans un message. Rien n’a été payé.',
    reasonPaymentOlderVersion:
      'Il porte un paiement fait par une ancienne version du portefeuille. Rien n’a été envoyé, et rien n’est fait automatiquement avec ce paiement : terminez-le avec cette version, ou suivez les notes de réinitialisation.',
    reasonError: 'Le message n’a pas pu être envoyé.',
    retry: 'Réessayer',
    retryHint:
      "Réessayer renvoie le même paiement tant qu'il est valide. Un nouveau paiement n'est fait que s'il ne l'est plus.",
    discard: 'Supprimer',
    discardConfirmTitle: 'Supprimer le message ?',
    discardConfirmMessage:
      'Il sera retiré de votre conversation. Si son paiement est encore en attente, il pourrait tout de même être remis.',
    discardFailedConfirmMessage:
      'Il sera retiré de votre conversation. Aucun fond n’a été dépensé.',
    discardGroupWriteConfirmMessage:
      'Il sera retiré du groupe une fois que le réseau montre que son paiement n’est pas parti. Ses fonds redeviennent alors disponibles.',
    discardKeptDelivered: 'Non supprimé : le groupe a déjà ce message.',
    discardKeptPaid:
      'Non supprimé : son paiement est parti, il sera donc tout de même envoyé au groupe.',
    discardKeptUncertain:
      'Non supprimé : une tentative précédente est restée sans réponse, son paiement peut donc encore passer. Ses fonds restent réservés et l’envoi continue.',
    discardKeptUnavailable:
      'Non supprimé : ce portefeuille ne peut pas vérifier son paiement pour le moment. Réessayez plus tard.',
    sendAgainTitle: 'Renvoyer ?',
    sendAgainUnverified:
      "Nous n'avons pas pu confirmer si le premier paiement a été remis. Renvoyer pourrait vous débiter une seconde fois.",
    sendAgainRecovered:
      "Un message en attente précédent a été remis pendant l'envoi de celui-ci. Le renvoyer comme nouveau message ?",
    sendAgain: 'Renvoyer',
  },
  mailboxStatus: {
    directory: {
      'device-clock':
        'Messagerie désactivée : la date et l’heure de cet appareil semblent incorrectes. Vérifiez l’horloge ; nouvelle tentative en cours.',
      'account-unavailable':
        'Messagerie désactivée : ce compte n’a pas pu être ouvert pour la messagerie. Nouvelle tentative en cours.',
      'relay-unreachable':
        'Messagerie désactivée : impossible de joindre le serveur pour publier votre compte. Nouvelle tentative en cours.',
      'relay-rejected':
        'Messagerie désactivée : le serveur a refusé d’enregistrer l’adresse de votre compte. Nouvelle tentative en cours.',
      'enrollment-required':
        'Activation du compte requise : ajoutez des fonds pour finaliser l’activation de votre compte et activer la messagerie.',
      'relay-misconfigured':
        'Messagerie désactivée : le serveur ne s’est pas décrit correctement, votre compte n’a donc pas pu être publié. Nouvelle tentative en cours.',
      'entry-refused':
        'Messagerie désactivée : le serveur détient une entrée invalide ou contradictoire pour votre compte. Nouvelle tentative en cours.',
      'storage':
        'Messagerie désactivée : cet appareil n’a pas pu enregistrer ses données d’annuaire. Nouvelle tentative en cours.',
    },
    unavailable:
      'Service de messagerie indisponible : ce relais ne propose pas la messagerie, vous ne recevrez donc pas de messages.',
    unreachable:
      'Impossible de joindre le serveur. Vous ne recevez peut-être pas de messages ; nouvelle tentative en cours.',
    rateLimited:
      'Le serveur nous a demandé de ralentir. Nouvelle tentative sous peu.',
    unauthorized:
      'Le serveur a refusé votre connexion à la messagerie. Nouvelle tentative en cours.',
  },
  chatMessage: {
    cancelSend: 'Annuler',
    retrySend: 'Réessayer',
    discardSend: 'Abandonner',
    insufficientFunds: 'Pas assez de {unit} — échec de l’envoi',
    stampBelowFee: 'Timbre inférieur aux frais minimaux',
    paymentOlderVersion:
      'Non envoyé : porte un paiement d’une ancienne version',
    sendBlocked: 'Non envoyé : attend un message précédent',
    notInContacts: 'Pas dans vos contacts',
    openSender: 'Ouvrir le profil de {name}',
    noPayloadFound: 'Impossible de trouver les données pour ce message',
    failedToSend: 'Échec de l’envoi',
    failedShort: 'Échec',
    showActions: 'Afficher les actions du message',
    replyMessage: 'Répondre au message',
    forwardMessage: 'Transférer le message',
    infoMessage: 'Informations sur le message',
    deleteMessage: 'Supprimer le message',
    editedLabel: '(modifié)',
    recalledAuthorTombstone: 'Message supprimé',
    recalledAdminTombstone: 'Retiré par un administrateur du groupe',
    voiceNoteLabel: 'Message vocal ({duration})',
    attachmentFallbackName: 'Pièce jointe',
    articleReplyPreview: 'Article : {title}',
    reactWithEmoji: 'Réagir avec {emoji}',
  },
  chatMessageMenu: {
    reply: 'Répondre',
    forward: 'Transférer',
    copy: 'Copier le texte',
    edit: 'Modifier',
    pin: 'Épingler',
    unpin: 'Désépingler',
    deleteForMe: 'Supprimer pour moi',
    deleteForEveryone: 'Supprimer pour tout le monde',
    adminDelete: 'Retirer pour tout le monde (Admin)',
    quickReactLabel: 'Réactions rapides',
    stampTransaction: 'Transaction de timbre',
    resend: 'Renvoyer',
    discard: 'Ignorer',
    delete: 'Supprimer',
    messageCopied: 'Message copié dans le presse-papier',
  },
  chatListMenu: {
    openChat: 'Ouvrir la conversation',
    viewProfile: 'Voir le profil',
    copyAddress: "Copier l'adresse",
    pinChat: 'Épingler la conversation',
    unpinChat: 'Désépingler la conversation',
    pinnedLabel: 'Épinglée',
    mute: 'Désactiver les notifications',
    mute1h: 'Couper pendant 1 heure',
    mute8h: 'Couper pendant 8 heures',
    muteForever: 'Couper indéfiniment',
    mutedLabel: 'En sourdine',
    unmute: 'Activer les notifications',
    deleteChat: 'Supprimer la conversation',
  },
  notifications: {
    addressCopied: 'Adresse copiée dans le presse-papier.',
    inactiveIdentityNewMessageOne: '1 nouveau message pour {label}',
    inactiveIdentityNewMessageOther: '{count} nouveaux messages pour {label}',
    insufficientStamp:
      'Le timbre est trop petit, le destinataire ne sera pas notifié.',
    seedCopied:
      'Votre phrase de récupération a été copiée dans votre presse-papier.',
    sentTransaction: 'Transaction envoyée',
    unexpectedError: 'Une erreur s’est produite. Veuillez réessayer.',
    viewAction: 'Voir',
  },
  chatRightDrawer: {
    addToContacts: 'Ajouter aux contacts',
    contactAdded: 'Ajouté aux contacts.',
    deleteContactAndConversations: 'Supprimer le contact et les conversations',
    stampPrice: 'Prix du timbre',
    sendLotus: 'Envoyer des Lotus',
    notifications: 'Notifications',
    notifyOnMentionsWhenMuted: "Notifier les {'@'}mentions en sourdine",
    notifyOnMentionsCaption:
      'Afficher une alerte locale lorsque quelqu’un vous mentionne dans une discussion en sourdine',
    clearHistory: 'Effacer l’historique',
    deleteChat: 'Supprimer la discussion',
    unknownContact: 'Inconnu',
    usernameReassigned:
      'Vous avez ajouté ce contact sous {username}. Cet identifiant est maintenant détenu par un autre compte. Ce contact reste le compte que vous avez ajouté, et vos messages lui sont toujours envoyés.',
  },
  sendStealthDialog: {
    nativeBalance: 'Solde natif',
    insufficientFunds:
      'Solde de l’actif ou solde natif insuffisant pour ce paiement et ses frais réseau.',
    insufficientBalance: 'Le montant dépasse le solde disponible',

    assetLabel: 'Actif et réseau',
    reviewBtnLabel: 'Vérifier le paiement',
    checkingQuote: 'Vérification des soldes et des frais…',
    recipientAmount: 'Montant au destinataire',
    nativeFee: 'Frais du réseau',
    feeCeiling: 'Frais réseau maximum',
    messageStampFee: 'Frais réseau estimés du message',
    messageStamp: 'Timbre du message',

    preparing: 'Préparation du paiement furtif : {amount}',
    sendStealthTo: 'Envoyer un paiement privé à',
    subtitle:
      'Payé depuis votre portefeuille vers une adresse à usage unique que seul ce contact peut dépenser',
    balanceLabel: 'Disponible pour ce paiement :',
    balanceAtSend: 'Vérifié à l’envoi',
    balanceUnavailable: 'Impossible à vérifier pour le moment',
    amountHint: 'Montant à payer',
    amountPlaceholder: '0.0',
    memoHint: 'Mémo, envoyé avec le paiement (optionnel)',
    memoPlaceholder: 'Entrez un mémo...',
    sendBtnLabel: 'Envoyer le paiement',
    cancelBtnLabel: 'Annuler',
    sent: 'Paiement envoyé',
    pending:
      'Paiement enregistré. Son message est encore en cours de livraison ; il est payé à l’arrivée du message. Ne l’envoyez pas une seconde fois.',
    notSent: 'Le paiement n’a pas pu être effectué. Rien n’a été envoyé.',
    tooManyCoins:
      'Ce paiement demande trop de pièces à la fois. Rien n’a été envoyé ; envoyez un montant plus petit, ou réessayez une fois que le portefeuille aura regroupé ses pièces.',
    networkBusy:
      'Le réseau est occupé pour le moment. Rien n’a été envoyé ; réessayez dans un instant.',
    messageEnded:
      'Le paiement est enregistré, mais son message n’a pas encore été livré. Réessayez le message dans cette discussion : le même paiement est réutilisé, et rien n’est payé deux fois.',
    tooLarge:
      'Ce paiement dépasse ce qu’un seul paiement à un contact peut transporter (environ {max} {unit}) ; envoyez-le en plusieurs fois.',
  },
  signedSwap: {
    actions: { offer: 'Offre', accept: 'Acceptation', reject: 'Refus' },
    title: 'Offre d’échange',
    negotiationOnly:
      'Un échange atomique. Signer une offre autorise le verrouillage de vos {xec} dès qu’elle est acceptée ; accepter autorise le verrouillage de vos {evm}. Verrouillages, réclamations et remboursements se font ensuite d’eux-mêmes tant que Frank est ouvert.',
    offerAmount: 'Offrir {unit} sur {network}',
    requestAmount: 'Demander {unit} sur {network}',
    expiry: 'Expiration ({timezone})',
    review: 'Vérifier',
    propose: 'Signer et proposer',
    newOffer: 'Nouvelle offre',
    accept: 'Accepter',
    reject: 'Refuser',
    confirmResponse: 'Signer : {decision}',
    stamp: 'Timbre du message',
    baseUnits: 'unités de base',
    history: 'Historique authentifié des négociations',
    pending: 'Autorisations enregistrées',
    resume: 'Reprendre l’autorisation initiale',
    selectExpiry: 'Sélectionnez une date et une heure d’expiration.',
    delivery: 'Livraison du message',
    error: 'La négociation n’a pas pu se terminer',
    legacy: 'Historique non signé non pris en charge',
    phases: { claimed: 'Signature inachevée', signed: 'Signature enregistrée' },
    deliveryStates: {
      'confirmed': 'Livré',
      'pending': 'Livraison en attente',
      'payment-pending': 'Paiement du timbre en attente',
      'error': 'Livraison inachevée',
    },
    errors: {
      capacity:
        'Capacité atteinte. Les autorisations enregistrées sont conservées.',
      expired:
        'Sélectionnez une expiration future pour une nouvelle autorisation. Les messages signés gardent leur expiration initiale.',
      tooFar:
        'Choisissez une expiration plus proche : le contrat d’échange accepte des verrous de 30 jours au plus.',
      conflict:
        'Cet emplacement de signature contient déjà une autorisation différente.',
      invalidAmount:
        'Entrez un montant décimal positif exact, dans la précision native et les limites du protocole.',
      invalidIntent:
        'L’autorisation enregistrée est invalide. Elle reste conservée pour inspection.',
      sessionChanged:
        'Le compte, le réseau ou la conversation authentifiée a changé. Vérifiez à nouveau.',
      storage: 'Le stockage est indisponible. L’autorisation reste conservée.',
      deliveryPending:
        'La signature est enregistrée et la livraison initiale reste inachevée. Reprenez-la.',
      failed:
        'La négociation reste inachevée. Toute autorisation déjà enregistrée reste conservée.',
    },
    states: {
      'restoring': 'Restauration des preuves de négociation',
      'scanning': 'Vérification des messages authentifiés',
      'ready': 'Prêt',
      'unsupported': 'La négociation est indisponible sur ce réseau',
      'incomplete': 'Les preuves authentifiées sont incomplètes',
      'capacity': 'Capacité de stockage atteinte',
      'storage-error': 'Échec du stockage des négociations',
      'awaitingAdmission':
        'L’événement signé attend son admission authentifiée',
      'conflict': 'Preuves contradictoires',
      'expired': 'Négociation expirée',
      'offered': 'Offre authentifiée',
      'accept': 'Acceptée',
      'reject': 'Refus authentifié',
    },
    deadlines: {
      acceptBy: 'À accepter avant le',
      lockExpires: 'Fin du verrouillage {unit}',
    },
    execution: {
      starting: 'Ouverture des registres d’échange de cet appareil…',
      retrying:
        'La dernière vérification des chaînes n’a pas abouti. Elle est relancée automatiquement.',
      otherDevice:
        'Un autre de vos appareils mène cet échange. Celui-ci en affiche la progression.',
      phases: {
        offered:
          'En attente d’une réponse. Vos {xec} sont verrouillés automatiquement quand l’offre est acceptée.',
        offerReceived:
          'Si vous acceptez, vos {evm} sont verrouillés automatiquement dès que leur verrouillage {xec} est définitif.',
        rejected: 'Refusée. Rien n’a été verrouillé.',
        expired: 'Non acceptée à temps. Rien n’a été verrouillé.',
        accepted: 'Acceptée. Verrouillage de vos {xec}…',
        xecLockPending:
          'Le verrouillage de vos {xec} est envoyé. En attente de sa finalité.',
        xecLocked:
          'Vos {xec} sont verrouillés. En attente de leur verrouillage {evm}.',
        claiming: 'Leurs {evm} sont verrouillés. Réclamation en cours…',
        claimed: 'Terminé : vous avez reçu les {evm}.',
        claimedByPeer: 'Ils ont réclamé les {xec}. Réception de vos {evm}…',
        awaitRefund:
          'L’échange n’a pas abouti. Vos {xec} sont remboursés automatiquement à la fin de leur verrouillage.',
        awaitXecLock: 'En attente de la finalité de leur verrouillage {xec}.',
        locking: 'Leurs {xec} sont verrouillés. Verrouillage de vos {evm}…',
        evmLocked:
          'Vos {evm} sont verrouillés. En attente de leur réclamation.',
        claimingXec: 'Ils ont réclamé les {evm}. Réclamation des {xec}…',
        complete: 'Terminé : vous avez reçu les {xec}.',
        lostToRefund:
          'Ils ont repris leurs {xec} avant qu’ils puissent être réclamés.',
        abandoned:
          'Arrêté : le délai a expiré avant votre verrouillage. Rien de vos fonds n’a été verrouillé.',
        refunding:
          'L’échange n’a pas abouti. Remboursement de votre verrouillage…',
        refunded: 'Remboursé : vos fonds verrouillés sont revenus.',
        checking: 'Vérification des chaînes pour cet échange…',
        invalid: 'Ce compte ne peut pas mener cet échange.',
        unsupported:
          'Cet échange porte sur des réseaux que cette application ne gère pas.',
      },
      warnings: {
        'claim-gas-low':
          'Votre compte principal {evm} détient moins que les frais de réclamation. Ajoutez des {evm} à votre compte principal (votre adresse de dépôt) pour que la réclamation parte à temps.',
        'lock-funds-low':
          'Votre compte principal a besoin de {amount} {evm} de plus pour verrouiller cet échange avant le {by}. Ajoutez des {evm} à votre compte principal (votre adresse de dépôt) ; sinon l’échange s’arrête et rien de vos fonds n’est verrouillé.',
        'xec-double-funded':
          'Le verrouillage {xec} a été financé plusieurs fois. L’excédent est remboursé à la fin du verrouillage.',
        'xec-foreign-output':
          'Autre chose paie déjà l’adresse de verrouillage {xec}, donc vos {xec} n’ont pas été verrouillés.',
      },
      failures: {
        'storage-unavailable':
          'Les registres d’échange de cet appareil n’ont pas pu être ouverts : les échanges ne sont pas menés ici. Rechargez pour réessayer.',
        'account-unavailable':
          'Ce compte n’a pas pu être lu : les échanges ne sont pas menés ici. Rechargez pour réessayer.',
        'wallet-unavailable':
          'Le portefeuille {xec} ou {evm} n’a pas pu être ouvert. Nouvel essai en cours.',
        'old-execution-records':
          'Ce navigateur contient des registres d’échange d’une ancienne version de Frank : les échanges ne sont pas menés ici. Supprimez la base IndexedDB {database} (outils de développement, Application, IndexedDB), puis rechargez.',
      },
    },
  },
  offerSwapDialog: {
    title: 'Proposer un échange atomique à',
    subtitle: 'Échange atomique inter-chaînes sans tiers de confiance',
    youPay: 'Vous proposez (payez)',
    youReceive: 'Vous recevez',
    offeredChain: 'Chaîne proposée',
    requestedChain: 'Chaîne demandée',
    offerBtnLabel: 'Proposer l’échange',
    cancelBtnLabel: 'Annuler',
  },
  balanceBreakdown: {
    open: 'Où se trouve ce solde',
    main: 'Compte principal',
    mainNote: 'Votre adresse de dépôt : celle affichée ci-dessous.',
    profile: 'Adresse du profil',
    profileNote: 'Envoyé à l’adresse de votre profil.',
    received: 'Paiements reçus ({count})',
    receivedNote:
      'Paiements et timbres que l’on vous a envoyés, chacun à sa propre adresse à usage unique, confirmés sur le réseau.',
    other: 'Comptes d’envoi',
    otherNote:
      'Fonds détenus dans les autres comptes du portefeuille, y compris ceux réservés ou en cours de règlement. Inclus dans le total.',
    tooSmall: 'Trop petits pour être déplacés ({count})',
    tooSmallNote:
      'Fonds reçus sous le minimum de paiement actuel. Déjà inclus dans les paiements reçus et le total détenu ; indisponibles pour un paiement.',
    total: 'Total connu détenu',
    yours:
      'Votre compte principal, votre adresse de profil et vos comptes d’envoi se retrouvent tous avec votre phrase de récupération.',
    unavailable: 'Les comptes n’ont pas pu être lus pour le moment.',
    available: 'Disponible pour un paiement',
    availableLoading: 'Vérification…',
    availableUnavailable: 'Indisponible',
    availableNote:
      'Après estimation des frais de paiement et des limites actuelles. Chaque transfert possède son propre devis final.',
    pending:
      'Paiements ou transferts du portefeuille en cours : {count}. Certains fonds peuvent être réservés ou en cours de règlement.',
  },
  heldContactPayments: {
    title: 'Paiements à des contacts en cours',
    finish: 'Terminer',
    state: {
      olderVersion:
        'Fait par une ancienne version du portefeuille. Rien n’en sera fait automatiquement et ses fonds restent retenus : terminez-le avec cette version, ou suivez les notes de réinitialisation.',
      planned:
        'Préparation inachevée ; ses fonds peuvent être retenus. Terminer le libère sans rien payer si rien n’en a quitté le portefeuille. Sinon il reste retenu, signé, pour le message qui le porte, et la livraison de ce message le paie. Il n’est jamais payé deux fois.',
      prepared:
        'Signé. En attente de la livraison de son message ; ses fonds sont retenus.',
      delivered: 'Message livré. Le paiement est en route vers la chaîne.',
      failed:
        'Son message n’a pas pu être livré. Le paiement est conservé ; ses fonds sont retenus.',
    },
    notSettled: {
      'not-in-block':
        'Pas encore terminé : le transfert est auprès du réseau et pas encore dans un bloc. Le portefeuille continue de vérifier. Rien n’a été payé de nouveau.',
      'chain-unreadable':
        'Pas encore terminé : le réseau est injoignable, le portefeuille ne peut donc pas savoir si le transfert est arrivé. Il continue de vérifier. Rien n’a été payé de nouveau.',
      'not-taken':
        'Pas encore terminé : le réseau n’a pas accepté le transfert. Le portefeuille continue de proposer le même transfert signé. Rien n’a été payé de nouveau.',
      'not-shown':
        'Pas encore terminé : le réseau ne montre pas encore le transfert. Le portefeuille continue de vérifier. Rien n’a été payé de nouveau.',
      'reverted':
        'Le réseau a inclus le transfert et celui-ci a échoué. Rien n’a été payé de nouveau.',
      'no-record':
        'Le portefeuille n’a aucune trace du transfert signé de ce paiement. Rien n’a été payé de nouveau.',
    },
    olderVersion:
      'Ce paiement a été fait par une ancienne version du portefeuille, et cette version n’en fait rien. Rien n’a été payé ni libéré : terminez-le avec cette version, ou suivez les notes de réinitialisation.',
    finishFailed:
      'Le paiement n’a pas pu être terminé pour le moment. Rien n’a été payé de nouveau ; réessayez plus tard.',
  },
  chatMessageStealth: {
    outboundState: {
      unknown: 'Non vérifié',
      planned: 'Préparation',
      prepared: 'En attente',
      delivered: 'En attente',
      paid: 'Payé',
      failed: 'Échec de livraison du transfert',
      released: 'Annulé avant envoi',
      unsent: 'Pas encore envoyé',
      pending: 'En attente',
      partial: 'Arrivé en partie',
      chainFailed: 'Paiement échoué',
    },
    outboundHint: {
      unsent:
        'Le paiement n’a pas encore été remis à la chaîne. Il part avec le message.',
      pending: 'En attente de l’inclusion du paiement par la chaîne.',
      partial:
        'Une partie du paiement est arrivée ; la chaîne n’a pas encore montré le reste.',
      paid: 'La chaîne montre que tout le paiement est arrivé.',
      reverted:
        'Un transfert de ce paiement a été annulé sur la chaîne ; cette partie n’a pas été payée.',
      replaced:
        'Une autre transaction du même compte a pris la place d’un transfert ; cette partie n’a pas été payée.',
    },
    transferState: {
      unsent: 'pas encore envoyé',
      pending: 'en attente',
      landed: 'arrivé',
      failed: 'échoué',
      reverted: 'annulé',
      replaced: 'remplacé',
    },
    sentRecipientAmount: 'Le destinataire reçoit',
    sentLandedAmount: 'Arrivé sur la chaîne',
    sentNetworkFee: 'Frais de réseau',
    sentFeeNotKnown: 'pas encore connus',
    sentFeeSoFar: '{fee} pour l’instant (partiels)',
    sentStamp: 'Timbre du message',
    title: 'Paiement furtif',
    sentTitle: 'Paiement furtif envoyé',
    receivedTitle: 'Paiement furtif reçu',
    viewInExplorer: 'Voir la transaction dans l’explorateur',
    viewTransaction: 'Voir la transaction',
    sent: 'Envoyé',
    pending: 'En attente',
    received: 'Reçu',
    unverified: 'Non vérifié',
    pendingHint:
      'En attente que la chaîne montre ce paiement. Il n’est pas encore dans votre solde.',
    spendableHint: 'Dans votre solde disponible',
    tooSmallHint:
      'Trop petit pour être déplacé : vaut moins de dix fois les frais de réseau pour le déplacer. Non compris dans votre solde.',
    spentHint: 'Reçu, puis dépensé',
    unverifiedHint:
      'Votre portefeuille n’a pas vérifié ce paiement sur la chaîne.',
    statedAmount:
      'L’expéditeur a indiqué {stated} ; la chaîne montre {actual}.',
    notReceived: 'Paiement non reçu',
    notReceivedHint:
      'L’expéditeur a annoncé ce paiement, et la chaîne ne montre aucun transfert de ce type. Il n’est pas dans votre solde. Votre portefeuille continue de vérifier.',
    unverifiable: 'Vérification impossible pour l’instant',
    unverifiableHint:
      'Le nœud du réseau ne peut pas montrer ce paiement pour l’instant (il ne garde peut-être plus ces blocs), et rien ne montre qu’il a échoué. Votre portefeuille continue de vérifier.',
    failed: 'Paiement échoué',
    failedHint:
      'Ce paiement ne peut plus arriver : sa transaction a échoué ou a été remplacée. Il n’est pas dans votre solde.',
    claimedAmount: 'annoncé',
    notReceivedNotice:
      'Un paiement annoncé par un expéditeur ({amount}) n’est pas arrivé.',
  },
  setup: {
    localAccountReady: 'Compte local prêt.',
    loginOrSignUp: 'Connexion/Inscription',
    welcome: 'Bienvenue',
    welcomeToStampChat: 'Bienvenue sur Frank !',
    networkTitle: 'Testnet Monad',
    testnetDisclaimer:
      "Frank fonctionne sur le testnet Monad. Toutes les transactions utilisent des MON de testnet, qui n'ont aucune valeur monétaire réelle. N'envoyez jamais de fonds réels.",
    economicModelTitle: 'Actions payantes et coûts',
    costsDisclaimer:
      "Des coûts de réseau et de timbre s'appliquent aux actions sortantes. Le montant exact des frais ou du timbre est toujours affiché avant de confirmer une action.",
    directMessagesTitle: 'Messages directs',
    directMessagesDesc:
      "Payés directement au destinataire sous forme de timbre de boîte de réception, afin d'éviter le spam et d'indemniser la distribution.",
    topicActionsTitle: 'Publications et votes de forum',
    topicActionsDesc:
      'Détruits de manière permanente sur la blockchain (burn) pour publier des messages ou enregistrer des votes sur les sujets publics.',
    fundingTitle: 'Financement de testnet',
    fundingDesc:
      "Les nouveaux comptes reçoivent automatiquement des MON de testnet via le faucet de démonstration. Vous pouvez également consulter votre adresse et obtenir des fonds de testnet depuis l'écran Recevoir après la configuration.",
    eulaDisclaimer:
      'Frank est un logiciel expérimental. Il peut contenir des erreurs susceptibles de retarder des messages ou d’entraîner une perte de fonds. N’utilisez que des montants que vous pouvez vous permettre de perdre.',
    eulaYouUnderstand:
      'En cliquant sur « Accepter », vous reconnaissez que Frank est fourni « tel quel », sans garantie d’aucune sorte, expresse ou implicite.',
    setupWallet: 'Configuration de votre compte',
    eula: 'Contrat de licence',
    deposit: 'Déposer des Lotus',
    settings: 'Paramètres',
    back: 'Retour',
    seedWarning:
      'Notez votre phrase de récupération et gardez-la en lieu sûr. Si vous la perdez, personne ne pourra récupérer votre compte.',
    searchingRelay: 'Recherche des relais...',
    networkErrorRelayDied: 'Erreur réseau : le serveur relais ne répond plus.',
    networkErrorRelayUnexpected:
      'Erreur réseau : le serveur a généré une erreur inattendue.',
    requestingPayment: 'En attente de paiement...',
    sendingPayment: 'Envoi du paiement...',
    uploadingMetaData: 'Téléversement des métadonnées...',
    openingInbox: 'Ouverture de la boîte de réception...',
    profileImageLargeError:
      "L'image de votre avatar est trop volumineuse, choisissez-en une plus petite.",
    continue: 'Continuer',
    enrollmentFundingTitle: 'Activer votre nouveau compte',
    enrollmentFundingBody:
      'Envoyez au moins {amount} {unit} à votre adresse ci-dessous pour couvrir les frais d’inscription uniques. Dès réception, votre compte s’activera automatiquement.',
    enrollmentFundingAmountLabel: 'Montant requis',
    enrollmentFundingBalanceLabel: 'Solde actuel',
    enrollmentFundingAddressLabel: 'Votre adresse de réception',
    enrollmentFundingCopyAddress: 'Copier l’adresse',
    enrollmentFundingAddressCopied: 'Adresse copiée',
    enrollmentFundingCheckBalance: 'Vérifier le solde',
    enrollmentFundingChecking: 'Vérification du solde…',
    enrollmentFundingActivating: 'Activation de votre compte…',
    enrollmentFundingUseInvite: 'Vous avez plutôt un lien d’invitation ?',
    enrollmentFundingInvitePlaceholder: 'Collez votre lien d’invitation',
    enrollmentFundingOpenInvite: 'Ouvrir le lien d’invitation',
    enrollmentFundingInvalidInvite:
      'Veuillez coller un lien d’invitation valide contenant un code de réclamation.',
    enrollmentFundingError:
      'Impossible de finaliser l’inscription pour le moment. Réessayez dans un instant.',
    networkLabel: 'Réseau',
    switchToTestnet: 'Passer sur Testnet',
    switchToMainnet: 'Passer sur Mainnet',
    finish: 'Finir',
    generatingWallet: 'Génération de votre portefeuille...',
    gatheringBalances: 'Récupération du solde...',
    watchingWallet: 'Surveillance du portefeuille...',
    searchingExistingMetaData: 'Recherche des métadonnées dans le registre...',
    errorContactRegistry: 'Impossible de se connecter au registre',
    storedSeedMismatch:
      'La phrase de récupération de cet appareil ne peut pas être remplacée depuis cet écran.',
    replaceNotAcknowledged:
      'Ce compte ne peut pas être remplacé sans confirmer le remplacement.',
    accountSetupNext: 'Suivant',
    depositStepNext: 'Suivant',
  },
  accountStep: {
    newAccount: 'Nouveau compte',
    importAccount: 'Importer un compte',
    copyRecoveryPhrase: 'Copier la phrase de récupération',
    refreshRecoveryPhrase: 'Générer une nouvelle phrase de récupération',
    resumeNotice:
      'Une phrase de récupération est déjà enregistrée sur cet appareil, mais ce compte n’a pas encore de nom. Confirmez-la et choisissez un nom pour terminer. Elle n’est pas remplacée, sauf si vous importez une autre phrase que vous possédez déjà.',
    confirmStoredFirst:
      'Confirmez ou copiez d’abord votre phrase de récupération enregistrée.',
    importDifferentPhrase: 'J’ai déjà une autre phrase de récupération',
    importDifferentContinue: 'Continuer vers l’importation',
    invalidWordCount:
      'Une phrase de récupération doit contenir 12, 15, 18, 21 ou 24 mots.',
    unrecognizedWords:
      'Un ou plusieurs mots ne sont pas reconnus. Vérifiez l’orthographe.',
    invalidChecksum:
      'La somme de contrôle de la phrase de récupération est invalide. Vérifiez l’ordre et l’orthographe de vos mots.',
  },
  seedConfirm: {
    unavailable:
      'La confirmation est indisponible car cet appareil n’a pas de générateur de nombres aléatoires sécurisé. Revenez en arrière et réessayez, ou utilisez un autre navigateur.',
    stepTitle: 'Confirmer la phrase',
    title: 'Confirmez votre phrase de récupération',
    instructions:
      'Saisissez les mots demandés de la phrase de récupération que vous avez notée. Votre compte n’est créé que lorsqu’ils correspondent.',
    wordLabel: 'Mot n° {n}',
    check: 'Vérifier mes réponses',
    wordError: 'Le mot n° {n} ne correspond pas',
    recheck:
      'Certains mots ne correspondent pas à votre phrase de récupération. Vérifiez les mots n° : {positions}.',
    success:
      'Phrase de récupération confirmée. Vous pouvez terminer la configuration.',
    showPhrase: 'Afficher à nouveau ma phrase de récupération',
    hidePhrase: 'Masquer ma phrase de récupération',
    phraseLabel: 'Votre phrase de récupération, dans l’ordre',
  },
  backupReminder: {
    regionLabel: 'Rappel de sauvegarde de la phrase de récupération',
    message:
      'Vous n’avez pas encore confirmé votre phrase de récupération. Confirmez que vous l’avez sauvegardée pour toujours pouvoir récupérer votre compte.',
    confirm: 'Confirmer maintenant',
    dismiss: 'Plus tard',
  },
  replaceGuard: {
    title: 'Vous avez déjà un compte sur cet appareil',
    intro:
      'Recommencer la configuration le remplacerait. Votre phrase de récupération est le seul moyen de récupérer ce compte et ses fonds.',
    introNameOnly:
      'Recommencer la configuration le remplacerait. Ce profil ne possède ni phrase de récupération ni fonds de portefeuille sur cet appareil.',
    confirmed: 'Votre phrase de récupération actuelle est confirmée.',
    cancel: 'Annuler et revenir à mon compte',
    confirmCurrent: 'Confirmer ma phrase de récupération actuelle',
    replaceToggle: 'Remplacer ce compte',
    warning:
      'Remplacer ce compte supprimera de cet appareil votre phrase de récupération, votre nom et votre profil actuels. Si vous n’avez pas sauvegardé la phrase, le compte et ses fonds pourraient être irrécupérables.',
    warningNameOnly:
      'Remplacer ce compte supprimera de cet appareil votre nom et votre profil actuels.',
    typeLabel: 'Saisissez {word} pour continuer',
    word: 'REMPLACER',
    mismatch:
      'Cela ne correspond pas. Saisissez exactement le mot pour continuer.',
    replace: 'Remplacer ce compte',
  },
  newContactDialog: {
    lookup: {
      'clock':
        'La date et l’heure de cet appareil semblent incorrectes, cette adresse n’a donc pas pu être vérifiée. Vérifiez l’horloge et réessayez.',
      'not-published':
        'Cette adresse ne s’est pas encore publiée et ne peut donc pas recevoir de messages. Demandez à son propriétaire d’ouvrir l’application une fois.',
      'unreachable':
        'Impossible de joindre le serveur pour rechercher cette adresse. Réessayez dans un instant.',
      'refused':
        'Le serveur a renvoyé pour cette adresse une entrée qui n’est pas signée par elle, qui a expiré ou qui contredit une entrée déjà vue. Elle n’a pas été utilisée.',
      'messaging-off':
        'Votre propre compte est encore en cours de publication. Les contacts pourront être ajoutés une fois la messagerie activée.',
      'key-changed':
        'Avertissement de sécurité : la clé d’identité de cet identifiant a changé de façon inattendue et a été bloquée. N’ajoutez pas ce contact avant d’avoir vérifié la nouvelle clé hors bande.',
      'handle-revoked':
        'Avertissement de sécurité : cet identifiant a été définitivement révoqué par son propriétaire et ne peut pas être ajouté.',
      'keyChangedTitle': 'Clé d’identité modifiée',
      'handleRevokedTitle': 'Identifiant révoqué',
    },
    newContact: 'Nouveau contact',
    add: 'Ajouter',
    cancel: 'Annuler',
    startConversation: 'Démarrer une conversation',
    startConversationBtn: 'Démarrer la conversation',
    addContact: 'Ajouter le contact',
    addAndChat: 'Ajouter et discuter',
    contactAdded: 'Contact ajouté',
    composeEmail: 'Rédiger un e-mail',
    enterBitcoinCashAddress: 'Entrez une adresse (0x...) ou une adresse e-mail',
    enterAddress: 'Entrez une adresse (0x...) ou une adresse e-mail',
    enterAddressOrEmail: "Adresse, contact, {'@'}pseudo ou e-mail",
    existingContacts: 'Contacts existants',
    existingContact: 'Contact existant',
    clearContact: 'Effacer le contact',
    topicOptional: 'Sujet (facultatif)',
    topicPlaceholder: 'ex. projet-x, devis, support',
    loading: 'Recherche du contact',
    notFound: 'Non trouvé',
    found: 'Contact trouvé : {name}',
    ownAddress:
      "Il s'agit de votre propre adresse. Vous ne pouvez pas vous ajouter comme contact.",
    showMyQr: 'Afficher mon code QR',
    startEmail: 'Démarrer l’e-mail',
    startEmailThread:
      'Démarrer un fil e-mail vers {email} (via Passerelle Frank)',
    startEmailThreadAffordance:
      'Démarrer un fil e-mail vers {email} (via Passerelle Frank)',
    sendEmailViaGateway:
      'Rédiger et envoyer un e-mail sortant via la passerelle Frank',
    emailStartGatewayLoading:
      'Vérification de la passerelle e-mail de ce relais en cours. Patientez un instant et réessayez.',
    emailStartGatewayChanged:
      'La passerelle e-mail de ce relais a changé. Vérifiez et acceptez la nouvelle adresse dans les Paramètres avant de démarrer un fil e-mail.',
    emailStartGatewayError:
      'Impossible de joindre la passerelle e-mail de ce relais. Vérifiez votre connexion ou définissez une adresse de passerelle e-mail dans les Paramètres.',
    emailStartGatewayUnavailable:
      'Ce relais ne dispose pas de passerelle e-mail configurée. Définissez une adresse de passerelle e-mail dans les Paramètres pour envoyer des e-mails.',
    emailStartInvalidRecipient:
      'Saisissez une adresse e-mail valide avant de démarrer un fil e-mail.',
    emailStartInvalidGateway:
      'L’adresse de passerelle e-mail configurée n’est pas valide pour ce réseau. Mettez-la à jour dans les Paramètres et réessayez.',
    emailStartFailed:
      'Impossible de démarrer le fil e-mail. Vérifiez les paramètres de votre passerelle e-mail et réessayez.',
  },
  emailThread: {
    unverifiedPeerWarning:
      '⚠️ E-mail P2P direct : ce message provient directement de l’utilisateur Frank {address}, sans passerelle e-mail. Les destinataires externes ne recevront pas les réponses.',
    peerReplyHeading: 'Réponse P2P directe :',
    peerReplyWarning:
      'Les réponses sont envoyées directement au contact Frank {address}. Les destinataires externes dans À ou Cc ne les recevront pas par e-mail.',
    resetFeeToDefault: 'Rétablir les frais par défaut',
    gatewayBadge: '✉️ Passerelle e-mail (via Passerelle Frank)',
    unverifiedBadge: '⚠️ E-mail P2P direct (non vérifié)',
    collapseAll: 'Tout réduire',
    expandAll: 'Tout développer',
    participants: 'Participants',
    messageSingle: 'message',
    messagePlural: 'messages',
    to: 'À',
    cc: 'Cc',
    bcc: 'Cci',
    attachmentsCount: 'Pièces jointes ({count}) :',
    attachFiles: 'Joindre des fichiers',
    reply: 'Répondre',
    replyAll: 'Répondre à tous',
    replySender: 'Répondre à l’expéditeur',
    hideCc: '- CC',
    showCc: '+ CC',
    hideBcc: '- CCI',
    showBcc: '+ CCI',
    addRecipient: 'Ajouter un destinataire...',
    addCcRecipient: 'Ajouter un destinataire en copie...',
    addBccRecipient: 'Ajouter un destinataire en copie cachée...',
    subjectLabel: 'Objet :',
    subjectPlaceholder: 'Objet',
    writeMessagePlaceholder: 'Rédigez votre e-mail...',
    writeReplyPlaceholder: 'Rédigez votre réponse par e-mail...',
    quoteOriginal: 'Citer le message d’origine',
    preview: 'Aperçu',
    edit: 'Modifier',
    send: 'Envoyer',
    sendTooltip: 'Envoyer via la passerelle e-mail Frank (Ctrl+Entrée)',
    newDraftTitle: 'Nouveau fil de discussion e-mail',
    newDraftSubtitle:
      'Rédigez votre message ci-dessous. Frank l’acheminera via la passerelle e-mail Frank vers le destinataire par e-mail standard.',
    newEmail: 'Nouvel e-mail sortant',
    followUp: 'Brouillon de suivi',
    stampExplanation:
      'Distribué via la passerelle d’e-mails Frank. Le timbre couvre l’envoi et la protection anti-spam.',
    formatBold: 'Gras',
    formatItalic: 'Italique',
    formatHeading: 'Titre',
    formatQuote: 'Citation',
    formatCode: 'Code',
    formatBullet: 'Liste à puces',
    formatLink: 'Lien',
    showQuotedText: 'Afficher le texte cité',
    hideQuotedText: 'Masquer le texte cité',
  },
  newTopicDialog: {
    newTopic: 'Créer un nouveau sujet',
    enterTopic: 'Entrez le nom du sujet...',
    topicNameMinLength: 'Minimum 3 caractères',
    topicNameRules:
      'Seuls sont autorisés les caractères alphanumériques et les points',
    add: 'Ajouter',
    cancel: 'Annuler',
  },
  SettingPanel: {
    newContact: 'Nouveau contact',
    add: 'Ajouter',
    cancel: 'Annuler',
    contacts: 'Contacts',
    sendMonad: 'Envoyer des MON',
    receiveMonad: 'Recevoir des MON',
    profile: 'Profil',
    settings: 'Configuration',
    changeLog: 'Journal des modifications',
    showSeed: 'Montrer la phrase de passe',
    confirmSeed: 'Confirmer la phrase de récupération',
    panelLabel: 'Paramètres',
  },
  receiveBitcoinDialog: {
    close: 'Fermer',
    walletStatus: 'État du portefeuille',
    balanceUnavailable: 'Solde indisponible. Nouvelle tentative.',
    noFundsHint:
      'Votre solde est de 0. Envoyez des {ticker} à l’adresse ci-dessous pour alimenter votre portefeuille.',
    addressCopied: 'Adresse copiée dans le presse-papiers',
    failedLoadBalance: 'Impossible de charger le solde du portefeuille',
    unableCopyAddress: 'Impossible de copier l’adresse du portefeuille',
  },
  walletHistory: {
    ecashSend: {
      to: 'Envoyé à',
      status: {
        pending: 'En attente',
        sent: 'Envoyé',
        confirmed: 'Confirmé',
        conflicted: "N'a pas abouti",
      },
      conflicted:
        "N'a pas abouti : un autre de vos appareils a dépensé les mêmes pièces. Rien n'a été payé.",
      retry: 'Réessayer',
      retryNote:
        "Le renvoie à la même adresse, pour le même montant, depuis d'autres pièces.",
      retryUnconfirmed:
        "Renvoyé, mais le réseau ne l'a pas encore accepté. Il peut encore aboutir : ne le renvoyez pas.",
      retryFailed: "L'envoi n'a pas pu être réessayé pour le moment.",
    },
    transfers: 'Transferts',
    nativeTransfer: {
      loading: 'Lecture des transferts de ce portefeuille.',
      unavailable:
        'Les transferts n’ont pas pu être lus pour le moment. Ils s’afficheront de nouveau quand le réseau répondra.',
      received: 'Reçu',
      inBlock: 'Dans le bloc {height}.',
      status: {
        pending: 'En attente',
        confirmed: 'Confirmé',
      },
    },
    to: 'À',
    contract: 'Contrat',
    details: 'Détails',
    intended:
      'Il s’agit du montant demandé. Le paiement complet n’est pas encore confirmé.',
    includedAt: 'Dans un bloc le {date}.',
    notYetInBlock: 'Pas encore dans un bloc.',
    transaction: 'Transaction {number}',
    cancellationTransaction: 'Annulation',
    cancelledOutcome:
      "L'échange expiré a été annulé sur {network}. Rien n'a été envoyé ; seuls les frais de réseau ont été payés.",
    change: 'Monnaie rendue à votre portefeuille ({count})',
    changeNote:
      'Ce qui restait après le paiement, déplacé vers vos propres comptes. Cela ne fait pas partie du montant envoyé.',
    changeTransaction: 'Monnaie {number}',
    purpose: {
      'stamp': 'Timbre de message',
      'contact-payment': 'Paiement à un contact',
      'forum': 'Brûlage pour un message du forum',
      'group-write': "Frais d'écriture dans un groupe",
      'consolidation': "Petites pièces regroupées dans l'un de vos comptes",
      'cancellation': 'Échange expiré annulé',
      'transfer': 'À',
    },
    merged: '{count} pièces regroupées',
    feeOnly: "Rien n'a été envoyé ; seuls les frais de réseau ont été payés",
    stamp: 'Timbre de message {amount} {unit}',
    fee: 'Frais de réseau {amount} {unit}',
    noted: 'Lu dans les notes que vos appareils partagent entre eux.',
    receivedPayment: 'Paiement reçu',
    receivedStamp: 'Reçu',
    deposit: 'Reçu de',
    depositToken: '{symbol} reçu de',
    depositsUnread:
      'Les dépôts venus d’en dehors de Frank n’ont pas pu être lus sur le réseau pour l’instant. Ils s’afficheront quand il répondra.',
    depositNote: 'Lu dans le bloc {block} du réseau.',
    receivedClaimed:
      'Le montant indiqué par l’expéditeur. Il n’est pas encore confirmé sur le réseau.',
    receivedPartial:
      '{amount} {unit} sur les {claimed} {unit} indiqués sont arrivés pour l’instant.',
    receivedStatus: {
      'pending': 'En cours d’arrivée',
      'received': 'Reçu',
      'not-received': 'Non reçu',
      'unverifiable': 'Vérification impossible pour l’instant',
      'failed': 'Échoué',
    },
    status: {
      confirmed: 'Confirmé',
      included: 'Envoyé',
      reverted: 'Annulé par le réseau',
      partial: 'Partiellement traité',
      pending: 'En attente',
      missing: 'En attente du réseau',
      superseded: 'Nonce utilisé',
      unknown: 'Vérification du paiement',
      failed: 'Échoué',
      cancelled: 'Annulé',
    },
    memberStatus: {
      'included-success': 'Confirmée',
      'included-revert': 'Annulée par le réseau',
      'pending': 'En attente',
      'missing': 'Pas encore sur le réseau',
      'superseded': 'Nonce utilisé',
      'unknown': 'Non confirmée',
    },
  },
  nativeOperation: {
    title: 'Résultat du transfert',
    listTitle: 'Transferts natifs',
    intendedAmount: 'Montant prévu pour le destinataire',
    processing: 'Vérification du résultat du transfert initial…',
    submitting: 'Envoi en cours sur {network}…',
    included: 'Envoyé sur {network}.',
    changeSettlingOne:
      'Le rendu de la monnaie est en cours ({confirmed} transaction confirmée sur {total}).',
    changeSettling:
      'Le rendu de la monnaie est en cours ({confirmed} transactions confirmées sur {total}).',
    reverted:
      'La transaction du destinataire a été annulée par le réseau {network}. Des frais de réseau peuvent avoir été payés.',
    partial:
      'Certaines transactions de financement sont incluses sur {network} ; le paiement au destinataire n’est pas enregistré comme inclus.',
    pending: 'Dans le mempool sur {network} : envoyé, en attente d’un bloc.',
    sendingOne:
      'Envoi en cours sur {network}… {confirmed} transaction confirmée sur {total}.',
    sending:
      'Envoi en cours sur {network}… {confirmed} transactions confirmées sur {total}.',
    missing:
      'Envoi en cours sur {network} : en attente d’un bloc. Il est proposé de nouveau au réseau jusqu’à ce qu’il y soit inclus.',
    superseded:
      '{network} n’a plus ce transfert, et son compte l’a dépassé : il a été inclus plus tôt ou une autre transaction a pris sa place. Il n’est plus proposé.',
    watching:
      'Surveillance du réseau en cours. Ceci se met à jour dès que le transfert est dans un bloc.',
    unknown:
      'Le résultat du paiement reste indéterminé sur {network}. Des fonds peuvent avoir été transférés.',
    cancelled: 'Transfert non signé annulé.',
    feecomplete: 'Frais de réseau observés : {amount} {unit}',
    feepartial: 'Frais observés à ce stade (partiels) : {amount} {unit}',
    feeunknown: 'Frais de réseau observés indisponibles.',
    block: 'Bloc {block}',
    syncNotShared: 'Pas encore partagé avec vos autres appareils.',
    syncShared: 'Envoyé à vos autres appareils.',
    syncFailed:
      'L’envoi à vos autres appareils n’a pas encore abouti. Il sera retenté ; votre paiement n’est pas concerné.',
    recoveryUnavailable: 'La reprise est actuellement indisponible.',
    reviewHeld: 'Cette vérification ne permet pas d’envoyer un autre paiement.',
    unsupported:
      'L’historique des transferts natifs est indisponible pour ce portefeuille.',
    unavailable: 'Les informations du transfert natif sont indisponibles.',
    empty: 'Aucun transfert natif conservé.',
    viewTransfer: 'Voir le transfert',
    contractCall: 'Appel de contrat (un échange ou son approbation)',
    back: 'Retour',
    stale:
      'Le compte ou la page a changé. Consultez le transfert initial depuis son portefeuille.',
  },
  sendAddressDialog: {
    sendToAddress: "Envoyer vers l'adresse",
    enterBitcoinCashAddress: "Saisissez l'adresse de destination...",
    enterAmount: 'Saisissez le montant ({unit})',
    enterAmountNoUnit: 'Saisissez le montant',
    amountMustBePositive: 'Saisissez un montant supérieur à 0.',
    amountInvalid: 'Saisissez un montant valide.',
    amountTooLarge: 'Le montant est trop élevé pour ce réseau.',
    cancel: 'Annuler',
    send: 'Envoyer',
    review: 'Vérifier',
    reviewTitle: 'Vérifier le transfert',
    network: 'Réseau',
    recipient: 'Destinataire',
    amount: 'Montant',
    estimatedFee: 'Frais estimés',
    feeUnavailable: 'Indisponible',
    feeEstimating: 'Estimation…',
    feeUnavailableBecause: 'Impossible à estimer : {reason}',
    refused: 'Le réseau a refusé cette transaction. Rien n’a été envoyé.',
    feeChanged:
      'Les frais de réseau ont augmenté. Rien n’a été envoyé. Vérifiez les nouveaux frais et confirmez à nouveau.',
    maxTotal: 'Montant + frais de réseau',
    maxTotalWithFee: '{amount} {unit} (+ frais de réseau)',
    sendMax: 'Max',
    sendMaxUnavailable: 'Impossible de calculer le montant maximal : {reason}',
    belowMinimum:
      'C’est moins que le plus petit paiement de {amount} : dix fois les frais de réseau pour le déplacer, afin que le destinataire puisse le dépenser. Rien n’a été signé ni envoyé : envoyez au moins {amount}.',
    maxBelowMinimum:
      'Le maximum que vous pouvez envoyer maintenant ({max}) est inférieur au plus petit paiement de {amount} : dix fois les frais de réseau pour le déplacer. Rien n’a été signé ni envoyé.',
    irreversibleWarning:
      'Les transactions sur la blockchain sont irréversibles. Vérifiez le destinataire et le réseau avant de confirmer.',
    editTransfer: 'Modifier',
    confirmAndSend: 'Confirmer et envoyer',
    definitelyNotBroadcast:
      "La transaction n'a pas été diffusée. Aucun fond n'a été transféré.",
    potentiallyBroadcast:
      'La transaction a été signée ({txHash}) et a peut-être été diffusée. Vérifiez votre solde ou le statut de la transaction avant de réessayer.',
    invalidTransfer:
      'Saisissez une adresse Monad et un montant de MON valides.',
    walletCheckpointUnavailable:
      "Le portefeuille ne peut pas s'ouvrir sur ce réseau : le relais n'indique pas le bloc de référence dont ce réseau a besoin. Rien n'a été envoyé.",
    walletIdentityUnverified:
      "Le portefeuille ne peut pas s'ouvrir sur ce réseau : la chaîne du relais ne correspond pas au bloc de référence du réseau. Une chaîne locale peut avoir besoin d'un nouveau bloc de référence. Rien n'a été envoyé.",
    walletRouteUnavailable:
      "Le portefeuille ne peut pas s'ouvrir sur ce réseau : votre relais ne le dessert pas. Rien n'a été envoyé.",
    walletUnreachable:
      "Le portefeuille ne peut pas joindre ce réseau pour l'instant. Réessayez dans un moment. Rien n'a été envoyé.",
    walletOpenFailed:
      "Le portefeuille n'a pas pu s'ouvrir sur ce réseau. Rien n'a été envoyé.",
    failedSendTransaction: 'Échec de l’envoi de la transaction Monad',
  },
  sendContactDialog: {
    noFeeQuote: 'Ce portefeuille ne donne pas d’estimation des frais.',
    available: 'Disponible pour ce paiement : {amount}',
    title: 'Envoyer au contact',
    selectContact: 'Sélectionner un contact',
    searchContacts: 'Rechercher des contacts...',
    selectedContact: 'Contact sélectionné',
    changeContact: 'Modifier',
    noContactsFound: 'Aucun contact trouvé',
    enterAmount: 'Entrez le montant ({unit})',
    amount: 'Montant',
    memo: 'Mémo (facultatif)',
    reviewTransfer: 'Vérifier le transfert',
    recipient: 'Destinataire',
    stealthNotice:
      'Payé vers une adresse à usage unique que seul ce contact peut dépenser. Un message indique à son portefeuille où se trouve l’argent.',
    confirmAndSend: 'Confirmer et envoyer',
    sending: 'Envoi en cours...',
    cancel: 'Annuler',
    back: 'Retour',
    edit: 'Modifier',
    invalidAmount: 'Veuillez saisir un montant valide',
    missingSpendKey:
      'Le contact ne possède pas de clé publique furtive enregistrée',
    sent: 'Paiement envoyé',
    pending:
      'Paiement enregistré. Son message est encore en cours de livraison ; il est payé à l’arrivée du message. Ne l’envoyez pas une seconde fois.',
    notSent: 'Le paiement n’a pas pu être effectué. Rien n’a été envoyé.',
    heldAfterError:
      "Le paiement est signé et réservé, et son message n'a pas pu être envoyé pour l'instant. Il n'est jamais payé deux fois. Si le message apparaît dans la conversation avec ce contact, réessayez-le là ; sinon, ouvrez « Paiements à des contacts en cours » sur la page du portefeuille, où le portefeuille termine le paiement ou, si rien n'en a été envoyé, le libère sans rien payer.",
    released:
      'Ce paiement a été annulé avant que quoi que ce soit ne soit envoyé. Rien n’a été payé ; refaites le paiement.',
    messageEnded:
      'Le paiement est enregistré, et son message n’a pas pu être livré. Ouvrez la discussion avec ce contact et réessayez le message : rien n’a été payé, et rien n’est payé deux fois.',
    tooLarge:
      'Ce paiement dépasse ce qu’un seul paiement à un contact peut transporter (environ {max} {unit}) ; envoyez-le en plusieurs fois.',
    stamp: 'Timbre du message',
    total: 'Total (paiement, timbre et frais de réseau)',
    minimum:
      'Le plus petit paiement est de {amount} : dix fois les frais de réseau pour le déplacer, afin que votre contact puisse toujours le dépenser.',
    belowMinimum:
      'C’est moins que le plus petit paiement de {amount}. Votre contact ne pourrait pas le déplacer pour moins d’un dixième de sa valeur : payez au moins {amount}.',
  },
  contactBookDialog: {
    close: 'Fermer',
    contacts: 'Contacts',
    addContact: 'Ajouter un contact',
    search: 'Recherche...',
    myQrCode: 'Mon code QR d’identité',
    empty:
      'Aucun contact pour l’instant. Ajoutez-en un avec le bouton + ci-dessus.',
    pickContact: 'Choisissez un contact dans la liste.',
  },
  contactItem: {
    address: 'Adresse',
    inboxPrice: 'Prix du timbre', //?Inbox Price
    notFound: 'Non trouvé',
  },
  identities: {
    title: 'Identités',
    subtitle:
      'Issues de votre même sauvegarde de récupération — contacts et discussions séparés, soldes de portefeuille partagés par réseau.',
    addIdentity: 'Ajouter une identité',
    active: 'Active',
    mainnet: 'Mainnet',
    testnet: 'Testnet',
    slotNumber: 'Identité n°{slot}',
    createTitle: 'Créer une nouvelle identité',
    nameLabel: 'Nom de l’identité',
    namePlaceholder: 'Travail, Personnel, Testnet…',
    networkLabel: 'Réseau',
    networkSwitchableHint:
      'Vous pouvez basculer n’importe quelle identité entre Mainnet et Testnet plus tard. Toutes les identités partagent votre solde de portefeuille par réseau.',
    switchToTestnet: 'Passer sur Testnet',
    switchToMainnet: 'Passer sur Mainnet',
    networkSwitchTitle: 'Passer « {label} » sur {network} ?',
    networkSwitchStorageBody:
      'Cette identité se connectera au serveur {network} et basculera vers sa liste locale distincte de messages et de contacts pour {network}. Vos messages et contacts enregistrés sur {otherNetwork} restent conservés si vous revenez en arrière.',
    networkSwitchProfileBody:
      'Si cette identité possède déjà un profil sur {network}, il sera chargé depuis le serveur ; sinon, vous pourrez créer un profil sur {network}.',
    networkSwitchWalletBody:
      'Toutes vos identités partagent votre solde de portefeuille {network}.',
    confirmNetworkSwitch: 'Passer sur {network}',
    customRelayLabel: 'URL de relais personnalisée (facultatif)',
    customRelayHint: 'Laissez vide pour utiliser {url}',
    invalidRelayUrl: 'Saisissez une URL de relais http:// ou https:// valide.',
    legacyAccountUnsupported:
      'Les identités supplémentaires nécessitent une sauvegarde de compte plus récente — ce compte ne prend actuellement en charge qu’une seule identité.',
    switchFailed:
      'Impossible de changer d’identité pour le moment. Veuillez réessayer.',
    cancel: 'Annuler',
    createAndSwitch: 'Créer et basculer',
    switchIdentity: 'Changer d’identité',
    switchIdentityWithUnread: 'Changer d’identité ({count} non lus)',
    unreadCount: '{count} non lus',
    scanForIdentities: 'Rechercher des identités',
    scanning: 'Recherche…',
    scanFoundOne: '1 identité trouvée.',
    scanFoundMany: '{count} identités trouvées.',
    scanFoundNone: 'Aucune autre identité trouvée.',
    scanFailed:
      'Impossible de rechercher des identités pour le moment. Veuillez réessayer.',
  },
  settings: {
    title: 'Paramètres',
    back: 'Retour',
    openMenu: 'Ouvrir le menu',
    appearance: 'Apparence',
    security: 'Sécurité',
    autoLockTitle: 'Verrouillage automatique après inactivité',
    autoLockHint:
      'Efface automatiquement vos clés de la mémoire et verrouille votre portefeuille en cas d’inactivité.',
    autoLock5Min: '5 minutes',
    autoLock15Min: '15 minutes',
    autoLock30Min: '30 minutes',
    autoLockNever: 'Jamais',
    lockNow: 'Verrouiller maintenant',
    lockNowHint:
      'Effacer immédiatement vos clés actives de la mémoire et verrouiller cette session.',
    changePasswordTitle: 'Mot de passe du portefeuille',
    changePasswordHint:
      'Modifiez le mot de passe utilisé pour déverrouiller votre portefeuille dans ce navigateur.',
    currentPasswordLabel: 'Mot de passe actuel',
    newPasswordLabel: 'Nouveau mot de passe (au moins 12 caractères)',
    confirmNewPasswordLabel: 'Confirmer le nouveau mot de passe',
    changePasswordAction: 'Changer le mot de passe',
    changePasswordSuccess: 'Mot de passe du portefeuille mis à jour.',
    changePasswordWrongCurrent: 'Le mot de passe actuel est incorrect.',
    changePasswordTooShort:
      'Le nouveau mot de passe doit contenir au moins 12 caractères.',
    changePasswordMismatch: 'Les nouveaux mots de passe ne correspondent pas.',
    changePasswordFailed:
      'Impossible de mettre à jour le mot de passe. Veuillez réessayer.',
    networking: 'Réseau',
    contactRefreshInterval:
      'Fréquence de rafraîchissement des contacts (minutes)',
    contactRefreshIntervalHint:
      'Intervalle entre mise à jour des contacts (minutes)', //? Interval between contact updates (minutes)
    darkMode: 'Mode Nuit/Sombre',
    colorScheme: { system: 'Système', light: 'Clair', dark: 'Sombre' },
    themeTitle: 'Pierre de thème',
    themeLabels: {
      carnelian: 'Cornaline',
      lapis: 'Lapis-lazuli',
      bloodstone: 'Héliotrope',
      onyx: 'Onyx',
      sardonyx: 'Sardonyx',
      classic: 'Classique',
    },
    themeTaglines: {
      rapture: 'Minuit, ivoire et or chaud',
      carnelian: 'Cire à cacheter romaine et ambre terre cuite',
      lapis: 'Outremer céleste profond et pyrite dorée',
      bloodstone: 'Jaspe vert sombre et cramoisi oxyde de fer',
      onyx: 'Noir intense à fort contraste et argent poli',
      sardonyx: 'Strates de camée : acajou et crème du désert',
      classic: 'Violet orchidée et menthe d’origine',
    },
    uiScaleTitle: 'Taille d’affichage (Zoom de l’interface)',
    uiScaleHint:
      'Le mode Auto adapte l’interface aux écrans mobiles même si le navigateur force un affichage bureau.',
    uiScaleAuto: 'Auto (Recommandé)',
    uiScale85: '85 %',
    uiScale100: '100 %',
    uiScale115: '115 %',
    uiScale130: '130 %',
    uiScale150: '150 %',
    languageSelectorCaption: 'Langue',
    networkSettings: 'Paramètres réseau et passerelle',
    emailGatewayAddress: 'Adresse de la passerelle e-mail',
    emailGatewayFee:
      'Frais de timbre pour les e-mails entrants : {amount} {unit}. La passerelle prend en charge l’envoi et la vérification anti-spam.',
    emailGatewayFeeNoAmount:
      'Les e-mails entrants portent un timbre. La passerelle prend en charge l’envoi et la vérification anti-spam.',
    emailGatewayRelayLabel: 'Passerelle du relais :',
    emailGatewayChanged:
      'Le relais ou l’identité de sa passerelle e-mail a changé. Vérifiez la nouvelle adresse avant de l’utiliser.',
    emailGatewayChecking: 'Recherche de la passerelle e-mail de ce relais…',
    emailGatewayUnavailable:
      'Ce relais ne propose pas de passerelle e-mail. L’envoi d’e-mails nécessite une adresse définie manuellement.',
    emailGatewayOverrideHint: 'Adresse facultative pour le réseau sélectionné',
    acceptRelayGateway: 'Accepter la passerelle du relais',
    useRelayGateway: 'Utiliser la passerelle du relais',
    resetDefault: 'Rétablir par défaut',
    save: 'Enregistrer',
    gateways: 'Passerelles',
    identities: 'Identités',
    networkModeTitle: 'Environnement réseau & Chaînes',
    activeIdentityNetwork: 'Réseau de l’identité active',
    activeRelayServer: 'Serveur relais',
    manageIdentities: 'Gérer les identités',
    testnetMode: 'Mode Testnet',
    mainBalanceNetwork: 'Solde principal',
    messagingNetwork: 'messages et timbres sur {network}',
    messagingNetworkOnly: 'messages sur {network}',
    testnetActiveBanner:
      'Le réseau de test est actif sur {network} et tous les réseaux de règlement secondaires.',
    mainnetActiveBanner:
      'Le réseau principal est actif. De vrais actifs sont utilisés pour les transactions et règlements.',
    networkModeHint:
      'Basculez n’importe quelle identité entre Mainnet et Testnet dans Identités. Chaque réseau conserve ses propres messages et contacts enregistrés, tandis que toutes les identités partagent votre solde de portefeuille par réseau.',
    supportedChainsTitle: 'Réseaux de règlement pris en charge',
    chainSendReceive: 'Envoi et réception',
    chainUnsupported: 'Non pris en charge',
    chainRelayUnavailable: 'Indisponible via ce relais',
    notificationFeeThresholdAvu: 'Seuil de frais de notification (AVU)',
    notificationFeeThresholdAvuHint:
      'Valeur minimale de timbre en AVU (1 AVU = 1 kWh, ex. 0,01 AVU) requise pour déclencher une notification push (les messages inférieurs à ce seuil sont quand même livrés silencieusement dans votre boîte de réception)',
    allowContactNotificationBypass:
      'Autoriser les contacts de confiance à vous notifier sans timbre',
    requireStampFromStrangers:
      'Exiger un timbre des personnes qui ne sont pas dans vos contacts',
    requireStampFromStrangersHint:
      'Les personnes dans vos contacts peuvent toujours vous écrire gratuitement.',
    coldVaultTitle: 'Coffre de balayage automatique (Cold-Wallet)',
    coldVaultSubtitle:
      'Transférez automatiquement les timbres et paiements entrants dépassant votre plafond chaud directement (en 1 saut) vers une adresse externe MetaMask, Phantom ou Ledger.',
    coldVaultEnabled: 'Activer le balayage automatique vers coffre froid',
    coldVaultAddressLabel: 'Adresse du coffre externe (EVM / Solana)',
    coldVaultAddressHint:
      'Adresse de portefeuille matériel ou navigateur (0x... ou Solana base58) recevant les fonds excédentaires',
    coldVaultUseAddress: 'Utiliser cette adresse',
    coldVaultAddressUnconfirmed:
      'Pas encore enregistrée : confirmez-la avec « Utiliser cette adresse ».',
    coldVaultConfirmTitle: 'Envoyer les fonds balayés à cette adresse ?',
    coldVaultConfirmBody:
      'Vérifiez chaque caractère avec votre portefeuille coffre. Les fonds envoyés à une mauvaise adresse sont irrécupérables.',
    coldVaultConfirmTitleAndEnable:
      'Envoyer les fonds balayés à cette adresse et activer le balayage ?',
    coldVaultConfirmBodyAndEnable:
      'Vérifiez chaque caractère avec votre portefeuille coffre. Les fonds envoyés à une mauvaise adresse sont irrécupérables. Le balayage commence dès votre confirmation.',
    coldVaultAddressStillStored:
      'Les balayages vont toujours à l’adresse enregistrée tant que vous ne la retirez pas.',
    coldVaultRemoveAddress: 'Retirer l’adresse du coffre',
    coldVaultRemoveTitle: 'Retirer l’adresse du coffre ?',
    coldVaultRemoveBody:
      'Le balayage est désactivé et plus rien n’est envoyé à cette adresse. Le plafond reste inchangé.',
    coldVaultConfirmChain: 'Chaîne',
    coldVaultChainEvm: 'EVM',
    coldVaultChainSolana: 'Solana',
    coldVaultConfirmCancel: 'Annuler',
    coldVaultMaxHotBalanceLabel:
      'Plafond maximal du portefeuille chaud ({unit})',
    coldVaultMaxHotBalanceHint:
      'Par défaut : 1 500 {unit} (~150 AVU, déclenchement avec hystérésis +20 % à 1 800 {unit})',
    profileRowCaption: 'Modifier et partager votre profil',
    invalidRefreshInterval: 'Saisissez un nombre de minutes supérieur à 0.',
    invalidNotificationFeeThreshold:
      'Saisissez un montant égal ou supérieur à 0.',
  },
  profile: {
    sectionLabel: 'Section du profil',
    additionalDetails: 'Détails supplémentaires',
    name: 'Nom affiché',
    seedEntry: 'Phrase de récupération',
    importSeed: 'Rappel des mémoires perdues', //? Recover past memories
    invalidSeed: 'Ce n’est pas une phrase de récupération valide.',
    nameHint: 'Identifiant tel que vu par vos correspondants',
    enterSeed: 'Entrez votre phrase de récupération...',
    nameBlank:
      'Saisissez un nom : il ne peut pas être vide ni ne contenir que des espaces.',
    nameTooLong: 'Le nom est trop long : {max} caractères au maximum.',
    nameForbiddenCharacters:
      'Le nom contient des caractères non autorisés. Supprimez les retours à la ligne et autres caractères de contrôle.',
    nameInvalidUnicode:
      'Le nom contient un caractère invalide. Supprimez-le ou collez du texte brut.',
    bio: 'Biographie',
    bioHint: 'Courte biographie telle que vue par vos correspondants',
    uploadAvatar: 'Télécharger un avatar',
    avatarPreview: 'Photo de profil',
    username: 'Identifiant',
    usernameHint:
      'Identifiant unique (3 à 32 caractères, lettres minuscules, chiffres, tirets, tirets bas)',
    invalidUsername:
      "L'identifiant doit comporter entre 3 et 32 caractères et ne contenir que des lettres minuscules, chiffres, tirets et tirets bas.",
    usernameTaken: 'Cet identifiant est déjà pris. Choisissez-en un autre.',
    usernameNotPublished:
      "Votre compte n'est pas encore publié sur le relais. Attendez que la messagerie soit active, puis enregistrez à nouveau.",
    usernameUnavailable:
      "L'identifiant n'a pas pu être défini : le relais est injoignable ou a refusé la demande. Réessayez.",
    usernameConfirmedTitle: 'Identifiant confirmé par le relais',
    usernameNoWallet:
      'Déverrouillez votre compte avant de définir un identifiant : la demande doit être signée par lui.',
    usernameNotHeld:
      "Votre identifiant enregistré n'est pas détenu par ce compte sur le relais. Ouvrez votre profil pour savoir pourquoi.",
    usernameStillHeld:
      "Ce compte détient {username}. Un identifiant ne peut pas être abandonné : il reste le vôtre jusqu'à ce que vous en preniez un autre.",
    nameStartsWithAt:
      "Un nom ne peut pas commencer par {'@'}. Définissez votre identifiant dans le champ Identifiant.",
    location: 'Localisation',
    locationHint: 'Où vous vous situez (facultatif)',
    links: 'Liens et réseaux',
    addLink: 'Ajouter un lien',
    removeLink: 'Supprimer le lien',
    linkType: 'Plateforme / Type',
    linkUrl: 'URL ou identifiant',
    linkLabel: 'Libellé (facultatif)',
    linkTypeWebsite: 'Site web / Blog',
    linkTypeX: 'X (Twitter)',
    linkTypeGithub: 'GitHub',
    linkTypeNostr: 'Nostr',
    linkTypeTelegram: 'Telegram',
    linkTypeDiscord: 'Discord',
    linkTypeOther: 'Autre',
    unnamed: 'Sans nom',
    accountType: 'Type de compte',
    accountTypeHint:
      'Déclarez si ce compte représente une personne, un bot, un service ou une organisation',
    accountTypePerson: 'Personne',
    accountTypeBot: 'Bot',
    accountTypeService: 'Service',
    accountTypeOrganization: 'Organisation',
    botRole: 'Rôle du bot / service',
    botRoleHint: 'Rôle spécialisé pour ce compte automatisé',
    botRoleGeneric: 'Générique',
    botRoleAssistant: 'Assistant IA',
    botRoleFaucet: 'Robinet',
    botRoleGame: 'Arbitre de jeu / Croupier',
    botRoleBridge: 'Pont',
    botRoleMerchant: 'Marchand / Boutique',
    botRoleModerator: 'Modérateur',
    botRoleAnnouncer: "Diffuseur d'annonces",
    badgeOfficial: 'Officiel',
    badgeOfficialBot: 'Bot Officiel',
    badgeOfficialService: 'Service Officiel',
    badgeBot: 'Bot',
    badgeService: 'Service',
    badgeAi: 'IA Officielle',
    badgeFaucet: 'Robinet Officiel',
    badgeGame: 'Jeu',
    badgeOfficialGame: 'Jeu Officiel',
    badgeMerchant: 'Marchand',
    badgeOfficialMerchant: 'Marchand Officiel',
    badgeModerator: 'Modérateur',
    badgeOfficialModerator: 'Modo Officiel',
    badgeAnnouncer: 'Annonceur',
    badgeOfficialAnnouncer: 'Annonceur Officiel',
    badgeBridge: 'Pont',
    badgeOfficialBridge: 'Pont Officiel',
  },
  clearHistoryDialog: {
    cancel: 'Annuler',
    clear: 'Effacer',
    message:
      "Êtes-vous sûr de vouloir effacer tout l'historique des discussions avec",
  },
  deleteContactDialog: {
    message: 'Supprimer {name} et toutes les conversations avec ce contact ?',
    cancel: 'Annuler',
    delete: 'Supprimer le contact et les conversations',
    failed: 'La suppression de ce contact a échoué. Réessayez.',
  },
  deleteChatDialog: {
    cancel: 'Annuler',
    delete: 'Effacer',
    message:
      "Êtes-vous sûr de vouloir effacer tout l'historique des discussions avec",
    failed: 'La suppression de cette conversation a échoué. Réessayez.',
  },
  deleteMessageDialog: {
    cancel: 'Annuler',
    delete: 'Effacer',
    message: 'Êtes-vous sûr de vouloir effacer ce message ?',
  },

  imageDialog: {
    close: 'Fermer',
  },
  profileDialog: {
    copyStampAddress: 'Copier l’adresse de paiement',
    receiveUnavailable: 'Adresse indisponible',
    receiveScanPrompt: 'Scannez pour m’envoyer des {currency}.',
    receiveAddress: 'Recevoir des {currency}',
    stampWallet: 'Adresse de paiement',
    editProfile: 'Modifier le profil',
    accountChanged:
      'Votre compte a changé. Rouvrez le profil avant de l’enregistrer.',
    cancel: 'Annuler',
    update: 'Enregistrer le profil',
    republish: 'Republier',
    avatarTooLarge:
      "L'image de votre avatar est trop volumineuse, choisissez-en une plus petite.",
    unableContactRelay: 'Impossible de contacter le serveur relais.',
    pushingProfile: 'Envoi du nouveau profil...',
    profile: 'Profil',
    savedNotification: 'Profil mis à jour',
    identityQr: 'QR de contact',
    viewIdentityQr: 'Partager / QR ami',
    identityHeading: 'Votre identité Frank',
    identitySubheading:
      'Partagez ce code QR ou cette adresse avec vos amis pour qu’ils vous ajoutent à leurs contacts et vous envoient des messages chiffrés.',
    identityAddressLabel: 'Adresse de contact',
    identityExplanation:
      'Cette adresse canonique est publiée sur le serveur relais. Vos amis ajoutent cette adresse pour démarrer une conversation chiffrée de bout en bout avec vous.',
    receiveVsIdentityTitle: 'Adresse d’identité vs adresse de réception',
    receiveVsIdentityBody:
      'Votre adresse d’identité est utilisée pour les contacts, la messagerie et l’affichage du profil. Pour recevoir des fonds ou des jetons, utilisez votre adresse de réception.',
    receiveAddressHint:
      'Besoin de recevoir des pièces ou jetons ? Votre adresse de réception est gérée dans votre portefeuille.',
    goToWallet: 'Aller au portefeuille',
    scanPrompt: 'Scannez avec Rapture pour m’ajouter à vos contacts.',
  },
  seedPhraseDialog: {
    close: 'Fermer',
    cancel: 'Annuler',
    seedPhrase: 'Phrase de récupération',
    warningTitle: 'Avertissement de sécurité',
    warningBody:
      'Assurez-vous que personne ne regarde votre écran. Méfiez-vous du partage d’écran, des regards indiscrets, des captures d’écran et de l’historique du presse-papiers.',
    disclosureText:
      'Quiconque obtient votre phrase de récupération peut accéder à tous vos fonds et messages et les dérober définitivement.',
    revealButton: 'Révéler la phrase de récupération',
    hideButton: 'Masquer',
    copyButton: 'Copier',
    copied: 'Copié !',
    copiedToast: 'Phrase de récupération copiée dans le presse-papiers',
    keepPrivateNotice:
      'Gardez ceci secret. Ne partagez pas et ne faites pas de capture d’écran.',
  },
  transactionDialog: {
    stealthPayment: 'Paiement furtif',
    valueUnavailable: 'Valeur de transaction indisponible',
    transactionUnavailable: 'Transaction illisible',
    baseUnits: 'unités de base',
    stampState: {
      pending: 'Envoyé',
      mempool: 'Dans le mempool',
      paid: 'Payé',
      repaid: 'Payé à nouveau',
      reverted: 'Annulé par le réseau',
      failed: 'Échoué',
      unsent: 'Non payé',
    },
    backingTransactions: 'Transactions',
    totalStampPayment: 'Paiement total du timbre',
    totalBurnPayment: 'Total brûlé',
    totalBackingPayment: 'Total payé',
    stampPaymentN: 'Paiement du timbre {n}',
    burnPaymentN: 'Transaction de destruction {n}',
    burnedOnNetwork: 'Détruit sur le réseau (aucun destinataire)',
    noTransactions:
      'Aucune transaction associée n’est enregistrée pour ce message.',
    sentTo: 'À {address}',
    txId: 'ID de la transaction',
    txType: 'Type',
    txAddress: 'Adresse',
    txAmount: 'Montant',
    copyTxHash: 'Copier le hash de transaction',
    localChainNotice: 'Pile locale / shim de chaîne',
    txHashCopied: 'Hash de transaction copié dans le presse-papiers',
  },
  walletMaintenance: {
    developerTitle: 'Développeur',
    developerRevealed: 'Les options développeur sont affichées.',
    developerIntro:
      'Outils de vérification du portefeuille. Ils lisent et enregistrent ; ils ne signent, n’envoient ni ne déplacent jamais de fonds.',
    reconcileTitle: 'Rapprocher le portefeuille',
    reconcileDescription:
      'Relit toute votre boîte de réception, parcourt votre graine à la recherche des comptes utilisés et relit sur la chaîne chaque opération signée. Ce que le portefeuille avait manqué est enregistré.',
    reconcileStart: 'Rapprocher le portefeuille',
    reconcileRunning: 'Rapprochement…',
    reconcileStepMailbox: 'Lecture de la boîte de réception : {count} messages',
    reconcileStepSeed: 'Parcours de la graine et lecture des comptes',
    reconcileStepOperations: 'Lecture des opérations : {done} sur {total}',
    reconcileDone: 'Rapprochement terminé',
    reconcileUnavailable:
      'Le rapprochement n’est pas disponible pour ce portefeuille : {reason}',
    summaryNetwork: 'Réseau : {network}',
    summaryMessages: 'Messages lus : {count}',
    summaryMailboxIncomplete:
      'La lecture de la boîte s’est arrêtée avant la fin ; relancez-la pour lire la suite.',
    summaryCoinsAdded: 'Paiements reçus trouvés : {count}',
    summaryCoinsChanged: 'Paiements reçus mis à jour : {count}',
    summaryAccountsAdded: 'Comptes ajoutés à la liste des pièces : {count}',
    summaryOperations: 'Opérations lues : {count}, modifiées : {changed}',
    summaryNothingNew: 'Rien de nouveau : le portefeuille avait déjà tout.',
    summaryFailure: 'Inachevé ({step}) : {message}',
    earlierStateTitle:
      'Les données d’une version précédente du portefeuille ne sont pas lues',
    earlierStateBody:
      'Ce compte a des données de portefeuille enregistrées sous un ancien nom, que cette version ne lit plus. Vos fonds sont toujours sur la chaîne. Pour les retrouver, ouvrez Paramètres → À propos, touchez sept fois la version, puis lancez Développeur → Rapprocher le portefeuille. Ensuite, les anciennes données peuvent être supprimées dans les outils de développement du navigateur (IndexedDB) :',
  },
  notFound: {
    title: 'Page introuvable',
    message: "Il n'y a pas de page à cette adresse.",
    home: 'Aller à Frank',
  },
  about: {
    appName: 'Frank',
    title: 'À propos',
    menu: 'À propos et licences',
    tagline:
      'Messagerie privée et résistante au spam économique pour {network}.',
    checkForUpdates: 'Vérifier les mises à jour',
    checkingForUpdates: 'Vérification des mises à jour…',
    alreadyLatestVersion: 'Vous utilisez la dernière version.',
    updateCheckUnavailable:
      'Impossible de vérifier les mises à jour. Veuillez réessayer.',
    reloadAndClearCache: 'Recharger et vider le cache',
    clearCacheConfirm: 'Voulez-vous vraiment vider le cache et recharger ?',
    clearCacheConfirmAction: 'Confirmer',
    frankTitle: 'À propos de Frank',
    frankIntro:
      'Frank est une messagerie cryptographique décentralisée et souveraine conçue pour {network}, prolongeant et faisant évoluer le protocole Stamp. Elle combine des identités cryptographiques sans permission avec une résistance économique réelle au spam.',
    frankAccounts:
      'Les comptes sont des paires de clés secp256k1 générées localement sur votre appareil. Frank ne requiert aucun numéro de téléphone, adresse courriel ou fournisseur centralisé.',
    stampTitle:
      'Le protocole Stamp : la liberté d’expression n’est pas gratuite',
    stampIntro:
      'Plutôt que de s’en remettre à des gardiens centralisés ou à la surveillance pour filtrer le spam, le protocole Stamp introduit des incitations économiques directes dans la communication.',
    stampDMsTitle: 'Messages directs et remise rémunérée',
    stampDMsDesc:
      'Chaque message direct transporte une transaction de timbre sur la chaîne qui rémunère directement le destinataire via des adresses éphémères dérivées. Les expéditeurs paient pour votre attention, éliminant ainsi le spam indésirable.',
    stampTopicsTitle: 'Diffusion de sujets et pondération par combustion',
    stampTopicsDesc:
      'Les publications publiques et les votes brûlent du {unit} vers une adresse irrécupérable, conférant un poids économique prouvable aux débats publics sans modération centrale.',
    stampPrivacyTitle: 'Chiffrement de bout en bout',
    stampPrivacyDesc:
      'Tous les contenus des messages sont chiffrés de bout en bout. Les relais fédérés CashWeb valident les transactions de timbre et acheminent les enveloppes sans jamais avoir accès au texte en clair.',
    badgeMonad: 'Monad',
    badgeLotus: 'Lotus',
    badgeStamp: 'Protocole Stamp',
    badgeEncrypted: 'Chiffré de bout en bout',
    badgePermissionless: 'Identité sans permission',
    thirdPartyTitle: 'Logiciels tiers',
    dklsName:
      'Bibliothèque de signature à deux parties DKLs23 (Silence Laboratories)',
    dklsModified:
      'Frank inclut une version modifiée de la bibliothèque DKLs23 de Silence Laboratories. Le projet Frank l’a modifiée le {date}, de façon indépendante et sans aucune participation de Silence Laboratories.',
    dklsChanges:
      'Ce qui a été modifié : une session de signature est liée à un seul message, et la pré-signature à adaptateur à deux parties a été ajoutée.',
    dklsNonCommercial:
      'Ce composant ne peut être utilisé qu’à des fins non commerciales. La licence MIT de Frank ne s’y applique pas.',
    dklsSource:
      'Le code source de la bibliothèque modifiée se trouve dans le dépôt de Frank, dans le dossier {path}.',
    licenseHeading: 'Licence de la bibliothèque DKLs23',
    licenseIntro:
      'Le texte intégral de la licence, avec ses conditions et son avertissement, tel que publié par Silence Laboratories (en anglais uniquement) :',
  },
  swap: {
    interfaceFee: 'Frais Frank ({rate})',
    venueNote:
      'Déploiement de test géré par {maintainer}, et non par Uniswap Labs',
    pay: 'Vous payez',
    payToken: 'Jeton utilisé pour payer',
    receive: 'Vous recevez',
    receiveToken: 'Jeton reçu',
    switchTokens: 'Inverser les deux jetons',
    available: 'Disponible',
    balance: 'Solde',
    max: 'MAX',
    otherAccounts:
      '{amount} de plus dans les autres comptes de ce portefeuille',
    testToken: 'jeton de test',
    reviewMove:
      '{amount} {unit} seront d’abord déplacés de vos autres comptes vers votre compte principal, qui effectue l’échange.',
    reviewStale:
      'Le prix n’a pas pu être actualisé. Nouvel essai en cours ; vous pourrez confirmer une fois le prix à jour.',
    progressRecovering:
      'Finalisation d’une transaction précédente de ce portefeuille…',
    rate: 'Taux',
    priceImpact: 'Impact sur le prix',
    poolFee: 'Frais du pool',
    minimumReceived: 'Minimum reçu',
    networkFee: 'Frais de réseau',
    networkFeeKnown: '{fee} {unit}',
    networkFeePartial:
      '{fee} {unit} pour les approbations ; les frais de l’échange lui-même seront connus après leur confirmation',
    reviewPaySame:
      'Vous payez {amount} {asset} + {fee} {unit} de frais de réseau = {total} {unit}.',
    reviewPayOther:
      'Vous payez {amount} {asset} + {fee} {unit} de frais de réseau.',
    reviewPayPartial:
      'Vous payez {amount} {asset} + {fee} {unit} de frais de réseau pour les approbations, plus les frais de réseau de l’échange lui-même, affichés après leur confirmation.',
    reviewPayNoFee:
      'Vous payez {amount} {asset}, plus des frais de réseau qui n’ont pas encore pu être estimés.',
    reviewReceive:
      'Vous recevez environ {receive} {asset}. Si vous deviez recevoir moins de {minimum} {asset}, l’échange est annulé et vous gardez ce avec quoi vous payiez.',
    resultPaidSame:
      'Vous avez payé {amount} {asset} + {fee} {unit} de frais de réseau = {total} {unit}.',
    resultPaidOther:
      'Vous avez payé {amount} {asset} + {fee} {unit} de frais de réseau.',
    resultPaidFeeOnly:
      'Vous avez payé {fee} {unit} de frais de réseau et rien d’autre.',
    warnFeeLarger:
      'Les frais de réseau sont supérieurs au montant que vous échangez.',
    warnFeeShare:
      'Les frais de réseau représentent environ {percent} % du montant que vous échangez.',
    networkFeeLater: 'estimés après l’approbation',
    approval: 'Approbation',
    approvalNeeded:
      'D’abord {count} transaction(s) d’approbation, pour exactement ce montant de {asset}',
    slippage: 'Tolérance de glissement',
    slippageCustom: 'Glissement personnalisé, en pourcentage',
    enterAmount: 'Saisissez un montant',
    review: 'Vérifier l’échange',
    reviewTitle: 'Confirmer cet échange',
    reviewNote:
      'Le prix est vérifié à nouveau à la confirmation. L’échange expire {seconds} secondes après la signature.',
    back: 'Retour',
    confirm: 'Confirmer l’échange',
    newSwap: 'Nouvel échange',
    progressConsolidating: 'Transfert des fonds vers le compte d’échange…',
    progressApproving: 'Approbation du montant exact ({step} sur {of})…',
    progressSigning: 'Préparation et envoi de l’échange…',
    progressSubmitted: 'Envoyé. En attente de la confirmation du réseau…',
    progressKeepOpen:
      'Vous pouvez quitter cette page : l’échange est enregistré et apparaît dans les échanges récents.',
    resultConfirmed: 'Échange terminé',
    resultConfirmedDetail:
      'Reçu dans votre portefeuille, tel qu’enregistré sur la chaîne.',
    resultConfirmedUnknown:
      'L’échange est confirmé. Le montant reçu n’a pas pu être lu dans le reçu ; votre solde ci-dessous est à jour.',
    resultReverted: 'Échange non réalisé',
    resultRevertedSlippage:
      'Le prix a dépassé votre tolérance de glissement : l’échange a été annulé. Vous gardez vos fonds et n’avez payé que les frais de réseau.',
    resultRevertedDeadline:
      'L’échange est arrivé sur le réseau après son expiration : il a été annulé. Vous gardez vos fonds et n’avez payé que les frais de réseau.',
    resultRevertedOther:
      'Le réseau a rejeté l’échange. Vous gardez vos fonds et n’avez payé que les frais de réseau.',
    resultRevertedTokenTransfer:
      'Le jeton n’a pas pu être prélevé de votre portefeuille (il en détenait moins que le montant, ou le jeton a refusé le transfert). Vous gardez vos fonds et n’avez payé que les frais de réseau.',
    resultCancelled: 'Échange expiré et annulé',
    resultCancelledDetail:
      'L’échange n’était pas dans un bloc avant son échéance, il ne pouvait donc qu’échouer. Frank l’a annulé au lieu de le renvoyer : rien n’a été échangé et vous gardez vos fonds. Seuls les faibles frais de l’annulation ont pu être prélevés.',
    resultPending: 'Envoyé, pas encore confirmé',
    resultPendingDetail:
      'Le réseau n’a pas encore confirmé cet échange. Il peut encore aboutir ; son état est mis à jour dans les échanges récents. Ne le renvoyez pas.',
    unavailableNetwork:
      'Aucun échange n’est disponible pour ce portefeuille sur ce réseau.',
    unavailableSolana:
      'Les échanges pour ce portefeuille Solana ne sont pas encore disponibles.',
    unavailableWallet:
      'Ce portefeuille ne peut pas encore échanger. Ouvrez-le et réessayez.',
    unavailableError:
      'L’échange n’a pas pu être chargé. Vérifiez votre connexion.',
    errorSameAsset: 'Choisissez deux jetons différents.',
    errorInsufficientBalance: 'Pas assez de {asset}',
    errorInsufficientForFee:
      'Pas assez de {asset} pour ce montant plus les frais de réseau',
    errorInsufficientNative:
      'Pas assez de la monnaie du réseau pour payer cet échange et ses frais.',
    errorNoRoute: 'Ces deux jetons ne peuvent pas être échangés ici.',
    errorNoLiquidity:
      'Le pool ne peut pas fournir ce montant. Essayez un montant plus petit.',
    errorPriceMoved:
      'Le prix a dépassé votre tolérance de glissement. Vérifiez le nouveau montant.',
    errorExpired:
      'L’échange a expiré avant d’être envoyé. Vérifiez-le à nouveau.',
    errorAllowance:
      'L’approbation pour ce montant est absente ou a expiré. Réessayez.',
    errorAccountBusy:
      'Une transaction précédente de ce portefeuille n’est pas encore confirmée. Réessayez dans un instant.',
    errorApprovalFailed:
      'L’approbation n’a pas été confirmée : rien n’a été échangé. Réessayez.',
    errorInsufficientToken:
      'Ce portefeuille détient moins du jeton que vous payez que ce montant. Rien n’a été envoyé.',
    errorTokenTransferFailed:
      'Le jeton n’a pas pu être prélevé de ce portefeuille : il en détient moins que ce montant, ou le jeton a refusé le transfert. Rien n’a été échangé.',
    errorAccountChanged: 'Le compte a changé. Vérifiez à nouveau l’échange.',
    errorQuote: 'Impossible d’obtenir un prix du réseau. Réessayez.',
    failureDiagnostic: 'Détails de l’échec : {stage} · {code}',
    errorExecution:
      'L’état de l’échange n’a pas pu être confirmé. Consultez les échanges récents avant de réessayer ; un échange envoyé peut encore aboutir.',
    warnHighImpact:
      'Ce montant est important pour ce pool : vous recevez nettement moins que le taux du marché.',
    status: {
      confirmed: 'Confirmé',
      pending: 'En attente',
      failed: 'Non réalisé',
      cancelled: 'Annulé',
    },
  },
  solanaSwap: {
    route: 'Itinéraire',
    enterAmount: 'Saisissez un montant à échanger',
    loading: 'Chargement de vos jetons Solana…',
    unsupportedTitle: 'Les échanges ne sont pas disponibles sur ce réseau',
    unsupportedBody:
      'Aucune plateforme d’échange n’est activée pour ce réseau Solana ; aucun devis ni échange n’est possible ici.',
    loadError: 'Impossible de charger vos jetons Solana.',
    pendingUnreadable:
      'L’enregistrement d’un échange en cours est illisible sur cet appareil ; on ne sait donc pas si un échange est encore en attente. Aucun nouvel échange ne peut être lancé ici tant que ce n’est pas résolu.',
    retry: 'Réessayer',
    venueTestnet:
      'Échange sur {venue}, {network} : des jetons de test sans valeur réelle.',
    venueMainnet:
      'Échange sur {venue}, {network}. Cet échange utilise des fonds réels.',
    payToken: 'Jeton que vous payez',
    receiveToken: 'Jeton que vous recevez',
    flip: 'Inverser les deux jetons',
    slippage: 'Tolérance de glissement',
    invalidAmount: 'Saisissez un montant avec au plus {decimals} décimales',
    rate: 'Taux',
    priceImpact: 'Impact sur le prix',
    minimumReceived: 'Au strict minimum',
    tradeFee: 'Frais du pool (inclus dans le taux)',
    networkFee: 'Frais de réseau',
    priorityFee: 'Frais de priorité',
    priorityFeeHint:
      'Fixés par la transaction pour être incluse plus vite ; facturés en entier si l’échange aboutit',
    accountRent: 'Dépôt pour ouvrir votre compte {token}',
    accountRentHint:
      'Payé une seule fois. Il reste sur votre propre compte et vous revient si vous le fermez un jour.',
    temporaryRent: 'Immobilisé pendant l’échange',
    temporaryRentHint:
      'Nécessaire dans votre portefeuille pendant l’échange ; la même transaction le restitue.',
    platformFee: 'Frais Frank ({percent} %)',
    platformFeeFromInput: 'Compris dans ce que vous payez.',
    platformFeeFromOutput: 'Déjà déduits de ce que vous recevez.',
    totalLeaving: 'Total quittant votre portefeuille',
    noPlatformFee: 'Frank n’ajoute aucuns frais à cet échange.',
    reviewSwap: 'Vérifier l’échange',
    reviewTitle: 'Vérifiez cet échange',
    reviewWhereTestnet:
      'Sur {venue}, sur {network}. Ce sont des jetons de test sans valeur réelle.',
    reviewWhereMainnet:
      'Sur {venue}, sur {network}. Des fonds réels sont utilisés.',
    netLine:
      'Au total : {give} quitte votre portefeuille et environ {get} arrive (jamais moins de {minimum}, sinon l’échange n’a pas lieu).',
    costWarning:
      'Les frais et dépôts ({costs}) représentent {percent} % des {amount} échangés.',
    back: 'Retour',
    confirmSwap: 'Confirmer l’échange',
    refreshQuote: 'Obtenir le devis actuel',
    paid: 'Vous payez',
    expected: 'Vous recevez environ',
    actuallyPaid: 'Vous avez payé',
    networkFeeCharged: 'Frais de réseau facturés',
    priorityFeeCharged: 'Frais de priorité facturés',
    totalLeft: 'Total ayant quitté votre portefeuille',
    received: 'Vous avez reçu',
    checkAgain: 'Vérifier à nouveau',
    newSwap: 'Nouvel échange',
    stage: {
      signing: 'Signature…',
      submitted: 'Envoyé. En attente de confirmation par le réseau…',
      confirmed: 'Échange terminé',
      failed: 'Échange échoué',
      expired: 'L’échange n’a pas été traité',
      unknown: 'Vérification de cet échange en cours',
    },
    stageNote: {
      signing:
        'Votre portefeuille signe l’échange. Rien n’a encore été envoyé.',
      submitted:
        'Cela prend généralement quelques secondes. Vous pouvez quitter cette page ; l’échange est enregistré et son suivi continue.',
      confirmed:
        'Ces chiffres proviennent de la transaction confirmée, et non du devis.',
      failed:
        'Le réseau a rejeté l’échange ; rien n’a été échangé. Seuls les frais de réseau ont été payés.',
      expired:
        'Le réseau n’a pas inclus l’échange avant son expiration. Rien n’a été échangé et aucuns frais n’ont été payés. Vous pouvez réessayer.',
      unknown:
        'Le réseau est injoignable ; on ne sait pas encore si cet échange a abouti. Il n’a pas été renvoyé sous la forme d’un nouvel échange.',
    },
    error: {
      invalidRequest:
        'Impossible d’établir un devis pour cet échange. Le montant est peut-être trop faible, ou les jetons identiques.',
      noRoute: 'Il n’existe pas de marché pour cette paire ici.',
      insufficientBalance: 'Vous n’avez pas assez du jeton que vous payez.',
      insufficientSol:
        'Pas assez de SOL pour couvrir cet échange, ses frais de réseau et ses dépôts.',
      slippage:
        'Le prix a dépassé votre tolérance de glissement. Demandez un nouveau devis ou augmentez la tolérance.',
      simulationFailed:
        'Le réseau rejetterait cet échange ; il n’a donc pas été envoyé.',
      venueUnavailable:
        'La plateforme d’échange n’a pas répondu. Réessayez dans quelques secondes.',
      unsafeTransaction:
        'La transaction de cet échange ferait autre chose que l’échange annoncé ; elle n’a donc pas été signée.',
      swapPending:
        'Un échange précédent de ce portefeuille n’est pas encore réglé. Un autre pourra être envoyé une fois celui-ci terminé.',
      walletMismatch:
        'Cet échange a été préparé pour un autre portefeuille ou un autre réseau ; il n’a donc pas été signé. Demandez un nouveau devis.',
      recordMismatch:
        'L’enregistrement de cet échange ne correspond pas à ce qui a été vérifié ; il n’a donc pas été signé. Demandez un nouveau devis.',
      unexpected: 'Une erreur est survenue et l’échange n’a pas été envoyé.',
    },
  },
  calendarInvite: {
    allDay: 'Toute la journée',
    organizer: 'Organisateur',
    location: 'Lieu',
    statusConfirmed: 'Confirmé',
    statusTentative: 'Provisoire',
    statusCancelled: 'Annulé',
    rsvpTally:
      '{accepted} Accepté · {tentative} Provisoire · {declined} Refusé',
    accept: 'Accepter',
    tentative: 'Peut-être',
    decline: 'Refuser',
    addToOsCalendar: 'Ajouter au calendrier système (.ics)',
    addToGoogleCalendar: 'Google Agenda',
    attachCalendarOrContact: 'Joindre un calendrier (.ics) ou contact (.vcf)',
    invalidFile: 'Impossible de lire {name} : {reason}',
  },
  contactCard: {
    title: 'Fiche contact',
    frankAddress: 'Adresse Frank',
    email: 'Courriel',
    phone: 'Téléphone',
    website: 'Site web',
    addToContacts: 'Ajouter aux contacts Frank',
    addedToContacts: 'Ajouté aux contacts Frank',
    saveVcf: 'Enregistrer la vCard (.vcf)',
  },
  accountSync: {
    unavailableHere:
      'L’association par code PIN est indisponible ici. Vous pouvez restaurer une sauvegarde.',
    unavailableSender:
      'La synchronisation par code PIN ne fonctionne qu’entre l’extension du navigateur et l’application web. Associez un autre appareil ci-dessous ou restaurez une sauvegarde.',
    pairAnotherDevice: 'Associer / Ajouter un appareil',
    backupAccount: 'Sauvegarder le compte',
    title: 'Synchronisation du compte',
    browserHelp:
      'Pour copier votre compte entre l’extension de ce navigateur et {origin}, ouvrez Connexion dApp dans la fenêtre contenant votre compte, puis choisissez Synchroniser avec l’extension et Afficher le code PIN. Dans l’autre fenêtre, choisissez Copier le compte avec un code PIN sur l’écran d’accueil et saisissez le code PIN. La fenêtre de destination ne doit pas déjà contenir de compte.',
    walletConnectTitle: 'WalletConnect',
    walletConnectUnsupported:
      'L’association par URI WalletConnect n’est pas encore prise en charge. Elle ne synchronise pas votre compte avec l’extension du navigateur.',

    send: 'Synchroniser avec l’extension',
    receive: 'Synchroniser un compte existant',
    sourceStep:
      'Dans la fenêtre qui contient déjà votre compte, ouvrez Connexion dApp, choisissez Synchroniser avec l’extension, puis Afficher le code PIN.',
    pinStep:
      'Saisissez le code à six chiffres affiché dans l’autre fenêtre. Le compte n’est partagé qu’après la saisie de ce code.',
    close: 'Fermer',
    back: 'Retour',
    done: 'Terminé',
    showPinAction: 'Afficher le code PIN',
    openingPersistentView:
      'Ouverture de la synchronisation dans un onglet Frank qui reste ouvert quand vous changez de fenêtre.',
    continueInTab:
      'Continuez dans le nouvel onglet Frank. Votre code PIN y apparaîtra.',
    openPersistentView: 'Ouvrir dans un onglet',
    promotionFailed:
      'Impossible d’ouvrir un onglet Frank. Réessayez ou ouvrez Frank dans un onglet complet avant de synchroniser. Aucun code PIN n’a été créé.',
    senderIntro:
      'Un code PIN apparaît ici automatiquement. Dans l’autre fenêtre Frank, choisissez Copier le compte avec un code PIN et saisissez ce code. Gardez cette page ouverte jusqu’à l’envoi du compte.',
    preparingPin: 'Préparation de votre code PIN…',
    pinPrivate:
      'Ce code PIN expire après deux minutes. Partagez-le uniquement avec la fenêtre Frank à synchroniser.',
    received: 'Compte synchronisé',
    senderOpened:
      'La page de synchronisation est ouverte dans votre onglet Frank connecté. Le code PIN apparaît automatiquement ; saisissez-le ici.',
    openSource:
      'Ouvrez la fenêtre Frank contenant votre compte. Choisissez Connexion dApp → Synchroniser avec l’extension, puis saisissez le code PIN affiché là-bas.',
    cancel: 'Annuler',
    hasAccount:
      'Cet appareil a déjà un compte. Synchronisez uniquement vers un appareil sans compte.',
    showPin: 'Saisissez ce code PIN dans l’autre fenêtre',
    newPinAfterMismatch:
      'Le code PIN ne correspondait pas. Saisissez ce nouveau code PIN dans l’autre fenêtre',
    sent: 'Compte envoyé à l’autre fenêtre.',
    ended:
      'Trop de codes PIN erronés. Choisissez Afficher le code PIN pour recommencer.',
    expired:
      'Le code PIN a expiré. Choisissez Afficher le code PIN pour recommencer.',
    noAccount: 'Aucun compte à synchroniser pour l’instant.',
    failed: 'La synchronisation a échoué.',
    cancelFailed:
      'Impossible d’annuler la synchronisation. Gardez cette page ouverte et réessayez Annuler. Le code PIN expirera automatiquement.',
    unsupported: 'La synchronisation du compte ne fonctionne que sur {origin}.',
    enterPin: 'Saisissez le code PIN affiché dans votre autre fenêtre Frank',
    pinLabel: 'Code PIN',
    connect: 'Connecter',
    pinMismatch: 'Le code PIN ne correspond pas, réessayez.',
    noSender:
      'Aucun compte en attente. Choisissez d’abord Afficher le code PIN dans l’autre fenêtre.',
    restoreFailed:
      'Impossible de restaurer le compte. Relancez la synchronisation.',
  },
  pairDevice: {
    menuLabel: 'Associer / Ajouter un appareil',
    title: 'Associer / Ajouter un appareil',
    receiveTitle: 'Associer cet appareil',
    directionSendHeadline:
      'Envoyer votre compte depuis cet appareil → nouvel appareil',
    directionSendSubtext:
      'Scannez le code QR affiché sur votre nouvel appareil ou collez son code d’association. Votre clé de compte et vos préférences sont chiffrées de bout en bout.',
    directionSendShowQrSubtext:
      'Affichez un code QR d’association sur cet appareil et scannez-le ou saisissez-le sur votre nouvel appareil. Votre clé de compte et vos préférences sont chiffrées de bout en bout.',
    directionReceiveBadge: 'Appareil connecté → Cet appareil (nouveau)',
    directionReceiveHeadline:
      'Recevoir votre compte sur cet appareil depuis votre appareil connecté',
    directionReceiveSubtext:
      'Scannez ce code QR depuis votre appareil connecté dans Paramètres → Associer / Ajouter un appareil.',
    directionReceiveScanSubtext:
      'Scannez le code QR affiché sur votre appareil connecté dans Paramètres → Associer / Ajouter un appareil, ou saisissez son code d’association ci-dessous.',
    scanQrButton: 'Scanner le code QR avec la caméra',
    hideCameraButton: 'Masquer la caméra',
    scannerInvalidQr:
      'Code QR d’association invalide. Pointez vers le code QR d’association de l’autre appareil.',
    manualCodeLabel: 'Lien d’association',
    manualCodeHint:
      'Collez le lien d’association de l’autre appareil, ou saisissez son identifiant de session et son code PIN à 6 chiffres ci-dessous.',
    pinInputLabel: 'Code PIN à 6 chiffres',
    continueButton: 'Continuer',
    invalidCodeError:
      'Saisissez un code d’association valide (ou l’identifiant de session et le code PIN à 6 chiffres).',
    wrongDirectionSendQr:
      'Ce code QR provient d’un autre appareil connecté. Sur votre nouvel appareil, ouvrez Associer / Lier un appareil existant et scannez son code QR.',
    wrongDirectionReceiveQr:
      'Ce code QR provient d’un autre nouvel appareil en attente de réception. Scannez plutôt le code QR affiché sur votre appareil connecté.',
    switchToShowQr: 'Ou afficher un code QR sur cet appareil',
    switchToScanOrEnter: 'Ou scanner / saisir un code',
    switchToScanNewDevice:
      'Ou scanner / saisir le code du nouvel appareil pour envoyer ce compte',
    confirmTitle: 'Confirmer l’envoi de votre compte',
    confirmDescription:
      'Vous êtes sur le point d’envoyer votre compte chiffré et vos préférences de cet appareil vers le nouvel appareil.',
    confirmCodeLabel: 'Code de vérification',
    confirmCodeCheck:
      'Vérifiez que ce code à 6 chiffres correspond à celui affiché sur votre nouvel appareil.',
    confirmPrivacyNote:
      'Seuls votre clé de compte et vos préférences portables (thème, langue, relais, notifications) sont transférés. Les soldes se resynchronisent depuis le réseau.',
    confirmSendButton: 'Confirmer et envoyer le compte',
    generateQrTitle: 'Afficher un code QR d’association sur cet appareil',
    generateQrHint:
      'Utilisez cette option si votre nouvel appareil dispose d’une caméra. Gardez cet écran ouvert jusqu’à la fin.',
    generateQrButton: 'Générer le code QR et le code',
    verificationPinLabel: 'Code de vérification à 6 chiffres',
    copyCodeButton: 'Copier le code d’association',
    codeCopied: 'Code d’association copié',
    copyLinkButton: 'Copier le lien d’association',
    linkCopied: 'Lien d’association copié',
    expiresHint: 'Se renouvelle automatiquement. Usage unique.',
    regenerateButton: 'Générer un nouveau code',
    statusWaitingForNew: 'En attente du nouvel appareil…',
    statusWaitingForSignedIn: 'En attente de l’appareil connecté…',
    statusVerifying: 'Vérification du code…',
    statusSending: 'Envoi du compte chiffré et des réglages…',
    statusReceiving: 'Réception du compte chiffré et des réglages…',
    statusPairedSend:
      'Appareil associé ! Compte et réglages envoyés en toute sécurité.',
    statusPairedReceive:
      'Appareil associé ! Votre compte et vos réglages sont prêts sur cet appareil.',
    statusPinMismatch:
      'Le code de vérification ne correspond pas. Vérifiez le code et réessayez.',
    statusExpired:
      'Ce code d’association a expiré. Générez un nouveau code pour réessayer.',
    statusEnded:
      'Trop de tentatives échouées. Lancez une nouvelle session d’association.',
    statusFailed:
      'L’association a échoué. Vérifiez votre connexion et réessayez.',
    extensionSyncLink:
      'Synchroniser avec l’extension du navigateur (même navigateur)',
    restoreBackupLink: 'Restaurer une sauvegarde à la place',
    preparingSession: 'Création d’une session d’association sécurisée…',
  },
  onboard: {
    toolbarTitle: 'Inscription Frank',
    headerBadge: 'Inscription privée chiffrée de bout en bout',
    heading: 'Poursuivez votre conversation sur Frank',
    keysGeneratedPrefix: 'Vos clés privées sont générées',
    keysGeneratedHighlight: '100 % localement sur votre appareil',
    keysGeneratedSuffix: 'et ne quittent jamais votre appareil.',
    threadImportPrefix: 'Votre fil de discussion e-mail avec',
    threadImportSuffix: 'sera importé automatiquement.',
    subjectLabel: 'Objet :',
    bridgedEmailLabel: 'Courriel relié :',
    signedInAs: 'Connecté en tant que',
    localFrankAccount: 'Compte Frank local',
    nothingToImport: 'Ce lien n’a aucune conversation à importer.',
    importThreadAndOpenChat:
      'Importer la discussion et ouvrir le chat avec le pair',
    displayNameLabel: 'Nom affiché',
    displayNameHint:
      'Affiché à vos contacts lorsque vous leur écrivez sur Frank',
    createAccountAndOpenChat: 'Créer un compte et ouvrir la discussion',
    continueWithPasskey: 'Continuer avec une clé d’accès',
    bearerClaim: {
      senderLabel: 'De :',
      amountLabel: 'Montant du cadeau :',
      bearerAddressLabel: 'Adresse au porteur :',
      noteLabel: 'Mot de bienvenue :',
      statusPending:
        'Transfert sur la chaîne des fonds vers votre portefeuille {brand}…',
      statusConfirmed:
        '{amount} transférés vers votre portefeuille (tx {txid}).',
      statusEmpty:
        'Ce lien de réclamation a déjà été utilisé ou ne contient aucun fonds disponible.',
      statusAlreadyClaimed:
        'Ce lien de réclamation a déjà été utilisé sur cet appareil.',
      statusError:
        'Impossible de récupérer les fonds du lien pour le moment : {reason}',
      retrySweepBtn: 'Réessayer la récupération',
      continueToChatBtn: 'Continuer vers la discussion',
      claimGiftAndConnect: 'Récupérer le cadeau et se connecter',
      handshakeMessage: 'Rejoint via votre lien d’invitation',
      networkMismatchWarning:
        'Ce lien d’invitation est destiné à {targetNetwork}, mais votre compte est actuellement sur {currentNetwork}. Passez sur {targetNetwork} avant de récupérer le cadeau.',
      switchNetworkBtn: 'Passer sur {targetNetwork}',
      switchProfileNetworkBtn: 'Passer à {profile} ({targetNetwork})',
      networkMainnet: 'Réseau principal',
      networkTestnet: 'Réseau de test',
      invalidLinkTitle: 'Ce lien d’invitation est invalide ou incomplet',
      invalidLinkBody:
        'Le lien semble endommagé, tronqué ou mal formé. Demandez à l’expéditeur de vous renvoyer un nouveau lien d’invitation, ou configurez votre compte normalement ci-dessous.',
      createNormalAccountBtn: 'Créer un compte normal',
      restoreExistingAccountBtn: 'Restaurer un compte existant',
      returnToWalletBtn: 'Retour au portefeuille',
    },
  },
  handleInvite: {
    chatWithHandle: 'Discuter avec {name} ({handle})',
    chatWithName: 'Discuter avec {name}',
  },
  webrtcCall: {
    title: 'Appel WebRTC',
    status: {
      idle: 'Prêt',
      ringing_outgoing: 'Appel en cours…',
      ringing_incoming: 'Sonnerie',
      connecting: 'Connexion…',
      connected: 'En appel',
      ended: 'Terminé',
      rejected: 'Refusé',
      cancelled: 'Annulé',
      expired: 'Manqué / Expiré',
      security_abort: 'Arrêt de sécurité',
      answered_elsewhere: 'Pris sur un autre appareil',
    },
    mediaMode: {
      audio: 'Appel audio',
      video: 'Appel vidéo',
      screen: 'Partage d’écran',
    },
    privacy: {
      default: 'P2P direct',
      relayOnly: 'Relais uniquement (IP masquée)',
    },
    actions: {
      answerAudio: 'Répondre en audio',
      answerVideo: 'Répondre en vidéo',
      decline: 'Refuser',
      cancel: 'Annuler l’appel',
      mute: 'Couper le micro',
      unmute: 'Activer le micro',
      cameraOn: 'Activer la caméra',
      cameraOff: 'Couper la caméra',
      switchCamera: 'Changer de caméra',
      shareScreen: 'Partager l’écran',
      stopScreen: 'Arrêter le partage',
      hangup: 'Raccrocher',
    },
    labels: {
      localVideo: 'Aperçu vidéo local',
      remoteVideo: 'Vidéo du correspondant',
      dtlsVerified: 'Empreinte DTLS-SRTP vérifiée',
      dtlsMismatch:
        'Échec de vérification de l’empreinte DTLS — Appel interrompu',
      answeredElsewhereNotice: 'Pris sur un autre appareil',
      peerMuted: 'Micro du pair coupé',
      peerUnmuted: 'Audio du pair actif',
      audioOnlyFallback: 'Audio conservé (caméra/écran indisponible)',
    },
  },
  article: {
    badge: 'Article Markdown',
    readingTimeMinutes: '{minutes} min de lecture',
    byAuthor: 'Par {author}',
    openInReader: 'Ouvrir dans le lecteur',
    openInReaderAria: 'Ouvrir dans le lecteur : {title}',
    backToChat: 'Retour à la conversation',
    closeReaderAria: 'Fermer le lecteur d’article et revenir à la conversation',
    composeHeading: 'Rédiger un article',
    editMarkdown: 'Modifier le Markdown',
    previewArticle: 'Aperçu',
    titleLabel: 'Titre',
    titlePlaceholder: 'Titre de l’article',
    summaryLabel: 'Résumé (facultatif)',
    summaryPlaceholder: 'Court aperçu affiché dans la conversation',
    authorLabel: 'Auteur (facultatif)',
    authorPlaceholder: 'Auteur ou pseudonyme',
    bodyLabel: 'Corps Markdown',
    bodyPlaceholder: '# Titre\n\nRédigez votre article en Markdown…',
    tagsLabel: 'Étiquettes (facultatif, séparées par des virgules)',
    tagsPlaceholder: 'confidentialité, protocole',
    emptyPreview:
      'Saisissez un titre et un corps Markdown pour prévisualiser l’article.',
    cancel: 'Annuler',
    sendArticle: 'Envoyer l’article',
    formattingToolbar: 'Barre de mise en forme',
    formatBoldShort: 'Gras',
    formatBoldAria: 'Insérer du texte en gras',
    formatItalicShort: 'Italique',
    formatItalicAria: 'Insérer du texte en italique',
    formatHeadingShort: 'Titre',
    formatHeadingAria: 'Insérer un titre',
    formatQuoteShort: 'Citation',
    formatQuoteAria: 'Insérer une citation',
    formatCodeShort: 'Bloc de code',
    formatCodeAria: 'Insérer du code',
    formatListShort: 'Liste',
    formatListAria: 'Insérer une liste à puces',
    formatLinkShort: 'Lien',
    formatLinkAria: 'Insérer un lien',
    sampleBold: 'texte en gras',
    sampleItalic: 'texte en italique',
    sampleHeading: 'Titre de section',
    sampleQuote: 'Citation marquante',
    sampleCode: 'extrait de code',
    sampleListItem: 'Élément de liste',
    sampleLinkText: 'texte du lien',
    invalidPayload: 'Champs de l’article invalides',
  },
  markdownEditor: {
    toolbar: 'Barre de mise en forme',
    writeTab: 'Écrire',
    previewTab: 'Aperçu',
    bodyAriaLabel: 'Corps Markdown',
    emptyPreview: 'Rien à prévisualiser pour le moment.',
    bold: 'Gras',
    boldAria: 'Insérer du texte en gras',
    italic: 'Italique',
    italicAria: 'Insérer du texte en italique',
    heading: 'Titre',
    headingAria: 'Insérer un titre',
    quote: 'Citation',
    quoteAria: 'Insérer une citation',
    code: 'Bloc de code',
    codeAria: 'Insérer du code',
    list: 'Liste à puces',
    listAria: 'Insérer une liste à puces',
    link: 'Lien',
    linkAria: 'Insérer un lien',
    sampleBold: 'texte en gras',
    sampleItalic: 'texte en italique',
    sampleHeading: 'Titre de section',
    sampleQuote: 'Citation marquante',
    sampleCode: 'extrait de code',
    sampleListItem: 'Élément de liste',
    sampleLinkText: 'texte du lien',
  },
  groupChat: {
    discoveryFailed:
      'Impossible de charger les autres relais. Vous pouvez utiliser votre relais actuel ou saisir une origine de relais.',
    sessionChanged:
      'La session de messagerie a changé. Revenez aux conversations et rouvrez cette page.',
    invalidRelay:
      'Saisissez une origine de relais valide, sans chemin, identifiants, requête ni fragment.',
    unavailableNetwork:
      'La messagerie de groupe est indisponible sur ce réseau.',
    messagingNotReady:
      'La messagerie de groupe n’est pas prête. Revenez aux conversations et réessayez une fois connecté.',
    invalidMembers:
      'Une ou plusieurs adresses des membres sont invalides pour ce réseau.',
    close: 'Fermer',
    participantRequest:
      '{address} a référencé cette conversation directe. Son message reste dans une conversation individuelle distincte.',
    viewDirect: 'Voir la conversation',
    dismissRequest: 'Ignorer',
    syncFailed:
      'Impossible de synchroniser les mises à jour du groupe. Réessayez pour reprendre.',
    epochPending:
      'La préparation du groupe est en attente. Réessayez pour terminer la publication.',
    retryUpdates: 'Réessayer les mises à jour du groupe',
    memberAddSuperseded:
      "L'ajout de {member} n'a pas été appliqué : le groupe a changé sur un autre appareil. Réessayez pour l'ajouter.",
    memberRemoveSuperseded:
      "Le retrait de {member} n'a pas été appliqué : le groupe a changé sur un autre appareil et ce membre en fait toujours partie. Réessayez pour le retirer.",
    retryMemberChange: 'Réessayer',
    dismissMemberChange: 'Ignorer',
    newGroup: 'Nouveau groupe',
    relayPricingOptions: 'Options de relais et de tarification',
    createGroupTitle: 'Créer un groupe chiffré',
    groupNameLabel: 'Nom du groupe',
    groupNamePlaceholder: 'ex. Ingénierie protocole',
    selectMembersLabel: 'Ajouter des contacts',
    searchContactsPlaceholder:
      "Filtrer les contacts, utilisateur{'@'}relais ou adresse xpi1...",
    addByAddressBtn: 'Ajouter l’adresse',
    selectedMembersCount: '{count} sélectionné(s)',
    hostingRelayLabel: 'Relais hébergeur',
    cancel: 'Annuler',
    createGroupBtn: 'Créer le groupe',
    creatingGroup: 'Création du groupe…',
    inviteBannerTitle:
      'Vous avez été invité(e) à rejoindre le groupe chiffré « {name} ».',
    inviteBannerSubtitle: 'Époque #{epoch} · Hébergé sur {relay}',
    acceptInviteBtn: 'Accepter et rejoindre',
    declineInviteBtn: 'Refuser',
    groupInfoTitle: 'Infos du groupe',
    groupIdLabel: 'Identifiant du groupe',
    epochBadge: 'Époque #{epoch}',
    membersHeading: 'Membres ({count})',
    notificationsLabel: 'Notifications du groupe',
    mutedStatus: 'En sourdine',
    notificationsActive: 'Actives',
    adminBadge: 'Administrateur',
    youSuffix: '(Vous)',
    inviteMemberLabel: 'Inviter un membre',
    inviteMemberPlaceholder: 'Adresse du membre (xpi1...)',
    inviteMemberBtn: 'Inviter',
    removeMemberBtn: 'Retirer',
    leaveGroupBtn: 'Ne plus suivre le groupe',
    syncGroupBtn: 'Synchroniser le groupe',
    removedBanner:
      'Vous avez été retiré de ce groupe. Ses messages précédents restent ici.',
    removedHeader: 'Vous avez été retiré',
    removeMemberConfirmTitle: 'Retirer ce membre ?',
    removeMemberConfirmBody:
      'Retirer {member} de « {group} » ? Ce membre ne pourra plus lire ni envoyer de messages dans ce groupe.',
    removeMemberConfirmBtn: 'Retirer',
    unnamedGroup: 'Groupe',
    unnamedMember: 'Membre',
    systemInviteSent: 'Invitation au groupe « {group} » envoyée',
    systemInviteReceived: 'Invitation au groupe « {group} »',
    openGroup: 'Ouvrir le groupe',
    systemMembershipUpdate: 'Groupe « {group} » : membres modifiés',
    systemRemovalSent: 'Retrait du groupe « {group} » notifié',
    systemRemovalReceived: 'Vous avez été retiré du groupe « {group} »',
    systemEventMemberJoined: '{member} a rejoint le groupe',
    systemEventMemberRemoved: '{member} a été retiré du groupe',
    systemEventMemberLeft: '{member} a quitté le groupe',
    systemEventAdminPromoted:
      '{member} est maintenant administrateur du groupe',
    systemEventAdminDemoted: '{member} n’est plus administrateur du groupe',
    systemEventMetadataUpdated: '{actor} a mis à jour les détails du groupe',
    systemEventMessagePinned: '{actor} a épinglé un message',
    writePricePreview:
      'Nouveau prix : {price} par message (actuellement {current}).',
    writePriceRaiseTitle: 'Augmenter le prix ?',
    writePriceRaiseBody:
      'Chaque membre paiera {price} par message, au lieu de {current}.',
    writePriceNotSet:
      'Le relais a refusé le dernier prix que vous avez fixé ; les membres paient le prix affiché.',
    writePriceRefusedAtCreation:
      'Le groupe a été créé, mais son relais a refusé votre prix. Les membres paient le prix du relais ; vous pouvez fixer le vôtre dans les infos du groupe.',
    writePriceLabel: 'Prix par message',
    writePriceUnknown: 'Pas encore connu',
    changeWritePriceLabel: 'Nouveau prix par message ({unit})',
    changeWritePriceBtn: 'Changer le prix',
    editWritePriceBtn: 'Modifier',
    saveWritePriceBtn: 'Enregistrer',
    writePriceInputLabel: 'Prix par message ({unit})',
    writePriceHint:
      'Les membres brûlent ce montant pour chaque message. Le minimum est de {minimum}.',
    writePriceTermsFailed:
      'Impossible de lire les conditions de prix de ce relais.',
    writePriceInvalid: 'Saisissez un prix d’au moins {minimum}.',
    writePriceBelowMinimum:
      'Le prix minimum du relais par message est {minimum}.',
    writePriceConflict:
      'Le prix a été changé sur un autre appareil. Vérifiez-le et réessayez.',
    writePriceRefused: 'Le relais a refusé le prix.',
    editProfileBtn: 'Modifier le groupe',
    groupDescriptionLabel: 'Description du groupe',
    groupDescriptionPlaceholder: 'Décrivez le sujet de ce groupe',
    changeAvatarBtn: 'Changer l’avatar',
    removeAvatarBtn: 'Retirer l’avatar',
    saveProfileBtn: 'Enregistrer',
    unsavedChangesTitle: 'Abandonner les modifications non enregistrées ?',
    unsavedChangesBody:
      'Vous avez des modifications non enregistrées pour ce groupe. Les abandonner ?',
    keepEditingBtn: 'Continuer la modification',
    discardChangesBtn: 'Abandonner',
    promoteAdminBtn: 'Nommer admin',
    demoteAdminBtn: 'Retirer admin',
    messageMemberBtn: 'Discuter',
    viewMemberProfileBtn: 'Profil',
    inviteLinkHeading: 'Lien d’invitation',
    createInviteLinkBtn: 'Créer un lien d’invitation',
    copyInviteLinkBtn: 'Copier le lien',
    showInviteQrBtn: 'Afficher le code QR',
    inviteQrDialogTitle: 'Code QR d’invitation au groupe',
    revokeInviteLinkBtn: 'Révoquer le lien',
    revokeInviteLinkShortBtn: 'Révoquer',
    autoApproveInviteLinkLabel:
      'Approuver automatiquement le lien d’invitation',
    autoApproveInviteLinkHint:
      'Accepter automatiquement toute personne qui demande à rejoindre via ce lien lorsque vous êtes en ligne.',
    pendingJoinRequestsHeading: 'Demandes d’adhésion ({count})',
    pendingJoinRequestBannerSingle:
      '1 personne a demandé à rejoindre ce groupe.',
    pendingJoinRequestBannerMultiple:
      '{count} personnes ont demandé à rejoindre ce groupe.',
    pendingJoinRequestMore: '+{count} autres',
    reviewJoinRequestsBtn: 'Examiner',
    refreshJoinRequestsBtn: 'Actualiser',
    approveJoinRequestBtn: 'Approuver',
    approveAndFundJoinRequestBtn: 'Approuver et envoyer ({amount} {unit})',
    starterCoinsLabel: 'Pièces de départ pour les nouveaux membres',
    starterCoinsHint:
      'Solde facultatif envoyé lorsque vous choisissez Approuver et envoyer afin que les nouveaux membres puissent activer leur compte immédiatement.',
    starterCoinsInvalid: 'Saisissez un montant positif ou nul valide.',
    starterCoinsInlineLabel: 'Montant de départ',
    approveFundedPartialError:
      'Le membre a été approuvé, mais l’envoi de {amount} {unit} a échoué : {reason}',
    declineJoinRequestBtn: 'Refuser',
    rejectJoinRequestBtn: 'Refuser',
    inviteLinkInvalid: 'Ce lien d’invitation de groupe est invalide.',
    inviteLoadingPreview: 'Chargement de l’aperçu du groupe...',
    inviteExpiredOrRevoked: 'Ce lien d’invitation a expiré ou a été révoqué.',
    inviteRequestPending:
      'Votre demande d’adhésion a été envoyée. Vous rejoindrez le groupe dès qu’un administrateur l’approuvera.',
    inviteOpenGroupBtn: 'Ouvrir le groupe',
    inviteSignInToJoinBtn: 'Continuer sur {brand} pour rejoindre',
    inviteUnlockToJoinBtn: 'Déverrouiller le compte',
    inviteRequestedBtn: 'Demande envoyée',
    inviteRequestJoinBtn: 'Demander à rejoindre',
    inviteIdentityUnavailable:
      'Déverrouillez votre compte pour demander à rejoindre.',
    inviteRequestFailed: 'Impossible d’envoyer la demande d’adhésion.',
  },
  contactAddressInput: {
    placeholder:
      "Filtrer les contacts, utilisateur{'@'}relais ou adresse {prefix}",
    addAction: 'Ajouter',
    resolving: 'Recherche du pseudonyme…',
    notFound: 'Aucun compte trouvé pour « {query} ».',
    lookupFailed:
      'Impossible de rechercher « {query} ». Vérifiez le pseudonyme ou l’adresse et réessayez.',
    noMatches: 'Aucun contact correspondant',
    botBadge: 'Robot',
  },
  extensionDownload: {
    chromeLabel: 'Télécharger l’extension Chrome / Brave (.zip)',
    chromeInstallHint:
      'Décompressez et chargez via chrome://extensions (activez le mode développeur -> Charger l’extension non empaquetée ou glissez le .zip).',
    firefoxLabel: 'Télécharger l’extension Firefox (.zip)',
    firefoxInstallHint:
      'Chargez via about:debugging#/runtime/this-firefox -> Charger un module complémentaire temporaire.',
    safariLabel: 'Télécharger l’extension Safari (.zip)',
    safariInstallHint:
      'Décompressez et convertissez avec xcrun safari-web-extension-converter ou activez dans Safari -> Réglages -> Extensions.',
  },
  identityQr: {
    defaultName: 'Vous',
    copyInviteLink: 'Copier le lien d’invitation',
    fundedInvitesTitle: 'Invitations financées',
    createFundedInviteHeading: 'Créer une invitation financée',
    giftAmountLabel: 'Montant du cadeau',
    welcomeNoteLabel: 'Message de bienvenue',
    generateClaimLink: 'Générer une invitation financée',
    networkFeeUnavailable:
      'Le réseau n’a pas indiqué ses frais ; ce lien ne peut donc pas être financé pour le moment. Rien n’a été envoyé. Réessayez dans un instant.',
    copyClaimLink: 'Copier le lien d’invitation financée',
    scanClaimLinkPrompt: 'Scannez pour accepter l’invitation et vous connecter',
    startCameraBtn: 'Scanner le code QR avec la caméra',
    stopCameraBtn: 'Masquer la caméra',
    extViewLabel: 'Affichage :',
    extSidePanelBtn: 'Panneau latéral',
    extPopOutBtn: 'Fenêtre détachée',
    extFullTabBtn: 'Onglet complet',
    openDappBridgeBtn: 'Compagnon & Pont',
    pendingInvitesTitle: 'Invitations en attente',
    inviteStatusPending: 'En attente',
    inviteStatusClaimed: 'Réclamée',
    inviteStatusReclaimed: 'Récupérée',
    copyInviteAction: 'Copier le lien',
    showQrAction: 'Afficher le QR',
    hideQrAction: 'Masquer le QR',
    reclaimAction: 'Récupérer',
    reclaimingAction: 'Récupération…',
    dismissAction: 'Effacer',
    reclaimSuccess: '{amount} récupéré dans votre portefeuille.',
    reclaimAlreadyClaimed: 'Déjà réclamée — aucun fonds restant à récupérer.',
    reclaimBelowFee:
      'Le montant restant est trop faible pour couvrir les frais réseau.',
    reclaimFailed:
      'Impossible de récupérer les fonds pour le moment. Veuillez réessayer.',
    enrollmentFeeHint:
      'Inclut {fee} {unit} pour activer leur nouveau compte + des pièces de départ pour discuter immédiatement.',
  },
  dappBridge: {
    openBridgeTitle: 'Extension navigateur et connexion dApp',
    openBridgeCaption: 'Installer l’extension et gérer les profils par site',
    panelAriaLabel: 'Panneau compagnon du pont dApp {brand}',
    headerTitle: 'Pont dApp & Compagnon de persona',
    installExtensionTitle: 'Installer l’extension de navigateur {brand}',
    installExtensionSubtitle:
      'Connectez {brand} aux applications web Ethereum, Solana, Bitcoin, eCash et Lotus avec des personas anti-supercookies par site.',
    selectPersonaAriaLabel: 'Sélectionner le persona dApp actif',
    personaDefaultSlot: 'Par défaut #0',
    personaBurnerSlot: 'Jetable #{index}',
    personaUsed: 'utilisé',
    defaultPersonaTitle: 'Persona d’application EVM par défaut',
    defaultPersonaSubtitle:
      'Utilisé pour les applications web Ethereum et EVM. Lotus utilise un persona distinct.',
    burnerPersonaTitle: 'Persona jetable #{index}',
    personaBalanceLabel: 'Solde du persona',
    walletBalanceLabel: 'Solde du portefeuille',
    networkWalletBalanceLabel: 'Solde du portefeuille {network}',
    createBurnerBtn: 'Créer un persona jetable',
    topUpFromWalletBtn: 'Recharger depuis le portefeuille',
    sendBackToWalletBtn: 'Renvoyer vers le portefeuille',
    sweepConfirmBtn: 'Envoyer vers mon portefeuille',
    sweepReviewText:
      'Envoyer {amount} de ce persona vers votre portefeuille ({to}). Frais réseau maximum : {fee}.',
    cancelBtn: 'Annuler',
    fundingUnsupported:
      'Les personas ne peuvent pas être financés ni consultés sur ce réseau via ce relais.',
    approvalTitle: 'Approbation dApp en attente',
    approvalMethodLabel: 'Méthode : {method}',
    connectPersonaChoiceLabel: 'Mode de persona anti-supercookie pour ce site',
    connectBurnerOptionLabel:
      'Persona non corrélable par site (Recommandé — bloque le suivi inter-sites)',
    connectPrimaryOptionLabel: 'Persona dApp principal partagé',
    connectBurnerCaption:
      'Profil d’application privé partagé uniquement avec {origin} :',
    connectPrimaryCaption: 'Profil d’application partagé exposé à {origin} :',
    thisSiteFallback: 'ce site',
    approveBtn: 'Approuver',
    rejectBtn: 'Refuser',
    privacySectionTitle: 'Confidentialité & Visibilité du fournisseur',
    privacySectionSubtitle:
      'Contrôlez la détection du portefeuille par les sites et consultez les associations de profils d’application par site',
    announceAlwaysBtn: 'Toujours annoncer',
    announceConnectedOnlyBtn: 'Sites connectés uniquement',
    announceStealthBtn: 'Mode furtif',
    announceBadgeAlways: 'Toujours annoncer',
    announceBadgeConnectedOnly: 'Sites connectés uniquement',
    announceBadgeStealth: 'Mode furtif',
    connectedSitesTitle: 'Sites connectés',
    noConnectedSitesText: 'Aucun site connecté pour le moment.',
    disconnectSiteBtn: 'Déconnecter',
    badgeUnlinkableBurner: 'Jetable non corrélable',
    badgeSharedPrimary: 'Principal partagé',
    requestsWaitingSingular:
      '1 requête dApp attend dans la fenêtre d’approbation {brand}.',
    requestsWaitingPlural:
      '{count} requêtes dApp attendent dans la fenêtre d’approbation {brand}.',
    runtimeChromeExtension: 'Extension de navigateur (Panneau latéral Chrome)',
    runtimeFirefoxExtension: 'Extension de navigateur (Barre latérale Firefox)',
    runtimeSafariExtension: 'Extension de navigateur (Popup Safari)',
    runtimeStandalonePwaHost: 'Application web installée ({host})',
    runtimeStandalonePwa: 'Application web installée',
  },
  pwaUpdate: {
    ready: 'Une nouvelle version de {brand} est prête.',
    updateNow: 'Mettre à jour',
    later: 'Plus tard',
  },
  sessionLock: {
    title: 'Déverrouiller votre portefeuille',
    body: 'Votre portefeuille est verrouillé. Saisissez votre nom d’utilisateur et votre mot de passe ou utilisez votre clé d’accès pour le déverrouiller.',
    unlock: 'Déverrouiller',
    unlockWithPasskey: 'Déverrouiller avec une clé d’accès',
    usernameLabel: 'Nom d’utilisateur',
    usernamePlaceholder: 'Saisissez votre nom d’utilisateur',
    usernameRequired:
      'Saisissez votre nom d’utilisateur pour déverrouiller avec votre mot de passe.',
    passwordLabel: 'Mot de passe',
    passwordPlaceholder: 'Saisissez votre mot de passe',
    wrongPassword: 'Mot de passe incorrect. Veuillez réessayer.',
    unlockCancelled: 'Déverrouillage annulé. Réessayez lorsque vous êtes prêt.',
    passkeyNotFound:
      'Cette clé d’accès ne correspond à aucun coffre local ni sauvegarde cloud. Essayez de sélectionner la clé d’accès créée pour ce compte.',
    passkeyPrfFailed:
      'Votre navigateur n’a pas renvoyé de clé de déverrouillage pour cette clé d’accès. Veuillez réessayer.',
    unlockFailed:
      'Impossible de déverrouiller pour le moment. Veuillez réessayer.',
  },
  vaultProtection: {
    title: 'Protéger votre portefeuille',
    hint: 'Choisissez comment déverrouiller votre portefeuille dans ce navigateur.',
    usePassword: 'Mot de passe',
    usePasskey: 'Clé d’accès',
    passwordLabel: 'Mot de passe (au moins 12 caractères)',
    confirmPasswordLabel: 'Confirmer le mot de passe',
    passwordTooShort: 'Le mot de passe doit contenir au moins 12 caractères.',
    passwordMismatch: 'Les mots de passe ne correspondent pas.',
    passkeyHint:
      'Vous serez invité à créer une clé d’accès pour verrouiller et déverrouiller votre portefeuille.',
    passwordSaveFailed:
      'Impossible d’enregistrer le mot de passe du portefeuille. Veuillez réessayer.',
  },
  relayBackup: {
    title: 'Sauvegarde cloud',
    hint: "Conservez une sauvegarde chiffrée sur votre relais afin de vous reconnecter sur un nouvel appareil avec une clé d’accès ou votre {'@'}pseudo et mot de passe. Votre relais ne peut jamais lire vos clés.",
    loading: 'Vérification de la sauvegarde…',
    notBackedUp: 'Pas encore sauvegardé.',
    lastUpdated: 'Dernière sauvegarde le {date}',
    passkeyStatusEnabled: 'Connexion par clé d’accès : Activée ({count})',
    passkeyStatusDisabled: 'Connexion par clé d’accès : Non configurée',
    passwordStatusEnabled:
      "Connexion par mot de passe : Activée pour {'@'}{handle}",
    passwordStatusDisabled: 'Connexion par mot de passe : Non configurée',
    claimHandlePrompt:
      "Réclamez d’abord un {'@'}pseudo dans votre profil pour activer la sauvegarde par mot de passe.",
    syncPasskeyBtn: 'Activer la sauvegarde par clé d’accès',
    resyncPasskeyBtn: 'Synchroniser la sauvegarde par clé d’accès',
    passkeyUnlockPasswordHint:
      'Saisissez votre mot de passe de sauvegarde actuel afin d’ajouter la clé d’accès sans remplacer votre sauvegarde par mot de passe.',
    passkeyUnlockPasswordConfirmBtn: 'Confirmer et ajouter la clé d’accès',
    passkeySynced: 'Sauvegarde cloud par clé d’accès enregistrée.',
    setPasswordTitle: 'Définir un mot de passe de sauvegarde',
    setPasswordHint:
      "Protégez votre sauvegarde cloud avec un mot de passe lié à {'@'}{handle}.",
    changePasswordTitle: 'Changer le mot de passe de sauvegarde',
    changePasswordHint:
      "Mettez à jour votre mot de passe de sauvegarde cloud pour {'@'}{handle}. Votre clé d’accès reste active.",
    currentBackupPasswordLabel: 'Mot de passe de sauvegarde actuel',
    newBackupPasswordLabel:
      'Mot de passe de sauvegarde (au moins 12 caractères)',
    confirmBackupPasswordLabel: 'Confirmer le mot de passe de sauvegarde',
    savePasswordBtn: 'Enregistrer le mot de passe de sauvegarde',
    changePasswordBtn: 'Changer le mot de passe de sauvegarde',
    passwordSaved: 'Mot de passe de sauvegarde cloud enregistré.',
    passwordChanged: 'Mot de passe de sauvegarde cloud mis à jour.',
    passwordTooShort:
      'Le mot de passe de sauvegarde doit contenir au moins 12 caractères.',
    passwordMismatch: 'Les mots de passe de sauvegarde ne correspondent pas.',
    deleteBtn: 'Supprimer la sauvegarde cloud',
    deleteConfirmTitle: 'Supprimer votre sauvegarde cloud ?',
    deleteConfirmHint:
      'Cela supprime la copie chiffrée de votre relais. Votre compte local et vos 3 codes de secours ne sont pas affectés.',
    deleteConfirmBtn: 'Oui, supprimer la sauvegarde cloud',
    deleteCancelBtn: 'Annuler',
    deleted: 'Sauvegarde cloud supprimée de votre relais.',
    restoreCardTitle: 'Restaurer depuis la sauvegarde cloud',
    restoreCardHint:
      "Reconnectez-vous avec une clé d’accès ou votre {'@'}pseudo et mot de passe de sauvegarde.",
    restoreWithPasskeyBtn: 'Se connecter avec une clé d’accès',
    restoreWithPasswordBtn: "Se connecter avec {'@'}pseudo et mot de passe",
    restoreHandleLabel: "{'@'}pseudo",
    restoreHandlePlaceholder: 'votrepseudo',
    restorePasswordLabel: 'Mot de passe de sauvegarde',
    restoreSubmitBtn: 'Se connecter et restaurer',
    restoreOrCodesDivider: 'Ou restaurer avec vos 3 codes de secours',
    restoreTabCodes: 'Codes de secours',
    restoreTabPasskey: 'Clé d’accès',
    restoreTabPassword: 'Pseudo / Mot de passe',
    restorePasskeyTabHint:
      'Reconnectez-vous avec une clé d’accès synchronisée sur votre appareil — aucun pseudo requis.',
    restorePasswordTabHint:
      "Reconnectez-vous avec votre {'@'}pseudo et votre mot de passe de sauvegarde cloud.",
    errorInvalidCredentials:
      "{'@'}pseudo ou mot de passe de sauvegarde incorrect.",
    errorNotFound: 'Aucune sauvegarde cloud trouvée pour cette clé d’accès.',
    errorHandleNotOwned:
      "Ce {'@'}pseudo n’est pas lié à ce compte sur votre relais.",
    errorRateLimited:
      'Trop de tentatives. Veuillez patienter une minute avant de réessayer.',
    errorNetwork:
      'Impossible de joindre votre relais. Vérifiez votre connexion et réessayez.',
    errorUnsupported:
      'La sauvegarde par clé d’accès n’est pas prise en charge sur ce navigateur.',
    errorGeneric:
      'La requête de sauvegarde cloud a échoué. Veuillez réessayer.',
  },
  close: 'Fermer',
  remove: 'Retirer',
  clear: 'Effacer',
}

export default applyBrandToLocaleMessages(rawFrFR)
