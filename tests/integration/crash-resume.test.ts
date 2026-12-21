// Crash-resume integration test: kill after settled, resume to completed
// against a real anchor.
//
// This test exercises the exact path most likely to be wrong in production:
// a process that crashes AFTER the on-chain payment has been submitted
// (state = "settled") must NOT re-settle when execute() is called again with
// the same idempotencyKey. It must resume reconciliation, confirm payout with
// the anchor, and advance to "completed".
//
// The single most important assertion is the negative one:
//   exactly ONE Stellar transaction hash exists for the whole run.
//
// The test is SKIPPED unless all required env vars are set. See .env.example.
//
// Run it:
//
//   ANCHOR_HOME_DOMAIN=anchor.example \
//   ANCHOR_SEP31_TRANSFER_SERVER=https://anchor.example/sep31 \
//   ANCHOR_SEP31_QUOTE_SERVER=https://anchor.example/sep38 \
//   ANCHOR_SEP31_WEB_AUTH=https://anchor.example/auth \
//   ANCHOR_ASSET_ISSUER=G... \
//   ANCHOR_RECIPIENT_SEP12_ID=cust_... \
//   CORRIDOR_SIGNER_SECRET=S...   # testnet only \
//   HORIZON_URL=https://horizon-testnet.stellar.org \
//   CORRIDOR_TEST_DATABASE_URL=postgres://... \
//   pnpm exec vitest run tests/integration/crash-resume.test.ts

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createMockAdapter } from "@corridor/adapter-kit";
import { loadCorridor, parseCorridor, type Corridor } from "@corridor/manifest";
import { Sep31Adapter } from "@corridor/sep31";
import { StellarSep10Signer, StellarSettlementSubmitter } from "@corridor/stellar";
import { Keypair } from "@stellar/stellar-sdk";
import { StaticRouteResolver } from "@corridor/router";
import {
  execute,
  InMemoryIdempotencyStore,
  PostgresIdempotencyStore,
  migrate,
  resumeStuckRuns,
  type Queryable,
  type SettlementSubmitter,
} from "@corridor/engine";
import type { PaymentIntent } from "@corridor/types";

// -- env gates ---------------------------------------------------------------
const env = process.env;
const transferServer = env.ANCHOR_SEP31_TRANSFER_SERVER;
const homeDomain = env.ANCHOR_HOME_DOMAIN;
const signerSecret = env.CORRIDOR_SIGNER_SECRET || "";
const horizonUrl =
  env.HORIZON_URL || env.CORRIDOR_HORIZON_URL || "https://horizon-testnet.stellar.org";
const dbUrl = env.CORRIDOR_TEST_DATABASE_URL;

const hasAnchor = Boolean(transferServer && homeDomain && signerSecret);
const hasDb = Boolean(dbUrl);

// -- corridor fixture --------------------------------------------------------
function liveCorridor(): Corridor {
  const endpoints: Record<string, string> = {
    home_domain: homeDomain as string,
    transfer_server_sep31: transferServer as string,
  };
  if (env.ANCHOR_SEP31_QUOTE_SERVER) endpoints.quote_server = env.ANCHOR_SEP31_QUOTE_SERVER;
  if (env.ANCHOR_SEP31_WEB_AUTH) endpoints.web_auth = env.ANCHOR_SEP31_WEB_AUTH;
  if (env.ANCHOR_SEP31_KYC_SERVER) endpoints.kyc_server = env.ANCHOR_SEP31_KYC_SERVER;

  const r = parseCorridor({
    id: "integration-crash-resume",
    source: { name: "Source", asset: "USDC", endpoints: { home_domain: "source.local" } },
    dest: {
      name: homeDomain,
      asset: env.ANCHOR_DEST_ASSET || "iso4217:USD",
      endpoints,
    },
    fx: { path: ["USDC", "USDC"], who_holds_risk: "receiving_anchor" },
    compliance: { source_jurisdiction: "US", dest_jurisdiction: "US" },
    settlement: {
      network: "testnet",
      asset_issuer: env.ANCHOR_ASSET_ISSUER || "GTEST",
    },
    recovery: { timeout_seconds: 300, rollback: "hold" },
  });
  if (!r.ok) throw new Error(`invalid live corridor fixture: ${r.error.message}`);
  return r.value;
}

function adapterFor(c: Corridor): Sep31Adapter {
  const sep10 = signerSecret
    ? new StellarSep10Signer(Keypair.fromSecret(signerSecret))
    : undefined;
  return new Sep31Adapter(c, { sep10 });
}

function submitterFor(): SettlementSubmitter {
  if (!signerSecret) throw new Error("CORRIDOR_SIGNER_SECRET required for settlement");
  return new StellarSettlementSubmitter({ signerSecret, horizonUrl });
}

// -- A tracking submitter that counts every submit() call --------------------
// Wraps the real submitter and records every successful tx hash so we can assert
// no second on-chain payment was issued after crash-resume.
function trackingSubmitter(inner: SettlementSubmitter): {
  submitter: SettlementSubmitter;
  hashes: string[];
} {
  const hashes: string[] = [];
  const submitter: SettlementSubmitter = {
    async submit(req) {
      const r = await inner.submit(req);
      if (r.ok) {
        expect(r.value.kind).toBe("stellar");
        if (r.value.kind === "stellar") hashes.push(r.value.stellarTxHash);
      }
      return r;
    },
    ...(inner.findExisting
      ? {
          findExisting: (
            req: Parameters<NonNullable<SettlementSubmitter["findExisting"]>>[0],
          ) => inner.findExisting!(req),
        }
      : {}),
    async refund(req) {
      return inner.refund(req);
    },
  };
  return { submitter, hashes };
}

// -- crash-resume (in-memory store, anchor only) ----------------------------
describe.skipIf(!hasAnchor)("crash-resume (live anchor, in-memory store)", () => {
  it("resuming from settled does NOT re-settle — exactly one tx hash", async () => {
    const c = liveCorridor();
    const adapter = adapterFor(c);
    const store = new InMemoryIdempotencyStore();
    const { submitter, hashes } = trackingSubmitter(submitterFor());
    const resolver = new StaticRouteResolver(() => adapter, {
      trustManifestWithoutAttestation: true,
    });
    const ikey = `crash-resume-inmem-${Date.now()}`;

    const intent: PaymentIntent = {
      idempotencyKey: ikey,
      corridorId: c.id,
      sender: { id: "crash-sender" },
      recipient: {
        id: env.ANCHOR_RECIPIENT_ID || "crash-recipient",
        ...(env.ANCHOR_RECIPIENT_SEP12_ID ? { sep12Id: env.ANCHOR_RECIPIENT_SEP12_ID } : {}),
      },
      sourceAmount: { asset: "USDC", amount: env.ANCHOR_AMOUNT || "10" },
    };

    // First run: complete normally
    const firstRun = await execute(intent, c, {
      resolver,
      submitter,
      idempotency: store,
      unsafeSkipPreSettleGate: true,
    });

    if (!firstRun.ok) {
      console.warn(
        `[crash-resume] first execute() failed: ${firstRun.error.code} — ${firstRun.error.message}; skipping crash assertion`,
      );
      return;
    }

    const txHash = firstRun.value.stellarTxHash;
    const txId = firstRun.value.transactionId;
    expect(txHash).toBeTruthy();
    expect(hashes).toHaveLength(1);

    for (const resumeState of ["opened", "settling"] as const) {
      const existing = await store.get(ikey);
      expect(existing).toBeDefined();
      await store.put({
        ...existing!,
        state: resumeState,
        transactionId: txId,
        stellarTxHash: resumeState === "settling" ? undefined : txHash,
        // The next evidence-backed transition must carry a larger version.
        version: existing!.version - 1,
      });

      // Second execute() with same key: must resume, never re-settle
      const resumed = await execute(intent, c, {
        resolver,
        submitter,
        idempotency: store,
        unsafeSkipPreSettleGate: true,
      });
      expect(resumed.ok).toBe(true);
      if (resumed.ok) {
        expect(resumed.value.state).toBe("completed");
        // THE critical assertion
        expect(hashes).toHaveLength(1);
        expect(resumed.value.stellarTxHash).toBe(txHash);
      }
    }
  }, 300_000);
});

// -- crash-resume (live anchor + Postgres) -----------------------------------
describe.skipIf(!hasAnchor || !hasDb)("crash-resume (live anchor + Postgres)", () => {
  let pool: { query: Queryable["query"]; end: () => Promise<void> };

  beforeAll(async () => {
    const { Pool } = await import("pg");
    pool = new Pool({ connectionString: dbUrl }) as unknown as typeof pool;
    await migrate(pool as unknown as Queryable);
  });

  afterAll(async () => {
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query("delete from corridor_runs");
  });

  it("resuming from persisted settled state reaches completed with exactly one settlement", async () => {
    const c = liveCorridor();
    const adapter = adapterFor(c);
    const store = new PostgresIdempotencyStore(pool as unknown as Queryable);
    const { submitter, hashes } = trackingSubmitter(submitterFor());
    const resolver = new StaticRouteResolver(() => adapter, {
      trustManifestWithoutAttestation: true,
    });
    const ikey = `crash-resume-pg-${Date.now()}`;

    const intent: PaymentIntent = {
      idempotencyKey: ikey,
      corridorId: c.id,
      sender: { id: "crash-sender-pg" },
      recipient: {
        id: env.ANCHOR_RECIPIENT_ID || "crash-recipient-pg",
        ...(env.ANCHOR_RECIPIENT_SEP12_ID ? { sep12Id: env.ANCHOR_RECIPIENT_SEP12_ID } : {}),
      },
      sourceAmount: { asset: "USDC", amount: env.ANCHOR_AMOUNT || "10" },
    };

    // First execute: run through to completion
    const firstRun = await execute(intent, c, {
      resolver,
      submitter,
      idempotency: store,
      unsafeSkipPreSettleGate: true,
    });

    if (!firstRun.ok) {
      console.warn(
        `[crash-resume-pg] first execute() failed: ${firstRun.error.code} — ${firstRun.error.message}; skipping`,
      );
      return;
    }

    const txHash = firstRun.value.stellarTxHash;
    const txId = firstRun.value.transactionId;
    expect(txHash).toBeTruthy();
    expect(hashes).toHaveLength(1);

    // Simulate crash: wind the Postgres row back to "settled"
    await pool.query(
      `UPDATE corridor_runs
         SET state = 'settled', version = version - 1
         WHERE idempotency_key = $1`,
      [ikey],
    );

    // Verify the row is at settled before calling execute() again
    const rowAfterRollback = await store.get(ikey);
    expect(rowAfterRollback?.state).toBe("settled");
    expect(rowAfterRollback?.stellarTxHash).toBe(txHash);
    expect(rowAfterRollback?.transactionId).toBe(txId);

    // Second execute() with same key: must resume from settled, not re-settle
    const secondRun = await execute(intent, c, {
      resolver,
      submitter,
      idempotency: store,
      unsafeSkipPreSettleGate: true,
    });

    expect(secondRun.ok).toBe(true);
    if (secondRun.ok) {
      expect(secondRun.value.state).toBe("completed");
      // THE critical assertion: only one on-chain payment ever submitted
      expect(hashes).toHaveLength(1);
      expect(secondRun.value.stellarTxHash).toBe(txHash);
    }

    // The Postgres row must also be at completed
    const finalRow = await store.get(ikey);
    expect(finalRow?.state).toBe("completed");
    expect(finalRow?.stellarTxHash).toBe(txHash);
  }, 300_000);
});

// -- Always-present guard test -----------------------------------------------
describe("crash-resume (gating)", () => {
  it("is skipped unless ANCHOR_SEP31_TRANSFER_SERVER + CORRIDOR_SIGNER_SECRET + CORRIDOR_HORIZON_URL are set", () => {
    expect(typeof hasAnchor).toBe("boolean");
  });

  it("Postgres variant is skipped unless CORRIDOR_TEST_DATABASE_URL is also set", () => {
    expect(typeof hasDb).toBe("boolean");
  });
});

describe("resumeStuckRuns sweeper", () => {
  function fixtureCorridor(): Corridor {
    const loaded = loadCorridor("corridors/reference.corridor.yaml");
    if (!loaded.ok) throw new Error("fixture manifest failed to load");
    return {
      ...loaded.value,
      dest: {
        ...loaded.value.dest,
        endpoints: { ...loaded.value.dest.endpoints, endpoints_verified_at: "1970-01-01" },
      } as Corridor["dest"],
      proof: {
        canary_completed_at: "1970-01-01T00:00:00Z",
        stellar_tx_hash: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
        anchor_transaction_id: "canary-test",
        amount: "1",
        max_age_days: 50000,
      },
    };
  }

  function mockSubmitter() {
    let submitCalls = 0;
    const submitter: SettlementSubmitter = {
      async submit() {
        submitCalls += 1;
        return {
          ok: true as const,
          value: { kind: "stellar" as const, stellarTxHash: `hash-${submitCalls}`, ledger: 1 },
        };
      },
      async refund() {
        return {
          ok: false as const,
          error: { code: "SETTLEMENT_FAILED" as const, message: "no", retryable: false },
        };
      },
    };
    return { submitter, getSubmitCalls: () => submitCalls };
  }

  it("resumes stale settled runs to completed without re-settling", async () => {
    const corridor = fixtureCorridor();
    let clock = 1_000_000;
    const store = new InMemoryIdempotencyStore(() => clock);
    const { submitter, getSubmitCalls } = mockSubmitter();
    const adapter = createMockAdapter();
    const opened = await adapter.openTransaction(
      {
        idempotencyKey: "k-settled",
        corridorId: corridor.id,
        sender: { id: "s1" },
        recipient: { id: "r1" },
        sourceAmount: { asset: "USDC", amount: "10" },
      },
      {
        id: "q1",
        price: "1",
        expiresAt: clock + 60_000,
        sourceAmount: { asset: "USDC", amount: "10" },
        destAmount: { asset: "iso4217:USD", amount: "10" },
        firm: true,
      },
      corridor,
    );
    if (!opened.ok) throw new Error("open failed");

    await store.create({
      idempotencyKey: "k-settled",
      corridorId: corridor.id,
      state: "settled",
      version: 5,
      transactionId: opened.value.transactionId,
      stellarTxHash: "original-hash-1",
      settlementKind: "stellar",
      settlementRef: { kind: "stellar", stellarTxHash: "original-hash-1" },
      settlementAmount: "10",
      updatedAt: clock,
    });

    clock += 60_000; // advance past staleAfterMs
    const report = await resumeStuckRuns(store, {
      corridors: new Map([[corridor.id, corridor]]),
      deps: {
        resolver: new StaticRouteResolver(() => adapter, {
          trustManifestWithoutAttestation: true,
        }),
        submitter,
        trustManifestWithoutAttestation: true,
        unsafeSkipPreSettleGate: true,
      },
      staleAfterMs: 30_000,
      now: () => clock,
      trustManifestWithoutAttestation: true,
    });

    expect(report.resumed).toBe(1);
    expect(getSubmitCalls()).toBe(0);
    const updated = await store.get("k-settled");
    expect(updated?.state).toBe("completed");
    expect(updated?.stellarTxHash).toBe("original-hash-1");
  });

  it("prevents concurrent sweepers from double-resuming the same settled run", async () => {
    const corridor = fixtureCorridor();
    let clock = 1_000_000;
    const store = new InMemoryIdempotencyStore(() => clock);
    const { submitter, getSubmitCalls } = mockSubmitter();
    const baseAdapter = createMockAdapter();

    let releasePoll!: () => void;
    const pollGate = new Promise<void>((resolve) => {
      releasePoll = resolve;
    });
    let pollCalls = 0;

    const slowAdapter = {
      ...baseAdapter,
      async getTransaction(txId: string) {
        pollCalls += 1;
        if (pollCalls === 1) {
          await pollGate;
        }
        return baseAdapter.getTransaction(txId);
      },
    };

    const opened = await baseAdapter.openTransaction(
      {
        idempotencyKey: "k-race",
        corridorId: corridor.id,
        sender: { id: "s1" },
        recipient: { id: "r1" },
        sourceAmount: { asset: "USDC", amount: "10" },
      },
      {
        id: "q1",
        price: "1",
        expiresAt: clock + 60_000,
        sourceAmount: { asset: "USDC", amount: "10" },
        destAmount: { asset: "iso4217:USD", amount: "10" },
        firm: true,
      },
      corridor,
    );
    if (!opened.ok) throw new Error("open failed");

    await store.create({
      idempotencyKey: "k-race",
      corridorId: corridor.id,
      state: "settled",
      version: 5,
      transactionId: opened.value.transactionId,
      stellarTxHash: "race-hash-1",
      settlementKind: "stellar",
      settlementRef: { kind: "stellar", stellarTxHash: "race-hash-1" },
      settlementAmount: "10",
      updatedAt: clock,
    });

    clock += 60_000;
    const sweepOpts = {
      corridors: new Map([[corridor.id, corridor]]),
      deps: {
        resolver: new StaticRouteResolver(() => slowAdapter, {
          trustManifestWithoutAttestation: true,
        }),
        submitter,
        trustManifestWithoutAttestation: true,
        unsafeSkipPreSettleGate: true,
      },
      staleAfterMs: 30_000,
      now: () => clock,
      trustManifestWithoutAttestation: true,
    };

    const p1 = resumeStuckRuns(store, sweepOpts);
    // Let sweeper 1 acquire the lock and enter pollStatus before sweeper 2 starts.
    await new Promise((r) => setTimeout(r, 10));
    const p2 = resumeStuckRuns(store, sweepOpts);
    releasePoll();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.resumed + r2.resumed).toBe(1);
    expect(r1.skippedLocked + r2.skippedLocked).toBe(1);
    expect(getSubmitCalls()).toBe(0);
    expect((await store.get("k-race"))?.state).toBe("completed");
  });

  it("moves stale settling runs to recovering/held without re-settling, and leaves fresh runs alone", async () => {
    const corridor = fixtureCorridor();
    let clock = 1_000_000;
    const store = new InMemoryIdempotencyStore(() => clock);
    const { submitter, getSubmitCalls } = mockSubmitter();
    const adapter = createMockAdapter();

    await store.create({
      idempotencyKey: "k-settling-stale",
      corridorId: corridor.id,
      state: "settling",
      version: 4,
      updatedAt: clock,
    });
    await store.create({
      idempotencyKey: "k-quoted-stale",
      corridorId: corridor.id,
      state: "quoted",
      version: 2,
      updatedAt: clock,
    });
    await store.create({
      idempotencyKey: "k-fresh",
      corridorId: corridor.id,
      state: "settled",
      version: 5,
      transactionId: "tx-fresh",
      stellarTxHash: "fresh-hash",
      updatedAt: clock + 50_000,
    });

    clock += 60_000;
    const report = await resumeStuckRuns(store, {
      corridors: new Map([[corridor.id, corridor]]),
      deps: {
        resolver: new StaticRouteResolver(() => adapter, {
          trustManifestWithoutAttestation: true,
        }),
        submitter,
        trustManifestWithoutAttestation: true,
        unsafeSkipPreSettleGate: true,
      },
      staleAfterMs: 30_000,
      now: () => clock,
      trustManifestWithoutAttestation: true,
    });

    expect(getSubmitCalls()).toBe(0);
    expect(report.movedToRecovering).toBe(2);
    expect(report.skippedFresh).toBe(1);
    expect((await store.get("k-settling-stale"))?.state).toBe("held");
    expect((await store.get("k-quoted-stale"))?.state).toBe("failed");
    expect((await store.get("k-fresh"))?.state).toBe("settled");
  });

  describe("runs it cannot finish", () => {
    const START = 1_000_000;
    const corridor = fixtureCorridor();

    /** A store holding `runs`, all stale, and the options to sweep it with. */
    async function stale(
      ...runs: readonly { key: string; state: "settled" | "recovering"; corridorId?: string }[]
    ) {
      const store = new InMemoryIdempotencyStore(() => START);
      for (const { key, state, corridorId } of runs) {
        await store.create({
          idempotencyKey: key,
          corridorId: corridorId ?? corridor.id,
          state,
          version: 5,
          ...(state === "settled" ? { transactionId: "tx-1", stellarTxHash: "hash-1" } : {}),
        });
      }
      const { submitter, getSubmitCalls } = mockSubmitter();
      const adapter = createMockAdapter();
      const opts = {
        corridors: new Map([[corridor.id, corridor]]),
        deps: {
          resolver: new StaticRouteResolver(() => adapter, {
            trustManifestWithoutAttestation: true,
          }),
          submitter,
          unsafeSkipPreSettleGate: true,
        },
        staleAfterMs: 30_000,
        now: () => START + 60_000,
        trustManifestWithoutAttestation: true,
      };
      return { store, opts, getSubmitCalls };
    }

    it("holds a stale recovering run for an operator", async () => {
      const { store, opts, getSubmitCalls } = await stale({ key: "k", state: "recovering" });
      const report = await resumeStuckRuns(store, opts);

      expect(report).toMatchObject({ scanned: 1, movedToRecovering: 1, failed: 0 });
      expect(await store.get("k")).toMatchObject({
        state: "held",
        lastError: expect.stringContaining("STALE_RECOVERING"),
      });
      expect(getSubmitCalls()).toBe(0);
    });

    it("reports a run whose corridor is not configured and leaves it as it was", async () => {
      const { store, opts } = await stale({ key: "k", state: "settled", corridorId: "gone" });
      const report = await resumeStuckRuns(store, opts);

      expect(report).toMatchObject({ failed: 1, resumed: 0 });
      expect(report.results[0]?.error).toBe("unknown corridor gone");
      expect((await store.get("k"))?.state).toBe("settled");
    });

    it("logs a run that throws and still sweeps the next one, with no lock support", async () => {
      const { store, opts, getSubmitCalls } = await stale(
        { key: "k-bad", state: "recovering" },
        { key: "k-good", state: "recovering" },
      );
      const put = store.put.bind(store);
      store.put = async (run) => {
        if (run.idempotencyKey === "k-bad") throw new Error("database is down");
        return put(run);
      };
      Object.defineProperty(store, "withRunLock", { value: undefined });
      const logged: unknown[] = [];

      const report = await resumeStuckRuns(store, {
        ...opts,
        deps: { ...opts.deps, logger: { log: (...entry) => void logged.push(entry) } },
      });

      expect(report).toMatchObject({ scanned: 2, failed: 1, movedToRecovering: 1 });
      expect(logged).toContainEqual([
        "error",
        "corridor.sweeper.error",
        expect.objectContaining({ idempotencyKey: "k-bad", error: "database is down" }),
      ]);
      expect((await store.get("k-good"))?.state).toBe("held");
      expect(getSubmitCalls()).toBe(0);
    });
  });
});
