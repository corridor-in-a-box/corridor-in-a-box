// Amounts as people write them: "R$55.25", "10.00 USDC". Amounts stay decimal
// strings end to end and are never rounded.

const FIAT = new Set(Intl.supportedValuesOf("currency"));
const NAMES = new Intl.DisplayNames("en", { type: "currency" });

/** "stellar:USDC:G…" and "iso4217:BRL" → the code a person would recognise. */
export function assetCode(asset: string): string {
  const [scheme, code] = asset.split(":");
  return code && (scheme === "stellar" || scheme === "iso4217") ? code : asset;
}

/** At least two decimals, and no trailing zeros past them: "10.0000000" → "10.00". */
export function tidyAmount(amount: string): string {
  const match = /^(-?\d+)(?:\.(\d+))?$/.exec(amount);
  if (!match) return amount;
  const decimals = (match[2] ?? "").replace(/0+$/, "").padEnd(2, "0");
  return `${match[1]}.${decimals}`;
}

export function formatMoney(amount: string, asset: string): string {
  const code = assetCode(asset);
  const tidy = tidyAmount(amount);
  if (!FIAT.has(code) || !/^-?\d+\.\d+$/.test(tidy)) return `${tidy} ${code}`.trim();
  const format = new Intl.NumberFormat("en", {
    style: "currency",
    currency: code,
    maximumFractionDigits: 20,
  });
  // Given a string, `format` keeps every digit. This TypeScript lib only types numbers.
  return format.format(tidy as unknown as number);
}

/** "BRL" → "Brazilian Real"; undefined for a token or an unknown code. */
export function currencyName(asset: string): string | undefined {
  const code = assetCode(asset);
  return FIAT.has(code) ? NAMES.of(code) : undefined;
}

const DATE = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });
const TIME = new Intl.DateTimeFormat("en-GB", { timeStyle: "short", timeZone: "UTC" });

/** "24 December 2026 at 21:49 UTC" */
export function formatWhen(iso: string): string {
  const at = new Date(iso);
  return `${DATE.format(at)} at ${TIME.format(at)} UTC`;
}
