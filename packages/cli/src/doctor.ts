// corridor doctor — is this machine set up to run a corridor?
//
// Checks the Node version, the manifests and the environment offline; with
// --live it also contacts Horizon, Soroban RPC and, when DATABASE_URL is set,
// Postgres. Read-only: it moves no money and runs no migration.
//
// FAIL is something that will break (exit 1). WARN is something left unset that
// only some commands need. Secrets are reported as set or not set, and URLs by
// host only, because RPC and database URLs often carry credentials.

import { existsSync } from "node:fs";
import { LocalKeypairSigner } from "@corridor/stellar";
import { redactSecrets } from "@corridor/types";
import { loadCorridorsFromDir } from "./routes.js";
import { stellarEndpoints, type StellarEndpoints } from "./wire.js";

export const DOCTOR_USAGE = "usage: corridor doctor [--live [--network testnet|public]]";

const MIN_NODE_MAJOR = 22;
const TIMEOUT_MS = 10_000;

export type CheckStatus = "PASS" | "WARN" | "FAIL";

export interface DoctorCheck {
  readonly status: CheckStatus;
  readonly name: string;
  readonly detail: string;
}

export interface DoctorArgs {
  readonly live: boolean;
  readonly network: "testnet" | "public";
}

export type ParseDoctorResult =
  | { readonly ok: true; readonly value: DoctorArgs }
  | { readonly ok: false; readonly error: string };

export function parseDoctorArgs(args: readonly string[]): ParseDoctorResult {
  let live = false;
  let network: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === "--live") live = true;
    else if (arg === "--network") network = args[++i] ?? "";
    else if (arg.startsWith("--network=")) network = arg.slice("--network=".length);
    else return { ok: false, error: `error: unexpected argument "${arg}"\n${DOCTOR_USAGE}` };
  }
  if (network !== undefined && network !== "testnet" && network !== "public") {
    return {
      ok: false,
      error: `error: --network must be "testnet" or "public" (got "${network}")`,
    };
  }
  if (network !== undefined && !live) {
    return { ok: false, error: "error: --network only applies with --live" };
  }
  return { ok: true, value: { live, network: network ?? "testnet" } };
}

/** Everything the checks touch, so tests can run them without a network or database. */
export interface DoctorDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly nodeVersion?: string;
  readonly fetch?: typeof fetch;
  readonly pingDatabase?: (connectionString: string) => Promise<void>;
}

function checkNode(version: string): DoctorCheck {
  const major = Number.parseInt(version, 10);
  return major >= MIN_NODE_MAJOR
    ? { status: "PASS", name: "Node.js", detail: version }
    : {
        status: "FAIL",
        name: "Node.js",
        detail: `${version} is too old; install ${MIN_NODE_MAJOR} or later`,
      };
}

function checkManifests(dir: string): DoctorCheck[] {
  const name = "manifests";
  let loaded;
  try {
    loaded = loadCorridorsFromDir(dir);
  } catch {
    return [
      { status: "FAIL", name, detail: `cannot read directory "${dir}" (CORRIDORS_DIR)` },
    ];
  }
  const checks: DoctorCheck[] = loaded.skipped.map(({ file, reason }) => ({
    status: "FAIL",
    name,
    detail: `${file}: ${reason}`,
  }));
  if (loaded.corridors.length > 0) {
    checks.unshift({
      status: "PASS",
      name,
      detail: `${loaded.corridors.length} valid in ${dir}`,
    });
  } else if (checks.length === 0) {
    checks.push({ status: "FAIL", name, detail: `no *.corridor.yaml files in ${dir}` });
  }
  return checks;
}

/** Mirrors how examples/run-service.ts picks a signer. */
function checkSigner(env: NodeJS.ProcessEnv): DoctorCheck {
  const kind = env.CORRIDOR_SIGNER || "local";
  if (kind === "vault") {
    const missing = ["VAULT_ADDR", "VAULT_TOKEN", "VAULT_TRANSIT_KEY"].filter((v) => !env[v]);
    return missing.length === 0
      ? { status: "PASS", name: "signer", detail: "vault, all settings present" }
      : {
          status: "FAIL",
          name: "signer",
          detail: `CORRIDOR_SIGNER=vault needs ${missing.join(", ")}`,
        };
  }
  if (kind !== "local") {
    return {
      status: "FAIL",
      name: "signer",
      detail: 'CORRIDOR_SIGNER must be "local" or "vault"',
    };
  }
  const name = "CORRIDOR_SIGNER_SECRET";
  if (!env[name]) {
    return { status: "WARN", name, detail: "not set; needed to pay (canary, serve)" };
  }
  try {
    const { publicKey } = LocalKeypairSigner.fromSecret(env[name]);
    return { status: "PASS", name, detail: `set, for account ${publicKey}` };
  } catch {
    // The error is dropped on purpose: it could quote the value.
    return { status: "FAIL", name, detail: "set, but not a valid Stellar secret key (S…)" };
  }
}

/** The part of a URL that is safe to print: no credentials, path or query. */
function safeOrigin(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  const { protocol, host } = new URL(url);
  return protocol === "https:" || protocol === "http:" ? `${protocol}//${host}` : undefined;
}

function checkUrl(name: string, value: string | undefined): DoctorCheck {
  if (!value) return { status: "PASS", name, detail: "not set; using the network's default" };
  const origin = safeOrigin(value);
  return origin
    ? { status: "PASS", name, detail: `set (${origin})` }
    : { status: "FAIL", name, detail: "set, but not an http(s) URL" };
}

function checkOptional(name: string, value: string | undefined, unset: string): DoctorCheck {
  return value
    ? { status: "PASS", name, detail: "set" }
    : { status: "WARN", name, detail: `not set; ${unset}` };
}

function describeError(e: unknown): string {
  // fetch() says only "fetch failed" and keeps the reason in `cause`; a refused
  // localhost connection is an AggregateError with a code and no message.
  const source = e instanceof Error && e.cause instanceof Error ? e.cause : e;
  const { message, code } = source as { message?: string; code?: string };
  return redactSecrets(message || code || String(source));
}

async function live(name: string, check: () => Promise<string>): Promise<DoctorCheck> {
  try {
    return { status: "PASS", name, detail: await check() };
  } catch (e) {
    return { status: "FAIL", name, detail: describeError(e) };
  }
}

function assertNetwork(actual: unknown, expected: StellarEndpoints, network: string): void {
  if (actual === expected.networkPassphrase) return;
  throw new Error(
    typeof actual === "string"
      ? `serves "${actual}", not ${network}; check the URL or --network`
      : "answered, but not like a Stellar endpoint",
  );
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body: unknown = await response.json().catch(() => undefined);
  return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
}

async function pingHorizon(
  get: typeof fetch,
  endpoints: StellarEndpoints,
  network: string,
): Promise<string> {
  const response = await get(endpoints.horizonUrl, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await readJson(response);
  assertNetwork(body.network_passphrase, endpoints, network);
  return `${safeOrigin(endpoints.horizonUrl)} is up, ledger ${String(body.history_latest_ledger)}`;
}

async function pingRpc(
  get: typeof fetch,
  endpoints: StellarEndpoints,
  network: string,
): Promise<string> {
  const call = async (method: string): Promise<Record<string, unknown>> => {
    const response = await get(endpoints.rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await readJson(response);
    const error = body.error as { message?: unknown } | undefined;
    if (error) throw new Error(`${method}: ${String(error.message)}`);
    return (body.result ?? {}) as Record<string, unknown>;
  };
  const [info, health] = await Promise.all([call("getNetwork"), call("getHealth")]);
  assertNetwork(info.passphrase, endpoints, network);
  if (health.status !== "healthy") throw new Error(`reports status ${String(health.status)}`);
  return `${safeOrigin(endpoints.rpcUrl)} is healthy, ledger ${String(health.latestLedger)}`;
}

async function pingPostgres(connectionString: string): Promise<void> {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString, connectionTimeoutMillis: TIMEOUT_MS });
  try {
    await pool.query("SELECT 1");
  } finally {
    await pool.end();
  }
}

export async function runDoctor(
  args: DoctorArgs,
  deps: DoctorDeps = {},
): Promise<DoctorCheck[]> {
  const env = deps.env ?? process.env;
  const horizon = checkUrl("HORIZON_URL", env.HORIZON_URL);
  const rpc = checkUrl("SOROBAN_RPC_URL", env.SOROBAN_RPC_URL);
  const checks = [
    checkNode(deps.nodeVersion ?? process.versions.node),
    ...checkManifests(env.CORRIDORS_DIR || "corridors"),
    checkSigner(env),
    horizon,
    rpc,
    checkOptional("DATABASE_URL", env.DATABASE_URL, "runs are kept in memory only"),
    checkOptional("CORRIDOR_API_KEYS", env.CORRIDOR_API_KEYS, "the service has no auth"),
  ];
  if (!args.live) return checks;

  const get = deps.fetch ?? fetch;
  const ping = deps.pingDatabase ?? pingPostgres;
  const endpoints = stellarEndpoints(args.network, env);
  const pending: Promise<DoctorCheck>[] = [];
  // A URL that already failed above has nothing to contact.
  if (horizon.status !== "FAIL") {
    pending.push(live("Horizon", () => pingHorizon(get, endpoints, args.network)));
  }
  if (rpc.status !== "FAIL") {
    pending.push(live("Soroban RPC", () => pingRpc(get, endpoints, args.network)));
  }
  const databaseUrl = env.DATABASE_URL;
  if (databaseUrl) {
    pending.push(live("Postgres", () => ping(databaseUrl).then(() => "connected")));
  }
  return [...checks, ...(await Promise.all(pending))];
}

export function formatDoctor(checks: readonly DoctorCheck[]): string {
  const width = Math.max(...checks.map((c) => c.name.length));
  const count = (status: CheckStatus) => checks.filter((c) => c.status === status).length;
  return [
    ...checks.map((c) => `${c.status}  ${c.name.padEnd(width)}  ${c.detail}`),
    "",
    `${count("PASS")} passed, ${count("WARN")} warnings, ${count("FAIL")} failed`,
  ].join("\n");
}

/** `corridor doctor`: 0 = nothing failed (warnings allowed), 1 = a check failed, 2 = usage. */
export async function doctorCommand(argv: readonly string[]): Promise<number> {
  const parsed = parseDoctorArgs(argv);
  if (!parsed.ok) {
    console.error(parsed.error);
    return 2;
  }
  const checks = await runDoctor(parsed.value);
  console.log(formatDoctor(checks));
  if (!parsed.value.live) {
    console.log(
      "Connections were not tested; add --live to contact Horizon, RPC and Postgres.",
    );
  }
  // The likeliest surprise: the file is filled in, but nothing here reads it.
  const envFile = [".env.local", ".env"].find((file) => existsSync(file));
  if (envFile) {
    console.log(`${envFile} is not loaded automatically; export its variables first.`);
  }
  return checks.some((c) => c.status === "FAIL") ? 1 : 0;
}
