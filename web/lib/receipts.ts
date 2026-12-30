// Pure view-model helpers for /receipts/[hash].
// No simulated or invented amounts: missing values stay null and render as "Not recorded".

import { fairRateCaveat } from "../../packages/receipts/src/caveat";
import { formatMoney } from "./money-text";
import type { TransferCost } from "./receipt-cost";
import type { ReceiptProvenance } from "./receipt-provenance";

export interface ReceiptFigure {
  readonly amount: string;
  readonly asset: string;
  readonly note?: string;
}

export interface ReceiptPageData {
  readonly hash: string;
  readonly anchorDomain: string;
  readonly status: string;
  /** How strong the receipt is. Required, so no view can leave it out. */
  readonly provenance: ReceiptProvenance;
  readonly promised: ReceiptFigure | null;
  readonly delivered: ReceiptFigure | null;
  readonly fair: ReceiptFigure | null;
  /** From the signed text, when the page has it: the contract stores no currencies. */
  readonly sent?: ReceiptFigure | null;
  readonly fee?: ReceiptFigure | null;
  /** Against the public rate. Null when a fair comparison is not possible. */
  readonly cost?: TransferCost | null;
  /** When the payout company signed, as an ISO date. */
  readonly signedAt?: string | null;
  /** The Stellar payment the receipt names, as its signer stated it. */
  readonly paymentTxHash?: string | null;
  /** Signed by a stand-in this project ran, not by a real payout company. */
  readonly isDemonstration?: boolean;
  /** True only for labelled test/example fixtures, never for real contract data. */
  readonly isFixture: boolean;
}

export function isReceiptHash(value: string): boolean {
  return /^[0-9a-f]{64}$/i.test(value);
}

export function formatReceiptFigure(figure: ReceiptFigure | null): string {
  if (!figure) return "Not recorded";
  return formatMoney(figure.amount, figure.asset);
}

export interface SlipLine {
  readonly key: "sent" | "fee" | "promised" | "fair";
  readonly term: string;
  readonly value: string;
}

export interface SlipCost {
  /** Of every 100.00 sent, how much was paid out at the public rate. */
  readonly per100: string;
  readonly breakdown: string;
}

export interface Slip {
  readonly delivered: string;
  readonly lines: readonly SlipLine[];
  readonly cost: SlipCost | null;
  /** What the figures leave out, in the order a reader would ask. */
  readonly notes: readonly string[];
}

/** "2.21%" as hundredths of a percent. */
const basisPoints = (percent: string): number => Math.round(Number(percent.slice(0, -1)) * 100);

function describeCost({ fee, margin, total }: TransferCost): SlipCost {
  const left = 10_000 - basisPoints(total);
  return {
    per100: `${Math.trunc(left / 100)}.${String(left % 100).padStart(2, "0")}`,
    breakdown: margin.startsWith("-")
      ? `${fee} went on fees. The exchange rate was ${margin.slice(1)} better than the public one.`
      : `${fee} went on fees and ${margin} on the exchange rate.`,
  };
}

/** Everything the paper slip says. Missing values read "Not recorded", never a guess. */
export function buildSlip(data: ReceiptPageData): Slip {
  const lines: SlipLine[] = [];
  if (data.sent) lines.push({ key: "sent", term: "Sent", value: formatReceiptFigure(data.sent) });
  if (data.fee) lines.push({ key: "fee", term: "Fee", value: formatReceiptFigure(data.fee) });
  lines.push({ key: "promised", term: "Promised", value: formatReceiptFigure(data.promised) });
  lines.push(
    data.cost && data.delivered
      ? {
          key: "fair",
          term: "Worth at the public rate",
          value: formatMoney(data.cost.fair, data.delivered.asset),
        }
      : { key: "fair", term: "Public rate", value: formatReceiptFigure(data.fair) },
  );
  const caveat = data.fair ? fairRateCaveat(data.fair.asset.slice(0, 3)) : undefined;
  return {
    delivered: formatReceiptFigure(data.delivered),
    lines,
    cost: data.cost ? describeCost(data.cost) : null,
    notes: [data.promised?.note, data.delivered?.note, caveat].filter((n) => n !== undefined),
  };
}
