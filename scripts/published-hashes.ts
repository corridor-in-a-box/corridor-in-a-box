// Finds every Stellar transaction hash this repository publishes and re-reads
// each one from Horizon (#954). Rule: never present unverified on-chain claims.
//
// Used by scripts/verify-published-hashes.ts, which CI runs with plain
// `node --experimental-strip-types` and no install, so this file must stay free
// of packages, path aliases and anything type stripping cannot erase.
//
// Horizon rather than RPC: RPC keeps transactions for days, and the docs cite
// ones that are months old.

export type Network = "testnet" | "public";

export const HORIZON: Record<Network, string> = {
  testnet: "https://horizon-testnet.stellar.org",
  public: "https://horizon.stellar.org",
};

export interface PublishedHash {
  hash: string;
  network: Network;
  /** Every `file:line` (or `file:json.path`) that publishes it. */
  sources: string[];
}

export interface Scan {
  hashes: PublishedHash[];
  /** Transaction references that are not a 64-char hash, so cannot be checked. */
  malformed: { value: string; source: string }[];
  /** 64-char hex in prose that nothing labels as a transaction or a digest. */
  unlabelled: { value: string; source: string }[];
}

export interface SourceFile {
  path: string;
  text: string;
}

const HASH = /^[0-9a-f]{64}$/i;

/**
 * JSON fields that hold a transaction hash. Named, not guessed from the value:
 * the same files hold wasm hashes and receipt ids, which are 64-char hex too.
 * `stellarTransactionId` is the receipt's field (RFC 0005, section 1).
 */
const TX_FIELDS = new Set([
  "txHash",
  "txHashes",
  "stellarTxHash",
  "stellar_tx_hash",
  "stellarTransactionId",
  "stellar_transaction_id",
]);

const isNetwork = (value: unknown): value is Network =>
  value === "testnet" || value === "public";

type Found = (value: string, network: Network, source: string) => void;

function scanMarkdown(file: SourceFile, found: Found, scan: Scan): void {
  const lines = file.text.split(/\r?\n/);
  const linked = new Set<string>();
  // An explorer or Horizon link names its network. Eight hex digits is enough to
  // tell a cut-off hash from a placeholder such as `/tx/<hash>`.
  const link =
    /(?:stellar\.expert\/explorer\/(testnet|public)\/tx|(horizon(?:-testnet)?)\.stellar\.org\/transactions)\/([0-9a-f]{8,})/gi;

  lines.forEach((line, i) => {
    for (const [, explorer, horizon, value] of line.matchAll(link)) {
      const network = (explorer ?? horizon)!.toLowerCase();
      linked.add(value!.toLowerCase());
      found(
        value!,
        network === "public" || network === "horizon" ? "public" : "testnet",
        `${file.path}:${i + 1}`,
      );
    }
  });

  lines.forEach((line, i) => {
    for (const match of line.matchAll(/(?<![0-9a-z])[0-9a-f]{64}(?![0-9a-z])/gi)) {
      const value = match[0];
      if (linked.has(value.toLowerCase())) continue;
      const source = `${file.path}:${i + 1}`;
      // The closest label before the hash decides what it is.
      const label = [
        ...line
          .slice(0, match.index)
          .matchAll(/\b(?:(tx|transaction)|sha-?256|wasm|checksum)\b/gi),
      ].at(-1);
      if (!label) scan.unlabelled.push({ value, source });
      else if (label[1]) found(value, "testnet", source);
    }
  });
}

function scanJson(file: SourceFile, found: Found): void {
  const walk = (node: unknown, path: string, network: Network, isTx: boolean): void => {
    if (typeof node === "string") {
      if (isTx) found(node, network, `${file.path}:${path}`);
    } else if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${path}[${i}]`, network, isTx));
    } else if (typeof node === "object" && node !== null) {
      const own = (node as { network?: unknown }).network;
      const here = isNetwork(own) ? own : network;
      for (const [key, value] of Object.entries(node)) {
        // contracts/deployments.json groups its entries under the network name.
        walk(
          value,
          path ? `${path}.${key}` : key,
          isNetwork(key) ? key : here,
          TX_FIELDS.has(key),
        );
      }
    }
  };
  walk(JSON.parse(file.text), "", "testnet", false);
}

/** Every transaction hash in `files`, once per network, with all its sources. */
export function scanFiles(files: readonly SourceFile[]): Scan {
  const scan: Scan = { hashes: [], malformed: [], unlabelled: [] };
  const byKey = new Map<string, PublishedHash>();
  const found: Found = (value, network, source) => {
    if (!HASH.test(value)) {
      scan.malformed.push({ value, source });
      return;
    }
    const hash = value.toLowerCase();
    const key = `${network}:${hash}`;
    const entry = byKey.get(key) ?? { hash, network, sources: [] };
    if (!entry.sources.includes(source)) entry.sources.push(source);
    byKey.set(key, entry);
  };
  for (const file of files) {
    if (file.path.endsWith(".json")) scanJson(file, found);
    else scanMarkdown(file, found, scan);
  }
  scan.hashes = [...byKey.values()];
  return scan;
}

export type CheckResult =
  /** `successful` is false for a transaction the ledger holds as failed. */
  | { status: "found"; ledger: number; successful: boolean }
  | { status: "missing" }
  /** Horizon gave no usable answer: not proof the hash is wrong, nor that it is right. */
  | { status: "unchecked"; reason: string };

export interface CheckOptions {
  fetch?: typeof fetch;
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Read one hash from Horizon. Only a 404 is "missing"; 429, 5xx and network errors retry. */
export async function checkHash(
  { hash, network }: Pick<PublishedHash, "hash" | "network">,
  options: CheckOptions = {},
): Promise<CheckResult> {
  const get = options.fetch ?? fetch;
  const attempts = options.attempts ?? 4;
  const sleep = options.sleep ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));

  let reason = "";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let retryAfter = 0;
    try {
      const response = await get(`${HORIZON[network]}/transactions/${hash}`, {
        signal: AbortSignal.timeout(20_000),
      });
      if (response.status === 404) return { status: "missing" };
      if (response.ok) {
        const body = (await response.json()) as {
          hash?: unknown;
          ledger?: unknown;
          successful?: unknown;
        };
        if (
          body.hash === hash &&
          typeof body.ledger === "number" &&
          typeof body.successful === "boolean"
        ) {
          return { status: "found", ledger: body.ledger, successful: body.successful };
        }
        return { status: "unchecked", reason: "Horizon answered with something else" };
      }
      reason = `HTTP ${response.status}`;
      if (response.status !== 429 && response.status < 500) break;
      retryAfter = Number(response.headers.get("retry-after")) || 0;
    } catch (e) {
      reason = e instanceof Error ? e.message : String(e);
    }
    if (attempt < attempts) {
      await sleep(Math.min(Math.max(retryAfter * 1000, 1000 * 2 ** (attempt - 1)), 60_000));
    }
  }
  return { status: "unchecked", reason };
}

/** Check every hash, a few at a time, returning results in input order. */
export async function checkAll(
  hashes: readonly PublishedHash[],
  options: CheckOptions & { concurrency?: number } = {},
): Promise<{ entry: PublishedHash; result: CheckResult }[]> {
  const results: { entry: PublishedHash; result: CheckResult }[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < hashes.length) {
      const i = next++;
      results[i] = { entry: hashes[i]!, result: await checkHash(hashes[i]!, options) };
    }
  };
  await Promise.all(Array.from({ length: options.concurrency ?? 5 }, worker));
  return results;
}
