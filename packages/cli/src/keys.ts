// corridor keys check <domain> — compare an anchor's stellar.toml SIGNING_KEY
// with the ed25519 key bound for that domain on the Soroban receipts contract.
//
// The read and comparison are split cleanly: `SorobanBoundKeySource` simulates
// `key_for(domain)` on chain, `AnchorKeyResolver` fetches `stellar.toml`, and
// `checkAnchorKey` compares the two so every verdict is testable offline.

import {
  Account,
  Contract,
  Networks,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";
import {
  AnchorKeyResolver,
  type AnchorKeyError,
  type AnchorSigningKeys,
} from "@corridor/receipts";
import type { Outcome } from "@corridor/types";
import deploymentsData from "../../../contracts/deployments.json";

export type KeysNetwork = "testnet" | "public";

export const KEYS_USAGE = [
  "usage: corridor keys check <domain> [--contract <C...>] [--network <testnet|public>] [--rpc <url>] [--json]",
].join("\n");

/** The all-zero account: valid to simulate pure reads against, cannot sign. */
const NULL_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export interface KeysCheckArgs {
  readonly subcommand: "check";
  readonly domain: string;
  readonly network: KeysNetwork;
  readonly contractId?: string;
  readonly rpcUrl?: string;
  readonly json: boolean;
}

/** Structural interface for reading a domain's bound ed25519 key from chain. */
export interface BoundKeySource {
  /** Returns the bound Stellar G... public key, or null when no key is bound. */
  keyFor(domain: string): Promise<string | null>;
}

/** Structural subset of `AnchorKeyResolver` needed by `checkAnchorKey`. */
export interface TomlKeyResolver {
  resolve(domain: string): Promise<Outcome<AnchorSigningKeys, AnchorKeyError>>;
}

export type KeysCheckStatus =
  "match" | "mismatch" | "not-bound" | "toml-error" | "chain-error";

export interface KeysCheckReport {
  readonly domain: string;
  readonly status: KeysCheckStatus;
  readonly tomlKey?: string;
  readonly chainKey?: string;
  readonly error?: string;
}

export interface SorobanBoundKeySourceOptions {
  readonly rpcUrl: string;
  readonly contractId: string;
  readonly networkPassphrase: string;
  readonly simulationAccount?: string;
}

/**
 * Decodes the Soroban `Option<BytesN<32>>` return value of `Receipts::key_for`
 * into a Stellar `G...` ed25519 public key (or `null` for `None`).
 */
export function decodeBoundKey(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Uint8Array) {
    if (raw.length !== 32) {
      throw new Error(`receipts.key_for returned ${raw.length} bytes, expected 32`);
    }
    return StrKey.encodeEd25519PublicKey(Buffer.from(raw));
  }
  if (typeof raw === "string" && StrKey.isValidEd25519PublicKey(raw)) {
    return raw;
  }
  throw new Error("receipts.key_for returned an unexpected value");
}

/** Reads `Receipts::key_for(domain)` via read-only Soroban simulation. */
export class SorobanBoundKeySource implements BoundKeySource {
  private readonly server: rpc.Server;
  private readonly contract: Contract;
  private readonly networkPassphrase: string;
  private readonly simulationAccount: string;

  constructor(opts: SorobanBoundKeySourceOptions) {
    this.server = new rpc.Server(opts.rpcUrl);
    this.contract = new Contract(opts.contractId);
    this.networkPassphrase = opts.networkPassphrase;
    this.simulationAccount = opts.simulationAccount ?? NULL_ACCOUNT;
  }

  async keyFor(domain: string): Promise<string | null> {
    const source = new Account(this.simulationAccount, "0");
    const tx = new TransactionBuilder(source, {
      fee: "100",
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call("key_for", nativeToScVal(domain, { type: "string" })))
      .setTimeout(30)
      .build();

    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new Error(`receipts.key_for failed: ${sim.error}`);
    }
    if (!sim.result?.retval) {
      return null;
    }
    return decodeBoundKey(scValToNative(sim.result.retval));
  }
}

const describe = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Compares the anchor's `stellar.toml` `SIGNING_KEY` against the key bound on
 * chain in the receipts contract. Never throws; returns a structured report.
 */
export async function checkAnchorKey(
  domain: string,
  deps: {
    readonly tomlResolver: TomlKeyResolver;
    readonly chainSource: BoundKeySource;
  },
): Promise<KeysCheckReport> {
  const [tomlResult, chainResult] = await Promise.all([
    deps.tomlResolver.resolve(domain),
    deps.chainSource
      .keyFor(domain)
      .then((key) => ({ ok: true as const, key }))
      .catch((error: unknown) => ({ ok: false as const, error: describe(error) })),
  ]);

  if (!tomlResult.ok) {
    return {
      domain,
      status: "toml-error",
      error: `${tomlResult.error.code}: ${tomlResult.error.message}`,
      ...(chainResult.ok && chainResult.key !== null ? { chainKey: chainResult.key } : {}),
    };
  }

  const tomlKey = tomlResult.value.current;

  if (!chainResult.ok) {
    return {
      domain,
      status: "chain-error",
      tomlKey,
      error: chainResult.error,
    };
  }

  if (chainResult.key === null) {
    return {
      domain,
      status: "not-bound",
      tomlKey,
    };
  }

  if (tomlKey === chainResult.key) {
    return {
      domain,
      status: "match",
      tomlKey,
      chainKey: chainResult.key,
    };
  }

  return {
    domain,
    status: "mismatch",
    tomlKey,
    chainKey: chainResult.key,
  };
}

/** Parses arguments after `corridor keys`. Returns null on invalid usage. */
export function parseKeysArgs(argv: readonly string[]): KeysCheckArgs | null {
  const [sub, ...rest] = argv;
  if (sub !== "check") return null;

  let domain: string | undefined;
  let network: KeysNetwork = "testnet";
  let contractId: string | undefined;
  let rpcUrl: string | undefined;
  let json = false;

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--network") {
      const next = rest[++i];
      if (next !== "testnet" && next !== "public") return null;
      network = next;
    } else if (arg.startsWith("--network=")) {
      const val = arg.slice("--network=".length);
      if (val !== "testnet" && val !== "public") return null;
      network = val;
    } else if (arg === "--contract") {
      const next = rest[++i];
      if (!next || next.startsWith("--")) return null;
      contractId = next;
    } else if (arg.startsWith("--contract=")) {
      const val = arg.slice("--contract=".length);
      if (!val) return null;
      contractId = val;
    } else if (arg === "--rpc") {
      const next = rest[++i];
      if (!next || next.startsWith("--")) return null;
      rpcUrl = next;
    } else if (arg.startsWith("--rpc=")) {
      const val = arg.slice("--rpc=".length);
      if (!val) return null;
      rpcUrl = val;
    } else if (arg.startsWith("--")) {
      return null;
    } else if (!domain) {
      domain = arg;
    } else {
      return null;
    }
  }

  if (!domain) return null;

  return {
    subcommand: "check",
    domain,
    network,
    ...(contractId !== undefined ? { contractId } : {}),
    ...(rpcUrl !== undefined ? { rpcUrl } : {}),
    json,
  };
}

export function formatKeysCheck(report: KeysCheckReport): string {
  const lines = [`domain: ${report.domain}`, `status: ${report.status}`];
  if (report.tomlKey) lines.push(`toml_key:  ${report.tomlKey}`);
  if (report.chainKey) lines.push(`chain_key: ${report.chainKey}`);
  if (report.error) lines.push(`error:     ${report.error}`);
  return lines.join("\n");
}

export function defaultReceiptsDeployment(network: KeysNetwork): {
  rpcUrl: string;
  networkPassphrase: string;
  contractId: string | null;
} {
  const entry = deploymentsData[network] as {
    rpcUrl?: string;
    networkPassphrase?: string;
    receipts?: string | null;
  };
  return {
    rpcUrl:
      entry.rpcUrl ??
      (network === "public"
        ? "https://mainnet.sorobanrpc.com"
        : "https://soroban-testnet.stellar.org"),
    networkPassphrase:
      entry.networkPassphrase ?? (network === "public" ? Networks.PUBLIC : Networks.TESTNET),
    contractId: entry.receipts ?? null,
  };
}

export async function keysCommand(argv: readonly string[]): Promise<number> {
  const parsed = parseKeysArgs(argv);
  if (!parsed) {
    console.error(KEYS_USAGE);
    return 2;
  }

  const defaults = defaultReceiptsDeployment(parsed.network);
  const contractId =
    parsed.contractId ?? process.env.CORRIDOR_RECEIPTS_CONTRACT_ID ?? defaults.contractId;

  if (!contractId) {
    console.error(
      `error: no receipts contract configured for ${parsed.network}; pass --contract <C...> or set CORRIDOR_RECEIPTS_CONTRACT_ID`,
    );
    return 2;
  }

  const rpcUrl = parsed.rpcUrl ?? defaults.rpcUrl;
  const tomlResolver = new AnchorKeyResolver();
  const chainSource = new SorobanBoundKeySource({
    rpcUrl,
    contractId,
    networkPassphrase: defaults.networkPassphrase,
  });

  const report = await checkAnchorKey(parsed.domain, { tomlResolver, chainSource });
  if (parsed.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatKeysCheck(report));
  }

  return report.status === "match" ? 0 : 1;
}
