# Receipts: guide for businesses and wallets

- **Status**: Design. This guide describes how a sending business or wallet will
  turn receipts on, once the pieces it names are built. **Receipts cannot be
  switched on end to end yet.** Each section says what exists today and which
  open issue adds the rest. The guide will be updated as those issues land, until
  a reader can enable receipts from it alone.
- **Issue**: [#960](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/960)
- **Design reference**: [RFC 0005, signed transfer receipts](rfcs/0005-signed-receipts.md)

## What you get

A **receipt** is the receiving anchor's own signed statement about one transfer:
what it received, what it paid out, the fee, and the final status. SEP-6, SEP-24
and SEP-31 already require an anchor that sends status callbacks to sign them with
the key behind `SIGNING_KEY` in its `stellar.toml`. The engine keeps that signed
body instead of throwing it away, checks it, and turns it into one receipt shape
for all three SEPs.

With receipts on, your business can show a partner, an auditor or a regulator
what the anchor itself said happened, and not only your own logs. The anchor
installs nothing from this project. Receipts never move money and never change
who holds it.

## What exists today

| Piece                                          | State                                                                                                                                                                               |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Receipt type and schema (`@corridor/receipts`) | Built: `Receipt`, `parseReceipt`, the provenance values (#842).                                                                                                                     |
| Signature check (`@corridor/receipts`)         | Built: `verifyReceiptSignature(payload, signature, publicKey)` (#845).                                                                                                              |
| SEP-31 callback route in the service           | Built, but not for receipts: `POST /callbacks/sep31/:corridorId` checks the anchor's signature and wakes the waiting run. It does not keep the body, so no receipt is produced yet. |
| Receipts contract (`contracts/receipts`)       | Built: `bind_key`, `submit`, `get_receipt`, `receipts_for` (#890, #898). On testnet, see [the receipt demo](../examples/receipt-demo/README.md). Not deployed for production use.   |
| Receipt storage                                | Built: a `ReceiptSink` on `EngineDeps.receipts`, no-op by default (#923), and a Postgres store.                                                                                     |
| Service endpoints                              | Built: `GET /payments/:key/receipt` (#931) and `GET /receipts` (#932).                                                                                                              |
| Per-run callback URLs for receipts             | Not built: #855, #859, #864.                                                                                                                                                        |
| CLI commands                                   | Built: `receipt show`, `receipt verify`, `receipt submit`, `receipts list` and `keys check`.                                                                                        |

## Turning receipts on

These are the steps a business will follow. Names marked _planned_ come from the
open issues and may change before they ship.

### 1. Give anchors a public address to call back

An anchor can only push a signed status update to a URL it can reach. Your
service needs a public HTTPS base URL, for example `https://payments.example.com`.

The service will build one callback URL per run, with an unguessable random token,
and hand it to the anchor: on the SEP-31 `PUT /transactions/:id/callback`, or as
`on_change_callback` for SEP-6 and SEP-24 (#859). The token is what ties a
callback to your run, so it is never reused.

_Planned_ endpoint (#855): `POST /callbacks/:sep/:token`.

If your service cannot be reached from the internet, see
[Without a public endpoint](#without-a-public-endpoint).

### 2. Configure the service

_Planned_ configuration (#864), with safe defaults:

| Setting          | What it does                                                                             |
| ---------------- | ---------------------------------------------------------------------------------------- |
| Enable flag      | Turns the callback receiver on. Off by default.                                          |
| Public base URL  | The HTTPS address anchors call, used to build each run's callback URL.                   |
| Freshness window | How old a callback's signed timestamp may be before it is rejected as stale or replayed. |

The exact setting names are fixed in #864. Until then, there is nothing to
configure.

### 3. Choose where receipts are stored

The engine hands each receipt to a `ReceiptSink` you inject on
`EngineDeps.receipts`, the same way you inject `metrics` (#923). The default
keeps nothing. For production, the service stores receipts append-only in its
Postgres run store (#929), keeping the anchor's raw body byte for byte: the
signature covers those exact bytes, so a re-serialised body no longer verifies.

### 4. Read receipts back

Service endpoints:

| Endpoint                     | Returns                                                   |
| ---------------------------- | --------------------------------------------------------- |
| `GET /payments/:key/receipt` | The receipt for one payment, with its provenance (#931).  |
| `GET /receipts`              | A paginated list, filterable by anchor and status (#932). |

CLI commands:

| Command                                    | What it does                                             |
| ------------------------------------------ | -------------------------------------------------------- |
| `corridor receipt show <runId>`            | Prints the receipt for one run (#934).                   |
| `corridor receipt verify <file\|hash>`     | Checks a receipt and prints each check (#933).           |
| `corridor receipts list --anchor <domain>` | Lists receipts from one anchor (#936).                   |
| `corridor keys check <domain>`             | Checks an anchor's published signing key (#937).         |
| `corridor receipt submit <runId>`          | Publishes one receipt on chain, with `--dry-run` (#935). |

### 5. Optionally publish on chain

Publishing a receipt on chain is opt-in for each business and off by default.
The business submits with its own key; the project never signs for it (#925,
#935). The receipts contract accepts a receipt only if the anchor key bound to
that domain signed the exact bytes.

What may go on chain is proposed in
[receipts-privacy.md](receipts-privacy.md) (#957) and still needs sign-off. Until
then, do not publish receipts from real customers.

## What each provenance means

Every receipt carries a provenance, shown wherever the receipt is shown. Read it
before you rely on a receipt.

| Provenance        | Where it comes from                                                                 | What it proves                                                      |
| ----------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `anchor-signed`   | The anchor's `SIGNING_KEY` signed this exact body, today through a status callback. | The anchor cannot later deny saying it.                             |
| `zk-notarized`    | A TLS notary proof shows the anchor's server returned this body.                    | Only as much as you trust the notary. Research only for now (#919). |
| `sender-recorded` | Your business recorded it, for example a quote hash committed before paying (#928). | When you knew it, nothing more.                                     |
| `unsigned`        | A poll snapshot the anchor did not sign.                                            | Your word only.                                                     |

A receipt that fails any check is kept with the reason and is never shown as
signed.

## Without a public endpoint

A business that cannot accept inbound callbacks still gets receipts, but weaker
ones. The engine keeps each poll result as an `unsigned` receipt. If the anchor
signs its `GET /transaction` responses, as the draft SEP proposes, those become
`anchor-signed` too (#917). Most anchors do not do this yet.

## Before you rely on it

- **Check that the anchor signs.** A receipt is only `anchor-signed` if the anchor
  sends signed callbacks to you. SDF's test anchor sent no
  callbacks when this was checked (#949, see
  [testanchor-callbacks.md](testanchor-callbacks.md)).
- **Failed transfers get receipts too.** Error, refunded and expired transfers
  produce receipts, so the record does not only show successes (#926).
- **The fair rate is context.** A receipt can also show the rate a public oracle
  reported; it never by itself says an anchor overcharged. See
  [RFC 0005 §6, the fair rate](rfcs/0005-signed-receipts.md#6-the-fair-rate).
