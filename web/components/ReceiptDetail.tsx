import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { ProvenanceBadge } from "@/components/ProvenanceBadge";
import { ReceiptEmptyState, ReceiptErrorState } from "@/components/ReceiptStates";
import { buildReceiptExplorerLinks } from "@/lib/receipt-explorer";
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
  unavailable = false,
  contractId = null,
}: {
  hash: string;
  validHash: boolean;
  receipt: ReceiptPageData | null;
  /** The network could not be read, so whether the receipt exists is unknown. */
  unavailable?: boolean;
  contractId?: string | null;
}) {
  const links = receipt
    ? buildReceiptExplorerLinks({
        network: "testnet",
        paymentTxHash: receipt.paymentTxHash,
        receiptsContractId: contractId,
      })
    : [];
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
          {receipt?.isDemonstration ? (
            <Badge variant="warning">Demonstration, testnet</Badge>
          ) : null}
        </div>
      </div>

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
        <section aria-labelledby="receipt-figures-heading">
          <h2 id="receipt-figures-heading" className="sr-only">
            Receipt figures
          </h2>
          <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
            <ProvenanceBadge provenance={receipt.provenance} />
            <p className="max-w-[65ch] text-sm text-secondary-text">
              {receipt.isDemonstration
                ? "Signed by a stand-in payout company this project ran. No real company signed it, and nobody was paid."
                : getProvenanceMeta(receipt.provenance).explanation}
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
          <p className="mt-4 text-sm text-secondary-text">
            Signed as <strong className="text-primary-text">{receipt.anchorDomain}</strong>, status{" "}
            <strong className="text-primary-text">{receipt.status}</strong>.
          </p>
          {links.length > 0 ? (
            <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-sm">
              {links.map((link) => (
                <li key={link.kind}>
                  <a
                    href={link.href}
                    target="_blank"
                    rel="noreferrer"
                    className="text-blue-600 hover:underline"
                  >
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      )}
    </div>
  );
}
