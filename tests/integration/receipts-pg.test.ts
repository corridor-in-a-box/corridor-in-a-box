// PostgresReceiptStore against a REAL Postgres, including the migration up and
// down. Opt-in like audit-pg.test.ts: set CORRIDOR_TEST_DATABASE_URL.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  PostgresReceiptStore,
  RECEIPTS_MIGRATION_SQL,
  RECEIPTS_ROLLBACK_SQL,
  migrate,
  type Queryable,
} from "@corridor/engine";
import type { Receipt } from "@corridor/receipts";

const url = process.env.CORRIDOR_TEST_DATABASE_URL;
const run = url ? describe : describe.skip;

// Bytes that are not valid UTF-8, to show nothing re-encodes them.
const receipt: Receipt = {
  id: "a".repeat(64),
  sep: 31,
  anchorDomain: "anchor.example",
  transactionId: "tx-1",
  kind: "receive",
  status: "completed",
  amountOut: { asset: "iso4217:NGN", amount: "1500.00" },
  provenance: "anchor-signed",
  evidence: {
    rawBody: new Uint8Array([123, 0, 255, 125]),
    host: "business.example",
    timestamp: 1_700_000_000,
    signature: new Uint8Array(64).fill(7),
    signingKey: "GKEY",
  },
};

run("PostgresReceiptStore (live Postgres)", () => {
  let pool: { query: Queryable["query"]; end: () => Promise<void> };
  const db = () => pool as unknown as Queryable;
  const exists = async () => {
    const { rows } = await db().query<{ t: string | null }>(
      "select to_regclass('corridor_receipts')::text as t",
    );
    return rows[0]!.t !== null;
  };

  beforeAll(async () => {
    const { Pool } = await import("pg");
    pool = new Pool({ connectionString: url }) as unknown as typeof pool;
    await migrate(db());
  });

  afterAll(async () => {
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query("delete from corridor_receipts");
  });

  it("migrates down and up again", async () => {
    for (const sql of RECEIPTS_ROLLBACK_SQL) await db().query(sql);
    expect(await exists()).toBe(false);
    for (const sql of [...RECEIPTS_MIGRATION_SQL, ...RECEIPTS_MIGRATION_SQL]) {
      await db().query(sql);
    }
    expect(await exists()).toBe(true);
  });

  it("returns the receipt and its signed bytes unchanged", async () => {
    const store = new PostgresReceiptStore(db());
    await store.record(receipt);
    expect(await store.get(receipt.id)).toEqual(receipt);
    expect(await store.get("b".repeat(64))).toBeUndefined();
  });

  it("never overwrites, and prefers the signed copy of a body", async () => {
    const store = new PostgresReceiptStore(db());
    const { signature: _s, signingKey: _k, ...evidence } = receipt.evidence;
    const unsigned: Receipt = { ...receipt, provenance: "unsigned", evidence };
    await store.record(unsigned);
    await store.record(receipt);
    await store.record({ ...receipt, status: "error" });
    expect((await store.get(receipt.id))?.status).toBe("completed");
    expect((await store.get(receipt.id))?.provenance).toBe("anchor-signed");
    const all = await store.listForTransaction("anchor.example", "tx-1");
    expect(all.map((r) => r.provenance)).toEqual(["unsigned", "anchor-signed"]);
    expect(all[0]!.evidence.signature).toBeUndefined();
  });
});
