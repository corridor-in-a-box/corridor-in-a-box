import { describe, expect, it } from "vitest";
import { parseCorridor } from "@corridor/manifest";
import { InMemoryIdempotencyStore, type EngineDeps } from "@corridor/engine";
import { createService, keyDigest, type ReceiptReader } from "@corridor/service";
import type { Receipt } from "@corridor/receipts";

const corridor = (() => {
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
    settlement: { network: "testnet", asset_issuer: "GISSUER" },
    recovery: {},
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  return parsed.value;
})();

const receipt = (provenance: Receipt["provenance"], id: string): Receipt => ({
  id,
  sep: 31,
  anchorDomain: "d.example",
  transactionId: "tx-1",
  kind: "send",
  status: "completed",
  provenance,
  evidence: {
    rawBody: new TextEncoder().encode('{"a":1}'),
    host: "d.example",
    timestamp: 1,
    ...(provenance === "anchor-signed" ? { signature: new Uint8Array([1, 2]) } : {}),
  },
});

async function service(receipts?: ReceiptReader) {
  const store = new InMemoryIdempotencyStore();
  await store.create({
    idempotencyKey: "p1",
    corridorId: "test",
    state: "completed",
    version: 0,
    // Stored the way a single key without a tenant owns its runs.
    owner: keyDigest("secret-acme"),
    transactionId: "tx-1",
  });
  return createService({
    corridors: new Map([["test", corridor]]),
    deps: { idempotency: store } as unknown as EngineDeps,
    apiKeys: new Set(["secret-acme", "secret-other"]),
    ...(receipts ? { receipts } : {}),
  });
}

const reader = (found: Receipt[]): ReceiptReader => ({
  listForTransaction: async (domain, tx) =>
    domain === "d.example" && tx === "tx-1" ? [...found] : [],
});

const get = async (s: Awaited<ReturnType<typeof service>>, secret: string, key = "p1") =>
  s.route({
    method: "GET",
    path: `/payments/${key}/receipt`,
    headers: { authorization: `Bearer ${secret}` },
  });

describe("GET /payments/:key/receipt", () => {
  it("returns the strongest receipt with its signed bytes intact", async () => {
    const s = await service(reader([receipt("unsigned", "u"), receipt("anchor-signed", "s")]));
    const res = await get(s, "secret-acme");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      provenance: "anchor-signed",
      receipt: {
        id: "s",
        evidence: {
          rawBody: Buffer.from('{"a":1}').toString("base64"),
          signature: "AQI=",
        },
      },
    });
  });

  it("answers another tenant exactly as for a payment that does not exist", async () => {
    const s = await service(reader([receipt("anchor-signed", "s")]));
    const theirs = await get(s, "secret-other");
    const missing = await get(s, "secret-other", "nope");

    expect(theirs.status).toBe(404);
    expect(theirs.body).toEqual(missing.body);
  });

  it("says when there is no receipt, or no store", async () => {
    expect((await get(await service(reader([])), "secret-acme")).status).toBe(404);
    expect((await get(await service(), "secret-acme")).status).toBe(501);
  });
});

describe("GET /receipts", () => {
  const list = async (s: Awaited<ReturnType<typeof service>>, secret: string, query = "") =>
    s.route({
      method: "GET",
      path: "/receipts",
      query: new URLSearchParams(query),
      headers: { authorization: `Bearer ${secret}` },
    });

  it("lists only the caller's receipts, filtered by anchor and status", async () => {
    const s = await service(reader([receipt("anchor-signed", "s")]));

    expect((await list(s, "secret-acme")).body).toMatchObject({
      receipts: [{ idempotencyKey: "p1", provenance: "anchor-signed" }],
    });
    expect((await list(s, "secret-other")).body).toEqual({ receipts: [] });
    for (const [query, count] of [
      ["anchor=d.example&status=completed", 1],
      ["anchor=x.example", 0],
      ["status=refunded", 0],
    ] as const) {
      const body = (await list(s, "secret-acme", query)).body as { receipts: unknown[] };
      expect(body.receipts, query).toHaveLength(count);
    }
  });

  it("refuses a query it does not understand", async () => {
    const s = await service(reader([]));
    for (const query of ["status=nope", "anchor=", "state=completed", "limit=0", "x=1"]) {
      expect((await list(s, "secret-acme", query)).status, query).toBe(400);
    }
  });
});
