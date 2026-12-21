import { expect, test, type Page } from "@playwright/test";
import generatedCorridors from "../lib/generated/corridors.json" with { type: "json" };

// Offline E2E regression suite for dashboard navigation, corridor details,
// /rates, /payments, ThemeToggle dark/light switching, and desktop/mobile
// viewports (#1051).

const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;
const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;

const SAMPLE_CORRIDOR_ID = generatedCorridors[0]?.id ?? "reference-testnet";

const VIEWPORTS = [
  { name: "desktop (1280x800)", viewport: DESKTOP_VIEWPORT },
  { name: "mobile (390x844)", viewport: MOBILE_VIEWPORT },
] as const;

interface ErrorTracker {
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  assertClean: () => void;
}

function trackBrowserErrors(page: Page): ErrorTracker {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });

  return {
    consoleErrors,
    pageErrors,
    assertClean: () => {
      expect(consoleErrors, `unexpected console.error messages: ${consoleErrors.join("\n")}`).toEqual(
        [],
      );
      expect(pageErrors, `unexpected pageerror exceptions: ${pageErrors.join("\n")}`).toEqual([]);
    },
  };
}

/**
 * Guarantee browser-side determinism by aborting any non-loopback network call
 * (no live external anchor or CDN dependency).
 */
async function blockExternalNetwork(page: Page): Promise<void> {
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (
      url.startsWith("http://127.0.0.1") ||
      url.startsWith("http://localhost") ||
      url.startsWith("data:") ||
      url.startsWith("blob:")
    ) {
      return route.continue();
    }
    return route.abort("blockedbyclient");
  });
}

async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `horizontal overflow (${overflow}px) on ${label}`).toBeLessThanOrEqual(0);
}

for (const { name, viewport } of VIEWPORTS) {
  test.describe(`dashboard routes at ${name}`, () => {
    test.use({ viewport, colorScheme: "light" });

    test("renders /, /corridors/[id], /rates, and /payments with zero console errors and no horizontal overflow", async ({
      page,
    }) => {
      await blockExternalNetwork(page);
      const errors = trackBrowserErrors(page);

      // 1. Dashboard (/)
      const homeRes = await page.goto("/");
      expect(homeRes?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
      await expectNoHorizontalOverflow(page, `/ (${name})`);

      // 2. Corridor detail (/corridors/[id])
      const corridorRes = await page.goto(`/corridors/${SAMPLE_CORRIDOR_ID}`);
      expect(corridorRes?.status()).toBe(200);
      await expect(
        page.getByRole("heading", { level: 1, name: SAMPLE_CORRIDOR_ID }),
      ).toBeVisible();
      await expect(page.getByRole("link", { name: /All corridors/ })).toBeVisible();
      await expectNoHorizontalOverflow(page, `/corridors/${SAMPLE_CORRIDOR_ID} (${name})`);

      // 3. Rates (/rates)
      const ratesRes = await page.goto("/rates");
      expect(ratesRes?.status()).toBe(200);
      await expect(
        page.getByRole("heading", { level: 1, name: "Daily rate summaries" }),
      ).toBeVisible();
      await expect(page.getByRole("link", { name: "JSON endpoint" })).toBeVisible();
      await expectNoHorizontalOverflow(page, `/rates (${name})`);

      // 4. Payment runner (/payments)
      const paymentsRes = await page.goto("/payments");
      expect(paymentsRes?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1, name: "Run a payment" })).toBeVisible();
      await expect(page.getByLabel("Corridor")).toBeVisible();
      await expect(page.getByLabel("Source amount")).toBeVisible();
      await expect(page.getByRole("button", { name: "Run payment" })).toBeVisible();
      await expectNoHorizontalOverflow(page, `/payments (${name})`);

      errors.assertClean();
    });

    test("switches dark/light ThemeToggle cleanly across navigation and reload without hydration errors", async ({
      page,
    }) => {
      await blockExternalNetwork(page);
      const errors = trackBrowserErrors(page);

      await page.goto("/");
      const toggle = page.getByRole("button", { name: "Dark theme" });
      await expect(toggle).toBeVisible();

      // Starts in light theme
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);

      // Toggle to dark theme
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("html")).toHaveClass(/\bdark\b/);
      expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe("dark");
      await expectNoHorizontalOverflow(page, `/ dark (${name})`);

      // Navigate across routes and verify dark theme stays active without overflow
      await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Rates" }).click();
      await expect(
        page.getByRole("heading", { level: 1, name: "Daily rate summaries" }),
      ).toBeVisible();
      await expect(page.locator("html")).toHaveClass(/\bdark\b/);
      await expectNoHorizontalOverflow(page, `/rates dark (${name})`);

      await page
        .getByRole("navigation", { name: "Main" })
        .getByRole("link", { name: "Run a payment" })
        .click();
      await expect(page.getByRole("heading", { level: 1, name: "Run a payment" })).toBeVisible();
      await expect(page.locator("html")).toHaveClass(/\bdark\b/);
      await expectNoHorizontalOverflow(page, `/payments dark (${name})`);

      // Full reload keeps dark theme without hydration errors
      await page.reload();
      await expect(page.locator("html")).toHaveClass(/\bdark\b/);
      await expect(page.getByRole("button", { name: "Dark theme" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      // Toggle back to light theme
      await page.getByRole("button", { name: "Dark theme" }).click();
      await expect(page.getByRole("button", { name: "Dark theme" })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
      expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe("light");

      errors.assertClean();
    });
  });
}
