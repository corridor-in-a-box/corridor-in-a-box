import type { ReceiptProvenance } from "./receipt-provenance";

export interface CorridorReceiptItem {
  readonly hash: string;
  readonly anchorDomain: string;
  readonly status: string;
  readonly provenance: ReceiptProvenance;
  readonly deliveredSummary: string | null;
  readonly recordedAt: string;
  readonly isFixture: boolean;
}

/**
 * Returns real (non-fixture) receipts matching `anchorDomain`, sorted newest first.
 */
export function receiptsForCorridor(
  receipts: readonly CorridorReceiptItem[],
  anchorDomain: string | undefined,
): readonly CorridorReceiptItem[] {
  if (!anchorDomain) return [];
  const normalized = anchorDomain.trim().toLowerCase();
  return receipts
    .filter((r) => !r.isFixture && r.anchorDomain.trim().toLowerCase() === normalized)
    .sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt));
}
