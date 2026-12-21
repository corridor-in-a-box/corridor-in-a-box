import { describe, expect, it, vi } from "vitest";
import { checkAll, checkHash, scanFiles } from "../scripts/published-hashes";

const A = "a1".repeat(32);
const B = "b2".repeat(32);
const C = "c3".repeat(32);

const md = (text: string) => scanFiles([{ path: "docs/x.md", text }]);
const json = (value: unknown) =>
  scanFiles([{ path: "history.json", text: JSON.stringify(value) }]);

describe("finding published hashes", () => {
  it("reads explorer and Horizon links with their network", () => {
    const { hashes } = md(
      [
        `[tx](https://stellar.expert/explorer/testnet/tx/${A})`,
        `[tx](https://stellar.expert/explorer/public/tx/${B})`,
        `[tx](https://horizon-testnet.stellar.org/transactions/${C})`,
        `[tx](https://horizon.stellar.org/transactions/${C})`,
      ].join("\n"),
    );
    expect(hashes).toEqual([
      { hash: A, network: "testnet", sources: ["docs/x.md:1"] },
      { hash: B, network: "public", sources: ["docs/x.md:2"] },
      { hash: C, network: "testnet", sources: ["docs/x.md:3"] },
      { hash: C, network: "public", sources: ["docs/x.md:4"] },
    ]);
  });

  it("checks a linked hash once, on the link's network, even when it is also bare", () => {
    const { hashes } = md(
      `transaction ${A}\n[\`${A}\`](https://stellar.expert/explorer/public/tx/${A})`,
    );
    expect(hashes).toEqual([{ hash: A, network: "public", sources: ["docs/x.md:2"] }]);
  });

  it("takes a bare hash by its closest label and reports one with none", () => {
    const scan = md(`tx ${A}, wasm ${B}\nsha256 ${B}\nattester ${C}`);
    expect(scan.hashes.map((h) => h.hash)).toEqual([A]);
    expect(scan.unlabelled).toEqual([{ value: C, source: "docs/x.md:3" }]);
  });

  it("flags a cut-off hash in a link but not a placeholder", () => {
    const base = "https://stellar.expert/explorer/testnet/tx";
    const scan = md(`${base}/${A.slice(0, 63)}\n${base}/<hash>`);
    expect(scan.malformed).toEqual([{ value: A.slice(0, 63), source: "docs/x.md:1" }]);
    expect(scan.hashes).toEqual([]);
  });

  it("reads run history, receipts and deployments, and leaves other digests alone", () => {
    const scan = json({
      runs: [{ txHashes: [A] }],
      receipts: [{ id: C, stellarTransactionId: B, network: "public" }, { id: C }],
      public: { upgrades: [{ wasmHash: C, txHash: A }] },
    });
    expect(scan.hashes).toEqual([
      { hash: A, network: "testnet", sources: ["history.json:runs[0].txHashes[0]"] },
      {
        hash: B,
        network: "public",
        sources: ["history.json:receipts[0].stellarTransactionId"],
      },
      { hash: A, network: "public", sources: ["history.json:public.upgrades[0].txHash"] },
    ]);
  });

  it("flags a history entry that is not a hash", () => {
    expect(json({ txHashes: ["81c46422…"] }).malformed).toHaveLength(1);
  });
});

describe("reading a hash from Horizon", () => {
  const entry = { hash: A, network: "testnet" as const };
  const sleep = async () => {};
  const ok = (over = {}) => Response.json({ hash: A, ledger: 7, successful: true, ...over });

  it("finds a transaction, successful or failed", async () => {
    const fetch = vi.fn(async () => ok());
    expect(await checkHash(entry, { fetch })).toEqual({
      status: "found",
      ledger: 7,
      successful: true,
    });
    expect(fetch).toHaveBeenCalledWith(
      `https://horizon-testnet.stellar.org/transactions/${A}`,
      expect.anything(),
    );
    expect(
      await checkHash(entry, { fetch: async () => ok({ successful: false }) }),
    ).toMatchObject({ status: "found", successful: false });
  });

  it("calls a 404 missing without retrying", async () => {
    const fetch = vi.fn(async () => new Response("", { status: 404 }));
    expect(await checkHash(entry, { fetch, sleep })).toEqual({ status: "missing" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("retries a rate limit, waiting as long as Horizon asks", async () => {
    const waits: number[] = [];
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("", { status: 429, headers: { "retry-after": "9" } }),
      )
      .mockRejectedValueOnce(new Error("socket hang up"))
      .mockResolvedValueOnce(ok());
    const result = await checkHash(entry, {
      fetch,
      sleep: async (ms) => void waits.push(ms),
    });
    expect(result.status).toBe("found");
    expect(waits).toEqual([9000, 2000]);
  });

  it("never reports an outage or an unexpected body as found or missing", async () => {
    const down = async () => new Response("", { status: 503 });
    expect(await checkHash(entry, { fetch: down, sleep })).toEqual({
      status: "unchecked",
      reason: "HTTP 503",
    });
    const other = async () => ok({ hash: B });
    expect((await checkHash(entry, { fetch: other, sleep })).status).toBe("unchecked");
  });

  it("checks every hash and keeps the order", async () => {
    const hashes = [A, B, C].map((hash) => ({
      hash,
      network: "testnet" as const,
      sources: [],
    }));
    const fetch = async (url: unknown) =>
      String(url).endsWith(B)
        ? new Response("", { status: 404 })
        : ok({ hash: String(url).slice(-64) });
    const results = await checkAll(hashes, { fetch, concurrency: 2 });
    expect(results.map((r) => [r.entry.hash, r.result.status])).toEqual([
      [A, "found"],
      [B, "missing"],
      [C, "found"],
    ]);
  });
});
