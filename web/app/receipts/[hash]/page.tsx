import Link from "next/link";
import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { buildThreeNumbers, isReceiptHash, type ReceiptPageData } from "@/lib/receipts";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ hash: string }>;
}): Promise<Metadata> {
  const { hash } = await params;
  return {
    title: `Receipt ${hash.slice(0, 10)} — corridor-in-a-box`,
    description: "Plain-language transfer receipt comparing promised, delivered, and reference amounts.",
  };
}

async function loadTestnetReceipt(_hash: string): Promise<ReceiptPageData | null> {
  // Wired to on-chain testnet receipt reads and #909 fair-rate calculation once #909 merges.
  return null;
}

export default async function ReceiptPage({ params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  const validHash = isReceiptHash(hash);
  const receipt = validHash ? await loadTestnetReceipt(hash) : null;

  return (
    <div className="flex flex-col gap-8">
      <div>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm text-secondary-text hover:underline"
        >
          <ArrowLeft size={14} /> All corridors
        </Link>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Transfer receipt</h1>
            <p className="mt-1 break-all font-mono text-xs text-secondary-text">{hash}</p>
          </div>
          {receipt?.isFixture ? <Badge variant="warning">Fixture data</Badge> : null}
        </div>
      </div>

      {!validHash ? (
        <Card className="p-6">
          <h2 className="text-base font-semibold">Invalid receipt ID</h2>
          <p className="mt-1 text-sm text-secondary-text">
            A receipt ID must be a 64-character hexadecimal hash.
          </p>
        </Card>
      ) : !receipt ? (
        <Card className="p-6">
          <h2 className="text-base font-semibold">Receipt not found on testnet</h2>
          <p className="mt-1 text-sm text-secondary-text">
            No published receipt matches this hash yet. Only real contract records are shown here.
          </p>
        </Card>
      ) : (
        <section aria-label="Receipt figures" className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {buildThreeNumbers(receipt).map((entry) => (
            <Card key={entry.key} className="p-5">
              <p className="text-xs font-medium uppercase tracking-wide text-secondary-text">
                {entry.heading}
              </p>
              <p className="mt-2 font-mono text-2xl font-semibold text-primary-text">
                {entry.value}
              </p>
              <p className="mt-2 text-xs text-secondary-text">{entry.detail}</p>
            </Card>
          ))}
        </section>
      )}
    </div>
  );
}
