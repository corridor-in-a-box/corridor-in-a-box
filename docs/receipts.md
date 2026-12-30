# Receipts, in plain words

- **Status**: the design is [RFC 0005](rfcs/0005-signed-receipts.md). Checking,
  publishing and reading a signed receipt works on testnet: run
  `pnpm demo:receipt`. **Not built yet**: collecting receipts automatically from a
  payout company during a live payment. See
  [what exists today](receipts-integration.md#what-exists-today).

## What a receipt is

When a business sends money through a receiving anchor, the anchor reports how
the transfer went: what it received, what it paid out, the fee and the final
status. An anchor that sends these updates to the business signs each one with
its own private key.

A receipt is that signed update, kept exactly as it arrived, together with its
details laid out the same way whichever anchor sent it.

It is useful because it is not the sending business's own log. The business can
hand it to a partner, an auditor or a regulator, and they can check for
themselves that the anchor said it.

A receipt never moves money and never changes who holds it.

## Who produces it

- **The receiving anchor** writes and signs the statement. It installs nothing
  from this project.
- **The sending business**, running the engine, receives it and keeps it.
- **This project** provides the software. It never signs a receipt for anyone.

Not every anchor signs. Every receipt therefore says where it came from:

| Label             | Meaning                                                   |
| ----------------- | --------------------------------------------------------- |
| `anchor-signed`   | The anchor signed this exact text.                        |
| `zk-notarized`    | A third-party notary vouches for it. Research only.       |
| `sender-recorded` | The sending business wrote it down, for example early.    |
| `unsigned`        | Nobody signed it. It is only the sending business's word. |

## Who checks it

Anyone who has the signed text, the signature and the anchor's public key. The
key is published on the anchor's own website, in a file called `stellar.toml`.
Changing even one character of the text makes the check fail.

A business can also choose to publish a receipt to the receipts contract on
Stellar. The contract accepts it only if the key registered for that anchor
signed it. Publishing is optional and off by default; read
[what may go on chain](receipts-privacy.md) first.

## What it does not prove

- **That the recipient has the money.** It proves what the anchor said, not what
  happened at the recipient's bank.
- **That the anchor told the truth.** A signed statement can still be wrong. It
  only means the anchor cannot deny having made it.
- **That the price was fair.** A reference exchange rate shown beside a receipt
  is context, not a judgement.
- **That this is every transfer.** A business chooses which receipts to show, so
  a handful of successes says nothing about the ones left out.
- **Who the people are.** A receipt is about a transfer, not an identity check.
- **Anything, if it is `unsigned`.**

A signature is also only as good as the key. If an anchor's key is stolen, or
the wrong key is registered for it, a false receipt can pass the check.

## Where to read more

- [Guide for businesses and wallets](receipts-integration.md)
- [Guide for anchors](receipts-for-anchors.md)
- [How the fair rate is worked out](receipts-fair-rate.md)
