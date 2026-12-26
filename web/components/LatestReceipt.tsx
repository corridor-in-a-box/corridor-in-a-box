import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { ProvenanceBadge } from "@/components/ProvenanceBadge";
import { assetCode, type HistoryReceipt } from "@/lib/latest-receipt";

const WHEN = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

/** The newest real testnet receipt (#952), linking to its page. */
export function LatestReceipt({ receipt }: { receipt: HistoryReceipt | undefined }) {
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 id="latest-receipt-heading" className="text-xl font-semibold">
            Latest transfer receipt
          </h2>
          <p className="mt-1 text-sm text-secondary-text">
            Testnet · what the anchor reported for one transfer
          </p>
        </div>
        {receipt && <ProvenanceBadge provenance={receipt.provenance} />}
      </div>

      {!receipt ? (
        <p className="text-sm text-secondary-text">
          No real payout company has signed a receipt yet.{" "}
          <Link href="/receipts/demo" className="font-medium text-blue-600 hover:underline">
            See the demonstration
          </Link>
        </p>
      ) : (
        <>
          <dl className="flex flex-col gap-2 border-t border-border pt-3 text-sm sm:flex-row sm:gap-8">
            <Fact term="Anchor">{receipt.anchorDomain}</Fact>
            <Fact term="Status">{receipt.status}</Fact>
            <Fact term="Delivered">
              {receipt.amountOut
                ? `${receipt.amountOut.amount} ${assetCode(receipt.amountOut.asset)}`
                : "Not recorded"}
            </Fact>
            <Fact term="Date">
              <time dateTime={new Date(receipt.timestamp * 1000).toISOString()}>
                {WHEN.format(new Date(receipt.timestamp * 1000))} UTC
              </time>
            </Fact>
          </dl>
          <Link
            href={`/receipts/${receipt.id}`}
            className="inline-flex items-center gap-1 self-start rounded text-sm text-blue-600 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40"
          >
            View receipt{" "}
            <span className="font-mono">
              {receipt.id.slice(0, 8)}…{receipt.id.slice(-8)}
            </span>
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </>
      )}
    </Card>
  );
}

function Fact({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-secondary-text">{term}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  );
}
