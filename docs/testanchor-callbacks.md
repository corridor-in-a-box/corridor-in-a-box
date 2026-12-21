# Does testanchor send signed callbacks to us?

**No.** On 2026-12-17, SDF's test anchor (`testanchor.stellar.org`) sent nothing to
a client it had not registered, even when the client passed `on_change_callback`.
There were no callbacks at all, so there was no signature to check.

This answers open question 1 of [RFC 0005](rfcs/0005-signed-receipts.md)
([#949](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/949)).

## What was run

[`examples/record-callbacks.ts`](../examples/record-callbacks.ts), twice. Each run
used a new friendbot account and a public HTTPS endpoint forwarded to the script. It
opened a SEP-6 and a SEP-24 deposit of 5 XLM, each with its own
`on_change_callback`, and followed both by polling. It kept listening for about two
minutes.

| Run (UTC)            | Flow   | Transaction                            | Statuses seen by polling                                     | Callbacks |
| -------------------- | ------ | -------------------------------------- | ------------------------------------------------------------ | --------- |
| 12:54:09 to 12:56:24 | SEP-24 | `efb41dfc-866c-4ff9-82f3-926155a1f2c1` | `pending_user_transfer_start`, `pending_anchor`, `completed` | 0         |
| 12:54:09 to 12:56:24 | SEP-6  | `13460a18-2723-4ebe-b030-a7ba7c9f8ff4` | `incomplete`                                                 | 0         |
| 12:56:54 to 12:59:11 | SEP-24 | `521079a0-e9e3-4047-8f89-6d9c4b7033d5` | `pending_user_transfer_start`, `pending_anchor`, `completed` | 0         |
| 12:56:54 to 12:59:11 | SEP-6  | `8454595f-6a3b-4d6a-bc9d-3d05c75a4daf` | `incomplete`                                                 | 0         |

**The endpoint worked.** Before contacting the anchor, each run sent itself a signed
callback through the same public URL. It arrived and verified. A copy with one
changed byte arrived and did not verify.

## How strong each answer is

- **SEP-24: strong.** The transaction changed status three times and completed. Each
  change should have caused a callback.
- **SEP-6: weak.** The deposit never left `incomplete`, so there was no change to
  report. The second run sent every customer field the reference server asks for, and
  it made no difference. The withdrawals recorded in
  [`corridors/testanchor-sep6.corridor.yaml`](../corridors/testanchor-sep6.corridor.yaml)
  stopped at the same status.
- **SEP-31: not tested.** The issue asks for SEP-6 and SEP-24.

## The likely reason

The test anchor runs the SDF Anchor Platform, whose docs say it
["will only send events to clients listed in the client configuration"](https://developers.stellar.org/docs/platforms/anchor-platform/admin-guide/events/integration).
In its 5.0.2 source, the
[callback handler](https://github.com/stellar/anchor-platform/blob/5.0.2/platform/src/main/java/org/stellar/anchor/platform/event/ClientStatusCallbackHandler.java)
takes the URL from that configuration and never looks at `on_change_callback`. We do
not know which version the test anchor runs, so this is the best explanation and not
a proven one.

## What it means for receipts

- **Anchors on the Anchor Platform have to register a business first.** Passing
  `on_change_callback` is not enough to collect signed receipts from them.
- **A callback URL per payment will not work with them.** The configuration holds one
  fixed URL per client and SEP, so the unguessable per-run URL in RFC 0005, section 3
  ([#859](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/859)) needs a
  fallback: one URL per anchor, matched to the payment by transaction id.
- **Real signed fixtures
  ([#854](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/854)) cannot
  come from the test anchor** unless SDF registers us. A self-hosted Anchor Platform
  with us in its client list can produce them.
- **Polling stays necessary.** Until an anchor registers the business, its receipts
  are `unsigned`.

## Run it again

```bash
# forward a public https host to localhost:8787 first, for example with a tunnel
pnpm record:callbacks https://<public host>
```
