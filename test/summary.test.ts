import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryStore } from "../src/store";
import type { Env } from "../src/env";
import { withEbayTokens } from "./fixtures";
import { findTriggers, newSales, trafficTrigger, watcherTrigger } from "../src/triggers";
import { ladderFor, ladderStep, type LadderInput } from "../src/ladder";
import { triageFingerprint, viewsBucket, runNightly } from "../src/nightly";
import { buildDailySummary, describeListing, shopTotal, statusWords, summarise, type ListingDay } from "../src/summary";
import { cacheKey, type SoldSale } from "../src/solddata";
import { handleApi } from "../src/api";

// The daily summary, the event triggers that bring a sales-ladder step forward, and triage's fingerprint.

const DAY = 86_400_000;
const iso = (at: number) => new Date(at).toISOString().slice(0, 10);

describe("event triggers", () => {
  it("a new watcher: more watching than yesterday's snapshot", () => {
    expect(watcherTrigger(3, 2)).toBe("1 new watcher since yesterday (2 → 3)");
    expect(watcherTrigger(4, 2)).toMatch(/^2 new watchers/);
    expect(watcherTrigger(2, 2)).toBeNull();
    expect(watcherTrigger(1, 2)).toBeNull();
    expect(watcherTrigger(3, null)).toBeNull();
  });

  it("traffic doubled or halved week on week, only on enough volume", () => {
    expect(trafficTrigger({ views: 2, impressions: null }, { views: 1, impressions: null })).toBeNull();
    expect(trafficTrigger({ views: 6, impressions: 150 }, { views: 3, impressions: 100 })).toBeNull();
    expect(trafficTrigger({ views: 20, impressions: null }, { views: 10, impressions: null })).toBe("Views up from 10 to 20 week on week");
    expect(trafficTrigger({ views: 10, impressions: null }, { views: 0, impressions: null })).toMatch(/up from 0 to 10/);
    expect(trafficTrigger({ views: 9, impressions: 400 }, { views: 20, impressions: 380 })).toBe("Views down from 20 to 9 week on week");
    expect(trafficTrigger({ views: 3, impressions: 100 }, { views: 4, impressions: 300 })).toBe("Search impressions down from 300 to 100 week on week");
    expect(trafficTrigger({ views: 15, impressions: 300 }, { views: 10, impressions: 250 })).toBeNull();
    expect(trafficTrigger({ views: 15, impressions: null }, { views: null, impressions: null })).toBeNull();
  });

  it("new sold comparables: newer than any the last check saw, not junk, not the seller's own", () => {
    const at = Date.parse("2026-12-20T02:00:00Z");
    const sale = (title: string, date: string, id?: string): SoldSale => ({ provider: "trawl", title, price: 10, shipping: null, condition: null, dateSold: date, bestOffer: false, url: id ? `https://www.ebay.co.uk/itm/${id}` : null });
    const check = { at, components: [{ query: "blue mug", evidence: { sold: [{ date: "2026-12-15", url: null }, { date: "2026-12-10", url: null }] } }] };
    const cached = [
      sale("Blue mug", "2026-12-18", "200000001"),
      sale("Blue mug", "2026-12-18", "200000001"), // the same sale seen twice
      sale("Blue mug", "2026-12-14", "200000002"), // the check saw sales up to the 15th
      sale("Blue mug job lot", "2026-12-19", "200000003"),
      sale("Blue mug", "2026-12-19", "123456789"), // the seller's own
    ];
    expect(newSales(check, "blue mug", cached, { itemId: "123456789", title: "Blue mug" }).map((s) => s.url)).toEqual(["https://www.ebay.co.uk/itm/200000001"]);
    // A check that saw no sales: anything from the 30 days before it on counts.
    expect(newSales({ at, components: [{ query: "blue mug" }] }, "blue mug", [sale("Blue mug", "2026-12-01"), sale("Blue mug", "2026-11-01")], { itemId: "1", title: "Blue mug" })).toHaveLength(1);
  });

  it("finds all three from the store, measured against yesterday and last week", async () => {
    const now = Date.now();
    const env = { store: memoryStore(), TRAWL_API_KEY: "k", WRITE_MODE: "approval" } as Env;
    const row = (watch_count: number) => [{ item_id: "123456789", title: "Blue mug", price: 12, currency: "GBP", quantity_available: 1, watch_count, start_time: new Date(now - 40 * DAY).toISOString() }];
    await env.store.listings.writeSnapshot(now - DAY, row(1));
    await env.store.listings.writeTraffic(now - 7 * DAY, [{ itemId: "123456789", views: 30, impressions: 400 }]);
    await env.store.listings.writeSnapshot(now, row(2));
    await env.store.listings.writeTraffic(now, [{ itemId: "123456789", views: 5, impressions: 380 }]);
    const check = { at: now - 3 * DAY, components: [{ query: "blue mug", evidence: { sold: [{ date: iso(now - 5 * DAY), url: null }] } }] };
    await env.store.pricing.recordDecision({ item_id: "123456789", at: now - 3 * DAY, grp: "g", strategy: "market", price: 12, total: 15, market_price: 12, predicted_days: 10, result: JSON.stringify(check) });
    const fresh: SoldSale[] = [{ provider: "trawl", title: "Blue mug", price: 11, shipping: 3, condition: null, dateSold: new Date(now - 2 * DAY).toISOString(), bestOffer: false, url: "https://www.ebay.co.uk/itm/200000009" }];
    await env.store.solddata.cachePut(cacheKey("trawl", { words: "blue mug", days: 730 }), "trawl", now - DAY, JSON.stringify(fresh), 30);

    const { triggers, before } = await findTriggers(env, now);
    expect(before.get("123456789")).toEqual({ watchersYesterday: 1, viewsPrev7d: 30, impressionsPrev7d: 400 });
    expect(triggers.get("123456789")!.map((t) => t.kind)).toEqual(["new_watcher", "traffic", "new_comps"]);
    expect(triggers.get("123456789")!.find((t) => t.kind === "new_comps")!.why).toMatch(/^1 new sale of similar items since the last price check/);

    // A cache fetched before the check, or a check after the cache: nothing new.
    await env.store.pricing.recordDecision({ item_id: "123456789", at: now - 60_000, grp: "g", strategy: "market", price: 12, total: 15, market_price: 12, predicted_days: 10, result: JSON.stringify({ ...check, at: now - 60_000 }) });
    expect((await findTriggers(env, now)).triggers.get("123456789")!.map((t) => t.kind)).toEqual(["new_watcher", "traffic"]);
  });
});

describe("triggers on the sales ladder", () => {
  const now = Date.parse("2026-12-20T02:00:00Z");
  const input = (over: Partial<LadderInput> = {}): LadderInput => ({ listedDays: 30, views7d: 20, impressions7d: 600, watchers: 2, last: { price: now - 2 * DAY }, promoted: false, now, ...over });
  const newWatcher = "1 new watcher since yesterday (1 → 2)";

  it("without a trigger the weekly gap holds, and says what it waits on", () => {
    expect(ladderStep(input())).toMatchObject({ rung: "wait", waitingOn: { kind: "price", at: now - 2 * DAY, until: now + 5 * DAY } });
  });

  it("a new watcher brings the offer forward, only if it can be sent and no rejection holds it", () => {
    expect(ladderStep(input({ triggers: { newWatcher } }))).toMatchObject({ rung: "offer", trigger: newWatcher });
    expect(ladderStep(input({ triggers: { newWatcher }, can: { offer: false } })).rung).toBe("wait");
    expect(ladderStep(input({ triggers: { newWatcher }, can: { offer: null } })).rung).toBe("wait");
    expect(ladderStep(input({ triggers: { newWatcher }, offerRejectedAt: now - 3 * DAY })).rung).toBe("wait");
    expect(ladderStep(input({ triggers: { newWatcher }, last: { offer_to_watchers: now - 3 * DAY } })).rung).toBe("wait");
    // eBay says eligible: the offer comes first anyway, now saying why.
    expect(ladderStep(input({ triggers: { newWatcher }, can: { offer: true } })).why).toMatch(/^1 new watcher since yesterday \(1 → 2\)\. eBay says it can take an offer/);
  });

  it("new sold comparables bring the price check forward, unless the price can't move", () => {
    const newComps = "2 new sales of similar items since the last price check (2026-12-14)";
    expect(ladderStep(input({ triggers: { newComps } }))).toMatchObject({ rung: "price", trigger: newComps, why: expect.stringMatching(/checked again tonight/) });
    expect(ladderStep(input({ triggers: { newComps }, can: { price: false } })).rung).toBe("wait");
    // Nothing else needed: the new sales make it a price check.
    expect(ladderStep(input({ listedDays: 10, watchers: 0, last: {}, triggers: { newComps } })).rung).toBe("price");
    // Too new to tell still holds.
    expect(ladderStep(input({ listedDays: 3, watchers: 0, last: {}, triggers: { newComps } })).rung).toBe("none");
  });

  it("new comparables free the price step from a check that said nothing could change", async () => {
    const env = { store: memoryStore(), WRITE_MODE: "approval", ANTHROPIC_API_KEY: "k" } as Env;
    await env.store.listings.writeSnapshot(now, [{ item_id: "1", title: "Mug", price: 20, currency: "GBP", quantity_available: 1, watch_count: 0, start_time: new Date(now - 40 * DAY).toISOString() }]);
    await env.store.listings.writeTraffic(now, [{ itemId: "1", views: 20, impressions: 600 }]);
    await env.store.pricing.recordDecision({ item_id: "1", at: now - DAY, grp: "g", strategy: "market", price: 20, total: 23, market_price: 20, predicted_days: 9, result: JSON.stringify({ decision: { strategy: "market", price: 20, confidence: 0.8 } }) });
    const checks = { eligible: new Set<string>(), promotable: new Set<string>() };
    expect((await ladderFor(env, now, checks)).get("1")!.rung).toBe("none");
    const triggers = new Map([["1", [{ kind: "new_comps" as const, why: "1 new sale of similar items since the last price check (2026-12-19)" }]]]);
    expect((await ladderFor(env, now, { ...checks, triggers })).get("1")).toMatchObject({ rung: "price", trigger: expect.stringMatching(/^1 new sale/) });
  });
});

describe("triage's fingerprint", () => {
  const base = { flags: ["stale"], title: "Mug", price: 6, floor: null, notes: null, pending: [], noEdit: false, noPrice: false, watchers: 0, views7d: 12 };

  it("bands views by doubling", () => {
    expect([null, 0, 4, 5, 9, 10, 19, 20, 39, 40].map(viewsBucket)).toEqual([null, 0, 0, 1, 1, 2, 2, 3, 3, 4]);
  });

  it("stays the same when nothing that matters changed, and moves with watchers or a views band", () => {
    expect(triageFingerprint(base)).toBe(triageFingerprint({ ...base, flags: ["stale"], views7d: 15 }));
    expect(triageFingerprint(base)).not.toBe(triageFingerprint({ ...base, watchers: 1 }));
    expect(triageFingerprint(base)).not.toBe(triageFingerprint({ ...base, views7d: 25 }));
    expect(triageFingerprint(base)).not.toBe(triageFingerprint({ ...base, views7d: null }));
    expect(triageFingerprint(base)).not.toBe(triageFingerprint({ ...base, price: 5.5 }));
  });
});

describe("the daily summary", () => {
  const now = Date.parse("2026-12-30T02:00:00Z"); // a Wednesday
  const day = (over: Partial<ListingDay> = {}): ListingDay => ({
    itemId: "1",
    title: "Blue mug",
    price: 12,
    watchers: 3,
    views: 14,
    impressions: 420,
    before: { watchersYesterday: 2, viewsPrev7d: 9, impressionsPrev7d: 300 },
    offers: 0,
    sales: 0,
    status: "Nothing needed now; next price check Fri",
    triggers: [],
    suggested: [],
    ...over,
  });

  it("puts the ladder in plain words", () => {
    expect(statusWords({ rung: "price", why: "" }, { now, nextCheckAt: null })).toBe("Tonight's step: price check");
    expect(statusWords({ rung: "none", why: "Nothing says it needs a push yet." }, { now, nextCheckAt: now + 2 * DAY })).toBe("Nothing needed now; next price check Fri");
    expect(statusWords({ rung: "none", why: "Listed under a week: too soon to tell." }, { now, nextCheckAt: null })).toBe("New listing; price check tonight");
    const wait = { rung: "wait" as const, why: "", waitingOn: { kind: "offer_to_watchers" as const, at: now - 2 * DAY, until: now + 5 * DAY } };
    expect(statusWords(wait, { now, nextCheckAt: null, offerEndsAt: now + DAY })).toBe("Waiting: offer sent to watchers, ends Thu; next step Mon");
    expect(statusWords({ ...wait, waitingOn: { ...wait.waitingOn, kind: "price" } }, { now, nextCheckAt: null })).toBe("Waiting: price change suggested 2 days ago; next step Mon");
    expect(statusWords({ ...wait, waitingOn: { kind: "revise", at: now - DAY, until: now + 8 * DAY } }, { now, nextCheckAt: null })).toBe("Waiting: listing edit suggested yesterday; next step Thu 7 Jan");
  });

  it("one listing: the moving figures collapsed, the bullets open", () => {
    const d = describeListing(day({ offers: 1, triggers: [{ kind: "new_watcher", why: "1 new watcher since yesterday (2 → 3)" }], suggested: ["offer to watchers"] }));
    expect(d.headline).toBe("14 views (+56%) · 3 watching (+1) · 1 offer");
    expect(d.points).toEqual([
      "14 views, 420 in search this week (week before: 9 and 300)",
      "3 watching (+1 since yesterday)",
      "1 offer received",
      "Brought forward: 1 new watcher since yesterday (2 → 3)",
      "Suggested tonight: offer to watchers",
      "Nothing needed now; next price check Fri",
    ]);
    expect(d.triggered).toBe(true);
    expect(describeListing(day({ views: null, watchers: 0, before: { watchersYesterday: null, viewsPrev7d: null, impressionsPrev7d: null } })).points.slice(0, 2)).toEqual(["No traffic figures from eBay tonight", "Nobody watching"]);
  });

  it("one line for the shop, and the listings that moved first", () => {
    const quiet = day({ itemId: "2", title: "Lamp", watchers: 1, views: 6, before: { watchersYesterday: 1, viewsPrev7d: 6, impressionsPrev7d: 100 } });
    expect(shopTotal([day(), quiet], 1)).toBe("2 listings · 20 views this week (+33%) · 4 watching (+1) · no offers · 1 sold");
    const s = summarise(now, now - DAY, [quiet, day()], 0);
    expect(s.day).toBe("2026-12-30");
    expect(s.listings.map((l) => l.itemId)).toEqual(["1", "2"]);
  });

  it("is built from the store, saved one per night, and served to the app", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<x/>")));
    const env = { store: memoryStore(), EBAY_ENV: "sandbox", WRITE_MODE: "approval", SIGNING_KEY: "k", DASHBOARD_KEY: "dash-key", ALLOW_KEY_LOGIN: "true", PUBLIC_URL: "https://test.example" } as Env;
    const at = Date.now();
    const row = (watch_count: number) => [{ item_id: "1", title: "Blue mug", price: 12, currency: "GBP", quantity_available: 1, watch_count, start_time: new Date(at - 40 * DAY).toISOString() }];
    await env.store.listings.writeSnapshot(at - DAY, row(2));
    await env.store.listings.writeTraffic(at - 7 * DAY, [{ itemId: "1", views: 9, impressions: 300 }]);
    await env.store.listings.writeSnapshot(at, row(3));
    await env.store.listings.writeTraffic(at, [{ itemId: "1", views: 14, impressions: 420 }]);
    await env.store.messages.saveOffer({ best_offer_id: "o1", item_id: "1", buyer: "b", price: 10, first_seen: at - 3_600_000 });
    await env.store.messages.saveOffer({ best_offer_id: "o0", item_id: "1", buyer: "b", price: 9, first_seen: at - 3 * DAY });
    await env.store.orders.upsertFromApi([{ orderId: "x", createdAt: at - 7_200_000, total: 12, fees: 1, currency: "GBP", status: "PAID", items: [{ itemId: "9", title: "Sold lamp", quantity: 1, price: 12 }] }]);

    const s = await buildDailySummary(env, at);
    expect(s.total).toBe("1 listing · 14 views this week (+56%) · 3 watching (+1) · 1 offer · 1 sold");
    expect(s.listings[0].headline).toBe("14 views (+56%) · 3 watching (+1) · 1 offer");
    await env.store.summaries.put(s);
    await env.store.summaries.put({ ...s, total: "again" }); // a second run the same night replaces it
    expect(await env.store.summaries.recent(5)).toHaveLength(1);
    expect((await env.store.summaries.get<typeof s>(s.day))!.total).toBe("again");

    const url = (p: string) => new URL(`https://test.example/api${p}`);
    const call = (p: string, init: RequestInit = {}, cookie = "") => handleApi(env, new Request(url(p), { ...init, headers: { "X-EbayManager": "1", ...(cookie ? { Cookie: cookie } : {}) } }), url(p));
    const cookie = ((await call("/login", { method: "POST", body: JSON.stringify({ key: "dash-key" }) })).headers.get("Set-Cookie") ?? "").split(";")[0];
    const got = await (await call("/summary", {}, cookie)).json();
    expect(got).toMatchObject({ summary: { day: s.day, total: "again" }, push: false });
    await call("/summary/push", { method: "POST", body: JSON.stringify({ on: true }) }, cookie);
    expect((await (await call("/summary", {}, cookie)).json()).push).toBe(true);
    vi.unstubAllGlobals();
  });
});

describe("the nightly run", () => {
  afterEach(() => vi.unstubAllGlobals());
  const selling = (watchers: number) => `<GetMyeBaySellingResponse><Ack>Success</Ack><ActiveList><ItemArray><Item><ItemID>1</ItemID><Title>Mug</Title>
    <SellingStatus><CurrentPrice currencyID="GBP">6.0</CurrentPrice></SellingStatus><QuantityAvailable>1</QuantityAvailable><WatchCount>${watchers}</WatchCount>
    <ListingDetails><StartTime>2026-09-01T10:00:00.000Z</StartTime></ListingDetails></Item></ItemArray>
    <PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult></ActiveList></GetMyeBaySellingResponse>`;

  it("records its triggers, saves the summary, and notifies only when asked", async () => {
    const sent: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: any, init?: RequestInit) => {
        const url = String(u);
        if (url.endsWith("/ws/api.dll")) return new Response(selling(2));
        if (url.includes("/sell/fulfillment/")) return Response.json({ orders: [] });
        if (url.startsWith("https://ntfy.sh")) return (sent.push(String(init?.body)), new Response("ok"));
        return new Response("Not available in Sandbox", { status: 500 });
      }),
    );
    const env = { store: memoryStore(), EBAY_ENV: "sandbox", WRITE_MODE: "approval", EBAY_SITE_ID: "3", EBAY_MARKETPLACE: "EBAY_GB", NTFY_TOPIC: "t" } as Env;
    await withEbayTokens(env.store);
    await env.store.listings.writeSnapshot(Date.now() - DAY, [{ item_id: "1", title: "Mug", price: 6, currency: "GBP", quantity_available: 1, watch_count: 1, start_time: "2026-09-01T10:00:00.000Z" }]);

    let r = await runNightly(env);
    expect(r.steps.triggers).toBe("1: new_watcher");
    expect(r.steps.summary).toMatch(/^1 listing · 2 watching \(\+1\) · no offers · no sales$/);
    expect((await env.store.summaries.recent<any>(1))[0].listings[0].points).toContain("Brought forward: 1 new watcher since yesterday (1 → 2)");
    expect(sent.some((b) => b.includes("Today in your shop"))).toBe(false);

    await env.store.kv.set("summary_push", "1");
    r = await runNightly(env);
    expect(sent.some((b) => b.includes("Today in your shop"))).toBe(true);
  });
});
