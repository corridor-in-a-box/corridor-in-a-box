import type { Metadata } from "next";
import { TransactionDetail } from "@/components/receipt/TransactionDetail";
import { ReceiptErrorState } from "@/components/ReceiptStates";
import { Card } from "@/components/ui/Card";
import { lookUpTransaction } from "@/lib/transaction-source";
import { isTxHash } from "@/lib/explorer";
import type { TransactionFacts, TransactionLookup, TransactionNetwork } from "@/lib/transactions";

export const metadata: Metadata = {
  title: "Transaction — corridor-in-a-box",
  description: "What one Stellar transaction did, in plain words.",
};

/** What the e2e checks open. Never served unless RECEIPTS_A11Y_FIXTURE=1. */
const FIXTURE: TransactionFacts = {
  hash: "b2".repeat(32),
  network: "testnet",
  successful: false,
  at: "2026-12-20T10:05:00Z",
  ledger: 1,
  networkFee: "0.0022605",
  account: `G${"A".repeat(55)}`,
  memo: null,
  action: {
    kind: "receipt",
    receiptId: "3f".repeat(32),
    domain: "anchor.example.com",
    signatureMatches: false,
    published: false,
  },
};

async function load(hash: string, network: TransactionNetwork): Promise<TransactionLookup> {
  // The e2e server must not depend on testnet being up (web/playwright.config.ts).
  if (process.env.RECEIPTS_A11Y_FIXTURE === "1") {
    return hash === FIXTURE.hash ? { state: "found", facts: FIXTURE } : { state: "missing" };
  }
  return lookUpTransaction(hash, network);
}

export default async function TransactionPage({
  params,
  searchParams,
}: {
  params: Promise<{ hash: string }>;
  searchParams: Promise<{ network?: string | string[] }>;
}) {
  const { hash } = await params;
  const network = (await searchParams).network === "public" ? "public" : "testnet";
  const found: TransactionLookup = isTxHash(hash)
    ? await load(hash, network)
    : { state: "missing" };

  if (found.state === "found") return <TransactionDetail facts={found.facts} />;
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
      <h1 className="text-3xl font-bold tracking-tight">Transaction</h1>
      {found.state === "unavailable" ? (
        <ReceiptErrorState
          view="detail"
          message="Stellar did not answer, so this transaction could not be read. Reload to try again."
        />
      ) : (
        <Card>
          <h2 className="font-semibold">Transaction not found</h2>
          <p className="mt-1 text-sm text-secondary-text">
            Stellar {network === "testnet" ? "testnet " : ""}has no transaction with this number.
          </p>
          <p className="mt-3 break-all font-mono text-xs text-secondary-text">{hash}</p>
        </Card>
      )}
    </div>
  );
}
