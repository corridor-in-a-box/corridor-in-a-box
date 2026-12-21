import { describe, expect, it } from "vitest";
import {
  describeReceiptState,
  type ReceiptUiStateKind,
  type ReceiptViewKind,
} from "../web/lib/receipt-states";

describe("web receipt empty, loading, and error states", () => {
  const views: ReceiptViewKind[] = ["detail", "corridor-list", "overview"];
  const states: ReceiptUiStateKind[] = ["empty", "loading", "error"];

  it("provides plain-language titles, messages, and ARIA roles for every view and state", () => {
    for (const view of views) {
      for (const state of states) {
        const desc = describeReceiptState(view, state);
        expect(desc.title.length).toBeGreaterThan(0);
        expect(desc.message.length).toBeGreaterThan(10);
        expect(desc.role).toBe(state === "error" ? "alert" : "status");
      }
    }
  });

  it("uses custom error details when non-empty and falls back when blank", () => {
    expect(describeReceiptState("detail", "error", "RPC timed out").message).toBe(
      "RPC timed out",
    );
    expect(describeReceiptState("detail", "error", "   ").message).toContain("did not return");
  });
});
