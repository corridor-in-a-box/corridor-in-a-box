# AGENTS.md — corridor-in-a-box

Operational map for contributors and coding agents working in this monorepo.
Complements [`web/AGENTS.md`](./web/AGENTS.md), which covers the standalone Next.js showcase app.

## Architecture & Package Map

This repository contains **15 TypeScript workspace packages** under `packages/`, **3 Soroban Rust contracts** under `contracts/`, corridor manifests under `corridors/`, and a **standalone Next.js app** under `web/` (with its own `web/pnpm-lock.yaml`, intentionally outside the root pnpm workspace).

### Workspace packages (`packages/`)

| Package                 | Path                   | Responsibility                                                                                                                                          |
| ----------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@corridor/types`       | `packages/types`       | Shared domain types (`Money`, `PaymentIntent`), `Outcome<T>` (`ok`/`fail`), decimal string math, and constant-time comparisons.                         |
| `@corridor/manifest`    | `packages/manifest`    | Zod schema for `*.corridor.yaml`, loader, canonical hashing, liveness scoring, and scaffold helpers.                                                    |
| `@corridor/adapter-kit` | `packages/adapter-kit` | `AnchorAdapter` port, SEP-10/SEP-12 helpers, onboarding exporter registry, mock adapter, and conformance harness (`runConformance`).                    |
| `@corridor/probe`       | `packages/probe`       | Live/offline anchor probes (`toml_fetch`, `sep10_auth`, `sep38_quote`, `sep12_status`, `sep31_info`, `sep6_info`, `sep6_auth`) and report builders.     |
| `@corridor/receipts`    | `packages/receipts`    | Signed transfer receipt types, schema, ed25519 verification, and anchor key resolution (RFC 0005).                                                      |
| `@corridor/registry`    | `packages/registry`    | On-chain Soroban attestation registry read client.                                                                                                      |
| `@corridor/attester`    | `packages/attester`    | Attestation writer submitting verified probe observations to the Soroban registry.                                                                      |
| `@corridor/sep31`       | `packages/sep31`       | Generic standards-compliant SEP-31 receiving adapter.                                                                                                   |
| `@corridor/sep6`        | `packages/sep6`        | Generic standards-compliant SEP-6 receiving adapter.                                                                                                    |
| `@corridor/stellar`     | `packages/stellar`     | Stellar settlement submitter, fee estimation, claimable balance strategy, and SEP-10 signer (only package on the money path touching Stellar).          |
| `@corridor/router`      | `packages/router`      | `RouteResolver` seam, `StaticRouteResolver`, `RegistryRouteResolver`, and RFC 0004 route planner.                                                       |
| `@corridor/engine`      | `packages/engine`      | Corridor-agnostic state machine (`quote → comply → settle → reconcile → recover`), idempotency stores, circuit breaker, audit log, and pre-settle gate. |
| `@corridor/service`     | `packages/service`     | Thin HTTP API over `@corridor/engine` with bearer auth, rate limiting, and OpenAPI 3.1 spec (`packages/service/openapi.yaml`).                          |
| `@corridor/otel`        | `packages/otel`        | OpenTelemetry metric and log adapters for the engine.                                                                                                   |
| `@corridor/cli`         | `packages/cli`         | CLI for validating manifests (`plan`), route planning (`routes`), canary runs, circuit breaker resets, and key checks.                                  |

### Other top-level directories

- `corridors/` — Corridor YAML manifests (`*.corridor.yaml`). All corridor-specific configuration lives here, never in `packages/engine`.
- `contracts/` — Soroban Rust workspace (`registry`, `attester`, `receipts`) targeting `wasm32v1-none`.
- `web/` — Standalone Next.js dashboard & send starter (`web/pnpm-lock.yaml`, `web/AGENTS.md`). Always run `web/` pnpm commands with `--ignore-workspace` when installing.
- `tests/` — Vitest unit, property, conformance, OpenAPI, workflow-pin, and env-gated integration suites.
- `examples/` & `scripts/` — Runnable demos (`pnpm example`, `pnpm example:stub`, `pnpm example:plan-and-pay`), mock anchor, and repo automation.
- `docs/` — Architecture guides, RFCs, security threat model, key management, and runbooks (`docs/README.md`).

## Run the demo

Needs Node 22.12 or later and internet access. No keys, accounts or environment variables.

```bash
corepack enable && pnpm install
pnpm demo:receipt         # checks a published testnet receipt, then submits two copies the network refuses
```

What it shows, and what is made up, is in [`examples/receipt-demo/README.md`](./examples/receipt-demo/README.md).

## Verification Commands

### Single-command workspace check

```bash
pnpm verify:all
```

Runs `pnpm lint`, `pnpm typecheck`, `pnpm test`, and an offline manifest check (`pnpm cli plan corridors/reference.corridor.yaml`).

### Granular TypeScript monorepo commands

```bash
pnpm install --frozen-lockfile
pnpm lint                 # eslint . && prettier --check .
pnpm format               # prettier --write .
pnpm typecheck            # tsc -p tsconfig.json --noEmit
pnpm test                 # vitest run (all default unit/property/conformance tests)
pnpm test:coverage        # vitest run --coverage (enforces coverage floors)
pnpm build                # pnpm -r build
pnpm check:packages       # publint + are-the-types-wrong + dist smoke check
pnpm gen:web-data         # regenerates web/lib/generated/{corridors,states}.json
pnpm example:plan-and-pay # end-to-end loopback route + pay demo
```

### Standalone `web/` app commands

```bash
pnpm --dir web install --frozen-lockfile --ignore-workspace
pnpm --dir web lint       # oxlint
pnpm --dir web typecheck  # tsc --noEmit
pnpm --dir web build      # next build
```

### Soroban Rust contracts (`contracts/`)

Requires Rust toolchain with `rustfmt`, `clippy`, and `wasm32v1-none` target:

```bash
cd contracts
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
stellar contract build   # stellar-cli 30 or later
```

All CI checks are also mirrored in [`justfile`](./justfile) (`just --list`, `just check`, `just contracts`, `just ci`).

## Repository Rules

1. **Corridors are configuration, not code.** Never hardcode currency codes, countries, or anchor names inside `packages/engine`.
2. **Money is never a JS `number`.** Always represent amounts and prices as decimal strings using `@corridor/types` helpers.
3. **Never throw across module boundaries.** Fallible operations return `Outcome<T>` (`ok(...)` / `fail(...)`).
4. **No fake live data or silent fallbacks.** Unverified corridors stay `unverified` or `not-runnable`; missing rate data renders honest empty/error states.
5. **Keep GitHub Actions SHA-pinned.** Every remote `uses:` in `.github/workflows/*.yml` must reference a 40-character commit SHA (`tests/workflow-pins.test.ts`).
6. **Keep generated files in sync.** After changing `corridors/*.corridor.yaml` or engine states, run `pnpm gen:web-data` and commit `web/lib/generated/`. After changing service routes, update `packages/service/openapi.yaml` and run `pnpm exec vitest run tests/openapi.test.ts`.
7. **Update `CHANGELOG.md`.** Add a concise entry under `## [Unreleased]` for user-visible changes.
8. **No secrets in code, tests, or logs.** Use `.env.example` names only; keep tests offline and hermetic by default.
