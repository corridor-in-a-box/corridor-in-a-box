//! The reference price read from Reflector's mainnet fiat feed, not `MockOracle`.
//!
//! `fixtures/reflector-fiat.json` holds the feed's code and storage at one mainnet
//! ledger. Kanatoko replays it here without a network. To take it again, run
//! `cargo test -p corridor-receipts refresh_fixture -- --ignored`, then `pnpm format`.

use super::*;
use kanatoko::{mainnet, ScenarioFork};
use soroban_sdk::testutils::Ledger as _;

const FIXTURE: &str = "fixtures/reflector-fiat.json";
/// Reflector's fiat feed on mainnet: base USD.
const FEED: &str = "CBKGPWGKSKZF52CFHMTRR23TBWTPMRDIYZ4O2P5VS65BMHYH4DXMCJZC";
const NGN: &str = r#"{"status":"completed","amount_out_asset":"iso4217:NGN"}"#;
const WEEK: u64 = 7 * 24 * 60 * 60;

/// Submits `body` with the feed as oracle; returns what was stored and what the feed says.
fn submit_with_feed(
    fork: &ScenarioFork,
    body: &str,
    code: &str,
) -> (Option<ReferencePrice>, PriceData) {
    let f = setup_in(fork.env().clone());
    let feed = fork.contract(FEED);
    f.client.set_oracle(&Some(feed.clone()));
    bind_signing_key(&f, &domain(&f.env), 1);
    let id = submit_signed(&f, &domain(&f.env), 1, "business.example", body, 1);
    let asset = Asset::Other(Symbol::new(&f.env, code));
    let quoted = OracleClient::new(&f.env, &feed).lastprice(&asset).unwrap();
    (f.client.get_reference(&id), quoted)
}

fn replay(scenario: impl Fn(&ScenarioFork)) {
    mainnet().cache(FIXTURE).offline().run(scenario).unwrap();
}

#[test]
fn stores_the_mainnet_feeds_price() {
    replay(|fork| {
        for (body, code) in [(BRL, "BRL"), (NGN, "NGN")] {
            let (reference, quoted) = submit_with_feed(fork, body, code);
            let reference = reference.expect("the feed lists this currency");
            assert_eq!(reference.oracle, fork.contract(FEED));
            assert_eq!(reference.currency, Symbol::new(fork.env(), code));
            assert_eq!(reference.price, quoted.price);
            assert_eq!(reference.decimals, 14);
            assert_eq!(reference.timestamp, quoted.timestamp);
        }
    });
}

/// A week after its last update the feed still answers with that price, so the stored
/// timestamp is the only sign that a reading is stale.
#[test]
fn a_price_from_a_stopped_feed_keeps_its_own_timestamp() {
    replay(|fork| {
        let last_update = submit_with_feed(fork, BRL, "BRL").1.timestamp;
        fork.env().ledger().set_timestamp(last_update + WEEK);
        let (reference, _) = submit_with_feed(fork, NGN, "NGN");
        assert_eq!(reference.unwrap().timestamp, last_update);
    });
}

#[test]
#[ignore = "reads mainnet and rewrites the fixture"]
fn refresh_fixture() {
    mainnet()
        .cache(FIXTURE)
        .refresh()
        .run(|fork| {
            for (body, code) in [(BRL, "BRL"), (NGN, "NGN")] {
                submit_with_feed(fork, body, code);
            }
        })
        .unwrap();
}
