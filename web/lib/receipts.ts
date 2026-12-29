// Pure view-model helpers for /receipts/[hash].
// No simulated or invented amounts: missing values stay null and render as "Not recorded".

import { fairRateCaveat } from "../../packages/receipts/src/caveat";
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
  /** The Stellar payment the receipt names, as its signer stated it. */
  readonly paymentTxHash?: string | null;
  /** Signed by a stand-in this project ran, not by a real payout company. */
  readonly isDemonstration?: boolean;
  /** True only for labelled test/example fixtures, never for real contract data. */
  readonly isFixture: boolean;
}

export interface ReceiptCardEntry {
  readonly key: "promised" | "delivered" | "fair";
  readonly heading: string;
  readonly value: string;
  readonly detail: string;
}

export function isReceiptHash(value: string): boolean {
  return /^[0-9a-f]{64}$/i.test(value);
}

export function formatReceiptFigure(figure: ReceiptFigure | null): string {
  if (!figure) return "Not recorded";
  return `${figure.amount} ${figure.asset}`.trim();
}

export function buildThreeNumbers(data: ReceiptPageData): readonly ReceiptCardEntry[] {
  const fairDetail = data.fair?.note ?? "Public reference rate at the time of transfer.";
  const caveat = data.fair ? fairRateCaveat(data.fair.asset) : undefined;
  return [
    {
      key: "promised",
      heading: "Promised",
      value: formatReceiptFigure(data.promised),
      detail: data.promised
        ? (data.promised.note ?? "Quoted amount before the transfer started.")
        : "No quote is stored with this receipt.",
    },
    {
      key: "delivered",
      heading: "Delivered",
      value: formatReceiptFigure(data.delivered),
      detail: data.delivered?.note ?? "Amount the anchor reported paying out.",
    },
    {
      key: "fair",
      heading: "Fair rate",
      value: formatReceiptFigure(data.fair),
      detail: caveat ? `${fairDetail} ${caveat}` : fairDetail,
    },
  ];
}
