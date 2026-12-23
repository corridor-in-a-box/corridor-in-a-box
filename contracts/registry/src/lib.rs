#![no_std]
//! # corridor-registry
//!
//! An on-chain, permissionless-to-READ registry of SEP conformance facts about
//! Stellar anchors: which SEPs a domain's `stellar.toml` advertises, which
//! conformance probes it actually passed, the hash of the toml they were read
//! from, and — critically — the ledger at which someone last checked.
//!
//! ## Why this exists
//!
//! Off-ramp scarcity is the binding constraint on Stellar cross-border payments,
//! and today the only way to find out whether an anchor really serves SEP-31
//! receive-side is to go and ask it. Every operator repeats that work privately,
//! and nobody can point at a shared, timestamped answer. This contract is that
//! shared answer.
//!
//! ## What is deliberately NOT here
//!
//! Facts only. No health score, no ranking, no routing weight, no opinion about
//! which anchor you should use. Those are judgements, they depend on your own
//! risk appetite and volumes, and they belong in whatever resolver you plug into
//! your engine — not in a public record everyone reads. The split is the point:
//! verifiable facts are the public good, the interpretation is the product.
//!
//! ## Staleness is a first-class value, not an omission
//!
//! Every record carries `attested_ledger`. An attestation from 400,000 ledgers
//! ago is not wrong, it is *old*, and a consumer must be able to see that
//! difference without trusting the writer to have removed stale rows. Anything
//! that hides age would reproduce the exact failure this project is correcting:
//! reporting a lane as healthy because a string was present, rather than because
//! someone checked.
//!
//! Writes are restricted to a single configured attester contract, which holds
//! the authorisation policy. See the `attester` crate.
//!
//! ## Storage lifetime
//!
//! Soroban persistent and instance entries expire after their TTL and are then
//! archived: a read of an archived entry fails until someone restores it. Every
//! write here therefore extends the entry it touched, and the contract instance
//! (which holds `Admin`, `Attester` and the `domains()` list, and whose expiry
//! takes the whole contract offline), by the constants below. `bump(domain)` lets
//! anyone keep a record alive without re-attesting it, so an anchor that is no
//! longer attested (say, one removed from `contracts/anchors.json`) is not
//! archived just because nobody wrote to it. `bump` does not change
//! `attested_ledger`: the record stays exactly as old as it was.
//!
//! The extension is capped by the network's maximum entry TTL, and an entry only
//! lives that long if something touches it again before then. Calling `bump` for
//! every registered domain at least once per `TTL_THRESHOLD` window is enough.
//!
//! ### Restoring an archived entry
//!
//! `bump` cannot revive an entry that has already been archived: the network
//! rejects any transaction that touches one. Submit a `RestoreFootprint`
//! operation for the archived key first (the Stellar CLI wraps it as
//! `stellar contract restore`; see its `--help` for the key flags), which brings
//! the entry back live, and then call `bump(domain)` to extend it again. Restoring
//! the contract instance the same way brings back `Admin`, `Attester` and
//! `domains()`.
//!
//! ## Migration
//!
//! When updating the registry contract in place via `upgrade()` (see `upgrade`
//! in the implementation below), existing anchor records are retained as-is in
//! storage. Because new probe bits are strictly appended, existing records
//! maintain their validity and previous bit meanings. Old records written
//! before new probes were added will read `serves_sep6 == false` until they are
//! re-attested by an attester that runs the new probes.
//!
//! Anchor metadata works the same way. It lives under its own
//! `DataKey::Meta(domain)` rather than inside `AnchorRecord`, so no existing
//! record has to be rewritten for the field to exist. A domain attested before
//! the upgrade simply has no meta entry, and `get_meta` answers `NotFound` for
//! it rather than inventing an empty list — "nobody looked" and "it receives
//! nothing" are different facts, and a default would conflate them.
//!
//! The receive list with its amount bounds (`DataKey::Receive(domain)`) is a
//! third key, and here the reason is mechanical as well. A stored struct is
//! decoded by its exact set of fields, so a field added to `AnchorMeta` would
//! make every metadata entry written before it unreadable until someone
//! rewrote it. `DataKey` is therefore append-only, and so are the structs it
//! points at: a new fact gets a new variant at the end, never a new field on a
//! value that is already stored. The `a_stored_struct_cannot_gain_a_field` test
//! shows the failure this avoids.
//!
//! ## What metadata is, and what it is not
//!
//! `AnchorMeta` holds two things, and the facts-not-opinions rule above still
//! applies to both, because they are different kinds of claim:
//!
//! - `receive_assets` is OBSERVED — the asset codes a SEP-31 `/info` response
//!   actually listed when the probe ran.
//! - `country` is DECLARED — the anchor's own `stellar.toml` says where it is
//!   physically located. Nothing about it was verified.
//!
//! Both carry the ledger they were read at and the attester that read them, the
//! same freshness discipline as the bitmaps. See `docs/registry-metadata.md`
//! for why this is a second key rather than a new field on `AnchorRecord`, and
//! for the bounds `put_meta` enforces.
//!
//! `ReceiveList` is OBSERVED as well: the assets a SEP-31 `/info` response
//! listed, with the `min_amount` and `max_amount` it stated for each. It repeats
//! the codes `AnchorMeta::receive_assets` holds, on its own clock. The two are
//! written by separate calls, so either can be the newer one, and each says
//! which ledger it was read at.
//!
//! ## Suspensions
//!
//! A [`Suspension`] is DECLARED by the registry admin, not observed by a probe:
//! a reason code and the time it ends. It sits under a fourth key
//! (`DataKey::Suspension(domain)`) for the reason the other two have their own,
//! and it changes no answer the registry already gives. `get_anchor` and
//! `serves_sep31` still report what was attested; a consumer that wants to honour
//! suspensions asks `suspension(domain)` as well. A domain with no entry is not
//! suspended, which covers every record written before this existed.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contractmeta, contracttype, Address,
    BytesN, ContractExecutable, Env, String, Vec,
};

contractmeta!(
    key = "source_repo",
    val = "github:corridor-in-a-box/corridor-in-a-box"
);
contractmeta!(
    key = "description",
    val = "Corridor anchor registry: attested facts about payment anchors"
);
contractmeta!(key = "protocol", val = "30");

/// Bumped when the contract's interface changes, so an operator can tell what is
/// deployed without comparing wasm hashes.
pub const CONTRACT_VERSION: u32 = 1;

/// SEP numbers this registry can express, in bit order: bit `i` of a `seps`
/// bitmap corresponds to `SEP_NUMBERS[i]`.
///
/// A bitmap rather than a `Vec<u32>` because storage is the dominant cost and
/// this is read far more often than written. Consumers never need to know the
/// encoding — `seps_for()` decodes it for them.
pub const SEP_NUMBERS: [u32; 7] = [1, 6, 10, 12, 24, 31, 38];

/// Conformance probes, in bit order: bit `i` of a `probes` bitmap corresponds to
/// `PROBE_NAMES[i]`. Kept separate from `seps` because "the toml claims SEP-31"
/// and "a SEP-31 call actually succeeded" are different facts, and conflating
/// them is how a registry starts asserting things nobody verified.
pub const PROBE_NAMES: [&str; 7] = [
    "toml_fetch",   // stellar.toml fetched and parsed
    "sep10_auth",   // full SEP-10 challenge/response produced a JWT
    "sep38_quote",  // a firm SEP-38 quote came back with a future expiry
    "sep12_status", // SEP-12 customer status was readable
    "sep31_info",   // SEP-31 GET /info listed at least one receivable asset
    "sep6_info",    // SEP-6 GET /info listed at least one withdraw asset
    "sep6_auth",    // SEP-6 authenticated read succeeded
];

/// Upper bound on registered domains. An unbounded list is an unbounded read
/// cost for every consumer of `domains()`, and an unbounded write cost for
/// whoever crosses the threshold. Raise it deliberately via an upgrade if the
/// ecosystem outgrows it rather than discovering the limit in production.
pub const MAX_DOMAINS: u32 = 512;

/// Upper bound on active attesters enrolled in quorum governance. Bounds the
/// linear membership scan and instance storage footprint.
pub const MAX_ATTESTERS: u32 = 64;

/// Upper bound on the receive asset codes stored per anchor. An anchor listing
/// more than this has assets nobody can route through, and the list is read in
/// full by `get_meta`, so its size is the size of that read.
pub const MAX_RECEIVE_ASSETS: u32 = 32;

/// Upper bound on one asset code, in bytes. Real codes are 3-12 characters
/// (`NGN`, `USDC:G…`); the slack is for a quoted `iso4217:NGN`-style form
/// without letting the field become a blob.
pub const MAX_ASSET_CODE_LEN: u32 = 32;

/// Length of a country code: ISO-3166-1 alpha-2, uppercase ASCII. Fixed rather
/// than ranged so `country` can be compared by consumers without normalising,
/// and so a free-text address line cannot be written into it by accident.
pub const COUNTRY_CODE_LEN: u32 = 2;

/// Decimal places of the amounts in a [`ReceiveAsset`]: a stored bound is the
/// number the anchor gave multiplied by `10^AMOUNT_DECIMALS`. Seven because that
/// is the precision Stellar itself carries (one stroop), so a bound and the
/// payment it is compared against are in the same unit and no reader has to
/// guess a scale.
pub const AMOUNT_DECIMALS: u32 = 7;

/// Ledgers close about every 5 seconds.
pub const LEDGERS_PER_DAY: u32 = 17_280;

/// An entry is only extended when its remaining TTL has fallen below this, so a
/// burst of writes pays for one extension rather than one each. 30 days.
pub const TTL_THRESHOLD: u32 = 30 * LEDGERS_PER_DAY;

/// What a write or `bump` extends an entry to. 90 days: comfortably inside the
/// network's maximum entry TTL (an extension past it is an error, not a clamp),
/// and three times the threshold so that a write always buys a real extension.
pub const TTL_EXTEND_TO: u32 = 90 * LEDGERS_PER_DAY;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnchorRecord {
    /// Anchor home domain, e.g. "testanchor.stellar.org". The primary key.
    pub domain: String,
    /// Bitmap over `SEP_NUMBERS` — which SEPs the anchor advertises.
    pub seps: u32,
    /// SHA-256 of the `stellar.toml` these facts were read from. Lets a consumer
    /// detect that an anchor changed its published configuration since the
    /// attestation, without this contract having to store the file.
    pub toml_hash: BytesN<32>,
    /// Bitmap over `PROBE_NAMES` — which probes were ATTEMPTED.
    pub probes_run: u32,
    /// Bitmap over `PROBE_NAMES` — which probes PASSED. Always a subset of
    /// `probes_run`; the contract enforces that rather than trusting the writer.
    pub probes_passed: u32,
    /// Ledger sequence at which this attestation was recorded. The freshness
    /// signal — compare against the current ledger to decide if you trust it.
    pub attested_ledger: u32,
    /// Which attester address produced this record.
    pub attester: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnchorMeta {
    /// Anchor home domain this metadata was read under. Matches the
    /// `AnchorRecord` key it sits beside; stored so a reader that only has the
    /// value can tell what it describes.
    pub domain: String,
    /// OBSERVED: asset codes the anchor's SEP-31 `/info` listed as receivable.
    /// Empty when the probe ran and it listed nothing — which is the
    /// `testanchor.stellar.org` case this registry exists to record.
    pub receive_assets: Vec<String>,
    /// DECLARED: ISO-3166-1 alpha-2 country from the anchor's own
    /// `stellar.toml`. `None` means the toml had no machine-readable country —
    /// it is not a claim that the anchor has none.
    pub country: Option<String>,
    /// Ledger at which this metadata was read. A separate clock from the
    /// record's `attested_ledger`, because the two are written by separate
    /// calls: metadata from last week is not evidence about this week's
    /// bitmaps, or the other way round.
    pub attested_ledger: u32,
    /// Which attester address produced this metadata.
    pub attester: Address,
}

/// One asset from an anchor's SEP-31 `/info` receive list, with the amount
/// bounds the response stated for it.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReceiveAsset {
    /// The code exactly as `/info` keyed it. Bounded and checked the same way as
    /// a code in `AnchorMeta::receive_assets`.
    pub code: String,
    /// OBSERVED: the `min_amount` the response gave for this asset, scaled by
    /// `10^AMOUNT_DECIMALS`. `None` when the response gave none, which is not a
    /// minimum of zero: it is "the anchor did not say".
    pub min_amount: Option<i128>,
    /// OBSERVED: the `max_amount` the response gave, on the same scale. `None`
    /// when the response gave none, which is not "no upper bound".
    pub max_amount: Option<i128>,
}

/// The receive list of one anchor as a SEP-31 `/info` response gave it: every
/// asset it listed, each with its bounds. Read in one call, so a planner can
/// rule a lane in or out by amount without asking the anchor.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReceiveList {
    /// Anchor home domain the list was read under.
    pub domain: String,
    /// OBSERVED, in the order the endpoint returned it. Empty when the probe
    /// ran and the anchor listed nothing.
    pub assets: Vec<ReceiveAsset>,
    /// Ledger at which the list was read. Its own clock, like `AnchorMeta`'s:
    /// it is written by its own call, so it can be older or newer than both the
    /// record and the metadata beside it.
    pub attested_ledger: u32,
    /// Which attester address produced this list.
    pub attester: Address,
}

/// Why the admin suspended an anchor. Stored and published as its number, so the
/// list is append-only: a code never changes meaning and is never reused.
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum SuspensionReason {
    /// The anchor's `stellar.toml` no longer matches the attested `toml_hash`.
    StaleToml = 1,
    /// SEP-31 stopped answering, or lists nothing to receive.
    Sep31Down = 2,
    /// Held by the admin for a reason no probe can see.
    AdminHold = 3,
}

/// A suspension as it is stored. It is in force while the ledger's close time is
/// before `suspended_until`, and over from that second on. Nothing has to run for
/// it to end: expiry is decided on read.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Suspension {
    /// Anchor home domain the suspension applies to.
    pub domain: String,
    pub reason: SuspensionReason,
    /// Unix seconds, the unit of `env.ledger().timestamp()`.
    pub suspended_until: u64,
    /// Ledger at which the admin recorded it.
    pub suspended_ledger: u32,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Admin,
    /// The attester CONTRACT permitted to write. Not an end-user address.
    Attester,
    /// Ordered list of registered domains, for enumeration.
    Domains,
    /// One record per domain.
    Anchor(String),
    /// Observed/declared metadata for a domain, deliberately NOT inside
    /// `Anchor(String)`: writing it must not have to rewrite the record, and
    /// records that predate it must stay readable untouched.
    Meta(String),
    /// The SEP-31 receive list with its amount bounds, for a domain. Appended
    /// after `Meta` and not folded into it: a stored `AnchorMeta` is decoded by
    /// its exact set of fields, so a new field there would make every metadata
    /// entry written before it unreadable. See "Migration" in the header.
    Receive(String),
    /// The admin's suspension of a domain, if it has one. Appended, and not a
    /// field on `AnchorRecord`, for the same reason as `Receive`.
    Suspension(String),
    /// Enrolled attesters participating in quorum governance. Appended at the
    /// end of `DataKey` to preserve backwards compatibility with existing
    /// on-chain storage.
    Attesters,
    /// Minimum number of active attesters required for quorum (K). Always
    /// satisfies `1 <= quorum <= active_attesters.len()`.
    Quorum,
    /// The address proposed as the next admin, until it accepts. Appended.
    PendingAdmin,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialised = 1,
    NotInitialised = 2,
    /// `probes_passed` claimed a bit that `probes_run` did not set — i.e. the
    /// writer said a probe passed without saying it ran.
    PassedExceedsRun = 3,
    /// A bit was set outside the defined `SEP_NUMBERS` / `PROBE_NAMES` range.
    UnknownBit = 4,
    RegistryFull = 5,
    /// No record for the domain asked about — from a read, or from
    /// `put_meta`, which refuses to store metadata about a domain that has
    /// never been attested, because there would be nothing to read it against.
    NotFound = 6,
    /// More than `MAX_RECEIVE_ASSETS` asset codes in one write.
    TooManyAssets = 7,
    /// An asset code was empty, or longer than `MAX_ASSET_CODE_LEN`.
    InvalidAssetCode = 8,
    /// The same asset code appeared twice in one write.
    DuplicateAsset = 9,
    /// A country that is not `COUNTRY_CODE_LEN` uppercase ASCII letters.
    InvalidCountry = 10,
    /// A receive bound below zero. An amount cannot be negative, so this is a
    /// writer's mistake and not something an anchor could have meant.
    InvalidAmount = 11,
    /// A suspension that would already be over when it was written.
    InvalidSuspensionEnd = 12,
    /// Attempted to enroll an attester that is already active.
    AttesterAlreadyEnrolled = 13,
    /// Attempted to remove an attester that is not currently active.
    AttesterNotFound = 14,
    /// Adding another attester would exceed `MAX_ATTESTERS`.
    TooManyAttesters = 15,
    /// Quorum threshold must satisfy `1 <= threshold <= active_attesters.len()`.
    InvalidQuorum = 16,
    /// Removing this attester would drop `active_attesters.len()` below the
    /// configured quorum threshold. Lower the quorum first.
    QuorumWouldExceedAttesters = 17,
    /// No admin handover has been proposed.
    NoPendingAdmin = 18,
}

const SEP_MASK: u32 = (1u32 << SEP_NUMBERS.len()) - 1;
const PROBE_MASK: u32 = (1u32 << PROBE_NAMES.len()) - 1;

pub const fn sep_bit(sep: u32) -> Option<u32> {
    let mut i = 0;
    while i < SEP_NUMBERS.len() {
        if SEP_NUMBERS[i] == sep {
            return Some(1u32 << i);
        }
        i += 1;
    }
    None
}

pub const fn probe_bit(name: &str) -> Option<u32> {
    let mut i = 0;
    while i < PROBE_NAMES.len() {
        let a = PROBE_NAMES[i].as_bytes();
        let b = name.as_bytes();
        if a.len() == b.len() {
            let mut j = 0;
            let mut eq = true;
            while j < a.len() {
                if a[j] != b[j] {
                    eq = false;
                    break;
                }
                j += 1;
            }
            if eq {
                return Some(1u32 << i);
            }
        }
        i += 1;
    }
    None
}

/// Emitted on every accepted attestation, so indexers and dashboards can follow
/// the registry without polling every key.
///
/// ## Event Schema Version
/// - **v1** (initial): topic `("attested", domain)`, data `{ attested_ledger }`.
/// - **v2** (current): topic `("attested", domain)`, data `{ seps, toml_hash, probes_run, probes_passed, attested_ledger, attester }`.
///   Indexers can distinguish v2 from v1 by inspecting the map keys in the event data body
///   (v2 carries the full attestation payload alongside `attested_ledger`).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Attested {
    #[topic]
    pub domain: String,
    pub seps: u32,
    pub toml_hash: BytesN<32>,
    pub probes_run: u32,
    pub probes_passed: u32,
    pub attested_ledger: u32,
    pub attester: Address,
}

/// Emitted on every accepted metadata write. Separate from `Attested` because
/// the two are written by separate calls and land in separate ledgers: an
/// indexer that assumed one event per attestation would drop whichever half
/// arrived on its own.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MetaAttested {
    #[topic]
    pub domain: String,
    pub receive_assets: Vec<String>,
    pub country: Option<String>,
    pub attested_ledger: u32,
    pub attester: Address,
}

/// Emitted on every accepted receive-list write. Its own event for the reason
/// `MetaAttested` has one: it is a separate call that lands in its own ledger.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReceiveAttested {
    #[topic]
    pub domain: String,
    pub assets: Vec<ReceiveAsset>,
    pub attested_ledger: u32,
    pub attester: Address,
}

/// Emitted when the admin suspends a domain, or replaces its suspension.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Suspended {
    #[topic]
    pub domain: String,
    pub reason: SuspensionReason,
    pub suspended_until: u64,
    pub suspended_ledger: u32,
}

/// Emitted when the admin lifts a suspension. A suspension that runs out emits
/// nothing, because nothing runs: an indexer reads the end from `Suspended`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SuspensionLifted {
    #[topic]
    pub domain: String,
}

/// Emitted when the admin enrolls a new active attester.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AttesterAdded {
    #[topic]
    pub attester: Address,
    pub active_attesters: u32,
}

/// Emitted when the admin removes an active attester.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AttesterRemoved {
    #[topic]
    pub attester: Address,
    pub active_attesters: u32,
}

/// Emitted when the admin updates the quorum threshold.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QuorumUpdated {
    pub threshold: u32,
    pub active_attesters: u32,
}

/// Emitted when the admin proposes a successor.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminProposed {
    #[topic]
    pub pending_admin: Address,
}

/// Emitted when the proposed admin accepts and takes over.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminTransferred {
    #[topic]
    pub new_admin: Address,
    pub previous_admin: Address,
}

/// Emitted when the admin withdraws a proposal.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminProposalCancelled {
    #[topic]
    pub pending_admin: Address,
}

/// Load the active attester list, falling back to the single configured
/// `DataKey::Attester` for contracts upgraded from a version before quorum
/// governance existed.
fn load_attesters(env: &Env) -> Vec<Address> {
    if let Some(list) = env
        .storage()
        .instance()
        .get::<_, Vec<Address>>(&DataKey::Attesters)
    {
        return list;
    }
    let mut list = Vec::new(env);
    if let Some(attester) = env
        .storage()
        .instance()
        .get::<_, Address>(&DataKey::Attester)
    {
        list.push_back(attester);
    }
    list
}

/// Load the configured quorum threshold, defaulting to `1` for contracts
/// upgraded from a version before quorum governance existed.
fn load_quorum(env: &Env) -> u32 {
    env.storage().instance().get(&DataKey::Quorum).unwrap_or(1)
}

/// Keeps the contract instance (its `Admin`, `Attester` and `Domains`, and its
/// code) alive. Called from every path that writes instance storage.
fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

/// Keeps one anchor record alive.
fn extend_record(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

/// Validate a receive-asset list the way `put_meta` stores it: bounded in
/// count, bounded per code, no empty code, no code written twice.
///
/// Order is not checked — the list is an observation of what an anchor's own
/// `/info` endpoint returned, and re-sorting it here would silently rewrite
/// what a probe saw. Duplicates are a different matter: they make `len()` a
/// lie about how many assets an anchor receives.
fn check_receive_assets(assets: &Vec<String>) -> Result<(), Error> {
    if assets.len() > MAX_RECEIVE_ASSETS {
        return Err(Error::TooManyAssets);
    }
    for i in 0..assets.len() {
        let a = assets.get_unchecked(i);
        if a.is_empty() || a.len() > MAX_ASSET_CODE_LEN {
            return Err(Error::InvalidAssetCode);
        }
        for j in (i + 1)..assets.len() {
            if a == assets.get_unchecked(j) {
                return Err(Error::DuplicateAsset);
            }
        }
    }
    Ok(())
}

/// Validate a receive list the way `put_receive` stores it. The codes follow
/// the rules of [`check_receive_assets`]: bounded in count and length, none
/// empty, none written twice. A bound may be absent, and may not be negative.
///
/// `min_amount` above `max_amount` is NOT refused. It is what the endpoint said,
/// and a reader comparing an amount against the pair gets the right answer from
/// it: nothing fits. Correcting it here would be this registry deciding what an
/// anchor meant.
fn check_receive_list(assets: &Vec<ReceiveAsset>) -> Result<(), Error> {
    if assets.len() > MAX_RECEIVE_ASSETS {
        return Err(Error::TooManyAssets);
    }
    for i in 0..assets.len() {
        let a = assets.get_unchecked(i);
        if a.code.is_empty() || a.code.len() > MAX_ASSET_CODE_LEN {
            return Err(Error::InvalidAssetCode);
        }
        if a.min_amount.is_some_and(|v| v < 0) || a.max_amount.is_some_and(|v| v < 0) {
            return Err(Error::InvalidAmount);
        }
        for j in (i + 1)..assets.len() {
            if a.code == assets.get_unchecked(j).code {
                return Err(Error::DuplicateAsset);
            }
        }
    }
    Ok(())
}

/// Validate a declared country: absent, or exactly `COUNTRY_CODE_LEN`
/// uppercase ASCII letters. Rejecting `ngn`-style lowercase rather than
/// normalising it is deliberate — normalising here would mean two spellings of
/// the same country can be written and only one of them read back.
fn check_country(country: &Option<String>) -> Result<(), Error> {
    let Some(code) = country else {
        return Ok(());
    };
    if code.len() != COUNTRY_CODE_LEN {
        return Err(Error::InvalidCountry);
    }
    let bytes = code.to_bytes();
    for i in 0..COUNTRY_CODE_LEN {
        let b = bytes.get(i).ok_or(Error::InvalidCountry)?;
        if !b.is_ascii_uppercase() {
            return Err(Error::InvalidCountry);
        }
    }
    Ok(())
}

#[contract]
pub struct Registry;

#[contractimpl]
impl Registry {
    /// `admin` may rotate the attester and upgrade the contract. `attester` is
    /// the CONTRACT address allowed to write records.
    pub fn __constructor(env: Env, admin: Address, attester: Address) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Attester, &attester);
        env.storage()
            .instance()
            .set(&DataKey::Domains, &Vec::<String>::new(&env));
        let mut attesters = Vec::new(&env);
        attesters.push_back(attester);
        env.storage()
            .instance()
            .set(&DataKey::Attesters, &attesters);
        env.storage().instance().set(&DataKey::Quorum, &1u32);
        extend_instance(&env);
    }

    /// Record (or replace) the attestation for a domain.
    ///
    /// Restricted to the configured attester contract. Soroban lets a contract
    /// authorise its own sub-invocations, so this succeeds when the attester
    /// contract calls it and fails for everyone else — no shared secret, no
    /// signature check written by hand.
    pub fn put_anchor(
        env: Env,
        domain: String,
        seps: u32,
        toml_hash: BytesN<32>,
        probes_run: u32,
        probes_passed: u32,
        attester: Address,
    ) -> Result<(), Error> {
        let writer: Address = env
            .storage()
            .instance()
            .get(&DataKey::Attester)
            .ok_or(Error::NotInitialised)?;
        writer.require_auth();

        // Validate rather than trust. A registry that stores whatever it is
        // handed is not a source of truth, it is a mirror of its writer.
        if seps & !SEP_MASK != 0 || probes_run & !PROBE_MASK != 0 {
            return Err(Error::UnknownBit);
        }
        if probes_passed & !probes_run != 0 {
            return Err(Error::PassedExceedsRun);
        }

        let mut domains: Vec<String> = env
            .storage()
            .instance()
            .get(&DataKey::Domains)
            .unwrap_or_else(|| Vec::new(&env));

        let key = DataKey::Anchor(domain.clone());
        let is_new = !env.storage().persistent().has(&key);
        if is_new {
            if domains.len() >= MAX_DOMAINS {
                return Err(Error::RegistryFull);
            }
            domains.push_back(domain.clone());
            env.storage().instance().set(&DataKey::Domains, &domains);
        }

        let attested_ledger = env.ledger().sequence();
        let record = AnchorRecord {
            domain: domain.clone(),
            seps,
            toml_hash: toml_hash.clone(),
            probes_run,
            probes_passed,
            attested_ledger,
            attester: attester.clone(),
        };
        env.storage().persistent().set(&key, &record);
        extend_record(&env, &key);
        extend_instance(&env);

        Attested {
            domain,
            seps,
            toml_hash,
            probes_run,
            probes_passed,
            attested_ledger,
            attester,
        }
        .publish(&env);
        Ok(())
    }

    /// Record (or replace) the observed receive assets and declared country for
    /// a domain. Same writer restriction as [`Registry::put_anchor`].
    ///
    /// Written separately from the record, and requires one to exist: metadata
    /// about a domain nobody has ever attested is a claim with no facts behind
    /// it, and it would be invisible to every read that starts from `domains()`.
    ///
    /// Passing an empty `receive_assets` says the probe ran and the anchor
    /// listed nothing, which is a real finding about an anchor that advertises
    /// SEP-31. To say nothing was observed, do not call this at all — the
    /// absence of a meta entry is what `get_meta` reports as `NotFound`.
    pub fn put_meta(
        env: Env,
        domain: String,
        receive_assets: Vec<String>,
        country: Option<String>,
        attester: Address,
    ) -> Result<(), Error> {
        let writer: Address = env
            .storage()
            .instance()
            .get(&DataKey::Attester)
            .ok_or(Error::NotInitialised)?;
        writer.require_auth();

        if !env
            .storage()
            .persistent()
            .has(&DataKey::Anchor(domain.clone()))
        {
            return Err(Error::NotFound);
        }
        check_receive_assets(&receive_assets)?;
        check_country(&country)?;

        let key = DataKey::Meta(domain.clone());
        let attested_ledger = env.ledger().sequence();
        let meta = AnchorMeta {
            domain: domain.clone(),
            receive_assets: receive_assets.clone(),
            country: country.clone(),
            attested_ledger,
            attester: attester.clone(),
        };
        env.storage().persistent().set(&key, &meta);
        extend_record(&env, &key);
        extend_instance(&env);

        MetaAttested {
            domain,
            receive_assets,
            country,
            attested_ledger,
            attester,
        }
        .publish(&env);
        Ok(())
    }

    /// Record (or replace) the receive list a SEP-31 `/info` response gave for a
    /// domain: every asset it listed, each with the `min_amount` and
    /// `max_amount` it stated. Same writer restriction as
    /// [`Registry::put_anchor`], and like [`Registry::put_meta`] it needs a
    /// record to exist.
    ///
    /// Its own call and its own key, for the reasons metadata has them. A probe
    /// that could not read `/info` still gets its bitmaps on chain, the methods
    /// the deployed attester already calls keep their signatures, and no entry
    /// written before this existed has to be rewritten.
    ///
    /// An empty list says the probe ran and the anchor listed nothing. To say
    /// nothing was observed, do not call this: `get_receive` reports the missing
    /// entry as `NotFound`.
    pub fn put_receive(
        env: Env,
        domain: String,
        assets: Vec<ReceiveAsset>,
        attester: Address,
    ) -> Result<(), Error> {
        let writer: Address = env
            .storage()
            .instance()
            .get(&DataKey::Attester)
            .ok_or(Error::NotInitialised)?;
        writer.require_auth();

        if !env
            .storage()
            .persistent()
            .has(&DataKey::Anchor(domain.clone()))
        {
            return Err(Error::NotFound);
        }
        check_receive_list(&assets)?;

        let key = DataKey::Receive(domain.clone());
        let attested_ledger = env.ledger().sequence();
        let list = ReceiveList {
            domain: domain.clone(),
            assets: assets.clone(),
            attested_ledger,
            attester: attester.clone(),
        };
        env.storage().persistent().set(&key, &list);
        extend_record(&env, &key);
        extend_instance(&env);

        ReceiveAttested {
            domain,
            assets,
            attested_ledger,
            attester,
        }
        .publish(&env);
        Ok(())
    }

    /// Extend the lifetime of a record, and of the contract instance, without
    /// re-attesting. Permissionless on purpose: keeping a fact readable costs the
    /// caller a fee and changes nothing, `attested_ledger` included, so there is
    /// nothing to protect and no reason to make a dashboard ask the attester.
    ///
    /// Extends the domain's metadata entry too when it has one — it expires on
    /// its own clock, and letting it archive while the record next to it stays
    /// live would leave a domain that answers `get_anchor` but not `get_meta`.
    /// The receive list and the suspension are extended the same way, for the same
    /// reason.
    ///
    /// Cannot revive an entry that is already archived; see "Restoring an
    /// archived entry" in the header.
    pub fn bump(env: Env, domain: String) -> Result<(), Error> {
        let key = DataKey::Anchor(domain.clone());
        if !env.storage().persistent().has(&key) {
            return Err(Error::NotFound);
        }
        extend_record(&env, &key);
        let meta_key = DataKey::Meta(domain.clone());
        if env.storage().persistent().has(&meta_key) {
            extend_record(&env, &meta_key);
        }
        let receive_key = DataKey::Receive(domain.clone());
        if env.storage().persistent().has(&receive_key) {
            extend_record(&env, &receive_key);
        }
        let suspension_key = DataKey::Suspension(domain);
        if env.storage().persistent().has(&suspension_key) {
            extend_record(&env, &suspension_key);
        }
        extend_instance(&env);
        Ok(())
    }

    /// Suspend a domain until `suspended_until` (Unix seconds), or replace the
    /// suspension it has. Admin only: it is a decision, not something a probe
    /// observed, so the attester cannot write it.
    ///
    /// Needs a record to exist, like `put_meta`, and an end that is still ahead.
    pub fn suspend(
        env: Env,
        domain: String,
        reason: SuspensionReason,
        suspended_until: u64,
    ) -> Result<(), Error> {
        Self::admin(env.clone())?.require_auth();

        if !env
            .storage()
            .persistent()
            .has(&DataKey::Anchor(domain.clone()))
        {
            return Err(Error::NotFound);
        }
        if suspended_until <= env.ledger().timestamp() {
            return Err(Error::InvalidSuspensionEnd);
        }

        let key = DataKey::Suspension(domain.clone());
        let suspended_ledger = env.ledger().sequence();
        let suspension = Suspension {
            domain: domain.clone(),
            reason,
            suspended_until,
            suspended_ledger,
        };
        env.storage().persistent().set(&key, &suspension);
        extend_record(&env, &key);
        extend_instance(&env);

        Suspended {
            domain,
            reason,
            suspended_until,
            suspended_ledger,
        }
        .publish(&env);
        Ok(())
    }

    /// End a suspension early. Admin only. `NotFound` when the domain has none in
    /// force, so a mistyped domain is not reported as lifted.
    pub fn lift_suspension(env: Env, domain: String) -> Result<(), Error> {
        Self::admin(env.clone())?.require_auth();
        if Self::suspension(env.clone(), domain.clone()).is_none() {
            return Err(Error::NotFound);
        }
        env.storage()
            .persistent()
            .remove(&DataKey::Suspension(domain.clone()));
        extend_instance(&env);

        SuspensionLifted { domain }.publish(&env);
        Ok(())
    }

    /// The suspension in force for a domain right now, or `None`. `None` covers a
    /// domain that was never suspended and one whose suspension has run out.
    pub fn suspension(env: Env, domain: String) -> Option<Suspension> {
        let stored: Option<Suspension> =
            env.storage().persistent().get(&DataKey::Suspension(domain));
        stored.filter(|s| env.ledger().timestamp() < s.suspended_until)
    }

    pub fn get_anchor(env: Env, domain: String) -> Result<AnchorRecord, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Anchor(domain))
            .ok_or(Error::NotFound)
    }

    /// Observed receive assets and declared country for a domain.
    ///
    /// `NotFound` covers both "never attested" and "attested before this existed":
    /// a record written by the previous version of this contract simply has no
    /// meta entry, and inventing an empty one would report an anchor as
    /// receiving nothing when nobody has asked it yet.
    pub fn get_meta(env: Env, domain: String) -> Result<AnchorMeta, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Meta(domain))
            .ok_or(Error::NotFound)
    }

    /// Whether an anchor was OBSERVED receiving a given asset code, e.g. "does
    /// this anchor pay out NGN". Matches the stored list exactly — a caller that
    /// wants to compare `NGN` against `iso4217:NGN` is comparing two different
    /// things an anchor may well answer differently.
    pub fn receives_asset(env: Env, domain: String, code: String) -> Result<bool, Error> {
        Ok(Self::get_meta(env, domain)?.receive_assets.contains(&code))
    }

    /// The receive list observed for a domain: every asset its SEP-31 `/info`
    /// listed, each with its bounds.
    ///
    /// `NotFound` when nobody has written one, which covers every domain
    /// attested before this existed. As with `get_meta`, that is not an empty
    /// list, and it is not "no limits".
    pub fn get_receive(env: Env, domain: String) -> Result<ReceiveList, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Receive(domain))
            .ok_or(Error::NotFound)
    }

    /// The bounds observed for one asset code, e.g. "how much NGN will this
    /// anchor take". Matches the stored code exactly, like `receives_asset`.
    ///
    /// Three answers, kept apart: `NotFound` when no receive list was ever
    /// written for the domain, `None` when one was and it does not list the
    /// code, and the entry itself otherwise. The entry's bounds can each be
    /// `None` too, when the anchor listed the asset and stated no bound.
    pub fn receive_limits(
        env: Env,
        domain: String,
        code: String,
    ) -> Result<Option<ReceiveAsset>, Error> {
        let list = Self::get_receive(env, domain)?;
        for asset in list.assets.iter() {
            if asset.code == code {
                return Ok(Some(asset));
            }
        }
        Ok(None)
    }

    /// Every registered domain. Bounded by `MAX_DOMAINS`.
    pub fn domains(env: Env) -> Vec<String> {
        env.storage()
            .instance()
            .get(&DataKey::Domains)
            .unwrap_or_else(|| Vec::new(&env))
    }

    /// The SEP numbers a domain advertises, decoded — so callers never have to
    /// know the bitmap layout.
    pub fn seps_for(env: Env, domain: String) -> Result<Vec<u32>, Error> {
        let record = Self::get_anchor(env.clone(), domain)?;
        let mut out = Vec::new(&env);
        for (i, sep) in SEP_NUMBERS.iter().enumerate() {
            if record.seps & (1u32 << i) != 0 {
                out.push_back(*sep);
            }
        }
        Ok(out)
    }

    /// Ledger at which the domain was last attested. The freshness check a
    /// consumer should make before trusting anything else in the record.
    pub fn attested_at(env: Env, domain: String) -> Result<u32, Error> {
        Ok(Self::get_anchor(env, domain)?.attested_ledger)
    }

    /// How many ledgers old the attestation is, as of now.
    pub fn staleness(env: Env, domain: String) -> Result<u32, Error> {
        let at = Self::attested_at(env.clone(), domain)?;
        Ok(env.ledger().sequence().saturating_sub(at))
    }

    /// Whether the domain both advertises SEP-31 and passed the SEP-31 probe.
    /// The question an operator actually has, answered without a decoder ring.
    pub fn serves_sep31(env: Env, domain: String) -> Result<bool, Error> {
        Self::serves(env, domain, 31)
    }

    /// Whether the domain both advertises SEP-6 and passed the sep6_info probe.
    pub fn serves_sep6(env: Env, domain: String) -> Result<bool, Error> {
        Self::serves(env, domain, 6)
    }

    /// Generic query: whether the domain advertises the given SEP and passed
    /// its defined probe. Returns false for SEPs with no defined probe.
    pub fn serves(env: Env, domain: String, sep: u32) -> Result<bool, Error> {
        let r = Self::get_anchor(env, domain)?;
        let (sep_bit, probe_bit) = match sep {
            31 => (sep_bit(31), probe_bit("sep31_info")),
            6 => (sep_bit(6), probe_bit("sep6_info")),
            _ => return Ok(false),
        };
        let (Some(sb), Some(pb)) = (sep_bit, probe_bit) else {
            return Ok(false);
        };
        Ok(r.seps & sb != 0 && r.probes_passed & pb != 0)
    }

    pub fn admin(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialised)
    }

    /// The interface version of the deployed code. See [`CONTRACT_VERSION`].
    pub fn contract_version(_env: Env) -> u32 {
        CONTRACT_VERSION
    }

    /// Name the next admin. Nothing changes until that address calls
    /// [`Registry::accept_admin`], so a mistyped address cannot lock the
    /// contract. Proposing again replaces the pending address. Admin only.
    pub fn propose_admin(env: Env, new_admin: Address) -> Result<(), Error> {
        Self::admin(env.clone())?.require_auth();
        env.storage()
            .instance()
            .set(&DataKey::PendingAdmin, &new_admin);
        extend_instance(&env);
        AdminProposed {
            pending_admin: new_admin,
        }
        .publish(&env);
        Ok(())
    }

    /// Withdraw a pending proposal. Admin only.
    pub fn cancel_admin_proposal(env: Env) -> Result<(), Error> {
        Self::admin(env.clone())?.require_auth();
        let pending_admin = Self::pending_admin(env.clone()).ok_or(Error::NoPendingAdmin)?;
        env.storage().instance().remove(&DataKey::PendingAdmin);
        extend_instance(&env);
        AdminProposalCancelled { pending_admin }.publish(&env);
        Ok(())
    }

    /// Take over as admin. Only the proposed address can.
    pub fn accept_admin(env: Env) -> Result<(), Error> {
        let new_admin = Self::pending_admin(env.clone()).ok_or(Error::NoPendingAdmin)?;
        new_admin.require_auth();
        let previous_admin = Self::admin(env.clone())?;
        env.storage().instance().set(&DataKey::Admin, &new_admin);
        env.storage().instance().remove(&DataKey::PendingAdmin);
        extend_instance(&env);
        AdminTransferred {
            new_admin,
            previous_admin,
        }
        .publish(&env);
        Ok(())
    }

    /// The proposed admin, if a handover is in progress.
    pub fn pending_admin(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::PendingAdmin)
    }

    pub fn attester(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Attester)
            .ok_or(Error::NotInitialised)
    }

    /// Point the registry at a different attester contract. Admin only.
    pub fn set_attester(env: Env, attester: Address) -> Result<(), Error> {
        Self::admin(env.clone())?.require_auth();
        env.storage().instance().set(&DataKey::Attester, &attester);
        extend_instance(&env);
        Ok(())
    }

    /// Enroll a new attester in the active quorum set. Admin only.
    ///
    /// Rejects duplicates (`AttesterAlreadyEnrolled`) and enrollment past
    /// `MAX_ATTESTERS` (`TooManyAttesters`).
    pub fn add_attester(env: Env, attester: Address) -> Result<(), Error> {
        Self::admin(env.clone())?.require_auth();
        let mut attesters = load_attesters(&env);
        if attesters.contains(&attester) {
            return Err(Error::AttesterAlreadyEnrolled);
        }
        if attesters.len() >= MAX_ATTESTERS {
            return Err(Error::TooManyAttesters);
        }
        attesters.push_back(attester.clone());
        let active_attesters = attesters.len();
        env.storage()
            .instance()
            .set(&DataKey::Attesters, &attesters);
        if !env.storage().instance().has(&DataKey::Quorum) {
            env.storage().instance().set(&DataKey::Quorum, &1u32);
        }
        extend_instance(&env);

        AttesterAdded {
            attester,
            active_attesters,
        }
        .publish(&env);
        Ok(())
    }

    /// Remove an attester from the active quorum set. Admin only.
    ///
    /// Refuses the removal with `QuorumWouldExceedAttesters` if removing this
    /// attester would leave fewer active attesters than the current quorum
    /// threshold (preventing governance deadlock).
    pub fn remove_attester(env: Env, attester: Address) -> Result<(), Error> {
        Self::admin(env.clone())?.require_auth();
        let mut attesters = load_attesters(&env);
        let Some(idx) = attesters.first_index_of(&attester) else {
            return Err(Error::AttesterNotFound);
        };
        let quorum = load_quorum(&env);
        let remaining = attesters.len() - 1;
        if remaining < quorum {
            return Err(Error::QuorumWouldExceedAttesters);
        }
        attesters.remove(idx);
        env.storage()
            .instance()
            .set(&DataKey::Attesters, &attesters);
        extend_instance(&env);

        AttesterRemoved {
            attester,
            active_attesters: remaining,
        }
        .publish(&env);
        Ok(())
    }

    /// Update the quorum threshold K. Admin only.
    ///
    /// Requires `1 <= threshold <= active_attesters.len()`, returning
    /// `InvalidQuorum` otherwise so the registry can never enter a zero-quorum
    /// or deadlocked state.
    pub fn set_quorum(env: Env, threshold: u32) -> Result<(), Error> {
        Self::admin(env.clone())?.require_auth();
        let attesters = load_attesters(&env);
        let active_attesters = attesters.len();
        if threshold == 0 || threshold > active_attesters {
            return Err(Error::InvalidQuorum);
        }
        env.storage().instance().set(&DataKey::Quorum, &threshold);
        extend_instance(&env);

        QuorumUpdated {
            threshold,
            active_attesters,
        }
        .publish(&env);
        Ok(())
    }

    /// Current quorum threshold K.
    pub fn quorum(env: Env) -> u32 {
        load_quorum(&env)
    }

    /// Currently enrolled active attesters.
    pub fn active_attesters(env: Env) -> Vec<Address> {
        load_attesters(&env)
    }

    /// Count of currently enrolled active attesters.
    pub fn active_attester_count(env: Env) -> u32 {
        load_attesters(&env).len()
    }

    /// Whether `who` is currently in the active attester set.
    pub fn is_attester(env: Env, who: Address) -> bool {
        load_attesters(&env).contains(&who)
    }

    /// Replace this contract's code. Admin only.
    ///
    /// Present from the first deployment on purpose: a mainnet contract without
    /// an upgrade path is a bug you cannot fix, and retrofitting one is not
    /// possible after the fact.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) -> Result<(), Error> {
        Self::admin(env.clone())?.require_auth();
        env.deployer()
            .update_current_contract(ContractExecutable::Wasm(new_wasm_hash));
        Ok(())
    }
}

mod test;

#[cfg(test)]
extern crate std;

mod prop_test;
