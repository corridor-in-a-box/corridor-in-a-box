# Receipts CLI Reference

- **Status:** Draft — `corridor keys check` (#937) and `corridor receipts list` (#936) are live; `corridor receipt verify` (#933), `corridor receipt show` (#934), `corridor receipt submit` (#935) are pending upstream implementation.
- **Design reference:** [RFC 0005, signed transfer receipts](rfcs/0005-signed-receipts.md)

## Live Commands

### `corridor keys check <domain>`

Compares the `SIGNING_KEY` published in an anchor's `stellar.toml` against the
ed25519 signing key bound for `<domain>` on the Soroban receipts contract.

```bash
corridor keys check <domain> [--contract <C...>] [--network <testnet|public>] [--rpc <url>] [--json]
```

| Flag                          | Required | Default                                    | Description                                                                      |
| ----------------------------- | -------- | ------------------------------------------ | -------------------------------------------------------------------------------- |
| `<domain>`                    | Yes      | —                                          | Anchor home domain (for example `testanchor.stellar.org`).                       |
| `--contract <C...>`           | No       | Deployed receipts contract for `--network` | Override the Soroban receipts contract ID (`C...`).                              |
| `--network <testnet\|public>` | No       | `testnet`                                  | Stellar network to query (`testnet` or `public`).                                |
| `--rpc <url>`                 | No       | Default Soroban RPC for `--network`        | Custom Soroban JSON-RPC endpoint URL.                                            |
| `--json`                      | No       | `false`                                    | Emit machine-readable JSON (`domain`, `status`, `tomlKey`, `chainKey`, `error`). |

Possible `status` values: `match`, `mismatch`, `not-bound`, `toml-error`, `chain-error`.

### `corridor receipts list --anchor <domain>`

Lists the receipts the contract holds for one anchor, oldest first.

```bash
corridor receipts list --anchor <domain> [--limit <n>] [--contract <C...>] [--network <testnet|public>] [--rpc <url>] [--json]
```

`--limit` defaults to 50. Amounts are the strings the anchor signed, and `-`
means the anchor sent none.

## Planned Commands (Blocked on #933–#935)

Exact flags will be documented here as each command merges:

| Command                                | Tracking issue                                                            | Purpose                                                         |
| -------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `corridor receipt verify <file\|hash>` | [#933](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/933) | Verify a receipt's signature, bound key, and checks.            |
| `corridor receipt show <runId>`        | [#934](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/934) | Display the stored receipt and provenance for a payment run.    |
| `corridor receipt submit <runId>`      | [#935](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/935) | Publish a verified receipt on chain (opt-in, with `--dry-run`). |
