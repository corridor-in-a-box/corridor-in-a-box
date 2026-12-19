import { describe, expect, it } from "vitest";
import { declaredCountry, toAlpha2, toAlpha3 } from "@corridor/probe";

describe("ISO-3166 country alias normalization (#1013)", () => {
  it("normalizes Africa corridor labels (alpha-2, alpha-3, and full names)", () => {
    const cases: readonly [string, string][] = [
      ["NG", "NG"],
      ["NGA", "NG"],
      ["Nigeria", "NG"],
      ["  nigeria  ", "NG"],
      ["KE", "KE"],
      ["KEN", "KE"],
      ["Kenya", "KE"],
      ["GH", "GH"],
      ["GHA", "GH"],
      ["Ghana", "GH"],
      ["TZ", "TZ"],
      ["TZA", "TZ"],
      ["Tanzania", "TZ"],
      ["United Republic of Tanzania", "TZ"],
      ["ZA", "ZA"],
      ["ZAF", "ZA"],
      ["South Africa", "ZA"],
      ["CI", "CI"],
      ["CIV", "CI"],
      ["Côte d'Ivoire", "CI"],
      ["Cote d'Ivoire", "CI"],
      ["Ivory Coast", "CI"],
      ["UG", "UG"],
      ["UGA", "UG"],
      ["RW", "RW"],
      ["RWA", "RW"],
      ["SN", "SN"],
      ["SEN", "SN"],
      ["EG", "EG"],
      ["EGY", "EG"],
    ];
    for (const [input, expected] of cases) {
      expect(toAlpha2(input), `input=${input}`).toBe(expected);
    }
  });

  it("normalizes LATAM corridor labels including localized spellings", () => {
    const cases: readonly [string, string][] = [
      ["MX", "MX"],
      ["MEX", "MX"],
      ["Mexico", "MX"],
      ["México", "MX"],
      ["BR", "BR"],
      ["BRA", "BR"],
      ["Brazil", "BR"],
      ["Brasil", "BR"],
      ["AR", "AR"],
      ["ARG", "AR"],
      ["Argentina", "AR"],
      ["CO", "CO"],
      ["COL", "CO"],
      ["Colombia", "CO"],
      ["PE", "PE"],
      ["PER", "PE"],
      ["Peru", "PE"],
      ["Perú", "PE"],
      ["CL", "CL"],
      ["CHL", "CL"],
      ["Chile", "CL"],
      ["PA", "PA"],
      ["PAN", "PA"],
      ["Panama", "PA"],
      ["Panamá", "PA"],
      ["DO", "DO"],
      ["DOM", "DO"],
      ["Dominican Republic", "DO"],
      ["República Dominicana", "DO"],
      ["SV", "SV"],
      ["SLV", "SV"],
      ["El Salvador", "SV"],
    ];
    for (const [input, expected] of cases) {
      expect(toAlpha2(input), `input=${input}`).toBe(expected);
    }
  });

  it("normalizes Europe and North America corridor labels including UK/GB aliases", () => {
    const cases: readonly [string, string][] = [
      ["GB", "GB"],
      ["GBR", "GB"],
      ["UK", "GB"],
      ["uk", "GB"],
      ["U.K.", "GB"],
      ["United Kingdom", "GB"],
      ["Great Britain", "GB"],
      ["Britain", "GB"],
      ["England", "GB"],
      ["DE", "DE"],
      ["DEU", "DE"],
      ["Germany", "DE"],
      ["FR", "FR"],
      ["FRA", "FR"],
      ["ES", "ES"],
      ["ESP", "ES"],
      ["NL", "NL"],
      ["NLD", "NL"],
      ["CH", "CH"],
      ["CHE", "CH"],
      ["CZ", "CZ"],
      ["CZE", "CZ"],
      ["Czechia", "CZ"],
      ["Czech Republic", "CZ"],
      ["TR", "TR"],
      ["TUR", "TR"],
      ["Turkey", "TR"],
      ["Türkiye", "TR"],
      ["Turkiye", "TR"],
      ["US", "US"],
      ["USA", "US"],
      ["U.S.", "US"],
      ["U.S.A.", "US"],
      ["United States", "US"],
      ["United States of America", "US"],
      ["CA", "CA"],
      ["CAN", "CA"],
      ["Canada", "CA"],
    ];
    for (const [input, expected] of cases) {
      expect(toAlpha2(input), `input=${input}`).toBe(expected);
    }
  });

  it("normalizes APAC corridor labels", () => {
    const cases: readonly [string, string][] = [
      ["PH", "PH"],
      ["PHL", "PH"],
      ["Philippines", "PH"],
      ["IN", "IN"],
      ["IND", "IN"],
      ["India", "IN"],
      ["ID", "ID"],
      ["IDN", "ID"],
      ["Indonesia", "ID"],
      ["VN", "VN"],
      ["VNM", "VN"],
      ["Vietnam", "VN"],
      ["SG", "SG"],
      ["SGP", "SG"],
      ["Singapore", "SG"],
      ["PK", "PK"],
      ["PAK", "PK"],
      ["BD", "BD"],
      ["BGD", "BD"],
      ["KR", "KR"],
      ["KOR", "KR"],
      ["South Korea", "KR"],
      ["Republic of Korea", "KR"],
      ["JP", "JP"],
      ["JPN", "JP"],
      ["AU", "AU"],
      ["AUS", "AU"],
      ["NZ", "NZ"],
      ["NZL", "NZ"],
      ["New Zealand", "NZ"],
    ];
    for (const [input, expected] of cases) {
      expect(toAlpha2(input), `input=${input}`).toBe(expected);
    }
  });

  it("handles unknown codes, punctuation noise, and empty values cleanly without throwing", () => {
    const unknowns = [
      "",
      "   ",
      "---",
      "...",
      "XX",
      "ZZZ",
      "La",
      "Lagos",
      "Atlantis",
      "12345",
      "(unknown)",
      "   - - -   ",
    ];
    for (const raw of unknowns) {
      expect(() => toAlpha2(raw)).not.toThrow();
      expect(toAlpha2(raw), `raw=${raw}`).toBeUndefined();
    }
    expect(toAlpha3("XX")).toBeUndefined();
    expect(toAlpha3("NG")).toBe("NGA");
    expect(toAlpha3("gb")).toBe("GBR");
  });

  it("extracts declaredCountry from [DOCUMENTATION] ORG_PHYSICAL_ADDRESS and ignores [[CURRENCIES]]", () => {
    const ukToml = [
      "[DOCUMENTATION]",
      'ORG_PHYSICAL_ADDRESS="10 Downing Street, London, UK"',
    ].join("\n");
    expect(declaredCountry(ukToml)).toBe("GB");

    const currenciesOnly = [
      "[[CURRENCIES]]",
      'code="NGNT"',
      'ORG_PHYSICAL_ADDRESS="Victoria Island, Lagos, Nigeria"',
    ].join("\n");
    expect(declaredCountry(currenciesOnly)).toBeUndefined();

    expect(declaredCountry(undefined)).toBeUndefined();
    expect(declaredCountry("")).toBeUndefined();
  });
});
