import { describe, expect, it } from "vitest";
import {
  EMPTY_FILTERS,
  filterChoices,
  filterSearch,
  hasFilters,
  isEditableTarget,
  matchesFilters,
  parseFilters,
  resolveSearchShortcut,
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

describe("dashboard search keyboard shortcuts (#1042)", () => {
  describe("isEditableTarget", () => {
    it("returns true for input, textarea, and select elements regardless of tag case", () => {
      expect(isEditableTarget({ tagName: "INPUT" })).toBe(true);
      expect(isEditableTarget({ tagName: "textarea" })).toBe(true);
      expect(isEditableTarget({ tagName: "Select" })).toBe(true);
    });

    it("returns true for contenteditable elements, ancestors, and ARIA text roles", () => {
      expect(isEditableTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
      expect(isEditableTarget({ tagName: "DIV", contentEditable: "true" })).toBe(true);
      expect(isEditableTarget({ tagName: "DIV", contentEditable: "" })).toBe(true);
      expect(isEditableTarget({ tagName: "DIV", contentEditable: "plaintext-only" })).toBe(
        true,
      );
      expect(
        isEditableTarget({
          tagName: "DIV",
          getAttribute: (name: string) => (name === "contenteditable" ? "true" : null),
        }),
      ).toBe(true);
      expect(
        isEditableTarget({
          tagName: "DIV",
          getAttribute: (name: string) => (name === "role" ? "textbox" : null),
        }),
      ).toBe(true);
      expect(
        isEditableTarget({
          tagName: "DIV",
          getAttribute: (name: string) => (name === "role" ? "searchbox" : null),
        }),
      ).toBe(true);
      expect(
        isEditableTarget({
          tagName: "DIV",
          getAttribute: (name: string) => (name === "role" ? "combobox" : null),
        }),
      ).toBe(true);
      expect(
        isEditableTarget({
          tagName: "SPAN",
          closest: () => ({ tagName: "DIV" }),
        }),
      ).toBe(true);
    });

    it("returns false for non-editable elements, nullish, and primitive targets", () => {
      expect(isEditableTarget(null)).toBe(false);
      expect(isEditableTarget(undefined)).toBe(false);
      expect(isEditableTarget("INPUT")).toBe(false);
      expect(isEditableTarget({ tagName: "BODY" })).toBe(false);
      expect(isEditableTarget({ tagName: "BUTTON" })).toBe(false);
      expect(isEditableTarget({ tagName: "A" })).toBe(false);
      expect(isEditableTarget({ tagName: "DIV", contentEditable: "false" })).toBe(false);
      expect(
        isEditableTarget({
          tagName: "DIV",
          contentEditable: "inherit",
          isContentEditable: false,
          getAttribute: () => null,
          closest: () => null,
        }),
      ).toBe(false);
    });
  });

  describe("resolveSearchShortcut", () => {
    it("focuses the search input when / is pressed outside editable controls", () => {
      expect(
        resolveSearchShortcut(
          { key: "/", target: { tagName: "BODY" } },
          { isSearchFocused: false, hasQuery: false },
        ),
      ).toBe("focus");
      expect(
        resolveSearchShortcut(
          { key: "/", target: { tagName: "BUTTON" } },
          { isSearchFocused: false, hasQuery: true },
        ),
      ).toBe("focus");
      expect(
        resolveSearchShortcut(
          { key: "/", target: null },
          { isSearchFocused: false, hasQuery: false },
        ),
      ).toBe("focus");
    });

    it("ignores / when already focused in search or another editable form control", () => {
      expect(
        resolveSearchShortcut(
          { key: "/", target: { tagName: "BODY" } },
          { isSearchFocused: true, hasQuery: false },
        ),
      ).toBeNull();
      expect(
        resolveSearchShortcut(
          { key: "/", target: { tagName: "INPUT" } },
          { isSearchFocused: false, hasQuery: false },
        ),
      ).toBeNull();
      expect(
        resolveSearchShortcut(
          { key: "/", target: { tagName: "TEXTAREA" } },
          { isSearchFocused: false, hasQuery: false },
        ),
      ).toBeNull();
      expect(
        resolveSearchShortcut(
          { key: "/", target: { tagName: "SELECT" } },
          { isSearchFocused: false, hasQuery: false },
        ),
      ).toBeNull();
      expect(
        resolveSearchShortcut(
          { key: "/", target: { tagName: "DIV", isContentEditable: true } },
          { isSearchFocused: false, hasQuery: false },
        ),
      ).toBeNull();
    });

    it("ignores modified, prevented, or IME-composing key events", () => {
      const idle = { isSearchFocused: false, hasQuery: false };
      expect(resolveSearchShortcut({ key: "/", ctrlKey: true }, idle)).toBeNull();
      expect(resolveSearchShortcut({ key: "/", metaKey: true }, idle)).toBeNull();
      expect(resolveSearchShortcut({ key: "/", altKey: true }, idle)).toBeNull();
      expect(resolveSearchShortcut({ key: "/", isComposing: true }, idle)).toBeNull();
      expect(resolveSearchShortcut({ key: "/", defaultPrevented: true }, idle)).toBeNull();
      expect(
        resolveSearchShortcut(
          { key: "Escape", isComposing: true },
          { isSearchFocused: true, hasQuery: true },
        ),
      ).toBeNull();
      expect(
        resolveSearchShortcut(
          { key: "Escape", defaultPrevented: true },
          { isSearchFocused: true, hasQuery: true },
        ),
      ).toBeNull();
      expect(
        resolveSearchShortcut(
          { key: "Escape", ctrlKey: true },
          { isSearchFocused: true, hasQuery: true },
        ),
      ).toBeNull();
    });

    it("clears non-empty search on Escape and blurs when already empty", () => {
      expect(
        resolveSearchShortcut(
          { key: "Escape", target: { tagName: "INPUT" } },
          { isSearchFocused: true, hasQuery: true },
        ),
      ).toBe("clear");
      expect(
        resolveSearchShortcut(
          { key: "Escape", target: { tagName: "INPUT" } },
          { isSearchFocused: true, hasQuery: false },
        ),
      ).toBe("blur");
      expect(
        resolveSearchShortcut(
          { key: "Escape", target: { tagName: "BODY" } },
          { isSearchFocused: false, hasQuery: true },
        ),
      ).toBe("clear");
      expect(
        resolveSearchShortcut(
          { key: "Escape", target: { tagName: "BODY" } },
          { isSearchFocused: false, hasQuery: false },
        ),
      ).toBeNull();
      expect(
        resolveSearchShortcut(
          { key: "Escape", target: { tagName: "TEXTAREA" } },
          { isSearchFocused: false, hasQuery: true },
        ),
      ).toBeNull();
    });

    it("ignores unrelated keys", () => {
      expect(
        resolveSearchShortcut(
          { key: "k", target: { tagName: "BODY" } },
          { isSearchFocused: false, hasQuery: false },
        ),
      ).toBeNull();
      expect(
        resolveSearchShortcut(
          { key: "Enter", target: { tagName: "BODY" } },
          { isSearchFocused: true, hasQuery: true },
        ),
      ).toBeNull();
    });
  });
});
