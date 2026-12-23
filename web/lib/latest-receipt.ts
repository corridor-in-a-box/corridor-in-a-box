// The newest testnet receipt (#952), for the home page.
//
// ./generated/testnet-receipts.json has the shape of docs/receipt-history.md, the
// output of buildReceiptHistory. It holds real testnet receipts only and stays
// empty until the nightly receipts run (#950) writes to it, so the site never
// needs a sample receipt to have something to show.

import generated from "./generated/testnet-receipts.json";
import { RECEIPT_PROVENANCE_VALUES, type ReceiptProvenance } from "./receipt-provenance";
import { isReceiptHash } from "./receipts";

export interface HistoryAmount {
  readonly asset: string;
  readonly amount: string;
}

export interface HistoryReceipt {
  readonly id: string;
  readonly anchorDomain: string;
  readonly status: string;
  readonly provenance: ReceiptProvenance;
  /** Unix seconds. */
  readonly timestamp: number;
  readonly amountOut: HistoryAmount | null;
}

const HISTORY_VERSION = 1;

function isUsable(receipt: HistoryReceipt): boolean {
  return (
    isReceiptHash(receipt.id) &&
    Number.isSafeInteger(receipt.timestamp) &&
    receipt.timestamp > 0 &&
    RECEIPT_PROVENANCE_VALUES.includes(receipt.provenance)
  );
}

/**
 * The newest receipt, or undefined when there is none to show. An entry the
 * receipt page could not open is skipped rather than linked to.
 */
export function latestTestnetReceipt(
  history: { version: number; receipts: readonly unknown[] } = generated,
): HistoryReceipt | undefined {
  if (history.version !== HISTORY_VERSION) return undefined;
  return (history.receipts as readonly HistoryReceipt[])
    .filter(isUsable)
    .reduce<HistoryReceipt | undefined>(
      (latest, receipt) => (latest && latest.timestamp > receipt.timestamp ? latest : receipt),
      undefined,
    );
}

/** "stellar:USDC:G…" and "iso4217:BRL" → the code a person would recognise. */
export function assetCode(asset: string): string {
  const [scheme, code] = asset.split(":");
  return code && (scheme === "stellar" || scheme === "iso4217") ? code : asset;
}
