export interface LaneDescriptor {
  readonly id: string;
  readonly label: string;
  readonly anchorDomain?: string;
}

export interface RealReceiptReference {
  readonly hash: string;
  readonly anchorDomain: string;
  readonly isFixture: boolean;
}

export interface LaneReceiptRow {
  readonly id: string;
  readonly label: string;
  readonly realReceiptCount: number;
  readonly hasReceipts: boolean;
}

/**
 * Counts only real (non-fixture) receipts per lane. Lanes with at least one
 * real receipt are marked `hasReceipts: true`; all others stay `false`.
 */
export function summarizeLaneReceipts(
  lanes: readonly LaneDescriptor[],
  receipts: readonly RealReceiptReference[],
): readonly LaneReceiptRow[] {
  const counts = new Map<string, number>();
  for (const r of receipts) {
    if (r.isFixture) continue;
    const key = r.anchorDomain.trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return lanes.map((lane) => {
    const key = lane.anchorDomain?.trim().toLowerCase();
    const realReceiptCount = key ? (counts.get(key) ?? 0) : 0;
    return {
      id: lane.id,
      label: lane.label,
      realReceiptCount,
      hasReceipts: realReceiptCount > 0,
    };
  });
}
