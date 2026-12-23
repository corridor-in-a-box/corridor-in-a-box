// The machine-readable receipt history (#951). Schema: docs/receipt-history.md.
import type { Receipt } from "./types";

export const RECEIPT_HISTORY_VERSION = 1;

/**
 * Oldest first, one entry per receipt id and provenance, with a fixed key order.
 * The raw signed body and the signature are never included.
 */
export function buildReceiptHistory(receipts: readonly Receipt[]) {
  const unique = new Map(receipts.map((r) => [`${r.id}:${r.provenance}`, r]));
  const entries = [...unique.values()]
    .sort((a, b) => a.evidence.timestamp - b.evidence.timestamp || a.id.localeCompare(b.id))
    .map((r) => ({
      id: r.id,
      sep: r.sep,
      anchorDomain: r.anchorDomain,
      kind: r.kind,
      status: r.status,
      provenance: r.provenance,
      timestamp: r.evidence.timestamp,
      amountIn: r.amountIn ?? null,
      amountOut: r.amountOut ?? null,
      amountFee: r.amountFee ?? null,
    }));
  return { version: RECEIPT_HISTORY_VERSION, receipts: entries };
}
