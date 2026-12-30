import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryStore } from "../src/store";
import { withEbayTokens } from "./fixtures";
import type { Env } from "../src/env";
import { parseCompsApi, parseTrawl, QuotaReached, searchSold, wordsFromTitle, type SoldSale } from "../src/solddata";

const sale = (price: number, extra: Partial<SoldSale> = {}): SoldSale => ({
  provider: "trawl",
  title: "Sony WH-1000XM4 headphones",
  price,
  shipping: 3,
  condition: "used",
  dateSold: "2026-10-01",
  bestOffer: false,
  url: null,
  ...extra,
});

describe("parsing", () => {
  it("reads Trawl's UK sales and flags Best Offers known only at the listed price", () => {
    const out = parseTrawl({
      currency: "GBP",
      results: [
        { title: "A", sale_price: 120, shipping_price: 0, condition: "used", date_sold: "2026-10-01T00:00:00Z", buying_format: "Buy It Now", item_link: "u1" },
        { title: "B", sale_price: 140, shipping_price: null, condition: "used", buying_format: "Best Offer", item_link: "u2" },
      ],
    });
    // Buyer Protection fee taken out: 20 + (120 - 21.50) / 1.04, 20 + (140 - 21.50) / 1.04.
    expect(out.map((s) => [s.price, s.shipping, s.bestOffer])).toEqual([
      [114.71, 0, false],
      [133.94, null, "listed"],
    ]);
    expect(parseTrawl({ currency: "USD", results: [{ title: "x", sale_price: 1 }] })).toEqual([]);
  });

  it("reads CompsAPI in GBP, using the implied rate when a row lacks its native price", () => {
    const out = parseCompsApi({
      items: [
        { title: "A", price: 100, native_price: 80, native_currency: "GBP", best_offer: true, url: "u1", shipping_cost: 5 },
        { title: "B", price: 50, native_price: null, best_offer: false, url: "u2" },
      ],
    });
    expect(out.map((s) => [s.price, s.bestOffer])).toEqual([
      [80, true],
      [40, false],
    ]);
    expect(out[0].shipping).toBeNull();
  });
});

describe("Buyer Protection fee", () => {
  it("takes eBay's fee back out of Trawl's UK prices", async () => {
    const { withoutBuyerFee } = await import("../src/solddata");
    // Same listings seen in both providers on 2026-11-03: CompsAPI £34.99 vs Trawl £37.09, £29.99 vs £31.89.
    expect(withoutBuyerFee(37.09)).toBe(34.99);
    expect(withoutBuyerFee(31.89)).toBe(29.99);
    // Above £300 the fee is 2% on the rest: an item of £500 pays 0.10 + 1.40 + 11.20 + 4 = £16.70.
    expect(withoutBuyerFee(516.7)).toBe(500);
  });

  it("is the exact inverse of what buyers pay (src/buyerfee.ts)", async () => {
    const { withoutBuyerFee } = await import("../src/solddata");
    const { buyerPays } = await import("../src/buyerfee");
    for (const x of [0.01, 1, 2, 4.99, 19.99, 20, 20.01, 25, 299.99, 300, 300.01, 1000, 3999.99, 4000, 4500])
      expect(withoutBuyerFee(buyerPays(x))).toBe(x);
    expect(withoutBuyerFee(2.24)).toBe(2);
    expect(withoutBuyerFee(5.45)).toBe(5);
    expect(withoutBuyerFee(10.8)).toBe(10);
    // Never negative: nothing left once the fixed 10p is taken.
    for (const x of [0, 0.05, 0.1, -3]) expect(withoutBuyerFee(x)).toBe(0);
  });
});

describe("search words", () => {
  it("makes search words from a title", () => {
    expect(wordsFromTitle("TEST Sony WH-1000XM4 Headphones Black, Boxed - Excellent condition")).toBe("Sony WH-1000XM4 Headphones Black");
  });
});

describe("calling providers", () => {
  let env: Env;
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn(async (url: string) =>
      String(url).includes("trawl")
        ? Response.json({ currency: "GBP", results: [{ title: "Sony", sale_price: 100, item_link: "x" }], credits_charged: 1 })
        : Response.json({ items: [{ title: "Sony", price: 125, native_price: 100, native_currency: "GBP" }] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    env = { store: memoryStore(), TRAWL_API_KEY: "tk", COMPSAPI_KEY: "ck" } as Env;
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends only search words, for the UK site, with each provider's key header", async () => {
    await searchSold(env, "trawl", { words: "Sony WH-1000XM4", condition: "used" });
    await searchSold(env, "compsapi", { words: "Sony WH-1000XM4" });
    const [tUrl, tInit] = fetchMock.mock.calls[0];
    const [cUrl, cInit] = fetchMock.mock.calls[1];
    expect(new URL(tUrl).searchParams.get("site")).toBe("EBAY_GB");
    expect(new URL(tUrl).searchParams.get("query")).toBe("Sony WH-1000XM4");
    expect(tInit.headers["x-api-key"]).toBe("tk");
    expect(new URL(cUrl).searchParams.get("site")).toBe("UK");
    expect(cInit.headers["X-API-Key"]).toBe("ck");
    expect(cInit.headers["User-Agent"]).toMatch(/EBayManager/);
    expect([...new URL(tUrl).searchParams.keys(), ...new URL(cUrl).searchParams.keys()]).not.toContain("item_id");
  });

  it("serves a repeated search from the cache without spending", async () => {
    await searchSold(env, "trawl", { words: "Sony" });
    const again = await searchSold(env, "trawl", { words: "sony " });
    expect(again.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops at the monthly cap before calling, and treats the provider's quota error the same", async () => {
    const month = new Date().toISOString().slice(0, 7);
    await env.store.solddata.addUsage("compsapi", month, 100);
    await expect(searchSold(env, "compsapi", { words: "Sony" })).rejects.toThrow(QuotaReached);
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockImplementation(async () => new Response("{}", { status: 429 }));
    await expect(searchSold(env, "trawl", { words: "Sony" })).rejects.toThrow(QuotaReached);
  });

  it("isn't used without a key", async () => {
    await expect(searchSold({ ...env, TRAWL_API_KEY: undefined } as Env, "trawl", { words: "x" })).rejects.toThrow(/no API key/);
  });
});
