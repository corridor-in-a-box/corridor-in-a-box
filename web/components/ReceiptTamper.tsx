"use client";

import { useState } from "react";
import { CircleCheck, CircleX } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { changedDigit, isSigned, splitAtPayout, type DemoReceipt } from "@/lib/receipt-demo";

type Outcome = { state: "signed" | "refused" } | { state: "error"; message: string };

/** Lets a reader change one digit of the signed text and check it again. */
export function ReceiptTamper({
  receipt,
  contractId,
}: {
  receipt: DemoReceipt;
  contractId: string;
}) {
  const [altered, setAltered] = useState(false);
  const [checking, setChecking] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const { before, digit, after } = splitAtPayout(receipt.body);
  const shown = altered ? changedDigit(digit) : digit;

  async function check(change: boolean) {
    setAltered(change);
    setChecking(true);
    setOutcome(null);
    try {
      // The key comes from the contract, not from this site.
      const { sorobanSource } = await import("@/lib/verify-receipt");
      const key = await sorobanSource(contractId).boundKey(receipt.anchorDomain);
      if (!key) throw new Error("the contract holds no key for this payout company");
      const body = before + (change ? changedDigit(digit) : digit) + after;
      setOutcome({ state: (await isSigned(receipt, body, key)) ? "signed" : "refused" });
    } catch (e) {
      setOutcome({ state: "error", message: e instanceof Error ? e.message : String(e) });
    }
    setChecking(false);
  }

  return (
    <Card className="flex flex-col gap-4">
      <div>
        <h2 id="tamper-heading" className="text-base font-semibold">
          Try to change it
        </h2>
        <p className="mt-1 max-w-[65ch] text-sm text-secondary-text">
          This is the exact text the payout company signed. Your browser reads its key from the
          contract and checks the signature.
        </p>
      </div>
      <p className="break-all rounded-lg border border-border bg-bg-subtle p-3 font-mono text-xs leading-relaxed">
        {before}
        <mark
          className={
            altered
              ? "rounded bg-red-600 px-1 text-sm font-semibold text-white"
              : "rounded bg-green-700 px-1 text-sm font-semibold text-white"
          }
        >
          {shown}
        </mark>
        {after}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => check(false)} variant="secondary" disabled={checking}>
          Check the original
        </Button>
        <Button onClick={() => check(true)} disabled={checking}>
          Change one digit
        </Button>
      </div>
      <p aria-live="polite" className="flex min-h-5 items-start gap-2 text-sm">
        {checking ? <span className="text-secondary-text">Checking…</span> : null}
        {outcome?.state === "signed" ? (
          <>
            <CircleCheck
              size={16}
              aria-hidden
              className="mt-0.5 shrink-0 text-green-700 dark:text-green-400"
            />
            Signed by the payout company. Nothing was changed.
          </>
        ) : null}
        {outcome?.state === "refused" ? (
          <>
            <CircleX
              size={16}
              aria-hidden
              className="mt-0.5 shrink-0 text-red-700 dark:text-red-400"
            />
            Refused. The payout company never signed this amount.
          </>
        ) : null}
        {outcome?.state === "error" ? (
          <span className="text-secondary-text">Could not check: {outcome.message}</span>
        ) : null}
      </p>
    </Card>
  );
}
