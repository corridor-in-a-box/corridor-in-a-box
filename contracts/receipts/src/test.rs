#![cfg(test)]

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    contract, contractimpl, testutils::Address as _, Address, Bytes, BytesN, Env, String, Symbol,
};
use std::format;

mod reflector;

struct Fixture {
    env: Env,
    client: ReceiptsClient<'static>,
    admin: Address,
    attester: Address,
}

fn setup() -> Fixture {
    setup_in(Env::default())
}

fn setup_in(env: Env) -> Fixture {
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let attester = Address::generate(&env);
    let id = env.register(Receipts, (admin.clone(), attester.clone()));
    let client = ReceiptsClient::new(&env, &id);
    Fixture {
        env,
        client,
        admin,
        attester,
    }
}

fn domain(env: &Env) -> String {
    String::from_str(env, "anchor.example")
}

fn key(env: &Env, byte: u8) -> BytesN<32> {
    BytesN::from_array(env, &[byte; 32])
}

fn signing_key(seed: u8) -> SigningKey {
    SigningKey::from_bytes(&[seed; 32])
}

fn public_key(env: &Env, seed: u8) -> BytesN<32> {
    BytesN::from_array(env, &signing_key(seed).verifying_key().to_bytes())
}

fn bind_signing_key(f: &Fixture, domain: &String, seed: u8) {
    f.client.bind_key(domain, &public_key(&f.env, seed));
}

fn submit_signed(
    f: &Fixture,
    domain: &String,
    timestamp: u64,
    host: &str,
    body_text: &str,
    seed: u8,
) -> BytesN<32> {
    let payload = format!("{timestamp}.{host}.{body_text}");
    let signature = BytesN::from_array(
        &f.env,
        &signing_key(seed).sign(payload.as_bytes()).to_bytes(),
    );
    let body = Bytes::from_slice(&f.env, body_text.as_bytes());
    let host = String::from_str(&f.env, host);
    f.client
        .submit(domain, &timestamp, &host, &body, &signature)
}

fn signed_parts(
    f: &Fixture,
    timestamp: u64,
    host: &str,
    body_text: &str,
    seed: u8,
) -> (String, Bytes, BytesN<64>) {
    let payload = format!("{timestamp}.{host}.{body_text}");
    let signature = BytesN::from_array(
        &f.env,
        &signing_key(seed).sign(payload.as_bytes()).to_bytes(),
    );
    let body = Bytes::from_slice(&f.env, body_text.as_bytes());
    let host = String::from_str(&f.env, host);
    (host, body, signature)
}

#[test]
fn constructor_sets_admin_and_attester() {
    let f = setup();
    assert_eq!(f.client.admin(), f.admin);
    assert_eq!(f.client.attester(), f.attester);
    assert_eq!(f.client.key_for(&domain(&f.env)), None);
}

#[test]
fn attester_binds_a_key_to_a_domain() {
    let f = setup();
    let d = domain(&f.env);
    let k = key(&f.env, 0x11);

    f.client.bind_key(&d, &k);

    assert_eq!(f.client.key_for(&d), Some(k));
}

#[test]
fn attester_rebinds_a_domain_to_a_new_key() {
    let f = setup();
    let d = domain(&f.env);
    let old = key(&f.env, 0x11);
    let new = key(&f.env, 0x22);

    f.client.bind_key(&d, &old);
    f.client.bind_key(&d, &new);

    assert_eq!(f.client.key_for(&d), Some(new));
}

#[test]
fn binding_one_domain_does_not_change_another() {
    let f = setup();
    let first = String::from_str(&f.env, "first.example");
    let second = String::from_str(&f.env, "second.example");
    let first_key = key(&f.env, 0x11);
    let second_key = key(&f.env, 0x22);

    f.client.bind_key(&first, &first_key);
    f.client.bind_key(&second, &second_key);

    assert_eq!(f.client.key_for(&first), Some(first_key));
    assert_eq!(f.client.key_for(&second), Some(second_key));
}

#[test]
fn a_bind_from_an_unauthorised_address_fails() {
    let f = setup();
    let d = domain(&f.env);
    let original = key(&f.env, 0x11);
    let replacement = key(&f.env, 0x22);
    f.client.bind_key(&d, &original);

    f.env.set_auths(&[]);
    let res = f.client.try_bind_key(&d, &replacement);

    assert!(
        matches!(res, Err(Err(_))),
        "an unauthorised bind must abort, got {res:?}"
    );
    assert_eq!(f.client.key_for(&d), Some(original));
}

#[test]
fn admin_can_rotate_the_attester() {
    let f = setup();
    let next = Address::generate(&f.env);

    f.client.set_attester(&next);

    assert_eq!(f.client.attester(), next);
    assert_eq!(f.client.admin(), f.admin);
}

#[test]
fn a_rotated_attester_can_bind_keys() {
    let f = setup();
    let next = Address::generate(&f.env);
    let d = domain(&f.env);
    let k = key(&f.env, 0x33);
    f.client.set_attester(&next);

    f.client.bind_key(&d, &k);

    assert_eq!(f.client.key_for(&d), Some(k));
}

#[test]
fn a_rotated_attester_replaces_the_stored_role() {
    let f = setup();
    let next = Address::generate(&f.env);
    f.client.set_attester(&next);

    assert_eq!(f.client.attester(), next);
    assert_ne!(f.client.attester(), f.attester);
}

#[test]
fn only_the_admin_can_rotate_the_attester() {
    let f = setup();
    let next = Address::generate(&f.env);

    f.env.set_auths(&[]);
    let res = f.client.try_set_attester(&next);

    assert!(
        matches!(res, Err(Err(_))),
        "an unauthorised rotation must abort, got {res:?}"
    );
    assert_eq!(f.client.attester(), f.attester);
}

#[test]
fn get_receipt_is_none_for_an_unknown_hash() {
    let f = setup();
    assert_eq!(f.client.get_receipt(&key(&f.env, 0xaa)), None);
}

#[test]
fn submit_stores_a_receipt_that_get_receipt_reads_back() {
    let f = setup();
    let d = domain(&f.env);
    let seed = 7u8;
    bind_signing_key(&f, &d, seed);
    let body_text = r#"{"id":"tx-1","status":"completed","amount_in":"100.00","amount_out":"135000.00","amount_fee":"0.50","stellar_transaction_id":"stellar-tx-1"}"#;
    let timestamp = 1_797_422_400u64;
    let host = "api.anchor.example";

    let id = submit_signed(&f, &d, timestamp, host, body_text, seed);

    let body = Bytes::from_slice(&f.env, body_text.as_bytes());
    let expected_id = f.env.crypto().sha256(&body).to_bytes();
    assert_eq!(id, expected_id);
    let record = f.client.get_receipt(&id).unwrap();
    assert_eq!(record.id, expected_id);
    assert_eq!(record.domain, d);
    assert_eq!(record.status, String::from_str(&f.env, "completed"));
    assert_eq!(record.amount_in, Some(String::from_str(&f.env, "100.00")));
    assert_eq!(
        record.amount_out,
        Some(String::from_str(&f.env, "135000.00"))
    );
    assert_eq!(record.amount_fee, Some(String::from_str(&f.env, "0.50")));
    assert_eq!(
        record.stellar_transaction_id,
        Some(String::from_str(&f.env, "stellar-tx-1"))
    );
    assert_eq!(record.timestamp, timestamp);
    assert_eq!(record.provenance, Provenance::AnchorSigned);
}

#[test]
fn submit_rejects_a_duplicate_receipt() {
    let f = setup();
    let d = domain(&f.env);
    let seed = 7u8;
    bind_signing_key(&f, &d, seed);
    let body_text = r#"{"id":"tx-1","status":"completed"}"#;
    let timestamp = 1_797_422_400u64;
    let host_text = "api.anchor.example";
    let first = submit_signed(&f, &d, timestamp, host_text, body_text, seed);
    let (host, body, signature) = signed_parts(&f, timestamp, host_text, body_text, seed);

    let res = f
        .client
        .try_submit(&d, &timestamp, &host, &body, &signature);

    assert_eq!(res, Err(Ok(Error::DuplicateReceipt)));
    assert!(f.client.get_receipt(&first).is_some());
}

#[test]
fn submit_requires_a_key_bound_to_the_domain() {
    let f = setup();
    let d = domain(&f.env);
    let timestamp = 1_797_422_400u64;
    let body_text = r#"{"id":"tx-1","status":"completed"}"#;
    let (host, body, signature) = signed_parts(&f, timestamp, "api.anchor.example", body_text, 7);

    let res = f
        .client
        .try_submit(&d, &timestamp, &host, &body, &signature);

    assert_eq!(res, Err(Ok(Error::KeyNotBound)));
}

#[test]
fn receipts_for_paginates_in_submission_order() {
    let f = setup();
    let d = domain(&f.env);
    let seed = 7u8;
    bind_signing_key(&f, &d, seed);
    let mut ids = std::vec::Vec::new();
    for i in 1..=5u32 {
        let body_text = format!(r#"{{"id":"tx-{i}","status":"pending_anchor"}}"#);
        ids.push(submit_signed(
            &f,
            &d,
            1_797_422_400 + i as u64,
            "api.anchor.example",
            &body_text,
            seed,
        ));
    }

    let first = f.client.receipts_for(&d, &0, &2);
    assert_eq!(first.len(), 2);
    assert_eq!(first.get(0).unwrap().id, ids[0]);
    assert_eq!(first.get(1).unwrap().id, ids[1]);

    let second = f.client.receipts_for(&d, &2, &2);
    assert_eq!(second.len(), 2);
    assert_eq!(second.get(0).unwrap().id, ids[2]);
    assert_eq!(second.get(1).unwrap().id, ids[3]);

    let last = f.client.receipts_for(&d, &4, &2);
    assert_eq!(last.len(), 1);
    assert_eq!(last.get(0).unwrap().id, ids[4]);

    let at_end = f.client.receipts_for(&d, &5, &2);
    assert_eq!(at_end.len(), 0);

    let past_end = f.client.receipts_for(&d, &99, &2);
    assert_eq!(past_end.len(), 0);
}

#[test]
fn receipts_for_handles_empty_zero_limit_and_large_limit() {
    let f = setup();
    let d = domain(&f.env);
    let seed = 7u8;
    bind_signing_key(&f, &d, seed);

    assert_eq!(f.client.receipts_for(&d, &0, &10).len(), 0);

    submit_signed(
        &f,
        &d,
        1_797_422_401,
        "api.anchor.example",
        r#"{"id":"tx-1","status":"completed"}"#,
        seed,
    );
    assert_eq!(f.client.receipts_for(&d, &0, &0).len(), 0);
    assert_eq!(f.client.receipts_for(&d, &0, &1_000).len(), 1);
}

#[test]
fn receipts_for_is_scoped_to_the_requested_domain() {
    let f = setup();
    let first = String::from_str(&f.env, "first.example");
    let second = String::from_str(&f.env, "second.example");
    let seed = 7u8;
    bind_signing_key(&f, &first, seed);
    bind_signing_key(&f, &second, seed);
    let first_id = submit_signed(
        &f,
        &first,
        1_797_422_401,
        "api.first.example",
        r#"{"id":"tx-first","status":"completed"}"#,
        seed,
    );
    let second_id = submit_signed(
        &f,
        &second,
        1_797_422_402,
        "api.second.example",
        r#"{"id":"tx-second","status":"completed"}"#,
        seed,
    );

    let first_page = f.client.receipts_for(&first, &0, &10);
    assert_eq!(first_page.len(), 1);
    assert_eq!(first_page.get(0).unwrap().id, first_id);
    let second_page = f.client.receipts_for(&second, &0, &10);
    assert_eq!(second_page.len(), 1);
    assert_eq!(second_page.get(0).unwrap().id, second_id);
}

#[test]
fn submit_rejects_signature_from_another_key() {
    let f = setup();
    let d = domain(&f.env);
    let seed = 7u8;
    bind_signing_key(&f, &d, seed);
    let body_text = r#"{"id":"tx-1","status":"completed"}"#;
    let timestamp = 1_797_422_400u64;
    let host = "api.anchor.example";
    // signature from a different key (seed 8)
    let (h, body, signature) = signed_parts(&f, timestamp, host, body_text, 8);

    let res = f.client.try_submit(&d, &timestamp, &h, &body, &signature);

    assert!(matches!(res, Err(Err(_))));
}

#[test]
fn submit_rejects_flipped_signature_byte() {
    let f = setup();
    let d = domain(&f.env);
    let seed = 7u8;
    bind_signing_key(&f, &d, seed);
    let body_text = r#"{"id":"tx-1","status":"completed"}"#;
    let timestamp = 1_797_422_400u64;
    let host = "api.anchor.example";
    let (h, body, mut signature) = signed_parts(&f, timestamp, host, body_text, seed);
    // flip a byte in the signature
    let mut sig_bytes = signature.to_array();
    sig_bytes[0] ^= 0x01;
    signature = BytesN::from_array(&f.env, &sig_bytes);

    let res = f.client.try_submit(&d, &timestamp, &h, &body, &signature);

    assert!(matches!(res, Err(Err(_))));
}

#[test]
fn submit_rejects_signature_over_different_timestamp() {
    let f = setup();
    let d = domain(&f.env);
    let seed = 7u8;
    bind_signing_key(&f, &d, seed);
    let body_text = r#"{"id":"tx-1","status":"completed"}"#;
    let timestamp = 1_797_422_400u64;
    let host = "api.anchor.example";
    // sign with a different timestamp
    let (h, body, signature) = signed_parts(&f, timestamp + 1, host, body_text, seed);

    let res = f.client.try_submit(&d, &timestamp, &h, &body, &signature);

    assert!(matches!(res, Err(Err(_))));
}

#[test]
fn submit_rejects_signature_over_different_host() {
    let f = setup();
    let d = domain(&f.env);
    let seed = 7u8;
    bind_signing_key(&f, &d, seed);
    let body_text = r#"{"id":"tx-1","status":"completed"}"#;
    let timestamp = 1_797_422_400u64;
    let host = "api.anchor.example";
    // sign with a different host
    let (_, body, signature) = signed_parts(&f, timestamp, "other.anchor.example", body_text, seed);
    let h = String::from_str(&f.env, host);

    let res = f.client.try_submit(&d, &timestamp, &h, &body, &signature);

    assert!(matches!(res, Err(Err(_))));
}

#[test]
fn submit_rejects_missing_status() {
    let f = setup();
    let d = domain(&f.env);
    let seed = 7u8;
    bind_signing_key(&f, &d, seed);
    let body_text = r#"{"id":"tx-1"}"#;
    let timestamp = 1_797_422_400u64;
    let host = "api.anchor.example";
    let (h, body, signature) = signed_parts(&f, timestamp, host, body_text, seed);

    let res = f.client.try_submit(&d, &timestamp, &h, &body, &signature);

    assert_eq!(res, Err(Ok(Error::MissingStatus)));
}

#[test]
fn receipts_for_respects_page_cap() {
    let f = setup();
    let d = domain(&f.env);
    let seed = 7u8;
    bind_signing_key(&f, &d, seed);
    // submit 150 receipts
    for i in 1..=150u32 {
        let body_text = format!(r#"{{"id":"tx-{i}","status":"pending_anchor"}}"#);
        submit_signed(
            &f,
            &d,
            1_797_422_400 + i as u64,
            "api.anchor.example",
            &body_text,
            seed,
        );
    }
    // request 150, should get max 100
    let page = f.client.receipts_for(&d, &0, &150);
    assert_eq!(page.len(), 100);
}

#[contract]
struct MockOracle;

#[contractimpl]
impl MockOracle {
    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        match asset {
            Asset::Other(code) if code == Symbol::new(&env, "BRL") => Some(PriceData {
                price: 17_691_399_424_716,
                timestamp: 1_700_000_000,
            }),
            _ => None,
        }
    }

    pub fn decimals(_env: Env) -> u32 {
        14
    }
}

const BRL: &str = r#"{"status":"completed","amount_out_asset":"iso4217:BRL"}"#;

fn submit_with_oracle(oracle: impl Fn(&Env) -> Address, body: &str) -> (Fixture, BytesN<32>) {
    let f = setup();
    let oracle = oracle(&f.env);
    f.client.set_oracle(&Some(oracle));
    bind_signing_key(&f, &domain(&f.env), 1);
    let id = submit_signed(&f, &domain(&f.env), 1, "business.example", body, 1);
    (f, id)
}

fn mock_oracle(env: &Env) -> Address {
    env.register(MockOracle, ())
}

#[test]
fn reads_no_reference_price_by_default() {
    let f = setup();
    bind_signing_key(&f, &domain(&f.env), 1);
    let id = submit_signed(&f, &domain(&f.env), 1, "business.example", BRL, 1);
    assert_eq!(f.client.get_reference(&id), None);
}

#[test]
fn stores_the_oracle_reading_for_the_payout_currency() {
    let (f, id) = submit_with_oracle(mock_oracle, BRL);
    let reference = f.client.get_reference(&id).unwrap();
    assert_eq!(reference.currency, Symbol::new(&f.env, "BRL"));
    assert_eq!(reference.price, 17_691_399_424_716);
    assert_eq!(reference.decimals, 14);
    assert_eq!(reference.timestamp, 1_700_000_000);
}

#[test]
fn accepts_the_receipt_when_there_is_no_price_to_read() {
    for body in [
        r#"{"status":"completed","amount_out_asset":"iso4217:NGN"}"#,
        r#"{"status":"completed","amount_out_asset":"stellar:USDC:GA"}"#,
        r#"{"status":"completed"}"#,
    ] {
        let (f, id) = submit_with_oracle(mock_oracle, body);
        assert!(f.client.get_receipt(&id).is_some());
        assert_eq!(f.client.get_reference(&id), None);
    }
}

#[test]
fn accepts_the_receipt_when_the_oracle_is_broken() {
    // An address with no oracle behind it.
    let (f, id) = submit_with_oracle(Address::generate, BRL);
    assert!(f.client.get_receipt(&id).is_some());
    assert_eq!(f.client.get_reference(&id), None);
}

#[test]
fn only_the_admin_sets_the_oracle() {
    let f = setup();
    let oracle = mock_oracle(&f.env);
    f.client.set_oracle(&Some(oracle));
    assert_eq!(f.env.auths()[0].0, f.admin);
    f.env.set_auths(&[]);
    assert!(f.client.try_set_oracle(&None).is_err());
}
