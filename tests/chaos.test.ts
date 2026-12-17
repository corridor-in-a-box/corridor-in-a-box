import { describe, expect, it } from "vitest";
import { createMockAdapter, type AnchorAdapter } from "@corridor/adapter-kit";
import {
  InMemoryIdempotencyStore,
  createMockSubmitter,
  execute,
  type EngineDeps,
  type SettlementSubmitter,
} from "@corridor/engine";
import { parseCorridor, type Corridor } from "@corridor/manifest";
import { StaticRouteResolver } from "@corridor/router";
import { fail, type PaymentIntent } from "@corridor/types";

function chaosCorridor(): Corridor {
  const r = parseCorridor({
    id: "chaos-lane",
    source: { name: "S", asset: "USDC", endpoints: { home_domain: "s.example" } },
    dest: {
      name: "D",
      asset: "iso4217:USD",
      endpoints: {
        home_domain: "d.example",
        transfer_server_sep31: "https://d.example/sep31",
        endpoints_verified_at: "1970-01-01",
      },
    },
    fx: { path: ["USDC", "USD"], who_holds_risk: "receiving_anchor" },
    compliance: { source_jurisdiction: "US", dest_jurisdiction: "US" },
    settlement: { network: "testnet", asset_issuer: "GISSUER" },
    recovery: { max_retries: 3, timeout_seconds: 60 },
    proof: {
      canary_completed_at: "1970-01-01T00:00:00Z",
      stellar_tx_hash: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
      anchor_transaction_id: "canary-chaos",
      amount: "1",
      max_age_days: 50000,
    },
  });
  if (!r.ok) throw new Error(`invalid chaos fixture: ${r.error.message}`);
  return r.value;
}

function chaosIntent(key: string): PaymentIntent {
  return {
    idempotencyKey: key,
    corridorId: "chaos-lane",
    sender: { id: "sender-1" },
    recipient: { id: "recipient-1" },
    sourceAmount: { asset: "USDC", amount: "25.00" },
  };
}

function countingSubmitter() {
  const inner = createMockSubmitter();
  let calls = 0;
  const submitter: SettlementSubmitter = {
    ...inner,
    async submit(req) {
      calls += 1;
      return inner.submit(req);
    },
  };
  return { submitter, calls: () => calls };
}

describe("multi-failure chaos scenarios (#1056)", () => {
  it("recovers from mid-quote timeout + anchor 503 burst and settles at most once across duplicate client retries", async () => {
    const base = createMockAdapter();
    let quoteAttempts = 0;
    let openAttempts = 0;
    let pollAttempts = 0;

    const flakyAdapter: AnchorAdapter = {
      ...base,
      async requestQuote(intent, corridor) {
        quoteAttempts += 1;
        if (quoteAttempts === 1) {
          return fail("ANCHOR_UNAVAILABLE", "simulated mid-quote timeout", {
            retryable: true,
          });
        }
        return base.requestQuote(intent, corridor);
      },
      async openTransaction(intent, quote, corridor) {
        openAttempts += 1;
        if (openAttempts === 1) {
          return fail("ANCHOR_UNAVAILABLE", "simulated HTTP 503 burst on open", {
            retryable: true,
          });
        }
        return base.openTransaction(intent, quote, corridor);
      },
      async getTransaction(txId) {
        pollAttempts += 1;
        if (pollAttempts <= 2) {
          return fail("ANCHOR_UNAVAILABLE", "simulated HTTP 503 burst on poll", {
            retryable: true,
          });
        }
        return base.getTransaction(txId);
      },
    };

    const { submitter, calls } = countingSubmitter();
    const idempotency = new InMemoryIdempotencyStore();
    let fakeNow = Date.now();
    const deps: EngineDeps = {
      resolver: new StaticRouteResolver(() => flakyAdapter, {
        trustManifestWithoutAttestation: true,
      }),
      submitter,
      idempotency,
      now: () => fakeNow,
      sleep: async (ms) => {
        fakeNow += ms;
      },
      trustManifestWithoutAttestation: true,
      unsafeSkipPreSettleGate: true,
    };

    const c = chaosCorridor();

    // 1. Mid-quote timeout: fails cleanly before settlement, and duplicate retry never settles.
    const timeoutIntent = chaosIntent("chaos-quote-timeout-1");
    const t1 = await execute(timeoutIntent, c, deps);
    const t2 = await execute(timeoutIntent, c, deps);
    expect(t1.ok).toBe(false);
    expect(t2.ok).toBe(false);
    expect(calls()).toBe(0);

    // 2. Open 503 burst: fails cleanly before settlement, and duplicate retry never settles.
    const openFailIntent = chaosIntent("chaos-open-503-1");
    const o1 = await execute(openFailIntent, c, deps);
    const o2 = await execute(openFailIntent, c, deps);
    expect(o1.ok).toBe(false);
    expect(o2.ok).toBe(false);
    expect(calls()).toBe(0);

    // 3. Post-settle poll 503 burst + duplicate client retries: settles once and completes.
    const pollBurstIntent = chaosIntent("chaos-poll-503-1");
    const p1 = await execute(pollBurstIntent, c, deps);
    const p2 = await execute(pollBurstIntent, c, deps);
    expect(p1.ok).toBe(true);
    if (p1.ok) expect(p1.value.state).toBe("completed");
    expect(p2.ok).toBe(true);
    if (p2.ok) expect(p2.value.state).toBe("completed");
    expect(calls()).toBe(1);
  });

  it("prevents double-settlement under transient DB reconnect errors and concurrent duplicate retries", async () => {
    const base = createMockAdapter();
    const innerStore = new InMemoryIdempotencyStore();
    let getCalls = 0;

    const flakyStore = new Proxy(innerStore, {
      get(target, prop, receiver) {
        if (prop === "get") {
          return async (key: string) => {
            getCalls += 1;
            if (getCalls === 1) {
              throw new Error("simulated DB connection reset");
            }
            return target.get(key);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const { submitter, calls } = countingSubmitter();
    let fakeNow = Date.now();
    const deps: EngineDeps = {
      resolver: new StaticRouteResolver(() => base, {
        trustManifestWithoutAttestation: true,
      }),
      submitter,
      idempotency: flakyStore,
      now: () => fakeNow,
      sleep: async (ms) => {
        fakeNow += ms;
      },
      trustManifestWithoutAttestation: true,
      unsafeSkipPreSettleGate: true,
    };

    const c = chaosCorridor();
    const intent = chaosIntent("chaos-db-reconnect-1");

    // First call hits simulated DB reconnect failure.
    await expect(execute(intent, c, deps)).rejects.toThrow("simulated DB connection reset");
    expect(calls()).toBe(0);

    // Concurrent duplicate retries after DB reconnect must settle at most once.
    const [a, b, d] = await Promise.all([
      execute(intent, c, deps),
      execute(intent, c, deps),
      execute(intent, c, deps),
    ]);

    expect(calls()).toBe(1);
    expect([a, b, d].some((r) => r.ok && r.value.state === "completed")).toBe(true);
  });
});
