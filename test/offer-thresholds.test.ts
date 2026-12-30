import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryStore } from "../src/store";
import type { Env } from "../src/env";
import { seedProposal, seedSnapshot, withEbayTokens } from "./fixtures";
import { createProposal, decide, getProposal, reportWriteFailure, retryFailed } from "../src/proposals";
import { callFor } from "../src/ebay/write";
import { offerSettingsOf, planThresholds } from "../src/pricing/thresholds";
import { tools } from "../src/tools";
import { ladderFor } from "../src/ladder";
import { reviewPrices } from "../src/pricing/review";

// A price change carries the listing's Best Offer thresholds with it (production, 2026-12-17: eBay refused £5.46 to
// £4.99 on 178310678490 because its auto-decline sat above £4.99).

const DAY = 86_400_000;
const ok = (call: string) => `<${call}Response xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><ItemID>178310678490</ItemID></${call}Response>`;
const getItemXml = (o: { price: number; accept?: number; decline?: number }) =>
  `<GetItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><Item><ItemID>178310678490</ItemID><StartPrice currencyID="GBP">${o.price.toFixed(2)}</StartPrice><ListingDetails>${
    o.accept != null ? `<BestOfferAutoAcceptPrice currencyID="GBP">${o.accept.toFixed(2)}</BestOfferAutoAcceptPrice>` : ""
  }${o.decline != null ? `<MinimumBestOfferPrice currencyID="GBP">${o.decline.toFixed(2)}</MinimumBestOfferPrice>` : ""}</ListingDetails><BestOfferDetails><BestOfferEnabled>true</BestOfferEnabled></BestOfferDetails></Item></GetItemResponse>`;

let env: Env;
let fetchMock: ReturnType<typeof vi.fn>;
let item: { price: number; accept?: number; decline?: number };
const callName = (init: any) => String(init?.headers?.["X-EBAY-API-CALL-NAME"] ?? "");
const sent = (call: string) => fetchMock.mock.calls.filter(([, init]) => callName(init) === call).map(([, init]) => String((init as any).body));

beforeEach(async () => {
  item = { price: 5.46, accept: 5.0, decline: 4.5 };
  fetchMock = vi.fn(async (_u: unknown, init: any) => new Response(callName(init) === "GetItem" ? getItemXml(item) : ok(callName(init))));
  vi.stubGlobal("fetch", fetchMock);
  env = { store: memoryStore(), EBAY_ENV: "sandbox", WRITE_MODE: "approval", EBAY_SITE_ID: "3", PUBLIC_URL: "https://test.example", SIGNING_KEY: "k", NTFY_TOPIC: "" } as Env;
  await withEbayTokens(env.store);
});
afterEach(() => vi.unstubAllGlobals());

const price = (newPrice = 4.99) => createProposal(env, { kind: "price", itemId: "178310678490", payload: { oldPrice: 5.46, newPrice, flags: [] } });

describe("Best Offer thresholds move with the price", () => {
  it("keeps each threshold's share of the price, under the new price, and reads GetItem's shape", () => {
    const s = offerSettingsOf({ StartPrice: { "#text": "5.46", "@_currencyID": "GBP" }, ListingDetails: { BestOfferAutoAcceptPrice: { "#text": "5.00" }, MinimumBestOfferPrice: { "#text": "4.50" } } });
    expect(s).toEqual({ autoAccept: 5, autoDecline: 4.5, price: 5.46, currency: "GBP" });
    expect(planThresholds(s, 4.99, null)).toMatchObject({ send: true, thresholds: { autoAccept: 4.56, autoDecline: 4.11 } });
    // No thresholds on the listing: nothing extra is sent.
    expect(planThresholds({ autoAccept: null, autoDecline: null, price: 5.46, currency: "GBP" }, 4.99, null)).toEqual({ send: false });
    // Without the old price, kept as they are but pushed under the new price: decline < accept < price.
    expect(planThresholds({ autoAccept: 6, autoDecline: 5.5, price: null, currency: "GBP" }, 4.99, null)).toMatchObject({ thresholds: { autoAccept: 4.98, autoDecline: 4.97 } });
  });

  it("price drop below the auto-decline: both thresholds are rescaled in the same ReviseFixedPriceItem call", async () => {
    const p = await price();
    expect(await decide(env, p.id, "approve")).toMatch(/ReviseFixedPriceItem ok.*auto-accept £5.00 to £4.56, auto-decline £4.50 to £4.11/);
    const [xml] = sent("ReviseFixedPriceItem");
    expect(xml).toContain(
      `<Item><ItemID>178310678490</ItemID><StartPrice>4.99</StartPrice><ListingDetails><BestOfferAutoAcceptPrice currencyID="GBP">4.56</BestOfferAutoAcceptPrice><MinimumBestOfferPrice currencyID="GBP">4.11</MinimumBestOfferPrice></ListingDetails></Item>`,
    );
    expect((await getProposal(env, p.id))?.status).toBe("applied");
  });

  it("never sets a threshold under K's floor", async () => {
    await env.store.listings.mergeSettings("178310678490", { floor_price: 4.6, collection_only: false, notes: null });
    const p = await price();
    await decide(env, p.id, "approve");
    // Rescaled they'd be 4.56 and 4.11: the auto-decline goes up to the floor, the auto-accept a penny above it.
    expect(sent("ReviseFixedPriceItem")[0]).toContain(
      `<ListingDetails><BestOfferAutoAcceptPrice currencyID="GBP">4.61</BestOfferAutoAcceptPrice><MinimumBestOfferPrice currencyID="GBP">4.60</MinimumBestOfferPrice></ListingDetails>`,
    );
    // A lower floor only lifts what falls under it.
    expect(planThresholds({ autoAccept: 5, autoDecline: 4.5, price: 5.46, currency: "GBP" }, 4.99, 4.4)).toMatchObject({ send: true, thresholds: { autoAccept: 4.56, autoDecline: 4.4 } });
    // Just room: floor 4.97 under a 4.99 price.
    expect(planThresholds({ autoAccept: 5, autoDecline: 4.5, price: 5.46, currency: "GBP" }, 4.99, 4.97)).toMatchObject({ thresholds: { autoAccept: 4.98, autoDecline: 4.97 } });
  });

  it("floor at or above the new price with thresholds set: blocked, at proposal and at approval, and nothing is sent", async () => {
    await env.store.listings.mergeSettings("178310678490", { floor_price: 4.99, collection_only: false, notes: null });
    expect(planThresholds({ autoAccept: 5, autoDecline: 4.5, price: 5.46, currency: "GBP" }, 4.99, 4.99)).toHaveProperty("blocked");
    await expect(tools.find((t) => t.name === "propose_price_change")!.run(env, { item_id: "178310678490", new_price: 4.99, reason: "x" })).rejects.toThrow(/Not proposed: this listing has a Best Offer/);
    const p = await price();
    expect(await decide(env, p.id, "approve")).toMatch(/^Not approved yet: .*floor of £4.99/);
    expect((await getProposal(env, p.id))?.status).toBe("pending");
    expect(sent("ReviseFixedPriceItem")).toHaveLength(0);
  });

  it("a floor at the price is fine for a listing without thresholds", async () => {
    item = { price: 5.46 };
    await env.store.listings.mergeSettings("178310678490", { floor_price: 4.99, collection_only: false, notes: null });
    const p = await price();
    expect(await decide(env, p.id, "approve")).toBe("ReviseFixedPriceItem ok, item 178310678490");
    expect(sent("ReviseFixedPriceItem")[0]).toContain("<StartPrice>4.99</StartPrice></Item>");
  });

  it("if eBay's copy of the listing can't be read, the price goes alone, as before", async () => {
    fetchMock.mockImplementation(async (_u: unknown, init: any) => (callName(init) === "GetItem" ? new Response("down", { status: 500 }) : new Response(ok(callName(init)))));
    const p = await price();
    expect(await decide(env, p.id, "approve")).toBe("ReviseFixedPriceItem ok, item 178310678490");
    expect(callFor(p).xml).toBe("<Item><ItemID>178310678490</ItemID><StartPrice>4.99</StartPrice></Item>");
  });
});

describe("a price eBay refused can be tried again", () => {
  it("the refused to-do offers Try again, which files a fresh label", async () => {
    const now = Date.now();
    await seedProposal(env.store, { id: "178310678490_old", kind: "price", item_id: "178310678490", status: "failed", created_at: now - 13 * DAY, expires_at: now + DAY, payload: JSON.stringify({ oldPrice: 5.46, newPrice: 4.99, flags: [] }) });
    const failed = (await getProposal(env, "178310678490_old"))!;
    await reportWriteFailure(env, failed, "ReviseFixedPriceItem failed: The amount that will be automatically declined can't be greater than or equal to the Buy It Now price.", now);
    const [todo] = await env.store.todos.list("open");
    expect(todo.code).toBe("ebay_refused_price");
    expect(todo.detail).toMatch(/Try again files a fresh label/);
    expect(todo.detail).not.toMatch(/won't help/);
    const r = await retryFailed(env, todo);
    expect(r).toHaveProperty("id");
    const fresh = (await getProposal(env, (r as { id: string }).id))!;
    expect(fresh.status).toBe("pending");
    expect(JSON.parse(fresh.payload)).toMatchObject({ newPrice: 4.99, retryOf: "178310678490_old" });
    // Approving it now sends the thresholds too.
    expect(await decide(env, fresh.id, "approve")).toMatch(/ReviseFixedPriceItem ok/);
    expect(sent("ReviseFixedPriceItem")[0]).toContain("<MinimumBestOfferPrice");
    // A non-failed label isn't filed again.
    expect(await retryFailed(env, { ...todo, fingerprint: `${fresh.id}:${now}` })).toHaveProperty("error");
  });
});

describe("a refused label isn't a step taken", () => {
  it("the ladder ignores failed labels, so the price can be proposed again the next night", async () => {
    const now = Date.now();
    await env.store.listings.writeSnapshot(now, [{ item_id: "178310678490", title: "x", price: 5.46, currency: "GBP", quantity_available: 1, watch_count: 0, start_time: new Date(now - 60 * DAY).toISOString(), views_7d: 20, impressions_7d: 600 } as any]);
    await seedProposal(env.store, { id: "178310678490_old", kind: "price", item_id: "178310678490", status: "failed", created_at: now - DAY, expires_at: now + DAY });
    expect((await ladderFor(env, now)).get("178310678490")?.rung).toBe("price");
    await seedProposal(env.store, { id: "178310678490_ok", kind: "price", item_id: "178310678490", status: "applied", created_at: now - DAY, expires_at: now + DAY });
    expect((await ladderFor(env, now)).get("178310678490")?.rung).toBe("wait");
  });

  it("re-prices a check about 6 nights old, even a few seconds short, and a listing whose step is the price", async () => {
    const now = Date.now();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 500 })));
    await seedSnapshot(env.store, now, [{ item_id: "1", price: 40 }, { item_id: "2", price: 40 }, { item_id: "3", price: 40 }]);
    const check = (id: string, at: number) => env.store.pricing.recordDecision({ item_id: id, at, grp: "g", strategy: "compete", price: null, total: null, market_price: null, predicted_days: null, result: "{}" });
    await check("1", now - 6 * DAY + 11_000);
    await check("2", now - DAY);
    await check("3", now - DAY);
    expect(await reviewPrices(env, now)).toMatch(/^1 priced/);
    const ladder = new Map([["2", { rung: "price", why: "" }], ["3", { rung: "offer", why: "" }]]);
    expect(await reviewPrices(env, now, { ladder })).toMatch(/^2 priced/);
  });
});
