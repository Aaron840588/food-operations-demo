import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const routes = [
  "/", "/inventory", "/recipes", "/planner", "/consignment", "/resellers", "/market-events",
  "/tasks", "/timesheets", "/preorders", "/settings", "/analytics", "/books",
  "/market-events/tally?event=1", "/reports", "/reports/daily", "/reports/register", "/preorder/default",
];

for (const [label, viewport] of [
  ["desktop", { width: 1440, height: 1000 }],
  ["phone", { width: 390, height: 844 }],
] as const) {
  test(`every screen passes the accessibility scan on ${label}`, async ({ page }) => {
    test.setTimeout(150_000);
    await page.setViewportSize(viewport);
    const found: string[] = [];
    for (const route of routes) {
      await page.goto(route);
      await expect(page.locator("h1")).toHaveCount(1);
      await page.waitForLoadState("networkidle");
      // Skip Next's development badge; it is not part of the demo.
      const { violations } = await new AxeBuilder({ page }).exclude("nextjs-portal").analyze();
      for (const v of violations) for (const n of v.nodes) found.push(`${route}: ${v.id} ${n.target.join(" ")} ${n.any[0]?.message ?? ""}`);
      // The main area hides what sticks out, so measure it as well as the page.
      const overflow = await page.evaluate(() => Math.max(...[document.documentElement, document.querySelector("main")].map((el) => (el ? el.scrollWidth - el.clientWidth : 0))));
      if (overflow > 1) found.push(`${route}: scrolls sideways by ${overflow}px`);
    }
    expect(found).toEqual([]);
  });
}

// Forms and tabs that only exist after a click, so the page scan never sees them.
const forms: [string, string, "tab" | "button"][] = [
  ["/inventory", "FIFO Batches", "tab"],
  ["/inventory", "Warehouses", "tab"],
  ["/inventory", "Build Custom Gift Set", "button"],
  ["/consignment", "Log New Shipment", "button"],
  ["/market-events", "Conflict Reconciliation Hub", "button"],
  ["/timesheets", "Timesheet calculator", "tab"],
  ["/inventory", "Suppliers", "tab"],
  ["/consignment", "Consignment Analytics", "button"],
  ["/market-events", "Launch POS Cashier Now", "button"],
  ["/books", "Review & Approve", "button"],
  ["/books", "Ready to Write", "button"],
  ["/books", "Reconciliation & Closing", "button"],
];

test("forms behind a click pass the accessibility scan", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const found: string[] = [];
  for (const [route, name, role] of forms) {
    await page.goto(route);
    await page.waitForLoadState("networkidle");
    await page.locator("main").getByRole(role, { name }).first().click({ timeout: 10_000 });
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity));
    const { violations } = await new AxeBuilder({ page }).exclude("nextjs-portal").analyze();
    for (const v of violations) for (const n of v.nodes) found.push(`${route} ${name}: ${v.id} ${n.target.join(" ")}`);
  }
  expect(found).toEqual([]);
});

test("every screen fits a tablet", async ({ page }) => {
  test.setTimeout(90_000);
  const found: string[] = [];
  for (const width of [768, 1024]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const route of routes) {
      await page.goto(route);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => Math.max(...[document.documentElement, document.querySelector("main")].map((el) => (el ? el.scrollWidth - el.clientWidth : 0))));
      if (overflow > 1) found.push(`${route} at ${width}px: ${overflow}px cut off`);
    }
  }
  expect(found).toEqual([]);
});
