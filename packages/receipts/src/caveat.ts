// Currencies where the official mid-market rate is known to differ from the rate
// people can actually get (RFC 0005 §6). The list is a judgement: review it.
export const PARALLEL_MARKET_CURRENCIES: readonly string[] = ["ARS", "NGN", "VES"];

/**
 * The caveat to show with a fair-rate figure in this currency, or `undefined`.
 * It qualifies the reference rate; it never says anyone overcharged.
 */
export function fairRateCaveat(currency: string): string | undefined {
  const code = currency.replace(/^iso4217:/, "").toUpperCase();
  if (!PARALLEL_MARKET_CURRENCIES.includes(code)) return undefined;
  return (
    `${code} has a parallel market: the official reference rate may understate ` +
    "what a recipient could get. This figure alone does not show how an anchor priced the transfer."
  );
}
