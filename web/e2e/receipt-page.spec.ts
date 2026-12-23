import { test, expect } from "@playwright/test";

// The receipt page's content and states (#948). accessibility.spec.ts judges the
// same views with axe; this spec is about what they say.
//
// /receipts/[hash] has no receipt to show until on-chain reads are wired, so the
// page with figures is /receipts/a11y-fixture: the same <ReceiptDetail>, with
// labelled fixture data, served only when RECEIPTS_A11Y_FIXTURE=1.

const HASH = "0".repeat(64);

test.describe("receipt page", () => {
  test("shows the receipt ID and the three figures from the fixture", async ({ page }) => {
    const res = await page.goto("/receipts/a11y-fixture");
    expect(res?.status(), "start the server with RECEIPTS_A11Y_FIXTURE=1").toBe(200);

    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Transfer receipt");
    await expect(page.getByText("Fixture data")).toBeVisible();
    await expect(page.getByText("3f".repeat(32))).toBeVisible();

    const figures = page.getByRole("region", { name: "Receipt figures" });
    await expect(figures.locator("dt")).toHaveText(["Promised", "Delivered", "Fair rate"]);
    await expect(figures.locator("dd.font-mono")).toHaveText([
      "100.00 BRL",
      "99.40 BRL",
      "Not recorded",
    ]);
  });

  test("shows no figures for a hash with no published receipt", async ({ page }) => {
    await page.goto(`/receipts/${HASH}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Transfer receipt");
    await expect(page.getByText(HASH)).toBeVisible();
    await expect(page.getByText(/No published receipt on testnet matches this hash/)).toBeVisible();
    await expect(page.getByText("Promised", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Fixture data")).toHaveCount(0);
  });

  test("rejects a malformed receipt ID", async ({ page }) => {
    await page.goto("/receipts/not-a-hash");
    await expect(page.getByRole("alert").filter({ hasText: "Invalid receipt ID" })).toContainText(
      "64-character hexadecimal",
    );
  });

  test("links back to the corridor list", async ({ page }) => {
    await page.goto(`/receipts/${HASH}`);
    await page.getByRole("link", { name: "All corridors" }).click();
    await expect(page).toHaveURL(/\/$/);
  });
});
