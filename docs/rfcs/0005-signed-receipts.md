# RFC 0005: Signed transfer receipts

- Status: proposed
- Issues: [#833](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/833) to [#960](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/960) (the map is at the end)
- Builds on: [RFC 0004](0004-smart-router.md) (smart router), [docs/lane-records.md](../lane-records.md) (binding a domain to its signing key)
- Related: [RFC 0003](0003-sep24-interactive-handoff.md) (SEP-24 handoff), [docs/threat-model.md](../threat-model.md), [docs/custody.md](../custody.md)

## Summary

After a payment, the sending business has no record it can show anyone else of
what the receiving anchor promised and what it delivered. It has its own logs,
which only it vouches for.

The anchor already says what it delivered, and signs it. SEP-6, SEP-24 and
SEP-31 all require an anchor that sends a status callback to sign it with the
key behind `SIGNING_KEY` in its `stellar.toml`. Today the client checks that
signature, if it checks at all, and throws it away.

This RFC keeps it. A **receipt** is the anchor's signed statement about one
transfer, normalised into one shape across the three SEPs, checked off chain
by the engine and optionally on chain by a new Soroban contract, and set
against a public reference exchange rate. It works with every anchor type the
engine supports, and it needs nothing installed on the anchor's side.

Where an anchor does not sign, the receipt says so. Where today's SEPs cannot
express something a receipt needs (signed poll responses, signed quotes), a
draft SEP proposes it.

Nothing here changes who holds money. The project stays non-custodial.

## Why

- **Regulators want ex-ante vs ex-post.** The OECD's 2026 guidance asks
  providers to state the FX mark-up against a reference rate and to compare
  upfront estimates with what was actually paid
  ([OECD](https://www.oecd.org/content/dam/oecd/en/topics/policy-sub-issues/financial-consumer-protection/Guidance-enhancing-transparency-retail-cross-border-payments-remittances.pdf)).
  CGAP notes that with stablecoins "the true all-in cost … is only knowable
  after the fact"
  ([CGAP](https://www.cgap.org/sites/default/files/publications/slidedeck/Stablecoins%20in%20IMT_final.pdf)).
- **Nobody else can vouch for an anchor.** SDF's anchor directory states that
  SDF "does not independently review, validate, or verify" anchor information
  ([SDF](https://stellar.org/blog/developers/anchor-directory-guide-finding-interoperable-asset-issuers-on-off-ramps-stellar)).
  A receipt does not need anyone to vouch: it is the anchor's own signature.
- **Our own gap.** The engine has completed a payment only against the
  self-hosted reference anchor (ROADMAP, Phase 1). A receipt signed by an
  outside anchor is the strongest evidence that a lane works.

## Roles and custody (unchanged from RFC 0004)

```
Sender ──▶ SENDING BUSINESS ──USDC on Stellar──▶ RECEIVING ANCHOR ──▶ Recipient
           runs corridor-in-a-box               runs its own SEP server,
           with its own key and licence         signs status callbacks
                    │                                   │
                    └──── receives and keeps ◀──────────┘
                          the signed callback
```

- **Receiving anchor**: signs status callbacks, as its SEP already requires.
  It installs nothing from this project.
- **Sending business**: runs the engine, receives the callbacks, keeps the
  receipts, and decides whether to publish any on chain, signing with its own
  key.
- **This project**: publishes the software, the receipts contract and the
  attester that binds each anchor domain to its signing key. It never holds
  funds, never holds a customer's key, and never signs a receipt.

## What the SEPs already give us

Checked against the specifications on 2026-12-16:

| SEP                    | How the client asks for updates                                 | Signed?                                    |
| ---------------------- | --------------------------------------------------------------- | ------------------------------------------ |
| SEP-6 (v4.3.0)         | `on_change_callback` on the deposit or withdraw request         | Yes, "Callback signature" section          |
| SEP-24 (v3.8.0)        | `on_change_callback` (or `callback`) on the interactive request | Yes, URL callbacks only, not `postMessage` |
| SEP-31 (v3.1.0)        | `PUT /transactions/:id/callback`                                | Yes, required since v1.9.0                 |
| SEP-38 (v2.5.1, Draft) | none: a quote is a `POST /quote` response                       | No                                         |
| All of the above       | `GET /transaction(s)` polling                                   | No                                         |

The three callback signatures are the same scheme:

- Header `Signature: t=<timestamp>, s=<base64 signature>` (the older
  `X-Stellar-Signature` is deprecated but still accepted).
- Signed payload: `<timestamp>.<host>.<body>`, where `host` is the host the
  callback is sent to and `body` is the raw request body, which is the SEP's
  transaction object.
- Key: the ed25519 key behind `SIGNING_KEY` in the anchor's `stellar.toml`.

Two consequences shape this design. The signature binds the receiving host, so
a receipt is tied to the business that received it and cannot be relayed as
someone else's. And it covers the raw bytes, so a verifier must keep the body
exactly as it arrived.

The SDF Anchor Platform documents that it signs callbacks for SEP-6, SEP-24 and
SEP-31 ([AP callback signing](https://developers.stellar.org/docs/platforms/anchor-platform/admin-guide/events/integration#callback-signing)).
Whether a given anchor sends callbacks to a client it has not registered is not
known yet; [#949](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/949)
finds out for SDF's public test anchor.

## Decisions

| #   | Decision                                                                                                                                                  |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | A receipt is the anchor's own signed statement. We never sign one on an anchor's behalf, and a receipt we cannot tie to the anchor's key says so.         |
| D2  | One receipt shape for SEP-6, SEP-24 and SEP-31. The raw signed body is always kept next to the normalised fields.                                         |
| D3  | Every receipt carries a provenance: `anchor-signed`, `zk-notarized`, `sender-recorded` or `unsigned`. It is shown wherever the receipt is shown.          |
| D4  | Off-chain verification ships first and is enough on its own. On-chain publication is opt-in per business and off by default.                              |
| D5  | The attester binds each domain to its `SIGNING_KEY`, as `docs/lane-records.md` proposes. The receipts contract trusts that binding and nothing else.      |
| D6  | Failed, refunded and expired transfers get receipts too. A record that only shows successes is not evidence.                                              |
| D7  | The fair rate comes from a public oracle, names its source and time, and never by itself labels an anchor as overcharging.                                |
| D8  | No field goes on chain until the privacy review ([#957](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/957)) has decided which fields may. |
| D9  | Gaps in today's SEPs are proposed as a draft SEP, "Signed transfer receipts", not worked around with project-specific formats.                            |
| D10 | Receipts never rank anchors publicly. A business may use its own receipts as routing evidence (RFC 0004), off by default.                                 |

## 1. The receipt

```ts
type Provenance = "anchor-signed" | "zk-notarized" | "sender-recorded" | "unsigned";

interface Receipt {
  readonly id: string; // sha256 of the signed body bytes, hex
  readonly sep: 6 | 24 | 31;
  readonly anchorDomain: string;
  readonly transactionId: string; // the anchor's id
  readonly kind: string; // "deposit" | "withdraw" | "receive" | "*-exchange"
  readonly status: string; // the SEP's own status value
  readonly amountIn?: Money;
  readonly amountOut?: Money;
  readonly amountFee?: Money;
  readonly quoteId?: string;
  readonly stellarTransactionId?: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
  readonly provenance: Provenance;
  readonly evidence: {
    readonly rawBody: Uint8Array; // exactly as received
    readonly host: string; // the host the callback was sent to
    readonly timestamp: number; // from the Signature header
    readonly signature?: Uint8Array;
    readonly signingKey?: string; // G... key the signature verified against
  };
  readonly promised?: Money; // from the quote, when there was one
  readonly reference?: ReferenceRate; // section 6
}
```

Amounts use `Money` from `@corridor/types`, never floats. The field mapping from
each SEP's transaction object is part of the SEP draft
([#834](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/834)); a
field a SEP does not provide is left empty, never guessed.

## 2. Provenance

| Value             | Meaning                                                                                       | How strong                                  |
| ----------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `anchor-signed`   | The anchor's `SIGNING_KEY` signed this body (callback today, poll response per the SEP draft) | The anchor cannot later deny it             |
| `zk-notarized`    | A TLS notary proof shows the anchor's server returned this body                               | Trusts the notary; research only for now    |
| `sender-recorded` | The sending business recorded it, for example a quote hash committed before paying            | Shows when the sender knew it, nothing more |
| `unsigned`        | A poll snapshot with no signature                                                             | The sender's word only                      |

## 3. Collecting receipts

Per payment, the engine collects whatever the anchor offers, strongest first:

1. **Push.** The engine gives the anchor a per-run callback URL with an
   unguessable token: SEP-31 by `PUT /transactions/:id/callback`, SEP-6 and
   SEP-24 by `on_change_callback`. The service receives, verifies and stores
   each callback append-only, and never moves a run backwards on a late one.
2. **Signed pull.** When the anchor signs `GET /transaction` responses (a
   proposal in the SEP draft), poll results become `anchor-signed` too. This is
   what a business without a public callback endpoint needs.
3. **Unsigned pull.** Otherwise poll results are kept as `unsigned` snapshots,
   which is what the engine effectively relies on today.
4. **Notarized pull.** A design spike, not a commitment
   ([#919](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/919)).

SEP-24 has no adapter in the engine yet. Issues #875 to #882 add one, following
RFC 0003, so that the cash-out route from RFC 0004 can produce receipts.

## 4. Verifying off chain

`@corridor/receipts` does the work the engine, service, CLI and web page share:

1. Parse the `Signature` header (or the deprecated one).
2. Rebuild `<timestamp>.<host>.<body>` from the raw bytes. Never re-serialise
   parsed JSON.
3. Resolve the domain's key from its `stellar.toml`, cached, keeping the
   previous key through a rotation window.
4. Verify ed25519. Reject a timestamp outside the freshness window and a
   signature already seen.
5. Normalise to a `Receipt` and record the provenance.

A receipt that fails any step is stored with the reason and never shown as
signed.

## 5. On chain: the receipts contract

A separate contract, so a flaw in it cannot touch the registry. Interface
sketch:

```rust
// Written by the attester role, as in docs/lane-records.md.
fn bind_key(env, domain: String, key: BytesN<32>);
fn rotate_key(env, domain: String, new_key: BytesN<32>, overlap_ledgers: u32);

// Anyone may submit; it succeeds only if the bound key signed the bytes.
fn submit(env, domain: String, timestamp: u64, host: String,
          body: Bytes, signature: BytesN<64>) -> BytesN<32>; // returns sha256(body)

fn get_receipt(env, id: BytesN<32>) -> Option<ReceiptRecord>;
fn receipts_for(env, domain: String, cursor: u32, limit: u32) -> Vec<ReceiptRecord>;
```

- `submit` rebuilds the payload and calls `ed25519_verify` against the key bound
  to `domain` at that time. A duplicate id, a stale timestamp against ledger
  time, or a key outside its validity window is rejected.
- Storage keeps a compact record. Which fields it keeps, and whether the body
  goes in an event, waits for D8.
- The attester binding is the trust root. A dishonest attester could bind a
  false key and accept forged receipts for that domain, which is the same trust
  the registry already places in it. Anyone can check a binding by fetching the
  domain's `stellar.toml`, and `corridor keys check <domain>` does exactly that.
  Multiple attesters ([docs/registry-quorum.md](../registry-quorum.md)) reduce
  this before mainnet.
- Body size is limited by the transaction budget; #899 measures it on testnet
  and sets the limit.
- New contract code starts on soroban-sdk 30. Mainnet deployment is a
  maintainer decision, as for the registry.

## 6. The fair rate

A receipt can carry a reference: the exchange rate a public oracle reported
when the transfer completed, with its source, ledger and time. From it come
three numbers a non-engineer can read: **promised**, **delivered** and
**fair**, and an all-in cost percentage computed the way the World Bank's
Remittance Prices Worldwide computes it.

The first source is Reflector's fiat FX feed
([docs](https://reflector.network/docs)). Its availability on testnet, its
decimals and its retention are recorded in #908 before any code depends on
them. Caveats:

- For currencies with a parallel market, an official mid-market rate can
  understate what a recipient could get elsewhere. Such currencies carry a
  caveat flag (#913).
- With no reference available, the receipt says "no reference", not a guess.
- The fair rate is context for a reader. It is never used, on its own, to call
  an anchor's price unfair (D7).

## 7. Privacy (open)

A transaction object can carry customer identifiers, refund details and
external references. Anything put on chain is public and permanent.

Verifying a signature on chain needs the signed bytes in the transaction, which
makes them public. So there is a real choice, which #957 decides before any
contract stores anything:

1. **Verify off chain, publish a hash.** The chain holds the receipt id and a
   few agreed fields. Anyone with the body can check it; the body itself is not
   published.
2. **Verify on chain with the full body.** Strongest public check, and the body
   is public. Only acceptable for fields the review clears.
3. **A redacted receipt the anchor signs.** The anchor signs a minimal receipt
   object with no personal data. This needs the SEP draft and anchor adoption.

[docs/receipts-privacy.md](../receipts-privacy.md) classifies every field and proposes
option 1, with option 3 as the goal.

Until #957 is decided, the contract work proceeds on testnet with synthetic
bodies from the mock anchor only.

## 8. The draft SEP

Issues #833 to #840 write "Signed transfer receipts" as a draft in
`docs/sep-drafts/`, for later discussion in `stellar/stellar-protocol`. It
proposes:

- one receipt object and field mapping across SEP-6, SEP-24 and SEP-31;
- the canonical bytes that are signed and hashed;
- an optional signature on `GET /transaction` responses, using the callback
  scheme, bound to the authenticated account;
- an optional signature on SEP-38 `POST /quote` responses, linked by `quote_id`;
- key discovery and rotation rules, so old receipts stay verifiable;
- shared test vectors.

Everything in it is optional and backward compatible. Anchors on the Anchor
Platform already sign callbacks, so adopting it is a small change. Posting it
to `stellar/stellar-protocol` is a public step the maintainers take, not part
of any issue.

## 9. Threats

The full list goes in `docs/threat-model.md` (#956). The main ones:

| Threat                             | Mitigation                                                                  |
| ---------------------------------- | --------------------------------------------------------------------------- |
| Forged receipt                     | Signature against the bound key; any changed byte fails                     |
| Replayed callback                  | Timestamp window, seen-signature store, duplicate id rejected on chain      |
| Receipt relayed as someone else's  | The signed payload includes the receiving host                              |
| Anchor key compromised             | Rotation with a validity window; receipts after the compromise are disputed |
| False key bound by the attester    | Public, checkable binding; multiple attesters before mainnet                |
| Oracle manipulation or stale price | Source and time recorded; no verdict on an anchor from the oracle alone     |
| Callback flood                     | Per-domain rate limit                                                       |
| Personal data published            | D8 and #957                                                                 |

## Not in scope

- Holding funds, bonds or escrow for anchors. That would make the project
  custodial.
- Ranking or scoring anchors publicly.
- Triggering refunds. No SEP gives the sender that power (ROADMAP, Phase 2).
- A consumer app. The web pages show receipts; the product is the engine.

## Open questions

1. Does SDF's test anchor send signed callbacks to a client it has not
   registered? (#949)
2. Which receipt fields may go on chain? (#957)
3. Reuse `SIGNING_KEY` for receipts, or a separate optional key? (#838)
4. JCS (RFC 8785) or raw bytes as the canonical form for the SEP draft's signed
   poll responses and quotes? (#835)
5. Is there a Reflector fiat feed on testnet? (#908)

## Issue map

| Group             | Issues      |
| ----------------- | ----------- |
| SEP draft         | #833 – #840 |
| Core package      | #841 – #854 |
| Callback receiver | #855 – #864 |
| Collect receipts  | #865 – #882 |
| Mock anchor       | #883 – #886 |
| Contract          | #887 – #902 |
| Registry          | #903 – #906 |
| Fair rate         | #907 – #916 |
| Pull mode         | #917 – #922 |
| Engine            | #923 – #932 |
| CLI               | #933 – #938 |
| Web               | #939 – #948 |
| Testnet proof     | #949 – #954 |
| Docs              | #955 – #960 |
