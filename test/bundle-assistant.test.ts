import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { acceptFound, BUNDLE_NEW_TODO, BUNDLE_OFF_TODO, BUNDLE_TODO, BUNDLE_URL, bundleEvidence, bundleNewListing, bundleOnPublish, bundleTodo, bundleTodoAction, bundleTodoClosed, checkOnEbay, dropGone, confirmBundle, emptyBundles, evaluate, examples, guide, handleBundles, maxPercent, mergeGroups, ordersWith, reachable, reviewBundles, ruleGroups, suggest, tiersFor, unfit, type BundleItem, type BundleState } from "../src/bundles";
import { decide, hazard, marketState, type MarketState } from "../src/pricing/model";
import { answerOffer } from "../src/pricing/offers";
import { promotionAdvice } from "../src/promotion";
import { reliableDays } from "../src/util";
import { memoryStore } from "../src/store";
import { seedSnapshot } from "./fixtures";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 24);
const item = (itemId: string, title: string, over: Partial<BundleItem> = {}): BundleItem => ({ itemId, title, price: 20, quantity: 1, watchers: 0, listedDays: 10, collectionOnly: false, group: null, condition: "used", floor: null, sensible: 10, ...over });
const map = (xs: BundleItem[]) => new Map(xs.map((i) => [i.itemId, i]));
const games = [item("1001", "Scrabble board game"), item("1002", "Wooden chess set"), item("1003", "Air hockey table game")];
const mic = item("2001", "USB microphone kit");
const stand = item("2002", "TV stand");

describe("which listings belong together", () => {
  it("drops pairs Claude itself calls unrelated, in its verdict or its words", () => {
    const f = { reason: "Both are games.", relation: "same_set_or_hobby", sameBuyer: true, name: "Games", itemIds: ["1001", "1002"] };
    const all = [...games, mic, stand];
    expect(acceptFound([f], all, NOW)).toHaveLength(1);
    expect(acceptFound([{ ...f, relation: "unrelated" }], all, NOW)).toHaveLength(0);
    expect(acceptFound([{ ...f, sameBuyer: false }], all, NOW)).toHaveLength(0);
    expect(acceptFound([{ ...f, itemIds: ["2001", "2002"], reason: "These are unrelated, so no combine is suggested here." }], all, NOW)).toHaveLength(0);
    expect(acceptFound([{ ...f, itemIds: ["1001", "gone"] }], all, NOW)).toHaveLength(0);
  });

  it("rules group the games and never the microphone with the stand", () => {
    const g = ruleGroups([...games, mic, stand], NOW);
    expect(g).toHaveLength(1);
    expect(g[0].itemIds).toEqual(["1001", "1002", "1003"]);
  });

  it("leaves out spares or repair, sold out, and collection-only among posted", () => {
    expect(unfit(item("1", "Vacuum spares or repair"))).toBe("spares or repair");
    expect(unfit(item("1", "Vacuum", { condition: "parts" }))).toBe("spares or repair");
    expect(unfit(item("1", "x", { quantity: 0 }))).toBe("none left");
    const g = { id: "g", name: "g", itemIds: ["1001", "1002", "9"], source: "k" as const, reason: "", at: 0 };
    const e = evaluate(g, map([games[0], games[1], item("9", "Big game", { collectionOnly: true })]));
    expect(e.items.map((i) => i.itemId)).toEqual(["1001", "1002"]);
    expect(e.leftOut[0].why).toMatch(/collection only/);
  });

  it("remembers a dismissal, including groups around it", () => {
    const s = { ...emptyBundles(), dismissed: [{ itemIds: ["1001", "1002"], at: NOW - 30 * DAY }] };
    expect(mergeGroups(s, null, ruleGroups(games, NOW), NOW)).toHaveLength(0);
  });
});

describe("percentages", () => {
  it("keep what the seller gets at or above the floor, and the price sensible", () => {
    const i = item("1", "x", { price: 20, floor: 16, sensible: 1 });
    const p = maxPercent(i);
    expect(20 * (1 - p / 100)).toBeGreaterThanOrEqual(16);
    expect(20 * (1 - (p + 5) / 100)).toBeLessThan(16);
    expect(maxPercent(item("1", "x", { price: 20, sensible: 18 }))).toBe(10);
    expect(unfit(item("1", "x", { floor: 20 }))).toMatch(/no room/);
  });

  it("are modest, never fall as more are bought, cap at the tightest item and fit the group's size", () => {
    expect(tiersFor(games.slice(0, 2))).toEqual([{ count: 2, percent: 5 }]);
    expect(tiersFor(games).map((t) => t.percent)).toEqual([5, 10]);
    const four = [...games, item("1004", "Chess clock", { sensible: 18 })];
    expect(tiersFor(four).map((t) => t.percent)).toEqual([5, 10, 10]);
    const slow = four.map((i) => ({ ...i, listedDays: 90, sensible: 5 }));
    expect(tiersFor(slow).map((t) => t.percent)).toEqual([10, 15, 20]);
  });

  it("are explained in pounds, what the buyer pays and what the seller gets", () => {
    const [e] = examples([item("1", "a", { price: 10 }), item("2", "b", { price: 20 })], [{ count: 2, percent: 10 }]);
    expect(e.low).toMatchObject({ full: 32.3, pays: 29.09, saves: 3.21 });
    expect(e.low.youGet).toBe(27);
  });
});

describe("rotation", () => {
  const books = [item("3001", "Crime paperback", { price: 30 }), item("3002", "Space paperback", { price: 30 })];
  const base = (): BundleState => ({ ...emptyBundles(), groups: ruleGroups([...games, ...books], NOW) });
  const running = (days: number): BundleState => ({ ...base(), active: { groupId: base().groups[0].id, name: "Board and table games", source: "rules", itemIds: ["1001", "1002", "1003"], tiers: [{ count: 2, percent: 5 }, { count: 3, percent: 10 }], excluded: ["3001", "3002"], since: NOW - days * DAY, updatedAt: NOW - days * DAY, by: "K" } });
  const live = map([...games, ...books]);

  it("activates the best group and excludes everything else", () => {
    const x = suggest(base(), live, 0, NOW)!;
    expect(x.action).toBe("activate");
    expect([...x.itemIds, ...x.exclude].sort()).toEqual([...live.keys()].sort());
    expect(guide(x)[0].steps.join(" ")).toMatch(/nearest lower.*24 hours/s);
  });

  it("doesn't swap early or for a small gain, and does for a clear one after 14 days", () => {
    const rich = map([...games, ...books.map((b) => ({ ...b, price: 200, sensible: 50 }))]);
    expect(suggest(running(5), rich, 0, NOW)).toBeNull();
    expect(suggest(running(20), rich, 0, NOW)).toMatchObject({ action: "swap", name: "Books" });
    const close = map([...games, ...books.map((b) => ({ ...b, price: 36 }))]);
    expect(suggest(running(20), close, 0, NOW)).toBeNull();
  });

  it("swaps at once when the group has run down, or asks to turn it off", () => {
    expect(suggest(running(2), map([games[0], ...books]), 0, NOW)).toMatchObject({ action: "swap" });
    expect(suggest(running(2), map([games[0]]), 0, NOW)).toMatchObject({ action: "off" });
  });

  it("asks to exclude a new listing that joined by default, and lowers an unsafe percentage, but a sale alone changes nothing", () => {
    const x = suggest(running(3), map([...games, ...books, stand]), 0, NOW)!;
    expect(x).toMatchObject({ action: "update" });
    expect(x.exclude).toContain("2002");
    expect(suggest(running(3), map([games[0], games[1], ...books]), 0, NOW)).toBeNull();
    const tight = map([{ ...games[0], sensible: 18.9 }, games[1], games[2], ...books]);
    expect(suggest(running(3), tight, 0, NOW)!.tiers.map((t) => t.percent)).toEqual([5, 5]);
  });

  it("counts only orders of several of the group's items since it began", () => {
    const a = { itemIds: ["1001", "1002"], since: 100 };
    expect(ordersWith(a, [{ created_at: 200, items: { "1001": { quantity: 1 }, "1002": { quantity: 1 } } }, { created_at: 200, items: { "1001": { quantity: 1 }, "9": { quantity: 1 } } }, { created_at: 50, items: { "1001": { quantity: 2 } } }])).toBe(1);
  });
});

describe("a group that has shrunk or is worth too little", () => {
  const hockey = item("4001", "Pro Hockey Air Hockey Game", { price: 11.99, sensible: 9 });
  const chess = item("4002", "HTI Traditional Games Chess Set", { price: 1.99, sensible: 1.5 });
  const draughts = item("4003", "Wooden draughts board game", { price: 4.5, sensible: 3.5 });
  const books = [item("3001", "Crime paperback", { price: 30 }), item("3002", "Space paperback", { price: 30 })];
  const active = (days: number) => ({ groupId: "r-board-and-table-games", name: "Board and table games", source: "rules" as const, itemIds: ["4001", "4002", "4003"], tiers: [{ count: 2 as const, percent: 10 }, { count: 3 as const, percent: 15 }], excluded: [], since: NOW - days * DAY, updatedAt: NOW - days * DAY, by: "Khush" });

  it("isn't worth running under £20 in all, and says why", () => {
    const e = evaluate({ id: "g", name: "g", itemIds: ["4001", "4002"], source: "rules", reason: "", at: 0 }, map([hockey, chess]));
    expect(e.tiers).toEqual([{ count: 2, percent: 10 }]);
    expect(e.valid).toBe(false);
    expect(e.problem).toMatch(/£13\.98 in all, under £20/);
    expect(evaluate({ id: "g", name: "g", itemIds: ["1001", "1002"], source: "rules", reason: "", at: 0 }, map(games)).problem).toBeNull();
  });

  it("asks the seller to turn it off when one sold and the rest are worth too little, and nothing else is ready", () => {
    const live = map([hockey, chess]);
    const s: BundleState = { ...emptyBundles(), groups: ruleGroups([hockey, chess], NOW), active: active(34) };
    const x = suggest(s, live, 0, NOW)!;
    expect(x).toMatchObject({ action: "off", itemIds: [], tiers: [] });
    expect(x.why).toMatch(/worth £13\.98.*turn bundle discounts off/);
  });

  it("swaps to a better group instead when there is one", () => {
    const live = map([hockey, chess, ...books]);
    const s: BundleState = { ...emptyBundles(), groups: ruleGroups([hockey, chess, ...books], NOW), active: active(3) };
    expect(suggest(s, live, 0, NOW)).toMatchObject({ action: "swap", name: "Books" });
  });

  it("never suggests a group that's worth too little to begin with", () => {
    expect(suggest({ ...emptyBundles(), groups: ruleGroups([hockey, chess], NOW) }, map([hockey, chess]), 0, NOW)).toBeNull();
  });

  it("keeps only the tiers a buyer can still reach", () => {
    const tiers = active(0).tiers;
    expect(reachable(tiers, [hockey, chess])).toEqual([{ count: 2, percent: 10 }]);
    expect(reachable(tiers, [hockey, { ...chess, quantity: 2 }])).toEqual(tiers);
    expect(reachable(tiers, [hockey])).toEqual([]);
  });

  it("shows the buyer's total with the fee, the seller's listed total and what the seller gets", () => {
    const [e] = examples([hockey, chess], [{ count: 2, percent: 10 }]);
    expect(e.low).toMatchObject({ full: 15.16, pays: 13.67, saves: 1.49, listed: 13.98, youGet: 12.58 });
  });
});

describe("nightly and the page", () => {
  let env: Env;
  beforeEach(async () => {
    env = { store: memoryStore() } as Env;
    await seedSnapshot(env.store, NOW, [...games, mic, stand].map((i) => ({ item_id: i.itemId, title: i.title, price: i.price })));
  });
  const k = { name: "K", role: "owner" };
  const call = async (path: string, body?: any, user = k) => {
    const r = (await handleBundles(env, path, body === undefined ? "GET" : "POST", async () => body, user, NOW))!;
    return { status: r.status, body: (await r.json()) as any };
  };

  it("files one to-do, and its Done marks the group active", async () => {
    expect(await reviewBundles(env, NOW)).toMatch(/Claude is off/);
    const open = (await env.store.todos.list("open")).filter((t) => t.code === BUNDLE_TODO);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ kind: "you", source: "bundles" });
    expect(await bundleTodoClosed(env, open[0].fingerprint, "done", "K", NOW)).toBe(true);
    const v = (await call("/bundles")).body;
    expect(v.active.items).toHaveLength(3);
    expect(v.suggestion).toBeNull();
    await reviewBundles(env, NOW + DAY);
    expect((await env.store.todos.list("open")).filter((t) => t.code === BUNDLE_TODO)).toHaveLength(0);
  });

  it("a Claude failure keeps the groups and doesn't count as the weekly run", async () => {
    await env.store.kv.setJson("bundle_assistant", { ...emptyBundles(), groups: [{ id: "c-1", name: "Kept", itemIds: ["2001", "1001"], source: "claude", reason: "", at: 0 }] });
    const api = { create: vi.fn(async () => { throw new Error("overloaded"); }) } as any;
    expect(await reviewBundles({ ...env, ANTHROPIC_API_KEY: "k" } as Env, NOW, api)).toMatch(/Claude's part failed/);
    const s = (await env.store.kv.getJson<BundleState>("bundle_assistant"))!;
    expect(s.groups.map((g) => g.id)).toContain("c-1");
    expect(s.claudeAt).toBeNull();
    expect((await env.store.jobs.recentEvents({ since: 0 })).map((e) => e.kind)).toContain("bundles.claude");
  });

  it("lets only the owner change groups; a manager can confirm; stale confirmations are refused", async () => {
    const m = { name: "M", role: "manager" };
    expect((await call("/bundles/groups", { name: "Mine", itemIds: ["1001", "2001"] }, m)).status).toBe(403);
    const made = (await call("/bundles/groups", { name: "Mine", itemIds: ["1001", "2001"] })).body.groups.find((g: any) => g.name === "Mine");
    expect(made.source).toBe("k");
    expect((await call(`/bundles/groups/${made.id}/choose`, {})).body.suggestion.groupId).toBe(made.id);
    const key = (await call("/bundles")).body.suggestion.key;
    expect((await call("/bundles/confirm", { key: "old" }, m)).status).toBe(409);
    expect((await call("/bundles/confirm", { key }, m)).body.active).toMatchObject({ name: "Mine", by: "M" });
    expect(await confirmBundle(env, key, "K", NOW)).toBe(false);
    await call(`/bundles/groups/${made.id}/dismiss`, {});
    await reviewBundles(env, NOW);
    expect((await call("/bundles")).body.groups.map((g: any) => g.id)).not.toContain(made.id);
  });

  it("shows a running tier that needs more listings than are left apart from the ones a buyer can reach", async () => {
    const tiers = [{ count: 2, percent: 5 }, { count: 3, percent: 10 }, { count: 4, percent: 15 }];
    await env.store.kv.setJson("bundle_assistant", { ...emptyBundles(), active: { groupId: "r-board-and-table-games", name: "Board and table games", source: "rules", itemIds: ["1001", "1002", "1003", "gone"], tiers, excluded: ["2001", "2002"], since: NOW - 5 * DAY, updatedAt: NOW - 5 * DAY, by: "K" } });
    const v = (await call("/bundles")).body;
    expect(v.active.tiers).toEqual(tiers.slice(0, 2));
    expect(v.active.unreachable).toEqual([tiers[2]]);
    expect(v.active.sold).toBe(1);
    expect(v.active.examples.map((e: any) => e.count)).toEqual([2, 3]);
  });

  it("snoozes a suggestion for two weeks", async () => {
    const key = (await call("/bundles")).body.suggestion.key;
    expect((await call("/bundles/snooze", { key })).body.suggestion).toBeNull();
    expect(await reviewBundles(env, NOW + 15 * DAY)).toMatch(/suggests: activate/);
  });
});

describe("waits that can't be relied on", () => {
  it("are null past a year, never billions of days", () => {
    for (const d of [366, 18_864_252, Infinity, NaN, null, "9"]) expect(reliableDays(d)).toBeNull();
    expect(reliableDays(12.4)).toBe(12);
    const day = (n: number) => NOW - n * DAY;
    const mk = marketState(Array.from({ length: 8 }, (_, i) => ({ total: 12.5, at: day(i * 8 + 1) })) as any, [] as any, { now: NOW } as any);
    const d = decide({ market: mk, costs: { postage: 0 }, current: 60 });
    expect(hazard(d.total!, mk.mNow!, 0.01, 2)).toBeLessThan(1 / 365);
    expect(d.options[1].daysToSell).toBeNull();
  });

  it("never lead to accepting less than the asking price; the full price is always accepted", () => {
    const o = { total: 36, price: 36, daysToSell: 18_864_252, chance30: 0, keeps: 36, expectedValue: -20 };
    const decision = { strategy: "compete" as const, price: 36, total: 36, options: [o, o, o], why: "", confidence: 0.5 };
    const ask = (offer: number, d: any = decision) => answerOffer({ offer, asking: 36, decision: d, market: null as MarketState | null, postage: 0, floor: null })!;
    expect(ask(10).action).toBe("decline");
    expect(ask(34).action).toBe("counter");
    expect(ask(30).counterPrice).toBeLessThanOrEqual(36);
    expect(ask(36).action).toBe("accept");
    expect(ask(36, { ...decision, strategy: "ask", price: null, options: [] }).action).toBe("accept");
  });

  it("leave promotion unjudged rather than 'doesn't pay'", () => {
    const market = { mNow: 12.5, mLong: 12.5, demand28: 0.011, demand91: 0.011, supply: 2.8, regime: "normal", weeksOfSupply: 30, valueFloor: 7 } as MarketState;
    const a = promotionAdvice({ price: 36, postage: 0, floor: null, listedDays: 60, views7d: 1, watchers: 0, impressions7d: 20, market, suggestedRate: 8, ebayRecommends: true, currentRate: null });
    expect(a.why).toMatch(/can't be judged/);
    expect(a.action).toBe("none");
  });
});

describe("orders confirm the setting on eBay", () => {
  const set = NOW - 10 * DAY;
  const a = { groupId: "g", name: "Board and table games", source: "rules" as const, itemIds: ["1001", "1002", "1003"], tiers: [{ count: 2 as const, percent: 5 }], excluded: [], since: set, updatedAt: set, by: "K" };
  const order = (id: string, at: number, discount: number | null | undefined, ids = ["1001", "1002"]) => ({ order_id: id, created_at: at, items: Object.fromEntries(ids.map((i) => [i, { quantity: 1, ...(discount === undefined ? {} : { discount }) }])) });

  it("counts a discounted multi-item order for it, and one eBay says had none against it, after the first day", () => {
    const e = bundleEvidence(a, [order("a", set + DAY / 2, 0), order("b", set + 2 * DAY, 0.5), order("c", set + 3 * DAY, 0), order("d", set + 3 * DAY, undefined), order("e", set + 3 * DAY, 0, ["1001", "2002"])]);
    expect(e.discounted.map((o) => o.order_id)).toEqual(["b"]);
    expect(e.plain.map((o) => o.order_id)).toEqual(["c"]);
  });

  it("marks it confirmed, and files a to-do only for undiscounted orders after the last discounted one", () => {
    const s: BundleState = { ...emptyBundles(), active: { ...a } };
    expect(checkOnEbay(s, [order("b", set + 2 * DAY, 0.5)], NOW)).toBeNull();
    expect(s.active!.confirmedAt).toBe(set + 2 * DAY);
    const todo = checkOnEbay(s, [order("b", set + 2 * DAY, 0.5), order("c", set + 3 * DAY, 0)], NOW)!;
    expect(todo).toMatchObject({ code: BUNDLE_OFF_TODO, title: "The bundle discount looks off on eBay", fingerprint: "c" });
    expect(todo.detail).toContain(BUNDLE_URL);
    expect(checkOnEbay(s, [order("c", set + 3 * DAY, 0), order("f", set + 4 * DAY, 1)], NOW)).toBeNull();
  });

  it("files and clears the to-do in the nightly run, with a sold listing's orders still counted", async () => {
    const env = { store: memoryStore() } as Env;
    await seedSnapshot(env.store, NOW, [games[0], games[2], mic].map((i) => ({ item_id: i.itemId, title: i.title, price: i.price })));
    await env.store.kv.setJson("bundle_assistant", { ...emptyBundles(), active: { ...a } });
    const sync = (o: any[]) => env.store.orders.upsertFromApi(o.map((x) => ({ orderId: x.order_id, createdAt: x.created_at, total: 10, fees: 1, currency: "GBP", status: "PAID", items: Object.entries(x.items).map(([itemId, i]: any) => ({ itemId, title: "x", quantity: 1, price: 5, discount: i.discount })) })));
    await sync([order("c", set + 3 * DAY, 0)]);
    await reviewBundles(env, NOW);
    expect((await env.store.todos.list("open")).map((t) => t.code)).toContain(BUNDLE_OFF_TODO);
    await sync([order("g", set + 5 * DAY, 0.4)]);
    await reviewBundles(env, NOW + DAY);
    expect((await env.store.todos.list("open")).map((t) => t.code)).not.toContain(BUNDLE_OFF_TODO);
    const s = (await env.store.kv.getJson<BundleState>("bundle_assistant"))!;
    expect(s.active!.confirmedAt).toBe(set + 5 * DAY);
    // 1002 sold: it left the group quietly, and its orders still count.
    expect(s.active!.itemIds).toEqual(["1001", "1003"]);
    expect(s.active!.gone).toEqual(["1002"]);
    expect(ordersWith(s.active!, [order("c", set + 3 * DAY, 0)])).toBe(1);
  });
});

describe("a quicker manual step", () => {
  const books = [item("3001", "Crime paperback", { price: 30 }), item("3002", "Space paperback", { price: 30 })];
  const running = (): BundleState => ({
    ...emptyBundles(),
    groups: ruleGroups([...games, ...books], NOW),
    ebayExcluded: ["3001", "3002"],
    active: { groupId: "r-board-and-table-games", name: "Board and table games", source: "rules", itemIds: ["1001", "1002", "1003"], tiers: [{ count: 2, percent: 5 }, { count: 3, percent: 10 }], excluded: ["3001", "3002"], since: NOW - 3 * DAY, updatedAt: NOW - 3 * DAY, by: "K" },
  });
  const live = map([...games, ...books, stand]);
  const titleOf = (id: string) => live.get(id)?.title ?? id;

  it("lists only the listings to select or unselect, with a link straight to eBay's page", () => {
    const x = suggest(running(), live, 0, NOW)!;
    expect(x.delta).toEqual({ exclude: ["2002"], include: [] });
    const steps = guide(x, titleOf)[0];
    expect(steps.where).toMatch(/direct link/);
    expect(steps.steps[0]).toContain("https://www.ebay.co.uk/sh/mktv2/promotionmanager/bundlediscount");
    expect(steps.steps.join(" ")).toMatch(/Select "TV stand"\. Leave the rest as they are\./);
    expect(steps.steps.join(" ")).not.toMatch(/Crime paperback/);
    expect(bundleTodo(x, titleOf).detail).toContain(BUNDLE_URL);
  });

  it("gives the whole list the first time, when what's on eBay isn't known", () => {
    const x = suggest({ ...emptyBundles(), groups: ruleGroups([...games, ...books], NOW) }, map([...games, ...books]), 0, NOW)!;
    expect(x.delta).toBeNull();
    expect(guide(x)[0].steps.join(" ")).toMatch(/marked Exclude on the Bundles page/);
  });

  it("asks about a new listing as it goes live, and its answer excludes it or keeps it in", async () => {
    const env = { store: memoryStore() } as Env;
    await env.store.kv.setJson("bundle_assistant", running());
    expect(await bundleNewListing(env, "2002", "TV stand", NOW)).toBe(true);
    const [todo] = (await env.store.todos.list("open")).filter((t) => t.code === BUNDLE_NEW_TODO);
    expect(todo).toMatchObject({ item_id: "2002", title: "New listing in the bundle discount: exclude it?" });
    expect(todo.detail).toMatch(/isn't one of "Board and table games"/);
    // The nightly suggestion leaves it to that question.
    const s = (await env.store.kv.getJson<BundleState>("bundle_assistant"))!;
    expect(suggest(s, live, 0, NOW)).toBeNull();
    expect(await bundleTodoAction(env, todo, "done", "K", NOW)).toBe(true);
    expect((await env.store.kv.getJson<BundleState>("bundle_assistant"))!.active!.excluded).toContain("2002");
    expect(await bundleNewListing(env, "1004", "Monopoly board game", NOW)).toBe(true);
    const [kept] = (await env.store.todos.list("open")).filter((t) => t.item_id === "1004");
    expect(kept.detail).toMatch(/belongs with/);
    await bundleTodoAction(env, kept, "dismiss", "K", NOW);
    expect((await env.store.kv.getJson<BundleState>("bundle_assistant"))!.active!.itemIds).toContain("1004");
    // From an approved new listing: its item number comes from the draft.
    const d = await env.store.drafts.create("K", NOW);
    await env.store.drafts.setStatus(d.id, "published", NOW, { item_id: "1005", published_at: NOW });
    expect(await bundleOnPublish(env, { payload: JSON.stringify({ draftId: d.id, title: "Chess clock" }) }, NOW)).toBe(true);
    expect((await env.store.todos.list("open")).some((t) => t.code === BUNDLE_NEW_TODO && t.item_id === "1005")).toBe(true);
    // No group running: nothing to ask.
    await env.store.kv.setJson("bundle_assistant", emptyBundles());
    expect(await bundleNewListing(env, "5", "Kettle", NOW)).toBe(false);
  });
});

describe("retiring a group that isn't working", () => {
  const books = [item("3001", "Crime paperback", { price: 15 }), item("3002", "Space paperback", { price: 15 })];
  const state = (days: number, withBooks: boolean): BundleState => ({
    ...emptyBundles(),
    groups: ruleGroups([...games, ...(withBooks ? books : [])], NOW),
    active: { groupId: "r-board-and-table-games", name: "Board and table games", source: "rules", itemIds: ["1001", "1002", "1003"], tiers: [{ count: 2, percent: 5 }, { count: 3, percent: 10 }], excluded: withBooks ? ["3001", "3002"] : [], since: NOW - days * DAY, updatedAt: NOW - days * DAY, by: "K" },
  });

  it("after 28 days with no multi-item order, suggests a swap even to a weaker group, or turning it off", () => {
    const withBooks = map([...games, ...books]);
    expect(suggest(state(20, true), withBooks, 0, NOW)).toBeNull();
    const swap = suggest(state(28, true), withBooks, 0, NOW)!;
    expect(swap).toMatchObject({ action: "swap", name: "Books" });
    expect(swap.why).toMatch(/run 28 days without one order of several/);
    const off = suggest(state(30, false), map(games), 0, NOW)!;
    expect(off).toMatchObject({ action: "off" });
    expect(off.why).toMatch(/No other group is ready/);
    expect(suggest(state(30, false), map(games), 1, NOW)).toBeNull();
    expect(suggest({ ...state(30, false), snoozed: { "r-board-and-table-games": NOW + DAY } }, map(games), 0, NOW)).toBeNull();
  });

  it("drops sold and ended listings from the stored group without a to-do", () => {
    const s = state(5, false);
    expect(dropGone(s, map([games[0], games[1]]))).toBe(true);
    expect(s.active!.itemIds).toEqual(["1001", "1002"]);
    expect(dropGone(s, map([games[0], games[1]]))).toBe(false);
  });
});

describe("an order's discount", () => {
  it("comes from eBay's discounted cost, else its promotions, and is unknown when eBay says neither", async () => {
    const { toOrder } = await import("../src/ebay/sell");
    const o = (li: any) => toOrder({ orderId: "1", creationDate: "2026-12-01T00:00:00Z", lineItems: [{ legacyItemId: "9", title: "x", quantity: 1, lineItemCost: { value: "10.00" }, ...li }] }).items[0];
    expect(o({ discountedLineItemCost: { value: "9.00" }, appliedPromotions: [] }).discount).toBe(1);
    expect(o({ appliedPromotions: [{ discountAmount: { value: "0.50" } }] }).discount).toBe(0.5);
    expect(o({ appliedPromotions: [] }).discount).toBe(0);
    expect(o({}).discount).toBeUndefined();
  });
});
