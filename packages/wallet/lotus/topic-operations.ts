/**
 * Lotus v7 adapter for the family-neutral Forum operation capability (`TopicOperationCapability`).
 *
 * Matches `backend/cashweb/cashweb-registry/src/lotus_v2.rs::extract_forum_burn` byte-for-byte:
 * - Up-vote / Post burn: `flags = 0x02` (`IS_BURN`), `paths = []`, `branches = [t7_commitment]`, `value > 0`
 * - Down-vote: `flags = 0x02` (`IS_BURN`), `paths = []`,
 *   `branches = [t7_commitment, BLAKE3("frank/lotus-topic-vote/v1\0down")]`, `value > 0`
 */
import {
  encodeTopicPostSubmission,
  encodeTopicVote,
  matchForumOperation,
  topicBurnCommitment,
  topicVoteCommitment,
  type ForumOperationStatus,
  type ParsedFrame,
} from "@frank/codec";
import { blake3Hash, LOTUS_V2_MAX_MONEY } from "@frank/nakamoto/lotus-v2";

import {
  assertTopicAmount,
  TopicOperationDroppedError,
  TopicOperationPendingError,
  type TopicAuthor,
  type TopicOperationCapability,
  type TopicOperationRequest,
  type TopicOperationResult,
  type TopicVoteDirection,
} from "../topic-operations";
import {
  fromHex,
  LOTUS_TOPIC_VOTE_DOWN_TAG_HEX,
  type NativeBurnOutput,
  toHex,
} from "./network";
import type { LotusWallet } from "./wallet";

const OUTPOINT_DEDUP_PREFIX = new TextEncoder().encode("frank/lotus-outpoint-dedup/v1\0");

/**
 * Derive the 20-byte deterministic payer dedup key from a transaction's first input outpoint,
 * matching `backend/cashweb/cashweb-registry/src/lotus_v2.rs::first_outpoint_dedup_key`.
 */
export function lotusOutpointDedupSender(prevTxidHex: string, prevIndex: number): Uint8Array {
  const prevTxid = fromHex(prevTxidHex, 32);
  const preimage = new Uint8Array(OUTPOINT_DEDUP_PREFIX.length + 32 + 4);
  preimage.set(OUTPOINT_DEDUP_PREFIX, 0);
  preimage.set(prevTxid, OUTPOINT_DEDUP_PREFIX.length);
  const view = new DataView(preimage.buffer, preimage.byteOffset + OUTPOINT_DEDUP_PREFIX.length + 32, 4);
  view.setUint32(0, prevIndex, true);
  return blake3Hash(preimage).subarray(0, 20);
}

/**
 * Construct the frozen v1 Lotus `IS_BURN` output for a Forum post or vote.
 * - `up`: `branches = [t7_commitment]` (43-byte output)
 * - `down`: `branches = [t7_commitment, LOTUS_TOPIC_VOTE_DOWN_TAG]` (75-byte output)
 */
export function buildLotusForumBurnOutput(params: {
  readonly direction: TopicVoteDirection;
  readonly commitment: Uint8Array;
  readonly amountAtomic: bigint;
}): NativeBurnOutput {
  assertTopicAmount(params.amountAtomic);
  if (params.amountAtomic > LOTUS_V2_MAX_MONEY)
    throw new RangeError(`Lotus Forum burn exceeds MAX_MONEY (${LOTUS_V2_MAX_MONEY})`);
  if (!(params.commitment instanceof Uint8Array) || params.commitment.length !== 32)
    throw new Error("Forum commitment must be 32 bytes");
  const commitmentHex = toHex(params.commitment);
  const branches =
    params.direction === "down"
      ? [commitmentHex, LOTUS_TOPIC_VOTE_DOWN_TAG_HEX]
      : [commitmentHex];
  return {
    kind: "burn",
    value: params.amountAtomic,
    branches,
  };
}

export interface CreateLotusTopicOperationsParams {
  readonly wallet: LotusWallet;
  readonly relayBaseUrl: string;
  readonly author?: TopicAuthor;
  readonly fetch?: typeof fetch;
}

/**
 * Bind a {@link LotusWallet} and relay base URL to the chain-neutral
 * {@link TopicOperationCapability} interface for Forum posts and votes.
 */
export function createLotusTopicOperations(
  params: CreateLotusTopicOperationsParams
): TopicOperationCapability {
  const { wallet, author } = params;
  const chainIdentifier = wallet.chainIdentifier;
  const baseUrl = params.relayBaseUrl.replace(/\/+$/, "");
  const doFetch = params.fetch ?? fetch;

  return {
    chainIdentifier,
    ...(author ? { author } : {}),
    async submit(request: TopicOperationRequest): Promise<TopicOperationResult> {
      assertTopicAmount(request.amountAtomic);
      let target: Uint8Array;
      if (request.kind === "post") {
        if (request.direction !== "up")
          throw new Error("Forum post burn direction must be up");
        if (!request.postFrame)
          throw new Error("Forum post submission requires postFrame");
        target = topicBurnCommitment(request.postFrame).hash;
      } else {
        if (!(request.target instanceof Uint8Array) || request.target.length !== 32)
          throw new Error("Forum vote requires a 32-byte target hash");
        target = request.target;
      }
      const commitment = topicVoteCommitment(chainIdentifier, target);
      const burnOutput = buildLotusForumBurnOutput({
        direction: request.direction,
        commitment,
        amountAtomic: request.amountAtomic,
      });
      const signed = await wallet.signCustomTransaction({
        outputs: [burnOutput],
        label: `forum:${request.kind}:${request.direction}`,
        recordValue: request.amountAtomic,
        broadcast: false,
      });
      const submissionFrame =
        request.kind === "post"
          ? encodeTopicPostSubmission(request.postFrame!, [signed.rawBytes])
          : encodeTopicVote(chainIdentifier, target, [signed.rawBytes]);
      const url = request.kind === "post" ? `${baseUrl}/api/v1/topics` : `${baseUrl}/api/v1/topics/vote`;
      let response: Response;
      try {
        response = await doFetch(url, {
          method: "PUT",
          headers: {
            "Content-Type": "application/cbor",
            Accept: "application/cbor",
          },
          body: Uint8Array.from(submissionFrame),
        });
      } catch (error) {
        // Network failure: transaction may or may not have reached the relay; keep reservation.
        throw new TopicOperationPendingError(
          `Lotus forum ${request.kind} submission network error`,
          error
        );
      }
      const responseBytes = new Uint8Array(await response.arrayBuffer());
      if (!response.ok) {
        // On a 4xx relay refusal, release the pending UTXO claim only if Chronik confirms it is unknown.
        if (response.status >= 400 && response.status < 500) {
          await wallet.releaseIfUnknown(signed.txid).catch(() => undefined);
          throw new Error(
            `Lotus forum ${request.kind} refused by relay (HTTP ${response.status})`
          );
        }
        throw new TopicOperationPendingError(
          `Lotus forum ${request.kind} relay error (HTTP ${response.status})`,
          new Error(`HTTP ${response.status}`)
        );
      }
      let status: ForumOperationStatus<ParsedFrame>;
      try {
        const firstInput = signed.inputs[0]!;
        status = matchForumOperation(responseBytes, {
          network: chainIdentifier,
          submittedFrame: submissionFrame,
          targetHash: target,
          transactionHash: fromHex(signed.txid, 32),
          sender: lotusOutpointDedupSender(firstInput.txid, firstInput.outIdx),
          direction: request.direction === "up" ? 1 : 0,
          value: request.amountAtomic,
        });
      } catch (error) {
        throw new TopicOperationPendingError(
          "Lotus forum relay returned an unrecognized status frame",
          error
        );
      }
      if (status.state === 5) {
        await wallet.releaseIfUnknown(signed.txid).catch(() => undefined);
        throw new TopicOperationDroppedError(
          `Lotus forum ${request.kind} was dropped by the relay`,
          status
        );
      }
      await wallet.markRelaySubmitted(signed.txid);
      return {
        transactionSetHash: signed.txid,
        transactionHashes: [signed.txid],
        status,
      };
    },
    async reconcile(): Promise<void> {
      await wallet.reconcilePending();
    },
  };
}
