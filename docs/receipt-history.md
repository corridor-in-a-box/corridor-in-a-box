# Receipt history file

`buildReceiptHistory` in `@corridor/receipts` produces it. Read
[receipts-privacy.md](receipts-privacy.md) before publishing one.

```json
{ "version": 1, "receipts": [] }
```

Each entry in `receipts`, oldest first:

| Field          | Type                      | Meaning                                   |
| -------------- | ------------------------- | ----------------------------------------- |
| `id`           | string                    | SHA-256 of the signed body, hex           |
| `sep`          | 6, 24 or 31               | Protocol of the transfer                  |
| `anchorDomain` | string                    | Anchor home domain                        |
| `kind`         | string                    | Transaction kind                          |
| `status`       | string                    | Anchor transaction status                 |
| `provenance`   | string                    | How the receipt is backed                 |
| `timestamp`    | number                    | Time from the evidence, Unix              |
| `amountIn`     | `{ asset, amount }`, null | Amount sent; `amount` is a decimal string |
| `amountOut`    | `{ asset, amount }`, null | Amount delivered                          |
| `amountFee`    | `{ asset, amount }`, null | Fee                                       |

A change to the fields raises `version`.
