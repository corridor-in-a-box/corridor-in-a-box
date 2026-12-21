# Receipts: what one reveals, and what may go on chain

- Status: proposed. Needs a maintainer's sign-off, recorded in the PR, before any
  receipt field goes on chain (RFC 0005, D8).
- Issue: [#957](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/957)
- Builds on: [RFC 0005](rfcs/0005-signed-receipts.md), section 7

A receipt is an anchor's signed callback, and its body is the SEP's whole
transaction object. That object can hold bank details, account addresses and
free text. Anything in a Stellar transaction is public for good.

## Proposed decision

1. **Publish a commitment, not the body.** On mainnet a business may publish one
   hash per receipt, with its own address and the ledger time. No field from the
   body goes with it.
2. **Keep full-body `submit` on testnet, with synthetic bodies only**, as RFC 0005
   already says.
3. **Aim for a redacted receipt signed by the anchor**, through the SEP draft.
   Only the fields marked Public below may appear in it.
4. **A field this page does not list is Never**, until someone adds it here.

## What `submit` publishes today

`submit` in
[`contracts/receipts/src/lib.rs`](../contracts/receipts/src/lib.rs) takes `domain`,
`timestamp`, `host`, the full `body` and the `signature` as arguments.
`ReceiptRecord` stores only a few fields, but that hides nothing. Arguments are
part of the transaction, and the transaction is on the ledger whatever the
contract stores, even if the call fails. Trimming the record is not a privacy
control. Emitting the body in an event
([#895](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/895)) repeats
it in a second public place.

The `host` matters too. It names the business that received the callback, so each
submission links a business to an anchor. Over time that shows its partners and
its volume. [The lane records note](lane-records.md#the-privacy-trade-off) raises
the same concern.

## Fields

Read from the SEP texts on 2026-12-17:
[SEP-6](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0006.md#transaction-history),
[SEP-24](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0024.md#transaction-history),
[SEP-31](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0031.md#get-transaction).

- **Public**: may be readable on chain, inside a redacted receipt the anchor signed.
- **Hash only**: covered by the hash of the whole receipt, never readable.
- **Never**: as Hash only, and must not be hashed on its own either. A bank account
  number has so few possible values that its hash can be reversed by trying them all.

| Field                                                                                                  | SEPs                                         | Class     | Why                                                                                                        |
| ------------------------------------------------------------------------------------------------------ | -------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------- |
| `kind`                                                                                                 | 6, 24                                        | Public    | Deposit or withdrawal. Says nothing about a person.                                                        |
| `status`                                                                                               | 6, 24, 31                                    | Public    | The outcome, failures included (D6).                                                                       |
| `amount_in_asset`, `amount_out_asset`, `amount_fee_asset`, `fee_details.asset`                         | 6, 24, 31                                    | Public    | Currencies only.                                                                                           |
| `refunded`                                                                                             | 6, 24, 31                                    | Public    | Yes or no. Deprecated.                                                                                     |
| `amount_in`, `amount_out`, `amount_fee`, `fee_details.total`                                           | 6, 24, 31                                    | Hash only | An exact amount and a time are often enough to find the matching Stellar payment, and with it the account. |
| `fee_details.details[]` (6, 31), `fee_details.breakdown[]` (24): `name`, `description`, `amount`       | 6, 24, 31                                    | Hash only | Amounts, plus free text from the anchor.                                                                   |
| `refunds.amount_refunded`, `refunds.amount_fee`, `refunds.payments[].amount`, `refunds.payments[].fee` | 6, 24, 31                                    | Hash only | As for amounts.                                                                                            |
| `stellar_transaction_id`, `claimable_balance_id`                                                       | 6, 24, 31 (`claimable_balance_id`: 6, 24)    | Hash only | Already public, but publishing it here ties that payment, its accounts and its memo to a cash payout.      |
| `id`, `quote_id`                                                                                       | 6, 24, 31                                    | Hash only | The anchor's own references. They join records held by different parties.                                  |
| `started_at`, `updated_at`, `completed_at`                                                             | 6, 24, 31                                    | Hash only | Exact times help match a payment.                                                                          |
| `status_eta`, `user_action_required_by`                                                                | 6, 24, 31 (`user_action_required_by`: 6, 24) | Hash only | No use to a reader of a receipt.                                                                           |
| `withdraw_anchor_account`, `stellar_account_id`                                                        | 6, 24 / 31                                   | Hash only | The anchor's account. Points at the payment.                                                               |
| `kyc_verified`                                                                                         | 24                                           | Never     | A statement about one person's identity check.                                                             |
| `from`, `to`                                                                                           | 6, 24                                        | Never     | A bank account, IBAN or the user's own Stellar address.                                                    |
| `external_extra`, `external_extra_text`                                                                | 6                                            | Never     | Routing number, bank or store.                                                                             |
| `external_transaction_id`                                                                              | 6, 24, 31                                    | Never     | A bank or mobile money reference.                                                                          |
| `refunds.payments[].id`, `refunds.payments[].id_type`                                                  | 6, 24, 31 (`id_type`: 6, 24)                 | Never     | Can be an off-chain payment reference.                                                                     |
| `deposit_memo`, `withdraw_memo`, `stellar_memo`, and their `_type` fields                              | 6, 24 / 31                                   | Never     | A memo often identifies a customer in a shared account.                                                    |
| `instructions`                                                                                         | 6                                            | Never     | SEP-9 bank account fields.                                                                                 |
| `more_info_url`                                                                                        | 6, 24                                        | Never     | Can open a page with the customer's details.                                                               |
| `message`, `status_message`, `required_info_message`                                                   | 6, 24 / 31 / 6, 31                           | Never     | Free text. Nothing stops a name appearing in it.                                                           |
| `required_info_updates`                                                                                | 6, 31                                        | Never     | Shows which personal or bank details were wrong.                                                           |

Bodies also carry fields no SEP defines. The SDF Anchor Platform (5.0.2) adds a
`fields` object to its SEP-31 callbacks with the values the sender submitted. A
comment
[in its source](https://github.com/stellar/anchor-platform/blob/5.0.2/platform/src/main/java/org/stellar/anchor/platform/event/ClientStatusCallbackHandler.java)
gives bank account and routing numbers as examples. That is why an unlisted field
is Never, and why checking bodies against a list of bad fields would not be enough.

## The three options

|                                   | 1. Commitment                                        | 2. Full body                         | 3. Redacted receipt                         |
| --------------------------------- | ---------------------------------------------------- | ------------------------------------ | ------------------------------------------- |
| What is public                    | A hash, the submitter and the ledger time            | Everything in the body, and the host | The Public fields                           |
| Who checks the anchor's signature | Whoever the business shows the receipt to, off chain | The contract                         | The contract                                |
| What the chain proves alone       | The business held this exact receipt by this time    | The anchor signed this body          | The anchor signed these fields              |
| Needs from anchors                | Nothing                                              | Nothing                              | A new signature, through the SEP draft      |
| Change to `submit`                | Takes a hash and the submitter's authorisation       | None                                 | Takes the redacted object and its signature |

### Why option 1

It works with anchors as they are, and it keeps what a receipt is for. A business
can show one to a regulator or in a dispute by handing over the body, host,
timestamp and signature. The reader checks the signature against the anchor's key,
then checks that the hash was on chain at the time claimed.

It gives up one thing: the contract can no longer check the anchor's signature,
because that covers the body and not its hash. Three rules follow.

- **The record must not say `anchor-signed`.** The chain has only the submitter's
  word, which RFC 0005 calls `sender-recorded`.
- **No status, amount or anchor domain is stored beside the hash.** Nothing on chain
  would back them, so anyone could publish a false claim about an anchor. This also
  means listing by submitter, not by domain as `receipts_for` does now.
- **The submitter authorises the call** (`require_auth`), so nobody can publish in
  another business's name.

### What to hash

The receipt id today is `sha256(body)`. Anyone who can guess a body can confirm the
guess, and a body made of a predictable id, a known amount and a time may be
guessable. The commitment should cover the signature as well:

```
commitment = sha256(signature || "<timestamp>.<host>.<body>")
```

The signature is 64 bytes that only the anchor's key can produce, so the hash
cannot be found by guessing bodies. The business needs no extra secret, since it
keeps the signature with the receipt anyway.

## What changes if this is accepted

- [#895](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/895) (full body
  in an event) stays testnet-only or is closed.
- The contract gets an entry point for commitments before any mainnet deployment.
  Full-body `submit` is left out of the mainnet build.
- The SEP draft's receipt object
  ([#834](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/834)) starts
  from the Public rows above.
- A stored receipt holds personal data, so the service has to protect it and delete
  it on a schedule. An on-chain commitment cannot be deleted, but reveals nothing
  once the body and signature are gone.

## Open question

The fair-rate comparison (RFC 0005, section 6) needs amounts, which are Hash only
here. A redacted receipt could carry the effective rate instead. Should it?
