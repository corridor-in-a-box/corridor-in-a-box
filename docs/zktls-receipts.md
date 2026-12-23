# Design note: zkTLS receipts for anchors that sign nothing

- **Status**: Spike. Nothing here is built. Sources were read on 2026-12-22.
- **Issue**: [#919](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/919)
- **Design reference**: [RFC 0005, signed transfer receipts](rfcs/0005-signed-receipts.md)

## Question

Some anchors sign neither callbacks nor responses. Can a business still show a
third party what the anchor's `GET /transaction` returned, without the anchor
changing anything?

A TLS notary proof (often called zkTLS) adds a second party to the TLS session,
who can later vouch for what the server sent. Such a receipt carries the
`zk-notarized` provenance.

## Two ways to build it

- **Proxy**: the notary sits on the network path and relays the encrypted
  traffic. The client later reveals parts of it.
- **MPC-TLS**: the client and the notary run the TLS client together with
  multi-party computation. The server sees an ordinary TLS connection.

## Options

### Reclaim Protocol

- **How**: an "attestor" server opens the TCP connection to the end server,
  logs the packets, checks what the client reveals and signs the claim
  ([claim creation](https://github.com/reclaimprotocol/attestor-core/blob/main/docs/claim-creation.md)).
- **TLS versions**: 1.2 and 1.3. Its default way of hiding secrets works only
  with TLS 1.3; the zero-knowledge method works with all versions and is slower
  ([claim creation](https://github.com/reclaimprotocol/attestor-core/blob/main/docs/claim-creation.md)).
- **Signature**: the SDK uses Ethereum signatures by default, and the document
  says any algorithm could be used
  ([claim creation](https://github.com/reclaimprotocol/attestor-core/blob/main/docs/claim-creation.md)).
- **Trust**: you must trust the attestor not to collude with the client
  ([problem statement](https://github.com/reclaimprotocol/attestor-core/blob/main/docs/problem-statement.md)).
  Rerouting through BGP announcements is named as a possible weak point, with a
  listener that drops redirected connections
  ([claim creation](https://github.com/reclaimprotocol/attestor-core/blob/main/docs/claim-creation.md)).
- **Decentralised attestors**: the service meant to provide this is on the
  Holesky testnet only, with whitelisted nodes
  ([AVS](https://github.com/reclaimprotocol/attestor-core/blob/main/docs/avs.md)).
- **Licence**: AGPL v3 ([attestor-core](https://github.com/reclaimprotocol/attestor-core)).

### TLSNotary

- **How**: MPC-TLS by default, so the server needs no changes; a proxy mode is
  optional ([introduction](https://tlsnotary.org/docs/intro),
  [proxy mode](https://tlsnotary.org/docs/protocol/proxy-mode)).
- **TLS versions**: 1.2 only, with no immediate plan for 1.3
  ([FAQ](https://tlsnotary.org/docs/faq)).
- **Trust**: a verifier who takes part in the session does not have to trust the
  client. Someone who only receives a notary's attestation must trust the
  notary, including that the client has not compromised or influenced it
  ([FAQ](https://tlsnotary.org/docs/faq)). Requiring several notaries guards
  against collusion ([introduction](https://tlsnotary.org/docs/intro)). Proxy
  mode also relies on the path between verifier and server not being hijacked
  ([proxy mode](https://tlsnotary.org/docs/protocol/proxy-mode)).
- **Maturity**: under active development, "should not be used in production"
  ([README](https://github.com/tlsnotary/tlsn)).
- **Licence**: Apache 2.0 or MIT ([README](https://github.com/tlsnotary/tlsn)).

### zkPass

- **How**: a hybrid of proxy and MPC modes followed by a zero-knowledge proof;
  MPC is kept as a backup for servers that block the proxy
  ([technical overview](https://docs.zkpass.org/overview/technical-overview.md)).
- **Trust**: proxy mode adds trust in the proxy and in the network. MPC mode
  still relies on a trusted notary, which could collude with a compromised
  client
  ([technical overview](https://docs.zkpass.org/overview/technical-overview.md)).
- **Chains**: its index lists verification for EVM, Solana and TON
  ([index](https://docs.zkpass.org/llms.txt)).

## What the notary is trusted for

In a receipt, the reader was not part of the session. Whatever the option, they
trust the notary to:

1. not sign a response the server never sent, alone or together with the sender;
2. have connected to the anchor's real server, which in proxy mode also depends
   on the network path;
3. keep its signing key safe;
4. report the time honestly.

And the proof still says only what the anchor's server returned. It does not
make the anchor's statement true, and unlike an `anchor-signed` receipt the
anchor never signed it.

The sending business must not be the notary for its own receipts: the person
reading them would then be trusting the party with the most to gain.

## Comparison

| Question                           | Reclaim        | TLSNotary                    | zkPass                   |
| ---------------------------------- | -------------- | ---------------------------- | ------------------------ |
| Works with a TLS 1.3 server        | yes            | no                           | not stated in pages read |
| Address the anchor sees            | the attestor   | the client, in MPC mode      | the proxy, by default    |
| Collusion with the sender          | trusted not to | trust the notary, or several | trusted not to           |
| Soroban verifier in the pages read | none           | none                         | none                     |

The "Address" and "Collusion" rows summarise the sections above.

## On chain

None of the pages read offers a Soroban verifier. A notary's signature could be
checked in a contract if it uses a scheme Soroban supports; that is the subject
of [zktls-soroban-verification.md](zktls-soroban-verification.md) (#921). The
scheme used by TLSNotary and zkPass attestations was not named in the pages
read.

## Recommendation

1. Keep `zk-notarized` research only, as RFC 0005 says.
2. For the prototype (#920), try Reclaim first: it handles TLS 1.3, so it works
   against more anchors. Run our own attestor on testnet with synthetic data,
   and check what AGPL v3 requires before shipping any of its code.
3. Re-check TLSNotary if it supports TLS 1.3 and drops its production warning.
4. Prefer getting the anchor to sign ([guide for anchors](receipts-for-anchors.md)).
   That removes the third party altogether.

## Not checked

- No option was run. Speed, cost and proof size are unmeasured.
- The Reclaim whitepaper could not be opened, and its zero-knowledge method
  page was not read.
- No security audit of any protocol was found or searched for in depth.
- Whether an anchor's terms allow access through a proxy, or its server blocks
  one, has to be tested per anchor.
