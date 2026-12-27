import { expect, test } from "@playwright/test";

test.describe("Food Direct smoke & security suite (no live DB required)", () => {
  test("redirects unauthenticated admin routes to /login", async ({ page }) => {
    for (const route of ["/admin", "/admin/orders", "/admin/finance"]) {
      await page.goto(route);
      await expect(page).toHaveURL(/\/login/);
    }
  });

  test("renders /login with required HTTP security headers", async ({ page }) => {
    const response = await page.goto("/login");
    expect(response).not.toBeNull();
    expect(response!.status()).toBe(200);

    const headers = response!.headers();
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["permissions-policy"]).toBe(
      "camera=(self), microphone=(), geolocation=(self)"
    );
  });

  test("rejects unauthenticated API calls and unsigned webhooks with 401", async ({
    request,
  }) => {
    const getRestaurants = await request.get("/api/admin/restaurants");
    expect(getRestaurants.status()).toBe(401);

    const getFinance = await request.get("/api/admin/finance");
    expect(getFinance.status()).toBe(401);

    const postCreate = await request.post("/api/orders/create", {
      data: {},
    });
    expect(postCreate.status()).toBe(401);

    const postQrPayout = await request.post("/api/orders/verify-qr-payout", {
      data: {},
    });
    expect(postQrPayout.status()).toBe(401);

    const unsignedWebhook = await request.post("/api/webhooks/cashfree", {
      data: { type: "PAYMENT_SUCCESS_WEBHOOK", data: {} },
    });
    expect(unsignedWebhook.status()).toBe(401);
  });
});
