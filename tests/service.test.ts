import { describe, expect, it } from "vitest";
import { request, type Server } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { parseCorridor, type Corridor } from "@corridor/manifest";
import { createMockAdapter, type AnchorAdapter } from "@corridor/adapter-kit";
import {
  StaticRouteResolver,
  UnattestedAnchorError,
  type AttestationSource,
  type RateSample,
} from "@corridor/router";
import { describePlannerContract } from "@corridor/router/testing";
import {
  InMemoryAuditLog,
  InMemoryCorridorHealthStore,
  InMemoryIdempotencyStore,
  createMockSubmitter,
  type EngineDeps,
  type Logger,
} from "@corridor/engine";
import {
  createService,
  gracefulShutdown,
  keyDigest,
  ownerRewrites,
  parseApiKeys,
  type RoutePlan,
  type ApiKey,
  type RoutePlanningOptions,
  type ServiceOptions,
} from "@corridor/service";
import { fail, ok, type CorridorErrorCode, type PaymentIntent } from "@corridor/types";

function corridor(): Corridor {
  const r = parseCorridor({
    id: "test",
    source: { name: "S", asset: "USDC", endpoints: { home_domain: "s.example" } },
    dest: {
      name: "D",
      asset: "iso4217:ARS",
      endpoints: {
        home_domain: "d.example",
        transfer_server_sep31: "https://d.example/sep31",
        endpoints_verified_at: "1970-01-01",
      },
    },
    fx: { path: ["ARS", "USDC", "ARS"], who_holds_risk: "receiving_anchor" },
    compliance: { source_jurisdiction: "AR", dest_jurisdiction: "AR" },
    settlement: { network: "public", asset_issuer: "GISSUER" },
    recovery: {},
    proof: {
      canary_completed_at: "1970-01-01T00:00:00Z",
      stellar_tx_hash: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
      anchor_transaction_id: "canary-test",
      amount: "1",
      max_age_days: 50000,
    },
  });
  if (!r.ok) throw new Error("fixture invalid");
  return r.value;
}

function intentBody(key = "p1"): PaymentIntent {
  return {
    idempotencyKey: key,
    corridorId: "test",
    sender: { id: "s" },
    recipient: { id: "r" },
    sourceAmount: { asset: "USDC", amount: "100.00" },
  };
}

function deps(adapterOpts = {}): EngineDeps {
  return {
    resolver: new StaticRouteResolver(() => createMockAdapter(adapterOpts), {
      trustManifestWithoutAttestation: true,
    }),
    submitter: createMockSubmitter(),
    idempotency: new InMemoryIdempotencyStore(),
    sleep: async () => {},
    trustManifestWithoutAttestation: true,
    unsafeSkipPreSettleGate: true,
  };
}

function svc(over: Partial<ServiceOptions> = {}) {
  return createService({
    corridors: new Map([["test", corridor()]]),
    deps: deps(),
    ...over,
  });
}

describe("service: POST /payments", () => {
  it("runs a payment and returns 200 completed", async () => {
    const s = svc();
    const r = await s.route({ method: "POST", path: "/payments", body: intentBody() });
    expect(r.status).toBe(200);
    expect((r.body as { state: string }).state).toBe("completed");
  });

  it("returns 200 on idempotent replay of a completed key", async () => {
    const s = svc();
    await s.route({ method: "POST", path: "/payments", body: intentBody("dup") });
    const r = await s.route({ method: "POST", path: "/payments", body: intentBody("dup") });
    expect(r.status).toBe(200);
  });

  it("maps a malformed amount to 422", async () => {
    const s = svc();
    const body = { ...intentBody(), sourceAmount: { asset: "USDC", amount: "1,000" } };
    const r = await s.route({ method: "POST", path: "/payments", body });
    expect(r.status).toBe(422);
  });

  it("maps a KYC rejection to 403", async () => {
    const s = createService({
      corridors: new Map([["test", corridor()]]),
      deps: deps({ kyc: "rejected" }),
    });
    const r = await s.route({ method: "POST", path: "/payments", body: intentBody() });
    expect(r.status).toBe(403);
  });

  it("returns 404 for an unknown corridor", async () => {
    const s = svc();
    const r = await s.route({
      method: "POST",
      path: "/payments",
      body: { ...intentBody(), corridorId: "nope" },
    });
    expect(r.status).toBe(404);
  });

  it("returns 400 for a malformed body", async () => {
    const s = svc();
    const r = await s.route({ method: "POST", path: "/payments", body: { foo: "bar" } });
    expect(r.status).toBe(400);
  });
});

describe("service: strict payment body validation", () => {
  // Table-driven: every rejection names the field that caused it. The old
  // isPaymentBody() answered only "somewhere in here, one of six fields is not
  // a string", which is useless to the caller and silent about everything
  // else the engine was about to trust.
  const full = () => intentBody();
  const manyFields = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, "v"]));

  const rejections: Array<{ name: string; body: unknown; field: string }> = [
    { name: "a non-object body", body: "payments", field: "<body>" },
    { name: "a null body", body: null, field: "<body>" },
    { name: "an array body", body: [intentBody()], field: "<body>" },
    { name: "an empty body", body: {}, field: "idempotencyKey" },
    {
      name: "a non-string idempotencyKey",
      body: { ...full(), idempotencyKey: 42 },
      field: "idempotencyKey",
    },
    {
      name: "an empty idempotencyKey",
      body: { ...full(), idempotencyKey: "" },
      field: "idempotencyKey",
    },
    {
      name: "an idempotencyKey outside [A-Za-z0-9._:-]",
      body: { ...full(), idempotencyKey: "key with spaces/slash" },
      field: "idempotencyKey",
    },
    {
      name: "an idempotencyKey over 128 characters",
      body: { ...full(), idempotencyKey: "a".repeat(129) },
      field: "idempotencyKey",
    },
    {
      name: "a non-string corridorId",
      body: { ...full(), corridorId: 7 },
      field: "corridorId",
    },
    {
      name: "an empty corridorId",
      body: { ...full(), corridorId: "" },
      field: "corridorId",
    },
    {
      name: "a corridorId over 128 characters",
      body: { ...full(), corridorId: "c".repeat(129) },
      field: "corridorId",
    },
    { name: "an unknown top-level field", body: { ...full(), memo: "hi" }, field: "memo" },
    {
      name: "a missing sender",
      body: { ...full(), sender: undefined },
      field: "sender",
    },
    { name: "a non-object sender", body: { ...full(), sender: "s" }, field: "sender" },
    { name: "a sender without id", body: { ...full(), sender: {} }, field: "sender.id" },
    {
      name: "a non-string sender.id",
      body: { ...full(), sender: { id: 1 } },
      field: "sender.id",
    },
    {
      name: "an empty sender.id",
      body: { ...full(), sender: { id: "" } },
      field: "sender.id",
    },
    {
      name: "a non-string sender.sep12Id",
      body: { ...full(), sender: { id: "s", sep12Id: 42 } },
      field: "sender.sep12Id",
    },
    {
      name: "a non-string recipient.sep12Id",
      body: { ...full(), recipient: { id: "r", sep12Id: { a: 1 } } },
      field: "recipient.sep12Id",
    },
    {
      name: "a non-string recipient.anchorCustomerId",
      body: { ...full(), recipient: { id: "r", anchorCustomerId: 7 } },
      field: "recipient.anchorCustomerId",
    },
    {
      name: "a non-string recipient.id",
      body: { ...full(), recipient: { id: null } },
      field: "recipient.id",
    },
    {
      name: "an unknown field inside a party",
      body: { ...full(), sender: { id: "s", nickname: "bud" } },
      field: "sender.nickname",
    },
    {
      name: "a missing sourceAmount",
      body: { ...full(), sourceAmount: undefined },
      field: "sourceAmount",
    },
    {
      name: "a non-object sourceAmount",
      body: { ...full(), sourceAmount: "100 USDC" },
      field: "sourceAmount",
    },
    {
      name: "a missing sourceAmount.asset",
      body: { ...full(), sourceAmount: { amount: "100.00" } },
      field: "sourceAmount.asset",
    },
    {
      name: "an empty sourceAmount.asset",
      body: { ...full(), sourceAmount: { asset: "", amount: "100.00" } },
      field: "sourceAmount.asset",
    },
    {
      name: "a non-string sourceAmount.amount",
      body: { ...full(), sourceAmount: { asset: "USDC", amount: 100 } },
      field: "sourceAmount.amount",
    },
    {
      name: "an array destinationFields",
      body: { ...full(), destinationFields: ["routing"] },
      field: "destinationFields",
    },
    {
      name: "a nested (non-flat) destinationFields value",
      body: { ...full(), destinationFields: { routing: { n: "021000021" } } },
      field: "destinationFields.routing",
    },
    {
      name: "a destinationFields value over 256 characters",
      body: { ...full(), destinationFields: { account: "x".repeat(257) } },
      field: "destinationFields.account",
    },
    {
      name: "destinationFields with more than 50 keys",
      body: { ...full(), destinationFields: manyFields },
      field: "destinationFields",
    },
  ];

  it.each(rejections)("rejects $name with field $field", async ({ body, field }) => {
    const r = await svc().route({ method: "POST", path: "/payments", body });
    expect(r.status).toBe(400);
    const out = r.body as { error: string; field: string; reason: string };
    expect(out.error).toBe("invalid payment body");
    expect(out.field).toBe(field);
    expect(typeof out.reason).toBe("string");
    expect(out.reason.length).toBeGreaterThan(0);
  });

  it("rejects an asset matching neither the corridor's source nor bridge asset", async () => {
    const r = await svc().route({
      method: "POST",
      path: "/payments",
      body: { ...intentBody(), sourceAmount: { asset: "BTC", amount: "1.00" } },
    });
    expect(r.status).toBe(422);
    const out = r.body as { error: string; field: string };
    expect(out.error).toBe("AMOUNT_INVALID");
    expect(out.field).toBe("sourceAmount.asset");
  });

  it("accepts recipient.anchorCustomerId alongside the deprecated sep12Id", async () => {
    const r = await svc().route({
      method: "POST",
      path: "/payments",
      body: {
        ...intentBody("party-ref-ok"),
        recipient: { id: "r", sep12Id: "legacy-1", anchorCustomerId: "neutral-1" },
      },
    });
    expect(r.status).toBe(200);
  });

  it("still accepts a well-formed body end to end", async () => {
    const r = await svc().route({
      method: "POST",
      path: "/payments",
      body: {
        ...intentBody("strict-ok"),
        destinationFields: { receiver_routing_number: "021000021" },
      },
    });
    expect(r.status).toBe(200);
    expect((r.body as { state: string }).state).toBe("completed");
  });
});

describe("service: refused route", () => {
  it("answers 503 ROUTE_REFUSED and records the run as failed", async () => {
    const s = svc({
      deps: {
        ...deps(),
        resolver: {
          async resolve() {
            throw new UnattestedAnchorError("d.example", "no attestation on file");
          },
        },
      },
    });
    const r = await s.route({
      method: "POST",
      path: "/payments",
      body: intentBody("refused"),
    });
    expect(r.status).toBe(503);
    expect((r.body as { error: string }).error).toBe("ROUTE_REFUSED");

    const run = await s.route({ method: "GET", path: "/payments/refused" });
    expect(run.status).toBe(200);
    expect((run.body as { state: string }).state).toBe("failed");
  });
});

describe("service: GET /payments/:key", () => {
  it("returns the run state after a payment", async () => {
    const s = svc();
    await s.route({ method: "POST", path: "/payments", body: intentBody("look") });
    const r = await s.route({ method: "GET", path: "/payments/look" });
    expect(r.status).toBe(200);
    expect((r.body as { state: string }).state).toBe("completed");
  });

  it("exposes estimateGap in run status when recorded", async () => {
    const store = new InMemoryIdempotencyStore();
    await store.put({
      idempotencyKey: "with-gap",
      corridorId: "test",
      state: "completed",
      version: 5,
      estimateGap: "5.00",
    });
    const s = svc({ deps: { ...deps(), idempotency: store } });
    const r = await s.route({ method: "GET", path: "/payments/with-gap" });
    expect(r.status).toBe(200);
    expect((r.body as { estimateGap?: string }).estimateGap).toBe("5.00");
  });

  it("404s an unknown key", async () => {
    const r = await svc().route({ method: "GET", path: "/payments/missing" });
    expect(r.status).toBe(404);
  });
});

describe("service: body-size limit (HTTP server)", () => {
  async function listen(server: Server): Promise<{ port: number; close: () => void }> {
    server.listen(0);
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    return { port, close: () => server.close() };
  }

  function post(
    port: number,
    body: string,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = request(
        { host: "127.0.0.1", port, method: "POST", path: "/payments", headers },
        (res) => {
          let data = "";
          res.on("data", (c) => (data += c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: data }));
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  }

  it("rejects a body over the cap with 413 (declared Content-Length)", async () => {
    const { port, close } = await listen(svc({ maxBodyBytes: 64 }).server());
    try {
      const big = JSON.stringify({ blob: "x".repeat(500) });
      const res = await post(port, big, {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(big)),
      });
      expect(res.status).toBe(413);
    } finally {
      close();
    }
  });

  it("rejects an oversized streamed body with 413 (no/short Content-Length)", async () => {
    const { port, close } = await listen(svc({ maxBodyBytes: 64 }).server());
    try {
      // Chunked transfer: the server can't trust a declared length and must cap
      // the bytes it actually buffers.
      const res = await post(port, JSON.stringify({ blob: "x".repeat(500) }), {
        "content-type": "application/json",
        "transfer-encoding": "chunked",
      });
      expect(res.status).toBe(413);
    } finally {
      close();
    }
  });

  it("still serves a normal payment under the cap", async () => {
    const { port, close } = await listen(svc().server());
    try {
      const res = await post(port, JSON.stringify(intentBody("http-ok")), {
        "content-type": "application/json",
      });
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body).state).toBe("completed");
    } finally {
      close();
    }
  });
});

describe("service: auth + rate limiting + health", () => {
  it("healthz is public", async () => {
    const r = await svc({ apiKeys: new Set(["secret"]) }).route({
      method: "GET",
      path: "/healthz",
    });
    expect(r.status).toBe(200);
  });

  it("serves /metrics as text when a renderer is configured, public + unmetered", async () => {
    const s = svc({
      apiKeys: new Set(["secret"]),
      rateLimit: { capacity: 0, refillPerSec: 0 }, // would 429 everything if metered
      metricsText: () => "# TYPE corridor_transition counter\ncorridor_transition 3\n",
    });
    const r = await s.route({ method: "GET", path: "/metrics" });
    expect(r.status).toBe(200);
    expect(r.contentType).toContain("text/plain");
    expect(r.body).toContain("corridor_transition 3");
  });

  it("404s /metrics when no renderer is configured", async () => {
    const r = await svc().route({ method: "GET", path: "/metrics" });
    expect(r.status).toBe(404);
  });

  it("rejects requests without a valid API key", async () => {
    const s = svc({ apiKeys: new Set(["secret"]) });
    const noKey = await s.route({ method: "POST", path: "/payments", body: intentBody() });
    expect(noKey.status).toBe(401);
    const good = await s.route({
      method: "POST",
      path: "/payments",
      body: intentBody(),
      headers: { authorization: "Bearer secret" },
    });
    expect(good.status).toBe(200);
  });

  it("rate-limits after the bucket is drained", async () => {
    let t = 0;
    const s = svc({ rateLimit: { capacity: 2, refillPerSec: 0 }, now: () => t });
    const hit = () =>
      s.route({
        method: "GET",
        path: "/payments/x",
        headers: { "x-forwarded-for": "1.1.1.1" },
      });
    expect((await hit()).status).toBe(404); // allowed (token 1)
    expect((await hit()).status).toBe(404); // allowed (token 2)
    expect((await hit()).status).toBe(429); // drained
    t += 100; // no refill configured
    expect((await hit()).status).toBe(429);
  });

  it("keys the rate limiter per resolved client IP", async () => {
    const s = svc({ rateLimit: { capacity: 1, refillPerSec: 0 } });
    const hit = (clientIp: string) =>
      s.route({ method: "GET", path: "/payments/x", clientIp });
    expect((await hit("10.0.0.1")).status).toBe(404); // client A's only token
    expect((await hit("10.0.0.1")).status).toBe(429); // A drained
    expect((await hit("10.0.0.2")).status).toBe(404); // B has its own bucket
  });

  it("does not let a forged X-Forwarded-For mint fresh buckets", async () => {
    // Without trustProxy the raw header is ignored for keying, so spoofing it
    // can't dodge the limit — all such requests share the 'anon' bucket.
    const s = svc({ rateLimit: { capacity: 1, refillPerSec: 0 } });
    const hit = (xff: string) =>
      s.route({ method: "GET", path: "/payments/x", headers: { "x-forwarded-for": xff } });
    expect((await hit("9.9.9.1")).status).toBe(404);
    expect((await hit("9.9.9.2")).status).toBe(429); // different forged IP, still limited
  });

  it("uses an injected (async, shared-style) limiter over the default", async () => {
    const seen: string[] = [];
    let allow = true;
    const s = svc({
      // The shape a Redis-backed limiter would have: async take().
      rateLimiter: {
        async take(key: string) {
          seen.push(key);
          return allow;
        },
      },
    });
    const hit = () => s.route({ method: "GET", path: "/payments/x", clientIp: "5.5.5.5" });
    expect((await hit()).status).toBe(404);
    allow = false;
    expect((await hit()).status).toBe(429);
    expect(seen).toEqual(["ip:5.5.5.5", "ip:5.5.5.5"]);
  });
});

describe("service documentation sync", () => {
  it("documents every CorridorErrorCode, HTTP status code, and GET /metrics in web docs", async () => {
    const { docs } = await import("../web/lib/docs.js");
    const httpApiDoc = docs.find((d) => d.slug === "http-api");
    expect(httpApiDoc).toBeDefined();
    const body = httpApiDoc!.body;

    const errorCodes: CorridorErrorCode[] = [
      "MANIFEST_INVALID",
      "AMOUNT_INVALID",
      "QUOTE_UNAVAILABLE",
      "QUOTE_EXPIRED",
      "KYC_REQUIRED",
      "KYC_REJECTED",
      "ANCHOR_UNAVAILABLE",
      "SETTLEMENT_FAILED",
      "SETTLEMENT_TIMEOUT",
      "REFUND_UNSUPPORTED",
      "RECONCILE_MISMATCH",
      "RECONCILE_STALLED",
      "IDEMPOTENCY_CONFLICT",
    ];

    for (const code of errorCodes) {
      expect(body).toContain(code);
    }

    const expectedStatuses = [
      "200",
      "400",
      "401",
      "403",
      "404",
      "409",
      "413",
      "422",
      "429",
      "500",
      "501",
      "502",
      "504",
    ];
    for (const status of expectedStatuses) {
      expect(body).toContain(`\`${status}\``);
    }

    expect(body).toContain("GET /metrics");
  });
});

import { CallbackVerifier } from "@corridor/service";
import { vi } from "vitest";
import { InMemoryWaker } from "@corridor/engine";

describe("service: POST /callbacks/sep31/:corridorId", () => {
  it("callback wakes a pending reconcile", async () => {
    const waker = new InMemoryWaker();
    const s = createService({
      corridors: new Map([["test", corridor()]]),
      deps: { ...deps(), waker },
    });

    const origFetch = global.fetch;
    const spy = vi.spyOn(CallbackVerifier.prototype, "verify").mockResolvedValue(true);
    global.fetch = (async () => ({
      ok: true,
      text: async () =>
        'SIGNING_KEY="GB5K2F7N7XZK22RKV4K7XZK22RKV4K7XZK22RKV4K7XZK22RKV4K7XZK22"',
    })) as unknown as typeof fetch;

    try {
      let woken = false;
      waker.signal("tx-123").addEventListener("abort", () => {
        woken = true;
      });

      const tStr = Math.floor(Date.now() / 1000).toString();
      const r = await s.route({
        method: "POST",
        path: "/callbacks/sep31/test",
        headers: { signature: `t=${tStr}, s=abc` },
        body: { transaction: { id: "tx-123" } },
        rawBody: '{"transaction":{"id":"tx-123"}}',
      });

      if (r.status !== 200) console.log(r);
      expect(r.status).toBe(200);
      expect(woken).toBe(true);
    } finally {
      global.fetch = origFetch;
      spy.mockRestore();
    }
  });

  it("unsigned callback 401", async () => {
    const s = createService({ corridors: new Map([["test", corridor()]]), deps: deps() });
    const r = await s.route({
      method: "POST",
      path: "/callbacks/sep31/test",
      body: { transaction: { id: "tx-123" } },
    });
    expect(r.status).toBe(401);
  });
});

import { storeCheck } from "@corridor/service";

describe("service: GET /readyz", () => {
  it("returns 200 when all checks pass", async () => {
    const s = svc({
      readinessChecks: [
        { name: "db", check: async () => {} },
        { name: "cache", check: async () => {} },
      ],
    });
    const r = await s.route({ method: "GET", path: "/readyz" });
    expect(r.status).toBe(200);
    expect((r.body as { status: string }).status).toBe("ok");
    const checks = (r.body as { checks: { name: string; ok: boolean }[] }).checks;
    expect(checks).toEqual([
      { name: "db", ok: true },
      { name: "cache", ok: true },
    ]);
  });

  it("returns 503 when a check throws", async () => {
    const s = svc({
      readinessChecks: [
        {
          name: "db",
          check: async () => {
            throw new Error("connection refused");
          },
        },
      ],
    });
    const r = await s.route({ method: "GET", path: "/readyz" });
    expect(r.status).toBe(503);
    expect((r.body as { status: string }).status).toBe("degraded");
    const checks = (r.body as { checks: { name: string; ok: boolean }[] }).checks;
    expect(checks).toEqual([{ name: "db", ok: false }]);
  });

  it("returns 503 when a check times out", async () => {
    const s = svc({
      readinessChecks: [
        // never resolves
        { name: "slow", check: () => new Promise<void>(() => {}) },
      ],
      readinessTimeoutMs: 10,
    });
    const r = await s.route({ method: "GET", path: "/readyz" });
    expect(r.status).toBe(503);
    const checks = (r.body as { checks: { name: string; ok: boolean }[] }).checks;
    expect(checks).toEqual([{ name: "slow", ok: false }]);
  });

  it("returns 200 with no checks configured", async () => {
    const r = await svc().route({ method: "GET", path: "/readyz" });
    expect(r.status).toBe(200);
  });

  it("returns 503 while draining even if all checks pass", async () => {
    const s = svc({
      readinessChecks: [{ name: "db", check: async () => {} }],
    });
    await s.drain();
    const r = await s.route({ method: "GET", path: "/readyz" });
    expect(r.status).toBe(503);
    expect((r.body as { status: string }).status).toBe("draining");
  });

  it("is public and unmetered (rate limit does not apply)", async () => {
    const s = svc({
      rateLimit: { capacity: 0, refillPerSec: 0 }, // would 429 everything if metered
    });
    const r = await s.route({ method: "GET", path: "/readyz" });
    // Should be 200, not 429
    expect(r.status).toBe(200);
  });

  it("/healthz is unaffected by draining", async () => {
    const s = svc();
    await s.drain();
    const r = await s.route({ method: "GET", path: "/healthz" });
    expect(r.status).toBe(200);
    expect((r.body as { status: string }).status).toBe("ok");
  });
});

describe("service: drain()", () => {
  it("new POST /payments return 503 draining after drain() is called", async () => {
    const s = svc();
    await s.drain();
    const r = await s.route({ method: "POST", path: "/payments", body: intentBody() });
    expect(r.status).toBe(503);
    expect((r.body as { error: string }).error).toBe("draining");
  });

  it("in-flight execute() completes after drain() is called", async () => {
    const s = createService({
      corridors: new Map([["test", corridor()]]),
      deps: {
        ...deps(),
        // Fast adapter — no real sleep needed; just verifies tracking logic
        sleep: async () => {},
      },
    });

    // Start a payment
    const paymentPromise = s.route({
      method: "POST",
      path: "/payments",
      body: intentBody("inflight-1"),
    });

    // Call drain while payment is still running
    const drainPromise = s.drain();

    // New payments should be rejected
    const blockedR = await s.route({
      method: "POST",
      path: "/payments",
      body: intentBody("inflight-2"),
    });
    expect(blockedR.status).toBe(503);

    // Original payment still finishes
    const result = await paymentPromise;
    expect(result.status).toBe(200);

    // drain() resolves once in-flight work is done
    await drainPromise;

    // Nothing is left running, so a grace-timer log would list no keys.
    expect(s.inFlightKeys()).toEqual([]);
  });

  it("drain() resolves immediately when no payments are in-flight", async () => {
    const s = svc();
    // No payments started — drain should resolve right away
    await expect(s.drain()).resolves.toBeUndefined();
  });
});

describe("service: storeCheck helper", () => {
  it("passes when ping resolves", async () => {
    const check = storeCheck({ ping: async () => {} });
    expect(check.name).toBe("store");
    await expect(check.check()).resolves.toBeUndefined();
  });

  it("throws when ping rejects", async () => {
    const check = storeCheck(
      {
        ping: async () => {
          throw new Error("db down");
        },
      },
      "pg",
    );
    expect(check.name).toBe("pg");
    await expect(check.check()).rejects.toThrow("db down");
  });
});

// --- request-id correlation ------------------------------------------------
// A 500 at the edge is worthless on its own: without an id there is nothing to
// grep for in the log or the audit trail. These pin the round trip — the id the
// caller gets back is the id every line behind it was written under.

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Every line the engine logs, captured with its fields. */
function captureLogger(): {
  logger: Logger;
  lines: { msg: string; fields: Record<string, unknown> }[];
} {
  const lines: { msg: string; fields: Record<string, unknown> }[] = [];
  return {
    lines,
    logger: {
      log: (_level, msg, fields) => {
        lines.push({ msg, fields: { ...(fields ?? {}) } });
      },
    },
  };
}

/** One request over a real socket, with the response headers kept readable. */
function call(
  port: number,
  method: string,
  path: string,
  opts: { body?: string; headers?: Record<string, string> } = {},
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, method, path, headers: opts.headers, agent: false },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data }),
        );
      },
    );
    req.on("error", reject);
    req.end(opts.body);
  });
}

describe("service: X-Request-Id propagation", () => {
  it("mints a request id and echoes it when the caller sent none", async () => {
    const r = await svc().route({ method: "GET", path: "/healthz" });
    const id = r.headers?.["x-request-id"];
    expect(id).toMatch(UUID_V4);
  });

  it("echoes a valid inbound id verbatim", async () => {
    const inbound = "job.2026-01_A-99";
    const r = await svc().route({
      method: "GET",
      path: "/healthz",
      headers: { "x-request-id": inbound },
    });
    expect(r.headers?.["x-request-id"]).toBe(inbound);
  });

  it("replaces an inbound id that is too long or has the wrong charset", async () => {
    for (const inbound of ["has space", "x".repeat(129), "drop\r\nInjected: 1", ""]) {
      const r = await svc().route({
        method: "GET",
        path: "/healthz",
        headers: { "x-request-id": inbound },
      });
      const id = r.headers?.["x-request-id"];
      expect(id).not.toBe(inbound);
      expect(id).toMatch(UUID_V4);
    }
  });

  it("echoes the id even on a rejected request (401) and an unknown path (404)", async () => {
    const guarded = svc({ apiKeys: new Set(["k1"]) });
    const unauth = await guarded.route({
      method: "POST",
      path: "/payments",
      body: intentBody(),
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers?.["x-request-id"]).toMatch(UUID_V4);

    const missing = await svc().route({
      method: "GET",
      path: "/nope",
      headers: { "x-request-id": "trace-me-1" },
    });
    expect(missing.status).toBe(404);
    expect(missing.headers?.["x-request-id"]).toBe("trace-me-1");
  });

  it("stamps the request id on every engine log line and audit entry the payment produced", async () => {
    const audit = new InMemoryAuditLog();
    const { logger, lines } = captureLogger();
    const s = svc({ deps: { ...deps(), logger, audit } });

    const r = await s.route({
      method: "POST",
      path: "/payments",
      body: intentBody("rid-run"),
      headers: { "x-request-id": "rid-run" },
    });
    expect(r.status).toBe(200);
    expect(r.headers?.["x-request-id"]).toBe("rid-run");

    // Nothing is logged without the id, and nothing carries a different one.
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line.fields.requestId).toBe("rid-run");
    }
    expect(audit.entries.length).toBeGreaterThan(0);
    for (const entry of audit.entries) {
      expect(entry.requestId).toBe("rid-run");
    }
    expect(audit.details.length).toBeGreaterThan(0);
    for (const detail of audit.details) {
      expect(detail.requestId).toBe("rid-run");
    }
  });

  it("passes a well-formed traceparent through, and drops a malformed one", async () => {
    const audit = new InMemoryAuditLog();
    const { logger, lines } = captureLogger();
    const s = svc({ deps: { ...deps(), logger, audit } });
    const traceparent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

    const ok = await s.route({
      method: "POST",
      path: "/payments",
      body: intentBody("rid-trace"),
      headers: { "x-request-id": "rid-trace", traceparent },
    });
    expect(ok.status).toBe(200);
    expect(ok.headers?.traceparent).toBe(traceparent);
    expect(lines.some((l) => l.fields.traceparent === traceparent)).toBe(true);
    expect(audit.entries.every((e) => e.traceparent === traceparent)).toBe(true);

    const bad = await s.route({
      method: "GET",
      path: "/healthz",
      headers: { traceparent: "00-not-a-trace-id-00f067aa0ba902b7-01" },
    });
    expect(bad.headers?.traceparent).toBeUndefined();
    expect(bad.headers?.["x-request-id"]).toMatch(UUID_V4);
  });

  it("sends the id back over the socket, including on the transport's own errors", async () => {
    const s = svc({ maxBodyBytes: 64 });
    const srv = s.server();
    srv.listen(0);
    await once(srv, "listening");
    const { port } = srv.address() as AddressInfo;
    try {
      // A route-level response carries it...
      const health = await call(port, "GET", "/healthz", {
        headers: { "x-request-id": "sock-1" },
      });
      expect(health.status).toBe(200);
      expect(health.headers["x-request-id"]).toBe("sock-1");

      // ...and so does one the transport answers itself, before routing.
      const junk = await call(port, "POST", "/payments", {
        body: "{not json",
        headers: { "x-request-id": "sock-2", "content-type": "application/json" },
      });
      expect(junk.status).toBe(400);
      expect(junk.headers["x-request-id"]).toBe("sock-2");
      expect(JSON.parse(junk.body)).toEqual({ error: "invalid JSON" });

      // And on the 413 that never touches the router at all.
      const huge = await call(port, "POST", "/payments", {
        body: JSON.stringify({ blob: "x".repeat(500) }),
        headers: { "x-request-id": "sock-3", "content-type": "application/json" },
      });
      expect(huge.status).toBe(413);
      expect(huge.headers["x-request-id"]).toBe("sock-3");
    } finally {
      await gracefulShutdown(srv, s, { graceMs: 200 });
    }
  });
});

describe("service: GET /payments/:key route and price metadata (#629)", () => {
  it("exposes route.receivingDomain, route.protocol and price.label on payment status", async () => {
    const s = svc();
    const key = "status-route-1";
    const postRes = await s.route({
      method: "POST",
      path: "/payments",
      body: intentBody(key),
    });
    expect(postRes.status).toBe(200);

    const statusRes = await s.route({ method: "GET", path: `/payments/${key}` });
    expect(statusRes.status).toBe(200);
    expect(statusRes.body).toMatchObject({
      idempotencyKey: key,
      corridorId: "test",
      state: "completed",
      route: { receivingDomain: "d.example", protocol: "sep31" },
      price: { label: "locked" },
    });
  });

  it("prefers persisted pinned route fields and indicative label when stored on the run", async () => {
    const store = new InMemoryIdempotencyStore();
    await store.put({
      idempotencyKey: "status-route-stored",
      corridorId: "test",
      state: "quoted",
      version: 1,
      quoteFirm: false,
      receivingDomain: "pinned.example",
      routeProtocol: "sep6",
      priceLabel: "estimated",
    } as never);

    const s = svc({ deps: { ...deps(), idempotency: store } });
    const statusRes = await s.route({ method: "GET", path: "/payments/status-route-stored" });
    expect(statusRes.status).toBe(200);
    expect(statusRes.body).toMatchObject({
      route: { receivingDomain: "pinned.example", protocol: "sep6" },
      price: { label: "estimated" },
    });
  });
});

describe("service: POST /routes (RFC 0004 route planning, #617)", () => {
  const AMOUNT = { asset: "USDC", amount: "100.00" };
  const BODY = { sourceAmount: AMOUNT, destAsset: "iso4217:ARS", destCountry: "AR" };

  /** A proven ARS lane to `domain`, attested or not depending on the registry fake. */
  function lane(
    id: string,
    domain: string,
    endpoints: Record<string, string> = {},
    over: Record<string, unknown> = {},
  ): Corridor {
    const r = parseCorridor({
      id,
      source: { name: "S", asset: "USDC", endpoints: { home_domain: "s.example" } },
      dest: {
        name: id,
        asset: "iso4217:ARS",
        endpoints: {
          home_domain: domain,
          transfer_server_sep31: `https://${domain}/sep31`,
          endpoints_verified_at: "1970-01-01",
          ...endpoints,
        },
      },
      fx: { path: ["ARS", "USDC", "ARS"], who_holds_risk: "receiving_anchor" },
      compliance: { source_jurisdiction: "AR", dest_jurisdiction: "AR" },
      settlement: { network: "public", asset_issuer: "GISSUER" },
      recovery: {},
      proof: {
        canary_completed_at: "1970-01-01T00:00:00Z",
        stellar_tx_hash: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
        anchor_transaction_id: "canary-test",
        amount: "1",
        max_age_days: 50000,
      },
      ...over,
    });
    if (!r.ok) throw new Error(`fixture ${id} invalid: ${r.error.message}`);
    return r.value;
  }

  /** Registry fake: only `attested` domains serve, every attestation is fresh. */
  function registry(attested: readonly string[]): AttestationSource {
    return {
      serves: async (domain) => attested.includes(domain),
      staleness: async () => 0,
      tomlHash: async () => "hash",
    };
  }

  /** An adapter whose firm quote pays `destAmount` ARS for 100 USDC. */
  function quoting(destAmount: string, fee?: string): AnchorAdapter {
    return {
      ...createMockAdapter(),
      async requestQuote(intent) {
        return ok({
          id: `q-${destAmount}`,
          price: "90",
          expiresAt: Date.now() + 60_000,
          sourceAmount: intent.sourceAmount,
          destAmount: { asset: "iso4217:ARS", amount: destAmount },
          ...(fee ? { fee: { asset: "USDC", amount: fee } } : {}),
          firm: true,
        });
      },
    };
  }

  /** An adapter that offers no firm quote, so the planner falls back. */
  const refusing: AnchorAdapter = {
    ...createMockAdapter(),
    async requestQuote() {
      return fail("QUOTE_UNAVAILABLE", "no firm quotes here");
    },
  };

  /** SEP-38 GET /price fake: 100 USDC buys `buyAmount` ARS. Records what was asked. */
  function priceFeed(buyAmount: string, asked: string[] = []): typeof fetch {
    return (async (url: string | URL | Request) => {
      asked.push(String(url));
      return new Response(JSON.stringify({ sell_amount: "100.00", buy_amount: buyAmount }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
  }

  // a.example: firm quote of 9000 ARS (locked).
  // b.example: no firm quote, GET /price says 9100 ARS (indicative).
  // u.example: not attested.
  function corridors(): Map<string, Corridor> {
    return new Map([
      ["lane-a", lane("lane-a", "a.example")],
      ["lane-b", lane("lane-b", "b.example", { quote_server: "https://b.example/sep38" })],
      ["lane-u", lane("lane-u", "u.example")],
    ]);
  }

  function planning(over: Partial<RoutePlanningOptions> = {}): RoutePlanningOptions {
    return {
      registry: registry(["a.example", "b.example"]),
      adapterFor: (c) =>
        c.dest.endpoints.home_domain === "a.example" ? quoting("9000", "1") : refusing,
      fetch: priceFeed("9100"),
      ...over,
    };
  }

  function planner(
    over: Partial<RoutePlanningOptions> = {},
    service: Partial<ServiceOptions> = {},
  ) {
    return createService({
      corridors: corridors(),
      deps: deps(),
      routePlanning: planning(over),
      ...service,
    });
  }

  const plan = async (s: ReturnType<typeof planner>, body: unknown = BODY) => {
    const res = await s.route({ method: "POST", path: "/routes", body });
    expect(res.status).toBe(200);
    return res.body as RoutePlan;
  };

  it("returns RFC 0004 RouteOptions ranked by the cautious recipient amount, and the dropped ones", async () => {
    const body = await plan(planner());

    expect(body.offered.map((o) => [o.receivingDomain, o.price.label])).toEqual([
      // 9100 less the 50 bps indicative margin is 9054.5, still above the locked 9000.
      ["b.example", "indicative"],
      ["a.example", "locked"],
    ]);

    const [indicative, locked] = body.offered;
    expect(Object.keys(locked!).sort()).toEqual(
      [
        "corridorId",
        "fees",
        "price",
        "protocol",
        "reasons",
        "receivingDomain",
        "recipientGets",
        "reliability",
      ].sort(),
    );
    expect(locked).toMatchObject({
      corridorId: "lane-a",
      protocol: "sep31",
      price: { label: "locked", rate: "90", quoteId: "q-9000" },
      recipientGets: { asset: "iso4217:ARS", amount: "9000" },
      fees: { asset: "USDC", amount: "1" },
      // No run history and a fresh attestation: reliability()'s neutral 0.5.
      reliability: 0.5,
    });
    expect(locked!.price.expiresAt).toBeGreaterThan(Date.now());
    expect(locked!.reasons).toContain("attested for sep31");
    expect(locked!.reasons.some((r) => /^locked for \d+ s$/.test(r))).toBe(true);

    expect(indicative).toMatchObject({
      corridorId: "lane-b",
      price: { label: "indicative", rate: "91" },
      recipientGets: { asset: "iso4217:ARS", amount: "9100" },
    });
    // No separate fee was stated, so none is invented.
    expect(indicative).not.toHaveProperty("fees");
    expect(indicative!.reasons[0]).toBe("ranked 1 of 2");
    expect(indicative!.reasons).toContain(
      "ranked on 9054.5 iso4217:ARS (50 bps margin off 9100)",
    );

    expect(body.dropped).toEqual([
      {
        corridorId: "lane-u",
        receivingDomain: "u.example",
        protocol: "sep31",
        reason: "not attested for sep31",
      },
    ]);
  });

  it("applies policy.estimateMarginBps to the ranking", async () => {
    const body = await plan(planner(), { ...BODY, policy: { estimateMarginBps: 200 } });
    // 9100 less 2% is 8918, now below the locked 9000.
    expect(body.offered.map((o) => o.receivingDomain)).toEqual(["a.example", "b.example"]);
  });

  it("asks GET /price for the corridor's SEP-38 pair", async () => {
    const asked: string[] = [];
    await plan(planner({ fetch: priceFeed("9100", asked) }));
    expect(asked).toHaveLength(1);
    const url = new URL(asked[0]!);
    expect(url.origin + url.pathname).toBe("https://b.example/sep38/price");
    expect(url.searchParams.get("sell_asset")).toBe("stellar:USDC:GISSUER");
    expect(url.searchParams.get("buy_asset")).toBe("iso4217:ARS");
    expect(url.searchParams.get("sell_amount")).toBe("100.00");
  });

  it("enforces policy.allowedLabels: a lane with no allowed price is dropped with why", async () => {
    const body = await plan(planner(), { ...BODY, policy: { allowedLabels: ["locked"] } });
    expect(body.offered.map((o) => o.price.label)).toEqual(["locked"]);
    expect(body.dropped).toContainEqual({
      corridorId: "lane-b",
      receivingDomain: "b.example",
      protocol: "sep31",
      reason: "unpriceable (locked: quote refused: no firm quotes here)",
    });
  });

  it("drops every lane, with the missing source, when nothing can price it", async () => {
    const body = await plan(planner({ adapterFor: undefined, fetch: undefined }), {
      ...BODY,
      policy: { allowedLabels: ["locked", "estimated"] },
    });
    expect(body.offered).toEqual([]);
    expect(body.dropped.find((d) => d.corridorId === "lane-a")?.reason).toBe(
      "unpriceable (locked: no quote adapter configured; estimated: no rate history configured)",
    );
  });

  it("prices from rate history as estimated (P25 less the margin) when that is all there is", async () => {
    const now = Date.now();
    // 160 samples, one an hour back over 160 hours (6.7 days) plus one 8 days back.
    const history: RateSample[] = [
      ...Array.from({ length: 160 }, (_, i) => ({
        rate: String(80 + (i % 20)),
        timestampMs: now - (i + 1) * 3_600_000,
      })),
      { rate: "85", timestampMs: now - 8 * 86_400_000 },
    ];
    const seen: string[] = [];
    const body = await plan(
      planner({
        adapterFor: undefined,
        fetch: undefined,
        registry: registry(["a.example"]),
        rateHistory: async (series) => {
          seen.push(`${series.receivingDomain} ${series.sellAsset} ${series.buyAsset}`);
          return history;
        },
      }),
      { ...BODY, policy: { guaranteeEstimates: true } },
    );
    expect(seen).toEqual(["a.example stellar:USDC:GISSUER iso4217:ARS"]);
    expect(body.offered).toHaveLength(1);
    const [estimated] = body.offered;
    expect(estimated!.price.label).toBe("estimated");
    expect(estimated!.price.basis).toMatch(/^P25 of \d+ samples, 7d$/);
    expect(estimated!.reasons).toContain("estimate guaranteed by the sending business");
    expect(estimated).not.toHaveProperty("fees");
  });

  it("drops only the lane whose anchor answers with a malformed amount", async () => {
    const body = await plan(
      planner({
        adapterFor: (c) =>
          c.dest.endpoints.home_domain === "a.example" ? quoting("not-a-number") : refusing,
      }),
    );
    expect(body.offered.map((o) => o.corridorId)).toEqual(["lane-b"]);
    expect(body.dropped.find((d) => d.corridorId === "lane-a")?.reason).toBe(
      "unpriceable (locked: recipient amount is not a positive decimal)",
    );
  });

  it("drops a lane whose breaker is open", async () => {
    const health = new InMemoryCorridorHealthStore();
    await health.recordOutcome("lane-a", "failure", Date.now(), {
      threshold: 1,
      error: "anchor down",
    });
    const body = await plan(planner({}, { deps: { ...deps(), health } }));
    expect(body.offered.map((o) => o.corridorId)).toEqual(["lane-b"]);
    expect(body.dropped.find((d) => d.corridorId === "lane-a")?.reason).toMatch(
      /^circuit breaker open since /,
    );
  });

  it("drops a lane whose limits exclude the amount", async () => {
    const s = createService({
      corridors: new Map([
        ["lane-a", lane("lane-a", "a.example", {}, { limits: { max_amount: "50" } })],
      ]),
      deps: deps(),
      routePlanning: planning(),
    });
    const body = await plan(s);
    expect(body.offered).toEqual([]);
    expect(body.dropped).toEqual([
      {
        corridorId: "lane-a",
        receivingDomain: "a.example",
        protocol: "sep31",
        reason: "amount 100.00 USDC above max 50",
      },
    ]);
  });

  it("drops a matching lane that does not take the source asset", async () => {
    const body = await plan(planner(), {
      ...BODY,
      sourceAmount: { asset: "EURC", amount: "100" },
    });
    expect(body.offered).toEqual([]);
    expect(body.dropped.map((d) => d.reason)).toEqual([
      "source asset EURC is not this corridor's source or bridge asset",
      "source asset EURC is not this corridor's source or bridge asset",
      "source asset EURC is not this corridor's source or bridge asset",
    ]);
  });

  it("returns nothing for a destination no corridor serves", async () => {
    const body = await plan(planner(), {
      ...BODY,
      destCountry: "ng",
      destAsset: "iso4217:NGN",
    });
    expect(body).toEqual({ offered: [], dropped: [] });
  });

  it("answers 501 when route planning is not configured", async () => {
    const res = await svc().route({ method: "POST", path: "/routes", body: BODY });
    expect(res.status).toBe(501);
    expect(res.body).toEqual({
      error: "ROUTE_PLANNING_UNCONFIGURED",
      message: "route planning is not configured on this service",
    });
  });

  it("needs a valid API key (401) and is rate-limited like /payments (429)", async () => {
    const keyed = planner({}, { apiKeys: new Set(["secret"]) });
    const noKey = await keyed.route({ method: "POST", path: "/routes", body: BODY });
    expect(noKey.status).toBe(401);
    expect(noKey.body).toEqual({ error: "unauthorized" });
    const good = await keyed.route({
      method: "POST",
      path: "/routes",
      body: BODY,
      headers: { authorization: "Bearer secret" },
    });
    expect(good.status).toBe(200);

    const limited = planner({}, { rateLimiter: { take: () => false } });
    const res = await limited.route({ method: "POST", path: "/routes", body: BODY });
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: "rate_limited" });
  });

  it("returns 503 while draining", async () => {
    const s = planner();
    await s.drain();
    const res = await s.route({ method: "POST", path: "/routes", body: BODY });
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: "draining" });
  });

  it.each([
    ["not an object", "<body>", "expected a JSON object"],
    [{ ...BODY, corridorId: "lane-a" }, "corridorId", "unknown field"],
    [
      { ...BODY, sourceAmount: undefined },
      "sourceAmount",
      "expected an object with asset and amount strings",
    ],
    [{ ...BODY, destAsset: undefined }, "destAsset", "expected a string"],
    [{ ...BODY, destCountry: "ARG" }, "destCountry", "must be an ISO 3166-1 alpha-2 code"],
    [{ ...BODY, payoutMethod: "" }, "payoutMethod", "must be 1-64 characters"],
    [
      { ...BODY, policy: { allowedLabels: ["firm"] } },
      "policy.allowedLabels",
      "each label must be locked, indicative or estimated",
    ],
    [
      { ...BODY, policy: { estimateMarginBps: 10_000 } },
      "policy.estimateMarginBps",
      "must be an integer from 0 to 9999",
    ],
    [
      { ...BODY, policy: { estimateWindowDays: 0 } },
      "policy.estimateWindowDays",
      "must be an integer from 1 to 90",
    ],
    [
      { ...BODY, policy: { guaranteeEstimates: "yes" } },
      "policy.guaranteeEstimates",
      "expected a boolean",
    ],
    [{ ...BODY, policy: { surprise: true } }, "policy.surprise", "unknown field"],
  ])("rejects an invalid body with 400 naming the field (%j)", async (body, field, reason) => {
    const res = await planner().route({ method: "POST", path: "/routes", body });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "invalid route request", field, reason });
  });

  it.each(["-50.00", "", "1,000"])(
    "rejects amount %j with 422, as /payments does",
    async (amount) => {
      const res = await planner().route({
        method: "POST",
        path: "/routes",
        body: { ...BODY, sourceAmount: { asset: "USDC", amount } },
      });
      expect(res.status).toBe(422);
      expect(res.body).toEqual({
        error: "AMOUNT_INVALID",
        field: "sourceAmount.amount",
        message: "amount must be a positive decimal",
      });
    },
  );

  // The router's planner contract, run against the endpoint itself. The kit is
  // structural: `domain` is the option's receivingDomain, `label` its price label.
  describePlannerContract(
    "POST /routes",
    () => {
      const s = planner();
      return {
        plan: async (body: unknown) => {
          const res = await s.route({ method: "POST", path: "/routes", body });
          const { offered, dropped } = res.body as RoutePlan;
          return {
            offered: offered.map((o) => ({ domain: o.receivingDomain, label: o.price.label })),
            dropped: dropped.map((d) => ({ domain: d.receivingDomain, reason: d.reason })),
          };
        },
      };
    },
    { input: BODY, unattestedDomains: ["u.example"] },
  );
});

describe("service: named API keys and rotation (#266)", () => {
  const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });
  const acmeOld = { secret: "old-secret", tenant: "acme" };
  const acmeNew = { secret: "new-secret", tenant: "acme" };
  const rival = { secret: "rival-secret", tenant: "rival" };

  function setup(over: Partial<ServiceOptions> = {}) {
    const store = new InMemoryIdempotencyStore();
    const keys = new Map<string, ApiKey>([
      ["old", acmeOld],
      ["new", acmeNew],
      ["rival", rival],
    ]);
    const lines: { event: string; fields: unknown }[] = [];
    const logger: Logger = {
      log: (_level, event, fields) => void lines.push({ event, fields }),
    };
    const s = svc({ deps: { ...deps(), idempotency: store, logger }, apiKeys: keys, ...over });
    const pay = (secret: string, key = "run-1") =>
      s.route({
        method: "POST",
        path: "/payments",
        body: intentBody(key),
        headers: bearer(secret),
      });
    const read = (secret: string, key = "run-1") =>
      s.route({ method: "GET", path: `/payments/${key}`, headers: bearer(secret) });
    return { s, store, keys, lines, pay, read };
  }

  it("lets two keys of one tenant see the same runs, and no one else", async () => {
    const { store, pay, read } = setup();
    expect((await pay("old-secret")).status).toBe(200);
    expect((await read("new-secret")).status).toBe(200);
    expect((await pay("new-secret")).status).toBe(200);
    expect((await read("rival-secret")).status).toBe(404);
    expect((await store.get("run-1"))!.owner).toBe("tenant:acme");
  });

  it("never replays or resumes another tenant's run on POST", async () => {
    const { pay } = setup();
    await pay("old-secret");
    const r = await pay("rival-secret");
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: "IDEMPOTENCY_CONFLICT" });
    expect(JSON.stringify(r.body)).not.toContain("completed");
  });

  it("answers 401 to an expired key and keeps its runs for the new one", async () => {
    let clock = 1_000;
    const keys = new Map<string, ApiKey>([
      ["old", { ...acmeOld, notAfter: 2_000 }],
      ["new", acmeNew],
    ]);
    const { pay, read } = setup({ apiKeys: keys, now: () => clock });
    expect((await pay("old-secret")).status).toBe(200);
    clock = 2_001;
    expect((await read("old-secret")).status).toBe(401);
    expect((await read("new-secret")).status).toBe(200);
  });

  it("answers 401 as soon as a key is revoked, without losing the tenant's runs", async () => {
    const { keys, pay, read } = setup();
    await pay("old-secret");
    keys.delete("old");
    expect((await read("old-secret")).status).toBe(401);
    expect((await read("new-secret")).status).toBe(200);
  });

  it("logs the key id on success and failure, never a secret", async () => {
    const { lines, read } = setup({
      apiKeys: new Map([["old", { ...acmeOld, notAfter: 1 }]]),
    });
    await read("old-secret");
    await read("wrong-secret");
    const ok = setup();
    await ok.read("new-secret");
    expect(lines).toMatchObject([
      { event: "corridor.service.auth_failed", fields: { reason: "expired", keyId: "old" } },
      { event: "corridor.service.auth_failed", fields: { reason: "unknown" } },
    ]);
    expect(ok.lines[0]).toMatchObject({
      event: "corridor.service.auth",
      fields: { keyId: "new", tenant: "acme" },
    });
    expect(JSON.stringify([lines, ok.lines])).not.toMatch(/-secret/);
  });

  it("reads a run recorded under the raw key by an earlier version, and re-owns it", async () => {
    const { store, keys, pay, read } = setup();
    await store.create({
      idempotencyKey: "legacy",
      corridorId: "test",
      state: "completed",
      version: 1,
      owner: "old-secret",
    });
    expect((await read("new-secret", "legacy")).status).toBe(200);
    expect((await pay("new-secret", "legacy")).status).toBe(200);
    expect((await read("rival-secret", "legacy")).status).toBe(404);

    for (const { from, to } of ownerRewrites(keys)) await store.reassignOwner(from, to);
    expect((await store.get("legacy"))!.owner).toBe("tenant:acme");
    keys.delete("old");
    expect((await read("new-secret", "legacy")).status).toBe(200);
  });

  it("keeps the deprecated Set form working without storing the key", async () => {
    const { store, pay, read } = setup({ apiKeys: new Set(["k1", "k2"]) });
    expect((await pay("k1")).status).toBe(200);
    expect((await read("k1")).status).toBe(200);
    expect((await read("k2")).status).toBe(404);
    expect((await store.get("run-1"))!.owner).toBe(keyDigest("k1"));
  });

  it("hands the rate limiter a digest, not the key", async () => {
    const taken: string[] = [];
    const { read } = setup({
      rateLimiter: {
        async take(key: string) {
          taken.push(key);
          return true;
        },
      },
    });
    await read("new-secret");
    expect(taken).toEqual([`key:${keyDigest("new-secret")}`]);
  });

  it("refuses to start when two keys share a secret", () => {
    expect(() =>
      setup({
        apiKeys: new Map([
          ["a", acmeOld],
          ["b", { secret: "old-secret", tenant: "rival" }],
        ]),
      }),
    ).toThrow(/same secret/);
  });

  it("parses CORRIDOR_API_KEYS in both forms", () => {
    expect(parseApiKeys("")).toBeUndefined();
    expect(parseApiKeys("k1, k2")).toEqual(new Set(["k1", "k2"]));
    expect(parseApiKeys("acme:id1:s1,acme:id2:s2:1900000000")).toEqual(
      new Map([
        ["id1", { secret: "s1", tenant: "acme" }],
        ["id2", { secret: "s2", tenant: "acme", notAfter: 1_900_000_000_000 }],
      ]),
    );
  });

  it("parses a scope with or without an expiry", () => {
    expect(parseApiKeys("acme:a:s1:read,acme:b:s2:1900000000:pay,acme:c:admin")).toEqual(
      new Map([
        ["a", { secret: "s1", tenant: "acme", scope: "read" }],
        ["b", { secret: "s2", tenant: "acme", notAfter: 1_900_000_000_000, scope: "pay" }],
        // Three parts: the last is the secret, even when it spells a scope.
        ["c", { secret: "admin", tenant: "acme" }],
      ]),
    );
  });

  it("refuses to start with a scope it does not know", () => {
    const scope = "write" as ApiKey["scope"];
    expect(() => svc({ apiKeys: new Map([["k", { ...acmeOld, scope }]]) })).toThrow(/scope/);
  });

  it.each([
    ["a mix of forms", "bare,acme:id1:hunter2"],
    ["too few parts", "acme:hunter2"],
    ["a bad expiry", "acme:id1:hunter2:tomorrow"],
    ["a misspelt scope", "acme:id1:hunter2:1900000000:raed"],
    ["a scope before the expiry", "acme:id1:hunter2:read:1900000000"],
    ["a repeated key id", "acme:id1:hunter2,rival:id1:other"],
    ["a shared secret", "acme:id1:hunter2,rival:id2:hunter2"],
  ])("rejects %s without echoing a secret", (_name, raw) => {
    expect(() => parseApiKeys(raw)).toThrow(Error);
    try {
      parseApiKeys(raw);
    } catch (error) {
      expect((error as Error).message).not.toContain("hunter2");
    }
  });
});

describe("service: GET /payments (#267)", () => {
  const keys = () =>
    new Map<string, ApiKey>([
      ["a", { secret: "acme-key", tenant: "acme" }],
      ["r", { secret: "rival-key", tenant: "rival" }],
    ]);
  const auth = (secret: string) => ({ authorization: `Bearer ${secret}` });
  interface Page {
    runs: { idempotencyKey: string; state: string; error?: string }[];
    nextCursor?: string;
  }

  function setup() {
    let clock = Date.parse("2026-01-01T00:00:00Z");
    const store = new InMemoryIdempotencyStore(() => clock);
    const s = svc({ deps: { ...deps(), idempotency: store }, apiKeys: keys() });
    const seed = async (key: string, owner: string, extra: object = {}) => {
      clock += 1000;
      await store.create({
        idempotencyKey: key,
        corridorId: "test",
        state: "completed",
        version: 1,
        owner,
        ...extra,
      });
    };
    const list = async (query = "", secret = "acme-key") => {
      const res = await s.route({
        method: "GET",
        path: "/payments",
        query: new URLSearchParams(query),
        headers: auth(secret),
      });
      return { status: res.status, body: res.body as Page & { field?: string } };
    };
    const ids = (page: Page) => page.runs.map((r) => r.idempotencyKey);
    return { s, store, seed, list, ids };
  }

  it("returns only the caller's runs, newest first", async () => {
    const { seed, list, ids } = setup();
    await seed("a1", "tenant:acme");
    await seed("r1", "tenant:rival");
    await seed("a2", "tenant:acme");
    await seed("legacy", "acme-key");
    expect(ids((await list()).body)).toEqual(["legacy", "a2", "a1"]);
    expect(ids((await list("", "rival-key")).body)).toEqual(["r1"]);
  });

  it("pages without skipping or repeating while new runs arrive", async () => {
    const { seed, list, ids } = setup();
    for (const k of ["a1", "a2", "a3", "a4", "a5"]) await seed(k, "tenant:acme");
    const first = (await list("limit=2")).body;
    await seed("a6", "tenant:acme");
    const second = (await list(`limit=2&cursor=${first.nextCursor}`)).body;
    const third = (await list(`limit=2&cursor=${second.nextCursor}`)).body;
    expect([...ids(first), ...ids(second), ...ids(third)]).toEqual([
      "a5",
      "a4",
      "a3",
      "a2",
      "a1",
    ]);
    expect(third.nextCursor).toBeUndefined();
  });

  it("does not let one tenant's cursor reach another's runs", async () => {
    const { seed, list, ids } = setup();
    await seed("r1", "tenant:rival");
    await seed("a1", "tenant:acme");
    await seed("a2", "tenant:acme");
    const { nextCursor } = (await list("limit=1")).body;
    expect(ids((await list(`cursor=${nextCursor}`, "rival-key")).body)).toEqual(["r1"]);
  });

  it("filters by state and corridor, and shows only the error code", async () => {
    const { seed, list, ids } = setup();
    await seed("held", "tenant:acme", {
      state: "held",
      lastError: "ANCHOR_UNAVAILABLE: https://anchor.example/secret said no",
    });
    await seed("done", "tenant:acme");
    const held = (await list("state=held&corridorId=test")).body;
    expect(ids(held)).toEqual(["held"]);
    expect(held.runs[0]!.error).toBe("ANCHOR_UNAVAILABLE");
    expect(JSON.stringify(held)).not.toContain("anchor.example");
    expect(JSON.stringify(held)).not.toContain("tenant:acme");
    expect(ids((await list("corridorId=other")).body)).toEqual([]);
  });

  it("caps the page at 100", async () => {
    const { seed, list } = setup();
    for (let i = 0; i < 101; i++) await seed(`k${i}`, "tenant:acme");
    const page = (await list("limit=5000")).body;
    expect(page.runs).toHaveLength(100);
    expect(page.nextCursor).toBeDefined();
  });

  it.each([
    ["cursor=not-a-cursor", "cursor"],
    [
      `cursor=${Buffer.from('["2026-02-30T00:00:00.000Z","k"]').toString("base64url")}`,
      "cursor",
    ],
    ["limit=0", "limit"],
    ["limit=1.5", "limit"],
    ["state=nope", "state"],
    ["corridorId=", "corridorId"],
    ["stat=held", "stat"],
    ["state=held&state=failed", "state"],
  ])("answers 400 to ?%s", async (query, field) => {
    const { list } = setup();
    const res = await list(query);
    expect(res.status).toBe(400);
    expect(res.body.field).toBe(field);
  });

  it("needs a key, and reads the query string over HTTP", async () => {
    const { s, seed } = setup();
    await seed("a1", "tenant:acme", { state: "held" });
    expect((await s.route({ method: "GET", path: "/payments" })).status).toBe(401);
    const server = s.server();
    server.listen(0);
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/payments?state=failed`, {
      headers: auth("acme-key"),
    });
    expect(await res.json()).toEqual({ runs: [] });
    server.close();
  });
});

describe("graceful HTTP shutdown & drain headers (#1028)", () => {
  it("returns 503 with Connection: close on /readyz and POST /payments over HTTP while draining", async () => {
    const { createService } = await import("@corridor/service");
    const { createMockAdapter } = await import("@corridor/adapter-kit");
    const { StaticRouteResolver } = await import("@corridor/router");
    const { InMemoryIdempotencyStore, createMockSubmitter } = await import("@corridor/engine");

    const svc = createService({
      corridors: new Map(),
      deps: {
        resolver: new StaticRouteResolver(() => createMockAdapter(), {
          trustManifestWithoutAttestation: true,
        }),
        idempotency: new InMemoryIdempotencyStore(),
        submitter: createMockSubmitter(),
        trustManifestWithoutAttestation: true,
        unsafeSkipPreSettleGate: true,
      },
    });

    const srv = svc.server();
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    try {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      svc.drain();

      const readyz = await fetch(`http://127.0.0.1:${port}/readyz`);
      expect(readyz.status).toBe(503);
      expect(readyz.headers.get("connection")?.toLowerCase()).toContain("close");

      const post = await fetch(`http://127.0.0.1:${port}/payments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(post.status).toBe(503);
      expect(post.headers.get("connection")?.toLowerCase()).toContain("close");
    } finally {
      await new Promise<void>((resolve, reject) =>
        srv.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });
});

import {
  WebhookDispatcher,
  signWebhookPayload,
  verifyWebhookSignature,
  webhookBackoffMs,
  webhookEventId,
  webhookOptionsProblem,
  type WebhookPayload,
} from "@corridor/service";
import { paymentStatusEventType, type PaymentStatusEvent } from "@corridor/engine";

describe("service: payment-status webhooks (#1031)", () => {
  const SECRET = "whsec_0123456789abcdef0123456789abcdef";
  const URL_OK = "https://wallet.example/hooks/corridor";

  interface Call {
    url: string;
    body: string;
    headers: Record<string, string>;
    redirect: RequestInit["redirect"];
  }

  /** A fetch that answers each call from `answers` (the last one repeats) and records it. */
  function recorder(answers: Array<number | Error | Response> = [200]) {
    const calls: Call[] = [];
    const impl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(url),
        body: String(init?.body),
        headers: { ...(init?.headers as Record<string, string>) },
        redirect: init?.redirect,
      });
      const a = answers[Math.min(calls.length - 1, answers.length - 1)]!;
      if (a instanceof Error) throw a;
      return a instanceof Response ? a : new Response(null, { status: a });
    }) as typeof fetch;
    return { calls, fetch: impl };
  }

  const event = (over: Partial<PaymentStatusEvent> = {}): PaymentStatusEvent => ({
    type: "payment.completed",
    idempotencyKey: "p1",
    corridorId: "test",
    state: "completed",
    version: 9,
    at: Date.UTC(2026, 11, 21, 12, 0, 0),
    ...over,
  });

  function dispatcher(answers: Array<number | Error | Response>, over = {}) {
    const rec = recorder(answers);
    const delays: number[] = [];
    const lines: { level: string; event: string; fields: unknown }[] = [];
    const d = new WebhookDispatcher({
      url: URL_OK,
      secret: SECRET,
      fetch: rec.fetch,
      sleep: async (ms) => void delays.push(ms),
      logger: { log: (level, ev, fields) => void lines.push({ level, event: ev, fields }) },
      ...over,
    });
    return { d, delays, lines, ...rec };
  }

  describe("signature", () => {
    const now = () => 1_800_000_000_000;
    const ts = 1_800_000_000;
    const body = JSON.stringify({ eventId: "evt_1", type: "payment.settled" });

    it("is v1=<hex HMAC-SHA256 of timestamp.body>, and verifies", async () => {
      const sig = signWebhookPayload(SECRET, ts, body);
      const { createHmac } = await import("node:crypto");
      const expected = createHmac("sha256", SECRET).update(`${ts}.${body}`).digest("hex");
      expect(sig).toBe(`v1=${expected}`);
      expect(
        verifyWebhookSignature({
          secret: SECRET,
          body,
          timestamp: String(ts),
          signature: sig,
          now,
        }),
      ).toBe(true);
    });

    it("rejects a changed body, a wrong secret, a changed timestamp or a missing header", () => {
      const sig = signWebhookPayload(SECRET, ts, body);
      const base = { secret: SECRET, body, timestamp: String(ts), signature: sig, now };
      expect(
        verifyWebhookSignature({ ...base, body: body.replace("settled", "completed") }),
      ).toBe(false);
      expect(verifyWebhookSignature({ ...base, secret: `${SECRET}x` })).toBe(false);
      expect(verifyWebhookSignature({ ...base, timestamp: String(ts + 1) })).toBe(false);
      expect(verifyWebhookSignature({ ...base, signature: undefined })).toBe(false);
      expect(verifyWebhookSignature({ ...base, timestamp: undefined })).toBe(false);
      expect(verifyWebhookSignature({ ...base, timestamp: "1e9" })).toBe(false);
    });

    it("rejects a timestamp outside the tolerance, either way", () => {
      for (const t of [ts - 301, ts + 301]) {
        const signature = signWebhookPayload(SECRET, t, body);
        expect(
          verifyWebhookSignature({
            secret: SECRET,
            body,
            timestamp: String(t),
            signature,
            now,
          }),
        ).toBe(false);
      }
      const t = ts - 299;
      const signature = signWebhookPayload(SECRET, t, body);
      expect(
        verifyWebhookSignature({ secret: SECRET, body, timestamp: String(t), signature, now }),
      ).toBe(true);
    });

    it("accepts any one of several comma-separated signatures (secret rotation)", () => {
      const signature = `v1=${"0".repeat(64)}, ${signWebhookPayload(SECRET, ts, body)}`;
      expect(
        verifyWebhookSignature({
          secret: SECRET,
          body,
          timestamp: String(ts),
          signature,
          now,
        }),
      ).toBe(true);
    });
  });

  describe("target URL safety", () => {
    it.each([
      ["http://wallet.example/hooks", "plain http"],
      ["https://localhost/hooks", "localhost"],
      ["https://127.0.0.1/hooks", "loopback"],
      ["https://169.254.169.254/latest/meta-data", "cloud metadata"],
      ["https://10.0.0.5/hooks", "RFC1918"],
      ["https://192.168.1.10/hooks", "RFC1918"],
      ["https://[::1]/hooks", "IPv6 loopback"],
      ["not a url", "garbage"],
    ])("refuses %s (%s)", (url) => {
      expect(webhookOptionsProblem({ url, secret: SECRET })).toMatch(/public https:\/\/ URL/);
      expect(() => new WebhookDispatcher({ url, secret: SECRET })).toThrow(/public https/);
      expect(() => svc({ webhook: { url, secret: SECRET } })).toThrow(/public https/);
    });

    it("refuses a short secret and nonsense retry settings", () => {
      expect(webhookOptionsProblem({ url: URL_OK, secret: "short" })).toMatch(/at least 16/);
      expect(webhookOptionsProblem({ url: URL_OK, secret: SECRET, maxAttempts: 0 })).toMatch(
        /maxAttempts/,
      );
      expect(webhookOptionsProblem({ url: URL_OK, secret: SECRET, baseDelayMs: 1.5 })).toMatch(
        /baseDelayMs/,
      );
      expect(webhookOptionsProblem({ url: URL_OK, secret: SECRET })).toBeUndefined();
    });

    it("never follows a redirect, and does not retry one", async () => {
      const { d, calls } = dispatcher([
        new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }),
      ]);
      const r = await d.deliver(event());
      expect(r).toEqual({ delivered: false, attempts: 1, reason: "HTTP 302" });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.redirect).toBe("manual");
    });
  });

  describe("delivery and retries", () => {
    it("POSTs a signed JSON payload with an eventId", async () => {
      const { d, calls } = dispatcher([204]);
      const r = await d.deliver(
        event({ stellarTxHash: "ab".repeat(32), owner: "tenant:acme" }),
      );
      expect(r).toEqual({ delivered: true, attempts: 1, status: 204 });
      const [call] = calls;
      expect(call!.url).toBe(URL_OK);
      expect(call!.headers["content-type"]).toBe("application/json");
      const payload = JSON.parse(call!.body) as WebhookPayload;
      expect(payload).toEqual({
        eventId: webhookEventId(event()),
        type: "payment.completed",
        createdAt: "2026-12-21T12:00:00.000Z",
        data: {
          idempotencyKey: "p1",
          corridorId: "test",
          state: "completed",
          version: 9,
          owner: "tenant:acme",
          stellarTxHash: "ab".repeat(32),
        },
      });
      expect(call!.headers["x-corridor-event-id"]).toBe(payload.eventId);
      expect(
        verifyWebhookSignature({
          secret: SECRET,
          body: call!.body,
          timestamp: call!.headers["x-corridor-timestamp"],
          signature: call!.headers["x-corridor-signature"],
        }),
      ).toBe(true);
    });

    it("gives one transition one eventId, and different transitions different ones", () => {
      expect(webhookEventId(event())).toBe(webhookEventId(event({ at: 1 })));
      expect(webhookEventId(event())).toMatch(/^evt_[0-9a-f]{32}$/);
      expect(webhookEventId(event({ version: 10 }))).not.toBe(webhookEventId(event()));
      expect(webhookEventId(event({ idempotencyKey: "p2" }))).not.toBe(
        webhookEventId(event()),
      );
      expect(webhookEventId(event({ type: "payment.failed" }))).not.toBe(
        webhookEventId(event()),
      );
    });

    it("retries 5xx, 429 and network errors with doubling delays, keeping the eventId", async () => {
      const { d, calls, delays } = dispatcher(
        [503, 429, new TypeError("fetch failed"), 500, 200],
        { baseDelayMs: 100 },
      );
      const r = await d.deliver(event());
      expect(r).toEqual({ delivered: true, attempts: 5, status: 200 });
      expect(delays).toEqual([100, 200, 400, 800]);
      const ids = new Set(calls.map((c) => JSON.parse(c.body).eventId));
      expect(ids.size).toBe(1);
      // Every attempt is signed, and each signature verifies.
      for (const c of calls) {
        expect(
          verifyWebhookSignature({
            secret: SECRET,
            body: c.body,
            timestamp: c.headers["x-corridor-timestamp"],
            signature: c.headers["x-corridor-signature"],
          }),
        ).toBe(true);
      }
    });

    it("caps each delay and gives up after maxAttempts", async () => {
      const { d, calls, delays, lines } = dispatcher([502], {
        baseDelayMs: 1_000,
        maxDelayMs: 3_000,
        maxAttempts: 5,
      });
      const r = await d.deliver(event());
      expect(r).toEqual({ delivered: false, attempts: 5, reason: "HTTP 502" });
      expect(calls).toHaveLength(5);
      expect(delays).toEqual([1_000, 2_000, 3_000, 3_000]);
      expect(lines.filter((l) => l.event === "corridor.webhook.failed")).toHaveLength(1);
      expect(webhookBackoffMs(20, 1_000, 60_000)).toBe(60_000);
    });

    it("waits as long as Retry-After asks, within maxDelayMs", async () => {
      const { d, delays } = dispatcher(
        [
          new Response(null, { status: 429, headers: { "retry-after": "7" } }),
          new Response(null, { status: 503, headers: { "retry-after": "999" } }),
          200,
        ],
        { baseDelayMs: 100, maxDelayMs: 30_000 },
      );
      await d.deliver(event());
      expect(delays).toEqual([7_000, 30_000]);
    });

    it("does not retry a 4xx the receiver will keep sending", async () => {
      for (const status of [400, 401, 404, 410]) {
        const { d, calls } = dispatcher([status]);
        expect(await d.deliver(event())).toEqual({
          delivered: false,
          attempts: 1,
          reason: `HTTP ${status}`,
        });
        expect(calls).toHaveLength(1);
      }
    });

    it("names the network error without the target URL's path", async () => {
      const err = Object.assign(new TypeError("fetch failed"), {
        cause: { code: "ECONNREFUSED" },
      });
      const { d, lines } = dispatcher([err], { maxAttempts: 2 });
      expect(await d.deliver(event())).toEqual({
        delivered: false,
        attempts: 2,
        reason: "ECONNREFUSED",
      });
      const logged = JSON.stringify(lines);
      expect(logged).toContain("wallet.example");
      expect(logged).not.toContain("/hooks/corridor");
    });

    it("drops events past maxPending instead of growing without bound", async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const { d, lines } = dispatcher([503, 200], {
        maxPending: 2,
        sleep: () => gate,
      });
      d.notify(event({ version: 1 }));
      d.notify(event({ version: 2 }));
      d.notify(event({ version: 3 }));
      expect(d.pendingCount()).toBe(2);
      expect(lines.some((l) => l.event === "corridor.webhook.dropped")).toBe(true);
      release();
      await d.drain();
      expect(d.pendingCount()).toBe(0);
    });
  });

  describe("wired into the service", () => {
    function setup(adapterOpts = {}, answers: Array<number | Error> = [200]) {
      const rec = recorder(answers);
      const lines: { level: string; event: string }[] = [];
      const logger: Logger = { log: (level, ev) => void lines.push({ level, event: ev }) };
      const s = createService({
        corridors: new Map([["test", corridor()]]),
        deps: { ...deps(adapterOpts), logger },
        apiKeys: new Map<string, ApiKey>([["k1", { secret: "acme-secret", tenant: "acme" }]]),
        webhook: {
          url: URL_OK,
          secret: SECRET,
          fetch: rec.fetch,
          sleep: async () => {},
        },
      });
      const pay = (key = "p1") =>
        s.route({
          method: "POST",
          path: "/payments",
          body: intentBody(key),
          headers: { authorization: "Bearer acme-secret" },
        });
      const payloads = () => rec.calls.map((c) => JSON.parse(c.body) as WebhookPayload);
      return { s, pay, payloads, lines, calls: rec.calls };
    }

    it("sends payment.settled then payment.completed for a successful payment", async () => {
      const { s, pay, payloads, calls } = setup();
      expect((await pay()).status).toBe(200);
      await s.drainWebhooks();
      const sent = payloads();
      expect(sent.map((p) => p.type).sort()).toEqual(["payment.completed", "payment.settled"]);
      for (const p of sent) {
        expect(p.data).toMatchObject({
          idempotencyKey: "p1",
          corridorId: "test",
          owner: "tenant:acme",
        });
        expect(p.data.stellarTxHash).toMatch(/^mocktx/);
      }
      expect(new Set(sent.map((p) => p.eventId)).size).toBe(2);
      for (const c of calls) {
        // Only what a backend needs to look the payment up: nothing about the people in it.
        expect(c.body).not.toMatch(/"sender"|"recipient"|"sourceAmount"/);
        expect(
          verifyWebhookSignature({
            secret: SECRET,
            body: c.body,
            timestamp: c.headers["x-corridor-timestamp"],
            signature: c.headers["x-corridor-signature"],
          }),
        ).toBe(true);
      }
    });

    it("sends nothing new when a completed payment is replayed", async () => {
      const { s, pay, payloads } = setup();
      await pay("dup");
      await s.drainWebhooks();
      const before = payloads().length;
      expect((await pay("dup")).status).toBe(200);
      await s.drainWebhooks();
      expect(payloads()).toHaveLength(before);
    });

    it("sends payment.failed, with the reason, when the run fails", async () => {
      const { s, pay, payloads } = setup({ kyc: "rejected" });
      expect((await pay()).status).toBe(403);
      await s.drainWebhooks();
      const sent = payloads();
      expect(sent.map((p) => p.type)).toEqual(["payment.failed"]);
      expect(sent[0]!.data.state).toBe("failed");
      expect(sent[0]!.data.error).toBeTruthy();
    });

    it("never changes a payment's outcome when the receiver is down", async () => {
      const { s, pay, lines } = setup({}, [new TypeError("fetch failed")]);
      const r = await pay();
      expect(r.status).toBe(200);
      expect((r.body as { state: string }).state).toBe("completed");
      await s.drainWebhooks();
      expect(lines.filter((l) => l.event === "corridor.webhook.failed")).toHaveLength(2);
    });

    it("keeps a paymentEvents sink the caller already passed", async () => {
      const seen: string[] = [];
      const rec = recorder([200]);
      const s = createService({
        corridors: new Map([["test", corridor()]]),
        deps: { ...deps(), paymentEvents: { notify: (e) => void seen.push(e.type) } },
        webhook: { url: URL_OK, secret: SECRET, fetch: rec.fetch },
      });
      await s.route({ method: "POST", path: "/payments", body: intentBody() });
      await s.drainWebhooks();
      expect(seen.sort()).toEqual(["payment.completed", "payment.settled"]);
      expect(rec.calls).toHaveLength(2);
    });

    it("leaves a payment alone when the engine's sink throws", async () => {
      const lines: string[] = [];
      const s = createService({
        corridors: new Map([["test", corridor()]]),
        deps: {
          ...deps(),
          logger: { log: (_l, ev) => void lines.push(ev) },
          paymentEvents: {
            notify: () => {
              throw new Error("sink exploded");
            },
          },
        },
      });
      const r = await s.route({ method: "POST", path: "/payments", body: intentBody() });
      expect((r.body as { state: string }).state).toBe("completed");
      expect(lines.filter((e) => e === "corridor.payment_event_failed")).toHaveLength(2);
      await expect(s.drainWebhooks()).resolves.toBeUndefined();
    });

    it("maps exactly the four reported states to event types", () => {
      expect(paymentStatusEventType("settled")).toBe("payment.settled");
      expect(paymentStatusEventType("completed")).toBe("payment.completed");
      expect(paymentStatusEventType("held")).toBe("payment.held");
      expect(paymentStatusEventType("failed")).toBe("payment.failed");
      for (const s of ["created", "quoted", "settling", "reconciled", "refunded"] as const) {
        expect(paymentStatusEventType(s)).toBeUndefined();
      }
    });
  });
});
