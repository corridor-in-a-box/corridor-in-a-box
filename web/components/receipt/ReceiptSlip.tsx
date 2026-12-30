import { clsx } from "clsx";
import { currencyName, formatWhen } from "@/lib/money-text";
import { buildSlip, type ReceiptPageData } from "@/lib/receipts";
import type { ReceiptProvenance } from "@/lib/receipt-provenance";

export interface Seal {
  readonly tone: "good" | "bad" | "plain";
  readonly text: string;
}

const SEAL: Record<ReceiptProvenance, Seal> = {
  "anchor-signed": { tone: "good", text: "Signed" },
  "zk-notarized": { tone: "good", text: "Notarised" },
  "sender-recorded": { tone: "plain", text: "Sender’s own record" },
  unsigned: { tone: "plain", text: "Not signed" },
};

const SIGNER: Record<ReceiptProvenance, string> = {
  "anchor-signed": "Signed by",
  "zk-notarized": "Answered by",
  "sender-recorded": "Paid out by",
  unsigned: "Reported by",
};

/** A receipt as a piece of paper. The same slip on screen, in print and in the demo. */
export function ReceiptSlip({
  receipt,
  altered,
  seal = SEAL[receipt.provenance],
}: {
  receipt: ReceiptPageData;
  /** A changed amount, shown in place of the real one and marked as changed. */
  altered?: string;
  seal?: Seal;
}) {
  const slip = buildSlip(receipt);
  const currency = receipt.delivered ? currencyName(receipt.delivered.asset) : undefined;
  return (
    <div className="slip-shadow w-full max-w-[26rem]">
      <article className="slip" aria-label="Receipt">
        {receipt.isDemonstration || receipt.isFixture ? (
          <p className="slip-strip">
            {receipt.isFixture ? "Fixture data" : "Demonstration. Nobody was really paid."}
          </p>
        ) : null}

        <section aria-labelledby="receipt-figures-heading" className="px-7 pt-7">
          <h2 id="receipt-figures-heading" className="sr-only">
            Receipt figures
          </h2>
          <p key={seal.text} className="slip-seal float-right ml-3" data-tone={seal.tone}>
            {seal.text}
          </p>
          <dl>
            <dt className="slip-muted text-sm">Delivered</dt>
            <dd className={clsx("slip-amount", altered && "slip-amount-altered")}>
              {altered ?? slip.delivered}
            </dd>
            {currency ? <dd className="slip-muted text-sm">{currency}</dd> : null}
          </dl>
          <dl className="slip-rule clear-both mt-6 flex flex-col gap-3 pt-5">
            {slip.lines.map((line) => (
              <div key={line.key} className="flex items-baseline justify-between gap-6 text-sm">
                <dt className="slip-muted">{line.term}</dt>
                <dd className="text-right font-medium tabular-nums">{line.value}</dd>
              </div>
            ))}
          </dl>
        </section>

        {slip.cost ? (
          <section className="slip-rule mx-7 mt-5 pt-5">
            <p className="text-[0.95rem] font-semibold leading-snug">
              Of every $100 sent, ${slip.cost.per100} worth was paid out.
            </p>
            <div className="slip-bar mt-3" aria-hidden>
              <span style={{ width: `${Math.min(Number(slip.cost.per100), 100)}%` }} />
            </div>
            <p className="slip-muted mt-2.5 text-sm">{slip.cost.breakdown}</p>
          </section>
        ) : null}

        {slip.notes.length > 0 ? (
          <p className="slip-muted mx-7 mt-4 text-[0.8rem] leading-relaxed">
            {slip.notes.join(" ")}
          </p>
        ) : null}

        <footer className="slip-rule mx-7 mt-5 pt-5 text-sm">
          <p className="slip-muted">
            {seal.tone === "bad" ? "Claims to be signed by" : SIGNER[receipt.provenance]}
          </p>
          <p className="break-words font-medium">{receipt.anchorDomain}</p>
          {receipt.signedAt ? (
            <time dateTime={receipt.signedAt} className="slip-muted mt-1 block text-[0.8rem]">
              {formatWhen(receipt.signedAt)}
            </time>
          ) : null}
        </footer>

        <p className="slip-muted break-all px-7 pb-10 pt-6 font-mono text-[0.65rem] leading-relaxed">
          <span className="font-sans">Receipt number </span>
          {receipt.hash}
        </p>
      </article>
    </div>
  );
}
