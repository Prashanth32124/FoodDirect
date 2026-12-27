import { expect, test } from "@playwright/test";

test.describe("Admin live DB E2E flows", () => {
  test.skip(
    process.env.E2E_LIVE_DB !== "true",
    "Requires live seeded database (set E2E_LIVE_DB=true)"
  );

  test("logs in as local dev admin and inspects restaurants, QR standee, orders & finance", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.goto("/login");
    await page.getByRole("button", { name: /admin/i }).click();
    await expect(page).toHaveURL(/\/admin$/, { timeout: 25_000 });

    // Seeded Vijayawada pilot outlet visible
    await expect(page.getByText(/Sri Lakshmi Tiffin Center/i)).toBeVisible({
      timeout: 20_000,
    });

    // Open Counter QR Standee view
    const qrLink = page.getByRole("link", { name: /QR/i }).first();
    await qrLink.click();
    await expect(page).toHaveURL(/\/admin\/restaurants\/.+\/qr/, {
      timeout: 20_000,
    });
    await expect(page.getByText(/0% Commission/i)).toBeVisible({
      timeout: 20_000,
    });

    // Live Orders page
    await page.goto("/admin/orders");
    await expect(
      page.getByRole("heading", { name: /Live Order Monitor/i })
    ).toBeVisible({ timeout: 20_000 });

    // Finance & Payout Reconciliation page with audit badge
    await page.goto("/admin/finance");
    await expect(
      page.getByRole("heading", { name: /Finance & Payout Reconciliation/i })
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      page.getByText(/RECONCILED|MISMATCH/i).first()
    ).toBeVisible({ timeout: 20_000 });
  });
});
