// Durable receipt storage (RFC 0005) backed by Postgres, next to the run store.
//
// The table is append-only: a receipt already stored is never updated. The raw
// signed body and the signature are `bytea`, because the signature covers the
// exact bytes and a re-serialised body no longer verifies. The key is the body
// hash plus the provenance, so an unsigned poll snapshot stored first cannot
// shut out a signed copy of the same body.

import { parseReceipt, type Provenance, type Receipt } from "@corridor/receipts";
import type { Queryable } from "./idempotency-pg";
import type { ReceiptOutbox, ReceiptSink } from "./receipts";

/** Up migration, run in order by `migrate()`. */
export const RECEIPTS_MIGRATION_SQL: readonly string[] = [
  `create table if not exists corridor_receipts (
  id             text not null,
  provenance     text not null,
  anchor_domain  text not null,
  transaction_id text not null,
  receipt        jsonb not null,
  raw_body       bytea not null,
  signature      bytea,
  recorded_at    timestamptz not null default now(),
  primary key (id, provenance)
);`,
  `create table if not exists corridor_receipt_outbox (
  idempotency_key text primary key
);`,
  `create index if not exists corridor_receipts_transaction_idx on corridor_receipts (anchor_domain, transaction_id, recorded_at);`,
];

/** Down migration. Drops every stored receipt, so `migrate()` never runs it. */
export const RECEIPTS_ROLLBACK_SQL: readonly string[] = [
  `drop table if exists corridor_receipts;`,
  `drop table if exists corridor_receipt_outbox;`,
];

interface Row {
  receipt: Omit<Receipt, "evidence"> & {
    evidence: Omit<Receipt["evidence"], "rawBody" | "signature">;
  };
  raw_body: Uint8Array;
  signature: Uint8Array | null;
}

// Strongest first, for reading one id that was stored under several.
const STRENGTH: readonly Provenance[] = [
  "anchor-signed",
  "zk-notarized",
  "sender-recorded",
  "unsigned",
];

const COLUMNS = "receipt, raw_body, signature";

function toReceipt(row: Row): Receipt {
  return parseReceipt({
    ...row.receipt,
    evidence: {
      ...row.receipt.evidence,
      rawBody: new Uint8Array(row.raw_body),
      ...(row.signature ? { signature: new Uint8Array(row.signature) } : {}),
    },
  });
}

/** A `ReceiptSink` that keeps receipts in `corridor_receipts`, and reads them back. */
export class PostgresReceiptStore implements ReceiptSink {
  constructor(private readonly db: Queryable) {}

  async record(receipt: Receipt): Promise<void> {
    const { rawBody, signature, ...evidence } = receipt.evidence;
    await this.db.query(
      `insert into corridor_receipts
         (id, provenance, anchor_domain, transaction_id, receipt, raw_body, signature)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (id, provenance) do nothing`,
      [
        receipt.id,
        receipt.provenance,
        receipt.anchorDomain,
        receipt.transactionId,
        JSON.stringify({ ...receipt, evidence }),
        Buffer.from(rawBody),
        signature ? Buffer.from(signature) : null,
      ],
    );
  }

  /** The strongest stored receipt with this id, or `undefined`. */
  async get(id: string): Promise<Receipt | undefined> {
    const { rows } = await this.db.query<Row>(
      `select ${COLUMNS} from corridor_receipts where id = $1`,
      [id],
    );
    return rows
      .map(toReceipt)
      .sort((a, b) => STRENGTH.indexOf(a.provenance) - STRENGTH.indexOf(b.provenance))[0];
  }

  /** Every receipt for one anchor transaction, oldest first. */
  async listForTransaction(anchorDomain: string, transactionId: string): Promise<Receipt[]> {
    const { rows } = await this.db.query<Row>(
      `select ${COLUMNS} from corridor_receipts
       where anchor_domain = $1 and transaction_id = $2
       order by recorded_at, id`,
      [anchorDomain, transactionId],
    );
    return rows.map(toReceipt);
  }
}

/** A `ReceiptOutbox` in `corridor_receipt_outbox`. */
export class PostgresReceiptOutbox implements ReceiptOutbox {
  constructor(private readonly db: Queryable) {}

  async add(idempotencyKey: string): Promise<void> {
    await this.db.query(
      `insert into corridor_receipt_outbox (idempotency_key) values ($1)
       on conflict do nothing`,
      [idempotencyKey],
    );
  }

  async remove(idempotencyKey: string): Promise<void> {
    await this.db.query(`delete from corridor_receipt_outbox where idempotency_key = $1`, [
      idempotencyKey,
    ]);
  }

  async list(): Promise<string[]> {
    const { rows } = await this.db.query<{ idempotency_key: string }>(
      `select idempotency_key from corridor_receipt_outbox`,
    );
    return rows.map((r) => r.idempotency_key);
  }
}
