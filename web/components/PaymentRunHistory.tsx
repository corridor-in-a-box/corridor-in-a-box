"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { TestnetBanner } from "@/components/send/TestnetBanner";
import {
  advance,
  filterPaymentRuns,
  outcomeOf,
  paymentStateBadgeVariant,
  timelineSteps,
  type PaymentRunFilter,
  type PaymentRunSummary,
} from "@/lib/payment-timeline";

const FILTERS: readonly PaymentRunFilter[] = ["all", "completed", "held", "failed"];

export function PaymentRunHistory({ runs }: { runs: readonly PaymentRunSummary[] }) {
  const [filter, setFilter] = useState<PaymentRunFilter>("all");
  const visible = filterPaymentRuns(runs, filter);
  const hasTestnet = runs.some((r) => r.network === "testnet");

  return (
    <section className="flex flex-col gap-4" aria-label="Payment run history">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold tracking-tight">Recent runs</h2>
        <fieldset className="flex flex-wrap gap-2">
          <legend className="sr-only">Filter runs by status</legend>
          {FILTERS.map((f) => {
            const active = filter === f;
            return (
              <button
                key={f}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(f)}
                className={`rounded-full border px-3 py-1 text-xs font-medium capitalize transition-colors ${
                  active
                    ? "border-accent bg-accent text-white"
                    : "border-border bg-bg-subtle text-secondary-text hover:text-primary-text"
                }`}
              >
                {f}
              </button>
            );
          })}
        </fieldset>
      </div>

      {hasTestnet && <TestnetBanner />}

      {visible.length === 0 ? (
        <Card className="text-sm text-secondary-text">
          {runs.length === 0 ? (
            "No payment runs recorded yet in this session."
          ) : (
            <>
              No payment runs match the{" "}
              <span className="font-medium text-primary-text">{filter}</span> filter.
            </>
          )}
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {visible.map((run) => {
            const progress = advance(0, { state: run.state, stellarTxHash: run.stellarTxHash });
            const steps = timelineSteps(progress, run.state);
            const outcome = outcomeOf(run.state);
            return (
              <Card key={run.id} className="p-0">
                <details className="group">
                  <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="font-mono text-sm font-medium">{run.id}</span>
                      <Badge variant={paymentStateBadgeVariant(run.state)}>{outcome}</Badge>
                      <Badge variant={run.network === "testnet" ? "info" : "default"}>
                        {run.network === "testnet" ? "live testnet" : "mock"}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-3 text-xs text-secondary-text">
                      <span className="font-mono">{run.corridorId}</span>
                      {run.amount && <span className="tabular-nums">{run.amount}</span>}
                    </div>
                  </summary>
                  <div className="border-t border-border px-4 py-3">
                    <ol className="flex flex-wrap gap-2 text-xs">
                      {steps.map((s) => (
                        <li
                          key={s.step}
                          className="rounded-md border border-border bg-bg-subtle px-2.5 py-1"
                        >
                          <span className="font-medium capitalize">{s.step}</span>:{" "}
                          <span className="text-secondary-text">{s.status}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                </details>
              </Card>
            );
          })}
        </div>
      )}
    </section>
  );
}
