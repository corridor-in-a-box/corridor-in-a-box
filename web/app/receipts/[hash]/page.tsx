import type { Metadata } from "next";
import { ReceiptDetail } from "@/components/ReceiptDetail";
import { ReceiptTamper } from "@/components/ReceiptTamper";
import { ReceiptVerifier } from "@/components/ReceiptVerifier";
import deployments from "../../../../contracts/deployments.json";
import demoReceipt from "../../../../examples/receipt-demo/receipt.json";
import { lookUpReceipt, receiptRecordSource, type ReceiptLookup } from "@/lib/chain-receipt";
import { isReceiptHash } from "@/lib/receipts";

const CONTRACT_ID =
  process.env.NEXT_PUBLIC_RECEIPTS_CONTRACT_ID || deployments.testnet.receipts;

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

async function loadTestnetReceipt(hash: string): Promise<ReceiptLookup> {
  // The e2e server must not depend on testnet being up (web/playwright.config.ts).
  if (process.env.RECEIPTS_A11Y_FIXTURE === "1") return { state: "missing" };
  return lookUpReceipt(hash, await receiptRecordSource(CONTRACT_ID));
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
  const found: ReceiptLookup = validHash
    ? await loadTestnetReceipt(hash)
    : { state: "missing" };
  // The signed text of the demonstration receipt ships with the repo, so it can be
  // checked after public RPCs have dropped the transaction that carried it.
  const isDemo = found.state === "found" && hash.toLowerCase() === demoReceipt.id;

  return (
    <div className="flex flex-col gap-8">
      <ReceiptDetail
        hash={hash}
        validHash={validHash}
        receipt={found.state === "found" ? found.receipt : null}
        unavailable={found.state === "unavailable"}
        contractId={CONTRACT_ID}
      />
      {isDemo ? (
        <section aria-labelledby="tamper-heading">
          <ReceiptTamper receipt={demoReceipt} contractId={CONTRACT_ID} />
        </section>
      ) : validHash ? (
        <ReceiptVerifier
          hash={hash}
          contractId={CONTRACT_ID}
          initialTxHash={typeof tx === "string" ? tx : ""}
        />
      ) : null}
    </div>
  );
}
