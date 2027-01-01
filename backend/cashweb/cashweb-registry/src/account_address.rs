//! Dual-address parsing and Lotus v2 keyhash/address derivation helpers.
//!
//! Every account in `cashweb-registry` is anchored to a 33-byte compressed secp256k1 public key
//! `P`, from which both:
//! - a 20-byte EVM address (`0x…`, Keccak256 of uncompressed `P`, last 20 bytes), and
//! - a 32-byte Lotus v2 Type-1 keyhash (`lotus_core::hash::keyhash(&P[1..33])`, encoded as
//!   `xpi1p…` on mainnet, `txpi1p…` on testnet, or `rxpi1p…` on regtest)
//!
//! are deterministically derived.

use bitcoinsuite_core::Net;
use bitcoinsuite_error::ErrorMeta;
use lotus_core::address::{Address as LotusV2Address, AddressError, AddressType, Network};
use thiserror::Error;

use crate::evm_rpc::Address as EvmAddress;

/// A parsed account address accepted by dual-address relay routes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParsedAccountAddress {
    /// Legacy `0x`-prefixed 20-byte EVM address.
    Evm(EvmAddress),
    /// Lotus v2 Type-1 (`AddressType::KeyHash`) address (`xpi1p…`, `txpi1p…`, `rxpi1p…`).
    LotusKeyhash {
        /// Lotus network derived from the address HRP.
        network: Network,
        /// 32-byte BLAKE3 keyhash of the account's x-only secp256k1 public key.
        keyhash: [u8; 32],
        /// Canonical lowercase encoded Lotus address string.
        raw: String,
    },
    /// Validated 33-byte compressed secp256k1 public key (66-char hex starting with `02` or `03`).
    Pubkey([u8; 33]),
}

impl ParsedAccountAddress {
    /// Return the 33-byte compressed secp256k1 public key if this address was parsed as [`Self::Pubkey`].
    pub fn as_pubkey(&self) -> Option<&[u8; 33]> {
        match self {
            Self::Pubkey(pubkey) => Some(pubkey),
            Self::Evm(_) | Self::LotusKeyhash { .. } => None,
        }
    }
}

/// Errors parsing or deriving a dual-format account address.
#[derive(Debug, Error, ErrorMeta, Clone, PartialEq, Eq)]
pub enum AccountAddressError {
    /// Input was neither a valid `0x`-prefixed 20-byte EVM address nor a valid Lotus v2 address.
    #[invalid_client_input()]
    #[error("Invalid account address {0:?}")]
    InvalidFormat(String),

    /// Input decoded as a valid Lotus v2 address, but not a Type-1 keyhash address (`…1p…`).
    #[invalid_client_input()]
    #[error(
        "Unsupported Lotus address type {0:?}: account routes require a Type-1 keyhash address"
    )]
    UnsupportedLotusAddressType(AddressType),

    /// Input decoded as a valid Lotus v2 keyhash address, but for a different Lotus network.
    #[invalid_client_input()]
    #[error("Wrong Lotus network: expected {expected:?}, got {actual:?}")]
    WrongLotusNetwork {
        /// Expected Lotus network for this relay.
        expected: Network,
        /// Network decoded from the supplied address.
        actual: Network,
    },

    /// Public key was not a 33-byte compressed secp256k1 key.
    #[invalid_client_input()]
    #[error("Invalid compressed secp256k1 public key length: expected 33, got {0}")]
    InvalidPubkeyLength(usize),

    /// Public key did not start with compressed parity byte `0x02` or `0x03`.
    #[invalid_client_input()]
    #[error("Invalid compressed secp256k1 public key prefix byte: 0x{0:02x}")]
    InvalidPubkeyPrefix(u8),
}

/// Map a canonical chain identifier (`"lotus-mainnet"`, `"lotus-testnet"`, `"lotus-regtest"`)
/// to its [`lotus_core::address::Network`]. Returns `None` for non-Lotus chain IDs.
pub fn lotus_network_from_chain_id(chain_id: &str) -> Option<Network> {
    match chain_id {
        "lotus-mainnet" => Some(Network::Mainnet),
        "lotus-testnet" => Some(Network::Testnet),
        "lotus-regtest" => Some(Network::Regtest),
        _ => None,
    }
}

/// Determine the Lotus [`Network`] to use when encoding a user's `lotus_address` for responses
/// (e.g. username lookup), given the directory's canonical network ID and the registry's [`Net`].
pub fn lotus_network_for_encoding(network_id: &str, registry_net: Net) -> Network {
    if let Some(network) = lotus_network_from_chain_id(network_id) {
        return network;
    }
    let lower = network_id.to_ascii_lowercase();
    if lower.contains("testnet") {
        Network::Testnet
    } else if lower.contains("regtest") || lower.contains("devnet") || lower.contains("local") {
        Network::Regtest
    } else if lower.contains("mainnet") {
        Network::Mainnet
    } else {
        match registry_net {
            Net::Mainnet => Network::Mainnet,
            Net::Regtest => Network::Regtest,
        }
    }
}

/// Parse a 66-char hex string representing a validated 33-byte compressed secp256k1 public key
/// (`02...` or `03...`).
pub fn parse_compressed_pubkey_hex(raw: &str) -> Option<[u8; 33]> {
    if raw.len() != 66 || !(raw.starts_with("02") || raw.starts_with("03")) {
        return None;
    }
    let mut bytes = [0u8; 33];
    hex::decode_to_slice(raw, &mut bytes).ok()?;
    secp256k1_abc::PublicKey::from_slice(&bytes).ok()?;
    Some(bytes)
}

/// Deterministically derive the legacy 20-byte EVM partition [`EvmAddress`] from a 33-byte
/// compressed secp256k1 public key (Keccak-256 of the uncompressed 64-byte point, last 20 bytes),
/// delegating to [`crate::evm_stamp_stealth::recipient_address_from_public_key`].
pub fn evm_address_from_compressed_pubkey(
    pubkey: &[u8; 33],
) -> Result<EvmAddress, AccountAddressError> {
    crate::evm_stamp_stealth::recipient_address_from_public_key(pubkey)
        .map_err(|_| AccountAddressError::InvalidFormat(hex::encode(pubkey)))
}

/// Parse an account address accepting:
/// - a `0x`-prefixed 20-byte EVM address,
/// - a 66-char hex compressed secp256k1 public key (`02…` or `03…`, validated on curve), or
/// - a Lotus v2 Type-1 (`AddressType::KeyHash`) address (`xpi1p…`, `txpi1p…`, `rxpi1p…`).
///
/// Rejects non-keyhash Lotus v2 addresses (such as Type-0 branch-root `…1q…` addresses).
pub fn parse_account_address(raw: &str) -> Result<ParsedAccountAddress, AccountAddressError> {
    if let Ok(evm) = EvmAddress::from_hex(raw) {
        return Ok(ParsedAccountAddress::Evm(evm));
    }
    if let Some(pubkey) = parse_compressed_pubkey_hex(raw) {
        return Ok(ParsedAccountAddress::Pubkey(pubkey));
    }
    match LotusV2Address::decode(raw) {
        Ok(addr) => {
            if addr.address_type != AddressType::KeyHash {
                return Err(AccountAddressError::UnsupportedLotusAddressType(
                    addr.address_type,
                ));
            }
            Ok(ParsedAccountAddress::LotusKeyhash {
                network: addr.network,
                keyhash: addr.payload,
                raw: addr.encode(),
            })
        }
        Err(
            AddressError::MixedCase
            | AddressError::UnknownPrefix
            | AddressError::BadLength
            | AddressError::BadCharacter
            | AddressError::BadChecksum
            | AddressError::UnknownVersion
            | AddressError::NonzeroPadding
            | AddressError::WrongNetwork { .. },
        ) => Err(AccountAddressError::InvalidFormat(raw.to_string())),
    }
}

/// Parse an account address and, when `expected_lotus_network` is `Some(net)`, enforce that any
/// Lotus v2 address uses `net`'s HRP.
pub fn parse_account_address_for_network(
    raw: &str,
    expected_lotus_network: Option<Network>,
) -> Result<ParsedAccountAddress, AccountAddressError> {
    let parsed = parse_account_address(raw)?;
    if let (ParsedAccountAddress::LotusKeyhash { network, .. }, Some(expected)) =
        (&parsed, expected_lotus_network)
    {
        if *network != expected {
            return Err(AccountAddressError::WrongLotusNetwork {
                expected,
                actual: *network,
            });
        }
    }
    Ok(parsed)
}

/// Derive the 32-byte Lotus v2 keyhash `lotus_core::hash::keyhash(&P[1..33])` from a 33-byte
/// compressed secp256k1 public key `P`.
pub fn lotus_keyhash_from_compressed_pubkey(
    pubkey: &[u8],
) -> Result<[u8; 32], AccountAddressError> {
    if pubkey.len() != 33 {
        return Err(AccountAddressError::InvalidPubkeyLength(pubkey.len()));
    }
    if !matches!(pubkey[0], 0x02 | 0x03) {
        return Err(AccountAddressError::InvalidPubkeyPrefix(pubkey[0]));
    }
    let xonly: &[u8; 32] = pubkey[1..33]
        .try_into()
        .expect("33-byte compressed pubkey has 32-byte x-only slice");
    Ok(lotus_core::hash::keyhash(xonly))
}

/// Derive the canonical lowercase Lotus v2 Type-1 (`…1p…`) address for a 33-byte compressed
/// secp256k1 public key on `network`.
pub fn lotus_address_from_compressed_pubkey(
    pubkey: &[u8],
    network: Network,
) -> Result<String, AccountAddressError> {
    let keyhash = lotus_keyhash_from_compressed_pubkey(pubkey)?;
    Ok(LotusV2Address::from_keyhash(network, keyhash).encode())
}

#[cfg(test)]
mod tests {
    use super::*;
    use bitcoinsuite_core::ecc::Ecc;
    use bitcoinsuite_ecc_secp256k1::EccSecp256k1;

    fn sample_compressed_pubkey(seed: u8) -> [u8; 33] {
        let ecc = EccSecp256k1::default();
        let seckey = ecc.seckey_from_array([seed; 32]).unwrap();
        ecc.derive_pubkey(&seckey).array()
    }

    #[test]
    fn parses_evm_and_lotus_keyhash_addresses() {
        let evm_hex = "0x1122334455667788990011223344556677889900";
        assert_eq!(
            parse_account_address(evm_hex).unwrap(),
            ParsedAccountAddress::Evm(EvmAddress::from_hex(evm_hex).unwrap())
        );

        let pubkey = sample_compressed_pubkey(7);
        let expected_kh = lotus_keyhash_from_compressed_pubkey(&pubkey).unwrap();

        for (net, prefix) in [
            (Network::Mainnet, "xpi1p"),
            (Network::Testnet, "txpi1p"),
            (Network::Regtest, "rxpi1p"),
        ] {
            let encoded = lotus_address_from_compressed_pubkey(&pubkey, net).unwrap();
            assert!(
                encoded.starts_with(prefix),
                "{encoded} should start with {prefix}"
            );
            assert_eq!(
                parse_account_address(&encoded).unwrap(),
                ParsedAccountAddress::LotusKeyhash {
                    network: net,
                    keyhash: expected_kh,
                    raw: encoded.clone(),
                }
            );
            // All-uppercase Lotus v2 addresses normalize to canonical lowercase.
            assert_eq!(
                parse_account_address(&encoded.to_ascii_uppercase()).unwrap(),
                ParsedAccountAddress::LotusKeyhash {
                    network: net,
                    keyhash: expected_kh,
                    raw: encoded,
                }
            );
        }
    }

    #[test]
    fn rejects_non_keyhash_lotus_address_and_wrong_network() {
        let branch_addr = LotusV2Address::from_branch_root(Network::Testnet, [0x42; 32]).encode();
        assert!(branch_addr.starts_with("txpi1q"));
        assert_eq!(
            parse_account_address(&branch_addr).unwrap_err(),
            AccountAddressError::UnsupportedLotusAddressType(AddressType::BranchRoot)
        );

        let pubkey = sample_compressed_pubkey(9);
        let mainnet_addr = lotus_address_from_compressed_pubkey(&pubkey, Network::Mainnet).unwrap();
        assert_eq!(
            parse_account_address_for_network(&mainnet_addr, Some(Network::Testnet)).unwrap_err(),
            AccountAddressError::WrongLotusNetwork {
                expected: Network::Testnet,
                actual: Network::Mainnet,
            }
        );
        assert!(parse_account_address_for_network(&mainnet_addr, None).is_ok());
    }

    #[test]
    fn rejects_invalid_pubkeys_and_garbage_addresses() {
        assert_eq!(
            lotus_keyhash_from_compressed_pubkey(&[0x02; 32]).unwrap_err(),
            AccountAddressError::InvalidPubkeyLength(32)
        );
        assert_eq!(
            lotus_keyhash_from_compressed_pubkey(&[0x04; 33]).unwrap_err(),
            AccountAddressError::InvalidPubkeyPrefix(0x04)
        );
        assert!(matches!(
            parse_account_address("not-an-address"),
            Err(AccountAddressError::InvalidFormat(_))
        ));
    }

    #[test]
    fn parses_compressed_pubkey_hex_and_derives_evm_partition() {
        let pubkey = sample_compressed_pubkey(13);
        let pubkey_hex = hex::encode(pubkey);
        assert_eq!(pubkey_hex.len(), 66);
        assert!(pubkey_hex.starts_with("02") || pubkey_hex.starts_with("03"));

        // Lowercase and uppercase 66-char compressed pubkey hex both parse to the same 33 bytes.
        assert_eq!(
            parse_account_address(&pubkey_hex).unwrap(),
            ParsedAccountAddress::Pubkey(pubkey)
        );
        assert_eq!(
            parse_account_address(&pubkey_hex.to_ascii_uppercase()).unwrap(),
            ParsedAccountAddress::Pubkey(pubkey)
        );
        // Network filter does not reject pubkeys (they are network-independent).
        assert_eq!(
            parse_account_address_for_network(&pubkey_hex, Some(Network::Mainnet)).unwrap(),
            ParsedAccountAddress::Pubkey(pubkey)
        );

        // Deterministic 20-byte EVM partition matches recipient_address_from_public_key.
        let expected_evm =
            crate::evm_stamp_stealth::recipient_address_from_public_key(&pubkey).unwrap();
        assert_eq!(
            evm_address_from_compressed_pubkey(&pubkey).unwrap(),
            expected_evm
        );

        // Invalid length (64 chars / 68 chars), invalid prefix (04...), invalid hex, and
        // syntactically valid 66-char hex that is NOT on the secp256k1 curve must all fail.
        let invalid_cases = [
            "02".to_string() + &"11".repeat(31), // 64 chars (too short)
            "02".to_string() + &"11".repeat(33), // 68 chars (too long)
            "04".to_string() + &"11".repeat(32), // wrong prefix
            "02".to_string() + &"zz".repeat(32), // non-hex
            "02".to_string() + &"ff".repeat(32), // x >= field prime p (invalid curve point)
        ];
        for bad in invalid_cases {
            assert!(
                matches!(
                    parse_account_address(&bad),
                    Err(AccountAddressError::InvalidFormat(_))
                ),
                "expected InvalidFormat for {bad}"
            );
        }
    }

    #[test]
    fn maps_chain_ids_to_lotus_networks() {
        assert_eq!(
            lotus_network_from_chain_id("lotus-mainnet"),
            Some(Network::Mainnet)
        );
        assert_eq!(
            lotus_network_from_chain_id("lotus-testnet"),
            Some(Network::Testnet)
        );
        assert_eq!(
            lotus_network_from_chain_id("lotus-regtest"),
            Some(Network::Regtest)
        );
        assert_eq!(lotus_network_from_chain_id("monad-testnet"), None);

        assert_eq!(
            lotus_network_for_encoding("lotus-mainnet", Net::Regtest),
            Network::Mainnet
        );
        assert_eq!(
            lotus_network_for_encoding("monad-testnet", Net::Mainnet),
            Network::Testnet
        );
        assert_eq!(
            lotus_network_for_encoding("monad-mainnet", Net::Regtest),
            Network::Mainnet
        );
        assert_eq!(
            lotus_network_for_encoding("custom-chain", Net::Regtest),
            Network::Regtest
        );
    }
}
