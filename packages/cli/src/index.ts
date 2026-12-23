#!/usr/bin/env node
// corridor — a tiny CLI to validate manifests, dry-run the plan offline, drive
// live gated canary payments through the real stack, and look after the circuit
// breakers.
//
//   corridor validate <file.corridor.yaml>
//   corridor plan     <file.corridor.yaml> [--json] [--registry [--network <testnet|public>]]
//   corridor diff     <old.corridor.yaml> <new.corridor.yaml>
//   corridor canary   <file.corridor.yaml> --amount <amount> [--network <public|testnet>] [--dry-run]
//   corridor breaker  status [corridorId]
//   corridor breaker  reset <corridorId> --reason "…"
//   corridor routes   --amount <amount> --to <asset> --country <CC> [--network <testnet|public>] [--offline] [--json]
//   corridor doctor   [--live [--network <testnet|public>]]
//
// `plan` is the cheap pre-flight: it tells you whether a corridor is actually
// runnable (does the dest anchor expose SEP-31? a SEP-38 quote server?) before
// you ever touch the network. `--registry` opts in to one network read: the dest
// anchor's on-chain attestation, printed beside the manifest's own claim.
//
// `diff` compares two versions of a manifest by meaning and exits 3 when a
// security-critical field changed, so CI can ask for a second look. See ./diff.ts.
//
// `canary` drives one tiny real payment through the full, gated stack:
// Sep31Adapter + StellarSettlementSubmitter + the default gate + RegistryRouteResolver.
// With --dry-run it stops after the pre-settle gate and never submits a payment.
//
// `breaker` is the other end: when a lane has halted itself, someone has to look
// at why and then say so in writing before it will take money again. See
// docs/operations.md.
//
// `doctor` checks this machine's setup: Node, the manifests, the environment and,
// with --live, that Horizon, RPC and Postgres answer. See ./doctor.ts.

import { readFileSync } from "node:fs";
import {
  detectDeprecatedManifestFields,
  loadCorridor,
  parseYaml,
  type Corridor,
} from "@corridor/manifest";
import { isSettleableAmount } from "@corridor/types";
import {
  PostgresIdempotencyStore,
  PostgresReceiptStore,
  migrate,
  type CorridorHealthStore,
} from "@corridor/engine";
import { newCommand } from "./new.js";
import {
  RESOLVE_USAGE,
  listHeldRuns,
  parseListArgs,
  parseResolveArgs,
  resolveHeldRun,
} from "./runs.js";
import { SorobanReceiptContractClient } from "@corridor/receipts";
import {
  parseReceiptArgs,
  RECEIPT_USAGE,
  showReceipt,
  submitReceipt,
  type ReceiptArgs,
} from "./receipt.js";
import { AccountInspector, LocalKeypairSigner } from "@corridor/stellar";
import { finalizeCanary } from "./proof.js";
import { EXIT_NOT_COMPLETED, executeCanary } from "./wire.js";
import {
  BREAKER_USAGE,
  currentUser,
  formatBreakerRecord,
  formatBreakerReset,
  formatBreakerTable,
  formatBreakerWatch,
  openBreakerSession,
  parseBreakerArgs,
  type BreakerCommand,
} from "./breaker";
import {
  formatProfileValidation,
  loadAndValidateProfile,
  parseProfileArgs,
} from "./profile.js";
import { doctorCommand } from "./doctor.js";
import { diffCorridors, formatCorridorDiff, hasCriticalChange } from "./diff";
import { evaluateManifestDeprecations, formatLintResult, lintCorridor } from "./lint";
import { buildPlan, formatPlan, parsePlanArgs, type Plan, type PlanArgs } from "./plan.js";
import {
  formatRegistryCheck,
  runRegistryCheck,
  type RegistryNetwork,
} from "./plan-registry.js";
import { routesCommand } from "./routes.js";
import { defaultReceiptsDeployment, keysCommand } from "./keys.js";
import { receiptsCommand } from "./receipts-list.js";
import { receiptCommand as receiptVerifyCommand } from "./receipt-verify.js";

/** The first line is the main usage text; the breaker help follows it. */
const USAGE = [
  "usage: corridor <validate|plan|lint|canary|new> <file.corridor.yaml|domain> [options] | runs list --state held | resolve <key> --outcome <outcome> --note <text>",
  "       corridor plan <file.corridor.yaml> [--json] [--registry [--network testnet|public]]",
  "       corridor diff <old.corridor.yaml> <new.corridor.yaml>",
  "       corridor profile validate <file.json> [--json]",
  "       corridor routes --amount <amount> --to <asset> --country <CC> [--from <asset>] [--labels …] [--network testnet|public] [--dir <dir>] [--offline] [--json]",
  "       corridor doctor [--live [--network testnet|public]]",
  '       corridor breaker <status [corridorId] | reset <corridorId> --reason "…">',
  "       corridor new <domain> [--from-registry] [--source-asset <asset>] [--network <public|testnet>] [--out <file>] [--allow-not-runnable]",
  "       corridor new --from-registry <domain> [options]",
  "       corridor simulate <file.corridor.yaml> --amount <amount> [--json]",
  "       corridor keys check <domain> [--contract <C...>] [--network <testnet|public>] [--rpc <url>] [--json]",
  "       corridor receipts list --anchor <domain> [--limit <n>] [--contract <C...>] [--network <testnet|public>] [--rpc <url>] [--json]",
  "       corridor receipt verify <file|hash> [--key <G...>] [--offline] [--contract <C...>] [--network <testnet|public>] [--rpc <url>] [--json]",
  "       corridor completion <bash|zsh|fish>",
  "       corridor receipt show <runId> [--anchor <domain>] [--json]",
  "       corridor receipt submit <runId> [--anchor <domain>] [--dry-run] [--network testnet|public] [--contract <C...>] [--rpc <url>]",
  "",
  "corridor breaker — inspect and reopen halted lanes (reads DATABASE_URL):",
  BREAKER_USAGE,
].join("\n");

// 0 = fine, 1 = it ran and failed, 2 = you asked for something impossible.
const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
/** `diff` only: both manifests are valid and a security-critical field changed. */
const EXIT_CRITICAL_CHANGE = 3;

async function main(argv: string[]): Promise<number> {
  const [cmd] = argv;
  if (cmd === "runs") {
    const parsed = parseListArgs(argv.slice(1));
    return parsed ? withStore((store) => listHeldRuns(store, parsed)) : 2;
  }
  if (cmd === "resolve") return resolveCommand(argv.slice(1));
  if (cmd === "breaker") return breakerCommand(argv.slice(1));
  if (cmd === "new") return newCommand(argv.slice(1));
  if (cmd === "profile") return profileCommand(argv.slice(1));
  if (cmd === "routes") return routesCommand(argv.slice(1));
  if (cmd === "simulate") return simulateCommand(argv.slice(1));
  if (cmd === "doctor") return doctorCommand(argv.slice(1));
  if (cmd === "completion") return completionCommand(argv.slice(1));
  if (cmd === "diff") return diffCommand(argv.slice(1));
  if (cmd === "keys") return keysCommand(argv.slice(1));
  if (cmd === "receipts") return receiptsCommand(argv.slice(1));
  if (cmd === "receipt") return receiptCommand(argv.slice(1));
  if (!cmd || (cmd !== "validate" && cmd !== "plan" && cmd !== "lint" && cmd !== "canary")) {
    console.error(USAGE);
    return EXIT_USAGE;
  }

  if (cmd === "canary") {
    let file: string | undefined;
    let amount: string | undefined;
    let network: string | undefined;
    let skipDoctor = false;
    let write = false;
    let dryRun = false;

    const rest = argv.slice(1);
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (arg === "--amount") {
        if (i + 1 >= rest.length || rest[i + 1].startsWith("--")) {
          console.error("error: --amount requires a value");
          return 2;
        }
        amount = rest[++i];
      } else if (arg.startsWith("--amount=")) {
        amount = arg.slice("--amount=".length);
      } else if (arg === "--network") {
        if (i + 1 >= rest.length || rest[i + 1].startsWith("--")) {
          console.error("error: --network requires a value");
          return 2;
        }
        network = rest[++i];
      } else if (arg.startsWith("--network=")) {
        network = arg.slice("--network=".length);
      } else if (arg === "--skip-doctor") {
        skipDoctor = true;
      } else if (arg === "--write") {
        write = true;
      } else if (arg === "--dry-run") {
        dryRun = true;
      } else if (arg.startsWith("--")) {
        console.error(`error: unknown option "${arg}"`);
        return 2;
      } else {
        if (!file) {
          file = arg;
        } else {
          console.error(`error: unexpected argument "${arg}"`);
          return 2;
        }
      }
    }

    if (!file) {
      console.error(
        "usage: corridor canary <file.corridor.yaml> --amount <amount> [--network <public|testnet>] [--write | --dry-run]",
      );
      return 2;
    }

    if (dryRun && write) {
      console.error("error: --write records a completed payment; a --dry-run makes none");
      return 2;
    }

    if (amount === undefined || amount === "") {
      console.error("error: --amount <amount> is required for canary");
      return 2;
    }

    if (!isSettleableAmount(amount)) {
      console.error(`error: --amount must be a positive decimal amount (got "${amount}")`);
      return 2;
    }

    if (network !== undefined && network !== "public" && network !== "testnet") {
      console.error(`error: --network must be "public" or "testnet" (got "${network}")`);
      return 2;
    }

    const loaded = loadCorridor(file);
    if (!loaded.ok) {
      console.error(`✗ ${loaded.error.code}: ${loaded.error.message}`);
      return 1;
    }

    const runResult = await executeCanary(loaded.value, {
      amount,
      network,
      skipDoctor,
      dryRun,
    });
    if (runResult.exitCode !== 0 || !runResult.run || !runResult.settlement) {
      return runResult.exitCode;
    }

    // Re-read the settlement from Horizon and print the proof block it earned;
    // with --write also record it in the manifest (comments preserved). A run
    // that did not complete returned above, so the file stays byte-identical.
    const finalized = await finalizeCanary({
      result: runResult.run,
      settlement: runResult.settlement,
      corridor: loaded.value,
      verifier: new AccountInspector({ horizonUrl: runResult.horizonUrl }),
      manifestPath: file,
      write,
    });
    if (!finalized.ok) {
      console.error(
        `✗ canary proof rejected: ${finalized.error.code} — ${finalized.error.message}`,
      );
      return EXIT_NOT_COMPLETED;
    }
    console.log(`\nproof (chain-verified):\n${finalized.value.yaml}`);
    if (finalized.value.written) console.log(`wrote proof to ${file}`);
    return 0;
  }

  let file: string | undefined = argv[1];
  let json = false;
  let strict = false;
  let planArgs: Extract<PlanArgs, { ok: true }> | undefined;
  if (cmd === "plan") {
    const parsed = parsePlanArgs(argv.slice(1));
    if (!parsed.ok) {
      console.error(parsed.error);
      return EXIT_USAGE;
    }
    file = parsed.file;
    json = parsed.json;
    planArgs = parsed;
  } else if (cmd === "lint") {
    const rest = argv.slice(1);
    strict = rest.includes("--strict");
    json = rest.includes("--json");
    const unknownFlag = rest.find(
      (a) => a.startsWith("--") && a !== "--strict" && a !== "--json",
    );
    if (unknownFlag) {
      console.error(`unknown option for corridor lint: ${unknownFlag}`);
      return EXIT_USAGE;
    }
    file = rest.find((a) => !a.startsWith("--"));
  }
  if (!file) {
    console.error(
      cmd === "lint"
        ? "usage: corridor lint <file.corridor.yaml> [--strict] [--json]"
        : `usage: corridor ${cmd} <file.corridor.yaml>`,
    );
    return EXIT_USAGE;
  }

  const loaded = loadCorridor(file);
  if (!loaded.ok) {
    console.error(`✗ ${loaded.error.code}: ${loaded.error.message}`);
    return EXIT_FAILED;
  }
  const c = loaded.value;

  if (cmd === "validate") {
    console.log(`✓ ${file} is a valid corridor manifest (id="${c.id}")`);
    return EXIT_OK;
  }

  if (cmd === "lint") {
    try {
      const raw = parseYaml(readFileSync(file, "utf8"));
      const deprecations = evaluateManifestDeprecations(detectDeprecatedManifestFields(raw), {
        strict,
      });
      const result = await lintCorridor(c);
      const passed = result.ok && deprecations.exitCode === 0;
      if (json) {
        console.log(
          JSON.stringify(
            { ...result, ok: passed, deprecations: deprecations.warnings },
            null,
            2,
          ),
        );
        return passed ? EXIT_OK : EXIT_FAILED;
      }
      const output = formatLintResult(result);
      if (deprecations.warnings.length > 0) {
        (strict ? console.error : console.warn)(deprecations.output);
      }
      if (passed) {
        console.log(output);
        return EXIT_OK;
      }
      if (!result.ok) console.error(output);
      else console.log(output);
      return EXIT_FAILED;
    } catch (e) {
      console.error(
        `✗ ${c.id} (${c.dest.endpoints.home_domain}): ${e instanceof Error ? e.message : String(e)}`,
      );
      return EXIT_FAILED;
    }
  }

  const plan = buildPlan(c);
  if (planArgs?.registry) return planWithRegistry(c, plan, planArgs.network, json);
  console.log(json ? JSON.stringify(plan, null, 2) : formatPlan(c, plan));
  return EXIT_OK;
}

function diffCommand(argv: string[]): number {
  const [oldFile, newFile] = argv;
  if (!oldFile || !newFile || argv.length > 2 || argv.some((a) => a.startsWith("--"))) {
    console.error("usage: corridor diff <old.corridor.yaml> <new.corridor.yaml>");
    return EXIT_USAGE;
  }
  const before = loadCorridor(oldFile);
  const after = loadCorridor(newFile);
  if (!before.ok || !after.ok) {
    for (const [file, loaded] of [
      [oldFile, before],
      [newFile, after],
    ] as const) {
      if (!loaded.ok) {
        console.error(`✗ ${file}: ${loaded.error.code}: ${loaded.error.message}`);
      }
    }
    return EXIT_FAILED;
  }
  const changes = diffCorridors(before.value, after.value);
  console.log(formatCorridorDiff(changes));
  return hasCriticalChange(changes) ? EXIT_CRITICAL_CHANGE : EXIT_OK;
}

/**
 * `plan --registry`: the offline plan, then the registry's view of the dest
 * anchor. Informational only, so a failed read is a warning on stderr and the
 * exit code stays whatever the offline plan would have returned.
 */
async function planWithRegistry(
  c: Corridor,
  plan: Plan,
  network: RegistryNetwork,
  json: boolean,
): Promise<number> {
  if (!json) console.log(formatPlan(c, plan));
  const result = await runRegistryCheck(c, network);
  if (!result.ok) console.error(`! ${result.warning}`);
  if (json) {
    const out = result.ok ? { ...plan, registry: result.check } : plan;
    console.log(JSON.stringify(out, null, 2));
  } else if (result.ok) {
    console.log(`\n${formatRegistryCheck(result.check)}`);
  }
  return EXIT_OK;
}

async function breakerCommand(argv: string[]): Promise<number> {
  const parsed = parseBreakerArgs(argv);
  if (!parsed.ok) {
    console.error(parsed.error);
    return EXIT_USAGE;
  }
  // Opened only after the arguments are known good, so a typo never reaches
  // for a database connection.
  const opened = await openBreakerSession();
  if (!opened.ok) {
    console.error(`✗ ${opened.error}`);
    return EXIT_FAILED;
  }
  const { store, close } = opened.session;
  try {
    const command = parsed.command;
    if (command.kind === "status") {
      return await breakerStatus(store, command);
    }
    if (command.kind === "watch") {
      const records = await store.list();
      console.log(
        formatBreakerWatch(records, { onlyHalted: command.onlyHalted, json: command.json }),
      );
      return EXIT_OK;
    }
    return await breakerReset(store, command);
  } finally {
    // The pool keeps the process alive, so this is not optional tidiness: an
    // unfinished pool would hang the command after it had printed its answer.
    await close();
  }
}

async function breakerStatus(
  store: CorridorHealthStore,
  command: { corridorId?: string },
): Promise<number> {
  if (command.corridorId === undefined) {
    console.log(formatBreakerTable(await store.list()));
    return EXIT_OK;
  }
  // A lane with no row is a legitimate answer ("nothing has failed here"), not
  // an error, so `status` exits 0 for it and says why it is empty.
  console.log(formatBreakerRecord(await store.get(command.corridorId), command.corridorId));
  return EXIT_OK;
}

async function breakerReset(
  store: CorridorHealthStore,
  command: Extract<BreakerCommand, { kind: "reset" }>,
): Promise<number> {
  const before = await store.get(command.corridorId);
  const by = currentUser();
  const record = await store.reset(command.corridorId, by, command.reason);
  console.log(formatBreakerReset(record, before?.state === "open"));
  return EXIT_OK;
}

async function openStore(): Promise<
  { store: PostgresIdempotencyStore; close: () => Promise<void> } | undefined
> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("✗ DATABASE_URL is required for corridor run operations");
    return undefined;
  }
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString });
  await migrate(pool);
  return { store: new PostgresIdempotencyStore(pool), close: () => pool.end() };
}

async function profileCommand(args: string[]): Promise<number> {
  const parsed = parseProfileArgs(args);
  if (!parsed.ok) {
    console.error(parsed.error);
    return EXIT_USAGE;
  }
  const result = loadAndValidateProfile(parsed.file);
  if (parsed.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(formatProfileValidation(parsed.file, result));
  } else {
    console.error(formatProfileValidation(parsed.file, result));
  }
  return result.ok ? EXIT_OK : EXIT_FAILED;
}

async function resolveCommand(args: string[]): Promise<number> {
  const parsed = parseResolveArgs(args);
  if (!parsed) {
    console.error(RESOLVE_USAGE);
    return 2;
  }
  const resolvedBy = process.env.CORRIDOR_OPERATOR_ID?.trim();
  if (!resolvedBy) {
    console.error("✗ CORRIDOR_OPERATOR_ID is required to record who resolved the run");
    return 1;
  }
  return withStore((store) => resolveHeldRun(store, parsed, resolvedBy));
}

async function receiptCommand(argv: string[]): Promise<number> {
  if (argv[0] === "verify") return receiptVerifyCommand(argv);
  const parsed = parseReceiptArgs(argv);
  if (!parsed) {
    console.error(RECEIPT_USAGE);
    return EXIT_USAGE;
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("✗ DATABASE_URL is required for corridor receipt");
    return EXIT_FAILED;
  }
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString });
  try {
    await migrate(pool);
    const stores = {
      runs: new PostgresIdempotencyStore(pool),
      receipts: new PostgresReceiptStore(pool),
    };
    if (parsed.subcommand === "show") return await showReceipt(parsed, stores);
    if (parsed.dryRun) return await submitReceipt(parsed, stores);
    const client = receiptContractClient(parsed);
    if (typeof client === "string") {
      console.error(`✗ ${client}`);
      return EXIT_USAGE;
    }
    return await submitReceipt(parsed, stores, client);
  } finally {
    await pool.end();
  }
}

/** The client that signs with the business's key, or what is missing. */
function receiptContractClient(args: ReceiptArgs): SorobanReceiptContractClient | string {
  const secret = process.env.CORRIDOR_SIGNER_SECRET;
  if (!secret) return "missing required env var CORRIDOR_SIGNER_SECRET";
  const deployment = defaultReceiptsDeployment(args.network);
  const contractId =
    args.contractId ?? process.env.CORRIDOR_RECEIPTS_CONTRACT_ID ?? deployment.contractId;
  if (!contractId) return `no receipts contract for ${args.network}; pass --contract`;
  return new SorobanReceiptContractClient({
    contractId,
    networkPassphrase: deployment.networkPassphrase,
    rpcUrl: args.rpcUrl ?? deployment.rpcUrl,
    signer: LocalKeypairSigner.fromSecret(secret),
    // Naming --network public is the decision to publish there.
    allowPublicNetwork: args.network === "public",
  });
}
async function withStore(
  fn: (store: PostgresIdempotencyStore) => Promise<number>,
): Promise<number> {
  const opened = await openStore();
  if (!opened) return 1;
  try {
    return await fn(opened.store);
  } finally {
    await opened.close();
  }
}

function simulateCommand(args: string[]): number {
  let file: string | undefined;
  let amount: string | undefined;
  let asJson = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--amount") {
      if (i + 1 >= args.length || args[i + 1]!.startsWith("--")) {
        console.error("error: --amount requires a value");
        return EXIT_USAGE;
      }
      amount = args[++i];
    } else if (arg.startsWith("--amount=")) {
      amount = arg.slice("--amount=".length);
    } else if (arg === "--json") {
      asJson = true;
    } else if (arg.startsWith("--")) {
      console.error(`error: unknown option "${arg}"`);
      return EXIT_USAGE;
    } else if (!file) {
      file = arg;
    } else {
      console.error(`error: unexpected argument "${arg}"`);
      return EXIT_USAGE;
    }
  }

  if (!file || !amount) {
    console.error("usage: corridor simulate <file.corridor.yaml> --amount <amount> [--json]");
    return EXIT_USAGE;
  }
  if (!isSettleableAmount(amount)) {
    console.error(`error: invalid --amount "${amount}" (expected a positive decimal string)`);
    return EXIT_USAGE;
  }

  const loaded = loadCorridor(file);
  if (!loaded.ok) {
    console.error(`✗ ${loaded.error.message}`);
    return EXIT_FAILED;
  }
  const corridor = loaded.value;
  const plan = buildPlan(corridor);

  // Strict no-op dry-run trace: zero on-chain submission.
  const steps = [
    {
      step: "quote",
      status: "simulated",
      detail: `${amount} ${corridor.source.asset} -> ${corridor.dest.asset} via ${corridor.dest.name}`,
    },
    {
      step: "comply",
      status: "simulated",
      detail: `${corridor.compliance.source_jurisdiction} -> ${corridor.compliance.dest_jurisdiction}`,
    },
    {
      step: "pre_settle_gate",
      status: plan.liveness.runnable ? "passed" : "warning",
      detail: plan.liveness.runnable
        ? "corridor manifest is runnable (dry-run only; no Stellar transaction submitted)"
        : `manifest warnings: ${plan.liveness.warnings.join("; ") || "not runnable"}`,
    },
    {
      step: "settle",
      status: "skipped_dry_run",
      detail: "no-op dry-run submitter: zero on-chain transactions submitted",
    },
  ];

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          corridorId: corridor.id,
          amount,
          asset: corridor.source.asset,
          dryRun: true,
          submittedOnChain: false,
          steps,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(
      `corridor simulate (dry-run) — ${corridor.id} (${amount} ${corridor.source.asset})`,
    );
    for (const s of steps) {
      console.log(`  [${s.status}] ${s.step}: ${s.detail}`);
    }
  }
  return EXIT_OK;
}

const COMPLETION_COMMANDS = [
  "validate",
  "plan",
  "lint",
  "canary",
  "new",
  "runs",
  "resolve",
  "breaker",
  "profile",
  "routes",
  "diff",
  "keys",
  "receipts",
  "receipt",
  "doctor",
  "completion",
] as const;

const COMPLETION_FLAGS: Record<string, readonly string[]> = {
  validate: [],
  plan: ["--json", "--registry", "--network"],
  lint: [],
  canary: ["--amount", "--network", "--skip-doctor", "--write", "--dry-run"],
  new: ["--from-registry", "--source-asset", "--network", "--out", "--allow-not-runnable"],
  runs: ["list", "--state"],
  resolve: ["--outcome", "--note"],
  breaker: ["status", "reset", "--reason"],
  profile: ["validate", "--json"],
  routes: [
    "--amount",
    "--to",
    "--country",
    "--from",
    "--labels",
    "--network",
    "--dir",
    "--offline",
    "--json",
  ],
  diff: [],
  keys: ["check", "--contract", "--network", "--rpc", "--json"],
  receipt: [
    "show",
    "submit",
    "verify",
    "--anchor",
    "--dry-run",
    "--key",
    "--offline",
    "--contract",
    "--network",
    "--rpc",
    "--json",
  ],
  doctor: ["--live", "--network"],
  completion: ["bash", "zsh", "fish"],
};

function generateCompletion(shell: "bash" | "zsh" | "fish"): string {
  const cmds = COMPLETION_COMMANDS.join(" ");
  if (shell === "bash") {
    const cases = Object.entries(COMPLETION_FLAGS)
      .map(
        ([cmd, flags]) =>
          `      ${cmd}) COMPREPLY=( $(compgen -W "${flags.join(" ")}" -- "$cur") ); return 0 ;;`,
      )
      .join("\n");
    return [
      "# bash completion for corridor",
      "_corridor_completions() {",
      '  local cur="${COMP_WORDS[COMP_CWORD]}"',
      '  local cmd="${COMP_WORDS[1]}"',
      "  if [[ $COMP_CWORD -eq 1 ]]; then",
      `    COMPREPLY=( $(compgen -W "${cmds}" -- "$cur") )`,
      "    return 0",
      "  fi",
      '  case "$cmd" in',
      cases,
      "  esac",
      "}",
      "complete -F _corridor_completions corridor",
      "",
    ].join("\n");
  }

  if (shell === "zsh") {
    const cmdList = COMPLETION_COMMANDS.map((c) => `'${c}'`).join(" ");
    const cases = Object.entries(COMPLETION_FLAGS)
      .map(
        ([cmd, flags]) => `    ${cmd}) _arguments ${flags.map((f) => `'${f}'`).join(" ")} ;;`,
      )
      .join("\n");
    return [
      "#compdef corridor",
      "_corridor() {",
      "  local -a commands",
      `  commands=(${cmdList})`,
      "  if (( CURRENT == 2 )); then",
      "    _describe 'command' commands",
      "    return",
      "  fi",
      '  case "$words[2]" in',
      cases,
      "  esac",
      "}",
      "compdef _corridor corridor",
      "",
    ].join("\n");
  }

  // fish
  const lines = [
    "# fish completion for corridor",
    ...COMPLETION_COMMANDS.map(
      (c) => `complete -c corridor -n "__fish_use_subcommand" -a "${c}"`,
    ),
    ...Object.entries(COMPLETION_FLAGS).flatMap(([cmd, flags]) =>
      flags.map((f) =>
        f.startsWith("--")
          ? `complete -c corridor -n "__fish_seen_subcommand_from ${cmd}" -l "${f.slice(2)}"`
          : `complete -c corridor -n "__fish_seen_subcommand_from ${cmd}" -a "${f}"`,
      ),
    ),
    "",
  ];
  return lines.join("\n");
}

function completionCommand(args: string[]): number {
  const [shell] = args;
  if (shell !== "bash" && shell !== "zsh" && shell !== "fish") {
    console.error("usage: corridor completion <bash|zsh|fish>");
    return EXIT_USAGE;
  }
  process.stdout.write(generateCompletion(shell));
  return EXIT_OK;
}

void main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    console.error(
      `✗ corridor command failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  });
