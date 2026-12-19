"use client";

import { useEffect, useRef } from "react";
import { clsx } from "clsx";
import { Clock } from "lucide-react";
import { SendErrorState } from "@/components/SendErrorState";
import {
  formatCountdown,
  isQuoteExpired,
  quoteCountdownAnnouncement,
  quoteCountdownMilestone,
  quoteSecondsLeft,
  type RouteOption,
} from "@/lib/send";

export interface LockedPriceCountdownProps {
  option: RouteOption;
  /** The shared clock from the send app, the same one that enables Send. */
  nowMs: number;
  /** Asks the planner again for a fresh price. */
  onRefresh?: () => void;
  /** Optional callback fired once when a locked quote reaches 0s / expires. */
  onExpire?: () => void;
}

/**
 * Step 3 (#687, #1045): the time left on a locked price. Renders nothing for an
 * indicative or estimated price, which has no expiry. Once a locked price runs
 * out it gives way to the expired-price screen, and the send app disables Send.
 *
 * The digits tick every second but are not announced each time (role="timer"
 * is not a live region); only the 30s warning and 0s expiry milestones are
 * announced via a polite `aria-live` region.
 */
export function LockedPriceCountdown({
  option,
  nowMs,
  onRefresh,
  onExpire,
}: LockedPriceCountdownProps) {
  const left = quoteSecondsLeft(option, nowMs);
  const expired = left !== undefined && isQuoteExpired(option, nowMs);
  const expiredNotifiedRef = useRef(false);

  useEffect(() => {
    if (expired && !expiredNotifiedRef.current) {
      expiredNotifiedRef.current = true;
      onExpire?.();
    } else if (!expired) {
      expiredNotifiedRef.current = false;
    }
  }, [expired, onExpire]);

  if (left === undefined) return null;

  const announcement = quoteCountdownAnnouncement(expired ? 0 : left);

  if (expired) {
    return (
      <div className="space-y-3">
        <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {announcement}
        </p>
        <SendErrorState error={{ kind: "quote_expired" }} onAction={onRefresh} />
        {onRefresh ? (
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center justify-center rounded-lg border border-border bg-bg px-3.5 py-2 text-sm font-medium hover:bg-bg-subtle focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            Refresh quote
          </button>
        ) : null}
      </div>
    );
  }

  const warning = quoteCountdownMilestone(left) === "warning";
  return (
    <div
      className={clsx(
        "flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3",
        warning
          ? "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-100"
          : "border-border bg-bg-subtle",
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <Clock size={16} aria-hidden className="shrink-0" />
        <p className="text-sm">
          {warning ? "This price is about to expire." : "This price is locked."}{" "}
          <span className={warning ? "" : "text-secondary-text"}>
            Send before the timer runs out.
          </span>
        </p>
      </div>
      <div className="flex items-center gap-3">
        <p
          role="timer"
          aria-label="Time left on the locked price"
          className="font-mono text-lg font-semibold tabular-nums"
        >
          {formatCountdown(left)}
        </p>
        {warning && onRefresh ? (
          <button
            type="button"
            onClick={onRefresh}
            className="rounded-lg border border-current/25 px-2.5 py-1 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/10"
          >
            Refresh quote
          </button>
        ) : null}
      </div>
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
