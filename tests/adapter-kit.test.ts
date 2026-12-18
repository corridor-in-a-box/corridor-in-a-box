import { describe, expect, it } from "vitest";
import { createMockAdapter, runConformance, type AnchorAdapter } from "@corridor/adapter-kit";
import { parseCorridor, type Corridor } from "@corridor/manifest";
import { ok, type PaymentIntent } from "@corridor/types";

function sampleCorridor(): Corridor {
  const r = parseCorridor({
    id: "conformance-lane",
    source: { name: "S", asset: "USDC", endpoints: { home_domain: "s.example" } },
    dest: {
      name: "D",
      asset: "iso4217:USD",
      endpoints: {
        home_domain: "d.example",
        transfer_server_sep31: "https://d.example/sep31",
      },
    },
    fx: { path: ["USDC", "USD"], who_holds_risk: "receiving_anchor" },
    compliance: { source_jurisdiction: "US", dest_jurisdiction: "US" },
    settlement: { network: "testnet", asset_issuer: "GISSUER" },
    recovery: { max_retries: 2 },
  });
  if (!r.ok) throw new Error(`invalid fixture: ${r.error.message}`);
  return r.value;
}

const sampleIntent: PaymentIntent = {
  idempotencyKey: "conformance-idem-1",
  corridorId: "conformance-lane",
  sender: { id: "sender-1" },
  recipient: { id: "recipient-1" },
  sourceAmount: { asset: "USDC", amount: "25.00" },
};

describe("adapter conformance suite — idempotent retry safety", () => {
  it("passes on createMockAdapter with allowNetworkWrites enabled", async () => {
    const adapter = createMockAdapter();
    const report = await runConformance(
      adapter,
      { intent: sampleIntent, corridor: sampleCorridor() },
      { allowNetworkWrites: true },
    );

    expect(report.passed).toBe(true);
    const probe = report.results.find(
      (r) => r.name === "openTransaction is idempotent on retry",
    );
    expect(probe).toBeDefined();
    expect(probe?.passed).toBe(true);
    expect(probe?.detail).toContain(sampleIntent.idempotencyKey);
  });

  it("fails with clear diagnostics when an adapter opens a duplicate transaction on retry", async () => {
    const base = createMockAdapter();
    let seq = 0;
    const nonIdempotent: AnchorAdapter = {
      ...base,
      async openTransaction(_intent, quote) {
        seq += 1;
        return ok({
          transactionId: `dup_tx_${seq}`,
          instructions: {
            kind: "stellar_payment",
            to: "GMOCK000000000000000000000000000000000000000000000000",
            memo: `memo-${seq}`,
          },
          amountIn: quote.sourceAmount,
        });
      },
    };

    const report = await runConformance(
      nonIdempotent,
      { intent: sampleIntent, corridor: sampleCorridor() },
      { allowNetworkWrites: true },
    );

    expect(report.passed).toBe(false);
    const probe = report.results.find(
      (r) => r.name === "openTransaction is idempotent on retry",
    );
    expect(probe).toBeDefined();
    expect(probe?.passed).toBe(false);
    expect(probe?.detail).toContain("duplicate transaction");
    expect(probe?.detail).toContain("dup_tx_1");
    expect(probe?.detail).toContain("dup_tx_2");
    expect(probe?.detail).toContain(sampleIntent.idempotencyKey);
  });
});
