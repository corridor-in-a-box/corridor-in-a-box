// Where the engine hands the receipts it collects (RFC 0005). The engine never
// decides how receipts are kept: a database table, an object store, or the
// on-chain receipts contract are all a `ReceiptSink` behind this port, injected
// on `EngineDeps.receipts` the same way `Metrics` is.

import type { Receipt } from "@corridor/receipts";

/**
 * Receives each receipt the engine collects for a run. Implementations must
 * store receipts append-only and keep `receipt.evidence.rawBody` byte for byte:
 * the signature covers those exact bytes, so a re-serialised body no longer
 * verifies.
 */
export interface ReceiptSink {
  record(receipt: Receipt): Promise<void> | void;
}

/** Discards everything. The default when `EngineDeps.receipts` is omitted. */
export const noopReceiptSink: ReceiptSink = { record() {} };

/** Keeps receipts in memory, in the order recorded. For tests and examples. */
export class InMemoryReceiptSink implements ReceiptSink {
  readonly receipts: Receipt[] = [];
  record(receipt: Receipt): void {
    this.receipts.push(receipt);
  }
}
