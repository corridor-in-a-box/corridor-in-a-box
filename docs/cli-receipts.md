# Receipts CLI Reference

- **Status:** Draft — `corridor keys check` (#937), `corridor receipt show` (#934), `corridor receipt verify` (#933), and `corridor receipts list` (#936) are live; `corridor receipt submit` (#935) is pending upstream implementation.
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

### `corridor receipt show <runId>`

Prints the strongest receipt stored for a payment run. Reads `DATABASE_URL`.
`<runId>` is the payment's idempotency key.

```bash
corridor receipt show <runId> [--anchor <domain>] [--json]
```

`--anchor` is needed only for a run that did not record its receiving domain.
Exit code 1 when the run or its receipt is not found.

### `corridor receipt verify <file|hash>`

Checks a receipt and prints each check. Exit code 0 means verified, 1 not
verified, 2 bad usage or an unreadable file.

```bash
corridor receipt verify <file|hash> [--key <G...>] [--offline] [--contract <C...>] [--network <testnet|public>] [--rpc <url>] [--json]
```

A **file** is JSON holding the callback exactly as it arrived:

```json
{
  "id": "<optional sha256 of the body, hex>",
  "anchorDomain": "anchor.example",
  "host": "business.example",
  "timestamp": 1700000000,
  "signature": "<base64>",
  "body": "<the raw body; use bodyBase64 if it is not text>"
}
```

| Check       | What it asks                                                                    |
| ----------- | ------------------------------------------------------------------------------- |
| `hash`      | Does the body match the stated `id`?                                            |
| `key`       | What is the anchor's key, from its `stellar.toml` or `--key`?                   |
| `signature` | Did that key sign `<timestamp>.<host>.<body>`?                                  |
| `chain`     | Does the contract hold this receipt, for this anchor? Skipped with `--offline`. |

The age of the timestamp is not checked: a stored receipt is expected to be old.
A key the anchor has since replaced fails; pass the old one with `--key`.

A **hash** is looked up on the contract, which verified the signature when the
receipt was submitted.

## Planned Commands (Blocked on #935)

Exact flags will be documented here as each command merges:

| Command                           | Tracking issue                                                            | Purpose                                                         |
| --------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `corridor receipt submit <runId>` | [#935](https://github.com/corridor-in-a-box/corridor-in-a-box/issues/935) | Publish a verified receipt on chain (opt-in, with `--dry-run`). |
