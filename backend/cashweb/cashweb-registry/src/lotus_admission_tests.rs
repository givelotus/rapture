//! End-to-end unit and HTTP integration tests for Lotus v7 relay admission:
//! - Mock Chronik `/broadcast-tx` (accepted, idempotent already-known/in-mempool, mempool conflict),
//!   `/tx/:id` (mempool, confirmed, 404 unknown), and `/branches/utxos`.
//! - Lotus v7 DM stamp admission (`validate_canonical_payment_set` + `broadcast_lotus_payments`).
//! - Lotus v7 Forum post & vote `IS_BURN` admission (`check_topic_burn_before_broadcast` + `submit_lotus`).
//! - Lotus v7 Group write payment (`verify_lotus_group_write_payment` + `GroupWriteRuntime`).
//! - `GET /chains` `accepted_payment_networks` advertisement.

use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex,
};

use axum::{
    body::Body,
    extract::Path,
    http::{header, Request, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Router,
};
use bitcoinsuite_chronik_client::proto;
use frank_cbor::{
    cbor_map, directory_signature_digest, encode_direct_message_crypto_context, encode_frame,
    message_fields as mf, message_types as mt, payment_commitment, recipient_payload_digest,
    validate_frame, AccountRef, CborValue, DirectMessageCryptoContext, EnvelopeFields,
    FramePayload, RelayBinding, Timestamp, ValidationResult,
};
use prost::Message;
use secp256k1_abc::{PublicKey, Secp256k1, SecretKey};
use sha2::{Digest, Sha256};
use tower::ServiceExt;

use crate::{
    canonical_dm_request::ExactRequest,
    chains::{
        bitcoin::{ChronikBroadcastOutcome, ChronikTxStatus},
        BitcoinChainAdapter, LotusPaymentPolicy, RelayChains,
    },
    directory_admission::{Checkpoint, CheckpointKind, Current, HistoricalEvidence, Status},
    evm_dm_payment::{
        admit_lotus_payments, broadcast_lotus_payments, submitted_stamp_value_wei,
        validate_canonical_payment_set, LotusDmBroadcastDecision, VerifiedStampPayment,
    },
    evm_dm_verify::canonical_stamp_lotus_branch_root,
    evm_rpc::Address,
    evm_topic_cbor::{check_topic_burn_before_broadcast, parse_topic_event, TopicBurnError},
    evm_topic_verify::VoteDirection,
    group_write_payment::{
        group_write_burn_commitment, group_write_relay_stamp_commitment,
        verify_lotus_group_relay_stamp, verify_lotus_group_write_burn, GroupPaymentError,
        GroupWriteTarget, LotusGroupWritePolicy, LotusRelayStampPolicy,
    },
    http::{
        groups::{GroupWritePaymentWire, GroupWriteRefusal, GroupWriteRuntime},
        server::RegistryServer,
    },
    lotus::{
        decode_lotus_tx, lotus_topic_vote_down_tag, regtest_chain_id,
        test_builder::{build_v7_tx, TestOutput},
        testnet_chain_id,
    },
    store::{
        evm_direct_messages::Claim,
        forum::ForumError,
        groups::{derive_group_id, GroupMessageEnvelope},
    },
};

fn make_frame(type_id: u32, version: u32, payload: &CborValue) -> Vec<u8> {
    encode_frame(
        EnvelopeFields {
            type_id,
            schema_version: version,
            min_reader_version: version,
        },
        FramePayload::Value(payload),
    )
    .unwrap()
}

#[derive(Clone, Default)]
struct MockChronikState {
    broadcast_mode: Arc<Mutex<MockBroadcastMode>>,
    broadcast_calls: Arc<AtomicUsize>,
    tx_status_mode: Arc<Mutex<MockTxStatusMode>>,
}

#[derive(Clone)]
enum MockBroadcastMode {
    Accept([u8; 32]),
    AcceptSubmitted,
    AlreadyKnown(&'static str),
    Conflict(&'static str),
    Refused(&'static str),
    Unavailable,
}

impl Default for MockBroadcastMode {
    fn default() -> Self {
        Self::Accept([0xaa; 32])
    }
}

#[derive(Clone, Default)]
enum MockTxStatusMode {
    #[default]
    Unknown,
    Mempool([u8; 32]),
    Confirmed {
        txid: [u8; 32],
        height: i32,
        block_hash: [u8; 32],
    },
}

async fn spawn_mock_chronik(state: MockChronikState) -> url::Url {
    let broadcast_state = state.clone();
    let tx_state = state.clone();
    let app = Router::new()
        .route(
            "/broadcast-tx",
            post(move |body: axum::body::Bytes| {
                let state = broadcast_state.clone();
                async move {
                    state.broadcast_calls.fetch_add(1, Ordering::SeqCst);
                    let mode = state.broadcast_mode.lock().unwrap().clone();
                    match mode {
                        MockBroadcastMode::Accept(_) | MockBroadcastMode::AcceptSubmitted => {
                            let txid = if let MockBroadcastMode::Accept(txid) = mode {
                                txid
                            } else {
                                let request = proto::BroadcastTxRequest::decode(body).unwrap();
                                decode_lotus_tx(&request.raw_tx, testnet_chain_id())
                                    .unwrap()
                                    .txid
                            };
                            let body = proto::BroadcastTxResponse {
                                txid: txid.to_vec(),
                            }
                            .encode_to_vec();
                            (
                                StatusCode::OK,
                                [(header::CONTENT_TYPE, "application/x-protobuf")],
                                body,
                            )
                                .into_response()
                        }
                        MockBroadcastMode::AlreadyKnown(msg)
                        | MockBroadcastMode::Conflict(msg)
                        | MockBroadcastMode::Refused(msg) => {
                            let body = proto::Error {
                                msg: msg.to_owned(),
                            }
                            .encode_to_vec();
                            (
                                StatusCode::BAD_REQUEST,
                                [(header::CONTENT_TYPE, "application/x-protobuf")],
                                body,
                            )
                                .into_response()
                        }
                        MockBroadcastMode::Unavailable => {
                            (StatusCode::SERVICE_UNAVAILABLE, "chronik unavailable").into_response()
                        }
                    }
                }
            }),
        )
        .route(
            "/tx/:id",
            get(move |Path(id): Path<String>| {
                let state = tx_state.clone();
                async move {
                    let mode = state.tx_status_mode.lock().unwrap().clone();
                    match mode {
                        MockTxStatusMode::Unknown => {
                            let body = proto::Error {
                                msg: "404: tx not found".into(),
                            }
                            .encode_to_vec();
                            (
                                StatusCode::NOT_FOUND,
                                [(header::CONTENT_TYPE, "application/x-protobuf")],
                                body,
                            )
                                .into_response()
                        }
                        MockTxStatusMode::Mempool(txid) => {
                            assert_eq!(id, hex::encode(txid));
                            let body = proto::Tx {
                                txid: txid.to_vec(),
                                block: None,
                                ..Default::default()
                            }
                            .encode_to_vec();
                            (
                                StatusCode::OK,
                                [(header::CONTENT_TYPE, "application/x-protobuf")],
                                body,
                            )
                                .into_response()
                        }
                        MockTxStatusMode::Confirmed {
                            txid,
                            height,
                            block_hash,
                        } => {
                            let body = proto::Tx {
                                txid: txid.to_vec(),
                                block: Some(proto::BlockMetadata {
                                    height,
                                    hash: block_hash.to_vec(),
                                    timestamp: 1_700_000_000,
                                    is_final: false,
                                }),
                                ..Default::default()
                            }
                            .encode_to_vec();
                            (
                                StatusCode::OK,
                                [(header::CONTENT_TYPE, "application/x-protobuf")],
                                body,
                            )
                                .into_response()
                        }
                    }
                }
            }),
        )
        .route(
            "/branches/utxos",
            post(|body: axum::body::Bytes| async move {
                let req = crate::lotus_index_proto::BranchQueryRequest::decode(body.as_ref())
                    .expect("valid BranchQueryRequest protobuf");
                assert_eq!(req.any_branch, vec![vec![0x77u8; 32]]);
                let resp = crate::lotus_index_proto::BranchQueryResponse {
                    items: vec![
                        crate::lotus_index_proto::BranchMatch {
                            record: Some(crate::lotus_index_proto::LotusOutputRecord {
                                txid: vec![0x55u8; 32],
                                out_idx: 0,
                                flags: 0,
                                value: 12_000,
                                branches: vec![vec![0x77u8; 32]],
                                paths: vec![crate::lotus_index_proto::LotusBranchPath {
                                    indices: vec![0],
                                }],
                                creation: Some(crate::lotus_index_proto::LotusTxLocation {
                                    height: 42,
                                    tx_index: 1,
                                    ..Default::default()
                                }),
                                spend: None,
                                ..Default::default()
                            }),
                            matching_positions: vec![0],
                        },
                        crate::lotus_index_proto::BranchMatch {
                            record: Some(crate::lotus_index_proto::LotusOutputRecord {
                                txid: vec![0x66u8; 32],
                                out_idx: 1,
                                flags: 0,
                                value: 9_999,
                                branches: vec![vec![0x77u8; 32]],
                                paths: vec![crate::lotus_index_proto::LotusBranchPath {
                                    indices: vec![0],
                                }],
                                creation: Some(crate::lotus_index_proto::LotusTxLocation {
                                    height: 41,
                                    tx_index: 1,
                                    ..Default::default()
                                }),
                                spend: Some(crate::lotus_index_proto::LotusSpendInfo {
                                    transaction: Some(crate::lotus_index_proto::LotusTxLocation {
                                        txid: vec![0x88u8; 32],
                                        ..Default::default()
                                    }),
                                    input_index: 0,
                                }),
                                ..Default::default()
                            }),
                            matching_positions: vec![0],
                        },
                    ],
                    exhausted: true,
                    ..Default::default()
                };
                (
                    StatusCode::OK,
                    [(header::CONTENT_TYPE, "application/x-protobuf")],
                    resp.encode_to_vec(),
                )
            }),
        );

    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::Server::from_tcp(listener)
            .unwrap()
            .serve(app.into_make_service())
            .await
            .unwrap();
    });
    format!("http://{addr}").parse().unwrap()
}

#[tokio::test]
async fn chronik_client_handles_broadcast_idempotency_conflict_tx_status_and_utxos() {
    let state = MockChronikState::default();
    let url = spawn_mock_chronik(state.clone()).await;
    let adapter = BitcoinChainAdapter::assume_verified("lotus-testnet", vec![], vec![url.clone()]);
    let expected_txid = [0xab; 32];

    // 1. Accepted broadcast
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::Accept(expected_txid);
    assert_eq!(
        adapter
            .chronik_broadcast_tx(&[0x07, 0x00], expected_txid)
            .await,
        ChronikBroadcastOutcome::Accepted {
            txid: expected_txid
        }
    );

    // 2. Idempotent txn-already-known and txn-already-in-mempool
    *state.broadcast_mode.lock().unwrap() =
        MockBroadcastMode::AlreadyKnown("400: broadcast failed: txn-already-known");
    assert_eq!(
        adapter
            .chronik_broadcast_tx(&[0x07, 0x00], expected_txid)
            .await,
        ChronikBroadcastOutcome::AlreadyKnown
    );
    *state.broadcast_mode.lock().unwrap() =
        MockBroadcastMode::AlreadyKnown("400: broadcast failed: txn-already-in-mempool");
    assert_eq!(
        adapter
            .chronik_broadcast_tx(&[0x07, 0x00], expected_txid)
            .await,
        ChronikBroadcastOutcome::AlreadyKnown
    );

    // 3. Conflict refusal
    *state.broadcast_mode.lock().unwrap() =
        MockBroadcastMode::Conflict("400: broadcast failed: txn-mempool-conflict");
    assert_eq!(
        adapter
            .chronik_broadcast_tx(&[0x07, 0x00], expected_txid)
            .await,
        ChronikBroadcastOutcome::Refused {
            reason: "txn-mempool-conflict".into(),
            is_conflict: true,
        }
    );

    // 4. GET /tx/:id states
    let mut txid = [0x33; 32];
    txid[0] = 1;
    *state.tx_status_mode.lock().unwrap() = MockTxStatusMode::Unknown;
    assert_eq!(
        adapter.chronik_tx_status(&txid).await.unwrap(),
        ChronikTxStatus::Unknown
    );
    *state.tx_status_mode.lock().unwrap() = MockTxStatusMode::Mempool(txid);
    assert_eq!(
        adapter.chronik_tx_status(&txid).await.unwrap(),
        ChronikTxStatus::Mempool
    );
    *state.tx_status_mode.lock().unwrap() = MockTxStatusMode::Confirmed {
        txid,
        height: 123,
        block_hash: [0x99; 32],
    };
    assert_eq!(
        adapter.chronik_tx_status(&txid).await.unwrap(),
        ChronikTxStatus::Confirmed {
            block_height: 123,
            block_hash: [0x99; 32],
        }
    );

    // 5. POST /branches/utxos (skips spent record)
    let utxos = adapter
        .chronik_v2_branch_utxos(&[0x77; 32], 50)
        .await
        .unwrap();
    assert_eq!(utxos.len(), 1);
    assert_eq!(utxos[0].txid, [0x55; 32]);
    assert_eq!(utxos[0].value, 12_000);
    assert_eq!(utxos[0].height, 42);
}

#[tokio::test]
async fn lotus_group_write_payment_verifies_and_broadcasts_via_chronik() {
    let state = MockChronikState::default();
    let url = spawn_mock_chronik(state.clone()).await;
    let adapter = Arc::new(BitcoinChainAdapter::assume_verified(
        "lotus-testnet",
        vec![],
        vec![url],
    ));

    let secp = Secp256k1::new();
    let write_sk = SecretKey::from_slice(&[0x21; 32]).unwrap();
    let write_pk = PublicKey::from_secret_key(&secp, &write_sk).serialize();
    let group_id_bytes = derive_group_id(&write_pk);
    let group_id = hex::encode(group_id_bytes);
    let mut envelope = GroupMessageEnvelope {
        group_id: group_id.clone(),
        epoch: 1,
        ciphertext: "01020304".into(),
        nonce: "000000000000000000000000".into(),
        write_sig: String::new(),
    };
    let digest = envelope.signing_digest().unwrap();
    let msg = secp256k1_abc::Message::from_slice(&digest).unwrap();
    envelope.write_sig = hex::encode(secp.sign(&msg, &write_sk).serialize_compact());

    let host_origin = "https://relay.example";
    let target = GroupWriteTarget {
        group_id: group_id_bytes,
        epoch: envelope.epoch,
        signing_digest: digest,
    };
    let burn_commitment = group_write_burn_commitment("lotus-testnet", &target);

    let policy = LotusGroupWritePolicy {
        network: "lotus-testnet".into(),
        chain_id: testnet_chain_id(),
        min_burn_atoms: 2_000,
        relay_stamp: None,
    };

    // Valid Lotus v7 burn: 2500 atoms permanently burned to burn_commitment (zero payee!)
    let valid_raw = build_v7_tx(
        [0x10; 32],
        0,
        &[TestOutput::NativeBurn {
            value: 2_500,
            branches: vec![burn_commitment],
        }],
    );
    let decoded = decode_lotus_tx(&valid_raw, testnet_chain_id()).unwrap();
    let verified =
        verify_lotus_group_write_burn(&policy, 2_000, &target, "lotus-testnet", &valid_raw)
            .unwrap();
    assert_eq!(verified.txid.0, decoded.txid);
    assert_eq!(verified.burn_atoms, 2_500);

    // Wrong IS_BURN commitment
    let wrong_commit_raw = build_v7_tx(
        [0x12; 32],
        0,
        &[TestOutput::NativeBurn {
            value: 2_500,
            branches: vec![[0xff; 32]],
        }],
    );
    assert_eq!(
        verify_lotus_group_write_burn(&policy, 2_000, &target, "lotus-testnet", &wrong_commit_raw),
        Err(GroupPaymentError::WrongCommitment)
    );

    // Mismatched group_id rejected
    let wrong_group_target = GroupWriteTarget {
        group_id: [0xaa; 32],
        ..target
    };
    assert_eq!(
        verify_lotus_group_write_burn(
            &policy,
            2_000,
            &wrong_group_target,
            "lotus-testnet",
            &valid_raw
        ),
        Err(GroupPaymentError::WrongCommitment)
    );

    // Mismatched signing_digest (messageDigest) rejected
    let wrong_digest_target = GroupWriteTarget {
        signing_digest: [0xbb; 32],
        ..target
    };
    assert_eq!(
        verify_lotus_group_write_burn(
            &policy,
            2_000,
            &wrong_digest_target,
            "lotus-testnet",
            &valid_raw
        ),
        Err(GroupPaymentError::WrongCommitment)
    );

    // Insufficient burn (< min_burn_atoms) rejected as Underpaid
    let underpaid_raw = build_v7_tx(
        [0x13; 32],
        0,
        &[TestOutput::NativeBurn {
            value: 1_999,
            branches: vec![burn_commitment],
        }],
    );
    assert!(matches!(
        verify_lotus_group_write_burn(&policy, 2_000, &target, "lotus-testnet", &underpaid_raw),
        Err(GroupPaymentError::Underpaid {
            required: 2_000,
            actual: 1_999,
            ..
        })
    ));

    // Wrong network rejected
    assert!(matches!(
        verify_lotus_group_write_burn(&policy, 2_000, &target, "lotus-regtest", &valid_raw),
        Err(GroupPaymentError::WrongNetwork { .. })
    ));

    // Runtime verify + check_funded + broadcast via Chronik mock (no optional relay stamp)
    let conf = cashweb_config::GroupWritesConf {
        min_price_wei: "1000".into(),
        payee: "0x000000000000000000000000000000000000dEaD".into(),
    };
    let runtime =
        GroupWriteRuntime::without_upstream("monad-testnet", &conf, &host_origin.parse().unwrap())
            .unwrap()
            .with_lotus_burn(Arc::clone(&adapter), 2_000, None)
            .unwrap();
    let policy_body = runtime.body(None);
    assert_eq!(policy_body.network, "lotus-testnet");
    assert_eq!(policy_body.min_price_wei, "2000");
    assert_eq!(policy_body.price_wei, "2000");
    assert!(policy_body.relay_stamp.is_none());

    let wire = GroupWritePaymentWire {
        network: "lotus-testnet".into(),
        raw_transaction: hex::encode(&valid_raw),
    };
    let runtime_verified = runtime
        .verify(&group_id, &envelope, &wire, None, None)
        .unwrap();
    assert_eq!(runtime_verified.tx_hash().0, decoded.txid);
    assert_eq!(runtime.min_price_for(&runtime_verified), 2_000);

    // Relay-agnostic portability: exact same burn tx verifies on a different relay origin!
    let other_relay = GroupWriteRuntime::without_upstream(
        "monad-testnet",
        &conf,
        &"https://mirror-relay.example".parse().unwrap(),
    )
    .unwrap()
    .with_lotus_burn(Arc::clone(&adapter), 2_000, None)
    .unwrap();
    let mirrored_ok = other_relay
        .verify(&group_id, &envelope, &wire, None, None)
        .unwrap();
    assert_eq!(mirrored_ok.tx_hash().0, decoded.txid);

    // 1. Accepted by Chronik -> check_funded passes
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::Accept(decoded.txid);
    runtime.check_funded(&runtime_verified).await.unwrap();
    assert_eq!(state.broadcast_calls.load(Ordering::SeqCst), 1);

    // 2. Idempotent AlreadyKnown -> check_funded passes
    *state.broadcast_mode.lock().unwrap() =
        MockBroadcastMode::AlreadyKnown("400: broadcast failed: txn-already-in-mempool");
    runtime.check_funded(&runtime_verified).await.unwrap();

    // 3. Mempool conflict -> StaleNonce refusal before commit
    *state.broadcast_mode.lock().unwrap() =
        MockBroadcastMode::Conflict("400: broadcast failed: txn-mempool-conflict");
    assert_eq!(
        runtime.check_funded(&runtime_verified).await,
        Err(GroupWriteRefusal::StaleNonce)
    );

    // 4. Non-conflict refusal -> NotReady refusal before commit
    *state.broadcast_mode.lock().unwrap() =
        MockBroadcastMode::Refused("400: broadcast failed: min relay fee not met");
    assert_eq!(
        runtime.check_funded(&runtime_verified).await,
        Err(GroupWriteRefusal::NotReady("payment_refused"))
    );

    // 5. Chronik unavailable (503) -> CheckUnavailable before commit
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::Unavailable;
    assert!(matches!(
        runtime.check_funded(&runtime_verified).await,
        Err(GroupWriteRefusal::CheckUnavailable(_))
    ));

    // Post-commit broadcast still works cleanly
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::Accept(decoded.txid);
    runtime.broadcast(&group_id, &runtime_verified).await;
    assert!(state.broadcast_calls.load(Ordering::SeqCst) >= 6);
}

fn encode_topic_post_submission(
    network: &str,
    topic: &str,
    body: &[u8],
    burn_txs: Vec<Vec<u8>>,
) -> Vec<u8> {
    let post_frame = frank_cbor::encode_forum_post(
        network,
        topic,
        None,
        &Timestamp {
            seconds: 1,
            nanoseconds: 0,
        },
        &[frank_cbor::ForumEntry::Post {
            title: Some(String::from_utf8_lossy(body).into_owned()),
            url: None,
            message: Some("lotus v7 burn test".into()),
            unknown: vec![],
        }],
    )
    .unwrap();
    let sub_payload = cbor_map(vec![
        (
            mf::topic_post_submission::NETWORK,
            CborValue::Text(network.into()),
        ),
        (
            mf::topic_post_submission::POST_FRAME,
            CborValue::Bytes(post_frame),
        ),
        (
            mf::topic_post_submission::BURN_TXS,
            CborValue::Array(burn_txs.into_iter().map(CborValue::Bytes).collect()),
        ),
    ]);
    make_frame(mt::TYPE_TOPIC_POST_SUBMISSION, 1, &sub_payload)
}

fn encode_topic_vote_submission(
    network: &str,
    target_hash: &[u8; 32],
    burn_txs: Vec<Vec<u8>>,
) -> Vec<u8> {
    let sub_payload = cbor_map(vec![
        (
            mf::topic_vote_submission::NETWORK,
            CborValue::Text(network.into()),
        ),
        (
            mf::topic_vote_submission::TARGET_HASH,
            CborValue::Bytes(target_hash.to_vec()),
        ),
        (
            mf::topic_vote_submission::BURN_TXS,
            CborValue::Array(burn_txs.into_iter().map(CborValue::Bytes).collect()),
        ),
    ]);
    make_frame(mt::TYPE_TOPIC_VOTE_SUBMISSION, 1, &sub_payload)
}

#[tokio::test]
async fn lotus_forum_post_and_vote_burns_verify_and_broadcast_via_chronik() {
    let state = MockChronikState::default();
    let url = spawn_mock_chronik(state.clone()).await;
    let adapter = BitcoinChainAdapter::assume_verified("lotus-testnet", vec![], vec![url.clone()]);
    let policy = crate::forum::policy(0, Address([0; 20]));

    let probe_frame =
        encode_topic_post_submission("lotus-testnet", "lotus", b"hello v7", vec![vec![0x07]]);
    let probe_event = parse_topic_event(&probe_frame, "lotus-testnet").unwrap();
    let post_hash = *probe_event.target_hash();
    let commitment = *probe_event.commitment();

    // 1. Valid Up-burn post submission
    let up_burn_raw = build_v7_tx(
        [0x41; 32],
        0,
        &[TestOutput::NativeBurn {
            value: 5_000,
            branches: vec![commitment],
        }],
    );
    let up_decoded = decode_lotus_tx(&up_burn_raw, testnet_chain_id()).unwrap();
    let post_frame = encode_topic_post_submission(
        "lotus-testnet",
        "lotus",
        b"hello v7",
        vec![up_burn_raw.clone()],
    );
    let post_event = parse_topic_event(&post_frame, "lotus-testnet").unwrap();
    let checked = check_topic_burn_before_broadcast(&post_event, &policy).unwrap();
    assert_eq!(checked.direction, VoteDirection::Up);
    assert_eq!(checked.value_wei, 5_000);
    assert_eq!(checked.lead().tx_hash.0, up_decoded.txid);

    // 2. Post with Down-burn rejected
    let down_burn_raw = build_v7_tx(
        [0x42; 32],
        0,
        &[TestOutput::NativeBurn {
            value: 5_000,
            branches: vec![commitment, lotus_topic_vote_down_tag()],
        }],
    );
    let bad_post_frame = encode_topic_post_submission(
        "lotus-testnet",
        "lotus",
        b"hello v7",
        vec![down_burn_raw.clone()],
    );
    let bad_post_event = parse_topic_event(&bad_post_frame, "lotus-testnet").unwrap();
    assert!(matches!(
        check_topic_burn_before_broadcast(&bad_post_event, &policy)
            .unwrap_err()
            .into_cause(),
        TopicBurnError::PostBurnNotUp
    ));

    // 3. Wrong IS_BURN commitment rejected
    let wrong_burn_raw = build_v7_tx(
        [0x43; 32],
        0,
        &[TestOutput::NativeBurn {
            value: 5_000,
            branches: vec![[0xee; 32]],
        }],
    );
    let wrong_frame =
        encode_topic_post_submission("lotus-testnet", "lotus", b"hello v7", vec![wrong_burn_raw]);
    let wrong_event = parse_topic_event(&wrong_frame, "lotus-testnet").unwrap();
    assert!(matches!(
        check_topic_burn_before_broadcast(&wrong_event, &policy)
            .unwrap_err()
            .into_cause(),
        TopicBurnError::WrongCommitment
    ));

    // 4. End-to-end submit_lotus into forum::Owner with Chronik mock
    let dir = tempdir::TempDir::new("lotus-forum-test").unwrap();
    let objects: Arc<dyn crate::store::large_values::ObjectStore> = Arc::new(
        crate::store::large_values::LocalFsObjectStore::new(dir.path().join("objects")),
    );
    let owner = crate::forum::Owner::beside(dir.path().join("registry"), objects);

    // Accepted post
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::Accept(up_decoded.txid);
    let status_bytes = owner
        .submit_lotus("lotus-testnet", policy, &post_frame, &adapter)
        .await
        .unwrap();
    assert!(!status_bytes.is_empty());
    assert!(owner.contains("lotus-testnet", policy, &post_hash).unwrap());
    assert!(owner
        .view("lotus-testnet", policy, &post_hash)
        .unwrap()
        .is_some());

    // Down-vote on that post, accepted idempotently via txn-already-in-mempool
    let vote_frame = encode_topic_vote_submission("lotus-testnet", &post_hash, vec![down_burn_raw]);
    *state.broadcast_mode.lock().unwrap() =
        MockBroadcastMode::AlreadyKnown("400: broadcast failed: txn-already-in-mempool");
    owner
        .submit_lotus("lotus-testnet", policy, &vote_frame, &adapter)
        .await
        .unwrap();

    // Conflict refusal on a new vote returns ForumError::Refused
    let conflict_burn_raw = build_v7_tx(
        [0x44; 32],
        0,
        &[TestOutput::NativeBurn {
            value: 1_000,
            branches: vec![commitment],
        }],
    );
    let conflict_vote_frame =
        encode_topic_vote_submission("lotus-testnet", &post_hash, vec![conflict_burn_raw]);
    *state.broadcast_mode.lock().unwrap() =
        MockBroadcastMode::Conflict("400: broadcast failed: txn-mempool-conflict");
    let refused = owner
        .submit_lotus("lotus-testnet", policy, &conflict_vote_frame, &adapter)
        .await;
    assert!(
        matches!(refused, Err(ForumError::Refused(msg)) if msg.contains("txn-mempool-conflict"))
    );

    // 5. Reconciler confirms mined Counted post when Chronik reports Confirmed
    *state.tx_status_mode.lock().unwrap() = MockTxStatusMode::Confirmed {
        txid: up_decoded.txid,
        height: 77,
        block_hash: [0x88; 32],
    };
    let report = owner
        .reconcile_lotus("lotus-testnet", policy, &adapter, crate::forum::now())
        .await
        .unwrap();
    assert_eq!(report.confirmed, 1);

    // 6. Topic listing and discovery HTTP endpoints serve Lotus forum posts
    let server_dir = tempdir::TempDir::new("lotus-forum-http-test").unwrap();
    let db = crate::store::db::Db::open(server_dir.path().join("db.rocksdb")).unwrap();
    let registry = Arc::new(crate::registry::Registry::new(
        db,
        Arc::new(crate::disabled_chain_adapter::DisabledChainAdapter),
        bitcoinsuite_core::Net::Regtest,
    ));
    let event_bus = registry.event_bus().clone();
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::Accept(up_decoded.txid);
    registry
        .lotus_forum()
        .submit_lotus("lotus-testnet", policy, &post_frame, &adapter)
        .await
        .unwrap();
    let chains = Arc::new(
        RelayChains::for_test("monad-testnet")
            .with_bitcoin(BitcoinChainAdapter::assume_verified(
                "lotus-testnet",
                vec![],
                vec![url],
            ))
            .with_lotus_payment(LotusPaymentPolicy {
                network: "lotus-testnet",
                exclusive: false,
                min_value_atoms: 546,
                group_writes_min_burn_atoms: 1_000,
                group_writes_stamp_payee_branch_root: None,
                group_writes_stamp_min_atoms: 546,
                min_enrollment_burn_atoms: 0,
            }),
    );
    let server = RegistryServer {
        quota_backend: crate::http::hourly_quota::QuotaBackend::local(),
        registry,
        peers: Arc::new(crate::p2p::peers::Peers::new(
            "https://relay.example".into(),
            vec![],
        )),
        pop_gate: Arc::new(None),
        curated_defaults: Arc::new(vec![]),
        evm_mailbox: crate::evm_mailbox::EvmMailboxRuntime::Disabled,
        evm_rpc: None,
        bitcoin_proxy: None,
        solana_proxy: None,
        chains,
        forum: None,
        group_writes: None,
        spa_dir: None,
        event_bus,
    };
    let router = server.into_router();
    let list_resp = router
        .clone()
        .oneshot(
            Request::get("/api/v1/topics?topic=lotus&network=lotus-testnet")
                .header(header::ACCEPT, "application/cbor")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_resp.status(), StatusCode::OK);
    let list_bytes = hyper::body::to_bytes(list_resp.into_body()).await.unwrap();
    let ValidationResult::Parsed(list_parsed) =
        validate_frame(&list_bytes, &frank_cbor::relay_context()).unwrap()
    else {
        panic!("expected parsed topic page");
    };
    match list_parsed.typed.as_deref() {
        Some(frank_cbor::TypedPayload::ForumTopicPage(page)) => {
            assert_eq!(page.rows.len(), 1);
        }
        other => panic!("expected ForumTopicPage, got {other:?}"),
    }

    let disc_resp = router
        .oneshot(
            Request::get("/api/v1/topics/discover")
                .header(header::ACCEPT, "application/cbor")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(disc_resp.status(), StatusCode::OK);
    let disc_bytes = hyper::body::to_bytes(disc_resp.into_body()).await.unwrap();
    let ValidationResult::Parsed(disc_parsed) =
        validate_frame(&disc_bytes, &frank_cbor::relay_context()).unwrap()
    else {
        panic!("expected parsed discovery page");
    };
    match disc_parsed.typed.as_deref() {
        Some(frank_cbor::TypedPayload::ForumDiscoveryPage(page)) => {
            assert_eq!(page.entries.len(), 1);
            assert_eq!(page.entries[0].topic, "lotus");
        }
        other => panic!("expected ForumDiscoveryPage, got {other:?}"),
    }
}

#[tokio::test]
async fn lotus_dm_stamp_verifies_t3a_branch_root_and_broadcasts_via_chronik() {
    let network = "lotus-testnet";
    let secp = Secp256k1::new();
    let recip_sk = SecretKey::from_slice(&[0x31; 32]).unwrap();
    let recip_pk = PublicKey::from_secret_key(&secp, &recip_sk).serialize();
    let msg_sk = SecretKey::from_slice(&[0x32; 32]).unwrap();
    let msg_pk = PublicKey::from_secret_key(&secp, &msg_sk).serialize();
    let stamp_sk = SecretKey::from_slice(&[0x33; 32]).unwrap();
    let stamp_pk = PublicKey::from_secret_key(&secp, &stamp_sk).serialize();
    let eph_sk = SecretKey::from_slice(&[0x34; 32]).unwrap();
    let eph_pk = PublicKey::from_secret_key(&secp, &eph_sk).serialize();
    let mut shared_point = PublicKey::from_slice(&stamp_pk).unwrap();
    shared_point.mul_assign(&secp, &eph_sk[..]).unwrap();
    let shared_bytes = shared_point.serialize();

    // Produce valid T3b DLEQ proof for (G, P=stamp_pk, E=eph_pk, X=shared_bytes) with secret eph_sk.
    let nonce_sk = SecretKey::from_slice(&[0x35; 32]).unwrap();
    let r1 = PublicKey::from_secret_key(&secp, &nonce_sk);
    let mut r2 = PublicKey::from_slice(&stamp_pk).unwrap();
    r2.mul_assign(&secp, &nonce_sk[..]).unwrap();
    let mut one = [0u8; 32];
    one[31] = 1;
    let gen = PublicKey::from_secret_key(&secp, &SecretKey::from_slice(&one).unwrap());
    let mut transcript = Vec::new();
    let domain = b"frank/stamp-dleq/v1";
    transcript.extend_from_slice(&(domain.len() as u16).to_be_bytes());
    transcript.extend_from_slice(domain);
    transcript.extend_from_slice(&(network.len() as u16).to_be_bytes());
    transcript.extend_from_slice(network.as_bytes());
    for q in [
        gen.serialize(),
        stamp_pk,
        eph_pk,
        shared_bytes,
        r1.serialize(),
        r2.serialize(),
    ] {
        transcript.extend_from_slice(&q);
    }
    let challenge: [u8; 32] = Sha256::digest(&transcript).into();
    let mut response = SecretKey::from_slice(&challenge).unwrap();
    response.mul_assign(&eph_sk[..]).unwrap();
    response.add_assign(&nonce_sk[..]).unwrap();
    let mut dleq_proof = Vec::with_capacity(64);
    dleq_proof.extend_from_slice(&challenge);
    dleq_proof.extend_from_slice(&response[..]);

    // Build recipient directory statement (schema v4) + attestation on lotus-testnet by adapting
    // the checked-in dm-runtime.json statement template.
    let corpus: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../docs/protocol/cbor/vectors/dm-runtime.json"
    ))
    .unwrap();
    let template_stmt = hex::decode(corpus["runtime_case"]["statement"].as_str().unwrap()).unwrap();
    let ValidationResult::Parsed(parsed_stmt) =
        validate_frame(&template_stmt, &frank_cbor::preview_directory_context()).unwrap()
    else {
        panic!("expected parsed template statement");
    };
    let acct = |pk: &[u8; 33]| {
        cbor_map(vec![
            (mf::account_ref::KEY_TYPE, CborValue::Int(1)),
            (mf::account_ref::KEY_BYTES, CborValue::Bytes(pk.to_vec())),
        ])
    };
    let mut stmt_payload = parsed_stmt.payload;
    let set_field = |val: &mut CborValue, key: u64, new_v: CborValue| {
        let CborValue::Map(entries) = val else {
            panic!("map")
        };
        if let Some((_, slot)) = entries.iter_mut().find(|(k, _)| *k == key) {
            *slot = new_v;
        } else {
            entries.push((key, new_v));
            entries.sort_by_key(|(k, _)| *k);
        }
    };
    set_field(&mut stmt_payload, 0, CborValue::Text(network.into()));
    set_field(&mut stmt_payload, 1, acct(&recip_pk));
    set_field(&mut stmt_payload, 2, CborValue::Int(0));
    set_field(
        &mut stmt_payload,
        3,
        CborValue::Map(vec![(0, CborValue::Int(100)), (1, CborValue::Int(0))]),
    );
    set_field(
        &mut stmt_payload,
        6,
        CborValue::Map(vec![(0, CborValue::Int(3500)), (1, CborValue::Int(0))]),
    );
    set_field(&mut stmt_payload, 8, acct(&stamp_pk));
    set_field(&mut stmt_payload, 10, acct(&msg_pk));
    set_field(&mut stmt_payload, 11, CborValue::Int(0));
    set_field(&mut stmt_payload, 12, CborValue::Int(0));
    set_field(&mut stmt_payload, 13, CborValue::Null);
    let stmt_frame = make_frame(mt::TYPE_DIRECTORY_STATEMENT, 4, &stmt_payload);
    let stmt_parsed =
        match validate_frame(&stmt_frame, &frank_cbor::preview_directory_context()).unwrap() {
            ValidationResult::Parsed(p) => p,
            _ => panic!("expected parsed statement"),
        };
    let stmt_hash = frank_cbor::content_hash(&stmt_parsed).unwrap();
    let sig_digest = directory_signature_digest(network, &stmt_frame).unwrap();
    let sig = secp
        .sign(
            &secp256k1_abc::Message::from_slice(&sig_digest).unwrap(),
            &recip_sk,
        )
        .serialize_der()
        .to_vec();
    let att_payload = CborValue::Map(vec![
        (0, CborValue::Bytes(stmt_frame.clone())),
        (
            1,
            CborValue::Array(vec![CborValue::Map(vec![
                (0, CborValue::Int(1)),
                (1, acct(&recip_pk)),
                (2, CborValue::Bytes(sig)),
            ])]),
        ),
    ]);
    let att_frame = make_frame(mt::TYPE_DIRECTORY_ATTESTATION, 1, &att_payload);
    let evidence = HistoricalEvidence {
        hash: stmt_hash,
        statement: stmt_frame,
        attestation: att_frame,
    };
    let acct_ref = |pk: &[u8; 33]| AccountRef {
        key_type: 1,
        key_bytes: pk.to_vec(),
    };
    let now_ts = Timestamp {
        seconds: 200,
        nanoseconds: 0,
    };
    let recipient_current = Current {
        evidence: evidence.clone(),
        message_key: acct_ref(&msg_pk),
        stamp_key: acct_ref(&stamp_pk),
        previous_stamp: None,
        relay: RelayBinding {
            relay_id: vec![],
            endpoint: "https://relay.example".into(),
            identity: acct_ref(&recip_pk),
            expiry: Timestamp {
                seconds: 3500,
                nanoseconds: 0,
            },
            unknown: vec![],
        },
        revision: 0,
        generations: [0, 0],
        status: Status {
            checkpoint: Checkpoint {
                kind: CheckpointKind::CommittedPrefix,
                identity: [0; 32],
                anchor: evidence.hash,
                head: Some(evidence.hash),
                accepted: 1,
                retained: 1,
                evidence_digest: [0; 32],
                checked_time: (now_ts.seconds, now_ts.nanoseconds),
                forked: false,
            },
            head: Some(evidence.hash),
            revision: Some(0),
            generations: Some([0, 0]),
            current_stamp: Some(acct_ref(&stamp_pk)),
            previous_stamp: None,
            accepted: 1,
            retained: 1,
            charged_bytes: evidence.statement.len() + evidence.attestation.len(),
            forked: false,
            checked_time: now_ts,
        },
    };

    // Derive T3a 32-byte keyhash branch root for child_index 0.
    let expected_root =
        canonical_stamp_lotus_branch_root(network, &acct_ref(&stamp_pk), &shared_bytes, 0).unwrap();

    // Build RecipientPayload (type 11, schema 2, sealed sender) + DirectMessage (type 10).
    let recip_payload = cbor_map(vec![
        (
            mf::recipient_encrypted_payload_v2::NETWORK,
            CborValue::Text(network.into()),
        ),
        (
            mf::recipient_encrypted_payload_v2::RECIPIENT,
            acct(&recip_pk),
        ),
        (mf::recipient_encrypted_payload_v2::SUITE, CborValue::Int(1)),
        (
            mf::recipient_encrypted_payload_v2::EPHEMERAL_POINT,
            CborValue::Bytes(eph_pk.to_vec()),
        ),
        (
            mf::recipient_encrypted_payload_v2::SHARED_POINT,
            CborValue::Bytes(shared_bytes.to_vec()),
        ),
        (
            mf::recipient_encrypted_payload_v2::DLEQ_PROOF,
            CborValue::Bytes(dleq_proof.clone()),
        ),
        (
            mf::recipient_encrypted_payload_v2::CRYPTO_BOX_ENVELOPE,
            CborValue::Bytes(vec![0xaa; 32]),
        ),
    ]);
    let recip_frame = make_frame(mt::TYPE_RECIPIENT_ENCRYPTED_PAYLOAD, 2, &recip_payload);
    let payload_digest = recipient_payload_digest(network, &recip_frame).unwrap();
    let t4 = payment_commitment(&payload_digest, 0);

    let context_bytes = encode_direct_message_crypto_context(&DirectMessageCryptoContext {
        network,
        sender: None,
        recipient: &acct_ref(&recip_pk),
        sender_directory_hash: None,
        recipient_directory_hash: &stmt_hash,
        sender_message_key: None,
        recipient_message_key: &acct_ref(&msg_pk),
        stamp_key: &acct_ref(&stamp_pk),
        ephemeral_point: &eph_pk,
        shared_point: &shared_bytes,
        dleq_proof: &dleq_proof,
    })
    .unwrap();

    let build_dm_request = |tx_raw: Vec<u8>,
                            member_txid: [u8; 32],
                            member_addr: [u8; 32],
                            member_val: u64| {
        let member = cbor_map(vec![
            (mf::payment_member::NETWORK, CborValue::Text(network.into())),
            (
                mf::payment_member::TRANSACTION_ID,
                CborValue::Bytes(member_txid.to_vec()),
            ),
            (mf::payment_member::VALUE, CborValue::Int(member_val.into())),
            (
                mf::payment_member::ADDRESS,
                CborValue::Bytes(member_addr.to_vec()),
            ),
            (mf::payment_member::CHILD_INDEX, CborValue::Int(0)),
            (
                mf::payment_member::COMMITMENT,
                CborValue::Bytes(t4.to_vec()),
            ),
        ]);
        let dm_payload = cbor_map(vec![
            (
                mf::direct_message_delivery::NETWORK,
                CborValue::Text(network.into()),
            ),
            (mf::direct_message_delivery::DESTINATION, acct(&stamp_pk)),
            (
                mf::direct_message_delivery::PAYLOAD_FRAME,
                CborValue::Bytes(recip_frame.clone()),
            ),
            (
                mf::direct_message_delivery::PAYLOAD_DIGEST,
                CborValue::Bytes(payload_digest.to_vec()),
            ),
            (
                mf::direct_message_delivery::PAYMENTS,
                CborValue::Array(vec![member]),
            ),
        ]);
        let dm_frame = make_frame(mt::TYPE_DIRECT_MESSAGE_DELIVERY, 1, &dm_payload);
        let txs_cbor =
            frank_cbor::encode_canonical(&CborValue::Array(vec![CborValue::Bytes(tx_raw)]))
                .unwrap();
        let boundary = "lotus-dm-boundary";
        let mut body = Vec::new();
        let mut add_part = |name: &str, ct: &str, data: &[u8]| {
            body.extend_from_slice(
                    format!(
                        "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\nContent-Type: {ct}\r\n\r\n"
                    )
                    .as_bytes(),
                );
            body.extend_from_slice(data);
            body.extend_from_slice(b"\r\n");
        };
        add_part("delivery", "application/vnd.frank.cbor", &dm_frame);
        add_part("context", "application/cbor", &context_bytes);
        add_part("transactions", "application/cbor", &txs_cbor);
        body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
        ExactRequest::parse(body, format!("multipart/form-data; boundary={boundary}")).unwrap()
    };

    // 1. Valid Lotus v7 DM stamp
    let valid_tx = build_v7_tx(
        [0x51; 32],
        0,
        &[TestOutput::SpendableNative {
            value: 1_500,
            branch_root: expected_root,
        }],
    );
    let decoded = decode_lotus_tx(&valid_tx, testnet_chain_id()).unwrap();
    let req = build_dm_request(valid_tx.clone(), decoded.txid, expected_root, 1_000);
    crate::evm_dm_verify::verify_canonical_stamp(crate::evm_dm_verify::CanonicalStampCheckInput {
        delivery: req.delivery(),
        context: req.context(),
        recipient_current: &recipient_current,
        directory_network: network,
        recipient_evidence: None,
    })
    .expect("verify_canonical_stamp");
    let input = validate_canonical_payment_set(
        req,
        &recipient_current,
        None,
        network,
        network,
        0,
        546,
        546,
    )
    .unwrap();
    assert_eq!(input.verified_payments().len(), 1);
    assert!(matches!(
        input.verified_payments()[0],
        VerifiedStampPayment::Lotus {
            txid,
            vout: 0,
            branch_root,
            value_atoms: 1_500,
        } if txid.0 == decoded.txid && branch_root == expected_root
    ));

    // 2. Wrong chain_id (regtest txid submitted for testnet) rejected
    let regtest_decoded = decode_lotus_tx(&valid_tx, regtest_chain_id()).unwrap();
    let bad_chain_req =
        build_dm_request(valid_tx.clone(), regtest_decoded.txid, expected_root, 1_000);
    assert!(validate_canonical_payment_set(
        bad_chain_req,
        &recipient_current,
        None,
        network,
        network,
        0,
        546,
        546,
    )
    .is_err());

    // 3. Wrong branch root rejected
    let wrong_dest_tx = build_v7_tx(
        [0x52; 32],
        0,
        &[TestOutput::SpendableNative {
            value: 1_500,
            branch_root: [0xde; 32],
        }],
    );
    let wrong_dest_decoded = decode_lotus_tx(&wrong_dest_tx, testnet_chain_id()).unwrap();
    let bad_dest_req =
        build_dm_request(wrong_dest_tx, wrong_dest_decoded.txid, expected_root, 1_000);
    assert!(validate_canonical_payment_set(
        bad_dest_req,
        &recipient_current,
        None,
        network,
        network,
        0,
        546,
        546,
    )
    .is_err());

    // 4. Below min_value_atoms rejected
    let low_tx = build_v7_tx(
        [0x53; 32],
        0,
        &[TestOutput::SpendableNative {
            value: 500,
            branch_root: expected_root,
        }],
    );
    let low_decoded = decode_lotus_tx(&low_tx, testnet_chain_id()).unwrap();
    let low_req = build_dm_request(low_tx, low_decoded.txid, expected_root, 500);
    assert!(validate_canonical_payment_set(
        low_req,
        &recipient_current,
        None,
        network,
        network,
        0,
        546,
        546,
    )
    .is_err());

    // 5. Chronik admission gating (admit_lotus_payments) & broadcast outcomes
    let state = MockChronikState::default();
    let url = spawn_mock_chronik(state.clone()).await;
    let adapter = BitcoinChainAdapter::assume_verified(network, vec![], vec![url.clone()]);
    let claim = Claim {
        request: input.request.clone(),
        policy: input.policy.clone(),
        delivered_at: 1_700_000_000_000,
    };

    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::Accept(decoded.txid);
    assert_eq!(
        admit_lotus_payments(&adapter, &input).await,
        LotusDmBroadcastDecision::Accepted
    );
    assert_eq!(
        broadcast_lotus_payments(&adapter, &claim).await,
        vec![Ok("accepted")]
    );

    *state.broadcast_mode.lock().unwrap() =
        MockBroadcastMode::AlreadyKnown("400: broadcast failed: txn-already-known");
    assert_eq!(
        admit_lotus_payments(&adapter, &input).await,
        LotusDmBroadcastDecision::Accepted
    );
    assert_eq!(
        broadcast_lotus_payments(&adapter, &claim).await,
        vec![Ok("already held")]
    );

    *state.broadcast_mode.lock().unwrap() =
        MockBroadcastMode::Conflict("400: broadcast failed: txn-mempool-conflict");
    assert!(matches!(
        admit_lotus_payments(&adapter, &input).await,
        LotusDmBroadcastDecision::Refused {
            reason: "mempool_conflict",
            ..
        }
    ));
    let conflict_out = broadcast_lotus_payments(&adapter, &claim).await;
    assert_eq!(conflict_out.len(), 1);
    assert!(conflict_out[0]
        .as_ref()
        .unwrap_err()
        .contains("mempool conflict"));

    *state.broadcast_mode.lock().unwrap() =
        MockBroadcastMode::Refused("400: broadcast failed: min relay fee not met");
    assert!(matches!(
        admit_lotus_payments(&adapter, &input).await,
        LotusDmBroadcastDecision::Refused {
            reason: "payment_refused",
            ..
        }
    ));

    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::Unavailable;
    assert!(matches!(
        admit_lotus_payments(&adapter, &input).await,
        LotusDmBroadcastDecision::Unavailable(_)
    ));

    // 6. Wakeup stamp value must count ONLY the recipient's verified T3a output, excluding
    //    large sender change outputs.
    let with_change_tx = build_v7_tx(
        [0x54; 32],
        0,
        &[
            TestOutput::SpendableNative {
                value: 546,
                branch_root: expected_root,
            },
            TestOutput::SpendableNative {
                value: 10_000_000_000,
                branch_root: [0xca; 32],
            },
        ],
    );
    let with_change_decoded = decode_lotus_tx(&with_change_tx, testnet_chain_id()).unwrap();
    let with_change_req =
        build_dm_request(with_change_tx, with_change_decoded.txid, expected_root, 546);
    let with_change_input = validate_canonical_payment_set(
        with_change_req,
        &recipient_current,
        None,
        network,
        network,
        0,
        546,
        546,
    )
    .unwrap();
    let with_change_claim = Claim {
        request: with_change_input.request,
        policy: with_change_input.policy,
        delivered_at: 1_700_000_000_000,
    };
    assert_eq!(submitted_stamp_value_wei(&with_change_claim), 546);

    // 7. End-to-end DM admission + store gating (`admit_and_claim_canonical_dm`):
    //    Chronik Refused (conflict or policy) and Unavailable MUST NOT store the DM;
    //    only Chronik Accepted stores it in `registry.canonical_dm()`.
    let dm_dir = tempdir::TempDir::new("lotus-dm-admit-store-test").unwrap();
    let dm_db = crate::store::db::Db::open(dm_dir.path().join("db.rocksdb")).unwrap();
    let dm_registry = Arc::new(crate::registry::Registry::new(
        dm_db,
        Arc::new(crate::disabled_chain_adapter::DisabledChainAdapter),
        bitcoinsuite_core::Net::Regtest,
    ));
    let dm_event_bus = dm_registry.event_bus().clone();
    let dm_chains = Arc::new(
        RelayChains::for_test("monad-testnet")
            .with_bitcoin(BitcoinChainAdapter::assume_verified(
                network,
                vec![],
                vec![url],
            ))
            .with_lotus_payment(LotusPaymentPolicy {
                network,
                exclusive: false,
                min_value_atoms: 546,
                group_writes_min_burn_atoms: 1_000,
                group_writes_stamp_payee_branch_root: None,
                group_writes_stamp_min_atoms: 546,
                min_enrollment_burn_atoms: 0,
            }),
    );
    let dm_server = RegistryServer {
        quota_backend: crate::http::hourly_quota::QuotaBackend::local(),
        registry: dm_registry.clone(),
        peers: Arc::new(crate::p2p::peers::Peers::new(
            "https://relay.example".into(),
            vec![],
        )),
        pop_gate: Arc::new(None),
        curated_defaults: Arc::new(vec![]),
        evm_mailbox: crate::evm_mailbox::EvmMailboxRuntime::Disabled,
        evm_rpc: None,
        bitcoin_proxy: None,
        solana_proxy: None,
        chains: dm_chains,
        forum: None,
        group_writes: None,
        spa_dir: None,
        event_bus: dm_event_bus,
    };
    let gated_req = build_dm_request(valid_tx.clone(), decoded.txid, expected_root, 1_000);
    let gated_principals = crate::http::evm_direct_messages::Principals {
        sender: None,
        recipient: recip_pk.to_vec(),
        sender_t1: None,
        recipient_t1: None,
        payload_hash: gated_req.submission_identity(),
    };

    // (a) Chronik mempool conflict -> Dead response, NOT stored.
    *state.broadcast_mode.lock().unwrap() =
        MockBroadcastMode::Conflict("400: broadcast failed: txn-mempool-conflict");
    let conflict_res = crate::http::evm_direct_messages::admit_and_claim_canonical_dm(
        &dm_server,
        gated_req.clone(),
        &recipient_current,
        None,
        &gated_principals,
        network,
        0,
        546,
        546,
        Some(&adapter),
        None,
    )
    .await
    .unwrap();
    assert!(matches!(
        conflict_res,
        crate::http::evm_direct_messages::DmAdmissionOutcome::Dead(_)
    ));
    assert!(dm_registry
        .canonical_dm()
        .find_request(&gated_req)
        .unwrap()
        .is_none());

    // (b) Chronik non-conflict refusal -> Dead response, NOT stored.
    *state.broadcast_mode.lock().unwrap() =
        MockBroadcastMode::Refused("400: broadcast failed: bad-txns-inputs-missingorspent");
    let refused_res = crate::http::evm_direct_messages::admit_and_claim_canonical_dm(
        &dm_server,
        gated_req.clone(),
        &recipient_current,
        None,
        &gated_principals,
        network,
        0,
        546,
        546,
        Some(&adapter),
        None,
    )
    .await
    .unwrap();
    assert!(matches!(
        refused_res,
        crate::http::evm_direct_messages::DmAdmissionOutcome::Dead(_)
    ));
    assert!(dm_registry
        .canonical_dm()
        .find_request(&gated_req)
        .unwrap()
        .is_none());

    // (c) Chronik Unavailable (5xx) -> retryable Unavailable error, NOT stored.
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::Unavailable;
    let unavail_err = crate::http::evm_direct_messages::admit_and_claim_canonical_dm(
        &dm_server,
        gated_req.clone(),
        &recipient_current,
        None,
        &gated_principals,
        network,
        0,
        546,
        546,
        Some(&adapter),
        None,
    )
    .await
    .err()
    .expect("expected Unavailable error");
    assert!(matches!(
        unavail_err,
        crate::evm_mailbox::CanonicalError::Unavailable
    ));
    assert!(dm_registry
        .canonical_dm()
        .find_request(&gated_req)
        .unwrap()
        .is_none());

    // (d) A success reply naming a different transaction leaves admission open for retry.
    let mut unrelated_txid = decoded.txid;
    unrelated_txid[0] ^= 1;
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::Accept(unrelated_txid);
    let mismatched = crate::http::evm_direct_messages::admit_and_claim_canonical_dm(
        &dm_server,
        gated_req.clone(),
        &recipient_current,
        None,
        &gated_principals,
        network,
        0,
        546,
        546,
        Some(&adapter),
        None,
    )
    .await;
    assert!(matches!(
        mismatched,
        Err(crate::evm_mailbox::CanonicalError::Unavailable)
    ));
    assert!(dm_registry
        .canonical_dm()
        .find_request(&gated_req)
        .unwrap()
        .is_none());

    // (e) The same request can be admitted and stored once Chronik returns its ID.
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::Accept(decoded.txid);
    let ok_res = crate::http::evm_direct_messages::admit_and_claim_canonical_dm(
        &dm_server,
        gated_req.clone(),
        &recipient_current,
        None,
        &gated_principals,
        network,
        0,
        546,
        546,
        Some(&adapter),
        None,
    )
    .await
    .unwrap();
    assert!(matches!(
        ok_res,
        crate::http::evm_direct_messages::DmAdmissionOutcome::Admitted { new: true, .. }
    ));
    assert!(dm_registry
        .canonical_dm()
        .find_request(&gated_req)
        .unwrap()
        .is_some());
}

#[tokio::test]
async fn get_chains_advertises_lotus_payment_network_when_configured() {
    let dir = tempdir::TempDir::new("chains-lotus-test").unwrap();
    let db = crate::store::db::Db::open(dir.path().join("db.rocksdb")).unwrap();
    let registry = crate::registry::Registry::new(
        db,
        Arc::new(crate::disabled_chain_adapter::DisabledChainAdapter),
        bitcoinsuite_core::Net::Regtest,
    );
    let event_bus = registry.event_bus().clone();
    let chronik_url: url::Url = "http://127.0.0.1:48211".parse().unwrap();
    let chains = Arc::new(
        RelayChains::for_test("monad-testnet")
            .with_bitcoin(BitcoinChainAdapter::assume_verified(
                "lotus-testnet",
                vec![],
                vec![chronik_url],
            ))
            .with_lotus_payment(LotusPaymentPolicy {
                network: "lotus-testnet",
                exclusive: false,
                min_value_atoms: 546,
                group_writes_min_burn_atoms: 1_000,
                group_writes_stamp_payee_branch_root: Some([0x11; 32]),
                group_writes_stamp_min_atoms: 546,
                min_enrollment_burn_atoms: 0,
            }),
    );
    let conf = cashweb_config::GroupWritesConf {
        min_price_wei: "1000".into(),
        payee: "0x000000000000000000000000000000000000dEaD".into(),
    };
    let group_writes = Arc::new(
        GroupWriteRuntime::without_upstream(
            "monad-testnet",
            &conf,
            &"https://relay.example".parse().unwrap(),
        )
        .unwrap(),
    );
    let server = RegistryServer {
        quota_backend: crate::http::hourly_quota::QuotaBackend::local(),
        registry: Arc::new(registry),
        peers: Arc::new(crate::p2p::peers::Peers::new(
            "https://relay.example".into(),
            vec![],
        )),
        pop_gate: Arc::new(None),
        curated_defaults: Arc::new(
            crate::http::curated_defaults::build_curated_defaults(&[
                cashweb_config::CuratedContactConf {
                    address: "0x1111111111111111111111111111111111111111".into(),
                    name: "Lotus bot".into(),
                    payment_networks: Some(vec!["lotus-testnet".into()]),
                },
                cashweb_config::CuratedContactConf {
                    address: "0x2222222222222222222222222222222222222222".into(),
                    name: "Monad bot".into(),
                    payment_networks: Some(vec!["monad-testnet".into()]),
                },
            ])
            .unwrap(),
        ),
        evm_mailbox: crate::evm_mailbox::EvmMailboxRuntime::Disabled,
        evm_rpc: None,
        bitcoin_proxy: None,
        solana_proxy: None,
        chains,
        forum: None,
        group_writes: Some(group_writes),
        spa_dir: None,
        event_bus,
    };
    let router = server.into_router();
    let response = router
        .clone()
        .oneshot(Request::get("/api/v1/chains").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = hyper::body::to_bytes(response.into_body()).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        json["accepted_payment_networks"],
        serde_json::json!(["lotus-testnet"])
    );

    let response = router
        .oneshot(
            Request::get("/api/v1/profiles/curated-defaults?payment_network=lotus-testnet")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = hyper::body::to_bytes(response.into_body()).await.unwrap();
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
        serde_json::json!({
            "payment_network": "lotus-testnet",
            "entries": [{
                "address": "0x1111111111111111111111111111111111111111",
                "name": "Lotus bot",
            }],
        })
    );
}

#[tokio::test]
async fn get_chains_exclusive_mode_advertises_only_lotus_network() {
    let dir = tempdir::TempDir::new("chains-lotus-exclusive-test").unwrap();
    let db = crate::store::db::Db::open(dir.path().join("db.rocksdb")).unwrap();
    let registry = Arc::new(crate::registry::Registry::new(
        db,
        Arc::new(crate::disabled_chain_adapter::DisabledChainAdapter),
        bitcoinsuite_core::Net::Regtest,
    ));
    let event_bus = registry.event_bus().clone();
    let evm_url: url::Url = "http://127.0.0.1:48212".parse().unwrap();
    let chronik_url: url::Url = "http://127.0.0.1:48213".parse().unwrap();
    let monad_adapter = Arc::new(crate::chains::EvmChainAdapter::assume_verified(
        "monad-testnet",
        vec![evm_url.clone()],
    ));
    let forum = Arc::new(
        crate::http::evm_topics::ForumRuntime::new(
            Arc::clone(&monad_adapter),
            &cashweb_config::ForumConf {
                burn_address: format!("0x{}", "00".repeat(19) + "01"),
            },
        )
        .unwrap(),
    );
    let session = crate::evm_mailbox::SessionSecret::random();
    let vapid = crate::store::notification_policy::VapidKeyPair::generate();
    let mailbox = crate::evm_mailbox::EvmMailboxRuntime::enabled(
        Arc::clone(&monad_adapter),
        crate::evm_mailbox::MailboxConfig::default(),
        1_000_000_000_000_000,
        &session,
        vapid,
    );
    let conf = cashweb_config::GroupWritesConf {
        min_price_wei: "1000".into(),
        payee: "0x000000000000000000000000000000000000dEaD".into(),
    };
    let group_writes = Arc::new(
        GroupWriteRuntime::without_upstream(
            "monad-testnet",
            &conf,
            &"https://relay.example".parse().unwrap(),
        )
        .unwrap(),
    );

    // 1. exclusive = true -> ONLY ["lotus-testnet"], even with EVM mailbox and forum enabled.
    let exclusive_chains = Arc::new(
        RelayChains::for_test("monad-testnet")
            .with_evm(crate::chains::EvmChainAdapter::assume_verified(
                "monad-testnet",
                vec![evm_url.clone()],
            ))
            .with_bitcoin(BitcoinChainAdapter::assume_verified(
                "lotus-testnet",
                vec![],
                vec![chronik_url.clone()],
            ))
            .with_lotus_payment(LotusPaymentPolicy {
                network: "lotus-testnet",
                exclusive: true,
                min_value_atoms: 546,
                group_writes_min_burn_atoms: 1_000,
                group_writes_stamp_payee_branch_root: Some([0x11; 32]),
                group_writes_stamp_min_atoms: 546,
                min_enrollment_burn_atoms: 0,
            }),
    );
    let exclusive_server = RegistryServer {
        quota_backend: crate::http::hourly_quota::QuotaBackend::local(),
        registry: Arc::clone(&registry),
        peers: Arc::new(crate::p2p::peers::Peers::new(
            "https://relay.example".into(),
            vec![],
        )),
        pop_gate: Arc::new(None),
        curated_defaults: Arc::new(vec![]),
        evm_mailbox: mailbox.clone(),
        evm_rpc: None,
        bitcoin_proxy: None,
        solana_proxy: None,
        chains: exclusive_chains,
        forum: Some(Arc::clone(&forum)),
        group_writes: Some(Arc::clone(&group_writes)),
        spa_dir: None,
        event_bus: event_bus.clone(),
    };
    let resp = exclusive_server
        .into_router()
        .oneshot(Request::get("/api/v1/chains").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let json: serde_json::Value =
        serde_json::from_slice(&hyper::body::to_bytes(resp.into_body()).await.unwrap()).unwrap();
    assert_eq!(
        json["accepted_payment_networks"],
        serde_json::json!(["lotus-testnet"])
    );

    // 2. exclusive = false (default) -> preserves dual ["monad-testnet", "lotus-testnet"].
    let dual_chains = Arc::new(
        RelayChains::for_test("monad-testnet")
            .with_evm(crate::chains::EvmChainAdapter::assume_verified(
                "monad-testnet",
                vec![evm_url],
            ))
            .with_bitcoin(BitcoinChainAdapter::assume_verified(
                "lotus-testnet",
                vec![],
                vec![chronik_url],
            ))
            .with_lotus_payment(LotusPaymentPolicy {
                network: "lotus-testnet",
                exclusive: false,
                min_value_atoms: 546,
                group_writes_min_burn_atoms: 1_000,
                group_writes_stamp_payee_branch_root: Some([0x11; 32]),
                group_writes_stamp_min_atoms: 546,
                min_enrollment_burn_atoms: 0,
            }),
    );
    let dual_server = RegistryServer {
        quota_backend: crate::http::hourly_quota::QuotaBackend::local(),
        registry,
        peers: Arc::new(crate::p2p::peers::Peers::new(
            "https://relay.example".into(),
            vec![],
        )),
        pop_gate: Arc::new(None),
        curated_defaults: Arc::new(vec![]),
        evm_mailbox: mailbox,
        evm_rpc: None,
        bitcoin_proxy: None,
        solana_proxy: None,
        chains: dual_chains,
        forum: Some(forum),
        group_writes: Some(group_writes),
        spa_dir: None,
        event_bus,
    };
    let resp = dual_server
        .into_router()
        .oneshot(Request::get("/api/v1/chains").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let json: serde_json::Value =
        serde_json::from_slice(&hyper::body::to_bytes(resp.into_body()).await.unwrap()).unwrap();
    assert_eq!(
        json["accepted_payment_networks"],
        serde_json::json!(["monad-testnet", "lotus-testnet"])
    );
}

#[tokio::test]
async fn exclusive_mode_dm_routes_unpaid_identity_messages_and_requires_lotus_payments() {
    use crate::directory_runtime::{AdmittedSnapshot, SnapshotOperation};
    use crate::http::evm_direct_messages::tests::NativeDirectoryFixture;

    let state = MockChronikState::default();
    let chronik_url = spawn_mock_chronik(state.clone()).await;
    let adapter =
        BitcoinChainAdapter::assume_verified("lotus-testnet", vec![], vec![chronik_url.clone()]);
    let monad_adapter = Arc::new(crate::chains::EvmChainAdapter::assume_verified(
        "monad-testnet",
        vec![chronik_url.clone()],
    ));
    let session = crate::evm_mailbox::SessionSecret::random();
    let vapid = crate::store::notification_policy::VapidKeyPair::generate();
    let mailbox = crate::evm_mailbox::EvmMailboxRuntime::enabled(
        Arc::clone(&monad_adapter),
        crate::evm_mailbox::MailboxConfig::default(),
        1_000_000_000_000_000,
        &session,
        vapid,
    );

    let dir = tempdir::TempDir::new("dm-lotus-exclusive-test").unwrap();
    let db = crate::store::db::Db::open(dir.path().join("db.rocksdb")).unwrap();
    let registry = Arc::new(crate::registry::Registry::new(
        db,
        Arc::new(crate::disabled_chain_adapter::DisabledChainAdapter),
        bitcoinsuite_core::Net::Regtest,
    ));
    let event_bus = registry.event_bus().clone();
    let chains = Arc::new(
        RelayChains::for_test("monad-testnet")
            .with_evm(crate::chains::EvmChainAdapter::assume_verified(
                "monad-testnet",
                vec![chronik_url.clone()],
            ))
            .with_bitcoin(BitcoinChainAdapter::assume_verified(
                "lotus-testnet",
                vec![],
                vec![chronik_url],
            ))
            .with_lotus_payment(LotusPaymentPolicy {
                network: "lotus-testnet",
                exclusive: true,
                min_value_atoms: 546,
                group_writes_min_burn_atoms: 1_000,
                group_writes_stamp_payee_branch_root: None,
                group_writes_stamp_min_atoms: 546,
                min_enrollment_burn_atoms: 0,
            }),
    );
    let server = RegistryServer {
        quota_backend: crate::http::hourly_quota::QuotaBackend::local(),
        registry: Arc::clone(&registry),
        peers: Arc::new(crate::p2p::peers::Peers::new(
            "https://relay.example".into(),
            vec![],
        )),
        pop_gate: Arc::new(None),
        curated_defaults: Arc::new(vec![]),
        evm_mailbox: mailbox,
        evm_rpc: None,
        bitcoin_proxy: None,
        solana_proxy: None,
        chains,
        forum: None,
        group_writes: None,
        spa_dir: None,
        event_bus,
    };

    let secp = Secp256k1::new();
    let recip_sk = SecretKey::from_slice(&[0x31; 32]).unwrap();
    let recip_pk = PublicKey::from_secret_key(&secp, &recip_sk).serialize();
    let msg_sk = SecretKey::from_slice(&[0x32; 32]).unwrap();
    let msg_pk = PublicKey::from_secret_key(&secp, &msg_sk).serialize();
    let stamp_sk = SecretKey::from_slice(&[0x33; 32]).unwrap();
    let stamp_pk = PublicKey::from_secret_key(&secp, &stamp_sk).serialize();
    let eph_sk = SecretKey::from_slice(&[0x34; 32]).unwrap();
    let eph_pk = PublicKey::from_secret_key(&secp, &eph_sk).serialize();
    let stamp_shared_point = |stamp_pk: &[u8]| {
        let mut shared = PublicKey::from_slice(stamp_pk).unwrap();
        shared.mul_assign(&secp, &eph_sk[..]).unwrap();
        shared.serialize()
    };

    let make_proof = |target_network: &str, stamp_pk: [u8; 33], shared_pk: [u8; 33]| {
        let nonce_sk = SecretKey::from_slice(&[0x35; 32]).unwrap();
        let r1 = PublicKey::from_secret_key(&secp, &nonce_sk);
        let mut r2 = PublicKey::from_slice(&stamp_pk).unwrap();
        r2.mul_assign(&secp, &nonce_sk[..]).unwrap();
        let mut one = [0u8; 32];
        one[31] = 1;
        let gen = PublicKey::from_secret_key(&secp, &SecretKey::from_slice(&one).unwrap());
        let mut transcript = Vec::new();
        let domain = b"frank/stamp-dleq/v1";
        transcript.extend_from_slice(&(domain.len() as u16).to_be_bytes());
        transcript.extend_from_slice(domain);
        transcript.extend_from_slice(&(target_network.len() as u16).to_be_bytes());
        transcript.extend_from_slice(target_network.as_bytes());
        for q in [
            gen.serialize(),
            stamp_pk,
            eph_pk,
            shared_pk,
            r1.serialize(),
            r2.serialize(),
        ] {
            transcript.extend_from_slice(&q);
        }
        let challenge: [u8; 32] = Sha256::digest(&transcript).into();
        let mut response = SecretKey::from_slice(&challenge).unwrap();
        response.mul_assign(&eph_sk[..]).unwrap();
        response.add_assign(&nonce_sk[..]).unwrap();
        let mut dleq_proof = Vec::with_capacity(64);
        dleq_proof.extend_from_slice(&challenge);
        dleq_proof.extend_from_slice(&response[..]);
        dleq_proof
    };

    let acct = |pk: &[u8; 33]| {
        cbor_map(vec![
            (mf::account_ref::KEY_TYPE, CborValue::Int(1)),
            (mf::account_ref::KEY_BYTES, CborValue::Bytes(pk.to_vec())),
        ])
    };
    let acct_ref = |pk: &[u8; 33]| AccountRef {
        key_type: 1,
        key_bytes: pk.to_vec(),
    };

    let corpus: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../docs/protocol/cbor/vectors/dm-runtime.json"
    ))
    .unwrap();
    let template_stmt = hex::decode(corpus["runtime_case"]["statement"].as_str().unwrap()).unwrap();
    let ValidationResult::Parsed(parsed_stmt) =
        validate_frame(&template_stmt, &frank_cbor::preview_directory_context()).unwrap()
    else {
        panic!("expected parsed template statement");
    };
    let mut stmt_payload = parsed_stmt.payload;
    let set_field = |val: &mut CborValue, key: u64, new_v: CborValue| {
        let CborValue::Map(entries) = val else {
            panic!("map")
        };
        if let Some((_, slot)) = entries.iter_mut().find(|(k, _)| *k == key) {
            *slot = new_v;
        } else {
            entries.push((key, new_v));
            entries.sort_by_key(|(k, _)| *k);
        }
    };
    set_field(
        &mut stmt_payload,
        0,
        CborValue::Text("lotus-testnet".into()),
    );
    set_field(&mut stmt_payload, 1, acct(&recip_pk));
    set_field(&mut stmt_payload, 2, CborValue::Int(0));
    set_field(
        &mut stmt_payload,
        3,
        CborValue::Map(vec![(0, CborValue::Int(100)), (1, CborValue::Int(0))]),
    );
    set_field(
        &mut stmt_payload,
        6,
        CborValue::Map(vec![(0, CborValue::Int(3500)), (1, CborValue::Int(0))]),
    );
    set_field(&mut stmt_payload, 8, acct(&stamp_pk));
    set_field(&mut stmt_payload, 10, acct(&msg_pk));
    set_field(&mut stmt_payload, 11, CborValue::Int(0));
    set_field(&mut stmt_payload, 12, CborValue::Int(0));
    set_field(&mut stmt_payload, 13, CborValue::Null);
    let stmt_frame = make_frame(mt::TYPE_DIRECTORY_STATEMENT, 4, &stmt_payload);
    let stmt_parsed =
        match validate_frame(&stmt_frame, &frank_cbor::preview_directory_context()).unwrap() {
            ValidationResult::Parsed(p) => p,
            _ => panic!("expected parsed statement"),
        };
    let stmt_hash = frank_cbor::content_hash(&stmt_parsed).unwrap();
    let sig_digest = directory_signature_digest("lotus-testnet", &stmt_frame).unwrap();
    let sig = secp
        .sign(
            &secp256k1_abc::Message::from_slice(&sig_digest).unwrap(),
            &recip_sk,
        )
        .serialize_der()
        .to_vec();
    let att_payload = CborValue::Map(vec![
        (0, CborValue::Bytes(stmt_frame.clone())),
        (
            1,
            CborValue::Array(vec![CborValue::Map(vec![
                (0, CborValue::Int(1)),
                (1, acct(&recip_pk)),
                (2, CborValue::Bytes(sig)),
            ])]),
        ),
    ]);
    let att_frame = make_frame(mt::TYPE_DIRECTORY_ATTESTATION, 1, &att_payload);
    let evidence = HistoricalEvidence {
        hash: stmt_hash,
        statement: stmt_frame,
        attestation: att_frame,
    };
    let now_ts = Timestamp {
        seconds: 200,
        nanoseconds: 0,
    };
    let recipient_current = Current {
        evidence: evidence.clone(),
        message_key: acct_ref(&msg_pk),
        stamp_key: acct_ref(&stamp_pk),
        previous_stamp: None,
        relay: RelayBinding {
            relay_id: vec![],
            endpoint: "https://relay.example".into(),
            identity: acct_ref(&recip_pk),
            expiry: Timestamp {
                seconds: 3500,
                nanoseconds: 0,
            },
            unknown: vec![],
        },
        revision: 0,
        generations: [0, 0],
        status: Status {
            checkpoint: Checkpoint {
                kind: CheckpointKind::CommittedPrefix,
                identity: [0; 32],
                anchor: evidence.hash,
                head: Some(evidence.hash),
                accepted: 1,
                retained: 1,
                evidence_digest: [0; 32],
                checked_time: (now_ts.seconds, now_ts.nanoseconds),
                forked: false,
            },
            head: Some(evidence.hash),
            revision: Some(0),
            generations: Some([0, 0]),
            current_stamp: Some(acct_ref(&stamp_pk)),
            previous_stamp: None,
            accepted: 1,
            retained: 1,
            charged_bytes: evidence.statement.len() + evidence.attestation.len(),
            forked: false,
            checked_time: now_ts,
        },
    };

    let build_dm_for_network = |target_network: &str,
                                recipient_pk: &[u8; 33],
                                current: &Current,
                                raw_tx: Vec<u8>,
                                txid: [u8; 32],
                                addr_bytes: Vec<u8>,
                                value_atoms: u64|
     -> (ExactRequest, Vec<u8>, String) {
        let stamp_pk: [u8; 33] = current.stamp_key.key_bytes.as_slice().try_into().unwrap();
        let shared_pk = stamp_shared_point(&stamp_pk);
        let proof = make_proof(target_network, stamp_pk, shared_pk);
        let recip_payload = cbor_map(vec![
            (
                mf::recipient_encrypted_payload_v2::NETWORK,
                CborValue::Text(target_network.into()),
            ),
            (
                mf::recipient_encrypted_payload_v2::RECIPIENT,
                acct(recipient_pk),
            ),
            (mf::recipient_encrypted_payload_v2::SUITE, CborValue::Int(1)),
            (
                mf::recipient_encrypted_payload_v2::EPHEMERAL_POINT,
                CborValue::Bytes(eph_pk.to_vec()),
            ),
            (
                mf::recipient_encrypted_payload_v2::SHARED_POINT,
                CborValue::Bytes(shared_pk.to_vec()),
            ),
            (
                mf::recipient_encrypted_payload_v2::DLEQ_PROOF,
                CborValue::Bytes(proof.clone()),
            ),
            (
                mf::recipient_encrypted_payload_v2::CRYPTO_BOX_ENVELOPE,
                CborValue::Bytes(vec![0xaa; 32]),
            ),
        ]);
        let recip_frame = make_frame(mt::TYPE_RECIPIENT_ENCRYPTED_PAYLOAD, 2, &recip_payload);
        let payload_digest = recipient_payload_digest(target_network, &recip_frame).unwrap();
        let commitment = payment_commitment(&payload_digest, 0);
        let member = cbor_map(vec![
            (
                mf::payment_member::NETWORK,
                CborValue::Text(target_network.into()),
            ),
            (
                mf::payment_member::TRANSACTION_ID,
                CborValue::Bytes(txid.to_vec()),
            ),
            (
                mf::payment_member::VALUE,
                CborValue::Int(value_atoms.into()),
            ),
            (mf::payment_member::ADDRESS, CborValue::Bytes(addr_bytes)),
            (mf::payment_member::CHILD_INDEX, CborValue::Int(0)),
            (
                mf::payment_member::COMMITMENT,
                CborValue::Bytes(commitment.to_vec()),
            ),
        ]);
        let mut dm_fields = vec![
            (
                mf::direct_message_delivery::NETWORK,
                CborValue::Text(target_network.into()),
            ),
            (mf::direct_message_delivery::DESTINATION, acct(&stamp_pk)),
            (
                mf::direct_message_delivery::PAYLOAD_FRAME,
                CborValue::Bytes(recip_frame),
            ),
            (
                mf::direct_message_delivery::PAYLOAD_DIGEST,
                CborValue::Bytes(payload_digest.to_vec()),
            ),
            (
                mf::direct_message_delivery::PAYMENTS,
                CborValue::Array(if value_atoms == 0 {
                    vec![]
                } else {
                    vec![member]
                }),
            ),
        ];
        let schema_version = if value_atoms == 0 {
            dm_fields.extend([
                (mf::direct_message_delivery::RECIPIENT, acct(recipient_pk)),
                (
                    mf::direct_message_delivery::DLEQ_PROOF,
                    CborValue::Bytes(proof.clone()),
                ),
            ]);
            2
        } else {
            1
        };
        let delivery = encode_frame(
            EnvelopeFields {
                type_id: mt::TYPE_DIRECT_MESSAGE_DELIVERY,
                schema_version,
                min_reader_version: 1,
            },
            FramePayload::Value(&cbor_map(dm_fields)),
        )
        .unwrap();
        let context = encode_direct_message_crypto_context(&DirectMessageCryptoContext {
            network: target_network,
            sender: None,
            recipient: &acct_ref(recipient_pk),
            sender_directory_hash: None,
            recipient_directory_hash: &current.evidence.hash,
            sender_message_key: None,
            recipient_message_key: &current.message_key,
            stamp_key: &current.stamp_key,
            ephemeral_point: &eph_pk,
            shared_point: &shared_pk,
            dleq_proof: &proof,
        })
        .unwrap();
        let transactions = if raw_tx.is_empty() {
            vec![]
        } else {
            vec![CborValue::Bytes(raw_tx)]
        };
        let txs_cbor = frank_cbor::encode_canonical(&CborValue::Array(transactions)).unwrap();
        let boundary = "lotus-exclusive-dm";
        let mut body = Vec::new();
        for (name, ct, data) in [
            (
                "delivery",
                "application/vnd.frank.cbor",
                delivery.as_slice(),
            ),
            ("context", "application/cbor", context.as_slice()),
            ("transactions", "application/cbor", txs_cbor.as_slice()),
        ] {
            body.extend_from_slice(
                format!(
                    "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\nContent-Type: {ct}\r\n\r\n"
                )
                .as_bytes(),
            );
            body.extend_from_slice(data);
            body.extend_from_slice(b"\r\n");
        }
        body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
        let content_type = format!("multipart/form-data; boundary={boundary}");
        let req = ExactRequest::parse(body.clone(), content_type.clone()).unwrap();
        (req, body, content_type)
    };

    // 1. EVM ("monad-testnet") DM submitted over HTTP PUT /message is rejected explicitly.
    let (evm_req, evm_body, evm_ct) = build_dm_for_network(
        "monad-testnet",
        &recip_pk,
        &recipient_current,
        vec![0x02, 0xc0],
        [0xaa; 32],
        vec![0x11; 20],
        1_000,
    );
    let router = axum::Router::new()
        .route(
            "/api/v1/message",
            axum::routing::put(crate::http::evm_direct_messages::handle_put),
        )
        .layer(axum::Extension(server.clone()));
    let evm_resp = router
        .oneshot(
            Request::put("/api/v1/message")
                .header(header::CONTENT_TYPE, evm_ct)
                .body(Body::from(evm_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(evm_resp.status(), StatusCode::BAD_REQUEST);
    let evm_json: serde_json::Value =
        serde_json::from_slice(&hyper::body::to_bytes(evm_resp.into_body()).await.unwrap())
            .unwrap();
    assert_eq!(evm_json["error"], "unsupported_payment_network");
    assert_eq!(evm_json["expected_network"], "lotus-testnet");

    // 2. Direct admit_and_claim_canonical_dm also rejects EVM in exclusive mode.
    let evm_principals = crate::http::evm_direct_messages::Principals {
        sender: None,
        recipient: recip_pk.to_vec(),
        sender_t1: None,
        recipient_t1: None,
        payload_hash: evm_req.submission_identity(),
    };
    let evm_err = crate::http::evm_direct_messages::admit_and_claim_canonical_dm(
        &server,
        evm_req,
        &recipient_current,
        None,
        &evm_principals,
        "monad-testnet",
        10143,
        1_000,
        1_000,
        None,
        server.evm_mailbox.as_enabled(),
    )
    .await
    .err()
    .expect("EVM DM must be rejected in Lotus-exclusive mode");
    assert!(matches!(
        evm_err,
        crate::evm_mailbox::CanonicalError::UnsupportedPaymentNetwork {
            expected: "lotus-testnet"
        }
    ));

    let lotus_delivery = |recipient_pk: &[u8; 33], current: &Current| {
        let shared_pk = stamp_shared_point(&current.stamp_key.key_bytes);
        let expected_root =
            canonical_stamp_lotus_branch_root("lotus-testnet", &current.stamp_key, &shared_pk, 0)
                .unwrap();
        let valid_lotus_tx = build_v7_tx(
            [0x88; 32],
            0,
            &[TestOutput::SpendableNative {
                value: 1_000,
                branch_root: expected_root,
            }],
        );
        let txid = decode_lotus_tx(&valid_lotus_tx, testnet_chain_id())
            .unwrap()
            .txid;
        build_dm_for_network(
            "lotus-testnet",
            recipient_pk,
            current,
            valid_lotus_tx,
            txid,
            expected_root.to_vec(),
            1_000,
        )
    };
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::AcceptSubmitted;

    // The relay reads the registered identity while the stamp settles on Lotus.
    let fixture = NativeDirectoryFixture::new().await;
    let account = &fixture.accounts[1];
    assert_eq!(account.network, "monad-testnet");
    let snapshot = fixture
        .directory
        .submit_snapshot(
            fixture
                .directory
                .reserve(&account.network, &account.subject)
                .unwrap(),
            SnapshotOperation::Current,
        )
        .wait()
        .await
        .unwrap();
    let AdmittedSnapshot::Current(monad_current) = snapshot else {
        panic!("expected current Monad recipient evidence");
    };
    assert!(fixture.directory.info().is_local(&monad_current.relay));
    let monad_recipient_pk = hex::decode(&account.subject).unwrap().try_into().unwrap();
    let (paid, body, content_type) = lotus_delivery(&monad_recipient_pk, &monad_current);
    let response = RegistryServer {
        registry: fixture.registry.clone(),
        event_bus: fixture.registry.event_bus().clone(),
        ..server.clone()
    }
    .into_router_with_directory(Some(fixture.directory.clone()))
    .oneshot(
        Request::put("/api/v1/message")
            .header(header::CONTENT_TYPE, content_type)
            .body(Body::from(body))
            .unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let response: serde_json::Value =
        serde_json::from_slice(&hyper::body::to_bytes(response.into_body()).await.unwrap())
            .unwrap();
    assert_eq!(response["phase"], "delivered");
    assert_eq!(response["identity"]["network"], "lotus-testnet");
    let raw = paid.raw_transactions().next().unwrap();
    let txid = decode_lotus_tx(raw, testnet_chain_id()).unwrap().txid;
    assert_eq!(
        response["identity"]["transaction_hashes"][0],
        format!("0x{}", hex::encode(txid))
    );
    assert_eq!(state.broadcast_calls.load(Ordering::SeqCst), 1);
    assert!(fixture
        .registry
        .canonical_dm()
        .find_request(&paid)
        .unwrap()
        .is_some());

    // The same recipient can receive a free message on its registered identity network.
    let (unpaid, body, content_type) = build_dm_for_network(
        &account.network,
        &monad_recipient_pk,
        &monad_current,
        vec![],
        [0; 32],
        vec![],
        0,
    );
    let response = RegistryServer {
        registry: fixture.registry.clone(),
        event_bus: fixture.registry.event_bus().clone(),
        ..server.clone()
    }
    .into_router_with_directory(Some(fixture.directory.clone()))
    .oneshot(
        Request::put("/api/v1/message")
            .header(header::CONTENT_TYPE, content_type)
            .body(Body::from(body))
            .unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let response: serde_json::Value =
        serde_json::from_slice(&hyper::body::to_bytes(response.into_body()).await.unwrap())
            .unwrap();
    assert_eq!(response["phase"], "delivered");
    assert!(fixture
        .registry
        .canonical_dm()
        .find_request(&unpaid)
        .unwrap()
        .is_some());
    assert_eq!(state.broadcast_calls.load(Ordering::SeqCst), 1);

    fixture.stop().await;

    // A valid statement from a foreign identity scope cannot authorize a payment.
    let (lotus_req, _, _) = lotus_delivery(&recip_pk, &recipient_current);
    let lotus_principals = crate::http::evm_direct_messages::Principals {
        sender: None,
        recipient: recip_pk.to_vec(),
        sender_t1: None,
        recipient_t1: None,
        payload_hash: lotus_req.submission_identity(),
    };
    let refused = crate::http::evm_direct_messages::admit_and_claim_canonical_dm(
        &server,
        lotus_req.clone(),
        &recipient_current,
        None,
        &lotus_principals,
        "lotus-testnet",
        0,
        546,
        546,
        Some(&adapter),
        server.evm_mailbox.as_enabled(),
    )
    .await;
    assert!(matches!(
        refused,
        Err(crate::evm_mailbox::CanonicalError::Invalid)
    ));
    assert!(registry
        .canonical_dm()
        .find_request(&lotus_req)
        .unwrap()
        .is_none());
    assert_eq!(state.broadcast_calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn exclusive_mode_forum_rejects_evm_accepts_lotus_and_defaults_topics_to_lotus() {
    let state = MockChronikState::default();
    let chronik_url = spawn_mock_chronik(state.clone()).await;
    let evm_url: url::Url = "http://127.0.0.1:48215".parse().unwrap();
    let monad_adapter = Arc::new(crate::chains::EvmChainAdapter::assume_verified(
        "monad-testnet",
        vec![evm_url.clone()],
    ));
    let forum = Arc::new(
        crate::http::evm_topics::ForumRuntime::new(
            Arc::clone(&monad_adapter),
            &cashweb_config::ForumConf {
                burn_address: format!("0x{}", "00".repeat(19) + "01"),
            },
        )
        .unwrap(),
    );
    let dir = tempdir::TempDir::new("forum-lotus-exclusive-test").unwrap();
    let db = crate::store::db::Db::open(dir.path().join("db.rocksdb")).unwrap();
    let registry = Arc::new(crate::registry::Registry::new(
        db,
        Arc::new(crate::disabled_chain_adapter::DisabledChainAdapter),
        bitcoinsuite_core::Net::Regtest,
    ));
    let event_bus = registry.event_bus().clone();
    let chains = Arc::new(
        RelayChains::for_test("monad-testnet")
            .with_evm(crate::chains::EvmChainAdapter::assume_verified(
                "monad-testnet",
                vec![evm_url],
            ))
            .with_bitcoin(BitcoinChainAdapter::assume_verified(
                "lotus-testnet",
                vec![],
                vec![chronik_url],
            ))
            .with_lotus_payment(LotusPaymentPolicy {
                network: "lotus-testnet",
                exclusive: true,
                min_value_atoms: 546,
                group_writes_min_burn_atoms: 1_000,
                group_writes_stamp_payee_branch_root: None,
                group_writes_stamp_min_atoms: 546,
                min_enrollment_burn_atoms: 0,
            }),
    );
    let server = RegistryServer {
        quota_backend: crate::http::hourly_quota::QuotaBackend::local(),
        registry,
        peers: Arc::new(crate::p2p::peers::Peers::new(
            "https://relay.example".into(),
            vec![],
        )),
        pop_gate: Arc::new(None),
        curated_defaults: Arc::new(vec![]),
        evm_mailbox: crate::evm_mailbox::EvmMailboxRuntime::Disabled,
        evm_rpc: None,
        bitcoin_proxy: None,
        solana_proxy: None,
        chains,
        forum: Some(forum),
        group_writes: None,
        spa_dir: None,
        event_bus,
    };
    let router = server.into_router();

    // 1. EVM ("monad-testnet") forum post is rejected with 400 invalid_forum_request.
    let evm_post = encode_topic_post_submission(
        "monad-testnet",
        "general",
        b"monad post should fail",
        vec![vec![0x02, 0xc0]],
    );
    let evm_post_resp = router
        .clone()
        .oneshot(
            Request::put("/api/v1/topics")
                .header(header::CONTENT_TYPE, "application/cbor")
                .header(header::ACCEPT, "application/cbor")
                .body(Body::from(evm_post))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(evm_post_resp.status(), StatusCode::BAD_REQUEST);
    let evm_post_json: serde_json::Value = serde_json::from_slice(
        &hyper::body::to_bytes(evm_post_resp.into_body())
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(evm_post_json["error"], "invalid_forum_request");
    assert!(
        evm_post_json["detail"]
            .as_str()
            .unwrap_or("")
            .contains("lotus-testnet"),
        "expected network mismatch detail mentioning lotus-testnet, got: {evm_post_json}"
    );

    // 2. EVM ("monad-testnet") forum vote is also rejected with 400.
    let evm_vote =
        encode_topic_vote_submission("monad-testnet", &[0x11; 32], vec![vec![0x02, 0xc0]]);
    let evm_vote_resp = router
        .clone()
        .oneshot(
            Request::put("/api/v1/topics/vote")
                .header(header::CONTENT_TYPE, "application/cbor")
                .header(header::ACCEPT, "application/cbor")
                .body(Body::from(evm_vote))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(evm_vote_resp.status(), StatusCode::BAD_REQUEST);

    // 3. Valid Lotus ("lotus-testnet") forum post is accepted via Chronik.
    let probe_frame = encode_topic_post_submission(
        "lotus-testnet",
        "lotus-only",
        b"exclusive lotus post",
        vec![vec![0x07]],
    );
    let probe_event = parse_topic_event(&probe_frame, "lotus-testnet").unwrap();
    let commitment = *probe_event.commitment();
    let up_burn_raw = build_v7_tx(
        [0x91; 32],
        0,
        &[TestOutput::NativeBurn {
            value: 5_000,
            branches: vec![commitment],
        }],
    );
    let up_decoded = decode_lotus_tx(&up_burn_raw, testnet_chain_id()).unwrap();
    let lotus_post = encode_topic_post_submission(
        "lotus-testnet",
        "lotus-only",
        b"exclusive lotus post",
        vec![up_burn_raw],
    );
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::Accept(up_decoded.txid);
    let ok_post_resp = router
        .clone()
        .oneshot(
            Request::put("/api/v1/topics")
                .header(header::CONTENT_TYPE, "application/cbor")
                .header(header::ACCEPT, "application/cbor")
                .body(Body::from(lotus_post))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ok_post_resp.status(), StatusCode::OK);

    // 4. Default GET /topics (without &network=) reads from lotus_forum.
    let list_resp = router
        .clone()
        .oneshot(
            Request::get("/api/v1/topics?topic=lotus-only")
                .header(header::ACCEPT, "application/cbor")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_resp.status(), StatusCode::OK);
    let list_bytes = hyper::body::to_bytes(list_resp.into_body()).await.unwrap();
    let ValidationResult::Parsed(list_parsed) =
        validate_frame(&list_bytes, &frank_cbor::relay_context()).unwrap()
    else {
        panic!("expected parsed ForumTopicPage");
    };
    match list_parsed.typed.as_deref() {
        Some(frank_cbor::TypedPayload::ForumTopicPage(page)) => {
            assert_eq!(page.rows.len(), 1);
        }
        other => panic!("expected ForumTopicPage, got {other:?}"),
    }

    // 5. Default GET /topics/discover (without &network=) reads from lotus_forum.
    let discover_resp = router
        .clone()
        .oneshot(
            Request::get("/api/v1/topics/discover")
                .header(header::ACCEPT, "application/cbor")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(discover_resp.status(), StatusCode::OK);
    let discover_bytes = hyper::body::to_bytes(discover_resp.into_body())
        .await
        .unwrap();
    let ValidationResult::Parsed(discover_parsed) =
        validate_frame(&discover_bytes, &frank_cbor::relay_context()).unwrap()
    else {
        panic!("expected parsed ForumDiscoveryPage");
    };
    match discover_parsed.typed.as_deref() {
        Some(frank_cbor::TypedPayload::ForumDiscoveryPage(page)) => {
            assert_eq!(page.entries.len(), 1);
            assert_eq!(page.entries[0].topic, "lotus-only");
        }
        other => panic!("expected ForumDiscoveryPage, got {other:?}"),
    }

    // 6. Explicitly requesting ?network=monad-testnet is rejected.
    let monad_list_resp = router
        .oneshot(
            Request::get("/api/v1/topics?topic=lotus-only&network=monad-testnet")
                .header(header::ACCEPT, "application/cbor")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(monad_list_resp.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn exclusive_mode_group_writes_reject_evm_and_accept_lotus() {
    let state = MockChronikState::default();
    let url = spawn_mock_chronik(state.clone()).await;
    let adapter = Arc::new(BitcoinChainAdapter::assume_verified(
        "lotus-testnet",
        vec![],
        vec![url],
    ));
    let secp = Secp256k1::new();
    let write_sk = SecretKey::from_slice(&[0x22; 32]).unwrap();
    let write_pk = PublicKey::from_secret_key(&secp, &write_sk).serialize();
    let group_id_bytes = derive_group_id(&write_pk);
    let group_id = hex::encode(group_id_bytes);
    let mut envelope = GroupMessageEnvelope {
        group_id: group_id.clone(),
        epoch: 1,
        ciphertext: "deadbeef".into(),
        nonce: "000000000000000000000000".into(),
        write_sig: String::new(),
    };
    let digest = envelope.signing_digest().unwrap();
    let msg = secp256k1_abc::Message::from_slice(&digest).unwrap();
    envelope.write_sig = hex::encode(secp.sign(&msg, &write_sk).serialize_compact());

    let host_origin = "https://relay.example";
    let target = GroupWriteTarget {
        group_id: group_id_bytes,
        epoch: envelope.epoch,
        signing_digest: digest,
    };
    let burn_commitment = group_write_burn_commitment("lotus-testnet", &target);
    let valid_lotus_raw = build_v7_tx(
        [0x77; 32],
        0,
        &[TestOutput::NativeBurn {
            value: 2_000,
            branches: vec![burn_commitment],
        }],
    );
    let decoded = decode_lotus_tx(&valid_lotus_raw, testnet_chain_id()).unwrap();

    let conf = cashweb_config::GroupWritesConf {
        min_price_wei: "1000".into(),
        payee: "0x000000000000000000000000000000000000dEaD".into(),
    };
    let runtime =
        GroupWriteRuntime::without_upstream("monad-testnet", &conf, &host_origin.parse().unwrap())
            .unwrap()
            .with_lotus_burn(Arc::clone(&adapter), 2_000, None)
            .unwrap()
            .with_lotus_exclusive("lotus-testnet")
            .unwrap();

    // 1. Lotus ("lotus-testnet") group write burn verifies and passes check_funded.
    let lotus_wire = GroupWritePaymentWire {
        network: "lotus-testnet".into(),
        raw_transaction: hex::encode(&valid_lotus_raw),
    };
    let verified = runtime
        .verify(&group_id, &envelope, &lotus_wire, None, None)
        .unwrap();
    assert_eq!(verified.tx_hash().0, decoded.txid);
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::Accept(decoded.txid);
    runtime.check_funded(&verified).await.unwrap();

    // 2. EVM ("monad-testnet") group write payment is rejected with WrongNetwork.
    let evm_wire = GroupWritePaymentWire {
        network: "monad-testnet".into(),
        raw_transaction: "02c0".into(),
    };
    assert_eq!(
        runtime.verify(&group_id, &envelope, &evm_wire, None, None),
        Err(GroupWriteRefusal::Payment(
            GroupPaymentError::WrongNetwork {
                expected: "lotus-testnet".into(),
                actual: "monad-testnet".into(),
            }
        ))
    );
}

#[tokio::test]
async fn lotus_group_write_optional_direct_put_stamp_enforced_and_bypassed_on_mirror() {
    let state = MockChronikState::default();
    let url = spawn_mock_chronik(state.clone()).await;
    let adapter = Arc::new(BitcoinChainAdapter::assume_verified(
        "lotus-testnet",
        vec![],
        vec![url],
    ));

    let secp = Secp256k1::new();
    let write_sk = SecretKey::from_slice(&[0x33; 32]).unwrap();
    let write_pk = PublicKey::from_secret_key(&secp, &write_sk).serialize();
    let group_id_bytes = derive_group_id(&write_pk);
    let group_id = hex::encode(group_id_bytes);
    let mut envelope = GroupMessageEnvelope {
        group_id: group_id.clone(),
        epoch: 2,
        ciphertext: "cafebabe".into(),
        nonce: "000000000000000000000001".into(),
        write_sig: String::new(),
    };
    let digest = envelope.signing_digest().unwrap();
    let msg = secp256k1_abc::Message::from_slice(&digest).unwrap();
    envelope.write_sig = hex::encode(secp.sign(&msg, &write_sk).serialize_compact());

    let host_origin = "https://stamped-relay.example";
    let stamp_payee_root = [0x91; 32];
    let target = GroupWriteTarget {
        group_id: group_id_bytes,
        epoch: envelope.epoch,
        signing_digest: digest,
    };

    // Protocol-level burn tx (relay-agnostic: zero payee, zero host_origin)
    let burn_commitment = group_write_burn_commitment("lotus-testnet", &target);
    let burn_raw = build_v7_tx(
        [0x40; 32],
        0,
        &[TestOutput::NativeBurn {
            value: 2_000,
            branches: vec![burn_commitment],
        }],
    );
    let burn_wire = GroupWritePaymentWire {
        network: "lotus-testnet".into(),
        raw_transaction: hex::encode(&burn_raw),
    };

    // Optional direct-PUT relay admission stamp tx
    let stamp_commitment =
        group_write_relay_stamp_commitment("lotus-testnet", host_origin, &target);
    let valid_stamp_raw = build_v7_tx(
        [0x41; 32],
        0,
        &[
            TestOutput::SpendableNative {
                value: 600,
                branch_root: stamp_payee_root,
            },
            TestOutput::NativeBurn {
                value: 0,
                branches: vec![stamp_commitment],
            },
        ],
    );
    let valid_stamp_wire = GroupWritePaymentWire {
        network: "lotus-testnet".into(),
        raw_transaction: hex::encode(&valid_stamp_raw),
    };

    let conf = cashweb_config::GroupWritesConf {
        min_price_wei: "1000".into(),
        payee: "0x000000000000000000000000000000000000dEaD".into(),
    };
    let runtime =
        GroupWriteRuntime::without_upstream("monad-testnet", &conf, &host_origin.parse().unwrap())
            .unwrap()
            .with_lotus_burn(Arc::clone(&adapter), 2_000, Some((stamp_payee_root, 546)))
            .unwrap();

    // Policy advertises the single Lotus network, minimum burn, and optional relay_stamp
    let policy_body = runtime.body(None);
    assert_eq!(policy_body.network, "lotus-testnet");
    assert_eq!(policy_body.min_price_wei, "2000");
    let advertised_stamp = policy_body.relay_stamp.expect("relay_stamp");
    assert_eq!(advertised_stamp.host_origin, host_origin);
    assert_eq!(
        advertised_stamp.payee_branch_root,
        hex::encode(stamp_payee_root)
    );
    assert_eq!(advertised_stamp.min_stamp_atoms, 546);

    // 1. Direct PUT without relay_stamp -> rejected with RelayStampRequired
    assert_eq!(
        runtime.verify(&group_id, &envelope, &burn_wire, None, None),
        Err(GroupWriteRefusal::RelayStampRequired)
    );

    // 2. Direct PUT with wrong payee / wrong commitment / underpaid relay_stamp -> RelayStampInvalid
    let stamp_policy = LotusRelayStampPolicy {
        host_origin: host_origin.into(),
        payee_branch_root: stamp_payee_root,
        min_stamp_atoms: 546,
    };
    let lotus_policy = runtime.lotus_policy().unwrap();
    let wrong_payee_stamp = build_v7_tx(
        [0x42; 32],
        0,
        &[
            TestOutput::SpendableNative {
                value: 600,
                branch_root: [0x92; 32],
            },
            TestOutput::NativeBurn {
                value: 0,
                branches: vec![stamp_commitment],
            },
        ],
    );
    assert!(matches!(
        verify_lotus_group_relay_stamp(
            lotus_policy,
            &stamp_policy,
            &target,
            "lotus-testnet",
            &wrong_payee_stamp
        ),
        Err(GroupPaymentError::WrongLotusPayee { .. })
    ));
    assert!(matches!(
        runtime.verify(
            &group_id,
            &envelope,
            &burn_wire,
            Some(&GroupWritePaymentWire {
                network: "lotus-testnet".into(),
                raw_transaction: hex::encode(&wrong_payee_stamp),
            }),
            None,
        ),
        Err(GroupWriteRefusal::RelayStampInvalid(
            GroupPaymentError::WrongLotusPayee { .. }
        ))
    ));

    let underpaid_stamp = build_v7_tx(
        [0x43; 32],
        0,
        &[
            TestOutput::SpendableNative {
                value: 545,
                branch_root: stamp_payee_root,
            },
            TestOutput::NativeBurn {
                value: 0,
                branches: vec![stamp_commitment],
            },
        ],
    );
    assert!(matches!(
        runtime.verify(
            &group_id,
            &envelope,
            &burn_wire,
            Some(&GroupWritePaymentWire {
                network: "lotus-testnet".into(),
                raw_transaction: hex::encode(&underpaid_stamp),
            }),
            None,
        ),
        Err(GroupWriteRefusal::RelayStampInvalid(
            GroupPaymentError::Underpaid {
                required: 546,
                actual: 545,
                ..
            }
        ))
    ));

    // 3. Direct PUT with valid burn + valid relay_stamp -> passes and broadcasts BOTH via Chronik!
    let verified = runtime
        .verify(
            &group_id,
            &envelope,
            &burn_wire,
            Some(&valid_stamp_wire),
            None,
        )
        .unwrap();
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::AcceptSubmitted;
    runtime.check_funded(&verified).await.unwrap();
    assert_eq!(state.broadcast_calls.load(Ordering::SeqCst), 2);

    // 4. Mirrored ingestion on the SAME stamp-enforcing relay: valid burn ONLY (NO relay_stamp) PASSES!
    let mirrored = runtime
        .verify_mirrored_lotus_burn(&group_id, &envelope, &burn_wire)
        .unwrap();
    let decoded_burn = decode_lotus_tx(&burn_raw, testnet_chain_id()).unwrap();
    assert_eq!(mirrored.txid.0, decoded_burn.txid);
    assert_eq!(mirrored.burn_atoms, 2_000);
}

#[tokio::test]
async fn lotus_group_write_http_router_accepts_burn_despite_high_evm_price_and_enforces_optional_stamp(
) {
    use crate::{
        group_write_payment::{group_write_price_digest, GroupWritePrice},
        http::groups::{
            router_with_store, GroupWritePolicyBody, GroupWriteReceipt, GroupWriteRequest,
            HEADER_GROUP_APPEND,
        },
        store::groups::{GroupEpochFrame, GroupStore},
    };
    use axum::http::{header, Request, StatusCode};
    use hyper::Body;
    use sha2::{Digest, Sha256};
    use tower::ServiceExt;

    let state = MockChronikState::default();
    let chronik_url = spawn_mock_chronik(state.clone()).await;
    let adapter = Arc::new(BitcoinChainAdapter::assume_verified(
        "lotus-testnet",
        vec![],
        vec![chronik_url],
    ));

    let secp = Secp256k1::new();
    let root_sk = SecretKey::from_slice(&[0x51; 32]).unwrap();
    let root_pk = PublicKey::from_secret_key(&secp, &root_sk).serialize();
    let write_sk = SecretKey::from_slice(&[0x52; 32]).unwrap();
    let write_pk = PublicKey::from_secret_key(&secp, &write_sk).serialize();
    let group_id_bytes = derive_group_id(&root_pk);
    let group_id = hex::encode(group_id_bytes);
    let read_token_hash = hex::encode(Sha256::digest(b"test-read-token"));

    let mut epoch_frame = GroupEpochFrame {
        group_id: group_id.clone(),
        group_pubkey: hex::encode(root_pk),
        admin_pubkeys: vec![hex::encode(root_pk)],
        signer_pubkey: hex::encode(root_pk),
        admin_recovery_boxes: vec![],
        epoch: 0,
        prev_epoch_hash: hex::encode([0u8; 32]),
        epoch_hash: String::new(),
        write_pubkey: hex::encode(write_pk),
        read_token_hash,
        encrypted_epoch_descriptor: hex::encode([0xcd; 16]),
        admin_sig: String::new(),
    };
    let epoch_hash = epoch_frame.compute_epoch_hash().unwrap();
    epoch_frame.epoch_hash = hex::encode(epoch_hash);
    let epoch_msg = secp256k1_abc::Message::from_slice(&epoch_hash).unwrap();
    epoch_frame.admin_sig = hex::encode(secp.sign(&epoch_msg, &root_sk).serialize_compact());

    let host_origin = "https://http-burn-relay.example";
    // High EVM floor (100_000_000_000_000 wei) + high EVM creator price (500_000_000_000_000 wei)
    let high_evm_min_wei: u128 = 100_000_000_000_000;
    let high_evm_creator_wei: u128 = 500_000_000_000_000;
    let evm_price_digest =
        group_write_price_digest("monad-testnet", &group_id_bytes, 1, high_evm_creator_wei);
    let evm_price_msg = secp256k1_abc::Message::from_slice(&evm_price_digest).unwrap();
    let evm_price = GroupWritePrice {
        group_id: group_id.clone(),
        network: "monad-testnet".into(),
        version: 1,
        price_wei: high_evm_creator_wei,
        admin_sig: hex::encode(secp.sign(&evm_price_msg, &root_sk).serialize_compact()),
    };

    let sign_envelope = |nonce_byte: u8| {
        let mut envelope = GroupMessageEnvelope {
            group_id: group_id.clone(),
            epoch: 0,
            ciphertext: hex::encode([nonce_byte, 0xaa, 0xbb, 0xcc]),
            nonce: hex::encode([nonce_byte; 12]),
            write_sig: String::new(),
        };
        let digest = envelope.signing_digest().unwrap();
        let msg = secp256k1_abc::Message::from_slice(&digest).unwrap();
        envelope.write_sig = hex::encode(secp.sign(&msg, &write_sk).serialize_compact());
        (envelope, digest)
    };

    let conf = cashweb_config::GroupWritesConf {
        min_price_wei: high_evm_min_wei.to_string(),
        payee: "0x000000000000000000000000000000000000dEaD".into(),
    };

    // --- Router A: burn-only (no optional direct-PUT relay stamp) ---
    let store_a = GroupStore::new_temporary();
    store_a.put_epoch(&group_id, epoch_frame.clone()).unwrap();
    store_a
        .put_write_price(
            &group_id,
            evm_price.clone(),
            "monad-testnet",
            high_evm_min_wei,
        )
        .unwrap();
    let runtime_a = Arc::new(
        GroupWriteRuntime::without_upstream("monad-testnet", &conf, &host_origin.parse().unwrap())
            .unwrap()
            .with_lotus_burn(Arc::clone(&adapter), 2_000, None)
            .unwrap(),
    );
    let app_a = router_with_store(store_a.clone(), runtime_a);

    // GET /write-policy advertises lotus_burn with relay_stamp: None
    let policy_resp = app_a
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/api/v1/groups/{group_id}/write-policy"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(policy_resp.status(), StatusCode::OK);
    let policy_bytes = hyper::body::to_bytes(policy_resp.into_body())
        .await
        .unwrap();
    let policy_body: GroupWritePolicyBody = serde_json::from_slice(&policy_bytes).unwrap();
    assert_eq!(policy_body.network, "lotus-testnet");
    assert_eq!(policy_body.min_price_wei, "2000");
    assert_eq!(policy_body.price_wei, "2000");
    assert_eq!(policy_body.price_version, 0);
    assert!(policy_body.price_record.is_none());
    assert!(policy_body.relay_stamp.is_none());

    // PUT /messages with 2_000-atom Lotus burn succeeds despite 500_000_000_000_000 wei EVM price!
    let (env_a, digest_a) = sign_envelope(1);
    let target_a = GroupWriteTarget {
        group_id: group_id_bytes,
        epoch: env_a.epoch,
        signing_digest: digest_a,
    };
    let burn_a = build_v7_tx(
        [0x61; 32],
        0,
        &[TestOutput::NativeBurn {
            value: 2_000,
            branches: vec![group_write_burn_commitment("lotus-testnet", &target_a)],
        }],
    );
    let decoded_a = decode_lotus_tx(&burn_a, testnet_chain_id()).unwrap();
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::Accept(decoded_a.txid);

    let put_a = app_a
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/groups/{group_id}/messages"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&GroupWriteRequest {
                        envelope: env_a,
                        payment: Some(GroupWritePaymentWire {
                            network: "lotus-testnet".into(),
                            raw_transaction: hex::encode(&burn_a),
                        }),
                        relay_stamp: None,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(put_a.status(), StatusCode::OK);
    assert_eq!(put_a.headers()[HEADER_GROUP_APPEND], "appended");
    let receipt_bytes = hyper::body::to_bytes(put_a.into_body()).await.unwrap();
    let receipt: GroupWriteReceipt = serde_json::from_slice(&receipt_bytes).unwrap();
    assert_eq!(receipt.message.server_seq, 1);
    assert_eq!(
        receipt.payment_tx_hash,
        format!("0x{}", hex::encode(decoded_a.txid))
    );
    assert_eq!(store_a.list_messages(&group_id, 0, 10).unwrap().len(), 1);

    // --- Router B: burn + optional direct-PUT relay admission stamp ---
    let stamp_payee_root = [0x91; 32];
    let store_b = GroupStore::new_temporary();
    store_b.put_epoch(&group_id, epoch_frame).unwrap();
    let runtime_b = Arc::new(
        GroupWriteRuntime::without_upstream("monad-testnet", &conf, &host_origin.parse().unwrap())
            .unwrap()
            .with_lotus_burn(Arc::clone(&adapter), 2_000, Some((stamp_payee_root, 546)))
            .unwrap(),
    );
    let app_b = router_with_store(store_b.clone(), runtime_b);

    let (env_b, digest_b) = sign_envelope(2);
    let target_b = GroupWriteTarget {
        group_id: group_id_bytes,
        epoch: env_b.epoch,
        signing_digest: digest_b,
    };
    let burn_b = build_v7_tx(
        [0x62; 32],
        0,
        &[TestOutput::NativeBurn {
            value: 2_000,
            branches: vec![group_write_burn_commitment("lotus-testnet", &target_b)],
        }],
    );
    let burn_wire_b = GroupWritePaymentWire {
        network: "lotus-testnet".into(),
        raw_transaction: hex::encode(&burn_b),
    };

    // 1. Missing relay_stamp -> 402 group_relay_stamp_required, nothing stored
    let missing_stamp = app_b
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/groups/{group_id}/messages"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&GroupWriteRequest {
                        envelope: env_b.clone(),
                        payment: Some(burn_wire_b.clone()),
                        relay_stamp: None,
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(missing_stamp.status(), StatusCode::PAYMENT_REQUIRED);
    let missing_json: serde_json::Value = serde_json::from_slice(
        &hyper::body::to_bytes(missing_stamp.into_body())
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(missing_json["error"], "group_relay_stamp_required");
    assert_eq!(missing_json["reason"], "missing");
    assert!(store_b.list_messages(&group_id, 0, 10).unwrap().is_empty());

    // 2. Invalid relay_stamp (wrong payee) -> 402 group_relay_stamp_invalid, nothing stored
    let stamp_commitment =
        group_write_relay_stamp_commitment("lotus-testnet", host_origin, &target_b);
    let bad_stamp = build_v7_tx(
        [0x63; 32],
        0,
        &[
            TestOutput::SpendableNative {
                value: 600,
                branch_root: [0x92; 32],
            },
            TestOutput::NativeBurn {
                value: 0,
                branches: vec![stamp_commitment],
            },
        ],
    );
    let invalid_stamp = app_b
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/groups/{group_id}/messages"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&GroupWriteRequest {
                        envelope: env_b.clone(),
                        payment: Some(burn_wire_b.clone()),
                        relay_stamp: Some(GroupWritePaymentWire {
                            network: "lotus-testnet".into(),
                            raw_transaction: hex::encode(&bad_stamp),
                        }),
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(invalid_stamp.status(), StatusCode::PAYMENT_REQUIRED);
    let invalid_json: serde_json::Value = serde_json::from_slice(
        &hyper::body::to_bytes(invalid_stamp.into_body())
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(invalid_json["error"], "group_relay_stamp_invalid");
    assert_eq!(invalid_json["reason"], "wrong_payee");
    assert!(store_b.list_messages(&group_id, 0, 10).unwrap().is_empty());

    // 3. Valid burn + valid relay_stamp -> 200 OK, appended!
    let good_stamp = build_v7_tx(
        [0x64; 32],
        0,
        &[
            TestOutput::SpendableNative {
                value: 600,
                branch_root: stamp_payee_root,
            },
            TestOutput::NativeBurn {
                value: 0,
                branches: vec![stamp_commitment],
            },
        ],
    );
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::AcceptSubmitted;
    let accepted = app_b
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/groups/{group_id}/messages"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&GroupWriteRequest {
                        envelope: env_b,
                        payment: Some(burn_wire_b),
                        relay_stamp: Some(GroupWritePaymentWire {
                            network: "lotus-testnet".into(),
                            raw_transaction: hex::encode(&good_stamp),
                        }),
                    })
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::OK);
    assert_eq!(accepted.headers()[HEADER_GROUP_APPEND], "appended");
    assert_eq!(store_b.list_messages(&group_id, 0, 10).unwrap().len(), 1);
}

fn sign_test_profile_payload(sk: &SecretKey, timestamp: i64, name: &str) -> Vec<u8> {
    use bitcoinsuite_core::{
        ecc::{Ecc, SecKey},
        Hashed, Sha256,
    };
    use bitcoinsuite_ecc_secp256k1::EccSecp256k1;
    use cashweb_payload::payload::SignatureScheme;

    let ecc = EccSecp256k1::default();
    let seckey = SecKey::new_unchecked(*sk.as_ref());
    let pubkey = ecc.derive_pubkey(&seckey);
    let metadata = crate::proto::AddressMetadata {
        timestamp,
        ttl: 3600,
        entries: vec![crate::proto::AddressEntry {
            kind: "name".to_string(),
            headers: std::collections::HashMap::new(),
            body: name.as_bytes().to_vec(),
        }],
    };
    let payload_bytes = metadata.encode_to_vec();
    let payload_hash = Sha256::digest(payload_bytes.clone().into());
    let sig = ecc.sign(&seckey, payload_hash.byte_array().clone());
    cashweb_payload::proto::SignedPayload {
        pubkey: pubkey.as_slice().to_vec(),
        sig: sig.to_vec(),
        sig_scheme: SignatureScheme::Ecdsa as i32,
        payload: payload_bytes,
        payload_hash: payload_hash.as_slice().to_vec(),
        burn_amount: 0,
        burn_txs: vec![],
    }
    .encode_to_vec()
}

#[allow(clippy::too_many_arguments)]
fn make_signed_directory_entry_with_predecessor(
    network: &str,
    subject_sk: &SecretKey,
    msg_pk: &[u8; 33],
    stamp_pk: &[u8; 33],
    relay: &RelayBinding,
    revision: u64,
    seconds: i64,
    predecessor_hash: Option<[u8; 32]>,
) -> Vec<u8> {
    let secp = Secp256k1::new();
    let subject_pk = PublicKey::from_secret_key(&secp, subject_sk).serialize();
    let acct = |bytes: &[u8]| {
        cbor_map(vec![
            (mf::account_ref::KEY_TYPE, CborValue::Int(1)),
            (mf::account_ref::KEY_BYTES, CborValue::Bytes(bytes.to_vec())),
        ])
    };
    let corpus: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../docs/protocol/cbor/vectors/dm-runtime.json"
    ))
    .unwrap();
    let template_stmt = hex::decode(corpus["runtime_case"]["statement"].as_str().unwrap()).unwrap();
    let ValidationResult::Parsed(parsed_stmt) =
        validate_frame(&template_stmt, &frank_cbor::preview_directory_context()).unwrap()
    else {
        panic!("expected parsed template statement");
    };
    let mut stmt_payload = parsed_stmt.payload;
    let set_field = |val: &mut CborValue, key: u64, new_v: CborValue| {
        let CborValue::Map(entries) = val else {
            panic!("map")
        };
        if let Some((_, slot)) = entries.iter_mut().find(|(k, _)| *k == key) {
            *slot = new_v;
        } else {
            entries.push((key, new_v));
            entries.sort_by_key(|(k, _)| *k);
        }
    };
    let relay_val = cbor_map(vec![
        (0, CborValue::Bytes(relay.relay_id.clone())),
        (1, CborValue::Text(relay.endpoint.clone())),
        (2, acct(&relay.identity.key_bytes)),
        (
            3,
            CborValue::Map(vec![
                (0, CborValue::Int(relay.expiry.seconds as i128)),
                (1, CborValue::Int(relay.expiry.nanoseconds as i128)),
            ]),
        ),
    ]);
    set_field(&mut stmt_payload, 0, CborValue::Text(network.to_owned()));
    set_field(&mut stmt_payload, 1, acct(&subject_pk));
    set_field(&mut stmt_payload, 2, CborValue::Int(revision as i128));
    set_field(
        &mut stmt_payload,
        3,
        CborValue::Map(vec![
            (0, CborValue::Int(seconds as i128)),
            (1, CborValue::Int(0)),
        ]),
    );
    let expiry_seconds = (seconds + 3_000).min(relay.expiry.seconds);
    set_field(
        &mut stmt_payload,
        6,
        CborValue::Map(vec![
            (0, CborValue::Int(expiry_seconds as i128)),
            (1, CborValue::Int(0)),
        ]),
    );
    set_field(&mut stmt_payload, 4, CborValue::Array(vec![relay_val]));
    set_field(&mut stmt_payload, 8, acct(stamp_pk));
    set_field(&mut stmt_payload, 10, acct(msg_pk));
    set_field(&mut stmt_payload, 11, CborValue::Int(0));
    set_field(&mut stmt_payload, 12, CborValue::Int(0));
    set_field(
        &mut stmt_payload,
        13,
        match predecessor_hash {
            Some(hash) => CborValue::Bytes(hash.to_vec()),
            None => CborValue::Null,
        },
    );
    let statement_frame = make_frame(mt::TYPE_DIRECTORY_STATEMENT, 4, &stmt_payload);
    let digest = directory_signature_digest(network, &statement_frame).unwrap();
    let sig = secp
        .sign(
            &secp256k1_abc::Message::from_slice(&digest).unwrap(),
            subject_sk,
        )
        .serialize_der()
        .to_vec();
    let attestation = cbor_map(vec![
        (0, CborValue::Bytes(statement_frame)),
        (
            1,
            CborValue::Array(vec![cbor_map(vec![
                (0, CborValue::Int(1)),
                (1, acct(&subject_pk)),
                (2, CborValue::Bytes(sig)),
            ])]),
        ),
    ]);
    let out = make_frame(mt::TYPE_DIRECTORY_ATTESTATION, 1, &attestation);
    frank_cbor::verify_preview_directory_evidence(&out, network)
        .expect("make_signed_directory_entry must produce valid preview directory evidence");
    out
}

fn make_signed_directory_entry(
    network: &str,
    subject_sk: &SecretKey,
    msg_pk: &[u8; 33],
    stamp_pk: &[u8; 33],
    relay: &RelayBinding,
    revision: u64,
    seconds: i64,
) -> Vec<u8> {
    make_signed_directory_entry_with_predecessor(
        network, subject_sk, msg_pk, stamp_pk, relay, revision, seconds, None,
    )
}

#[tokio::test]
async fn paid_account_enrollment_gates_new_accounts_and_allows_free_updates_and_replay_protection()
{
    use crate::{
        account_address::lotus_address_from_compressed_pubkey, enrollment::ENROLLMENT_TX_HEADER,
        evm_stamp_stealth::recipient_address_from_public_key,
        http::evm_direct_messages::tests::NativeDirectoryFixture,
        lotus::account_enrollment_burn_commitment,
    };

    const ENROLLMENT_MIN_ATOMS: u64 = 10_000_000; // 10 XPI

    let state = MockChronikState::default();
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::AcceptSubmitted;
    let chronik_url = spawn_mock_chronik(state.clone()).await;

    let fixture = NativeDirectoryFixture::publishing(|_| false).await;
    let registry = Arc::clone(&fixture.registry);
    let event_bus = registry.event_bus().clone();
    let chains = Arc::new(
        RelayChains::for_test("monad-testnet")
            .with_bitcoin(BitcoinChainAdapter::assume_verified(
                "lotus-testnet",
                vec![],
                vec![chronik_url],
            ))
            .with_lotus_payment(LotusPaymentPolicy {
                network: "lotus-testnet",
                exclusive: true,
                min_value_atoms: 546,
                group_writes_min_burn_atoms: 1_000,
                group_writes_stamp_payee_branch_root: None,
                group_writes_stamp_min_atoms: 546,
                min_enrollment_burn_atoms: ENROLLMENT_MIN_ATOMS,
            }),
    );
    let server = RegistryServer {
        quota_backend: crate::http::hourly_quota::QuotaBackend::local(),
        registry: Arc::clone(&registry),
        peers: Arc::new(crate::p2p::peers::Peers::new(
            "https://relay.example".into(),
            vec![],
        )),
        pop_gate: Arc::new(None),
        curated_defaults: Arc::new(vec![]),
        evm_mailbox: crate::evm_mailbox::EvmMailboxRuntime::Disabled,
        evm_rpc: None,
        bitcoin_proxy: None,
        solana_proxy: None,
        chains,
        forum: None,
        group_writes: None,
        spa_dir: None,
        event_bus,
    };
    let relay_binding = fixture.directory.info().binding.clone();
    // Attach directory so `/api/v1/metadata/:addr` can also check `is_published`.
    registry
        .canonical_dm()
        .attach_directory(Arc::clone(&fixture.directory))
        .unwrap();
    let app = server.into_router_with_directory(Some(Arc::clone(&fixture.directory)));

    // 1. `/api/v1/relay/info` advertises minEnrollmentBurnAtoms and lotusPaymentNetwork.
    let info_resp = app
        .clone()
        .oneshot(
            Request::get("/api/v1/relay/info")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(info_resp.status(), StatusCode::OK);
    let info_json: serde_json::Value =
        serde_json::from_slice(&hyper::body::to_bytes(info_resp.into_body()).await.unwrap())
            .unwrap();
    assert_eq!(info_json["minEnrollmentBurnAtoms"], ENROLLMENT_MIN_ATOMS);
    assert_eq!(info_json["lotusPaymentNetwork"], "lotus-testnet");

    let secp = Secp256k1::new();
    let sk_a = SecretKey::from_slice(&[0x71; 32]).unwrap();
    let pk_a = PublicKey::from_secret_key(&secp, &sk_a).serialize();
    let msg_pk_a =
        PublicKey::from_secret_key(&secp, &SecretKey::from_slice(&[0x61; 32]).unwrap()).serialize();
    let stamp_pk_a =
        PublicKey::from_secret_key(&secp, &SecretKey::from_slice(&[0x51; 32]).unwrap()).serialize();
    let evm_a = recipient_address_from_public_key(&pk_a).unwrap().to_hex();
    let lotus_a =
        lotus_address_from_compressed_pubkey(&pk_a, lotus_core::address::Network::Testnet).unwrap();
    let subject_a = hex::encode(pk_a);
    let clock_s = 1_700_000_100i64;
    let dir_entry_a = make_signed_directory_entry(
        "monad-testnet",
        &sk_a,
        &msg_pk_a,
        &stamp_pk_a,
        &relay_binding,
        0,
        clock_s,
    );
    let profile_a_1 = sign_test_profile_payload(&sk_a, 1_700_000_001, "Alice");
    let profile_a_2 = sign_test_profile_payload(&sk_a, 1_700_000_002, "Alice Updated");

    // 2. Brand-new Account A without burn tx -> 402 Payment Required on BOTH `/directory/.../head`
    //    and `/metadata/:addr` (both 0x and txpi1p).
    let dir_402 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/directory/monad-testnet/{subject_a}/head"))
                .header(header::CONTENT_TYPE, "application/vnd.frank.cbor")
                .body(Body::from(dir_entry_a.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(dir_402.status(), StatusCode::PAYMENT_REQUIRED);
    let dir_402_json: serde_json::Value =
        serde_json::from_slice(&hyper::body::to_bytes(dir_402.into_body()).await.unwrap()).unwrap();
    assert_eq!(dir_402_json["error"], "enrollment_payment_required");
    assert_eq!(
        dir_402_json["min_enrollment_burn_atoms"],
        ENROLLMENT_MIN_ATOMS
    );
    assert_eq!(dir_402_json["network"], "lotus-testnet");
    assert_eq!(dir_402_json["header"], ENROLLMENT_TX_HEADER);

    // 2b. Spoofing `x-frank-directory-replica: 1` for a local-home statement MUST NOT bypass
    //     paid enrollment (still returns 402 Payment Required).
    let replica_spoof_402 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/directory/monad-testnet/{subject_a}/head"))
                .header(header::CONTENT_TYPE, "application/vnd.frank.cbor")
                .header(crate::directory_federation::REPLICA_HEADER, "1")
                .body(Body::from(dir_entry_a.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(replica_spoof_402.status(), StatusCode::PAYMENT_REQUIRED);
    let replica_spoof_json: serde_json::Value = serde_json::from_slice(
        &hyper::body::to_bytes(replica_spoof_402.into_body())
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(replica_spoof_json["error"], "enrollment_payment_required");

    for addr in [&evm_a, &lotus_a] {
        let meta_402 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/v1/metadata/{addr}"))
                    .header(header::CONTENT_TYPE, "application/x-protobuf")
                    .body(Body::from(profile_a_1.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(meta_402.status(), StatusCode::PAYMENT_REQUIRED);
        let meta_402_json: serde_json::Value =
            serde_json::from_slice(&hyper::body::to_bytes(meta_402.into_body()).await.unwrap())
                .unwrap();
        assert_eq!(meta_402_json["error"], "enrollment_payment_required");
        assert_eq!(
            meta_402_json["min_enrollment_burn_atoms"],
            ENROLLMENT_MIN_ATOMS
        );
        assert_eq!(meta_402_json["network"], "lotus-testnet");
    }

    // 3. Underpaid burn tx (< 10_000_000 atoms) -> 402 enrollment_burn_underpaid.
    let commit_a = account_enrollment_burn_commitment("lotus-testnet", &pk_a);
    let underpaid_tx = build_v7_tx(
        [0x81; 32],
        0,
        &[TestOutput::NativeBurn {
            value: ENROLLMENT_MIN_ATOMS - 1,
            branches: vec![commit_a],
        }],
    );
    let underpaid_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/directory/monad-testnet/{subject_a}/head"))
                .header(header::CONTENT_TYPE, "application/vnd.frank.cbor")
                .header(ENROLLMENT_TX_HEADER, hex::encode(&underpaid_tx))
                .body(Body::from(dir_entry_a.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(underpaid_resp.status(), StatusCode::PAYMENT_REQUIRED);
    let underpaid_json: serde_json::Value = serde_json::from_slice(
        &hyper::body::to_bytes(underpaid_resp.into_body())
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(underpaid_json["error"], "enrollment_burn_underpaid");
    assert_eq!(
        underpaid_json["actual_burn_atoms"],
        ENROLLMENT_MIN_ATOMS - 1
    );

    // 4. Valid 10_000_000 atom burn tx -> directory enrollment succeeds, broadcasts to Chronik.
    let valid_tx_a = build_v7_tx(
        [0x82; 32],
        0,
        &[TestOutput::NativeBurn {
            value: ENROLLMENT_MIN_ATOMS,
            branches: vec![commit_a],
        }],
    );
    let enrolled_dir = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/directory/monad-testnet/{subject_a}/head"))
                .header(header::CONTENT_TYPE, "application/vnd.frank.cbor")
                .header(ENROLLMENT_TX_HEADER, hex::encode(&valid_tx_a))
                .body(Body::from(dir_entry_a))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(enrolled_dir.status(), StatusCode::OK);
    assert_eq!(state.broadcast_calls.load(Ordering::SeqCst), 1);

    // 5. Once enrolled via directory, Account A's `/metadata/:addr` AND subsequent profile update
    //    succeed for FREE without another burn!
    let free_meta_1 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/metadata/{lotus_a}"))
                .header(header::CONTENT_TYPE, "application/x-protobuf")
                .body(Body::from(profile_a_1))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(free_meta_1.status(), StatusCode::OK);
    let free_meta_2 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/metadata/{evm_a}"))
                .header(header::CONTENT_TYPE, "application/x-protobuf")
                .body(Body::from(profile_a_2))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(free_meta_2.status(), StatusCode::OK);
    assert_eq!(state.broadcast_calls.load(Ordering::SeqCst), 1);

    // 6. Reverse order: Account B enrolls via `/metadata/:addr` first, then `/directory/.../head`
    //    is FREE!
    let sk_b = SecretKey::from_slice(&[0x72; 32]).unwrap();
    let pk_b = PublicKey::from_secret_key(&secp, &sk_b).serialize();
    let msg_pk_b =
        PublicKey::from_secret_key(&secp, &SecretKey::from_slice(&[0x62; 32]).unwrap()).serialize();
    let stamp_pk_b =
        PublicKey::from_secret_key(&secp, &SecretKey::from_slice(&[0x52; 32]).unwrap()).serialize();
    let evm_b = recipient_address_from_public_key(&pk_b).unwrap().to_hex();
    let subject_b = hex::encode(pk_b);
    let commit_b = account_enrollment_burn_commitment("lotus-testnet", &pk_b);
    let valid_tx_b = build_v7_tx(
        [0x83; 32],
        0,
        &[TestOutput::NativeBurn {
            value: ENROLLMENT_MIN_ATOMS,
            branches: vec![commit_b],
        }],
    );
    let profile_b = sign_test_profile_payload(&sk_b, 1_700_000_001, "Bob");
    let meta_b_ok = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/metadata/{evm_b}"))
                .header(header::CONTENT_TYPE, "application/x-protobuf")
                .header(ENROLLMENT_TX_HEADER, hex::encode(&valid_tx_b))
                .body(Body::from(profile_b))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(meta_b_ok.status(), StatusCode::OK);
    assert_eq!(state.broadcast_calls.load(Ordering::SeqCst), 2);

    let dir_entry_b = make_signed_directory_entry(
        "monad-testnet",
        &sk_b,
        &msg_pk_b,
        &stamp_pk_b,
        &relay_binding,
        0,
        clock_s,
    );
    let free_dir_b = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/directory/monad-testnet/{subject_b}/head"))
                .header(header::CONTENT_TYPE, "application/vnd.frank.cbor")
                .body(Body::from(dir_entry_b))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(free_dir_b.status(), StatusCode::OK);
    assert_eq!(state.broadcast_calls.load(Ordering::SeqCst), 2);

    // 7. Replay protection: a single burn tx committing to BOTH Account C and Account D enrolls
    //    Account C, and reusing that exact txid for Account D is rejected with 409 Conflict!
    let sk_c = SecretKey::from_slice(&[0x73; 32]).unwrap();
    let pk_c = PublicKey::from_secret_key(&secp, &sk_c).serialize();
    let evm_c = recipient_address_from_public_key(&pk_c).unwrap().to_hex();
    let commit_c = account_enrollment_burn_commitment("lotus-testnet", &pk_c);

    let sk_d = SecretKey::from_slice(&[0x74; 32]).unwrap();
    let pk_d = PublicKey::from_secret_key(&secp, &sk_d).serialize();
    let evm_d = recipient_address_from_public_key(&pk_d).unwrap().to_hex();
    let commit_d = account_enrollment_burn_commitment("lotus-testnet", &pk_d);

    let shared_burn_tx = build_v7_tx(
        [0x84; 32],
        0,
        &[
            TestOutput::NativeBurn {
                value: ENROLLMENT_MIN_ATOMS,
                branches: vec![commit_c],
            },
            TestOutput::NativeBurn {
                value: ENROLLMENT_MIN_ATOMS,
                branches: vec![commit_d],
            },
        ],
    );
    let enroll_c = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/metadata/{evm_c}"))
                .header(header::CONTENT_TYPE, "application/x-protobuf")
                .header(ENROLLMENT_TX_HEADER, hex::encode(&shared_burn_tx))
                .body(Body::from(sign_test_profile_payload(
                    &sk_c,
                    1_700_000_001,
                    "Carol",
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(enroll_c.status(), StatusCode::OK);

    let replay_d = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/metadata/{evm_d}"))
                .header(header::CONTENT_TYPE, "application/x-protobuf")
                .header(ENROLLMENT_TX_HEADER, hex::encode(&shared_burn_tx))
                .body(Body::from(sign_test_profile_payload(
                    &sk_d,
                    1_700_000_001,
                    "Dave",
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(replay_d.status(), StatusCode::CONFLICT);
    let replay_json: serde_json::Value =
        serde_json::from_slice(&hyper::body::to_bytes(replay_d.into_body()).await.unwrap())
            .unwrap();
    assert_eq!(replay_json["error"], "enrollment_burn_already_used");

    // 8. 2-step remote-replica -> local-home migration bypass regression test:
    //    Even when a remote-home entry (seq=0) is cached in DirectoryRuntime, migrating to this
    //    local relay (seq=1) OR submitting `/metadata/:addr` without a burn tx MUST return 402!
    let sk_e = SecretKey::from_slice(&[0x75; 32]).unwrap();
    let pk_e = PublicKey::from_secret_key(&secp, &sk_e).serialize();
    let msg_pk_e =
        PublicKey::from_secret_key(&secp, &SecretKey::from_slice(&[0x65; 32]).unwrap()).serialize();
    let stamp_pk_e =
        PublicKey::from_secret_key(&secp, &SecretKey::from_slice(&[0x55; 32]).unwrap()).serialize();
    let evm_e = recipient_address_from_public_key(&pk_e).unwrap().to_hex();
    let subject_e = hex::encode(pk_e);
    let mut remote_relay = relay_binding.clone();
    remote_relay.relay_id = vec![0xee; 16];
    remote_relay.endpoint = "https://remote-relay.example".to_owned();
    let remote_entry_e0 = make_signed_directory_entry(
        "monad-testnet",
        &sk_e,
        &msg_pk_e,
        &stamp_pk_e,
        &remote_relay,
        0,
        clock_s - 10,
    );
    let remote_verified =
        frank_cbor::verify_preview_directory_evidence(&remote_entry_e0, "monad-testnet").unwrap();
    let remote_t1 = remote_verified.statement_hash;
    // Seed the cached remote-home entry (simulating federated replication of seq=0).
    let slot_e = fixture
        .directory
        .reserve("monad-testnet", &subject_e)
        .unwrap();
    fixture
        .directory
        .submit(
            slot_e,
            crate::directory_runtime::Operation::Put(remote_entry_e0),
        )
        .wait()
        .await
        .unwrap();
    assert!(
        fixture
            .directory
            .is_published("monad-testnet", &subject_e)
            .await
    );

    // 8a. Cached remote replica MUST NOT bypass `/api/v1/metadata/:addr` enrollment.
    let meta_e_402 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/metadata/{evm_e}"))
                .header(header::CONTENT_TYPE, "application/x-protobuf")
                .body(Body::from(sign_test_profile_payload(
                    &sk_e,
                    1_700_000_001,
                    "Eve",
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(meta_e_402.status(), StatusCode::PAYMENT_REQUIRED);

    // 8b. Migrating seq=1 to this local relay WITHOUT burn tx MUST return 402 Payment Required.
    let local_entry_e1 = make_signed_directory_entry_with_predecessor(
        "monad-testnet",
        &sk_e,
        &msg_pk_e,
        &stamp_pk_e,
        &relay_binding,
        1,
        clock_s,
        Some(remote_t1),
    );
    let migrate_402 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/directory/monad-testnet/{subject_e}/head"))
                .header(header::CONTENT_TYPE, "application/vnd.frank.cbor")
                .body(Body::from(local_entry_e1.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(migrate_402.status(), StatusCode::PAYMENT_REQUIRED);
    let migrate_402_json: serde_json::Value = serde_json::from_slice(
        &hyper::body::to_bytes(migrate_402.into_body())
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(migrate_402_json["error"], "enrollment_payment_required");

    // 8c. Supplying a valid 10 XPI burn tx completes the migration to this local relay (200 OK).
    let commit_e = account_enrollment_burn_commitment("lotus-testnet", &pk_e);
    let valid_tx_e = build_v7_tx(
        [0x85; 32],
        0,
        &[TestOutput::NativeBurn {
            value: ENROLLMENT_MIN_ATOMS,
            branches: vec![commit_e],
        }],
    );
    let migrate_ok = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/directory/monad-testnet/{subject_e}/head"))
                .header(header::CONTENT_TYPE, "application/vnd.frank.cbor")
                .header(ENROLLMENT_TX_HEADER, hex::encode(&valid_tx_e))
                .body(Body::from(local_entry_e1))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(migrate_ok.status(), StatusCode::OK);

    fixture.stop().await;
}

#[tokio::test]
async fn paired_contact_zero_stamp_dm_succeeds_while_stranger_zero_stamp_rejected_with_402() {
    use crate::{
        account_address::lotus_address_from_compressed_pubkey,
        evm_stamp_stealth::recipient_address_from_public_key,
        http::evm_direct_messages::tests::NativeDirectoryFixture,
        store::notification_policy::{blind_wakeup_token, MailboxNotificationPolicy},
    };

    let state = MockChronikState::default();
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::AcceptSubmitted;
    let chronik_url = spawn_mock_chronik(state.clone()).await;

    let monad_adapter = Arc::new(crate::chains::EvmChainAdapter::assume_verified(
        "monad-testnet",
        vec![chronik_url.clone()],
    ));
    let session = crate::evm_mailbox::SessionSecret::random();
    let vapid = crate::store::notification_policy::VapidKeyPair::generate();
    let mailbox = crate::evm_mailbox::EvmMailboxRuntime::enabled(
        Arc::clone(&monad_adapter),
        crate::evm_mailbox::MailboxConfig::default(),
        1_000_000_000_000_000,
        &session,
        vapid,
    );

    let fixture = NativeDirectoryFixture::publishing(|_| false).await;
    let registry = Arc::clone(&fixture.registry);
    let event_bus = registry.event_bus().clone();
    let chains = Arc::new(
        RelayChains::for_test("monad-testnet")
            .with_evm(crate::chains::EvmChainAdapter::assume_verified(
                "monad-testnet",
                vec![chronik_url.clone()],
            ))
            .with_bitcoin(BitcoinChainAdapter::assume_verified(
                "lotus-testnet",
                vec![],
                vec![chronik_url],
            ))
            .with_lotus_payment(LotusPaymentPolicy {
                network: "lotus-testnet",
                exclusive: true,
                min_value_atoms: 546,
                group_writes_min_burn_atoms: 1_000,
                group_writes_stamp_payee_branch_root: None,
                group_writes_stamp_min_atoms: 546,
                min_enrollment_burn_atoms: 0,
            }),
    );
    let server = RegistryServer {
        quota_backend: crate::http::hourly_quota::QuotaBackend::local(),
        registry: Arc::clone(&registry),
        peers: Arc::new(crate::p2p::peers::Peers::new(
            "https://relay.example".into(),
            vec![],
        )),
        pop_gate: Arc::new(None),
        curated_defaults: Arc::new(vec![]),
        evm_mailbox: mailbox,
        evm_rpc: None,
        bitcoin_proxy: None,
        solana_proxy: None,
        chains,
        forum: None,
        group_writes: None,
        spa_dir: None,
        event_bus,
    };
    let app = server.into_router_with_directory(Some(Arc::clone(&fixture.directory)));

    let secp = Secp256k1::new();
    let recip_sk = SecretKey::from_slice(&[0x91; 32]).unwrap();
    let recip_pk = PublicKey::from_secret_key(&secp, &recip_sk).serialize();
    let recip_addr = recipient_address_from_public_key(&recip_pk).unwrap();
    let msg_sk = SecretKey::from_slice(&[0x92; 32]).unwrap();
    let msg_pk = PublicKey::from_secret_key(&secp, &msg_sk).serialize();
    let stamp_sk = SecretKey::from_slice(&[0x93; 32]).unwrap();
    let stamp_pk = PublicKey::from_secret_key(&secp, &stamp_sk).serialize();
    let eph_sk = SecretKey::from_slice(&[0x94; 32]).unwrap();
    let eph_pk = PublicKey::from_secret_key(&secp, &eph_sk).serialize();
    let mut shared = PublicKey::from_slice(&stamp_pk).unwrap();
    shared.mul_assign(&secp, &eph_sk[..]).unwrap();
    let shared_pk = shared.serialize();

    // Paired contact and unpaired stranger keys.
    let paired_sk = SecretKey::from_slice(&[0x95; 32]).unwrap();
    let paired_pk = PublicKey::from_secret_key(&secp, &paired_sk).serialize();
    let paired_lotus_addr =
        lotus_address_from_compressed_pubkey(&paired_pk, lotus_core::address::Network::Testnet)
            .unwrap();
    let stranger_sk = SecretKey::from_slice(&[0x96; 32]).unwrap();
    let stranger_pk = PublicKey::from_secret_key(&secp, &stranger_sk).serialize();

    // Publish recipient in directory.
    let relay_binding = fixture.directory.info().binding.clone();
    let recip_entry = make_signed_directory_entry(
        "monad-testnet",
        &recip_sk,
        &msg_pk,
        &stamp_pk,
        &relay_binding,
        0,
        1_700_000_100,
    );
    let slot = fixture
        .directory
        .reserve("monad-testnet", &hex::encode(recip_pk))
        .unwrap();
    fixture
        .directory
        .submit(slot, crate::directory_runtime::Operation::Put(recip_entry))
        .wait()
        .await
        .unwrap();
    let snap_slot = fixture
        .directory
        .reserve("monad-testnet", &hex::encode(recip_pk))
        .unwrap();
    let crate::directory_runtime::AdmittedSnapshot::Current(recipient_current) = fixture
        .directory
        .submit_snapshot(
            snap_slot,
            crate::directory_runtime::SnapshotOperation::Current,
        )
        .wait()
        .await
        .unwrap()
    else {
        panic!("expected current snapshot");
    };

    let make_proof = |target_network: &str| {
        let nonce_sk = SecretKey::from_slice(&[0x97; 32]).unwrap();
        let r1 = PublicKey::from_secret_key(&secp, &nonce_sk);
        let mut r2 = PublicKey::from_slice(&stamp_pk).unwrap();
        r2.mul_assign(&secp, &nonce_sk[..]).unwrap();
        let mut one = [0u8; 32];
        one[31] = 1;
        let gen = PublicKey::from_secret_key(&secp, &SecretKey::from_slice(&one).unwrap());
        let mut transcript = Vec::new();
        let domain = b"frank/stamp-dleq/v1";
        transcript.extend_from_slice(&(domain.len() as u16).to_be_bytes());
        transcript.extend_from_slice(domain);
        transcript.extend_from_slice(&(target_network.len() as u16).to_be_bytes());
        transcript.extend_from_slice(target_network.as_bytes());
        for q in [
            gen.serialize(),
            stamp_pk,
            eph_pk,
            shared_pk,
            r1.serialize(),
            r2.serialize(),
        ] {
            transcript.extend_from_slice(&q);
        }
        let c: [u8; 32] = Sha256::digest(&transcript).into();
        let mut s = SecretKey::from_slice(&eph_sk[..]).unwrap();
        s.mul_assign(&c).unwrap();
        s.add_assign(&nonce_sk[..]).unwrap();
        let mut proof = Vec::with_capacity(64);
        proof.extend_from_slice(&c);
        proof.extend_from_slice(&s[..]);
        proof
    };

    let build_unpaid_dm = |sender_pk_opt: Option<[u8; 33]>, tag: u8| {
        let account = |bytes: &[u8]| {
            cbor_map(vec![
                (mf::account_ref::KEY_TYPE, CborValue::Int(1)),
                (mf::account_ref::KEY_BYTES, CborValue::Bytes(bytes.to_vec())),
            ])
        };
        let dleq = make_proof("monad-testnet");
        let mut rp_entries = vec![
            (
                mf::recipient_encrypted_payload_v2::NETWORK,
                CborValue::Text("monad-testnet".into()),
            ),
            (
                mf::recipient_encrypted_payload_v2::RECIPIENT,
                account(&recip_pk),
            ),
            (mf::recipient_encrypted_payload_v2::SUITE, CborValue::Int(1)),
            (
                mf::recipient_encrypted_payload_v2::EPHEMERAL_POINT,
                CborValue::Bytes(eph_pk.to_vec()),
            ),
            (
                mf::recipient_encrypted_payload_v2::SHARED_POINT,
                CborValue::Bytes(shared_pk.to_vec()),
            ),
            (
                mf::recipient_encrypted_payload_v2::DLEQ_PROOF,
                CborValue::Bytes(dleq.clone()),
            ),
            (
                mf::recipient_encrypted_payload_v2::CRYPTO_BOX_ENVELOPE,
                CborValue::Bytes(vec![tag; 40]),
            ),
        ];
        if let Some(spk) = sender_pk_opt {
            rp_entries.push((mf::recipient_encrypted_payload_v2::SENDER, account(&spk)));
        }
        let rp_frame = make_frame(
            mt::TYPE_RECIPIENT_ENCRYPTED_PAYLOAD,
            2,
            &cbor_map(rp_entries),
        );
        let payload_hash = recipient_payload_digest("monad-testnet", &rp_frame).unwrap();
        let dm_map = cbor_map(vec![
            (
                mf::direct_message_delivery::NETWORK,
                CborValue::Text("monad-testnet".into()),
            ),
            (mf::direct_message_delivery::DESTINATION, account(&stamp_pk)),
            (
                mf::direct_message_delivery::PAYLOAD_FRAME,
                CborValue::Bytes(rp_frame),
            ),
            (
                mf::direct_message_delivery::PAYLOAD_DIGEST,
                CborValue::Bytes(payload_hash.to_vec()),
            ),
            (
                mf::direct_message_delivery::PAYMENTS,
                CborValue::Array(vec![]),
            ),
            (mf::direct_message_delivery::RECIPIENT, account(&recip_pk)),
            (
                mf::direct_message_delivery::DLEQ_PROOF,
                CborValue::Bytes(dleq.clone()),
            ),
        ]);
        let dm_frame = encode_frame(
            EnvelopeFields {
                type_id: mt::TYPE_DIRECT_MESSAGE_DELIVERY,
                schema_version: 2,
                min_reader_version: 1,
            },
            FramePayload::Value(&dm_map),
        )
        .unwrap();
        let sender_ref = sender_pk_opt.map(|spk| AccountRef {
            key_type: 1,
            key_bytes: spk.to_vec(),
        });
        let sender_t1 = sender_pk_opt.map(|_| [0x22; 32]);
        let ctx = encode_direct_message_crypto_context(&DirectMessageCryptoContext {
            network: "monad-testnet",
            sender: sender_ref.as_ref(),
            recipient: &AccountRef {
                key_type: 1,
                key_bytes: recip_pk.to_vec(),
            },
            sender_directory_hash: sender_t1.as_ref().map(|h| h.as_slice()),
            recipient_directory_hash: &recipient_current.evidence.hash,
            sender_message_key: sender_ref.as_ref(),
            recipient_message_key: &AccountRef {
                key_type: 1,
                key_bytes: msg_pk.to_vec(),
            },
            stamp_key: &AccountRef {
                key_type: 1,
                key_bytes: stamp_pk.to_vec(),
            },
            ephemeral_point: &eph_pk,
            shared_point: &shared_pk,
            dleq_proof: &dleq,
        })
        .unwrap();
        let txs_cbor = frank_cbor::encode_canonical(&CborValue::Array(vec![])).unwrap();
        let boundary = "----dm-policy-test";
        let mut body = Vec::new();
        for (name, ct, data) in [
            (
                "delivery",
                "application/vnd.frank.cbor",
                dm_frame.as_slice(),
            ),
            ("context", "application/cbor", ctx.as_slice()),
            ("transactions", "application/cbor", txs_cbor.as_slice()),
        ] {
            body.extend_from_slice(
                format!(
                    "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\nContent-Type: {ct}\r\n\r\n"
                )
                .as_bytes(),
            );
            body.extend_from_slice(data);
            body.extend_from_slice(b"\r\n");
        }
        body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
        (format!("multipart/form-data; boundary={boundary}"), body)
    };

    // 1. Default policy (`require_stamp_from_strangers = false`): stranger 0-stamp DM succeeds.
    let (ct, body) = build_unpaid_dm(Some(stranger_pk), 0x11);
    let default_ok = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/message")
                .header(header::CONTENT_TYPE, ct)
                .body(Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(default_ok.status(), StatusCode::OK);

    // 2. Enable strict stranger-stamp policy with paired contact in `allow_free_from` (Lotus v2
    //    address) + a blinded paired wakeup token for sealed-sender contacts.
    let token_preimage = b"paired-contact-wakeup-secret-32b";
    let policy = MailboxNotificationPolicy {
        require_stamp_from_strangers: true,
        allow_free_from: vec![paired_lotus_addr],
        allow_contact_bypass: true,
        contact_wakeup_tokens: vec![blind_wakeup_token(token_preimage)],
        ..Default::default()
    };
    registry
        .canonical_dm()
        .put_notification_policy(recip_addr, &policy)
        .unwrap();

    // 3. Unpaired stranger 0-stamp DM -> rejected with 402 Payment Required!
    let (ct, body) = build_unpaid_dm(Some(stranger_pk), 0x22);
    let stranger_402 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/message")
                .header(header::CONTENT_TYPE, ct)
                .body(Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(stranger_402.status(), StatusCode::PAYMENT_REQUIRED);
    let stranger_json: serde_json::Value = serde_json::from_slice(
        &hyper::body::to_bytes(stranger_402.into_body())
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(stranger_json["error"], "stamp_payment_required");
    assert_eq!(stranger_json["network"], "lotus-testnet");
    assert_eq!(stranger_json["min_stamp_value"], "546");

    // 4. Paired contact (in `allow_free_from`) 0-stamp DM -> 200 OK!
    let (ct, body) = build_unpaid_dm(Some(paired_pk), 0x33);
    let paired_ok = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/message")
                .header(header::CONTENT_TYPE, ct)
                .body(Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(paired_ok.status(), StatusCode::OK);

    // 5. Sealed-sender paired contact presenting `x-wakeup-token` -> 200 OK!
    let (ct, body) = build_unpaid_dm(None, 0x44);
    let sealed_paired_ok = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/message")
                .header(header::CONTENT_TYPE, ct)
                .header(
                    "x-wakeup-token",
                    std::str::from_utf8(token_preimage).unwrap(),
                )
                .body(Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sealed_paired_ok.status(), StatusCode::OK);

    // 6. Sealed-sender stranger WITHOUT valid wakeup token -> 402 Payment Required!
    let (ct, body) = build_unpaid_dm(None, 0x55);
    let sealed_stranger_402 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/message")
                .header(header::CONTENT_TYPE, ct)
                .body(Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sealed_stranger_402.status(), StatusCode::PAYMENT_REQUIRED);

    fixture.stop().await;
}

#[tokio::test]
async fn shared_lotus_forum_store_prevents_split_brain_and_survives_restart() {
    use crate::registry::{Registry, RegistryBackends};
    use crate::store::{
        db::Db,
        directory_store::DirectoryBackend,
        groups::GroupBackend,
        kv_store::RocksDbKvStore,
        large_values::{LocalFsObjectStore, ObjectStore},
    };

    let state = MockChronikState::default();
    let url = spawn_mock_chronik(state.clone()).await;
    let adapter = BitcoinChainAdapter::assume_verified("lotus-testnet", vec![], vec![url]);
    let policy = crate::forum::policy(0, Address([0; 20]));

    let probe_frame = encode_topic_post_submission(
        "lotus-testnet",
        "lotus",
        b"shared fdb store post",
        vec![vec![0x07]],
    );
    let probe_event = parse_topic_event(&probe_frame, "lotus-testnet").unwrap();
    let post_hash = *probe_event.target_hash();
    let commitment = *probe_event.commitment();

    let burn_raw = build_v7_tx(
        [0x51; 32],
        0,
        &[TestOutput::NativeBurn {
            value: 5_000,
            branches: vec![commitment],
        }],
    );
    let decoded = decode_lotus_tx(&burn_raw, testnet_chain_id()).unwrap();
    let post_frame = encode_topic_post_submission(
        "lotus-testnet",
        "lotus",
        b"shared fdb store post",
        vec![burn_raw],
    );

    let root = tempdir::TempDir::new("lotus-forum-shared-store").unwrap();
    let shared_lotus_kv: Arc<dyn crate::store::kv_store::RelayKvStore> =
        Arc::new(RocksDbKvStore::open_temporary().unwrap());
    let shared_objects: Arc<dyn ObjectStore> = Arc::new(LocalFsObjectStore::temporary());

    let make_replica = |name: &str| {
        let db_path = root.path().join(name).join("db.rocksdb");
        std::fs::create_dir_all(db_path.parent().unwrap()).unwrap();
        Registry::new_with_event_bus(
            Db::open(&db_path).unwrap(),
            Arc::new(crate::disabled_chain_adapter::DisabledChainAdapter),
            bitcoinsuite_core::Net::Regtest,
            Arc::new(crate::events::StandaloneEventBus::new()),
            RegistryBackends {
                directory: DirectoryBackend::RocksDbInside(db_path.clone()),
                groups: GroupBackend::rocksdb_beside(&db_path),
                objects: Arc::clone(&shared_objects),
                messages: None,
                forum: None,
                lotus_forum: Some(Arc::clone(&shared_lotus_kv)),
            },
        )
    };

    let replica_a = make_replica("replica-a");
    let replica_b = make_replica("replica-b");

    // Write on replica A.
    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::Accept(decoded.txid);
    replica_a
        .lotus_forum()
        .submit_lotus("lotus-testnet", policy, &post_frame, &adapter)
        .await
        .unwrap();

    // Replica B immediately sees the post via the shared store (no split-brain).
    assert!(replica_b
        .lotus_forum()
        .contains("lotus-testnet", policy, &post_hash)
        .unwrap());
    assert!(replica_b
        .lotus_forum()
        .view("lotus-testnet", policy, &post_hash)
        .unwrap()
        .is_some());
    assert_eq!(replica_b.stored_forum_post_count().unwrap(), Some(1));

    // Simulate a pod restart with a brand-new ephemeral local DB directory.
    drop(replica_a);
    drop(replica_b);
    let replica_restarted = make_replica("replica-restarted");
    assert!(replica_restarted
        .lotus_forum()
        .contains("lotus-testnet", policy, &post_hash)
        .unwrap());
    assert!(replica_restarted
        .lotus_forum()
        .view("lotus-testnet", policy, &post_hash)
        .unwrap()
        .is_some());
}

#[tokio::test]
async fn forum_and_lotus_forum_use_distinct_large_value_namespaces() {
    use crate::evm_rpc::{EvmRpcError, JsonRpcTransport};
    use crate::registry::{Registry, RegistryBackends};
    use crate::store::{
        db::Db,
        directory_store::DirectoryBackend,
        groups::GroupBackend,
        kv_store::RocksDbKvStore,
        large_values::{LocalFsObjectStore, ObjectStore, INLINE_LIMIT},
    };
    use async_trait::async_trait;

    #[derive(Debug, Clone)]
    struct AcceptRawTx {
        tx_hash_hex: String,
    }

    #[async_trait]
    impl JsonRpcTransport for AcceptRawTx {
        async fn call(
            &self,
            method: &str,
            _params: serde_json::Value,
        ) -> std::result::Result<serde_json::Value, EvmRpcError> {
            match method {
                "eth_sendRawTransaction" => Ok(serde_json::Value::String(self.tx_hash_hex.clone())),
                other => Err(EvmRpcError::HttpStatus {
                    method: other.to_owned(),
                    status: 500,
                    body: "unexpected method".to_owned(),
                }),
            }
        }
    }

    let state = MockChronikState::default();
    let url = spawn_mock_chronik(state.clone()).await;
    let adapter = BitcoinChainAdapter::assume_verified("lotus-testnet", vec![], vec![url]);
    let lotus_policy = crate::forum::policy(0, Address([0; 20]));
    let evm_policy = crate::forum::policy(10143, Address([0x44; 20]));

    let root = tempdir::TempDir::new("forum-namespace-isolation").unwrap();
    let db_path = root.path().join("db.rocksdb");
    let forum_kv: Arc<dyn crate::store::kv_store::RelayKvStore> =
        Arc::new(RocksDbKvStore::open_temporary().unwrap());
    let lotus_forum_kv: Arc<dyn crate::store::kv_store::RelayKvStore> =
        Arc::new(RocksDbKvStore::open_temporary().unwrap());
    let shared_objects: Arc<dyn ObjectStore> = Arc::new(LocalFsObjectStore::temporary());

    let registry = Registry::new_with_event_bus(
        Db::open(&db_path).unwrap(),
        Arc::new(crate::disabled_chain_adapter::DisabledChainAdapter),
        bitcoinsuite_core::Net::Regtest,
        Arc::new(crate::events::StandaloneEventBus::new()),
        RegistryBackends {
            directory: DirectoryBackend::RocksDbInside(db_path.clone()),
            groups: GroupBackend::rocksdb_beside(&db_path),
            objects: Arc::clone(&shared_objects),
            messages: None,
            forum: Some(forum_kv),
            lotus_forum: Some(lotus_forum_kv),
        },
    );

    // 1. Write a large (> INLINE_LIMIT) EVM forum post to `registry.forum()`.
    let large_evm_op =
        crate::store::forum::tests::sized_post(901, "test.topic", INLINE_LIMIT + 4096);
    let evm_transport = AcceptRawTx {
        tx_hash_hex: format!("0x{}", hex::encode(large_evm_op.hash())),
    };
    registry
        .forum()
        .submit(
            "monad-testnet",
            evm_policy,
            large_evm_op.frame(),
            &evm_transport,
        )
        .await
        .unwrap();

    // 2. Write a large (> INLINE_LIMIT) Lotus forum post to `registry.lotus_forum()` sharing the
    //    exact same `ObjectStore`. If the two stores shared `"forum"` as their LargeValues
    //    namespace, this would fail with `LargeValueError::NamespaceClaimed("forum")`.
    let large_body = vec![b'L'; INLINE_LIMIT + 4096];
    let probe_frame =
        encode_topic_post_submission("lotus-testnet", "lotus", &large_body, vec![vec![0x07]]);
    let probe_event = parse_topic_event(&probe_frame, "lotus-testnet").unwrap();
    let lotus_post_hash = *probe_event.target_hash();
    let commitment = *probe_event.commitment();
    let burn_raw = build_v7_tx(
        [0x52; 32],
        0,
        &[TestOutput::NativeBurn {
            value: 5_000,
            branches: vec![commitment],
        }],
    );
    let decoded = decode_lotus_tx(&burn_raw, testnet_chain_id()).unwrap();
    let large_lotus_frame =
        encode_topic_post_submission("lotus-testnet", "lotus", &large_body, vec![burn_raw]);
    assert!(large_lotus_frame.len() > INLINE_LIMIT);

    *state.broadcast_mode.lock().unwrap() = MockBroadcastMode::Accept(decoded.txid);
    registry
        .lotus_forum()
        .submit_lotus("lotus-testnet", lotus_policy, &large_lotus_frame, &adapter)
        .await
        .unwrap();

    // Both stores claimed distinct namespaces and both large posts are readable.
    assert!(shared_objects.contains("forum/claim").unwrap());
    assert!(shared_objects.contains("lotus-forum/claim").unwrap());
    assert!(registry
        .forum()
        .view(
            "monad-testnet",
            evm_policy,
            large_evm_op.event.target_hash()
        )
        .unwrap()
        .is_some());
    assert!(registry
        .lotus_forum()
        .view("lotus-testnet", lotus_policy, &lotus_post_hash)
        .unwrap()
        .is_some());
    assert_eq!(registry.stored_forum_post_count().unwrap(), Some(2));
    registry.sweep_forum_large_values([1; 16]).unwrap();
}
