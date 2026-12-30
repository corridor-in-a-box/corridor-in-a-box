import type { Metadata } from "next";
import { ReceiptDetail, ReceiptHeader, ReceiptTrust } from "@/components/ReceiptDetail";
import { TamperSlip } from "@/components/receipt/TamperSlip";
import { TransactionSteps } from "@/components/receipt/TransactionSteps";
import { ReceiptVerifier } from "@/components/ReceiptVerifier";
import demoReceipt from "../../../../examples/receipt-demo/receipt.json";
import { lookUpReceipt, receiptRecordSource, type ReceiptLookup } from "@/lib/chain-receipt";
import { DEMO_PROMISE, DEMO_STEPS } from "@/lib/demo-steps";
import { isTxHash } from "@/lib/explorer";
import { isReceiptHash } from "@/lib/receipts";
import { RECEIPTS_CONTRACT_ID as CONTRACT_ID } from "@/lib/transaction-source";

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
  // The signed text of the demonstration receipt ships with the repo. It is used only for
  // the receipt it hashes to, and names the currencies the contract does not store.
  return lookUpReceipt(hash, await receiptRecordSource(CONTRACT_ID), demoReceipt.body);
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
  const receipt = found.state === "found" ? found.receipt : null;

  // The demonstration receipt can be re-checked after public RPCs have dropped the
  // transaction that carried it, because its signed text is in the repo.
  if (receipt && receipt.hash === demoReceipt.id) {
    return (
      <div className="flex flex-col gap-8">
        <ReceiptHeader title="Transfer receipt" />
        <TamperSlip
          receipt={{ ...receipt, promised: DEMO_PROMISE }}
          signed={demoReceipt}
          contractId={CONTRACT_ID}
        >
          <ReceiptTrust receipt={receipt} />
          <TransactionSteps steps={DEMO_STEPS} />
        </TamperSlip>
      </div>
    );
  }

  const verifier = validHash ? (
    <ReceiptVerifier
      hash={hash}
      contractId={CONTRACT_ID}
      initialTxHash={typeof tx === "string" ? tx : ""}
    />
  ) : null;
  const payment = receipt?.paymentTxHash;
  return (
    <div className="flex flex-col gap-8">
      <ReceiptDetail
        hash={hash}
        validHash={validHash}
        receipt={receipt}
        unavailable={found.state === "unavailable"}
      >
        {payment && isTxHash(payment) ? (
          <TransactionSteps
            steps={[
              {
                hash: payment,
                title: "The payment this receipt is for",
                result: "As named by the payout company",
                ok: true,
              },
            ]}
          />
        ) : null}
        {verifier}
      </ReceiptDetail>
      {receipt ? null : verifier}
    </div>
  );
}
