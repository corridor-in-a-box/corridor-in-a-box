# Glossary

Plain, one-sentence definitions of key terms used across `corridor-in-a-box` and Stellar cross-border payments.

---

### Core Concepts

- **Anchor**: A licensed financial entity or gateway that bridges off-chain banking systems and the on-chain Stellar network.
- **Corridor (or Lane)**: A configured payment route between a source currency/jurisdiction and a destination currency/jurisdiction operated by specific anchors.
- **Manifest**: A YAML file defining a corridor's endpoints, assets, compliance methods, and settlement rules without requiring code changes.
- **Bridge Asset**: An on-chain digital currency (such as USDC) used as an intermediate settlement asset between the sending anchor and receiving anchor.
- **Settle Leg**: The native Stellar transaction that transfers the bridge asset from the sender's account to the receiving anchor's deposit address.
- **Reconciliation**: The automated process where the engine polls the receiving anchor until the final fiat payout is confirmed completed.
- **Idempotency**: A safety guarantee ensuring that retrying a payment request with the same idempotency key never creates duplicate payouts or double spends.
- **Circuit Breaker**: An automated safety mechanism that halts new payments on a failing corridor after consecutive anchor errors.
- **Registry**: An on-chain Soroban contract that stores tamper-evident, verifiable conformance facts and probe history for anchors.
- **Attestation**: A signed, timestamped record on the Soroban registry proving that an anchor was tested and verified against Stellar standards.

---

### Standards & Protocols

- **SEP (Stellar Ecosystem Proposal)**: A public, community-governed technical standard specifying interoperability rules on Stellar.
- **SEP-1**: The standard defining `stellar.toml`, a discovery file hosted at `/.well-known/stellar.toml` describing an anchor's published capabilities and endpoints.
- **SEP-6**: A protocol for deposit and withdrawal where an anchor handles asset transfers directly through programmatic API requests.
- **SEP-10**: A cryptographic challenge-response authentication standard using Stellar keypairs to issue JSON Web Tokens (JWTs) for API access.
- **SEP-12**: A standardized KYC protocol allowing anchors to collect customer identification and compliance data programmatically.
- **SEP-24**: An interactive deposit and withdrawal standard where an anchor presents a hosted web view to the user for compliance and payout details.
- **SEP-31**: The cross-border remittance protocol enabling direct, business-to-business payments between sending and receiving financial institutions.
- **SEP-38**: The Anchor RFQ (Request for Quote) standard for querying indicative prices and locking firm exchange rates between assets.

---

### Routing & Quotation

- **RouteResolver**: The pluggable routing interface that selects the appropriate destination anchor and execution parameters for a payment intent.
- **RoutePlanner**: The component that evaluates available corridors, filters out inactive or non-compliant options, and presents ranked choices.
- **Locked Price**: A guaranteed exchange rate backed by a firm SEP-38 quote with a fixed expiration window (`expiresAt`).
- **Indicative Price**: A prevailing market exchange rate queried from an anchor's live price feed when a firm guaranteed quote is unavailable.
- **Estimated Price**: A fallback price projection calculated from historical rates when an anchor publishes neither firm quotes nor a live price feed.
- **Pre-Settle Gate**: A mandatory verification check performed immediately before broadcasting on-chain funds to confirm anchor acceptance.

---

### Receipts

Terms from [RFC 0005, signed transfer receipts](rfcs/0005-signed-receipts.md).

- **Receipt**: The receiving anchor's statement about one transfer, kept exactly as received together with its details in one common shape.
- **Provenance**: The label on a receipt that says where it came from and so how much it can be trusted.
- **anchor-signed**: The provenance of a receipt whose exact text the anchor signed with its signing key.
- **zk-notarized**: The provenance of a receipt that a TLS notary proof vouches for, which is research only for now.
- **sender-recorded**: The provenance of a record the sending business wrote down itself, such as a quote hash committed before paying.
- **unsigned**: The provenance of a receipt nobody signed, which is only the sender's word.
- **Signing Key**: The public key an anchor publishes as `SIGNING_KEY` in its `stellar.toml`, used to check what the anchor signed.
- **Key Binding**: The attester's record on chain of which signing key belongs to which anchor domain.
- **Attester**: The account trusted to write facts about anchors on chain, including key bindings.
- **Rotation Window**: The period after an anchor changes its signing key during which the previous key is still accepted.
- **Status Callback**: A message an anchor sends to the business when a transfer changes state, signed with its signing key.
- **Raw Body**: The exact bytes of a callback as they arrived, which must be kept unchanged for the signature to verify.
- **Freshness Window**: How old a signed timestamp may be before a callback is rejected.
- **Replay**: Sending a genuine signed message a second time to have it counted again.
- **TLS Notary**: A third party that helps prove a server really sent a particular response over an encrypted connection.
- **Receipts Contract**: A Soroban contract that stores a record of a receipt only if the key bound to the anchor's domain signed it.
- **Oracle**: A service that publishes outside data, such as exchange rates, where a contract or program can read it.
- **Reference Rate**: A public exchange rate, with its source and time, used as a yardstick for a transfer.
- **Fair Rate**: The reference rate at the time a transfer completed, which shows what the recipient would have got and is not a price anyone offered.
- **Mid-Market Rate**: The midpoint between the buying and selling price of a currency.
- **Parallel Market**: An unofficial exchange market where a currency trades at a rate that differs from the official one.
- **FX Mark-Up**: How much worse the exchange rate a customer got is than the reference rate.
- **All-In Cost**: Everything a transfer cost, fees and exchange rate together, as a percentage.
- **Ex-Ante and Ex-Post**: What was estimated before a payment compared with what actually happened after it.
