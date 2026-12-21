import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AllowedPriceLabel } from "@corridor/router";
import {
  checkPlannerContract,
  describePlannerContract,
  expectPlannerContract,
  replayRoutePlan,
  type PlanOutcome,
  type PlannerContractFixtures,
  type PlannerUnderTest,
  type RoutePlanSnapshot,
} from "@corridor/router/testing";

// A candidate route as the stub planner sees it. The contract is structural, so
// this stands in for whatever input a real planner takes.
interface Candidate {
  readonly domain: string;
  readonly attested: boolean;
  readonly label: AllowedPriceLabel;
  readonly receives: number;
}

const candidates: readonly Candidate[] = [
  { domain: "b.example", attested: true, label: "indicative", receives: 98 },
  { domain: "rogue.example", attested: false, label: "locked", receives: 120 },
  { domain: "a.example", attested: true, label: "locked", receives: 97 },
  { domain: "c.example", attested: true, label: "estimated", receives: 98 },
];

const fixtures: PlannerContractFixtures<readonly Candidate[]> = {
  input: candidates,
  unattestedDomains: ["rogue.example"],
};

/** Offers attested routes, best-for-recipient first, ties by domain; drops the rest with a reason. */
class StubPlanner implements PlannerUnderTest<readonly Candidate[]> {
  plan(input: readonly Candidate[]): PlanOutcome {
    const offered = input
      .filter((c) => c.attested)
      .sort((x, y) => y.receives - x.receives || x.domain.localeCompare(y.domain))
      .map((c) => ({ domain: c.domain, label: c.label }));
    const dropped = input
      .filter((c) => !c.attested)
      .map((c) => ({ domain: c.domain, reason: "dropped: not attested for this lane" }));
    return { offered, dropped };
  }
}

// --- the contract, executable, over a conforming planner --------------------

describePlannerContract("StubPlanner", () => new StubPlanner(), fixtures);

// --- each clause can actually fail ------------------------------------------

/** A planner that behaves like the stub, with one clause deliberately broken. */
function broken(
  patch: (outcome: PlanOutcome, call: number) => PlanOutcome,
): () => PlannerUnderTest<readonly Candidate[]> {
  return () => {
    const inner = new StubPlanner();
    let call = 0;
    return { plan: (input) => patch(inner.plan(input), call++) };
  };
}

async function failuresOf(
  name: string,
  make: () => PlannerUnderTest<readonly Candidate[]>,
  f: PlannerContractFixtures<readonly Candidate[]> = fixtures,
): Promise<string[]> {
  const report = await checkPlannerContract(name, make, f);
  return report.results.filter((r) => !r.passed).map((r) => r.name);
}

describe("describePlannerContract catches a planner that breaks a clause", () => {
  it("passes a conforming planner with every case", async () => {
    const report = await checkPlannerContract(
      "StubPlanner",
      () => new StubPlanner(),
      fixtures,
    );
    expect(report.passed).toBe(true);
    expect(report.results).toHaveLength(4);
    expect(() => expectPlannerContract(report)).not.toThrow();
  });

  it("fails a planner that offers an unattested option", async () => {
    const make = broken((o) => ({
      ...o,
      offered: [...o.offered, { domain: "rogue.example", label: "locked" }],
    }));
    expect(await failuresOf("Leaky", make)).toEqual(["an unattested option is never offered"]);
  });

  it("fails a planner that drops an option without a reason", async () => {
    const make = broken((o) => ({
      ...o,
      dropped: o.dropped.map((d) => ({ domain: d.domain, reason: "  " })),
    }));
    expect(await failuresOf("Silent", make)).toEqual([
      "every dropped option carries a reason",
    ]);
  });

  it("fails a planner whose order changes between calls", async () => {
    const make = broken((o, call) => ({
      ...o,
      offered: call % 2 === 0 ? o.offered : [...o.offered].reverse(),
    }));
    expect(await failuresOf("Shuffler", make)).toEqual([
      "the same input yields the same order",
    ]);
  });

  it("fails a planner that invents a fourth label", async () => {
    const make = broken((o) => ({
      ...o,
      offered: o.offered.map((x) => ({ ...x, label: "guaranteed" as never })),
    }));
    expect(await failuresOf("Inventive", make)).toEqual([
      "every label is locked, indicative or estimated",
    ]);
  });

  it("fails a planner that throws instead of returning an outcome", async () => {
    const make = (): PlannerUnderTest<readonly Candidate[]> => ({
      plan: () => {
        throw new Error("no routes");
      },
    });
    expect(await failuresOf("Thrower", make)).toHaveLength(4);
  });

  it("refuses fixtures that name no unattested domain, rather than pass vacuously", async () => {
    const names = await failuresOf("Vacuous", () => new StubPlanner(), {
      input: candidates,
      unattestedDomains: [],
    });
    expect(names).toEqual(["an unattested option is never offered"]);
  });

  it("names every violated clause when expectPlannerContract throws", async () => {
    const make = broken((o) => ({
      offered: [...o.offered, { domain: "rogue.example", label: "locked" }],
      dropped: o.dropped.map((d) => ({ domain: d.domain, reason: "" })),
    }));
    const report = await checkPlannerContract("Both", make, fixtures);
    expect(() => expectPlannerContract(report)).toThrow(
      /Both violates the planner contract[\s\S]*unattested option[\s\S]*carries a reason/,
    );
  });
});

// --- replayRoutePlan: the shipped planner over recorded snapshots ------------

describe("replayRoutePlan", () => {
  const snapshot = (name: string) =>
    JSON.parse(
      readFileSync(new URL(`./fixtures/route-plans/${name}.json`, import.meta.url), "utf8"),
    ) as RoutePlanSnapshot;

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(["locked-beats-indicative", "expired-proof-capped"])(
    "%s: replays to the recorded plan, twice, with no network",
    async (name) => {
      const network = vi.fn(() => Promise.reject(new Error("the replay used the network")));
      vi.stubGlobal("fetch", network);

      const first = await replayRoutePlan(snapshot(name));
      const second = await replayRoutePlan(snapshot(name));

      expect(first.differences).toEqual([]);
      expect(second.plan).toEqual(first.plan);
      expect(network).not.toHaveBeenCalled();
    },
  );

  it("plans on the recorded clock, not today's", async () => {
    vi.useFakeTimers({ now: Date.parse("2040-01-01T00:00:00Z"), toFake: ["Date"] });
    expect((await replayRoutePlan(snapshot("locked-beats-indicative"))).differences).toEqual(
      [],
    );

    // Moving the snapshot's own clock back to when the proof was valid does change it.
    const recorded = snapshot("expired-proof-capped");
    const earlier = await replayRoutePlan({
      ...recorded,
      now: Date.parse("2026-10-01T00:00:00Z"),
    });
    expect(earlier.differences[0]).toBe("winner: expected lane-a, got lane-b");
  });

  it("shows a changed ranking as a diff of the winner and the offers", async () => {
    const recorded = snapshot("locked-beats-indicative");
    // Ranked on 99.301 after the 50 bps margin, so it now beats the locked 99.10.
    const better = { status: 200, body: { sell_amount: "100", buy_amount: "99.80" } };
    const changed = { ...recorded, prices: { "https://b.example/sep38": better } };
    const replay = await replayRoutePlan(changed);
    expect(replay.differences).toEqual([
      "winner: expected lane-a, got lane-b",
      "offered: expected lane-a (locked 99.10), lane-b (indicative 99.40), " +
        "got lane-b (indicative 99.80), lane-a (locked 99.10)",
    ]);
    // `actual` is what goes in `expected` when the change is intended.
    const accepted = await replayRoutePlan({ ...changed, expected: replay.actual });
    expect(accepted.differences).toEqual([]);
  });

  it("shows a changed reliability, and breaks each offer's score down", async () => {
    const recorded = snapshot("locked-beats-indicative");
    const replay = await replayRoutePlan({ ...recorded, runs: [] });
    expect(replay.differences).toEqual([
      expect.stringMatching(/^reliability lane-a: expected 0\.\d+, got 0\.\d+$/),
    ]);
    expect(replay.scores.map((s) => s.corridorId)).toEqual(["lane-a", "lane-b"]);
    expect(replay.scores[1]?.reasons).toContain(
      "ranked on 98.903 iso4217:USD (50 bps margin off 99.40)",
    );
  });

  it("shows a route that is dropped, or no longer dropped, with both reasons", async () => {
    const recorded = snapshot("locked-beats-indicative");
    const { differences } = await replayRoutePlan({
      ...recorded,
      health: { "lane-a": { state: "open" } },
      quotes: { ...recorded.quotes, "lane-c": recorded.quotes!["lane-a"]! },
    });
    expect(differences).toContainEqual(
      expect.stringMatching(/^dropped lane-a: expected not dropped, got .*breaker/),
    );
    expect(differences).toContainEqual(
      expect.stringMatching(/^dropped lane-c: expected .*breaker.*, got not dropped$/),
    );
  });

  it("replays estimated prices from recorded rate history", async () => {
    const recorded = snapshot("locked-beats-indicative");
    const samples = Array.from({ length: 120 }, (_, i) => ({
      rate: "0.98",
      timestampMs: recorded.now - i * 96 * 60_000,
    }));
    const { actual } = await replayRoutePlan({
      ...recorded,
      request: { ...recorded.request, policy: { allowedLabels: ["estimated"] } },
      rateHistory: { "a.example": samples, "b.example": samples },
    });
    expect(actual.offered.map((o) => [o.corridorId, o.label])).toEqual([
      ["lane-a", "estimated"],
      ["lane-b", "estimated"],
    ]);
  });

  it("refuses a snapshot with a gap instead of reporting a dropped route", async () => {
    const recorded = snapshot("locked-beats-indicative");
    await expect(replayRoutePlan({ ...recorded, prices: {} })).rejects.toThrow(
      "snapshot is incomplete: no price for https://b.example/sep38",
    );
    await expect(replayRoutePlan({ ...recorded, attestations: {} })).rejects.toThrow(
      "no attestation for a.example",
    );
    await expect(replayRoutePlan({ ...recorded, corridors: [{ id: "x" }] })).rejects.toThrow(
      "snapshot corridor 0 is invalid",
    );
  });
});
