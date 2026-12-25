// What the recipient got against the public exchange rate, in whole numbers only.
// The method is docs/receipts-fair-rate.md: fee plus exchange rate margin.

import { STROOP_SCALE, toScaled } from "@corridor/types";

const UNIT = 10n ** BigInt(STROOP_SCALE);

const scaled = (amount: string): bigint => {
  const s = toScaled(amount);
  if (!s.ok) throw new Error(`not an amount: ${amount}`);
  return s.value;
};

/** `n` in cents, cut, as a decimal string. */
const cents = (n: bigint): string => {
  const c = n / (UNIT / 100n);
  return `${c / 100n}.${String(c % 100n).padStart(2, "0")}`;
};

/** A share as a percentage with two decimals. */
const percent = (part: bigint, whole: bigint): string => {
  const bps = (part * 10_000n) / whole;
  const abs = bps < 0n ? -bps : bps;
  return `${bps < 0n ? "-" : ""}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}%`;
};

export interface Figures {
  /** What the amount sent, after the fee, is worth at the reference rate. */
  readonly fair: string;
  readonly fee: string;
  readonly margin: string;
  readonly total: string;
}

/**
 * `price` is US dollars per unit of the payout currency, scaled by
 * `10^decimals`, as the oracle reports it. One USDC is taken as one dollar.
 */
export function figures(
  sent: string,
  fee: string,
  delivered: string,
  price: bigint,
  decimals: number,
): Figures {
  const [amount, charged, got] = [scaled(sent), scaled(fee), scaled(delivered)];
  const fair = ((amount - charged) * 10n ** BigInt(decimals)) / price;
  const feeShare = (charged * 10n ** 12n) / amount;
  const marginShare = ((fair - got) * 10n ** 12n) / fair;
  return {
    fair: cents(fair),
    fee: percent(feeShare, 10n ** 12n),
    margin: percent(marginShare, 10n ** 12n),
    total: percent(feeShare + marginShare, 10n ** 12n),
  };
}
