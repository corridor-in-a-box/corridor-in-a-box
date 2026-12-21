import { describe, expect, it } from "vitest";
import { parseCorridor, type Corridor } from "@corridor/manifest";
import { createMockAdapter, type Quote } from "@corridor/adapter-kit";
import { StaticRouteResolver } from "@corridor/router";
import {
  InMemoryIdempotencyStore,
  createMockSubmitter,
  type EngineDeps,
} from "@corridor/engine";
import {
  createService,
  signRouteOption,
  type ChosenRouteOptionPayload,
  type ServiceOptions,
} from "@corridor/service";

const ROUTE_OPTION_SECRET = "test-route-option-hmac-secret-0123456789abcdef";

function buildCorridor(): Corridor {
  const parsed = parseCorridor({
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
  if (!parsed.ok) {
    throw new Error("corridor fixture invalid");
  }
  return parsed.value;
}

function makeIntentBody(key = "pay-1") {
  return {
    idempotencyKey: key,
    corridorId: "test",
    sender: { id: "sender-1" },
    recipient: { id: "recipient-1" },
    sourceAmount: { asset: "USDC", amount: "100.00" },
  };
}

function makeHarness(
  opts: {
    nowMs?: number;
    routeOptionSecret?: string;
  } = {},
) {
  let quoteCalls = 0;
  let submitCalls = 0;
  let openQuoteId: string | undefined;

  const baseAdapter = createMockAdapter();
  const spyAdapter = {
    ...baseAdapter,
    async requestQuote(...args: Parameters<typeof baseAdapter.requestQuote>) {
      quoteCalls += 1;
      return baseAdapter.requestQuote(...args);
    },
    async openTransaction(
      intent: Parameters<typeof baseAdapter.openTransaction>[0],
      quote: Quote,
      corridor: Corridor,
    ) {
      openQuoteId = quote.id;
      return baseAdapter.openTransaction(intent, quote, corridor);
    },
  };

  const baseSubmitter = createMockSubmitter();
  const spySubmitter: EngineDeps["submitter"] = {
    ...baseSubmitter,
    async submit(req) {
      submitCalls += 1;
      return baseSubmitter.submit(req);
    },
  };

  const nowMs = opts.nowMs ?? 1_700_000_000_000;
  const serviceOpts: ServiceOptions = {
    corridors: new Map([["test", buildCorridor()]]),
    deps: {
      resolver: new StaticRouteResolver(() => spyAdapter, {
        trustManifestWithoutAttestation: true,
      }),
      submitter: spySubmitter,
      idempotency: new InMemoryIdempotencyStore(),
      sleep: async () => {},
      now: () => nowMs,
      trustManifestWithoutAttestation: true,
      unsafeSkipPreSettleGate: true,
    },
    now: () => nowMs,
    ...(opts.routeOptionSecret !== undefined
      ? { routeOptionSecret: opts.routeOptionSecret }
      : {}),
  };

  return {
    service: createService(serviceOpts),
    getQuoteCalls: () => quoteCalls,
    getSubmitCalls: () => submitCalls,
    getOpenQuoteId: () => openQuoteId,
  };
}

describe("POST /payments routeOption", () => {
  const nowMs = 1_700_000_000_000;

  it("pins the signed locked quote on execution without re-quoting the adapter", async () => {
    const harness = makeHarness({ nowMs, routeOptionSecret: ROUTE_OPTION_SECRET });
    const payload: ChosenRouteOptionPayload = {
      corridorId: "test",
      receivingDomain: "d.example",
      protocol: "sep31",
      label: "locked",
      sourceAmount: { asset: "USDC", amount: "100.00" },
      expiresAt: nowMs + 60_000,
      quote: {
        id: "pinned-quote-99",
        sourceAmount: { asset: "USDC", amount: "100.00" },
        destAmount: { asset: "iso4217:ARS", amount: "125000.00" },
        price: "1250.00",
        expiresAt: nowMs + 60_000,
      },
    };
    const routeOption = signRouteOption(payload, ROUTE_OPTION_SECRET);

    const res = await harness.service.route({
      method: "POST",
      path: "/payments",
      headers: {},
      body: {
        ...makeIntentBody("pay-locked-1"),
        routeOption,
      },
    });

    expect(res.status).toBe(200);
    expect(harness.getQuoteCalls()).toBe(0);
    expect(harness.getSubmitCalls()).toBe(1);
    expect(harness.getOpenQuoteId()).toBe("pinned-quote-99");
  });

  it("accepts a signed indicative route option and proceeds cleanly", async () => {
    const harness = makeHarness({ nowMs, routeOptionSecret: ROUTE_OPTION_SECRET });
    const routeOption = signRouteOption(
      {
        corridorId: "test",
        receivingDomain: "d.example",
        protocol: "sep31",
        label: "indicative",
        sourceAmount: { asset: "USDC", amount: "100.00" },
        expiresAt: nowMs + 60_000,
      },
      ROUTE_OPTION_SECRET,
    );

    const res = await harness.service.route({
      method: "POST",
      path: "/payments",
      headers: {},
      body: {
        ...makeIntentBody("pay-indicative-1"),
        routeOption,
      },
    });

    expect(res.status).toBe(200);
    expect(harness.getQuoteCalls()).toBe(1);
    expect(harness.getSubmitCalls()).toBe(1);
  });

  it("rejects tampered signatures and modified quote payloads with 400 and zero money moved", async () => {
    const harness = makeHarness({ nowMs, routeOptionSecret: ROUTE_OPTION_SECRET });
    const signed = signRouteOption(
      {
        corridorId: "test",
        receivingDomain: "d.example",
        protocol: "sep31",
        label: "locked",
        sourceAmount: { asset: "USDC", amount: "100.00" },
        expiresAt: nowMs + 60_000,
        quote: {
          id: "pinned-quote-1",
          sourceAmount: { asset: "USDC", amount: "100.00" },
          destAmount: { asset: "iso4217:ARS", amount: "125000.00" },
          price: "1250.00",
          expiresAt: nowMs + 60_000,
        },
      },
      ROUTE_OPTION_SECRET,
    );

    const tamperedDestRes = await harness.service.route({
      method: "POST",
      path: "/payments",
      headers: {},
      body: {
        ...makeIntentBody("pay-tamper-1"),
        routeOption: {
          ...signed,
          quote: {
            ...signed.quote!,
            destAmount: { asset: "iso4217:ARS", amount: "9999999.00" },
          },
        },
      },
    });
    expect(tamperedDestRes.status).toBe(400);
    expect(tamperedDestRes.body).toMatchObject({
      error: "ROUTE_OPTION_INVALID",
      reason: "INVALID_SIGNATURE",
    });

    const badSigRes = await harness.service.route({
      method: "POST",
      path: "/payments",
      headers: {},
      body: {
        ...makeIntentBody("pay-tamper-2"),
        routeOption: {
          ...signed,
          signature: "0".repeat(64),
        },
      },
    });
    expect(badSigRes.status).toBe(400);
    expect(harness.getSubmitCalls()).toBe(0);
  });

  it("rejects expired options, mismatched fields, unconfigured pinning, and malformed payloads", async () => {
    const harness = makeHarness({ nowMs, routeOptionSecret: ROUTE_OPTION_SECRET });

    const expiredOption = signRouteOption(
      {
        corridorId: "test",
        receivingDomain: "d.example",
        protocol: "sep31",
        label: "indicative",
        sourceAmount: { asset: "USDC", amount: "100.00" },
        expiresAt: nowMs - 1,
      },
      ROUTE_OPTION_SECRET,
    );
    const expiredRes = await harness.service.route({
      method: "POST",
      path: "/payments",
      headers: {},
      body: {
        ...makeIntentBody("pay-expired"),
        routeOption: expiredOption,
      },
    });
    expect(expiredRes.status).toBe(409);

    const wrongAmountOption = signRouteOption(
      {
        corridorId: "test",
        receivingDomain: "d.example",
        protocol: "sep31",
        label: "indicative",
        sourceAmount: { asset: "USDC", amount: "200.00" },
        expiresAt: nowMs + 60_000,
      },
      ROUTE_OPTION_SECRET,
    );
    const wrongAmountRes = await harness.service.route({
      method: "POST",
      path: "/payments",
      headers: {},
      body: {
        ...makeIntentBody("pay-mismatch"),
        routeOption: wrongAmountOption,
      },
    });
    expect(wrongAmountRes.status).toBe(422);

    const wrongDomainOption = signRouteOption(
      {
        corridorId: "test",
        receivingDomain: "evil.example",
        protocol: "sep31",
        label: "indicative",
        sourceAmount: { asset: "USDC", amount: "100.00" },
        expiresAt: nowMs + 60_000,
      },
      ROUTE_OPTION_SECRET,
    );
    const wrongDomainRes = await harness.service.route({
      method: "POST",
      path: "/payments",
      headers: {},
      body: {
        ...makeIntentBody("pay-wrong-domain"),
        routeOption: wrongDomainOption,
      },
    });
    expect(wrongDomainRes.status).toBe(422);

    const malformedRes = await harness.service.route({
      method: "POST",
      path: "/payments",
      headers: {},
      body: {
        ...makeIntentBody("pay-malformed"),
        routeOption: { corridorId: "test", extraUnknown: true },
      },
    });
    expect(malformedRes.status).toBe(400);

    const unconfiguredHarness = makeHarness({ nowMs });
    const unconfiguredRes = await unconfiguredHarness.service.route({
      method: "POST",
      path: "/payments",
      headers: {},
      body: {
        ...makeIntentBody("pay-unconfigured"),
        routeOption: wrongAmountOption,
      },
    });
    expect(unconfiguredRes.status).toBe(422);
    expect(harness.getSubmitCalls()).toBe(0);
    expect(unconfiguredHarness.getSubmitCalls()).toBe(0);
  });
});

// --- POST /routes/compare (#1030) ---------------------------------------------

import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { AnchorAdapter } from "@corridor/adapter-kit";
import type {
  AttestationSource,
  ReliabilityRun,
  RoutePlanningOptions,
} from "@corridor/router";
import {
  MIN_ARRIVAL_RUNS,
  estimateArrival,
  type RoutePlan,
  type RouteComparison,
} from "@corridor/service";
import { fail, ok } from "@corridor/types";

describe("POST /routes/compare (#1030)", () => {
  const BODY = {
    sourceAsset: "USDC",
    amount: "100.00",
    destinationCountry: "AR",
    destinationCurrency: "ARS",
  };
  const NOW = Date.UTC(2026, 11, 21, 12);

  /** A proven ARS lane to `domain`. */
  function lane(id: string, domain: string, endpoints: Record<string, string> = {}): Corridor {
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
      limits: { max_amount: "5000" },
      recovery: {},
      proof: {
        canary_completed_at: "1970-01-01T00:00:00Z",
        stellar_tx_hash: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
        anchor_transaction_id: "canary-test",
        amount: "1",
        max_age_days: 50000,
      },
    });
    if (!r.ok) throw new Error(`fixture ${id} invalid: ${r.error.message}`);
    return r.value;
  }

  const registry = (attested: readonly string[]): AttestationSource => ({
    serves: async (domain) => attested.includes(domain),
    staleness: async () => 0,
    tomlHash: async () => "hash",
  });

  /** Firm quote: 100 USDC pays `destAmount` ARS, with a stated USDC fee. */
  const quoting = (destAmount: string, fee: string): AnchorAdapter => ({
    ...createMockAdapter(),
    async requestQuote(intent) {
      return ok({
        id: `q-${destAmount}`,
        price: "90",
        expiresAt: NOW + 60_000,
        sourceAmount: intent.sourceAmount,
        destAmount: { asset: "iso4217:ARS", amount: destAmount },
        fee: { asset: "USDC", amount: fee },
        firm: true,
      });
    },
  });

  const refusing: AnchorAdapter = {
    ...createMockAdapter(),
    async requestQuote() {
      return fail("QUOTE_UNAVAILABLE", "no firm quotes here");
    },
  };

  /** SEP-38 GET /price: 100 USDC buys `buyAmount` ARS. */
  const priceFeed = (buyAmount: string): typeof fetch =>
    (async () =>
      new Response(JSON.stringify({ sell_amount: "100.00", buy_amount: buyAmount }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;

  // a.example: locked 9000 ARS, fee 1 USDC. b.example: indicative 9100 ARS.
  // u.example: matches the destination but is not attested.
  const corridors = () =>
    new Map([
      ["lane-a", lane("lane-a", "a.example")],
      ["lane-b", lane("lane-b", "b.example", { quote_server: "https://b.example/sep38" })],
      ["lane-u", lane("lane-u", "u.example")],
    ]);

  function planning(over: Partial<RoutePlanningOptions> = {}): RoutePlanningOptions {
    return {
      registry: registry(["a.example", "b.example"]),
      adapterFor: (c) =>
        c.dest.endpoints.home_domain === "a.example" ? quoting("9000", "1") : refusing,
      fetch: priceFeed("9100"),
      ...over,
    };
  }

  function service(
    over: Partial<RoutePlanningOptions> = {},
    svcOver: Partial<ServiceOptions> = {},
  ) {
    return createService({
      corridors: corridors(),
      deps: {
        resolver: new StaticRouteResolver(() => createMockAdapter(), {
          trustManifestWithoutAttestation: true,
        }),
        submitter: createMockSubmitter(),
        idempotency: new InMemoryIdempotencyStore(),
        sleep: async () => {},
        trustManifestWithoutAttestation: true,
        unsafeSkipPreSettleGate: true,
      },
      routePlanning: planning(over),
      now: () => NOW,
      ...svcOver,
    });
  }

  /** Start the real node:http server and POST to it. */
  async function http(s: ReturnType<typeof service>) {
    const server = s.server();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const post = async (body: unknown, headers: Record<string, string> = {}) => {
      const res = await fetch(`http://127.0.0.1:${port}/routes/compare`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    return { post, close: () => new Promise<void>((r) => server.close(() => r())) };
  }

  const timed = (anchor: string, seconds: number[], over: Partial<ReliabilityRun> = {}) =>
    seconds.map((s, i): ReliabilityRun => ({
      anchor,
      at: NOW - (i + 1) * 3_600_000,
      outcome: "success",
      durationMs: s * 1000,
      ...over,
    }));

  it("answers over HTTP with ranked options and the rejected routes, with reasons", async () => {
    const { post, close } = await http(service());
    try {
      const res = await post(BODY);
      expect(res.status).toBe(200);
      const body = res.body as unknown as RouteComparison;
      expect(body.request).toEqual({
        sourceAsset: "USDC",
        amount: "100.00",
        destinationCountry: "AR",
        destinationCurrency: "ARS",
      });
      expect(body.options.map((o) => [o.rank, o.receivingDomain, o.price.label])).toEqual([
        // 9100 less the 50 bps indicative margin is 9054.5, still above the locked 9000.
        [1, "b.example", "indicative"],
        [2, "a.example", "locked"],
      ]);
      const [indicative, locked] = body.options;
      expect(locked).toMatchObject({
        corridorId: "lane-a",
        protocol: "sep31",
        fees: { asset: "USDC", amount: "1" },
        recipientGets: { asset: "iso4217:ARS", amount: "9000" },
        estimatedArrival: null,
      });
      // An indicative price states no fee: null, never an invented "0".
      expect(indicative!.fees).toBeNull();
      expect(indicative!.reasons.length).toBeGreaterThan(0);
      expect(body.rejected).toHaveLength(1);
      expect(body.rejected[0]).toMatchObject({
        corridorId: "lane-u",
        receivingDomain: "u.example",
        protocol: "sep31",
      });
      expect(body.rejected[0]!.reason).not.toMatch(/^dropped: /);
      expect(body.rejected[0]!.reason.length).toBeGreaterThan(0);
    } finally {
      await close();
    }
  });

  it("ranks exactly as POST /routes does, and rejects what it drops", async () => {
    const s = service();
    const compared = (await s.route({ method: "POST", path: "/routes/compare", body: BODY }))
      .body as RouteComparison;
    const planned = (
      await s.route({
        method: "POST",
        path: "/routes",
        body: {
          sourceAmount: { asset: "USDC", amount: "100.00" },
          destAsset: "iso4217:ARS",
          destCountry: "AR",
        },
      })
    ).body as RoutePlan;
    expect(compared.options.map((o) => o.corridorId)).toEqual(
      planned.offered.map((o) => o.corridorId),
    );
    expect(compared.rejected.map((r) => r.corridorId)).toEqual(
      planned.dropped.map((d) => d.corridorId),
    );
  });

  it("explains an amount above a lane's limit in the rejected list", async () => {
    const res = await service().route({
      method: "POST",
      path: "/routes/compare",
      body: { ...BODY, amount: "6000" },
    });
    expect(res.status).toBe(200);
    const body = res.body as RouteComparison;
    expect(body.options).toEqual([]);
    expect(body.rejected.map((r) => r.corridorId).sort()).toEqual([
      "lane-a",
      "lane-b",
      "lane-u",
    ]);
    const a = body.rejected.find((r) => r.corridorId === "lane-a")!;
    expect(a.reason).toMatch(/max/);
  });

  it("accepts a currency code in any case, or with the iso4217: prefix, and a lowercase country", async () => {
    const s = service();
    for (const destinationCurrency of ["ars", "iso4217:ARS"]) {
      const res = await s.route({
        method: "POST",
        path: "/routes/compare",
        body: { ...BODY, destinationCurrency, destinationCountry: "ar" },
      });
      expect(res.status).toBe(200);
      expect((res.body as RouteComparison).options).toHaveLength(2);
      expect((res.body as RouteComparison).request.destinationCurrency).toBe("ARS");
    }
  });

  describe("estimated arrival", () => {
    it("is the median payout time of this business's timed successful runs", async () => {
      const runs = [
        ...timed("a.example", [60, 120, 90, 300, 30]),
        // Failures, untimed runs, old runs and other anchors do not count.
        ...timed("a.example", [1], { outcome: "failure" }),
        { anchor: "a.example", at: NOW - 1_000, outcome: "success" as const },
        ...timed("a.example", [1], { at: NOW - 31 * 86_400_000 }),
        ...timed("b.example", [5, 5]),
      ];
      const s = service({ runs: { listOutcomes: () => runs } });
      const res = await s.route({ method: "POST", path: "/routes/compare", body: BODY });
      const body = res.body as RouteComparison;
      const a = body.options.find((o) => o.receivingDomain === "a.example")!;
      expect(a.estimatedArrival).toEqual({
        seconds: 90,
        basis: "median of 5 completed runs, last 30 d",
      });
      // Two timed runs is too few to say anything.
      const b = body.options.find((o) => o.receivingDomain === "b.example")!;
      expect(b.estimatedArrival).toBeNull();
    });

    it(`needs ${MIN_ARRIVAL_RUNS} timed runs, averages the middle pair, and gives null for a broken store`, async () => {
      const store = (runs: ReliabilityRun[]) => ({ listOutcomes: () => runs });
      expect(
        await estimateArrival("a.example", store(timed("a.example", [1, 2, 3, 4])), NOW),
      ).toBeNull();
      expect(
        await estimateArrival(
          "A.Example",
          store(timed("a.example", [10, 20, 30, 40, 50, 60])),
          NOW,
        ),
      ).toEqual({ seconds: 35, basis: "median of 6 completed runs, last 30 d" });
      expect(await estimateArrival("a.example", undefined, NOW)).toBeNull();
      const broken = {
        listOutcomes: () => {
          throw new Error("db down");
        },
      };
      expect(await estimateArrival("a.example", broken, NOW)).toBeNull();
    });
  });

  describe("validation", () => {
    it.each([
      [{ ...BODY, sourceAsset: undefined }, "sourceAsset"],
      [{ ...BODY, sourceAsset: "" }, "sourceAsset"],
      [{ ...BODY, amount: 100 }, "amount"],
      [{ ...BODY, destinationCountry: "ARG" }, "destinationCountry"],
      [{ ...BODY, destinationCountry: undefined }, "destinationCountry"],
      [{ ...BODY, destinationCurrency: "PESO" }, "destinationCurrency"],
      [{ ...BODY, destinationCurrency: 32 }, "destinationCurrency"],
      [{ ...BODY, corridorId: "lane-a" }, "corridorId"],
      [{ ...BODY, payoutMethod: "" }, "payoutMethod"],
      [{ ...BODY, policy: { allowedLabels: ["locked", "locked"] } }, "policy.allowedLabels"],
      [{ ...BODY, policy: { allowedLabels: ["cheap"] } }, "policy.allowedLabels.0"],
      [{ ...BODY, policy: { estimateMarginBps: 10_000 } }, "policy.estimateMarginBps"],
      [{ ...BODY, policy: { surprise: true } }, "policy.surprise"],
      [[BODY], "<body>"],
      [null, "<body>"],
    ])("answers 400 naming the field for %j", async (body, field) => {
      const res = await service().route({ method: "POST", path: "/routes/compare", body });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ error: "invalid route request", field });
      expect(typeof (res.body as { reason: string }).reason).toBe("string");
    });

    it.each(["-5", "0", "0.00", "1,000", "1e3", "abc", ""])(
      "answers 422 AMOUNT_INVALID for amount %j",
      async (amount) => {
        const res = await service().route({
          method: "POST",
          path: "/routes/compare",
          body: { ...BODY, amount },
        });
        expect(res.status).toBe(422);
        expect(res.body).toEqual({
          error: "AMOUNT_INVALID",
          field: "amount",
          message: "amount must be a positive decimal",
        });
      },
    );

    it("passes a valid policy through to the planner", async () => {
      const res = await service().route({
        method: "POST",
        path: "/routes/compare",
        body: { ...BODY, policy: { allowedLabels: ["locked"] } },
      });
      const body = res.body as RouteComparison;
      expect(body.options.map((o) => o.price.label)).toEqual(["locked"]);
      expect(body.rejected.some((r) => r.corridorId === "lane-b")).toBe(true);
    });

    it("rejects malformed JSON over HTTP", async () => {
      const { post, close } = await http(service());
      try {
        expect((await post("{not json")).status).toBe(400);
      } finally {
        await close();
      }
    });
  });

  describe("auth, rate limit and availability", () => {
    const keys = () =>
      new Map([
        ["pay", { secret: "pay-secret", tenant: "t", scope: "pay" as const }],
        ["ro", { secret: "read-secret", tenant: "t", scope: "read" as const }],
      ]);

    it("needs a key with the pay scope", async () => {
      const { post, close } = await http(service({}, { apiKeys: keys() }));
      try {
        expect((await post(BODY)).status).toBe(401);
        const ro = await post(BODY, { authorization: "Bearer read-secret" });
        expect(ro.status).toBe(403);
        expect(ro.body).toMatchObject({ requiredScope: "pay" });
        expect((await post(BODY, { authorization: "Bearer pay-secret" })).status).toBe(200);
      } finally {
        await close();
      }
    });

    it("is rate limited like every metered route", async () => {
      const { post, close } = await http(
        service({}, { rateLimit: { capacity: 2, refillPerSec: 0 } }),
      );
      try {
        expect((await post(BODY)).status).toBe(200);
        expect((await post(BODY)).status).toBe(200);
        const limited = await post(BODY);
        expect(limited.status).toBe(429);
        expect(limited.body).toEqual({ error: "rate_limited" });
      } finally {
        await close();
      }
    });

    it("answers 501 without route planning and 503 while draining", async () => {
      const unconfigured = createService({
        corridors: corridors(),
        deps: {
          resolver: new StaticRouteResolver(() => createMockAdapter(), {
            trustManifestWithoutAttestation: true,
          }),
          submitter: createMockSubmitter(),
        },
      });
      const res = await unconfigured.route({
        method: "POST",
        path: "/routes/compare",
        body: BODY,
      });
      expect(res.status).toBe(501);
      expect(res.body).toMatchObject({ error: "ROUTE_PLANNING_UNCONFIGURED" });

      const s = service();
      await s.drain();
      const draining = await s.route({ method: "POST", path: "/routes/compare", body: BODY });
      expect(draining.status).toBe(503);
    });
  });
});
