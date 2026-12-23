"use client";

import { useState, type FormEvent } from "react";
import { CircleCheck, CircleX } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import type { VerifyResult } from "@/lib/verify-receipt";

/**
 * Re-verifies a receipt in the reader's browser from public RPC data (#941).
 * The contract keeps no signed bytes, so it needs the submission transaction.
 */
export function ReceiptVerifier({
  hash,
  contractId,
  initialTxHash = "",
}: {
  hash: string;
  contractId: string | null;
  initialTxHash?: string;
}) {
  const [txHash, setTxHash] = useState(initialTxHash);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<VerifyResult | null>(null);
  const valid = /^[0-9a-f]{64}$/i.test(txHash.trim());

  async function verify(event: FormEvent) {
    event.preventDefault();
    if (!contractId || !valid) return;
    setChecking(true);
    setResult(null);
    // Loaded on demand, so reading a receipt does not download the SDK.
    const { sorobanSource, verifyReceipt } = await import("@/lib/verify-receipt");
    setResult(await verifyReceipt(hash, txHash.trim(), contractId, sorobanSource(contractId)));
    setChecking(false);
  }

  return (
    <section aria-labelledby="verify-heading">
      <Card className="flex flex-col gap-4">
        <div>
          <h2 id="verify-heading" className="text-base font-semibold">
            Check it yourself
          </h2>
          <p className="mt-1 max-w-[65ch] text-sm text-secondary-text">
            Your browser reads the submission from a public Stellar testnet server and checks the
            anchor&apos;s signature. You do not have to trust this site.
          </p>
        </div>

        {contractId ? (
          <form onSubmit={verify} className="flex flex-col gap-2">
            <label htmlFor="verify-tx" className="text-sm font-medium">
              Submission transaction hash
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id="verify-tx"
                value={txHash}
                onChange={(e) => {
                  setTxHash(e.target.value);
                  setResult(null);
                }}
                spellCheck={false}
                autoComplete="off"
                aria-describedby="verify-tx-help"
                className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 font-mono text-xs"
              />
              <Button type="submit" disabled={!valid || checking}>
                {checking ? "Checking…" : "Verify signature"}
              </Button>
            </div>
            <p id="verify-tx-help" className="text-xs text-secondary-text">
              64 characters. Public servers only keep recent transactions.
            </p>
          </form>
        ) : (
          <p className="text-sm text-secondary-text">
            This site has no receipts contract configured, so there is nothing to check against.
          </p>
        )}

        <div aria-live="polite" className="flex flex-col gap-2">
          {result ? (
            <>
              <p className="text-sm font-semibold">
                {result.verified ? "Signature verified" : "Not verified"}
              </p>
              <ul className="flex flex-col gap-1.5">
                {result.steps.map((step) => (
                  <li key={step.name} className="flex items-start gap-2 text-sm">
                    {step.ok ? (
                      <CircleCheck
                        size={16}
                        aria-hidden
                        className="mt-0.5 shrink-0 text-green-700 dark:text-green-400"
                      />
                    ) : (
                      <CircleX
                        size={16}
                        aria-hidden
                        className="mt-0.5 shrink-0 text-red-700 dark:text-red-400"
                      />
                    )}
                    <span className="min-w-0 break-words text-secondary-text">
                      <span className="sr-only">{step.ok ? "Passed: " : "Failed: "}</span>
                      {step.detail}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      </Card>
    </section>
  );
}
