// Receipt operator commands. Free of process/argv side effects, so tests can
// drive them against in-memory stores.

import type { IdempotencyStore } from "@corridor/engine";
import {
  PROVENANCE_VALUES,
  type Receipt,
  type ReceiptContractClient,
} from "@corridor/receipts";

export const RECEIPT_USAGE = [
  "usage: corridor receipt show <runId> [--anchor <domain>] [--json]",
  "       corridor receipt submit <runId> [--anchor <domain>] [--dry-run] [--network <testnet|public>] [--contract <C...>] [--rpc <url>]",
].join("\n");

export interface ReceiptArgs {
  readonly subcommand: "show" | "submit";
  readonly runId: string;
  readonly anchor?: string;
  readonly json: boolean;
  readonly dryRun: boolean;
  readonly network: "testnet" | "public";
  readonly contractId?: string;
  readonly rpcUrl?: string;
}

export interface ReceiptStores {
  readonly runs: Pick<IdempotencyStore, "get">;
  readonly receipts: {
    listForTransaction(anchorDomain: string, transactionId: string): Promise<Receipt[]>;
  };
}

export function parseReceiptArgs(argv: readonly string[]): ReceiptArgs | null {
  const [subcommand, ...rest] = argv;
  if (subcommand !== "show" && subcommand !== "submit") return null;
  const flags: Record<string, "json" | "dryRun"> =
    subcommand === "show" ? { "--json": "json" } : { "--dry-run": "dryRun" };
  const options: Record<string, "anchor" | "network" | "contractId" | "rpcUrl"> =
    subcommand === "show"
      ? { "--anchor": "anchor" }
      : {
          "--anchor": "anchor",
          "--network": "network",
          "--contract": "contractId",
          "--rpc": "rpcUrl",
        };
  const on = { json: false, dryRun: false };
  const values: Record<string, string> = {};
  let runId: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (flags[arg]) on[flags[arg]] = true;
    else if (options[arg]) {
      const value = rest[++i];
      if (!value || value.startsWith("--")) return null;
      values[options[arg]] = value;
    } else if (arg.startsWith("--") || runId !== undefined) return null;
    else runId = arg;
  }
  const { network = "testnet", ...others } = values;
  if (!runId || (network !== "testnet" && network !== "public")) return null;
  return { subcommand, runId, ...on, network, ...others };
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

/**
 * Publishes a run's receipt on chain. What is published is public and permanent
 * (docs/receipts-privacy.md). `client` is absent on a dry run.
 */
export async function submitReceipt(
  args: ReceiptArgs,
  stores: ReceiptStores,
  client?: ReceiptContractClient,
): Promise<number> {
  const receipt = await findRunReceipt(stores, args.runId, args.anchor);
  if (typeof receipt === "string") {
    console.error(`✗ ${receipt}`);
    return 1;
  }
  if (receipt.provenance !== "anchor-signed") {
    console.error(
      `✗ receipt ${receipt.id} is ${receipt.provenance}; the contract accepts only anchor-signed`,
    );
    return 1;
  }
  if (args.dryRun || !client) {
    console.log(formatReceipt(receipt));
    console.log(
      `dry run: would publish ${receipt.evidence.rawBody.length} signed bytes on ${args.network}. Nothing was sent.`,
    );
    return 0;
  }
  const result = await client.submit(receipt);
  if (!result.ok) {
    console.error(`✗ ${result.error.code}: ${result.error.message}`);
    return 1;
  }
  console.log(`published ${receipt.id}: ${result.value.txHash}`);
  return 0;
}
