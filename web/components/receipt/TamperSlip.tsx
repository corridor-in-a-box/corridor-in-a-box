"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ReceiptSlip, type Seal } from "@/components/receipt/ReceiptSlip";
import { ReceiptStage } from "@/components/receipt/ReceiptStage";
import { formatReceiptFigure, type ReceiptPageData } from "@/lib/receipts";
import { changedDigit, isSigned, splitAtPayout, type DemoReceipt } from "@/lib/receipt-demo";

type Verdict = "unchecked" | "checking" | "genuine" | "refused" | "error";

const SEALS: Partial<Record<Verdict, Seal>> = {
  checking: { tone: "plain", text: "Checking…" },
  genuine: { tone: "good", text: "Genuine" },
  refused: { tone: "bad", text: "Not genuine" },
  error: { tone: "plain", text: "Not checked" },
};

/** The demonstration receipt. A reader can change the amount and watch the seal break. */
export function TamperSlip({
  receipt,
  signed,
  contractId,
  children,
}: {
  receipt: ReceiptPageData;
  signed: DemoReceipt;
  contractId: string;
  children?: React.ReactNode;
}) {
  const [altered, setAltered] = useState(false);
  const [verdict, setVerdict] = useState<Verdict>("unchecked");
  const slip = useRef<HTMLDivElement>(null);
  const { before, digit, after } = splitAtPayout(signed.body);
  const fake = changedDigit(digit);
  const real = formatReceiptFigure(receipt.delivered);
  const forged = receipt.delivered
    ? formatReceiptFigure({ ...receipt.delivered, amount: fake + receipt.delivered.amount.slice(1) })
    : real;

  async function check(change: boolean) {
    setAltered(change);
    setVerdict("checking");
    // On a phone the slip is above the buttons, off screen.
    slip.current?.scrollIntoView({ block: "nearest" });
    try {
      // The key comes from the contract, not from this site.
      const { sorobanSource } = await import("@/lib/verify-receipt");
      const key = await sorobanSource(contractId).boundKey(signed.anchorDomain);
      if (!key) throw new Error("the contract holds no key for this payout company");
      const body = before + (change ? fake : digit) + after;
      setVerdict((await isSigned(signed, body, key)) ? "genuine" : "refused");
    } catch {
      setVerdict("error");
    }
  }

  return (
    <ReceiptStage
      slip={
        <>
          <div ref={slip} aria-hidden className="absolute top-0 h-72 w-px" />
          <ReceiptSlip
            receipt={receipt}
            altered={altered ? forged : undefined}
            seal={SEALS[verdict]}
          />
        </>
      }
    >
      <section aria-labelledby="tamper-heading" className="no-print">
        <h2 id="tamper-heading" className="text-xl font-semibold tracking-tight">
          Try to change it
        </h2>
        <p className="mt-2 max-w-[60ch] text-secondary-text">
          Edit the amount, as a dishonest company might. Your browser then checks the receipt
          against the payout company&apos;s key, which it reads from Stellar.
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button onClick={() => check(true)} disabled={verdict === "checking"}>
            Change {real} to {forged}
          </Button>
          <Button
            variant="secondary"
            onClick={() => check(false)}
            disabled={verdict === "checking"}
          >
            {altered ? "Put it back" : "Check the original"}
          </Button>
        </div>
        <p aria-live="polite" className="mt-4 min-h-6 font-medium">
          {verdict === "genuine" ? "Genuine. This is exactly what was signed." : null}
          {verdict === "refused" ? "Caught. The payout company never signed this amount." : null}
          {verdict === "error" ? "Stellar did not answer, so nothing was checked. Try again." : null}
        </p>
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-secondary-text">
            See the exact text that was signed
          </summary>
          <p className="mt-3 break-all rounded-lg border border-border bg-bg-subtle p-3 font-mono text-xs leading-relaxed">
            {before}
            <mark
              className={
                altered
                  ? "rounded bg-red-700 px-1 font-semibold text-white"
                  : "rounded bg-green-800 px-1 font-semibold text-white"
              }
            >
              {altered ? fake : digit}
            </mark>
            {after}
          </p>
        </details>
      </section>
      {children}
    </ReceiptStage>
  );
}
