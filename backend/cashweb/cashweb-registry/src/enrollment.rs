//! Paid account enrollment via Lotus v7 `IS_BURN` transactions.
//!
//! When `[registry.lotus_payment].min_enrollment_burn_atoms > 0`, enrolling a brand-new account
//! (via `PUT /api/v1/directory/:network/:subject/head` or `PUT /api/v1/metadata/:addr`) requires
//! a signed Lotus v7 transaction supplied in the [`ENROLLMENT_TX_HEADER`] (`x-lotus-enrollment-tx`)
//! HTTP header carrying a native `IS_BURN` output (`flags == 0x02`, `paths == []`,
//! `branches == [commitment]`) burning at least `min_enrollment_burn_atoms` atoms, where:
//!
//! ```text
//! commitment = BLAKE3("frank/lotus-account-enrollment/v1\0" || network || "\0" || subject_pubkey_33b)
//! ```
//!
//! Once an account is enrolled (has a directory entry, an existing profile, or a durable
//! enrollment record), all subsequent profile updates, directory head updates, and username/handle
//! claims are free. Each burn transaction ID is durably replay-protected in `Db` (`eb/<txid>`)
//! so one burn cannot enroll two accounts.

use std::time::Duration;

use axum::{
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};

use crate::{
    chains::{bitcoin::ChronikBroadcastOutcome, RelayChains},
    lotus::{account_enrollment_burn_commitment, decode_lotus_tx_for_network},
    registry::Registry,
};

/// HTTP request header carrying the hex-encoded signed Lotus v7 enrollment burn transaction
/// (optional `0x` prefix).
pub const ENROLLMENT_TX_HEADER: &str = "x-lotus-enrollment-tx";

/// Timeout waiting on Chronik to accept and broadcast an enrollment burn transaction.
const ENROLLMENT_BROADCAST_TIMEOUT: Duration = Duration::from_secs(5);

/// Replay-protection status of an enrollment burn transaction ID in `Db`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnrollmentTxReplayStatus {
    /// This `txid` has never been recorded for enrollment.
    Unused,
    /// This `txid` was already recorded for the exact same enrolling account (idempotent retry).
    SameSubject,
    /// This `txid` was already consumed to enroll a different account.
    UsedByOther,
}

/// Static verification result for a Lotus v7 enrollment burn transaction.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedEnrollmentBurn {
    /// Wire-order BLAKE3 `TxID`.
    pub txid: [u8; 32],
    /// Total atoms permanently burned to `account_enrollment_burn_commitment(network, subject)`.
    pub burn_atoms: u64,
}

/// Failure modes when checking or admitting a paid account enrollment burn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnrollmentError {
    /// No `x-lotus-enrollment-tx` header was supplied.
    PaymentRequired {
        /// Canonical Lotus network identifier.
        network: &'static str,
        /// Minimum burn required in Lotus atoms.
        min_enrollment_burn_atoms: u64,
        /// Expected 32-byte burn commitment for this account.
        commitment: [u8; 32],
    },
    /// Header value was not valid hex or did not decode as a valid non-coinbase Lotus v7 tx.
    Malformed {
        /// Canonical Lotus network identifier.
        network: &'static str,
        /// Minimum burn required in Lotus atoms.
        min_enrollment_burn_atoms: u64,
        /// Diagnostic detail.
        detail: String,
    },
    /// Transaction did not carry a native `IS_BURN` output committing to this account.
    CommitmentMismatch {
        /// Canonical Lotus network identifier.
        network: &'static str,
        /// Minimum burn required in Lotus atoms.
        min_enrollment_burn_atoms: u64,
        /// Expected 32-byte burn commitment for this account.
        commitment: [u8; 32],
    },
    /// Transaction burned fewer atoms than `min_enrollment_burn_atoms`.
    Underpaid {
        /// Canonical Lotus network identifier.
        network: &'static str,
        /// Minimum burn required in Lotus atoms.
        min_enrollment_burn_atoms: u64,
        /// Actual atoms burned to the enrollment commitment.
        actual_burn_atoms: u64,
        /// Expected 32-byte burn commitment for this account.
        commitment: [u8; 32],
    },
    /// Burn transaction ID was already consumed to enroll a different account.
    AlreadyUsed {
        /// Canonical Lotus network identifier.
        network: &'static str,
        /// Minimum burn required in Lotus atoms.
        min_enrollment_burn_atoms: u64,
    },
    /// Chronik definitively refused the burn transaction (invalid inputs or mempool conflict).
    Refused {
        /// Canonical Lotus network identifier.
        network: &'static str,
        /// Minimum burn required in Lotus atoms.
        min_enrollment_burn_atoms: u64,
        /// Chronik refusal detail.
        detail: String,
    },
    /// Chronik or the local store was temporarily unavailable.
    Unavailable(String),
}

impl IntoResponse for EnrollmentError {
    fn into_response(self) -> Response {
        let (status, body) = match self {
            Self::PaymentRequired {
                network,
                min_enrollment_burn_atoms,
                commitment,
            } => (
                StatusCode::PAYMENT_REQUIRED,
                serde_json::json!({
                    "error": "enrollment_payment_required",
                    "message": "Account enrollment requires a Lotus burn transaction",
                    "min_enrollment_burn_atoms": min_enrollment_burn_atoms,
                    "network": network,
                    "header": ENROLLMENT_TX_HEADER,
                    "commitment": hex::encode(commitment),
                }),
            ),
            Self::Malformed {
                network,
                min_enrollment_burn_atoms,
                detail,
            } => (
                StatusCode::BAD_REQUEST,
                serde_json::json!({
                    "error": "enrollment_burn_malformed",
                    "message": detail,
                    "min_enrollment_burn_atoms": min_enrollment_burn_atoms,
                    "network": network,
                    "header": ENROLLMENT_TX_HEADER,
                }),
            ),
            Self::CommitmentMismatch {
                network,
                min_enrollment_burn_atoms,
                commitment,
            } => (
                StatusCode::PAYMENT_REQUIRED,
                serde_json::json!({
                    "error": "enrollment_burn_commitment_mismatch",
                    "message": "Enrollment burn transaction does not commit to this account",
                    "min_enrollment_burn_atoms": min_enrollment_burn_atoms,
                    "network": network,
                    "header": ENROLLMENT_TX_HEADER,
                    "commitment": hex::encode(commitment),
                }),
            ),
            Self::Underpaid {
                network,
                min_enrollment_burn_atoms,
                actual_burn_atoms,
                commitment,
            } => (
                StatusCode::PAYMENT_REQUIRED,
                serde_json::json!({
                    "error": "enrollment_burn_underpaid",
                    "message": "Enrollment burn amount is below the required minimum",
                    "min_enrollment_burn_atoms": min_enrollment_burn_atoms,
                    "actual_burn_atoms": actual_burn_atoms,
                    "network": network,
                    "header": ENROLLMENT_TX_HEADER,
                    "commitment": hex::encode(commitment),
                }),
            ),
            Self::AlreadyUsed {
                network,
                min_enrollment_burn_atoms,
            } => (
                StatusCode::CONFLICT,
                serde_json::json!({
                    "error": "enrollment_burn_already_used",
                    "message": "Enrollment burn transaction was already used for another account",
                    "min_enrollment_burn_atoms": min_enrollment_burn_atoms,
                    "network": network,
                    "header": ENROLLMENT_TX_HEADER,
                }),
            ),
            Self::Refused {
                network,
                min_enrollment_burn_atoms,
                detail,
            } => (
                StatusCode::PAYMENT_REQUIRED,
                serde_json::json!({
                    "error": "enrollment_burn_refused",
                    "message": detail,
                    "min_enrollment_burn_atoms": min_enrollment_burn_atoms,
                    "network": network,
                    "header": ENROLLMENT_TX_HEADER,
                }),
            ),
            Self::Unavailable(detail) => (
                StatusCode::SERVICE_UNAVAILABLE,
                serde_json::json!({
                    "error": "enrollment_verification_unavailable",
                    "message": detail,
                }),
            ),
        };
        (status, [(header::CACHE_CONTROL, "no-store")], Json(body)).into_response()
    }
}

/// Pure static verification of a Lotus v7 enrollment burn transaction for `subject_pubkey`.
pub fn verify_enrollment_burn_tx(
    network: &'static str,
    min_enrollment_burn_atoms: u64,
    subject_pubkey: &[u8; 33],
    raw_tx: &[u8],
) -> Result<VerifiedEnrollmentBurn, EnrollmentError> {
    let commitment = account_enrollment_burn_commitment(network, subject_pubkey);
    let decoded =
        decode_lotus_tx_for_network(raw_tx, network).map_err(|err| EnrollmentError::Malformed {
            network,
            min_enrollment_burn_atoms,
            detail: err.to_string(),
        })?;
    if decoded.is_coinbase() {
        return Err(EnrollmentError::Malformed {
            network,
            min_enrollment_burn_atoms,
            detail: "coinbase transaction cannot be used for enrollment".to_owned(),
        });
    }
    let burn_atoms = match decoded.burn_commitment_value(&commitment) {
        Ok(Some(atoms)) => atoms,
        Ok(None) => {
            return Err(EnrollmentError::CommitmentMismatch {
                network,
                min_enrollment_burn_atoms,
                commitment,
            });
        }
        Err(err) => {
            return Err(EnrollmentError::Malformed {
                network,
                min_enrollment_burn_atoms,
                detail: err.to_string(),
            });
        }
    };
    if burn_atoms < min_enrollment_burn_atoms {
        return Err(EnrollmentError::Underpaid {
            network,
            min_enrollment_burn_atoms,
            actual_burn_atoms: burn_atoms,
            commitment,
        });
    }
    Ok(VerifiedEnrollmentBurn {
        txid: decoded.txid,
        burn_atoms,
    })
}

/// Enforce paid account enrollment for a brand-new `subject_pubkey` when
/// `[registry.lotus_payment].min_enrollment_burn_atoms > 0`.
///
/// Callers should skip this check when the account already has a published directory entry or
/// an existing profile. This function additionally checks the durable `en/<subject_pubkey>`
/// enrollment receipt so an account that already paid on one endpoint (e.g. `/metadata/:addr`)
/// can complete setup on the other (`/directory/.../head`) for free.
pub(crate) async fn admit_account_enrollment(
    chains: &RelayChains,
    registry: &Registry,
    headers: &HeaderMap,
    subject_pubkey: &[u8; 33],
) -> Result<(), EnrollmentError> {
    let Some(policy) = chains.lotus_payment() else {
        return Ok(());
    };
    if policy.min_enrollment_burn_atoms == 0 {
        return Ok(());
    }
    let already_enrolled = registry
        .has_enrollment_record(subject_pubkey)
        .map_err(|err| EnrollmentError::Unavailable(err.to_string()))?;
    if already_enrolled {
        return Ok(());
    }

    let network = policy.network;
    let min_atoms = policy.min_enrollment_burn_atoms;
    let commitment = account_enrollment_burn_commitment(network, subject_pubkey);

    let raw_hex = headers
        .get(ENROLLMENT_TX_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or(EnrollmentError::PaymentRequired {
            network,
            min_enrollment_burn_atoms: min_atoms,
            commitment,
        })?;
    let clean_hex = raw_hex.strip_prefix("0x").unwrap_or(raw_hex);
    let raw_tx = hex::decode(clean_hex).map_err(|_| EnrollmentError::Malformed {
        network,
        min_enrollment_burn_atoms: min_atoms,
        detail: "x-lotus-enrollment-tx must be valid hex".to_owned(),
    })?;

    let verified = verify_enrollment_burn_tx(network, min_atoms, subject_pubkey, &raw_tx)?;

    match registry
        .check_enrollment_burn_txid(&verified.txid, subject_pubkey)
        .map_err(|err| EnrollmentError::Unavailable(err.to_string()))?
    {
        EnrollmentTxReplayStatus::SameSubject => return Ok(()),
        EnrollmentTxReplayStatus::UsedByOther => {
            return Err(EnrollmentError::AlreadyUsed {
                network,
                min_enrollment_burn_atoms: min_atoms,
            });
        }
        EnrollmentTxReplayStatus::Unused => {}
    }

    let Some((_, adapter)) = chains.lotus_payment_adapter() else {
        return Err(EnrollmentError::Unavailable(
            "lotus payment Chronik upstream is not configured".to_owned(),
        ));
    };

    let outcome = match tokio::time::timeout(
        ENROLLMENT_BROADCAST_TIMEOUT,
        adapter.chronik_broadcast_tx(&raw_tx, verified.txid),
    )
    .await
    {
        Ok(outcome) => outcome,
        Err(_) => ChronikBroadcastOutcome::Unavailable("no answer from Chronik in time".to_owned()),
    };

    match outcome {
        ChronikBroadcastOutcome::Accepted { .. } | ChronikBroadcastOutcome::AlreadyKnown => {}
        ChronikBroadcastOutcome::Refused { reason, .. } => {
            return Err(EnrollmentError::Refused {
                network,
                min_enrollment_burn_atoms: min_atoms,
                detail: reason,
            });
        }
        ChronikBroadcastOutcome::Unavailable(reason) => {
            return Err(EnrollmentError::Unavailable(reason));
        }
    }

    let claimed = registry
        .record_enrollment_burn(&verified.txid, subject_pubkey)
        .map_err(|err| EnrollmentError::Unavailable(err.to_string()))?;
    if !claimed {
        return Err(EnrollmentError::AlreadyUsed {
            network,
            min_enrollment_burn_atoms: min_atoms,
        });
    }
    Ok(())
}
