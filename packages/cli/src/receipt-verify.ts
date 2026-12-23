// corridor receipt verify <file|hash> (#933): check a receipt and print each check.
//
// A file is checked from its own bytes: hash, anchor key, signature, and whether
// the contract holds it. A hash can only be looked up on chain, where the
// contract already verified the signature when the receipt was submitted.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  Account,
  Contract,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { AnchorKeyResolver, verifyReceiptSignature } from "@corridor/receipts";
import { z } from "zod";
import { defaultReceiptsDeployment, type KeysNetwork, type TomlKeyResolver } from "./keys.js";

export const RECEIPT_USAGE =
  "usage: corridor receipt verify <file|hash> [--key <G...>] [--offline] [--contract <C...>] [--network <testnet|public>] [--rpc <url>] [--json]";

const NULL_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

const ReceiptFileSchema = z
  .object({
    id: z.string().optional(),
    anchorDomain: z.string().min(1),
    host: z.string().min(1),
    timestamp: z.number().int().nonnegative(),
    signature: z.string().min(1),
    body: z.string().optional(),
    bodyBase64: z.string().optional(),
  })
  .refine((f) => (f.body === undefined) !== (f.bodyBase64 === undefined), {
    message: "set exactly one of body and bodyBase64",
  });

export interface ChainReceipt {
  readonly domain: string;
  readonly status: string;
}

export interface ReceiptLookup {
  get(id: string): Promise<ChainReceipt | null>;
}

export interface ReceiptCheck {
  readonly name: "hash" | "key" | "signature" | "chain";
  readonly result: "pass" | "fail" | "skip";
  readonly detail: string;
}

export interface VerifyReport {
  readonly id: string;
  readonly verified: boolean;
  readonly checks: readonly ReceiptCheck[];
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

async function chainCheck(
  id: string,
  lookup: ReceiptLookup | undefined,
  domain?: string,
): Promise<ReceiptCheck> {
  const name = "chain";
  if (!lookup) return { name, result: "skip", detail: "not looked up" };
  try {
    const found = await lookup.get(id);
    if (!found) return { name, result: "skip", detail: "not published on this contract" };
    if (domain !== undefined && found.domain !== domain) {
      return { name, result: "fail", detail: `published for ${found.domain}, not ${domain}` };
    }
    return { name, result: "pass", detail: `published by ${found.domain}: ${found.status}` };
  } catch (e) {
    return { name, result: "fail", detail: message(e) };
  }
}

export async function verifyReceiptHash(
  id: string,
  lookup: ReceiptLookup,
): Promise<VerifyReport> {
  const chain = await chainCheck(id, lookup);
  // With only a hash there is nothing else to check, so "not published" is a failure.
  const check: ReceiptCheck = chain.result === "skip" ? { ...chain, result: "fail" } : chain;
  return { id, verified: check.result === "pass", checks: [check] };
}

export async function verifyReceiptFile(
  text: string,
  deps: {
    readonly keys: TomlKeyResolver;
    readonly lookup?: ReceiptLookup;
    /** Check against this key instead of the anchor's stellar.toml. */
    readonly key?: string;
  },
): Promise<VerifyReport> {
  const file = ReceiptFileSchema.parse(JSON.parse(text));
  const body =
    file.body !== undefined
      ? Buffer.from(file.body, "utf8")
      : Buffer.from(file.bodyBase64!, "base64");
  const id = createHash("sha256").update(body).digest("hex");
  const checks: ReceiptCheck[] = [];

  checks.push(
    file.id === undefined
      ? { name: "hash", result: "skip", detail: "the file states no id" }
      : file.id.toLowerCase() === id
        ? { name: "hash", result: "pass", detail: "body matches the id" }
        : { name: "hash", result: "fail", detail: `body hashes to ${id}` },
  );

  let candidates: string[] = [];
  if (deps.key) {
    candidates = [deps.key];
    checks.push({ name: "key", result: "pass", detail: `${deps.key}, as given with --key` });
  } else {
    const resolved = await deps.keys.resolve(file.anchorDomain);
    if (resolved.ok) {
      const { current, previous } = resolved.value;
      candidates = previous ? [current, previous] : [current];
      checks.push({
        name: "key",
        result: "pass",
        detail: `${current} from ${file.anchorDomain}/.well-known/stellar.toml`,
      });
    } else {
      checks.push({ name: "key", result: "fail", detail: resolved.error.message });
    }
  }

  const payload = Buffer.concat([Buffer.from(`${file.timestamp}.${file.host}.`), body]);
  const signature = Buffer.from(file.signature, "base64");
  const signed = candidates.some((k) => verifyReceiptSignature(payload, signature, k).ok);
  checks.push(
    candidates.length === 0
      ? { name: "signature", result: "fail", detail: "no key to check against" }
      : signed
        ? { name: "signature", result: "pass", detail: "signed by the anchor's key" }
        : { name: "signature", result: "fail", detail: "does not match the signed bytes" },
  );

  checks.push(await chainCheck(id, deps.lookup, file.anchorDomain));
  return { id, verified: checks.every((c) => c.result !== "fail"), checks };
}

/** Reads `Receipts::get_receipt(id)` through a read-only simulation. */
export class SorobanReceiptLookup implements ReceiptLookup {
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

  async get(id: string): Promise<ChainReceipt | null> {
    const tx = new TransactionBuilder(new Account(NULL_ACCOUNT, "0"), {
      fee: "100",
      networkPassphrase: this.opts.networkPassphrase,
    })
      .addOperation(
        this.contract.call("get_receipt", xdr.ScVal.scvBytes(Buffer.from(id, "hex"))),
      )
      .setTimeout(30)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new Error(`receipts.get_receipt failed: ${sim.error}`);
    }
    const value = sim.result?.retval ? scValToNative(sim.result.retval) : null;
    return value ? { domain: String(value.domain), status: String(value.status) } : null;
  }
}

export function formatVerifyReport(report: VerifyReport): string {
  return [
    `receipt:   ${report.id}`,
    ...report.checks.map((c) => `${c.result.padEnd(4)}  ${c.name.padEnd(9)} ${c.detail}`),
    report.verified ? "verified" : "NOT verified",
  ].join("\n");
}

export interface ReceiptVerifyArgs {
  readonly target: string;
  readonly network: KeysNetwork;
  readonly offline: boolean;
  readonly json: boolean;
  readonly key?: string;
  readonly contractId?: string;
  readonly rpcUrl?: string;
}

/** Parses arguments after `corridor receipt`. Returns null on invalid usage. */
export function parseReceiptArgs(argv: readonly string[]): ReceiptVerifyArgs | null {
  const [sub, ...rest] = argv;
  if (sub !== "verify") return null;
  let target: string | undefined;
  let network: KeysNetwork = "testnet";
  let offline = false;
  let json = false;
  const values: Partial<Record<"--key" | "--contract" | "--rpc" | "--network", string>> = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (arg === "--offline") offline = true;
    else if (arg === "--json") json = true;
    else if (
      arg === "--key" ||
      arg === "--contract" ||
      arg === "--rpc" ||
      arg === "--network"
    ) {
      const value = rest[(i += 1)];
      if (value === undefined) return null;
      values[arg] = value;
    } else if (arg.startsWith("--") || target !== undefined) return null;
    else target = arg;
  }
  const chosen = values["--network"];
  if (chosen !== undefined && chosen !== "testnet" && chosen !== "public") return null;
  if (chosen !== undefined) network = chosen;
  if (target === undefined) return null;
  return {
    target,
    network,
    offline,
    json,
    key: values["--key"],
    contractId: values["--contract"],
    rpcUrl: values["--rpc"],
  };
}

export async function receiptCommand(argv: readonly string[]): Promise<number> {
  const args = parseReceiptArgs(argv);
  if (!args) {
    console.error(RECEIPT_USAGE);
    return 2;
  }
  const defaults = defaultReceiptsDeployment(args.network);
  const contractId =
    args.contractId ?? process.env.CORRIDOR_RECEIPTS_CONTRACT_ID ?? defaults.contractId;
  const lookup =
    args.offline || !contractId
      ? undefined
      : new SorobanReceiptLookup({
          rpcUrl: args.rpcUrl ?? defaults.rpcUrl,
          contractId,
          networkPassphrase: defaults.networkPassphrase,
        });

  let report: VerifyReport;
  if (/^[0-9a-f]{64}$/i.test(args.target)) {
    if (!lookup) {
      console.error(
        "error: a hash can only be looked up on chain: set --contract, without --offline",
      );
      return 2;
    }
    report = await verifyReceiptHash(args.target.toLowerCase(), lookup);
  } else {
    try {
      report = await verifyReceiptFile(readFileSync(args.target, "utf8"), {
        keys: new AnchorKeyResolver(),
        lookup,
        key: args.key,
      });
    } catch (e) {
      console.error(`error: cannot read receipt ${args.target}: ${message(e)}`);
      return 2;
    }
  }
  console.log(args.json ? JSON.stringify(report, null, 2) : formatVerifyReport(report));
  return report.verified ? 0 : 1;
}
