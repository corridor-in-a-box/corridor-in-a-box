import { describe, expect, it } from "vitest";
import {
  EMPTY_FILTERS,
  filterChoices,
  filterSearch,
  hasFilters,
  matchesFilters,
  parseFilters,
} from "../web/lib/anchor-filters";
import type { AnchorAttestation } from "../web/lib/registry";

function anchor(over: Partial<AnchorAttestation>): AnchorAttestation {
  return {
    domain: "example.com",
    seps: [1, 10],
    probesRun: ["toml_fetch"],
    probesPassed: ["toml_fetch"],
    tomlHash: "ab".repeat(32),
    attestedLedger: 1,
    attester: "G".padEnd(56, "A"),
    staleness: 0,
    servesSep31: false,
    ...over,
  };
}

const cowrie = anchor({
  domain: "cowrie.exchange",
  seps: [1, 10, 12, 31, 38],
  servesSep31: true,
  receiveAssets: ["USDC"],
  countries: ["NG"],
});
const ntokens = anchor({
  domain: "ntokens.com",
  seps: [1, 6, 10, 12, 24, 31],
  countries: ["BR"],
});
const bare = anchor({ domain: "lobstr.co" });
const all = [cowrie, ntokens, bare];

const pick = (search: string) =>
  all.filter((a) => matchesFilters(a, parseFilters(search))).map((a) => a.domain);

describe("web anchor filters", () => {
  it("shows every anchor with no filter", () => {
    expect(pick("")).toEqual(["cowrie.exchange", "ntokens.com", "lobstr.co"]);
    expect(hasFilters(parseFilters("?network=public"))).toBe(false);
  });

  it("keeps advertising SEP-31 apart from serving it", () => {
    expect(pick("?sep=31")).toEqual(["cowrie.exchange", "ntokens.com"]);
    expect(pick("?sep=31-served")).toEqual(["cowrie.exchange"]);
    expect(pick("?sep=24")).toEqual(["ntokens.com"]);
    expect(parseFilters("?sep=nonsense").sep).toBe("");
    expect(
      all
        .filter((a) => matchesFilters(a, { ...EMPTY_FILTERS, sep: "nonsense" }))
        .map((a) => a.domain),
    ).toEqual([]);
  });

  it("filters by probed receive asset, declared country and domain text", () => {
    expect(pick("?asset=USDC")).toEqual(["cowrie.exchange"]);
    expect(pick("?country=br")).toEqual(["ntokens.com"]);
    expect(pick("?q=LOB")).toEqual(["lobstr.co"]);
    expect(pick("?asset=USDC&country=NG")).toEqual(["cowrie.exchange"]);
    expect(pick("?asset=USDC&country=BR")).toEqual([]);
  });

  it("writes filters into the URL without dropping the network", () => {
    const next = filterSearch("?network=public", {
      ...EMPTY_FILTERS,
      sep: "31",
      country: "NG",
    });
    expect(next).toBe("?network=public&sep=31&country=NG");
    expect(filterSearch(next, EMPTY_FILTERS)).toBe("?network=public");
    expect(filterSearch("?sep=31", EMPTY_FILTERS)).toBe("");
  });

  it("offers only the assets and countries the anchors have, sorted", () => {
    expect(filterChoices(all)).toEqual({ assets: ["USDC"], countries: ["BR", "NG"] });
  });
});

describe("URL query-param sanitization & round-trip serialization (#1050)", () => {
  it("sanitizes invalid sep, country, asset, and control-char q values to defaults", async () => {
    const { EMPTY_FILTERS, filterSearch, parseFilters, sanitizeFilters } =
      await import("../web/lib/anchor-filters");

    const parsed = parseFilters(
      "?sep=999&country=NIGERIA&asset=bad$asset!&q=test\u0000\u001f",
    );
    expect(parsed).toEqual({
      sep: "",
      asset: "",
      country: "",
      q: "test",
    });

    expect(
      sanitizeFilters({
        sep: "31",
        asset: "USDC",
        country: "ng",
        q: "ok\u007f",
      }),
    ).toEqual({
      sep: "31",
      asset: "USDC",
      country: "NG",
      q: "ok",
    });

    const valid = parseFilters("?sep=31-served&country=ng&asset=USDC&q=cowrie");
    expect(valid).toEqual({
      sep: "31-served",
      asset: "USDC",
      country: "NG",
      q: "cowrie",
    });

    const roundTrip = filterSearch("?network=testnet", valid);
    expect(roundTrip).toContain("network=testnet");
    expect(parseFilters(roundTrip)).toEqual(valid);

    expect(filterSearch("?network=testnet&sep=31", EMPTY_FILTERS)).toBe("?network=testnet");
  });
});
