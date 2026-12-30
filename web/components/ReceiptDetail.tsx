import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { ReceiptSlip } from "@/components/receipt/ReceiptSlip";
import { ReceiptStage } from "@/components/receipt/ReceiptStage";
import { ReceiptEmptyState, ReceiptErrorState } from "@/components/ReceiptStates";
import { getProvenanceMeta } from "@/lib/receipt-provenance";
import type { ReceiptPageData } from "@/lib/receipts";

/** The heading every receipt page starts with. */
export function ReceiptHeader({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="no-print">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-sm text-secondary-text hover:underline"
      >
        <ArrowLeft size={14} aria-hidden /> All corridors
      </Link>
      <h1 className="mt-4 text-balance text-3xl font-bold tracking-tight">{title}</h1>
      {children}
    </div>
  );
}

/** How much a reader can rely on this kind of receipt. */
export function ReceiptTrust({ receipt }: { receipt: ReceiptPageData }) {
  return (
    <section aria-labelledby="trust-heading">
      <h2 id="trust-heading" className="text-xl font-semibold tracking-tight">
        What this proves
      </h2>
      <p className="mt-2 max-w-[60ch] text-secondary-text">
        {receipt.isDemonstration
          ? "A stand-in payout company that this project ran signed it. No real company did, and nobody was paid."
          : getProvenanceMeta(receipt.provenance).explanation}{" "}
        A receipt shows what the payout company said, not that the money reached the recipient.
      </p>
    </section>
  );
}

/**
 * The body of /receipts/[hash]: the slip, or why there is none. Shared with the
 * accessibility fixture page so axe and the keyboard checks judge exactly what a
 * real receipt renders.
 */
export function ReceiptDetail({
  hash,
  validHash,
  receipt,
  unavailable = false,
  children,
}: {
  hash: string;
  validHash: boolean;
  receipt: ReceiptPageData | null;
  /** The network could not be read, so whether the receipt exists is unknown. */
  unavailable?: boolean;
  /** Shown beside the slip. */
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-8">
      <ReceiptHeader title="Transfer receipt">
        {receipt ? null : (
          <p className="mt-1 break-all font-mono text-xs text-secondary-text">
            <span className="sr-only">Receipt ID: </span>
            {hash}
          </p>
        )}
      </ReceiptHeader>

      {!validHash ? (
        <Card className="p-6" role="alert">
          <h2 className="text-base font-semibold">Invalid receipt ID</h2>
          <p className="mt-1 text-sm text-secondary-text">
            A receipt ID must be a 64-character hexadecimal hash.
          </p>
        </Card>
      ) : unavailable ? (
        <ReceiptErrorState
          view="detail"
          message="Stellar testnet did not answer, so this receipt could not be read. Reload to try again."
        />
      ) : !receipt ? (
        <ReceiptEmptyState
          view="detail"
          message="No published receipt on testnet matches this hash yet. Only real contract records are shown here."
        />
      ) : (
        <ReceiptStage slip={<ReceiptSlip receipt={receipt} />}>
          <ReceiptTrust receipt={receipt} />
          {children}
        </ReceiptStage>
      )}
    </div>
  );
}
