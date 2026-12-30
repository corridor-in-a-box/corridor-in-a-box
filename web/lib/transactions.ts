// One Stellar transaction in plain words, for /transactions/[hash]. The facts come from
// Horizon, Stellar's public API, which also keeps the transactions the network refused.

import { formatMoney } from "./money-text";

export type TransactionNetwork = "testnet" | "public";

/** This site's own page for a transaction. */
export function transactionPath(hash: string, network: string = "testnet"): string {
  return `/transactions/${hash.toLowerCase()}${network === "public" ? "?network=public" : ""}`;
}

export interface PaymentFacts {
  readonly kind: "payment";
  readonly amount: string;
  readonly asset: string;
  readonly from: string;
  readonly to: string;
}

export interface ReceiptFacts {
  readonly kind: "receipt";
  readonly receiptId: string;
  readonly domain: string;
  /** Does the key the contract holds for `domain` match the signature? Null: not known. */
  readonly signatureMatches: boolean | null;
  /** Does the contract hold this receipt? Null: not known. */
  readonly published: boolean | null;
}

export interface OtherFacts {
  readonly kind: "other";
  /** The contract function, when it is a contract call. */
  readonly call: string | null;
  readonly operations: number;
}

export interface TransactionFacts {
  readonly hash: string;
  readonly network: TransactionNetwork;
  readonly successful: boolean;
  readonly at: string;
  readonly ledger: number;
  /** In XLM. */
  readonly networkFee: string;
  readonly account: string;
  readonly memo: string | null;
  readonly action: PaymentFacts | ReceiptFacts | OtherFacts;
}

export type TransactionLookup =
  | { readonly state: "found"; readonly facts: TransactionFacts }
  | { readonly state: "missing" }
  | { readonly state: "unavailable" };

export interface TransactionStory {
  readonly title: string;
  readonly body: string;
}

const UNTOUCHED = "The network refused it, so nothing changed.";

/** What happened, in one title and one or two sentences. Claims only what `facts` hold. */
export function tellStory(facts: TransactionFacts): TransactionStory {
  const { action, successful } = facts;
  if (action.kind === "payment") {
    const money = formatMoney(action.amount, action.asset);
    return successful
      ? { title: `${money} was sent`, body: "It moved from one Stellar account to another." }
      : { title: `${money} was not sent`, body: "The network refused it. No money moved." };
  }
  if (action.kind === "receipt") {
    if (successful) {
      return {
        title: "A receipt was published",
        body: `The contract checked that ${action.domain} signed it, then stored it.`,
      };
    }
    if (action.signatureMatches === false) {
      return {
        title: "An altered receipt was refused",
        body: `The text is not what ${action.domain} signed. ${UNTOUCHED}`,
      };
    }
    if (action.signatureMatches && action.published) {
      return {
        title: "A repeated receipt was refused",
        body: `The contract already holds this receipt and accepts each one once. ${UNTOUCHED}`,
      };
    }
    return { title: "A receipt was refused", body: UNTOUCHED };
  }
  const what = action.call
    ? `A contract was asked to run “${action.call}”`
    : `A transaction with ${action.operations} ${action.operations === 1 ? "step" : "steps"}`;
  return {
    title: successful ? "This transaction went through" : "This transaction was refused",
    body: successful ? `${what}.` : `${what}. ${UNTOUCHED}`,
  };
}

/** Stroops, the smallest unit of XLM, as XLM. */
export function stroopsToXlm(stroops: string): string {
  const padded = stroops.padStart(8, "0");
  const decimals = padded.slice(-7).replace(/0+$/, "").padEnd(2, "0");
  return `${padded.slice(0, -7)}.${decimals}`;
}

/** The parts of Horizon's answers this page reads. */
export interface HorizonTransaction {
  readonly hash: string;
  readonly successful: boolean;
  readonly created_at: string;
  readonly ledger: number;
  readonly fee_charged: string | number;
  readonly source_account: string;
  readonly memo_type: string;
  readonly memo?: string;
}

export interface HorizonOperation {
  readonly type: string;
  readonly amount?: string;
  readonly asset_type?: string;
  readonly asset_code?: string;
  readonly from?: string;
  readonly to?: string;
  readonly parameters?: readonly { readonly type: string; readonly value: string }[] | null;
}

/** A decoded contract call: who was called, what, and with which arguments. */
export interface ContractCall {
  readonly contractId: string;
  readonly method: string;
  readonly args: readonly unknown[];
}

export interface ReceiptChecks {
  readonly contractId: string;
  decode(operation: HorizonOperation): ContractCall | null;
  inspect(args: readonly unknown[]): Promise<Omit<ReceiptFacts, "kind">>;
}

export async function toFacts(
  network: TransactionNetwork,
  tx: HorizonTransaction,
  operations: readonly HorizonOperation[],
  receipts: ReceiptChecks,
): Promise<TransactionFacts> {
  return {
    hash: tx.hash,
    network,
    successful: tx.successful,
    at: tx.created_at,
    ledger: tx.ledger,
    networkFee: stroopsToXlm(String(tx.fee_charged)),
    account: tx.source_account,
    memo: tx.memo_type === "none" ? null : (tx.memo ?? null),
    action: await describeAction(network, operations, receipts),
  };
}

async function describeAction(
  network: TransactionNetwork,
  operations: readonly HorizonOperation[],
  receipts: ReceiptChecks,
): Promise<TransactionFacts["action"]> {
  const [first] = operations;
  const other = (call: string | null): OtherFacts => ({
    kind: "other",
    call,
    operations: operations.length,
  });
  if (!first || operations.length !== 1) return other(null);
  if (first.type === "payment" && first.amount && first.from && first.to) {
    return {
      kind: "payment",
      amount: first.amount,
      asset: first.asset_type === "native" ? "XLM" : (first.asset_code ?? ""),
      from: first.from,
      to: first.to,
    };
  }
  if (first.type !== "invoke_host_function") return other(null);
  const call = receipts.decode(first);
  if (!call) return other(null);
  const isReceipt =
    network === "testnet" &&
    call.contractId === receipts.contractId &&
    call.method === "submit" &&
    call.args.length === 5;
  return isReceipt
    ? { kind: "receipt", ...(await receipts.inspect(call.args)) }
    : other(call.method);
}
