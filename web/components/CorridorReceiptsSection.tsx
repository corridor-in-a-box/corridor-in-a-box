import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { ProvenanceBadge } from "@/components/ProvenanceBadge";
import type { CorridorReceiptItem } from "@/lib/corridor-receipts";

export function CorridorReceiptsSection({
  corridorId,
  receipts,
}: {
  corridorId: string;
  receipts: readonly CorridorReceiptItem[];
}) {
  return (
    <section aria-labelledby="corridor-receipts-heading" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 id="corridor-receipts-heading" className="text-lg font-semibold">
          Receipts
        </h2>
        <span className="text-xs text-secondary-text">
          {receipts.length === 1 ? "1 receipt" : `${receipts.length} receipts`}
        </span>
      </div>

      {receipts.length === 0 ? (
        <Card className="p-5">
          <p className="text-sm font-medium text-primary-text">No receipts published yet</p>
          <p className="mt-1 text-xs text-secondary-text">
            No signed transfer receipts have been published for {corridorId} yet.
          </p>
        </Card>
      ) : (
        <ul className="flex flex-col gap-2">
          {receipts.map((receipt) => (
            <li key={receipt.hash}>
              <Card className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {/* The visible text is a truncated hash; the name says what it opens. */}
                  <Link
                    href={`/receipts/${receipt.hash}`}
                    aria-label={`Receipt ${receipt.hash.slice(0, 12)}, ${receipt.status}`}
                    className="font-mono text-sm font-medium text-primary-text hover:underline"
                  >
                    {receipt.hash.slice(0, 12)}
                    <span aria-hidden>…</span>
                  </Link>
                  <div className="flex flex-wrap items-center gap-2">
                    <ProvenanceBadge provenance={receipt.provenance} />
                    <Badge variant={receipt.status === "completed" ? "success" : "default"}>
                      {receipt.status}
                    </Badge>
                    <time dateTime={receipt.recordedAt} className="text-xs text-secondary-text">
                      {receipt.recordedAt}
                    </time>
                  </div>
                </div>
                {receipt.deliveredSummary ? (
                  <p className="mt-1 font-mono text-xs text-secondary-text">
                    Delivered: {receipt.deliveredSummary}
                  </p>
                ) : null}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
