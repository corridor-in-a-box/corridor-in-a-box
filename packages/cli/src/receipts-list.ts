// corridor receipts list --anchor <domain> (#936): read an anchor's receipts from
// the contract with read-only `receipts_for` simulations.

import {
  Account,
  Contract,
  nativeToScVal,
  rpc,
  scValToNative,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { defaultReceiptsDeployment, type KeysNetwork } from "./keys.js";

export const RECEIPTS_USAGE =
  "usage: corridor receipts list --anchor <domain> [--limit <n>] [--contract <C...>] [--network <testnet|public>] [--rpc <url>] [--json]";

const NULL_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
/** Records asked for per simulation, so one call stays within its budget. */
const PAGE_SIZE = 20;

export interface ListedReceipt {
  readonly id: string;
  readonly domain: string;
  readonly status: string;
  readonly timestamp: number;
  readonly amountIn?: string;
  readonly amountOut?: string;
  readonly amountFee?: string;
}

export interface ReceiptPageSource {
  page(domain: string, cursor: number, limit: number): Promise<ListedReceipt[]>;
}

const optional = (value: unknown): string | undefined =>
  value === undefined || value === null ? undefined : String(value);

/** One `ReceiptRecord` as `scValToNative` returns it. */
export function decodeReceiptRecord(record: Record<string, unknown>): ListedReceipt {
  return {
    id: Buffer.from(record.id as Uint8Array).toString("hex"),
    domain: String(record.domain),
    status: String(record.status),
    timestamp: Number(record.timestamp),
    amountIn: optional(record.amount_in),
    amountOut: optional(record.amount_out),
    amountFee: optional(record.amount_fee),
  };
}

export class SorobanReceiptPageSource implements ReceiptPageSource {
  private readonly server: rpc.Server;
  private readonly contract: Contract;

  constructor(
    private readonly opts: {
      readonly rpcUrl: string;
      readonly contractId: string;
      readonly networkPassphrase: string;
    },
  ) {
    this.server = new rpc.Server(opts.rpcUrl);
    this.contract = new Contract(opts.contractId);
  }

  async page(domain: string, cursor: number, limit: number): Promise<ListedReceipt[]> {
    const tx = new TransactionBuilder(new Account(NULL_ACCOUNT, "0"), {
      fee: "100",
      networkPassphrase: this.opts.networkPassphrase,
    })
      .addOperation(
        this.contract.call(
          "receipts_for",
          nativeToScVal(domain, { type: "string" }),
          nativeToScVal(cursor, { type: "u32" }),
          nativeToScVal(limit, { type: "u32" }),
        ),
      )
      .setTimeout(30)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new Error(`receipts.receipts_for failed: ${sim.error}`);
    }
    const value = sim.result?.retval ? scValToNative(sim.result.retval) : [];
    return (value as Record<string, unknown>[]).map(decodeReceiptRecord);
  }
}

/** Up to `limit` receipts, in the order the contract stored them. */
export async function listReceipts(
  source: ReceiptPageSource,
  domain: string,
  limit: number,
): Promise<ListedReceipt[]> {
  const found: ListedReceipt[] = [];
  while (found.length < limit) {
    const want = Math.min(PAGE_SIZE, limit - found.length);
    const page = await source.page(domain, found.length, want);
    found.push(...page);
    if (page.length < want) break;
  }
  return found;
}

export function formatReceiptList(domain: string, receipts: readonly ListedReceipt[]): string {
  if (receipts.length === 0) return `no receipts for ${domain}`;
  return receipts
    .map((r) => {
      const at = new Date(r.timestamp * 1000).toISOString();
      const amounts = `${r.amountIn ?? "-"} -> ${r.amountOut ?? "-"} (fee ${r.amountFee ?? "-"})`;
      return `${r.id}  ${at}  ${r.status}  ${amounts}`;
    })
    .join("\n");
}

export interface ReceiptsListArgs {
  readonly anchor: string;
  readonly limit: number;
  readonly network: KeysNetwork;
  readonly json: boolean;
  readonly contractId?: string;
  readonly rpcUrl?: string;
}

/** Parses arguments after `corridor receipts`. Returns null on invalid usage. */
export function parseReceiptsArgs(argv: readonly string[]): ReceiptsListArgs | null {
  const [sub, ...rest] = argv;
  if (sub !== "list") return null;
  let json = false;
  const values: Record<string, string> = {};
  const flags = ["--anchor", "--limit", "--contract", "--network", "--rpc"];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (arg === "--json") json = true;
    else if (flags.includes(arg) && rest[i + 1] !== undefined) values[arg] = rest[(i += 1)]!;
    else return null;
  }
  const network = values["--network"] ?? "testnet";
  const limit = Number(values["--limit"] ?? 50);
  const anchor = values["--anchor"];
  if (!anchor || !Number.isInteger(limit) || limit < 1) return null;
  if (network !== "testnet" && network !== "public") return null;
  return {
    anchor,
    limit,
    network,
    json,
    contractId: values["--contract"],
    rpcUrl: values["--rpc"],
  };
}

export async function receiptsCommand(argv: readonly string[]): Promise<number> {
  const args = parseReceiptsArgs(argv);
  if (!args) {
    console.error(RECEIPTS_USAGE);
    return 2;
  }
  const defaults = defaultReceiptsDeployment(args.network);
  const contractId =
    args.contractId ?? process.env.CORRIDOR_RECEIPTS_CONTRACT_ID ?? defaults.contractId;
  if (!contractId) {
    console.error(
      `error: no receipts contract configured for ${args.network}; pass --contract <C...> or set CORRIDOR_RECEIPTS_CONTRACT_ID`,
    );
    return 2;
  }
  try {
    const source = new SorobanReceiptPageSource({
      rpcUrl: args.rpcUrl ?? defaults.rpcUrl,
      contractId,
      networkPassphrase: defaults.networkPassphrase,
    });
    const receipts = await listReceipts(source, args.anchor, args.limit);
    console.log(
      args.json ? JSON.stringify(receipts, null, 2) : formatReceiptList(args.anchor, receipts),
    );
    return 0;
  } catch (e) {
    console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
