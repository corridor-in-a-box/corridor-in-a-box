import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CorridorReceiptsSection } from "@/components/CorridorReceiptsSection";
import { LanesReceiptsTable } from "@/components/LanesReceiptsTable";
import { ReceiptDetail } from "@/components/ReceiptDetail";
import {
  ReceiptEmptyState,
  ReceiptErrorState,
  ReceiptLoadingState,
} from "@/components/ReceiptStates";
import type { CorridorReceiptItem } from "@/lib/corridor-receipts";
import type { LaneReceiptRow } from "@/lib/lanes-receipts-overview";
import type { ReceiptPageData } from "@/lib/receipts";

// Every receipt view with data in it, for web/e2e/accessibility.spec.ts only
// (#947). /receipts/[hash] shows only what testnet holds, which a check must not
// depend on, and the corridor list, lanes overview and loading/error states are not yet
// mounted on a page, so axe could not otherwise judge them.
//
// The figures are labelled fixtures. Nothing here is served unless the server
// was started with RECEIPTS_A11Y_FIXTURE=1 (web/playwright.config.ts does
// that); any other server answers 404, so a deployment never shows it.

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Receipts (accessibility fixture) — corridor-in-a-box",
  robots: { index: false, follow: false },
};

const HASH = "3f".repeat(32);

const RECEIPT: ReceiptPageData = {
  hash: HASH,
  anchorDomain: "anchor.example.com",
  status: "completed",
  provenance: "anchor-signed",
  sent: { amount: "20.00", asset: "USDC" },
  fee: { amount: "0.20", asset: "USDC" },
  promised: { amount: "100.00", asset: "BRL" },
  delivered: { amount: "99.40", asset: "BRL" },
  fair: null,
  cost: { fair: "101.00", fee: "1.00%", margin: "1.58%", total: "2.58%" },
  signedAt: "2026-12-20T10:00:00.000Z",
  isFixture: true,
};

const CORRIDOR_RECEIPTS: CorridorReceiptItem[] = [
  {
    hash: HASH,
    anchorDomain: "anchor.example.com",
    status: "completed",
    provenance: "anchor-signed",
    deliveredSummary: "99.40 BRL",
    recordedAt: "2026-12-20T10:00:00Z",
    isFixture: true,
  },
  {
    hash: "a1".repeat(32),
    anchorDomain: "anchor.example.com",
    status: "pending",
    provenance: "unsigned",
    deliveredSummary: null,
    recordedAt: "2026-12-21T09:30:00Z",
    isFixture: true,
  },
];

const LANES: LaneReceiptRow[] = [
  { id: "us-br", label: "USDC → BRL", realReceiptCount: 2, hasReceipts: true },
  { id: "ng-cn", label: "NGN → CNY", realReceiptCount: 0, hasReceipts: false },
];

export default function ReceiptsA11yFixturePage() {
  if (process.env.RECEIPTS_A11Y_FIXTURE !== "1") notFound();
  return (
    <div className="flex flex-col gap-10">
      <ReceiptDetail hash={HASH} validHash receipt={RECEIPT} />

      <CorridorReceiptsSection corridorId="us-br" receipts={CORRIDOR_RECEIPTS} />

      <section aria-labelledby="lanes-heading" className="flex flex-col gap-3">
        <h2 id="lanes-heading" className="text-lg font-semibold">
          Lanes with receipts
        </h2>
        <LanesReceiptsTable rows={LANES} />
      </section>

      <section aria-labelledby="states-heading" className="flex flex-col gap-3">
        <h2 id="states-heading" className="text-lg font-semibold">
          Receipt states
        </h2>
        <ReceiptLoadingState view="corridor-list" />
        <ReceiptEmptyState view="overview" />
        <ReceiptErrorState view="detail" />
      </section>
    </div>
  );
}
