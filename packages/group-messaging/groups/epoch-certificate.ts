import type {
  GroupAdminRecoveryBox,
  GroupEpochAuthorityHeader,
  GroupEpochCertificate,
} from "@frank/cashweb/groups/types";
import {
  hash32,
  hex,
  hexBytes,
  int,
  listOf,
  req,
  struct,
} from "@frank/cashweb/message-items/cbor-fields";

const adminRecoveryBox = struct<GroupAdminRecoveryBox>({
  recipient_pubkey: req(0, hexBytes(33, 33)),
  sealed_box: req(1, hexBytes(1, 1024)),
});

export const groupEpochCertificate = struct<GroupEpochCertificate>({
  epoch: req(0, int(0, 1_000_000_000)),
  group_pubkey: req(1, hex(33)),
  prev_epoch_hash: req(2, hash32),
  write_pubkey: req(3, hex(33)),
  read_token_hash: req(4, hash32),
  encrypted_roster: req(5, hexBytes(40, 262144)),
  authority_sig: req(6, hex(64)),
  epoch_hash: req(7, hash32),
  admin_pubkeys: req(8, listOf(hex(33), 16, 1)),
  signer_pubkey: req(9, hex(33)),
  admin_recovery_boxes: req(10, listOf(adminRecoveryBox, 16)),
});

/** Epoch headers carried in a welcome: at most this many fit any plugin item budget. */
export const MAX_WELCOME_EPOCH_HEADERS = 512;

export const groupEpochAuthorityHeader = struct<GroupEpochAuthorityHeader>({
  epoch: req(0, int(0, 1_000_000_000)),
  group_pubkey: req(1, hex(33)),
  prev_epoch_hash: req(2, hash32),
  write_pubkey: req(3, hex(33)),
  read_token_hash: req(4, hash32),
  admin_pubkeys: req(5, listOf(hex(33), 16, 1)),
  admin_recovery_boxes_hash: req(6, hash32),
  descriptor_hash: req(7, hash32),
  signer_pubkey: req(8, hex(33)),
  authority_sig: req(9, hex(64)),
  epoch_hash: req(10, hash32),
});
