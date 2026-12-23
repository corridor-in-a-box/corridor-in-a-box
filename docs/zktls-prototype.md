# zkTLS prototype: plan

- **Status**: Prototype plan. **No proof has been generated; no step below has been run.**
- **Issue**: [#920](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/920)
- **Depends on**: the [design note](zktls-receipts.md), which recommends trying
  Reclaim first.

## Goal

One notary proof of one `GET /transaction` response from testanchor
(`testanchor.stellar.org`), on testnet, with synthetic data only.

## Steps

1. Run one SEP-31 payment against testanchor with a throwaway testnet account,
   and keep the transaction id and the SEP-10 token.
2. Run our own [attestor-core](https://github.com/reclaimprotocol/attestor-core)
   locally, following its README. Check what AGPL v3 requires before committing
   any of its code.
3. Ask it to attest `GET /transaction?id=…` over TLS, with the
   `Authorization` header hidden and the response body revealed.
4. Verify the claim's signature against the attestor's public key, in a fresh
   process.
5. Change one digit of the revealed body and confirm verification fails.

## What to commit

- the claim and its signature, with the token absent from every file;
- the attestor's public key and the attestor-core commit used;
- the exact commands run;
- the time each step took and the size of the proof.

Label each file `PROTOTYPE`. Such a receipt is `zk-notarized`, and a notary we
run ourselves proves nothing to a third party: the design note says why.
