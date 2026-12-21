// Reading a suspension back. "Not suspended" and "could not check" must stay apart:
// a failed read that came back as null would route money to a suspended anchor.

import { describe, expect, it, vi } from "vitest";
import { nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import { AnchorRegistry } from "@corridor/registry";

type RegistryRead = (method: string, ...args: xdr.ScVal[]) => Promise<unknown>;

function stubbed(read: RegistryRead) {
  const registry = new AnchorRegistry({
    rpcUrl: "https://soroban-testnet.stellar.org",
    contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
    networkPassphrase: "Test SDF Network ; September 2015",
  });
  const spy = vi
    .spyOn(registry as unknown as { read: RegistryRead }, "read")
    .mockImplementation(read);
  return { registry, spy };
}

/** A `Suspension` as it comes off the wire, through the SDK's own decoder. */
function wire(reason: number, until: bigint): unknown {
  return scValToNative(
    nativeToScVal(
      { domain: "a.example", reason, suspended_until: until, suspended_ledger: 4000 },
      {
        type: {
          domain: ["symbol", "string"],
          reason: ["symbol", "u32"],
          suspended_until: ["symbol", "u64"],
          suspended_ledger: ["symbol", "u32"],
        },
      },
    ),
  );
}

describe("AnchorRegistry.getSuspension", () => {
  it("decodes the reason, and an end that does not fit in a number", async () => {
    const forever = 2n ** 64n - 1n;
    const { registry, spy } = stubbed(async () => wire(3, forever));

    expect(await registry.getSuspension("a.example")).toStrictEqual({
      domain: "a.example",
      reason: "admin_hold",
      suspendedUntil: forever,
      suspendedLedger: 4000,
    });
    expect(spy).toHaveBeenCalledWith("suspension", expect.anything());
    expect(scValToNative(spy.mock.calls[0][1])).toBe("a.example");
  });

  it("still reports a suspension whose reason code it does not know", async () => {
    const { registry } = stubbed(async () => wire(99, 1n));
    expect(await registry.getSuspension("a.example")).toMatchObject({ reason: "unknown" });
  });

  it("answers null when there is none, or the registry predates suspensions", async () => {
    const none = stubbed(async () => null);
    expect(await none.registry.getSuspension("a.example")).toBeNull();

    const old = stubbed(async () => {
      throw new Error("registry.suspension failed: HostError: Error(WasmVm, MissingValue)");
    });
    expect(await old.registry.getSuspension("a.example")).toBeNull();
  });

  it("rethrows any other failure rather than report it as not suspended", async () => {
    const { registry } = stubbed(async () => {
      throw new Error("registry.suspension failed: HostError: Error(Budget, ExceededLimit)");
    });
    await expect(registry.getSuspension("a.example")).rejects.toThrow("ExceededLimit");
  });
});
