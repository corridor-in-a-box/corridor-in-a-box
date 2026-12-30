import Link from "next/link";
import { ArrowRight, CircleCheck, CircleX } from "lucide-react";
import { CopyButton } from "@/components/CopyButton";
import { shortAddress, txUrl } from "@/lib/explorer";
import { formatMoney, formatWhen } from "@/lib/money-text";
import { tellStory, type TransactionFacts } from "@/lib/transactions";

/** One transaction in plain words. The identifiers wait at the bottom for whoever needs them. */
export function TransactionDetail({ facts }: { facts: TransactionFacts }) {
  const { action, successful } = facts;
  const story = tellStory(facts);
  const Icon = successful ? CircleCheck : CircleX;
  return (
    <article className="mx-auto w-full max-w-xl">
      <Icon
        size={40}
        strokeWidth={1.75}
        aria-hidden
        className={
          successful ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-400"
        }
      />
      <h1 className="mt-4 text-balance text-3xl font-bold tracking-tight">{story.title}</h1>
      <p className="mt-2 text-lg text-secondary-text">{story.body}</p>

      <dl className="mt-8 divide-y divide-border border-y border-border">
        <Row term="Result">{successful ? "Went through" : "Refused"}</Row>
        <Row term="When">
          <time dateTime={facts.at}>{formatWhen(facts.at)}</time>
        </Row>
        {action.kind === "payment" ? (
          <>
            <Row term="Amount">{formatMoney(action.amount, action.asset)}</Row>
            <Row term="From">
              <AccountId id={action.from} label="sender's account number" />
            </Row>
            <Row term="To">
              <AccountId id={action.to} label="receiver's account number" />
            </Row>
          </>
        ) : null}
        {action.kind === "receipt" ? <Row term="Payout company">{action.domain}</Row> : null}
        {facts.memo ? <Row term="Payment reference">{facts.memo}</Row> : null}
        <Row term="Network fee">{facts.networkFee} XLM</Row>
        <Row term="Network">
          {facts.network === "testnet" ? "Stellar testnet, no real money" : "Stellar"}
        </Row>
      </dl>

      {action.kind === "receipt" && action.published ? (
        <Link
          href={`/receipts/${action.receiptId}`}
          className="mt-6 inline-flex items-center gap-1.5 font-medium text-accent hover:underline"
        >
          Open the receipt <ArrowRight size={16} aria-hidden />
        </Link>
      ) : null}

      <details className="mt-8 text-sm">
        <summary className="cursor-pointer text-secondary-text">Technical details</summary>
        <dl className="mt-3 flex flex-col gap-3">
          <Detail term="Transaction number">
            <span className="break-all font-mono text-xs">{facts.hash}</span>{" "}
            <CopyButton value={facts.hash} label="transaction number" />
          </Detail>
          <Detail term="Sent by">
            <span className="break-all font-mono text-xs">{facts.account}</span>
          </Detail>
          <Detail term="Ledger">{facts.ledger}</Detail>
        </dl>
        <p className="mt-4 text-secondary-text">
          You don&apos;t have to take this page&apos;s word for it:{" "}
          <a
            href={txUrl(facts.network, facts.hash)}
            target="_blank"
            rel="noreferrer"
            className="text-accent underline"
          >
            compare it with an independent record
            <span className="sr-only"> (opens stellar.expert in a new tab)</span>
          </a>
          .
        </p>
      </details>
    </article>
  );
}

function Row({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-6 py-3.5">
      <dt className="shrink-0 text-secondary-text">{term}</dt>
      <dd className="min-w-0 break-words text-right font-medium">{children}</dd>
    </div>
  );
}

function Detail({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-secondary-text">{term}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

function AccountId({ id, label }: { id: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span title={id} className="font-mono text-sm">
        {shortAddress(id)}
      </span>
      <CopyButton value={id} label={label} />
    </span>
  );
}
