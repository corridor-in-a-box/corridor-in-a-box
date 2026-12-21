import type { Metadata } from "next";
import Link from "next/link";
import { AlertCircle, Info, RefreshCw } from "lucide-react";
import { RateHistoryChart } from "@/components/RateHistoryChart";
import { Card } from "@/components/ui/Card";
import {
  fetchRateSummaries,
  latestRateSummaries,
  type RateSummary,
} from "@/lib/rate-summaries";
import { buildRateHistory, resolveRateAvailabilityState } from "@/lib/rates";

export const revalidate = 3600;

export const metadata: Metadata = {
  title: "Daily rate summaries — corridor-in-a-box",
  description: "Published daily rate summaries for corridor pairs.",
};

export default async function RatesPage() {
  const snapshot = await fetchRateSummaries();
  const rows = latestRateSummaries(snapshot.summaries);
  const histories = buildRateHistory(snapshot.summaries, { days: 90 });
  const availability = resolveRateAvailabilityState({
    ok: snapshot.ok,
    configured: snapshot.configured,
    error: snapshot.error,
    hasData: rows.length > 0,
  });

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">Daily rate summaries</h1>
        <p className="max-w-3xl text-secondary-text">
          Each row is the latest published summary for a pair and source. Every value in a row
          comes from the source and date shown in that row.
        </p>
        <div className="flex flex-wrap items-center gap-3 text-sm text-secondary-text">
          <span>Read at {snapshot.readAt}</span>
          <Link
            href="/api/rate-summaries"
            className="rounded-lg border border-border px-3 py-1 font-medium text-primary-text hover:bg-bg-subtle"
          >
            JSON endpoint
          </Link>
        </div>
      </section>

      {availability.kind !== "ready" ? (
        <Card>
          <div
            role={availability.role}
            className={`flex items-start gap-3 rounded-xl border p-5 text-sm ${
              availability.role === "alert"
                ? "border-red-500/40 bg-red-500/5 text-secondary-text"
                : "border-dashed border-border bg-bg-subtle text-secondary-text"
            }`}
          >
            {availability.role === "alert" ? (
              <AlertCircle
                size={20}
                aria-hidden="true"
                className="mt-0.5 shrink-0 text-red-600 dark:text-red-400"
              />
            ) : (
              <Info
                size={20}
                aria-hidden="true"
                className="mt-0.5 shrink-0 text-blue-600 dark:text-blue-400"
              />
            )}
            <div className="flex flex-col gap-2">
              <h2 className="text-base font-semibold text-primary-text">{availability.title}</h2>
              <p>{availability.description}</p>
              <p className="text-xs text-secondary-text">{availability.guidance}</p>
              <div className="flex flex-wrap items-center gap-3 pt-2">
                {availability.retryable && (
                  <Link
                    href="/rates"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-primary-text transition-colors hover:bg-bg-subtle"
                  >
                    <RefreshCw size={13} aria-hidden="true" />
                    Try again
                  </Link>
                )}
                <Link
                  href="/"
                  className="inline-flex items-center rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-primary-text transition-colors hover:bg-bg-subtle"
                >
                  Browse corridors
                </Link>
              </div>
            </div>
          </div>
        </Card>
      ) : (
        <>
          {histories.length > 0 && (
            <RateHistoryChart
              histories={histories}
              status={{
                ok: snapshot.ok,
                configured: snapshot.configured,
                error: snapshot.error,
              }}
            />
          )}
          <Card className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">
                Daily rate summaries. Every statistic comes from the source and date in its row.
              </caption>
              <thead>
                <tr className="text-xs uppercase tracking-wide text-secondary-text">
                  <th className="py-2 pr-4 font-medium">Pair</th>
                  <th className="py-2 pr-4 font-medium">Date</th>
                  <th className="py-2 pr-4 font-medium">Source</th>
                  <th className="py-2 pr-4 font-medium">Samples</th>
                  <th className="py-2 pr-4 font-medium">Min</th>
                  <th className="py-2 pr-4 font-medium">P25</th>
                  <th className="py-2 pr-4 font-medium">Median</th>
                  <th className="py-2 pr-4 font-medium">P75</th>
                  <th className="py-2 font-medium">Max</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.pair}:${row.source}`} className="border-t border-border align-top">
                    <th scope="row" className="py-2 pr-4 font-mono text-xs font-medium">
                      {row.pair}
                    </th>
                    <td className="py-2 pr-4 font-mono text-xs">{row.date}</td>
                    <td className="py-2 pr-4 font-mono text-xs text-secondary-text">
                      {row.source}
                    </td>
                    <Metric label="Samples" value={row.sampleCount} row={row} />
                    <Metric label="Min" value={row.min} row={row} />
                    <Metric label="P25" value={row.p25} row={row} />
                    <Metric label="Median" value={row.median} row={row} />
                    <Metric label="P75" value={row.p75} row={row} />
                    <Metric label="Max" value={row.max} row={row} />
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </div>
  );
}

function Metric({
  label,
  value,
  row,
}: {
  label: string;
  value: string | number;
  row: RateSummary;
}) {
  return (
    <td
      className="py-2 pr-4 font-mono text-xs"
      aria-label={`${label} ${value} from ${row.source} on ${row.date}`}
    >
      {value}
    </td>
  );
}
