# Receipts: a guide for anchors

A receipt is your own signed statement about one transfer. SEP-6, SEP-24 and
SEP-31 already require you to sign the status callbacks you send, so there is
nothing from this project to install. Three things make your callbacks
verifiable: sign them, publish the key, and rotate it safely.

The settings below are for the
[SDF Anchor Platform](https://developers.stellar.org/docs/platforms/anchor-platform),
checked against its docs and its 5.0.2 source on 2026-12-17. If you run your own
SEP server, the "What has to be true" part of each step is what matters. The
design is in [RFC 0005](rfcs/0005-signed-receipts.md).

## Step 1: Enable callback signing

**What has to be true.** Each callback carries this header:

```
Signature: t=<unix seconds>, s=<base64 ed25519 signature>
```

The signature covers `<timestamp>.<host>.<body>`: the same timestamp, the host
the callback is sent to, and the exact bytes of the request body. The format is
the same in
[SEP-6](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0006.md#callback-signature),
[SEP-24](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0024.md#url-callback-signature)
and
[SEP-31](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0031.md).
In SEP-24 only URL callbacks are signed, not `postMessage`. The older
`X-Stellar-Signature` header is deprecated, so send `Signature`.

**On the Anchor Platform.** Every client callback is signed, with no separate
switch for it. You do need to turn callbacks on. They run on the event service,
which needs Kafka
([event service integration](https://developers.stellar.org/docs/platforms/anchor-platform/admin-guide/events/integration)):

```bash
EVENTS_ENABLED=true
EVENTS_QUEUE_TYPE=kafka
EVENTS_QUEUE_KAFKA_BOOTSTRAP_SERVER=localhost:9092
EVENT_PROCESSOR_CLIENT_STATUS_CALLBACK_ENABLED=true
```

Then list each business that should receive callbacks, with one URL per SEP
([client configuration](https://developers.stellar.org/docs/platforms/anchor-platform/sep-guide/sep10#client-configuration)):

```yaml
clients:
  - name: example-business
    type: noncustodial
    domains: business.example
    callback_urls:
      sep6: https://business.example/callbacks/sep6
      sep24: https://business.example/callbacks/sep24
      sep31: https://business.example/callbacks/sep31
```

The platform only sends callbacks to clients in this list, at the URL in this
list. A business that is not listed receives nothing to verify, even if it sent
you an `on_change_callback`.

## Step 2: Publish the key

**What has to be true.** The public key that matches your callback signatures is
the `SIGNING_KEY` in `https://<your domain>/.well-known/stellar.toml`. Verifiers
use that key and no other.

**On the Anchor Platform.** Callbacks are signed with the SEP-10 seed, so one key
covers both logins and callbacks
([SEP-10 configuration](https://developers.stellar.org/docs/platforms/anchor-platform/sep-guide/sep10),
[SEP-1 configuration](https://developers.stellar.org/docs/platforms/anchor-platform/sep-guide/sep1)):

```bash
SECRET_SEP10_SIGNING_SEED="S..."   # keep this in your secret store
SEP1_ENABLED=true
SEP1_TOML_TYPE=file
SEP1_TOML_VALUE=/config/stellar.toml
```

```toml
# stellar.toml
SIGNING_KEY = "G..."   # the public key of SECRET_SEP10_SIGNING_SEED
```

**Check it.** Read the key the way a verifier does, and compare it with the
public key of your seed:

```bash
curl -s https://<your domain>/.well-known/stellar.toml | grep SIGNING_KEY
```

The on-chain receipts contract runs on testnet only, for a
[demonstration](../examples/receipt-demo/README.md), so nothing on chain needs your
attention today. It does not read your `stellar.toml`. An attester
binds your domain to a key with `bind_key`, and anyone can read the binding with
`key_for`. It returns the raw 32-byte key, not the `G...` form. A command that
compares the two is tracked in
[#937](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/937).

## Step 3: Rotate safely

**What happens to each verifier when the key changes:**

| Verifier                                    | Callbacks signed with the old key                                                                                 | Callbacks signed with the new key                                  |
| :------------------------------------------ | :---------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------- |
| `AnchorKeyResolver` in `@corridor/receipts` | Accepted for 24 hours after it sees the change, if it had read the old key before. A restart forgets the old key. | Can fail for up to 15 minutes, until it reads `stellar.toml` again |
| Receipts contract (`contracts/receipts`)    | Rejected as soon as the attester binds the new key. Receipts already stored stay readable.                        | Rejected until the attester binds the new key                      |

Both times are defaults and provisional until the SEP draft sets the rotation
rules ([#838](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/838)).
The contract has no overlap window yet
([#891](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/891)).

**For a planned rotation:**

1. Pick a quiet time, with as few open transactions as you can.
2. Tell the businesses you send callbacks to, so anyone publishing on chain can
   submit receipts signed with the old key first.
3. Change `SECRET_SEP10_SIGNING_SEED` and `SIGNING_KEY` together. If they differ,
   SEP-10 logins fail as well, because clients check the challenge against
   `SIGNING_KEY`.
4. Run the check from step 2 again.
5. Ask the attester to bind the new key, if your domain is bound on chain.
6. Keep a dated record of the old **public** key. A business needs it to verify
   older receipts it has kept.

**If the key has leaked**, do not wait for a quiet time. Change both values now,
then tell the businesses and the attester when the leak began. Until the old key
ages out, a resolver that still holds it will accept signatures made with it, so
receipts signed with the old key after that time should be treated as disputed.
