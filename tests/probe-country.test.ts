// The declared country is the only field in the registry that nobody verified,
// so the interesting property of this parser is what it REFUSES to invent. A
// wrong code on chain is a claim about a jurisdiction; a missing one is the
// absence of a claim, and the two have to stay distinguishable.

import { describe, expect, it } from "vitest";
import { declaredCountry, probeAnchor, toAlpha2, toAlpha3 } from "@corridor/probe";

/** A stellar.toml whose only content is a DOCUMENTATION address line. */
const tomlWithAddress = (address: string, quote = '"') =>
  `[DOCUMENTATION]\nCORDA_HOST = "example"\nORG_PHYSICAL_ADDRESS = ${quote}${address}${quote}\n`;

describe("declaredCountry", () => {
  it("reads a country name from the tail of the address", () => {
    expect(declaredCountry(tomlWithAddress("12 Marina Way, Ikeja, Lagos, Nigeria"))).toBe(
      "NG",
    );
    expect(declaredCountry(tomlWithAddress("4th Floor, Ridge, Accra, Ghana"))).toBe("GH");
  });

  it("accepts either quote style", () => {
    expect(declaredCountry(tomlWithAddress("Yaba, Lagos, Nigeria", "'"))).toBe("NG");
  });

  it("accepts alpha-3 and alpha-2 tails, which is what anchors actually write", () => {
    expect(declaredCountry(tomlWithAddress("Plot 4, Wuse II, Abuja, NGA"))).toBe("NG");
    expect(declaredCountry(tomlWithAddress("142 Herbert Macaulay St, Yaba, NG"))).toBe("NG");
  });

  it("records a UK address with the canonical GB code", () => {
    expect(declaredCountry(tomlWithAddress("London, UK"))).toBe("GB");
  });

  it("keeps accented and unaccented spellings equivalent", () => {
    expect(declaredCountry(tomlWithAddress("Rue des Jardins, Abidjan, Côte d'Ivoire"))).toBe(
      "CI",
    );
    expect(declaredCountry(tomlWithAddress("Rue des Jardins, Abidjan, Cote d'Ivoire"))).toBe(
      "CI",
    );
  });

  it("drops punctuation around a code", () => {
    expect(declaredCountry(tomlWithAddress("1 Westend Avenue, Ikoyi, (Nigeria)"))).toBe("NG");
    expect(
      declaredCountry(tomlWithAddress("Ridgeland, Hillcrest, Durban, South Africa.")),
    ).toBe("ZA");
  });

  it("returns nothing rather than guessing when the tail is not a country", () => {
    // A city, a state abbreviation and a postcode are all plausible last
    // segments, and none of them is a jurisdiction the anchor named.
    expect(
      declaredCountry(tomlWithAddress("142 Herbert Macaulay Street, Yaba")),
    ).toBeUndefined();
    expect(
      declaredCountry(tomlWithAddress("Broadway House, Togogo Terrace, Oxford OX4 1EG")),
    ).toBeUndefined();
    expect(declaredCountry(tomlWithAddress("350 Fifth Avenue, New York, NY"))).toBeUndefined();
    expect(declaredCountry(tomlWithAddress("Lagos, La"))).toBeUndefined();
  });

  it("says nothing when the toml says nothing", () => {
    expect(declaredCountry(undefined)).toBeUndefined();
    expect(declaredCountry('VERSION = "2.0.0"\n')).toBeUndefined();
    expect(declaredCountry('[DOCUMENTATION]\nORG_NAME = "Acme"\n')).toBeUndefined();
  });

  it("ignores an address inside a currency block", () => {
    // [[CURRENCIES]] entries can carry their own fields; reading one as the
    // anchor's location would attribute a naira asset's issuer to the anchor's
    // home country whether the anchor said so or not.
    const toml = `VERSION = "2.0.0"\n\n[[CURRENCIES]]\ncode = "NGN"\nORG_PHYSICAL_ADDRESS = "Lagos, Nigeria"\n`;
    expect(declaredCountry(toml)).toBeUndefined();
  });

  it("reads a root-level address that SEP-1 does not describe", () => {
    expect(declaredCountry('ORG_PHYSICAL_ADDRESS = "Lagos, Nigeria"\n')).toBe("NG");
  });
});

describe("toAlpha2", () => {
  it.each([
    ["Mexico", "MEX", "MX"],
    ["Brazil", "BRA", "BR"],
    ["Colombia", "COL", "CO"],
    ["Nigeria", "NGA", "NG"],
    ["Kenya", "KEN", "KE"],
    ["South Africa", "ZAF", "ZA"],
    ["United Kingdom", "GBR", "GB"],
    ["France", "FRA", "FR"],
    ["Germany", "DEU", "DE"],
    ["India", "IND", "IN"],
    ["Philippines", "PHL", "PH"],
    ["Indonesia", "IDN", "ID"],
  ])("normalises the country name and both ISO codes for %s", (name, alpha3, alpha2) => {
    expect(toAlpha2(name)).toBe(alpha2);
    expect(toAlpha2(alpha3)).toBe(alpha2);
    expect(toAlpha2(alpha2)).toBe(alpha2);
  });

  it.each([
    ["UK", "GB"],
    [" (u.k.). ", "GB"],
    ["-gb-", "GB"],
    [" ng ", "NG"],
    [" nGa ", "NG"],
    [" Philippines ", "PH"],
    ["Côte d'Ivoire", "CI"],
    ["Cote d'Ivoire", "CI"],
    ["Ivory Coast", "CI"],
  ])("normalises alias %j to %s", (alias, alpha2) => {
    expect(toAlpha2(alias)).toBe(alpha2);
  });

  it.each([
    "",
    "   ",
    "(.)",
    "ZZ",
    "XYZ",
    "Lagos",
    "Nigeria, Ghana",
    "constructor",
    "__proto__",
  ])("returns undefined for unknown country label %j", (label) => {
    expect(toAlpha2(label)).toBeUndefined();
  });
});

describe("toAlpha3", () => {
  it("converts the alpha-2 codes the table holds, and round-trips with toAlpha2", () => {
    expect(toAlpha3("GB")).toBe("GBR");
    expect(toAlpha3(" ng ")).toBe("NGA");
    for (const alpha2 of ["NG", "KE", "ZA", "MX", "US", "PL", "DE", "FR"]) {
      expect(toAlpha2(toAlpha3(alpha2)!)).toBe(alpha2);
    }
  });

  it("returns undefined for a code it does not hold", () => {
    expect(toAlpha3("ZZ")).toBeUndefined();
    expect(toAlpha3("")).toBeUndefined();
    expect(toAlpha3("GBR")).toBeUndefined();
  });
});

describe("probeAnchor carries the declared country", () => {
  const fetchToml = (toml: string) =>
    (async () => ({
      ok: true,
      status: 200,
      text: async () => toml,
    })) as unknown as typeof fetch;

  it("records it when the toml declares one", async () => {
    const result = await probeAnchor("a.example", {
      fetchImpl: fetchToml(tomlWithAddress("Lagos, Nigeria")),
    });
    expect(result.country).toBe("NG");
  });

  it("omits the key entirely when it does not", async () => {
    const result = await probeAnchor("a.example", {
      fetchImpl: fetchToml('VERSION = "2.0.0"\n'),
    });
    expect("country" in result).toBe(false);
  });
});
