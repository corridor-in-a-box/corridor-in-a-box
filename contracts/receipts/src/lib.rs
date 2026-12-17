#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, Address, Bytes, BytesN, Env, String, Vec,
};

pub const LEDGERS_PER_DAY: u32 = 17_280;
pub const TTL_THRESHOLD: u32 = 30 * LEDGERS_PER_DAY;
pub const TTL_EXTEND_TO: u32 = 90 * LEDGERS_PER_DAY;
pub const MAX_RECEIPTS_PER_PAGE: u32 = 100;

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Provenance {
    AnchorSigned,
    ZkNotarized,
    SenderRecorded,
    Unsigned,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReceiptRecord {
    pub id: BytesN<32>,
    pub domain: String,
    pub status: String,
    pub amount_in: Option<String>,
    pub amount_out: Option<String>,
    pub amount_fee: Option<String>,
    pub stellar_transaction_id: Option<String>,
    pub timestamp: u64,
    pub provenance: Provenance,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Admin,
    Attester,
    Key(String),
    Receipt(BytesN<32>),
    DomainCount(String),
    DomainReceipt(String, u32),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotInitialised = 1,
    KeyNotBound = 2,
    DuplicateReceipt = 3,
    MissingStatus = 4,
}

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn extend_persistent(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn decimal_bytes(env: &Env, mut value: u64) -> Bytes {
    let mut buf = [0u8; 20];
    let mut start = 20;
    loop {
        start -= 1;
        buf[start] = b'0' + (value % 10) as u8;
        value /= 10;
        if value == 0 {
            break;
        }
    }
    Bytes::from_slice(env, &buf[start..])
}

fn signed_payload(env: &Env, timestamp: u64, host: &String, body: &Bytes) -> Bytes {
    let mut payload = decimal_bytes(env, timestamp);
    payload.extend_from_slice(b".");
    payload.append(&Bytes::from(host));
    payload.extend_from_slice(b".");
    payload.append(body);
    payload
}

fn is_whitespace(byte: u8) -> bool {
    matches!(byte, b' ' | b'\n' | b'\r' | b'\t')
}

fn extract_json_string(env: &Env, body: &Bytes, key: &str) -> Option<String> {
    let key_bytes = key.as_bytes();
    let pattern_len = key_bytes.len() as u32 + 2;
    let body_len = body.len();
    let mut i = 0u32;

    while i.saturating_add(pattern_len) <= body_len {
        if body.get(i) == Some(b'"') {
            let mut name_matches = true;
            for (offset, expected) in key_bytes.iter().enumerate() {
                if body.get(i + 1 + offset as u32) != Some(*expected) {
                    name_matches = false;
                    break;
                }
            }

            if name_matches && body.get(i + 1 + key_bytes.len() as u32) == Some(b'"') {
                let mut pos = i + pattern_len;
                while body.get(pos).is_some_and(is_whitespace) {
                    pos += 1;
                }
                if body.get(pos) == Some(b':') {
                    pos += 1;
                    while body.get(pos).is_some_and(is_whitespace) {
                        pos += 1;
                    }
                    if body.get(pos) == Some(b'"') {
                        pos += 1;
                        let mut value = Bytes::new(env);
                        while let Some(byte) = body.get(pos) {
                            if byte == b'"' {
                                return Some(value.to_string());
                            }
                            if byte == b'\\' {
                                pos += 1;
                                if let Some(escaped) = body.get(pos) {
                                    let decoded = match escaped {
                                        b'n' => b'\n',
                                        b'r' => b'\r',
                                        b't' => b'\t',
                                        b'"' => b'"',
                                        b'\\' => b'\\',
                                        b'/' => b'/',
                                        other => other,
                                    };
                                    value.push_back(decoded);
                                    pos += 1;
                                }
                                continue;
                            }
                            value.push_back(byte);
                            pos += 1;
                        }
                        return None;
                    }
                }
            }
        }
        i += 1;
    }
    None
}

#[contract]
pub struct Receipts;

#[contractimpl]
impl Receipts {
    pub fn __constructor(env: Env, admin: Address, attester: Address) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Attester, &attester);
        extend_instance(&env);
    }

    pub fn bind_key(env: Env, domain: String, key: BytesN<32>) -> Result<(), Error> {
        let writer: Address = env
            .storage()
            .instance()
            .get(&DataKey::Attester)
            .ok_or(Error::NotInitialised)?;
        writer.require_auth();

        let entry = DataKey::Key(domain);
        env.storage().persistent().set(&entry, &key);
        extend_persistent(&env, &entry);
        extend_instance(&env);
        Ok(())
    }

    pub fn key_for(env: Env, domain: String) -> Option<BytesN<32>> {
        env.storage().persistent().get(&DataKey::Key(domain))
    }

    pub fn submit(
        env: Env,
        domain: String,
        timestamp: u64,
        host: String,
        body: Bytes,
        signature: BytesN<64>,
    ) -> Result<BytesN<32>, Error> {
        let key: BytesN<32> = env
            .storage()
            .persistent()
            .get(&DataKey::Key(domain.clone()))
            .ok_or(Error::KeyNotBound)?;
        let id = env.crypto().sha256(&body).to_bytes();
        let receipt_key = DataKey::Receipt(id.clone());
        if env.storage().persistent().has(&receipt_key) {
            return Err(Error::DuplicateReceipt);
        }

        let payload = signed_payload(&env, timestamp, &host, &body);
        env.crypto().ed25519_verify(&key, &payload, &signature);

        let record = ReceiptRecord {
            id: id.clone(),
            domain: domain.clone(),
            status: extract_json_string(&env, &body, "status").ok_or(Error::MissingStatus)?,
            amount_in: extract_json_string(&env, &body, "amount_in"),
            amount_out: extract_json_string(&env, &body, "amount_out"),
            amount_fee: extract_json_string(&env, &body, "amount_fee"),
            stellar_transaction_id: extract_json_string(&env, &body, "stellar_transaction_id"),
            timestamp,
            provenance: Provenance::AnchorSigned,
        };
        env.storage().persistent().set(&receipt_key, &record);
        extend_persistent(&env, &receipt_key);

        let count_key = DataKey::DomainCount(domain.clone());
        let index: u32 = env.storage().persistent().get(&count_key).unwrap_or(0);
        let receipt_index_key = DataKey::DomainReceipt(domain.clone(), index);
        env.storage().persistent().set(&receipt_index_key, &id);
        extend_persistent(&env, &receipt_index_key);
        env.storage().persistent().set(&count_key, &(index + 1));
        extend_persistent(&env, &count_key);
        extend_instance(&env);

        Ok(id)
    }

    pub fn get_receipt(env: Env, id: BytesN<32>) -> Option<ReceiptRecord> {
        env.storage().persistent().get(&DataKey::Receipt(id))
    }

    pub fn receipts_for(env: Env, domain: String, cursor: u32, limit: u32) -> Vec<ReceiptRecord> {
        let mut out = Vec::new(&env);
        if limit == 0 {
            return out;
        }
        let count_key = DataKey::DomainCount(domain.clone());
        let total: u32 = env.storage().persistent().get(&count_key).unwrap_or(0);
        if cursor >= total {
            return out;
        }

        let page_size = if limit > MAX_RECEIPTS_PER_PAGE {
            MAX_RECEIPTS_PER_PAGE
        } else {
            limit
        };
        let end = core::cmp::min(cursor.saturating_add(page_size), total);
        let mut i = cursor;
        while i < end {
            let receipt_index_key = DataKey::DomainReceipt(domain.clone(), i);
            if let Some(id) = env.storage().persistent().get(&receipt_index_key) {
                if let Some(record) = env.storage().persistent().get(&DataKey::Receipt(id)) {
                    out.push_back(record);
                }
            }
            i += 1;
        }
        out
    }

    pub fn admin(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialised)
    }

    pub fn attester(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Attester)
            .ok_or(Error::NotInitialised)
    }

    pub fn set_attester(env: Env, attester: Address) -> Result<(), Error> {
        let admin = Self::admin(env.clone())?;
        admin.require_auth();
        env.storage().instance().set(&DataKey::Attester, &attester);
        extend_instance(&env);
        Ok(())
    }
}

mod test;

#[cfg(test)]
extern crate std;
