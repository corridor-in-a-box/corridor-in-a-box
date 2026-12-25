import type { Metadata } from "next";
import { ReceiptDetail } from "@/components/ReceiptDetail";
import { ReceiptVerifier } from "@/components/ReceiptVerifier";
import deployments from "../../../../contracts/deployments.json";
import { isReceiptHash, type ReceiptPageData } from "@/lib/receipts";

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

export default async function ReceiptPage({
  params,
  searchParams,
}: {
  params: Promise<{ hash: string }>;
  searchParams: Promise<{ tx?: string | string[] }>;
}) {
  const { hash } = await params;
  const { tx } = await searchParams;
  const validHash = isReceiptHash(hash);
  const receipt = validHash ? await loadTestnetReceipt(hash) : null;

  return (
    <div className="flex flex-col gap-8">
      <ReceiptDetail hash={hash} validHash={validHash} receipt={receipt} />
      {validHash ? (
        <ReceiptVerifier
          hash={hash}
          contractId={process.env.NEXT_PUBLIC_RECEIPTS_CONTRACT_ID || deployments.testnet.receipts}
          initialTxHash={typeof tx === "string" ? tx : ""}
        />
      ) : null}
    </div>
  );
}
