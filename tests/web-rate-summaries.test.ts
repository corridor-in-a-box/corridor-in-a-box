import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchRateSummaries,
  latestRateSummaries,
  type RateSummary,
} from "../web/lib/rate-summaries";

afterEach(() => {
  vi.unstubAllGlobals();
});

const summary = (
  pair: string,
  date: string,
  source: string,
  sampleCount: number,
): RateSummary => ({
  pair,
  date,
  source,
  sampleCount,
  min: "101.5",
  p25: "102.25",
  median: "103",
  p75: "104.75",
  max: "105.5",
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("web rate summaries", () => {
  it("does not call an upstream source when none is configured", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchRateSummaries("  ");

    expect(result).toMatchObject({ ok: false, configured: false, error: "not_configured" });
    expect(result.summaries).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches, validates and sorts published summaries", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse([
        summary("USDC/NGN", "2026-11-22", "dex", 420),
        summary("USDC/NGN", "2026-11-23", "sep38:anchor.example", 1912),
        summary("USDC/KES", "2026-11-23", "own_payment", 310),
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchRateSummaries("https://rates.example/daily.json");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://rates.example/daily.json",
      expect.objectContaining({ cache: "force-cache" }),
    );
    expect(result.ok).toBe(true);
    expect(result.summaries.map((entry) => [entry.pair, entry.date])).toEqual([
      ["USDC/KES", "2026-11-23"],
      ["USDC/NGN", "2026-11-23"],
      ["USDC/NGN", "2026-11-22"],
    ]);
  });

  it("keeps the newest summary per pair and source", async () => {
    const newest = summary("USDC/NGN", "2026-11-23", "dex", 500);
    const rows = latestRateSummaries([
      summary("USDC/NGN", "2026-11-22", "dex", 420),
      newest,
      summary("USDC/KES", "2026-11-23", "own_payment", 310),
    ]);

    expect(rows.map((row) => [row.pair, row.source, row.sampleCount])).toEqual([
      ["USDC/KES", "own_payment", 310],
      ["USDC/NGN", "dex", 500],
    ]);
  });

  it("reports upstream and payload failures without inventing values", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({}, 503));
    vi.stubGlobal("fetch", fetchMock);

    const unavailable = await fetchRateSummaries("https://rates.example/daily.json");
    expect(unavailable).toMatchObject({ ok: false, error: "upstream_unavailable" });
    expect(unavailable.summaries).toEqual([]);

    fetchMock.mockImplementation(async () => jsonResponse({ summaries: "not an array" }));
    const invalid = await fetchRateSummaries("https://rates.example/daily.json");
    expect(invalid).toMatchObject({ ok: false, error: "invalid_payload" });
    expect(invalid.summaries).toEqual([]);
  });
});

describe("rate history window slicing & summary stats (#1046)", () => {
  it("slices dates cleanly for 7d, 30d, 90d, and sparse series", async () => {
    const { sliceDatesByWindow } = await import("../web/lib/rate-summaries");
    const dates = Array.from({ length: 45 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 0, 1 + i));
      return d.toISOString().slice(0, 10);
    });

    const w7 = sliceDatesByWindow(dates, 7);
    expect(w7.startIndex).toBe(38);
    expect(w7.dates).toHaveLength(7);

    const w30 = sliceDatesByWindow(dates, 30);
    expect(w30.startIndex).toBe(15);
    expect(w30.dates).toHaveLength(30);

    const w90 = sliceDatesByWindow(dates, 90);
    expect(w90.startIndex).toBe(0);
    expect(w90.dates).toHaveLength(45);

    const empty = sliceDatesByWindow([], 7);
    expect(empty).toEqual({ startIndex: 0, dates: [] });
  });

  it("computes Min, Median, and Max ignoring nulls/NaNs without producing NaN", async () => {
    const { computeRateWindowStats } = await import("../web/lib/rate-summaries");

    expect(computeRateWindowStats([null, undefined, Number.NaN])).toBeUndefined();
    expect(computeRateWindowStats([])).toBeUndefined();

    expect(computeRateWindowStats([100, null, 120, 110])).toEqual({
      min: 100,
      median: 110,
      max: 120,
      count: 3,
    });

    expect(computeRateWindowStats([10, 20, 30, 40])).toEqual({
      min: 10,
      median: 25,
      max: 40,
      count: 4,
    });
  });

  it("retains >30 days of samples when built with { days: 90 } so 90d differs from 30d", async () => {
    const { buildRateHistory } = await import("../web/lib/rates");
    const { sliceDatesByWindow } = await import("../web/lib/rate-summaries");
    const base = Date.UTC(2026, 8, 1);
    const summaries = Array.from({ length: 45 }, (_, i) => {
      const date = new Date(base + i * 86_400_000).toISOString().slice(0, 10);
      return {
        date,
        pair: "USDC/NGN",
        source: "cowrie.exchange",
        sampleCount: 10,
        min: "1500",
        p25: "1510",
        median: "1520",
        p75: "1530",
        max: "1540",
      };
    });

    const history = buildRateHistory(summaries, { days: 90 });
    expect(history).toHaveLength(1);
    expect(history[0]?.dates).toHaveLength(45);
    expect(sliceDatesByWindow(history[0]!.dates, 90).dates).toHaveLength(45);
    expect(sliceDatesByWindow(history[0]!.dates, 30).dates).toHaveLength(30);
    expect(sliceDatesByWindow(history[0]!.dates, 7).dates).toHaveLength(7);
  });
});
