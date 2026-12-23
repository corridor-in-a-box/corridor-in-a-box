// Where the engine hands the receipts it collects (RFC 0005). The engine never
// decides how receipts are kept: a database table, an object store, or the
// on-chain receipts contract are all a `ReceiptSink` behind this port, injected
// on `EngineDeps.receipts` the same way `Metrics` is.

import type { Receipt, ReceiptContractClient } from "@corridor/receipts";
import type { StoredRun } from "./idempotency";
import type { AuditSink, Logger } from "./observability";

/**
 * Receives each receipt the engine collects for a run. Implementations must
 * store receipts append-only and keep `receipt.evidence.rawBody` byte for byte:
 * the signature covers those exact bytes, so a re-serialised body no longer
 * verifies.
 */
export interface ReceiptSink {
  record(receipt: Receipt): Promise<void> | void;
}

/** Discards everything. The default when `EngineDeps.receipts` is omitted. */
export const noopReceiptSink: ReceiptSink = { record() {} };

/** Keeps receipts in memory, in the order recorded. For tests and examples. */
export class InMemoryReceiptSink implements ReceiptSink {
  readonly receipts: Receipt[] = [];
  record(receipt: Receipt): void {
    this.receipts.push(receipt);
  }
}

/**
 * Stores a run's receipt and writes it to the append-only audit trail (#924).
 * Call this, not `sink.record()`, when the receipt belongs to a run.
 *
 * The run is only read: its state and version do not change, so this is safe
 * while the run is still executing. The receipt is stored first, so the trail
 * never names one that was not kept. Recording the same receipt again at the
 * same version adds no second entry to a Postgres trail.
 */
export async function recordRunReceipt(
  deps: {
    readonly receipts?: ReceiptSink;
    readonly audit?: AuditSink;
    readonly now?: () => number;
  },
  run: Pick<StoredRun, "idempotencyKey" | "corridorId" | "state" | "version">,
  receipt: Receipt,
): Promise<void> {
  await deps.receipts?.record(receipt);
  await deps.audit?.record({
    idempotencyKey: run.idempotencyKey,
    corridorId: run.corridorId,
    from: run.state,
    to: run.state,
    version: run.version,
    at: (deps.now ?? Date.now)(),
    receiptId: receipt.id,
    receiptProvenance: receipt.provenance,
    receiptStatus: receipt.status,
  });
}

/** Runs whose receipt is still to be published, kept across restarts (#930). */
export interface ReceiptOutbox {
  add(idempotencyKey: string): Promise<void>;
  remove(idempotencyKey: string): Promise<void>;
  list(): Promise<string[]>;
}

export class InMemoryReceiptOutbox implements ReceiptOutbox {
  private readonly keys = new Set<string>();
  async add(idempotencyKey: string): Promise<void> {
    this.keys.add(idempotencyKey);
  }
  async remove(idempotencyKey: string): Promise<void> {
    this.keys.delete(idempotencyKey);
  }
  async list(): Promise<string[]> {
    return [...this.keys];
  }
}

/**
 * Publishing completed runs' receipts on chain (#925). Off unless set on
 * `EngineDeps.publishReceipts`. `client` signs with the business's own key.
 */
export interface ReceiptPublishing {
  readonly client: ReceiptContractClient;
  /** Without it, a crash between completion and submission loses the publication. */
  readonly outbox?: ReceiptOutbox;
  /** The receipt collected for a run, or `undefined` when there is none. */
  find(run: StoredRun): Promise<Receipt | undefined> | Receipt | undefined;
}

/** Anchor statuses that end a transfer without success (#926). */
const UNSUCCESSFUL: readonly Receipt["status"][] = ["error", "refunded", "expired"];

/**
 * Never throws: a failed publication is logged and leaves the run as it was.
 * Only an anchor-signed receipt is submitted, and for a run that did not
 * complete, only one that says so.
 */
export async function publishRunReceipt(
  publishing: ReceiptPublishing | undefined,
  run: StoredRun,
  logger: Logger,
): Promise<void> {
  if (!publishing) return;
  const fields = { idempotencyKey: run.idempotencyKey, corridorId: run.corridorId };
  try {
    const receipt = await publishing.find(run);
    if (receipt?.provenance !== "anchor-signed") return;
    if (run.state !== "completed" && !UNSUCCESSFUL.includes(receipt.status)) return;
    const result = await publishing.client.submit(receipt);
    // Accepted, or refused for good (a duplicate, an unbound key): done either way.
    if (result.ok || result.error.code === "REJECTED") {
      await publishing.outbox?.remove(run.idempotencyKey);
    }
    if (result.ok) {
      logger.log("info", "corridor.receipt.published", {
        ...fields,
        receiptId: receipt.id,
        txHash: result.value.txHash,
      });
    } else {
      logger.log("warn", "corridor.receipt.publish_failed", {
        ...fields,
        receiptId: receipt.id,
        error: `${result.error.code}: ${result.error.message}`,
      });
    }
  } catch (cause) {
    logger.log("warn", "corridor.receipt.publish_failed", {
      ...fields,
      error: cause instanceof Error ? cause.message : String(cause),
    });
  }
}

/** Marks a run before it completes. Never throws: the payment matters more. */
export async function markReceiptPending(
  publishing: ReceiptPublishing | undefined,
  run: StoredRun,
  logger: Logger,
): Promise<void> {
  try {
    await publishing?.outbox?.add(run.idempotencyKey);
  } catch (cause) {
    logger.log("warn", "corridor.receipt.outbox_failed", {
      idempotencyKey: run.idempotencyKey,
      error: cause instanceof Error ? cause.message : String(cause),
    });
  }
}

/**
 * Publishes what a crash or an outage left behind. Call it at start-up. A run
 * not yet terminal is left for the engine's own resume.
 */
export async function resumePendingReceipts(
  publishing: ReceiptPublishing,
  runs: { get(idempotencyKey: string): Promise<StoredRun | undefined> },
  logger: Logger,
): Promise<void> {
  for (const key of (await publishing.outbox?.list()) ?? []) {
    const run = await runs.get(key);
    if (run?.state === "completed") await publishRunReceipt(publishing, run, logger);
    else if (!run || run.state === "failed" || run.state === "refunded") {
      await publishing.outbox?.remove(key);
    }
  }
}
