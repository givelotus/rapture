/** One ECIES box sealing `(group_id, epoch, S_e)` to an epoch admin's identity key. */
export interface GroupAdminRecoveryBox {
  recipient_pubkey: string;
  sealed_box: string;
}

/** Signed relay epoch transport record; its nested message CBOR schema is feature-owned. */
export interface GroupEpochCertificate {
  epoch: number;
  group_pubkey: string;
  prev_epoch_hash: string;
  write_pubkey: string;
  read_token_hash: string;
  encrypted_roster: string;
  authority_sig: string;
  epoch_hash: string;
  /** 1..16 sorted, deduplicated compressed keys; always contains the founder `group_pubkey`. */
  admin_pubkeys: string[];
  /** The admin in `admin_pubkeys` that produced `authority_sig`. */
  signer_pubkey: string;
  /** Outer recovery boxes sorted by `recipient_pubkey`, committed in the epoch hash. */
  admin_recovery_boxes: GroupAdminRecoveryBox[];
}

/**
 * Compact signed authority record of one epoch: everything the epoch hash commits to, with the
 * roster and recovery box bytes replaced by their digests.
 */
export interface GroupEpochAuthorityHeader {
  epoch: number;
  group_pubkey: string;
  prev_epoch_hash: string;
  write_pubkey: string;
  read_token_hash: string;
  admin_pubkeys: string[];
  admin_recovery_boxes_hash: string;
  descriptor_hash: string;
  signer_pubkey: string;
  authority_sig: string;
  epoch_hash: string;
}
