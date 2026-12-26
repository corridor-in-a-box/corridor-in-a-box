# Receipt demo

A business sends USDC abroad through a payout company. The payout company signs what it
delivered. That signed receipt goes on Stellar testnet, and nobody can change it afterwards.

```bash
pnpm install
pnpm demo:receipt   # no keys or accounts needed, about a minute
```

It checks the published receipt, compares the payout with a public exchange rate, then tries
to cheat twice: once with one digit changed, once by sending the same receipt again. Both
attempts are real testnet transactions, and both must fail.

| File           | What it is                                                                |
| -------------- | ------------------------------------------------------------------------- |
| `receipt.json` | The signed receipt, as `pnpm cli receipt verify` reads it                 |
| `run.json`     | The recorded run: amounts, exchange rate figures and every transaction    |
| `check.ts`     | What `pnpm demo:receipt` runs                                             |
| `record.ts`    | How the receipt was made. Needs the key that binds payout companies' keys |

## What is real and what is not

- **Real:** the engine that made the payment, the USDC payment on testnet, the receipts
  contract, and the exchange rate, which the contract read from Reflector's public feed
  when the receipt arrived.
- **Made up:** the payout company, `stand-in-payouts.example`, and the payout. This project
  ran the stand-in itself, and nobody was paid. Its signing key was thrown away after the
  run. No real payout company has signed a receipt for this project yet: Stellar's own test
  anchor [sends no signed updates](../../docs/testanchor-callbacks.md) to a client it has not
  registered.
- A receipt proves what the payout company said, not that the money reached the recipient.
  See [what a receipt does not prove](../../docs/receipts.md#what-it-does-not-prove).
