//! Paid group writes on the hosting relay: the operator's policy, each group's creator price,
//! the payment carried by a write, and its broadcast after the write commits. The checks themselves are pure and live in
//! [`crate::group_write_payment`].

use std::sync::Arc;

use frank_cbor::{decode_canonical, message_fields, CborValue};
use serde::{Deserialize, Serialize};

use crate::{
    chains::{BitcoinChainAdapter, EvmChainAdapter},
    group_write_payment::{
        canonical_host_origin, verify_group_write_payment, verify_lotus_group_relay_stamp,
        verify_lotus_group_write_burn, GroupPaymentError, GroupWritePolicy, GroupWritePrice,
        GroupWriteTarget, LotusGroupWritePolicy, LotusRelayStampPolicy, VerifiedGroupPayment,
        VerifiedLotusGroupBurn, VerifiedLotusRelayStamp,
    },
    store::groups::{parse_group_id_hex, GroupError, GroupMessageEnvelope, GroupWritePaymentFact},
};

/// The payment field of a group write (`group-write-payment`), as JSON carries it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupWritePaymentWire {
    /// Canonical chain identifier the payment is on.
    pub network: String,
    /// Hex-encoded signed raw transaction (optional `0x`).
    pub raw_transaction: String,
}

/// `PUT /groups/:group_id/messages` body: the sealed envelope plus its payment (and optional
/// direct-`PUT` relay admission stamp). Neither payment nor stamp is part of the stored message row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupWriteRequest {
    /// The sealed-sender envelope the group's write key signed.
    #[serde(flatten)]
    pub envelope: GroupMessageEnvelope,
    /// The protocol-level payment (or Lotus burn) for this write. Required for every new write.
    #[serde(default)]
    pub payment: Option<GroupWritePaymentWire>,
    /// Optional relay-level direct-`PUT` admission stamp (Lotus only). Required only when the
    /// hosting relay explicitly advertises `relay_stamp`; never required on mirrored
    /// writes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relay_stamp: Option<GroupWritePaymentWire>,
}

impl GroupWriteRequest {
    /// Decode the CBOR body (`group-message-envelope`, with `payment` at its key).
    pub fn from_cbor_bytes(bytes: &[u8]) -> Result<Self, GroupError> {
        use message_fields::{group_message_envelope as E, group_write_payment as P};
        let envelope = GroupMessageEnvelope::from_cbor_bytes(bytes)?;
        let CborValue::Map(entries) =
            decode_canonical(bytes).map_err(|error| GroupError::InvalidInput(error.to_string()))?
        else {
            return Err(GroupError::InvalidInput("expected CBOR map".into()));
        };
        let payment = match entries.iter().find(|(key, _)| *key == E::PAYMENT) {
            None => None,
            Some((_, CborValue::Map(fields))) => {
                let mut network = None;
                let mut raw_transaction = None;
                for (key, value) in fields {
                    match (*key, value) {
                        (P::NETWORK, CborValue::Text(text)) => network = Some(text.clone()),
                        (P::RAW_TRANSACTION, CborValue::Bytes(bytes)) => {
                            raw_transaction = Some(hex::encode(bytes))
                        }
                        (P::RAW_TRANSACTION, CborValue::Text(text)) => {
                            raw_transaction = Some(text.clone())
                        }
                        _ => {}
                    }
                }
                Some(GroupWritePaymentWire {
                    network: network.ok_or_else(|| {
                        GroupError::InvalidInput("missing payment network".into())
                    })?,
                    raw_transaction: raw_transaction.ok_or_else(|| {
                        GroupError::InvalidInput("missing payment raw_transaction".into())
                    })?,
                })
            }
            Some(_) => return Err(GroupError::InvalidInput("payment must be a map".into())),
        };
        Ok(Self {
            envelope,
            payment,
            relay_stamp: None,
        })
    }
}

/// Optional direct-`PUT` relay admission stamp terms advertised in `GET /groups/:id/write-policy`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LotusRelayStampPolicyBody {
    /// Canonical origin of the relay requiring this direct-`PUT` admission stamp.
    pub host_origin: String,
    /// 64-character lowercase hex 32-byte Lotus branch root receiving the stamp.
    pub payee_branch_root: String,
    /// Minimum stamp value in Lotus atoms.
    pub min_stamp_atoms: u64,
}

/// Body of `GET /groups/:group_id/write-policy`: what a write to a group this relay hosts must
/// pay. Every value is the hosting relay's; a home relay proxies the request to the host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupWritePolicyBody {
    /// Canonical chain identifier payments are made on (the relay's configured payment/stamp
    /// network: Lotus when `[registry.lotus_payment]` is configured, otherwise `registry.network`).
    pub network: String,
    /// The origin every payment's commitment names.
    pub host_origin: String,
    /// The relay's own `0x`-prefixed lowercase address: every EVM write pays it.
    pub payee: String,
    /// What one write to this group pays now, in the network's base unit (atoms on Lotus, wei on
    /// EVM): its creator's price, or `min_price_wei` while the creator has set none.
    pub price_wei: String,
    /// Version of the creator's price record `price_wei` comes from; `0` while there is none.
    pub price_version: u64,
    /// The least price a creator may set on this relay, in the network's base unit.
    pub min_price_wei: String,
    /// The creator's signed price record `price_wei` comes from, so a member checks it against
    /// the group's root key; `null` while there is none.
    pub price_record: Option<GroupWritePrice>,
    /// Optional direct-`PUT` relay admission stamp terms (Lotus only). Absent when not required.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relay_stamp: Option<LotusRelayStampPolicyBody>,
}

/// Verified Lotus v7 group write proof: the relay-agnostic protocol burn plus any optional
/// direct-`PUT` relay admission stamp.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedLotusGroupWrite {
    /// Protocol-level burn commitment proof (relay-agnostic).
    pub burn: VerifiedLotusGroupBurn,
    /// Optional direct-`PUT` relay admission stamp (present only when configured & provided).
    pub relay_stamp: Option<VerifiedLotusRelayStamp>,
}

/// A verified group write payment across supported payment families.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VerifiedGroupWritePayment {
    /// Verified signed EVM transaction.
    Evm(VerifiedGroupPayment),
    /// Verified Lotus v7 burn commitment (+ optional direct-`PUT` relay stamp).
    Lotus(VerifiedLotusGroupWrite),
}

impl VerifiedGroupWritePayment {
    /// Transaction hash (Keccak256 on EVM, wire-order BLAKE3 TxID of the burn tx on Lotus).
    pub fn tx_hash(&self) -> crate::evm_rpc::Hash32 {
        match self {
            Self::Evm(payment) => payment.tx_hash,
            Self::Lotus(payment) => payment.burn.txid,
        }
    }
}

/// Optional Lotus group-write backend attached to [`GroupWriteRuntime`].
#[derive(Debug)]
struct LotusGroupPaymentRuntime {
    adapter: Arc<BitcoinChainAdapter>,
    policy: LotusGroupWritePolicy,
}

/// The relay's group-write policy and the node it checks and broadcasts payments through.
#[derive(Debug)]
pub struct GroupWriteRuntime {
    node: PaymentNode,
    policy: GroupWritePolicy,
    lotus: Option<LotusGroupPaymentRuntime>,
    /// When `Some(network)`, group write payments are accepted ONLY on that Lotus network;
    /// EVM payments on `self.policy.network` are rejected with `GroupPaymentError::WrongNetwork`.
    lotus_exclusive_network: Option<String>,
}

/// Where the host reads a payer's account and sends a payment.
#[derive(Debug)]
enum PaymentNode {
    /// The relay network's identity-checked upstreams.
    Upstream(Arc<EvmChainAdapter>),
    /// The relay network has no upstream: every new write is refused, retryably, because no
    /// payment can be checked.
    Missing,
    /// A loopback protocol fixture with no chain at all: payments are checked from their bytes
    /// only and never broadcast. Never built by the daemon.
    Fixture,
}

/// Longest the relay waits on the node, for a payer's account or a payment, before answering
/// the writer.
const NODE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

impl GroupWriteRuntime {
    /// Group writes on `chain` (the relay's `registry.network`), paid as `conf` says,
    /// committed to the relay's public origin `host_origin`.
    pub fn new(
        chain: Arc<EvmChainAdapter>,
        conf: &cashweb_config::GroupWritesConf,
        host_origin: &url::Url,
    ) -> Result<Self, String> {
        Self::build(chain.id(), conf, host_origin, PaymentNode::Upstream(chain))
    }

    /// Group writes on `network` when the relay has no upstream for it: the policy is served,
    /// and every new write is refused with a retryable 503, since no payer can be checked.
    pub fn without_upstream(
        network: &str,
        conf: &cashweb_config::GroupWritesConf,
        host_origin: &url::Url,
    ) -> Result<Self, String> {
        Self::build(network, conf, host_origin, PaymentNode::Missing)
    }

    /// For loopback fixtures that test the protocol, not the chain: payments are checked from
    /// their bytes only (no payer account read) and never broadcast. Never use it in the daemon.
    pub fn loopback_fixture(
        network: &str,
        conf: &cashweb_config::GroupWritesConf,
        host_origin: &url::Url,
    ) -> Result<Self, String> {
        Self::build(network, conf, host_origin, PaymentNode::Fixture)
    }

    fn build(
        network: &str,
        conf: &cashweb_config::GroupWritesConf,
        host_origin: &url::Url,
        node: PaymentNode,
    ) -> Result<Self, String> {
        let chain = cashweb_config::protocol_chain(network)
            .ok_or_else(|| format!("{network} is not a protocol chain identifier"))?;
        let chain_id = chain
            .evm_chain_id()
            .ok_or_else(|| format!("{network} is not an EVM chain"))?;
        conf.validate().map_err(|error| error.to_string())?;
        let min_price_wei = conf.min_price_wei().map_err(|error| error.to_string())?;
        let payee = conf.payee_address().map_err(|error| error.to_string())?;
        let host_origin = canonical_host_origin(host_origin)
            .ok_or_else(|| "the relay url is not an origin".to_owned())?;
        Ok(Self {
            node,
            policy: GroupWritePolicy {
                network: chain.id.clone(),
                chain_id,
                host_origin,
                payee,
                min_price_wei,
            },
            lotus: None,
            lotus_exclusive_network: None,
        })
    }

    /// Enable burn-based Lotus v7 group writes (`#1842`) on `adapter`'s canonical network, with
    /// an optional direct-`PUT` relay admission stamp `(payee_branch_root, min_stamp_atoms)`.
    pub fn with_lotus_burn(
        mut self,
        adapter: Arc<BitcoinChainAdapter>,
        min_burn_atoms: u64,
        relay_stamp: Option<([u8; 32], u64)>,
    ) -> Result<Self, String> {
        let network = adapter.id();
        let chain_id = crate::lotus::chain_id_for_network(network)
            .ok_or_else(|| format!("{network} is not a Lotus network"))?;
        if min_burn_atoms == 0 {
            return Err("min_burn_atoms must be above zero".into());
        }
        let relay_stamp = match relay_stamp {
            Some((payee_branch_root, min_stamp_atoms)) => {
                if min_stamp_atoms == 0 {
                    return Err("min_stamp_atoms must be above zero".into());
                }
                Some(LotusRelayStampPolicy {
                    host_origin: self.policy.host_origin.clone(),
                    payee_branch_root,
                    min_stamp_atoms,
                })
            }
            None => None,
        };
        self.lotus = Some(LotusGroupPaymentRuntime {
            adapter,
            policy: LotusGroupWritePolicy {
                network: network.to_owned(),
                chain_id,
                min_burn_atoms,
                relay_stamp,
            },
        });
        Ok(self)
    }

    /// Restrict group write payments exclusively to the configured Lotus `network`, rejecting
    /// EVM payments on `registry.network` with `GroupPaymentError::WrongNetwork`.
    pub fn with_lotus_exclusive(mut self, network: &str) -> Result<Self, String> {
        if crate::lotus::chain_id_for_network(network).is_none() {
            return Err(format!("{network} is not a Lotus network"));
        }
        self.lotus_exclusive_network = Some(network.to_owned());
        Ok(self)
    }

    /// The policy every new write is checked against.
    pub fn policy(&self) -> &GroupWritePolicy {
        &self.policy
    }

    /// The Lotus burn policy, if configured on this relay.
    pub fn lotus_policy(&self) -> Option<&LotusGroupWritePolicy> {
        self.lotus.as_ref().map(|lotus| &lotus.policy)
    }

    /// The single effective payment network advertised and used for group write pricing on this
    /// relay: the configured Lotus payment network when `[registry.lotus_payment]` is enabled,
    /// otherwise the EVM `registry.network`.
    pub fn effective_network(&self) -> &str {
        self.lotus
            .as_ref()
            .map_or(self.policy.network.as_str(), |lotus| {
                lotus.policy.network.as_str()
            })
    }

    /// The operator minimum write price in the base unit of [`Self::effective_network`] (atoms on
    /// Lotus, wei on EVM).
    pub fn effective_min_price(&self) -> u128 {
        self.lotus
            .as_ref()
            .map_or(self.policy.min_price_wei, |lotus| {
                u128::from(lotus.policy.min_burn_atoms)
            })
    }

    /// The effective write price for a group on [`Self::effective_network`], ignoring any stale
    /// creator price record belonging to a different network.
    pub fn effective_price(&self, creator: Option<&GroupWritePrice>) -> u128 {
        let network = self.effective_network();
        let matching = creator.filter(|record| record.network == network);
        crate::group_write_payment::effective_price_wei(matching, self.effective_min_price())
    }

    /// The minimum price in the unit of `payment` (wei for EVM, atoms for Lotus burn).
    pub fn min_price_for(&self, payment: &VerifiedGroupWritePayment) -> u128 {
        match payment {
            VerifiedGroupWritePayment::Evm(_) => self.policy.min_price_wei,
            VerifiedGroupWritePayment::Lotus(_) => self
                .lotus
                .as_ref()
                .map_or(0, |lotus| u128::from(lotus.policy.min_burn_atoms)),
        }
    }

    /// The policy of a group whose creator price record is `creator`, as
    /// `GET /groups/:group_id/write-policy` reports it.
    pub fn body(&self, creator: Option<&GroupWritePrice>) -> GroupWritePolicyBody {
        let network = self.effective_network();
        let matching_creator = creator.filter(|record| record.network == network);
        let min_price = self.effective_min_price();
        let price = crate::group_write_payment::effective_price_wei(matching_creator, min_price);
        let relay_stamp = self.lotus.as_ref().and_then(|lotus| {
            lotus
                .policy
                .relay_stamp
                .as_ref()
                .map(|stamp| LotusRelayStampPolicyBody {
                    host_origin: stamp.host_origin.clone(),
                    payee_branch_root: hex::encode(stamp.payee_branch_root),
                    min_stamp_atoms: stamp.min_stamp_atoms,
                })
        });
        GroupWritePolicyBody {
            network: network.to_owned(),
            host_origin: self.policy.host_origin.clone(),
            payee: format!("0x{}", hex::encode(self.policy.payee)),
            price_wei: price.to_string(),
            price_version: matching_creator.map_or(0, |record| record.version),
            min_price_wei: min_price.to_string(),
            price_record: matching_creator.cloned(),
            relay_stamp,
        }
    }

    /// Check `payment` (and optional direct-`PUT` `relay_stamp`) for `envelope` on this relay,
    /// at least the group's price / `min_burn_atoms`.
    pub fn verify(
        &self,
        path_group_id: &str,
        envelope: &GroupMessageEnvelope,
        payment: &GroupWritePaymentWire,
        relay_stamp: Option<&GroupWritePaymentWire>,
        creator: Option<&GroupWritePrice>,
    ) -> Result<VerifiedGroupWritePayment, GroupWriteRefusal> {
        let target = GroupWriteTarget {
            group_id: parse_group_id_hex(path_group_id).map_err(GroupWriteRefusal::Group)?,
            epoch: envelope.epoch,
            signing_digest: envelope
                .signing_digest()
                .map_err(GroupWriteRefusal::Group)?,
        };
        let raw = payment
            .raw_transaction
            .strip_prefix("0x")
            .unwrap_or(&payment.raw_transaction);
        let raw = hex::decode(raw)
            .map_err(|_| GroupWriteRefusal::Payment(GroupPaymentError::Malformed))?;
        if let Some(lotus) = &self.lotus {
            if payment.network == lotus.policy.network {
                let required_burn =
                    u64::try_from(self.effective_price(creator)).unwrap_or(u64::MAX);
                let burn = verify_lotus_group_write_burn(
                    &lotus.policy,
                    required_burn,
                    &target,
                    &payment.network,
                    &raw,
                )
                .map_err(GroupWriteRefusal::Payment)?;
                let verified_stamp = match &lotus.policy.relay_stamp {
                    None => None,
                    Some(stamp_policy) => {
                        let Some(stamp_wire) = relay_stamp else {
                            return Err(GroupWriteRefusal::RelayStampRequired);
                        };
                        let stamp_raw = stamp_wire
                            .raw_transaction
                            .strip_prefix("0x")
                            .unwrap_or(&stamp_wire.raw_transaction);
                        let stamp_raw = hex::decode(stamp_raw).map_err(|_| {
                            GroupWriteRefusal::RelayStampInvalid(GroupPaymentError::Malformed)
                        })?;
                        let verified = verify_lotus_group_relay_stamp(
                            &lotus.policy,
                            stamp_policy,
                            &target,
                            &stamp_wire.network,
                            &stamp_raw,
                        )
                        .map_err(GroupWriteRefusal::RelayStampInvalid)?;
                        Some(verified)
                    }
                };
                return Ok(VerifiedGroupWritePayment::Lotus(VerifiedLotusGroupWrite {
                    burn,
                    relay_stamp: verified_stamp,
                }));
            }
        }
        if let Some(expected_lotus) = &self.lotus_exclusive_network {
            if &payment.network == expected_lotus {
                return Err(GroupWriteRefusal::CheckUnavailable(
                    "Lotus group write burn runtime is not configured".into(),
                ));
            }
            return Err(GroupWriteRefusal::Payment(
                GroupPaymentError::WrongNetwork {
                    expected: expected_lotus.clone(),
                    actual: payment.network.clone(),
                },
            ));
        }
        let evm_creator = creator.filter(|record| record.network == self.policy.network);
        verify_group_write_payment(
            &self.policy,
            self.policy.price_wei(evm_creator),
            &target,
            &payment.network,
            &raw,
        )
        .map(VerifiedGroupWritePayment::Evm)
        .map_err(GroupWriteRefusal::Payment)
    }

    /// Verify a mirrored Lotus group write burn fetched from a peer relay.
    ///
    /// Checks ONLY the relay-agnostic protocol-level burn commitment against this relay's
    /// `min_burn_atoms` floor. Never requires a direct-`PUT` relay admission stamp, even when
    /// this relay enforces one on direct `PUT` submissions.
    pub fn verify_mirrored_lotus_burn(
        &self,
        path_group_id: &str,
        envelope: &GroupMessageEnvelope,
        payment: &GroupWritePaymentWire,
    ) -> Result<VerifiedLotusGroupBurn, GroupWriteRefusal> {
        let Some(lotus) = &self.lotus else {
            return Err(GroupWriteRefusal::CheckUnavailable(
                "Lotus group write burn runtime is not configured".into(),
            ));
        };
        let target = GroupWriteTarget {
            group_id: parse_group_id_hex(path_group_id).map_err(GroupWriteRefusal::Group)?,
            epoch: envelope.epoch,
            signing_digest: envelope
                .signing_digest()
                .map_err(GroupWriteRefusal::Group)?,
        };
        let raw = payment
            .raw_transaction
            .strip_prefix("0x")
            .unwrap_or(&payment.raw_transaction);
        let raw = hex::decode(raw)
            .map_err(|_| GroupWriteRefusal::Payment(GroupPaymentError::Malformed))?;
        verify_lotus_group_write_burn(
            &lotus.policy,
            lotus.policy.min_burn_atoms,
            &target,
            &payment.network,
            &raw,
        )
        .map_err(GroupWriteRefusal::Payment)
    }

    /// What the store records of a verified payment, in the write's acceptance transaction.
    pub fn fact(&self, payment: &VerifiedGroupWritePayment) -> GroupWritePaymentFact {
        match payment {
            VerifiedGroupWritePayment::Evm(payment) => GroupWritePaymentFact {
                network: self.policy.network.clone(),
                tx_hash: payment.tx_hash.0,
                payer: payment.sender.0,
                payee: payment.payee,
                value_wei: payment.value_wei,
                nonce: payment.nonce,
            },
            VerifiedGroupWritePayment::Lotus(payment) => GroupWritePaymentFact {
                network: payment.burn.network.clone(),
                tx_hash: payment.burn.txid.0,
                payer: payment.burn.dedup_payer.0,
                payee: [0u8; 20],
                value_wei: u128::from(payment.burn.burn_atoms),
                nonce: payment.burn.dedup_nonce,
            },
        }
    }

    /// Ask the node whether `payment` can land, before the write is accepted: its nonce is in
    /// `[pending, pending + PAYMENT_NONCE_WINDOW]` and the payer's balance covers its value and
    /// most gas cost. A payment the node already holds (an earlier attempt's copy) passes.
    /// Without an answer the write is deferred retryably: the relay never accepts a write it
    /// could not check. This check keeps no state; the store admits at most one accepted write
    /// per (network, payer, nonce) (`G_pnonce`), in the accept transaction.
    ///
    /// What this cannot rule out: an accepted payment that never lands because the payer gets
    /// another transaction included at its nonce. With one write per nonce, each such write
    /// still costs the payer one landed transaction at that nonce, and at most
    /// `PAYMENT_NONCE_WINDOW + 1` (64) of a payer's writes can be outstanding unlanded.
    pub async fn check_funded(
        &self,
        payment: &VerifiedGroupWritePayment,
    ) -> Result<(), GroupWriteRefusal> {
        let payment = match payment {
            VerifiedGroupWritePayment::Evm(evm) => {
                if let Some(expected_lotus) = &self.lotus_exclusive_network {
                    return Err(GroupWriteRefusal::Payment(
                        GroupPaymentError::WrongNetwork {
                            expected: expected_lotus.clone(),
                            actual: self.policy.network.clone(),
                        },
                    ));
                }
                evm
            }
            VerifiedGroupWritePayment::Lotus(lotus_write) => {
                use crate::chains::bitcoin::ChronikBroadcastOutcome;
                let Some(lotus) = &self.lotus else {
                    return Err(GroupWriteRefusal::CheckUnavailable(
                        "Lotus group payments are not configured".into(),
                    ));
                };
                if !lotus.adapter.chronik_upstreams().has_verified() {
                    return Err(GroupWriteRefusal::CheckUnavailable(
                        "no verified Lotus Chronik upstream is available".into(),
                    ));
                }
                let mut txs: Vec<([u8; 32], &[u8])> =
                    vec![(lotus_write.burn.txid.0, &lotus_write.burn.raw_transaction)];
                if let Some(stamp) = &lotus_write.relay_stamp {
                    txs.push((stamp.txid.0, &stamp.raw_transaction));
                }
                for (txid, raw) in txs {
                    match tokio::time::timeout(
                        NODE_TIMEOUT,
                        lotus.adapter.chronik_broadcast_tx(raw, txid),
                    )
                    .await
                    {
                        Ok(
                            ChronikBroadcastOutcome::Accepted { .. }
                            | ChronikBroadcastOutcome::AlreadyKnown,
                        ) => {}
                        Ok(ChronikBroadcastOutcome::Refused {
                            is_conflict: true, ..
                        }) => return Err(GroupWriteRefusal::StaleNonce),
                        Ok(ChronikBroadcastOutcome::Refused {
                            is_conflict: false, ..
                        }) => return Err(GroupWriteRefusal::NotReady("payment_refused")),
                        Ok(ChronikBroadcastOutcome::Unavailable(error)) => {
                            return Err(GroupWriteRefusal::CheckUnavailable(error))
                        }
                        Err(_) => {
                            return Err(GroupWriteRefusal::CheckUnavailable(
                                "no answer from Chronik in time".into(),
                            ))
                        }
                    }
                }
                return Ok(());
            }
        };
        let chain = match &self.node {
            PaymentNode::Fixture => return Ok(()),
            PaymentNode::Missing => {
                return Err(GroupWriteRefusal::CheckUnavailable(
                    "this relay has no upstream for its network".into(),
                ))
            }
            PaymentNode::Upstream(chain) => chain,
        };
        let Some(transport) = chain.transport() else {
            return Err(GroupWriteRefusal::CheckUnavailable(
                "no upstream of the relay network has proved its identity yet".into(),
            ));
        };
        let client = crate::evm_rpc::EvmHttpClient::with_transport(transport);
        let read = async {
            use crate::evm_rpc::BlockTag;
            let (nonce, balance) = futures::future::join(
                client.get_transaction_count(payment.sender, BlockTag::Pending),
                client.get_balance(payment.sender, BlockTag::Latest),
            )
            .await;
            let account = PayerAccount {
                pending_nonce: nonce?,
                balance_wei: balance?,
            };
            let held = if payment.nonce < account.pending_nonce {
                client
                    .get_transaction_by_hash(payment.tx_hash)
                    .await?
                    .is_some()
            } else {
                false
            };
            Ok::<_, crate::evm_rpc::EvmRpcError>((account, held))
        };
        match tokio::time::timeout(NODE_TIMEOUT, read).await {
            Ok(Ok((account, held))) => match judge_funding(payment, &account, held) {
                None => Ok(()),
                Some(FundingProblem::StaleNonce) => Err(GroupWriteRefusal::StaleNonce),
                Some(problem) => Err(GroupWriteRefusal::NotReady(problem.reason())),
            },
            Ok(Err(error)) => Err(GroupWriteRefusal::CheckUnavailable(error.to_string())),
            Err(_) => Err(GroupWriteRefusal::CheckUnavailable(
                "no answer from the node in time".into(),
            )),
        }
    }

    /// Hand a committed write's payment to the node once. Logged, never retried here. The
    /// writer's wallet broadcasts the same bytes once the relay holds the write, so a failure
    /// here only delays the payment. A retry of the write is answered with its receipt and hands
    /// nothing over.
    pub async fn broadcast(&self, group_id: &str, payment: &VerifiedGroupWritePayment) {
        let payment = match payment {
            VerifiedGroupWritePayment::Evm(evm) => {
                if self.lotus_exclusive_network.is_some() {
                    return;
                }
                evm
            }
            VerifiedGroupWritePayment::Lotus(lotus_write) => {
                use crate::chains::bitcoin::ChronikBroadcastOutcome;
                let Some(lotus) = &self.lotus else {
                    return;
                };
                let mut txs: Vec<(&str, [u8; 32], &[u8])> = vec![(
                    "burn",
                    lotus_write.burn.txid.0,
                    &lotus_write.burn.raw_transaction,
                )];
                if let Some(stamp) = &lotus_write.relay_stamp {
                    txs.push(("relay_stamp", stamp.txid.0, &stamp.raw_transaction));
                }
                for (kind, txid, raw) in txs {
                    let tx_hash = hex::encode(txid);
                    match tokio::time::timeout(
                        NODE_TIMEOUT,
                        lotus.adapter.chronik_broadcast_tx(raw, txid),
                    )
                    .await
                    {
                        Ok(ChronikBroadcastOutcome::Accepted { .. }) => tracing::event!(
                            tracing::Level::DEBUG,
                            group_id,
                            kind,
                            tx_hash = %tx_hash,
                            "Lotus group write transaction broadcast"
                        ),
                        Ok(ChronikBroadcastOutcome::AlreadyKnown) => tracing::event!(
                            tracing::Level::DEBUG,
                            group_id,
                            kind,
                            tx_hash = %tx_hash,
                            "Lotus group write transaction already held by Chronik"
                        ),
                        Ok(ChronikBroadcastOutcome::Refused { reason, .. }) => tracing::event!(
                            tracing::Level::WARN,
                            group_id,
                            kind,
                            tx_hash = %tx_hash,
                            reason = %reason,
                            "Lotus group write transaction refused by Chronik; the write is stored"
                        ),
                        Ok(ChronikBroadcastOutcome::Unavailable(reason)) => tracing::event!(
                            tracing::Level::WARN,
                            group_id,
                            kind,
                            tx_hash = %tx_hash,
                            reason = %reason,
                            "Lotus group write transaction not broadcast by the relay; the write is stored"
                        ),
                        Err(_) => tracing::event!(
                            tracing::Level::WARN,
                            group_id,
                            kind,
                            tx_hash = %tx_hash,
                            "Lotus group write transaction: no answer from Chronik in time"
                        ),
                    }
                }
                return;
            }
        };
        let tx_hash = hex::encode(payment.tx_hash.0);
        let transport = match &self.node {
            PaymentNode::Upstream(chain) => chain.transport(),
            PaymentNode::Missing | PaymentNode::Fixture => None,
        };
        let Some(transport) = transport else {
            tracing::event!(
                tracing::Level::WARN,
                group_id,
                tx_hash = %tx_hash,
                "Group write payment not broadcast by the relay: no proven upstream of its \
                 network. The writer's wallet broadcasts it"
            );
            return;
        };
        let client = crate::evm_rpc::EvmHttpClient::with_transport(transport);
        match tokio::time::timeout(
            NODE_TIMEOUT,
            client.send_raw_transaction(&payment.raw_transaction),
        )
        .await
        {
            Ok(Ok(_)) => tracing::event!(
                tracing::Level::DEBUG,
                group_id,
                tx_hash = %tx_hash,
                "Group write payment broadcast"
            ),
            Ok(Err(error)) if error.says_tx_already_held() => tracing::event!(
                tracing::Level::DEBUG,
                group_id,
                tx_hash = %tx_hash,
                "Group write payment already held by the node"
            ),
            Ok(Err(error)) => tracing::event!(
                tracing::Level::WARN,
                group_id,
                tx_hash = %tx_hash,
                error = %error,
                "Group write payment not broadcast by the relay; the write is stored and the \
                 writer's wallet broadcasts it"
            ),
            Err(_) => tracing::event!(
                tracing::Level::WARN,
                group_id,
                tx_hash = %tx_hash,
                "Group write payment: no answer from the node in time; the write is stored and \
                 the writer's wallet broadcasts it"
            ),
        }
    }
}

/// Why a write was refused before anything was stored.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GroupWriteRefusal {
    /// The envelope itself is invalid.
    Group(GroupError),
    /// The payment does not pay for this write.
    Payment(GroupPaymentError),
    /// This relay requires an optional direct-`PUT` admission stamp, and none was attached.
    RelayStampRequired,
    /// The optional direct-`PUT` admission stamp is invalid.
    RelayStampInvalid(GroupPaymentError),
    /// The payment pays for this write but its nonce is already used (`402
    /// group_payment_unfunded`, reason `stale_nonce`): it can never land.
    StaleNonce,
    /// The payment pays for this write but the node does not show that it can land yet (`503
    /// group_payment_not_ready`, retryable): `nonce_gap` or `insufficient_balance`. Both may be
    /// the node lagging, a predecessor not yet broadcast, or a deposit not yet seen.
    NotReady(&'static str),
    /// The node could not be asked (`503`, retryable): nothing was stored.
    CheckUnavailable(String),
}

/// What the node says about a paying account.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PayerAccount {
    /// `eth_getTransactionCount(pending)`. On Monad that counts included transactions only.
    pub(crate) pending_nonce: u64,
    /// `eth_getBalance(latest)`.
    pub(crate) balance_wei: u128,
}

/// How far above the payer's pending nonce a payment may sit. A writer's wallet signs the
/// payment inside a transaction set and shuffles it among the set's self-sends (change, split,
/// consolidation) on the same account, in random order, so the payment can follow up to that
/// many of them; they are broadcast by the wallet, in nonce order, only after the relay holds
/// the write. The EVM wallet allows at most 63 self-sends in one set (`maxChangeOutputs <= 63`,
/// checked in `packages/wallet/evm-transaction-set.ts`). A payment further ahead (for example on
/// a stacked successor whose predecessor set has not landed) is `nonce_gap`, which is
/// retryable: it is accepted once the predecessors reach the node.
pub(crate) const PAYMENT_NONCE_WINDOW: u64 = 63;

/// Why the node does not show that a payment can land.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FundingProblem {
    /// Its nonce is below the payer's pending one and the node does not hold it: it can never
    /// land. Definitive.
    StaleNonce,
    /// Its nonce is more than `PAYMENT_NONCE_WINDOW` above the pending one. Retryable.
    NonceGap,
    /// The payer's balance is below its value plus its most gas cost. Retryable.
    InsufficientBalance,
}

impl FundingProblem {
    pub(crate) fn reason(self) -> &'static str {
        match self {
            Self::StaleNonce => "stale_nonce",
            Self::NonceGap => "nonce_gap",
            Self::InsufficientBalance => "insufficient_balance",
        }
    }
}

/// Why `payment` cannot be shown to land, given the payer's account and whether the node already
/// holds the payment itself. `None` when it can: its nonce is in `[pending, pending + window]`
/// and the balance covers its value and gas.
pub(crate) fn judge_funding(
    payment: &VerifiedGroupPayment,
    account: &PayerAccount,
    held: bool,
) -> Option<FundingProblem> {
    if held {
        return None;
    }
    if payment.nonce < account.pending_nonce {
        return Some(FundingProblem::StaleNonce);
    }
    if payment.nonce - account.pending_nonce > PAYMENT_NONCE_WINDOW {
        return Some(FundingProblem::NonceGap);
    }
    let owed = payment.value_wei.saturating_add(payment.max_gas_cost_wei);
    (owed > account.balance_wei).then_some(FundingProblem::InsufficientBalance)
}
