# zkTLS Proof Verification in Soroban (Feasibility Notes)

- **Status:** Draft — blocked on [#920](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/920) (zkTLS prototype for one testnet transaction) and [#919](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/919) (zkTLS design spike).
- **Issue:** [#921](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/921)
- **Design reference:** [RFC 0005, signed transfer receipts](rfcs/0005-signed-receipts.md)

## Scope

This document tracks the feasibility of verifying a `zk-notarized` receipt proof
on Stellar Soroban once [#920](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/920)
produces a concrete prototype proof artifact.

## Candidate Verification Paths on Soroban

1. **Notary-signature attestation (TLSNotary / MPC-TLS style)**
   - The notary attests to the TLS session transcript commitment and signs it
     with an Ed25519 or secp256k1 key.
   - Soroban natively exposes `ed25519_verify` and `secp256k1_recover` host
     functions, making signature verification inexpensive in CPU instructions
     and well within per-transaction limits.
   - Trade-off: on-chain verification trusts the pinned notary key(s) rather
     than verifying the full TLS handshake and selective-disclosure circuit on
     chain.

2. **SNARK / Groth16 proof over BN254 or BLS12-381 (Reclaim / zkPass / Garaga style)**
   - Verifies a succinct proof of TLS record decryption and field extraction on
     chain without trusting a single notary key at verification time.
   - Requires pairing checks (`bls12_381_multi_pairing_check` / BN254 pairing
     host functions in recent Soroban protocols) and strict bounding of public
     inputs so CPU and memory budgets stay within Soroban ledger limits.

## Open Questions Pending #920

- [ ] Concrete proof system, curve, and serialization format produced by the
      prototype in [#920](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/920).
- [ ] Measured Soroban CPU instructions, memory bytes, and fee footprint of
      verifying a single prototype proof on Stellar testnet.
- [ ] Whether on-chain verification is feasible within current testnet resource
      limits, or whether `zk-notarized` receipts should remain off-chain
      verified with only a commitment hash stored on chain.
