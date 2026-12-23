// Drives the engine end to end against the scriptable mock anchor
// (examples/mock-anchor): no network, no Stellar payment, no containers.

import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyReceiptSignature } from "@corridor/receipts";
import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { Sep10Client } from "@corridor/adapter-kit";
import { loadCorridor, type Corridor } from "@corridor/manifest";
import { Sep31Adapter } from "@corridor/sep31";
import { StaticRouteResolver } from "@corridor/router";
import {
  InMemoryIdempotencyStore,
  createMockSubmitter,
  execute,
  type EngineDeps,
  type SettlementSubmitter,
} from "@corridor/engine";
import type { PaymentIntent } from "@corridor/types";
import {
  SCENARIOS,
  startMockAnchor,
  type MockAnchor,
  type Scenario,
} from "../examples/mock-anchor/server";

const MANIFEST = fileURLToPath(new URL("../corridors/mock.corridor.yaml", import.meta.url));

let anchor: MockAnchor;

beforeEach(async () => {
  anchor = await startMockAnchor();
});

afterEach(async () => {
  await anchor.close();
});

/** The shipped manifest, repointed from its fixed port to this test's server. */
function corridor(): Corridor {
  const loaded = loadCorridor(MANIFEST);
  if (!loaded.ok) throw new Error(`mock manifest failed to load: ${loaded.error.message}`);
  const e = loaded.value.dest.endpoints;
  if (!("transfer_server_sep31" in e)) throw new Error("mock manifest is not SEP-31");
  return {
    ...loaded.value,
    // Shorter windows than the shipped ones, so the polling that waits out a stall or an
    // unreported refund (one real HTTP call per fake 2s) stays a handful of calls.
    recovery: { ...loaded.value.recovery, timeout_seconds: 60, refund_wait_seconds: 20 },
    dest: {
      ...loaded.value.dest,
      endpoints: {
        ...e,
        home_domain: new URL(anchor.url).host,
        transfer_server_sep31: `${anchor.url}/sep31`,
        web_auth: `${anchor.url}/auth`,
        kyc_server: `${anchor.url}/sep12`,
        quote_server: `${anchor.url}/sep38`,
      },
    },
  } as Corridor;
}

const intent = (key: string): PaymentIntent => ({
  idempotencyKey: key,
  corridorId: "mock",
  sender: { id: "sender", anchorCustomerId: "cust-sender" },
  recipient: { id: "recipient", anchorCustomerId: "cust-recipient" },
  sourceAmount: { asset: "USDC", amount: "10.00" },
});

interface Harness {
  run: () => ReturnType<typeof execute>;
  settled: () => number;
}

/**
 * An engine wired to the mock anchor. The mock submitter stands in for the chain,
 * and then tells the anchor the payment arrived, which is what a real anchor
 * learns from Horizon. The clock is fake, so a stalled run times out instantly.
 */
function harness(key: string, scenario: Scenario): Harness {
  anchor.setScenario(scenario);
  const c = corridor();
  const adapter = new Sep31Adapter(c);
  const inner = createMockSubmitter();
  let settled = 0;
  const submitter: SettlementSubmitter = {
    ...inner,
    submit: async (req) => {
      const r = await inner.submit(req);
      if (r.ok) {
        settled += 1;
        anchor.markReceived();
      }
      return r;
    },
  };
  let t = Date.now();
  const deps: EngineDeps = {
    resolver: new StaticRouteResolver(() => adapter, {
      trustManifestWithoutAttestation: true,
    }),
    submitter,
    gate: { evaluate: async () => ({ passed: true, results: [] }) },
    idempotency: new InMemoryIdempotencyStore(),
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
  };
  return { run: () => execute(intent(key), c, deps), settled: () => settled };
}

describe("mock anchor: the protocol surface", () => {
  it("publishes a stellar.toml naming its own endpoints", async () => {
    const res = await fetch(`${anchor.url}/.well-known/stellar.toml`);
    const toml = await res.text();
    expect(res.status).toBe(200);
    expect(toml).toContain(`WEB_AUTH_ENDPOINT="${anchor.url}/auth"`);
    expect(toml).toContain(`DIRECT_PAYMENT_SERVER="${anchor.url}/sep31"`);
  });

  it("completes a SEP-10 handshake for a signer and hands back a JWT with an expiry", async () => {
    const key = Keypair.random();
    const client = new Sep10Client(`${anchor.url}/auth`, new URL(anchor.url).host, {
      account: key.publicKey(),
      signChallenge: async (xdr, passphrase) => {
        const tx = TransactionBuilder.fromXDR(xdr, passphrase);
        tx.sign(key);
        return tx.toXDR();
      },
    });
    const token = await client.token();
    expect(token.ok).toBe(true);
    if (token.ok) expect(token.value?.split(".")).toHaveLength(3);
  });

  it("refuses a challenge that was never signed by the client", async () => {
    const key = Keypair.random();
    const challenge = (await (
      await fetch(`${anchor.url}/auth?account=${key.publicKey()}`)
    ).json()) as { transaction: string };
    const res = await fetch(`${anchor.url}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ transaction: challenge.transaction }),
    });
    expect(res.status).toBe(400);
  });

  it("switches scenario over the control endpoint and rejects unknown ones", async () => {
    const post = (scenario: string) =>
      fetch(`${anchor.url}/__control/scenario`, {
        method: "POST",
        body: JSON.stringify({ scenario }),
      });
    expect((await post("stall")).status).toBe(200);
    expect((await post("explode")).status).toBe(400);
  });

  it("takes a configured quote fee off the buy amount and keeps total_price consistent", async () => {
    const priced = await startMockAnchor({ quoteFee: "0.25" });
    try {
      const res = await fetch(`${priced.url}/sep38/quote`, {
        method: "POST",
        body: JSON.stringify({ sell_asset: "stellar:USDC:G", sell_amount: "10.00" }),
      });
      const q = (await res.json()) as {
        buy_amount: string;
        total_price: string;
        fee: { total: string };
      };
      expect(res.status).toBe(201);
      expect(q.buy_amount).toBe("9.75");
      expect(q.fee.total).toBe("0.25");
      expect(Number(q.total_price) * Number(q.buy_amount)).toBeCloseTo(10, 5);

      const fine = await fetch(`${priced.url}/sep38/quote`, {
        method: "POST",
        body: JSON.stringify({ sell_asset: "stellar:USDC:G", sell_amount: "1.0012345" }),
      });
      expect(((await fine.json()) as { buy_amount: string }).buy_amount).toBe("0.7512345");
    } finally {
      await priced.close();
    }
  });

  it("lists every scenario the issue names", () => {
    expect([...SCENARIOS].sort()).toEqual(
      [
        "error_after_settle",
        "happy",
        "kyc_reject",
        "quote_expired",
        "refund_full",
        "refund_partial",
        "slow_pending_external",
        "stall",
      ].sort(),
    );
  });
});

describe("mock anchor: execute() through the scenarios", () => {
  it("happy: runs to completed and settles exactly once", async () => {
    const h = harness("mock-happy", "happy");
    const r = await h.run();
    expect(r.ok && r.value.state).toBe("completed");
    expect(h.settled()).toBe(1);
  });

  it("slow_pending_external: waits out pending_external, then completes", async () => {
    const h = harness("mock-slow", "slow_pending_external");
    const r = await h.run();
    expect(r.ok && r.value.state).toBe("completed");
  });

  it("kyc_reject: refuses before opening a transaction, so no money moves", async () => {
    const h = harness("mock-kyc", "kyc_reject");
    const r = await h.run();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("KYC_REJECTED");
    expect(h.settled()).toBe(0);
    expect(anchor.transactionIds()).toHaveLength(0);
  });

  it("quote_expired: does not settle on a quote that has already expired", async () => {
    const h = harness("mock-quote", "quote_expired");
    const r = await h.run();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("QUOTE_EXPIRED");
    expect(h.settled()).toBe(0);
  });

  it("stall: never completes, and the run is stopped rather than polled forever", async () => {
    const h = harness("mock-stall", "stall");
    const r = await h.run();
    expect(h.settled()).toBe(1);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("RECONCILE_STALLED");
  });

  it("error_after_settle: money moved, the anchor errored, and the run is flagged, not completed", async () => {
    const h = harness("mock-error", "error_after_settle");
    const r = await h.run();
    expect(h.settled()).toBe(1);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("RECONCILE_MISMATCH");
  });

  it.each(["refund_full", "refund_partial"] as const)(
    "%s: the anchor refunds, and the run is flagged, not completed",
    async (scenario) => {
      const h = harness(`mock-${scenario}`, scenario);
      const r = await h.run();
      expect(h.settled()).toBe(1);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe("RECONCILE_MISMATCH");
    },
  );
});

describe("mock anchor: opt-in /_admin/faults chaos endpoints", () => {
  it("returns 404 for /_admin/faults when disabled by default", async () => {
    const res = await fetch(`${anchor.url}/_admin/faults`);
    expect(res.status).toBe(404);
  });

  it("supports http503Burst, latencyMs, stuckPendingReceiver, and reset when enabled", async () => {
    const chaos = await startMockAnchor({ enableFaults: true });
    try {
      const initial = await fetch(`${chaos.url}/_admin/faults`).then((r) => r.json());
      expect(initial).toEqual({
        latencyMs: 0,
        http503Burst: 0,
        stuckPendingReceiver: false,
      });

      // Invalid values return 400.
      const bad = await fetch(`${chaos.url}/_admin/faults`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ http503Burst: -1 }),
      });
      expect(bad.status).toBe(400);

      // Inject 2 HTTP 503 responses.
      const setBurst = await fetch(`${chaos.url}/_admin/faults`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ http503Burst: 2 }),
      });
      expect(setBurst.status).toBe(200);

      expect((await fetch(`${chaos.url}/sep31/info`)).status).toBe(503);
      expect((await fetch(`${chaos.url}/sep31/info`)).status).toBe(503);
      expect((await fetch(`${chaos.url}/sep31/info`)).status).toBe(200);

      // Inject latency.
      await fetch(`${chaos.url}/_admin/faults`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ latencyMs: 40 }),
      });
      const t0 = Date.now();
      expect((await fetch(`${chaos.url}/sep31/info`)).status).toBe(200);
      expect(Date.now() - t0).toBeGreaterThanOrEqual(30);

      // Stuck pending_receiver mode.
      await fetch(`${chaos.url}/_admin/faults`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ latencyMs: 0, stuckPendingReceiver: true }),
      });
      const openRes = await fetch(`${chaos.url}/sep31/transactions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ amount: "10", receiver_id: "r1" }),
      });
      const opened = (await openRes.json()) as { id: string };
      chaos.markReceived(opened.id);

      const poll1 = (await fetch(`${chaos.url}/sep31/transactions/${opened.id}`).then((r) =>
        r.json(),
      )) as { transaction: { status: string } };
      const poll2 = (await fetch(`${chaos.url}/sep31/transactions/${opened.id}`).then((r) =>
        r.json(),
      )) as { transaction: { status: string } };
      expect(poll1.transaction.status).toBe("pending_receiver");
      expect(poll2.transaction.status).toBe("pending_receiver");

      // Reset clears all faults and lets transaction complete.
      const resetRes = await fetch(`${chaos.url}/_admin/faults`, { method: "DELETE" });
      expect(resetRes.status).toBe(200);
      expect(await resetRes.json()).toEqual({
        latencyMs: 0,
        http503Burst: 0,
        stuckPendingReceiver: false,
      });

      const poll3 = (await fetch(`${chaos.url}/sep31/transactions/${opened.id}`).then((r) =>
        r.json(),
      )) as { transaction: { status: string } };
      expect(poll3.transaction.status).toBe("completed");
    } finally {
      await chaos.close();
    }
  });
});

describe("signed poll responses (#918)", () => {
  it("signs the exact body with the key in stellar.toml", async () => {
    const toml = await (await fetch(`${anchor.url}/.well-known/stellar.toml`)).text();
    const key = /SIGNING_KEY="(G[A-Z2-7]{55})"/.exec(toml)![1]!;
    const opened = (await (
      await fetch(`${anchor.url}/sep31/transactions`, {
        method: "POST",
        body: JSON.stringify({ amount: "10", receiver_id: "r" }),
      })
    ).json()) as { id: string };

    const res = await fetch(`${anchor.url}/sep31/transactions/${opened.id}`);
    const body = await res.text();
    const [, t, s] = /^t=(\d+), s=(.+)$/.exec(res.headers.get("signature") ?? "")!;
    const verify = (sent: string) =>
      verifyReceiptSignature(
        Buffer.from(`${t}.${new URL(anchor.url).host}.${sent}`),
        Buffer.from(s!, "base64"),
        key,
      ).ok;

    expect(verify(body)).toBe(true);
    expect(verify(body.replace('"10"', '"11"'))).toBe(false);
  });
});
