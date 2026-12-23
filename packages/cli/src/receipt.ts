// Receipt operator commands. Free of process/argv side effects, so tests can
// drive them against in-memory stores.

import type { IdempotencyStore } from "@corridor/engine";
import { PROVENANCE_VALUES, type Receipt } from "@corridor/receipts";

export const RECEIPT_USAGE =
  "usage: corridor receipt show <runId> [--anchor <domain>] [--json]";

export interface ReceiptArgs {
  readonly subcommand: "show";
  readonly runId: string;
  readonly anchor?: string;
  readonly json: boolean;
}

export interface ReceiptStores {
  readonly runs: Pick<IdempotencyStore, "get">;
  readonly receipts: {
    listForTransaction(anchorDomain: string, transactionId: string): Promise<Receipt[]>;
  };
}

export function parseReceiptArgs(argv: readonly string[]): ReceiptArgs | null {
  const [subcommand, ...rest] = argv;
  if (subcommand !== "show") return null;
  let runId: string | undefined;
  let anchor: string | undefined;
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "--json") json = true;
    else if (arg === "--anchor") {
      anchor = rest[++i];
      if (!anchor || anchor.startsWith("--")) return null;
    } else if (arg.startsWith("--") || runId !== undefined) return null;
    else runId = arg;
  }
  if (!runId) return null;
  return { subcommand, runId, json, ...(anchor ? { anchor } : {}) };
}

/** The strongest receipt stored for a run, the newest among equals, or why not. */
export async function findRunReceipt(
  stores: ReceiptStores,
  runId: string,
  anchor?: string,
): Promise<Receipt | string> {
  const run = await stores.runs.get(runId);
  if (!run) return `no run "${runId}"`;
  const domain = anchor ?? run.receivingDomain;
  if (!domain) return `run "${runId}" records no receiving domain; pass --anchor <domain>`;
  if (!run.transactionId) return `run "${runId}" has no anchor transaction yet`;
  const found = await stores.receipts.listForTransaction(domain, run.transactionId);
  const best = found
    .reverse()
    .sort(
      (a, b) =>
        PROVENANCE_VALUES.indexOf(a.provenance) - PROVENANCE_VALUES.indexOf(b.provenance),
    )[0];
  return best ?? `no receipt stored for run "${runId}"`;
}

export function formatReceipt(receipt: Receipt): string {
  const money = (m: Receipt["amountIn"]) => (m ? `${m.amount} ${m.asset}` : "-");
  return [
    `receipt:     ${receipt.id}`,
    `provenance:  ${receipt.provenance}`,
    `anchor:      ${receipt.anchorDomain}`,
    `transaction: ${receipt.transactionId}`,
    `status:      ${receipt.status}`,
    `amount in:   ${money(receipt.amountIn)}`,
    `amount out:  ${money(receipt.amountOut)}`,
    `fee:         ${money(receipt.amountFee)}`,
  ].join("\n");
}

function toJson(receipt: Receipt): string {
  const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
  const { rawBody, signature, ...evidence } = receipt.evidence;
  return JSON.stringify(
    {
      ...receipt,
      evidence: {
        ...evidence,
        rawBody: base64(rawBody),
        ...(signature ? { signature: base64(signature) } : {}),
      },
    },
    null,
    2,
  );
}

export async function showReceipt(args: ReceiptArgs, stores: ReceiptStores): Promise<number> {
  const receipt = await findRunReceipt(stores, args.runId, args.anchor);
  if (typeof receipt === "string") {
    console.error(`✗ ${receipt}`);
    return 1;
  }
  console.log(args.json ? toJson(receipt) : formatReceipt(receipt));
  return 0;
}
