import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetGeocodeCache } from "@/lib/geocode-cache";
import { resetRateLimitStore } from "@/lib/rate-limit";
import { GET } from "../reverse/route";

describe("GET /api/geocode/reverse", () => {
  beforeEach(() => {
    resetRateLimitStore();
    resetGeocodeCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects missing, (0,0), or out-of-range coordinates with 400 INVALID_COORDS", async () => {
    const cases = [
      "http://localhost/api/geocode/reverse",
      "http://localhost/api/geocode/reverse?lat=16.5",
      "http://localhost/api/geocode/reverse?lat=0&lng=0",
      "http://localhost/api/geocode/reverse?lat=abc&lng=80.6",
      "http://localhost/api/geocode/reverse?lat=91&lng=80.6",
      "http://localhost/api/geocode/reverse?lat=16.5&lng=181",
    ];

    for (const url of cases) {
      const res = await GET(new Request(url));
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.code).toBe("INVALID_COORDS");
    }
  });

  it("returns clean structured address from Nominatim with zoom=18, building, and strips urban/rural labels", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          display_name:
            "40-1-12, Sri Sai Towers, MG Road, Benz Circle, Vijayawada (Urban), Andhra Pradesh, 520010, India",
          address: {
            house_number: "40-1-12",
            building: "Sri Sai Towers",
            road: "MG Road",
            suburb: "Benz Circle",
            city: "Vijayawada (Urban)",
            state: "Andhra Pradesh",
            postcode: "520010",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const res = await GET(
      new Request("http://localhost/api/geocode/reverse?lat=16.5062&lng=80.6480")
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      house_number: "40-1-12",
      building: "Sri Sai Towers",
      road: "MG Road",
      neighbourhood: "Benz Circle",
      area: "Benz Circle",
      formattedAddress:
        "40-1-12 Sri Sai Towers MG Road, Benz Circle, Vijayawada, Andhra Pradesh, 520010",
      street: "40-1-12 Sri Sai Towers MG Road",
      city: "Vijayawada",
      state: "Andhra Pradesh",
      postcode: "520010",
      pincode: "520010",
      lat: 16.5062,
      lng: 80.648,
      provider: "nominatim",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchMock.mock.calls[0];
    expect(String(calledUrl)).toContain("nominatim.openstreetmap.org/reverse");
    expect(String(calledUrl)).toContain("zoom=18");
    expect(String(calledUrl)).toContain("addressdetails=1");
    const headers = init?.headers as Record<string, string>;
    expect(headers["User-Agent"]).toBe(
      "FoodDirect/1.0 (https://food-direct-rosy.vercel.app)"
    );
    expect(headers["Accept-Language"]).toBe("en");
  });

  it("falls back automatically to BigDataCloud when Nominatim returns 429", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Too Many Requests", { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            locality: "Labbipet",
            city: "Vijayawada (Rural)",
            principalSubdivision: "Andhra Pradesh",
            postcode: "520010",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

    const res = await GET(
      new Request("http://localhost/api/geocode/reverse?lat=16.5018&lng=80.6485")
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      house_number: "",
      building: "",
      road: "",
      neighbourhood: "Labbipet",
      area: "Labbipet",
      formattedAddress: "Labbipet, Vijayawada, Andhra Pradesh, 520010",
      street: "",
      city: "Vijayawada",
      state: "Andhra Pradesh",
      postcode: "520010",
      pincode: "520010",
      lat: 16.5018,
      lng: 80.6485,
      provider: "bigdatacloud",
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain(
      "api.bigdatacloud.net/data/reverse-geocode-client"
    );
  });

  it("caches results rounded to 4 decimals without hitting upstream twice", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          display_name: "MG Road, Benz Circle, Vijayawada",
          address: {
            road: "MG Road",
            suburb: "Benz Circle",
            city: "Vijayawada",
            state: "Andhra Pradesh",
            postcode: "520010",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const r1 = await GET(
      new Request("http://localhost/api/geocode/reverse?lat=16.49711&lng=80.65601", {
        headers: { "x-forwarded-for": "198.51.100.10" },
      })
    );
    const r2 = await GET(
      new Request("http://localhost/api/geocode/reverse?lat=16.49712&lng=80.65602", {
        headers: { "x-forwarded-for": "198.51.100.10" },
      })
    );
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(await r2.json()).toEqual(await r1.json());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("enforces IP rate limit (20 req/min) returning 429 RATE_LIMITED", async () => {
    const headers = { "x-forwarded-for": "203.0.113.99" };
    for (let i = 0; i < 20; i += 1) {
      const res = await GET(
        new Request("http://localhost/api/geocode/reverse?lat=bad&lng=bad", {
          headers,
        })
      );
      expect(res.status).toBe(400);
    }

    const blocked = await GET(
      new Request("http://localhost/api/geocode/reverse?lat=16.4971&lng=80.6560", {
        headers,
      })
    );
    expect(blocked.status).toBe(429);
    const body = (await blocked.json()) as { code: string };
    expect(body.code).toBe("RATE_LIMITED");
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
  });
});
