import Link from "next/link";
import { ChevronRight, CircleCheck, CircleX } from "lucide-react";
import { transactionPath } from "@/lib/transactions";

export interface TransactionStep {
  readonly hash: string;
  readonly title: string;
  readonly result: string;
  readonly ok: boolean;
}

/** What happened on the network, each step opening this site's page for it. */
export function TransactionSteps({ steps }: { steps: readonly TransactionStep[] }) {
  return (
    <section aria-labelledby="steps-heading" className="no-print">
      <h2 id="steps-heading" className="text-xl font-semibold tracking-tight">
        What happened
      </h2>
      <ol className="mt-3 divide-y divide-border">
        {steps.map(({ hash, title, result, ok }) => (
          <li key={hash}>
            <Link
              href={transactionPath(hash)}
              className="group -mx-3 flex items-center gap-3 rounded-lg px-3 py-3.5 transition-colors hover:bg-bg-subtle"
            >
              {ok ? (
                <CircleCheck
                  size={20}
                  aria-hidden
                  className="shrink-0 text-green-700 dark:text-green-400"
                />
              ) : (
                <CircleX size={20} aria-hidden className="shrink-0 text-red-700 dark:text-red-400" />
              )}
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{title}</span>
                <span className="block text-sm text-secondary-text">{result}</span>
              </span>
              <ChevronRight
                size={18}
                aria-hidden
                className="shrink-0 text-secondary-text transition-transform group-hover:translate-x-0.5"
              />
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}
