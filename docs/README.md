# Documentation index

This directory contains technical guides, architecture specifications, and
operational runbooks for `corridor-in-a-box`.

## Guides & Architecture

| Document                                                                        | Purpose                                                                                                                                                                                                                 |
| :------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[Route planner guide](route-planner.md)**                                     | How a route is chosen: the planner steps, the three price labels, ranking and fallback rules, route types, and custom planners, with a [sequence diagram](route-planner.md#from-plan-to-reconciliation) of one payment. |
| **[RouteResolver modules](route-resolver.md)**                                  | The routing seam in code: interface contract, deploy-time module loading, and test conformance.                                                                                                                         |
| **[Adapters](adapters.md)**                                                     | End-to-end third-party adapter integration tutorial and `AnchorAdapter` contract for SEP-31, SEP-6, and bespoke APIs.                                                                                                   |
| **[Operations runbook](operations.md)**                                         | Deploying, monitoring, Prometheus metrics, circuit breakers, and key rotation.                                                                                                                                          |
| **[Threat model](threat-model.md)**                                             | Security architecture, boundaries, assets, threat actors, and mitigations.                                                                                                                                              |
| **[Testanchor callbacks](testanchor-callbacks.md)**                             | Dated finding: SDF's test anchor sends no callbacks to a client it has not registered.                                                                                                                                  |
| **[Receipts, in plain words](receipts.md)**                                     | What a receipt is, who produces and checks it, and what it does not prove.                                                                                                                                              |
| **[zkTLS receipts](zktls-receipts.md)**                                         | Spike: notary options and what they must be trusted for, for anchors that sign nothing.                                                                                                                                 |
| **[Receipts: privacy](receipts-privacy.md)**                                    | What a signed receipt reveals, field by field, and the proposal for what may go on chain.                                                                                                                               |
| **[Key management](key-management.md)**                                         | Keeping distribution account signing seeds out of memory via KMS / HSM vaults.                                                                                                                                          |
| **[Receipts: a guide for anchors](receipts-for-anchors.md)**                    | Making your signed status callbacks verifiable: enable signing, publish the key, rotate it safely.                                                                                                                      |
| **[SEP coverage](sep-coverage.md)**                                             | Protocol scope: why the engine targets SEP-31, where SEP-6 fits, and why SEP-24 is excluded from unattended runs.                                                                                                       |
| **[Mainnet registry](mainnet-registry.md)**                                     | Soroban attestation registry and attester contract deployment on Stellar Mainnet.                                                                                                                                       |
| **[Deployment rehearsal](deploy-rehearsal.md)**                                 | Testnet run of `pnpm deploy:registry` with a 2-of-3 admin, with transaction links.                                                                                                                                      |
| **[Registry metadata](registry-metadata.md)**                                   | Structured anchor metadata schema and indexing across the fleet.                                                                                                                                                        |
| **[Registry quorum](registry-quorum.md)**                                       | Decentralized multi-attester consensus and multisig governance.                                                                                                                                                         |
| **[Why not Anchor Platform?](why-not-anchor-platform.md)**                      | Architectural positioning vs. SDF's Anchor Platform reference server.                                                                                                                                                   |
| **[Claimable balance settlement spike](claimable-balance-settlement-spike.md)** | Technical analysis of conditional settlement via Stellar claimable balances.                                                                                                                                            |
| **[Custody](custody.md)**                                                       | Who holds the money at each step of a payment; the project never holds funds or a key that can move them.                                                                                                               |
| **[Rate history](rate-history.md)**                                             | Rate sources, collection cadence, daily summaries and the minimum-data rule behind `estimated` prices.                                                                                                                  |
| **[Fair rate on receipts](receipts-fair-rate.md)**                              | Design note: promised, delivered and fair amounts on a receipt, all-in cost, a worked example and caveats.                                                                                                              |
| **[Receipts integration](receipts-integration.md)**                             | Design: turning on signed transfer receipts as a business or wallet, and what each provenance means.                                                                                                                    |
| **[Public lane records](lane-records.md)**                                      | Design note: publishing which receivers accept which senders, how consent is proved, and why it waits.                                                                                                                  |
| **[Pilot readiness](pilot-readiness.md)**                                       | Checklist for a licensed sending partner before and during the first real payments.                                                                                                                                     |
| **[Fork the send app](send-app-fork-guide.md)**                                 | Starter guide for a business putting its own face on the testnet send app.                                                                                                                                              |
| **[Onboarding exporters](onboarding-exporters.md)**                             | Mapping one business onboarding profile onto a receiving anchor's own form.                                                                                                                                             |
| **[Public onboarding requirements](onboarding/public-anchor-requirements.md)**  | What public sources say about onboarding a sending partner with Cowrie, Zeam and MyKobo.                                                                                                                                |

## Protocol Analyses

| Document                                          | Purpose                                                                                            |
| :------------------------------------------------ | :------------------------------------------------------------------------------------------------- |
| **[SEP-24 interactive flow](protocols/sep24.md)** | Analysis of hosted interactive webviews and why they belong at the edge, not in the core run loop. |

## RFCs (Requests for Comments)

| RFC                                                      | Title                                                                    |
| :------------------------------------------------------- | :----------------------------------------------------------------------- |
| **[RFC 0001](rfcs/0001-protocol-agnostic-corridors.md)** | Protocol-agnostic corridors and adapter architecture.                    |
| **[RFC 0002](rfcs/0002-source-side-funding.md)**         | Source-side funding (prefunded, SEP-6 deposit, bespoke, SEP-24 handoff). |
| **[RFC 0003](rfcs/0003-sep24-interactive-handoff.md)**   | SEP-24 interactive handoff contract addendum.                            |
| **[RFC 0004](rfcs/0004-smart-router.md)**                | Smart router, reusable onboarding and the road to mainnet.               |
| **[RFC 0005](rfcs/0005-signed-receipts.md)**             | Signed transfer receipts across SEP-6, SEP-24 and SEP-31.                |

- [Receipt history file](receipt-history.md): the JSON schema of the published history.
- [zkTLS prototype plan](zktls-prototype.md): steps for one testnet proof; not yet run.
