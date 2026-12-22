import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { ProvenanceBadge } from "@/components/ProvenanceBadge";
import { ReceiptEmptyState } from "@/components/ReceiptStates";
import { getProvenanceMeta } from "@/lib/receipt-provenance";
import { buildThreeNumbers, type ReceiptPageData } from "@/lib/receipts";

/**
 * The body of /receipts/[hash]: heading, receipt ID and the three figures, or
 * why there are none. Shared with the accessibility fixture page so axe and the
 * keyboard checks judge exactly what a real receipt renders.
 */
export function ReceiptDetail({
  hash,
  validHash,
  receipt,
}: {
  hash: string;
  validHash: boolean;
  receipt: ReceiptPageData | null;
}) {
  return (
    <div className="flex flex-col gap-8">
      <div>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm text-secondary-text hover:underline"
        >
          <ArrowLeft size={14} aria-hidden /> All corridors
        </Link>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Transfer receipt</h1>
            <p className="mt-1 break-all font-mono text-xs text-secondary-text">
              <span className="sr-only">Receipt ID: </span>
              {hash}
            </p>
          </div>
          {receipt?.isFixture ? <Badge variant="warning">Fixture data</Badge> : null}
        </div>
      </div>

      {!validHash ? (
        <Card className="p-6" role="alert">
          <h2 className="text-base font-semibold">Invalid receipt ID</h2>
          <p className="mt-1 text-sm text-secondary-text">
            A receipt ID must be a 64-character hexadecimal hash.
          </p>
        </Card>
      ) : !receipt ? (
        <ReceiptEmptyState
          view="detail"
          message="No published receipt on testnet matches this hash yet. Only real contract records are shown here."
        />
      ) : (
        <section aria-labelledby="receipt-figures-heading">
          <h2 id="receipt-figures-heading" className="sr-only">
            Receipt figures
          </h2>
          <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
            <ProvenanceBadge provenance={receipt.provenance} />
            <p className="max-w-[65ch] text-sm text-secondary-text">
              {getProvenanceMeta(receipt.provenance).explanation}
            </p>
          </div>
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {buildThreeNumbers(receipt).map((entry) => (
              <Card key={entry.key} className="p-5">
                <dt className="text-xs font-medium uppercase tracking-wide text-secondary-text">
                  {entry.heading}
                </dt>
                <dd className="mt-2 font-mono text-2xl font-semibold text-primary-text">
                  {entry.value}
                </dd>
                <dd className="mt-2 text-xs text-secondary-text">{entry.detail}</dd>
              </Card>
            ))}
          </dl>
        </section>
      )}
    </div>
  );
}
