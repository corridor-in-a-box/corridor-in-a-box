# Receipts CLI Reference

- **Status:** Draft — `corridor keys check` (#937) and `corridor receipt show` (#934) are live; `corridor receipt verify` (#933), `corridor receipt submit` (#935), and `corridor receipts list` (#936) are pending upstream implementation.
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

### `corridor receipt show <runId>`

Prints the strongest receipt stored for a payment run. Reads `DATABASE_URL`.
`<runId>` is the payment's idempotency key.

```bash
corridor receipt show <runId> [--anchor <domain>] [--json]
```

`--anchor` is needed only for a run that did not record its receiving domain.
Exit code 1 when the run or its receipt is not found.

## Planned Commands (Blocked on #933–#936)

Exact flags will be documented here as each command merges:

| Command                                | Tracking issue                                                            | Purpose                                                         |
| -------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `corridor receipt verify <file\|hash>` | [#933](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/933) | Verify a receipt's signature, bound key, and checks.            |
| `corridor receipt submit <runId>`      | [#935](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/935) | Publish a verified receipt on chain (opt-in, with `--dry-run`). |
| `corridor receipts list`               | [#936](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/936) | List receipts filterable by anchor domain and status.           |
