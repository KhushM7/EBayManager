import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { memoryStore } from "../src/store";
import { LOCKED_KINDS } from "../src/rules";
import { createProposal, decide, getProposal } from "../src/proposals";
import { callFor, COMBINED_BY_HAND, COMBINED_POSTAGE_KEY, combinedPlan, findRule, flatRuleBody, postageRevision, WriteRefused, type CombinedPostageState } from "../src/ebay/write";
import { toCombinedRules, toOrder, type CombinedPostageRules } from "../src/ebay/sell";
import { plan, postedFrom, recommend, reviewCombinedPostage } from "../src/combinedpostage";
import { combinedPostageTitle } from "../src/history";
import { seedSnapshot, withEbayTokens } from "./fixtures";

const NOW = Date.UTC(2026, 11, 30);
const none: CombinedPostageRules = { flatType: null, flat: [], promotional: null, duration: "DAYS_14" };

/** A listing as GetItem returns it, parsed. */
const listing = (id: string, o: { cost?: number; policy?: string; intl?: boolean; rule?: string; collection?: boolean; extra?: Record<string, unknown> } = {}) => ({
  ItemID: id,
  Title: `Listing ${id}`,
  ...(o.collection ? { ShipToLocations: "None" } : {}),
  ...(o.policy ? { SellerProfiles: { SellerShippingProfile: { ShippingProfileID: "9", ShippingProfileName: o.policy } } } : {}),
  ShippingDetails: {
    ShippingType: "Flat",
    ShippingServiceOptions: [
      { ShippingServicePriority: 1, ShippingService: "UK_RoyalMailSecondClassStandard", ShippingServiceCost: { "#text": o.cost ?? 3.2, "@_currencyID": "GBP" }, ...(o.extra ?? {}) },
      { ShippingServicePriority: 2, ShippingService: "UK_CollectInPerson", ShippingServiceCost: { "#text": 0, "@_currencyID": "GBP" } },
    ],
    ...(o.intl ? { InternationalShippingServiceOption: { ShippingService: "UK_IntlStandard" } } : {}),
    ShippingDiscountProfileID: o.rule ?? "0",
  },
});

describe("what rule to have", () => {
  it("adds nothing for extra small items, a quarter of the postage for bigger ones, and needs two posted listings", () => {
    expect(recommend([3.2, 2.7, 3.5])).toEqual({ extra: 0, median: 3.2, posted: 3, small: 3 });
    expect(recommend([7.99, 8.5, 3])).toMatchObject({ extra: 2, median: 7.99 });
    expect(recommend([12, 14])).toMatchObject({ extra: 2.5 });
    expect(recommend([5, 5.5])).toMatchObject({ extra: 1.5 });
    expect(recommend([3.2, 0])).toBeNull();
  });

  it("makes one when there's none, keeps a good one, changes a poor one in its own type, and leaves weight rules alone", () => {
    const rec = recommend([3, 3, 3])!;
    expect(plan(none, rec)).toMatchObject({ action: "create", ruleType: "EACH_ADDITIONAL_AMOUNT", value: 0 });
    const good = toCombinedRules({ flatShippingRule: { combinedShippingRuleType: "EACH_ADDITIONAL_AMOUNT", combinedShippingRules: [{ combinedShippingRuleId: "7", eachAdditionalAmount: { currency: "GBP", value: "0.50" } }] } });
    expect(plan(good, rec)).toMatchObject({ action: "keep", ruleId: "7" });
    const poor = toCombinedRules({ flatShippingRule: { combinedShippingRuleType: "EACH_ADDITIONAL_AMOUNT_OFF", combinedShippingRules: [{ combinedShippingRuleId: "8", eachAdditionalAmountOffShippingCost: { currency: "GBP", value: "0.50" } }] } });
    expect(plan(poor, rec)).toMatchObject({ action: "update", ruleId: "8", ruleType: "EACH_ADDITIONAL_AMOUNT_OFF", value: 3 });
    const weight = toCombinedRules({ flatShippingRule: { combinedShippingRuleType: "COMBINED_ITEM_WEIGHT", combinedShippingRules: [{ combinedShippingRuleId: "9" }] } });
    expect(plan(weight, rec).action).toBe("none");
  });

  it("finds the rule eBay made, by the app's name or its figure", () => {
    const rules = toCombinedRules({ flatShippingRule: { combinedShippingRuleType: "EACH_ADDITIONAL_AMOUNT", combinedShippingRules: [{ combinedShippingRuleId: "1", eachAdditionalAmount: { value: "1.00" } }, { combinedShippingRuleId: "2", eachAdditionalAmount: { value: "0.00" } }] } });
    expect(findRule(rules, { ruleType: "EACH_ADDITIONAL_AMOUNT", value: 0 })).toBe("2");
    expect(findRule(rules, { ruleType: "EACH_ADDITIONAL_PERCENT_OFF", value: 100 })).toBeNull();
  });
});

describe("the gate", () => {
  const build = (a: Record<string, unknown>) => callFor({ kind: "combined_postage", item_id: null, payload: JSON.stringify(a) });
  it("is locked to approval and refuses anything outside the limits", () => {
    expect(LOCKED_KINDS).toContain("combined_postage");
    expect(build({ action: "create", ruleType: "EACH_ADDITIONAL_AMOUNT", value: 0, itemIds: ["123456789012"] }).combined).toMatchObject({ action: "create", value: 0 });
    expect(() => build({ action: "create", ruleType: "EACH_ADDITIONAL_AMOUNT", value: 25 })).toThrow(WriteRefused);
    expect(() => build({ action: "create", ruleType: "COMBINED_ITEM_WEIGHT", value: 1 })).toThrow(WriteRefused);
    expect(() => build({ action: "update", ruleType: "EACH_ADDITIONAL_AMOUNT", value: 1 })).toThrow(/needs its eBay id/);
    expect(() => build({ action: "attach", ruleId: "7", ruleType: "EACH_ADDITIONAL_AMOUNT", value: 0, itemIds: [] })).toThrow(WriteRefused);
    expect(() => build({ action: "attach", ruleId: "7", ruleType: "EACH_ADDITIONAL_AMOUNT", value: 0, itemIds: ["<x>"] })).toThrow(WriteRefused);
    expect(() => build({ action: "drop", ruleType: "EACH_ADDITIONAL_AMOUNT", value: 0 })).toThrow(WriteRefused);
  });

  it("sends the rule as eBay's createFlatShippingRules and updateFlatShippingRules take it", () => {
    const create = combinedPlan({ action: "create", ruleType: "EACH_ADDITIONAL_AMOUNT", value: 0, duration: "DAYS_14" });
    expect(flatRuleBody(create)).toEqual({
      combinedDuration: "DAYS_14",
      flatShippingRule: { combinedShippingRuleType: "EACH_ADDITIONAL_AMOUNT", combinedShippingRules: [{ combinedShippingRuleName: "EbayManager combined postage", eachAdditionalAmount: { currency: "GBP", value: "0.00" } }] },
    });
    const update = combinedPlan({ action: "update", ruleId: "8", ruleType: "EACH_ADDITIONAL_PERCENT_OFF", value: 100 });
    expect(flatRuleBody(update).flatShippingRule.combinedShippingRules[0]).toEqual({ combinedShippingRuleId: "8", combinedShippingRuleName: "EbayManager combined postage", eachAdditionalPercentOffShippingCost: 100 });
  });

  it("copies a listing's postage whole with the rule, and leaves policies, international postage and unknown settings to the owner", () => {
    const r = postageRevision(listing("111", { cost: 3.2 }), "555");
    if (!("xml" in r)) throw new Error(r.skip);
    expect(r.xml).toContain("<ShippingService>UK_RoyalMailSecondClassStandard</ShippingService><ShippingServiceCost currencyID=\"GBP\">3.20</ShippingServiceCost>");
    expect(r.xml).toContain("<ShippingService>UK_CollectInPerson</ShippingService>");
    expect(r.xml).toContain("<ShippingDiscountProfileID>555</ShippingDiscountProfileID>");
    expect(postageRevision(listing("1", { policy: "Small parcels" }), "555")).toEqual({ skip: expect.stringMatching(/postage policy "Small parcels"/) });
    expect(postageRevision(listing("1", { intl: true }), "555")).toEqual({ skip: expect.stringMatching(/international/) });
    expect(postageRevision(listing("1", { extra: { ShippingSurcharge: "1.00" } }), "555")).toEqual({ skip: expect.stringMatching(/ShippingSurcharge/) });
    expect(postageRevision(listing("1", { collection: true }), "555")).toEqual({ skip: expect.stringMatching(/collection only/) });
  });

  it("words a label for History", () => {
    expect(combinedPostageTitle({ action: "create", ruleType: "EACH_ADDITIONAL_AMOUNT", value: 0, itemIds: ["1", "2"] })).toBe("Combined postage: each extra item posts free on 2 listings");
    expect(combinedPostageTitle({ action: "attach", ruleType: "EACH_ADDITIONAL_AMOUNT", value: 0, itemIds: ["1"] })).toBe("Combined postage rule on 1 listing");
  });
});

describe("the nightly review", () => {
  let env: Env;
  const ids = ["110000000001", "110000000002", "110000000003"];
  beforeEach(async () => {
    env = { store: memoryStore(), EBAY_ENV: "sandbox", WRITE_MODE: "approval", PUBLIC_URL: "https://test.example", SIGNING_KEY: "k", NTFY_TOPIC: "" } as Env;
    await seedSnapshot(env.store, NOW, ids.map((item_id) => ({ item_id, price: 10 })));
  });
  const items: Record<string, any> = { [ids[0]]: listing(ids[0]), [ids[1]]: listing(ids[1], { cost: 2.9 }), [ids[2]]: listing(ids[2], { policy: "Parcels" }) };
  const read = async (_: Env, id: string) => items[id];

  it("proposes a rule when there's none, for the listings the app can change, and only once", async () => {
    expect(await reviewCombinedPostage(env, NOW, { rules: async () => none, read })).toMatch(/proposed: Combined postage: each extra item posts free/);
    const [p] = await env.store.proposals.listWhere([{ f: "kind", op: "=", v: "combined_postage" }]);
    const a = JSON.parse(p.payload);
    expect(a).toMatchObject({ action: "create", ruleType: "EACH_ADDITIONAL_AMOUNT", value: 0, duration: "DAYS_14" });
    expect(a.itemIds).toEqual([ids[0], ids[1]]);
    expect(p.reason).toMatch(/pays postage twice.*1 more can't be changed by the app/s);
    expect(await reviewCombinedPostage(env, NOW, { rules: async () => none, read })).toMatch(/already waiting/);
  });

  it("puts a good rule on listings without it, files the by-hand ones, and stays quiet once all have it", async () => {
    const good = toCombinedRules({ flatShippingRule: { combinedShippingRuleType: "EACH_ADDITIONAL_AMOUNT", combinedShippingRules: [{ combinedShippingRuleId: "7", eachAdditionalAmount: { value: "0.00" } }] } });
    expect(await reviewCombinedPostage(env, NOW, { rules: async () => good, read })).toMatch(/put the rule on 2 listings/);
    const todo = (await env.store.todos.list("open")).find((t) => t.code === COMBINED_BY_HAND)!;
    expect(todo.detail).toMatch(/Listing 110000000003: on the postage policy "Parcels"/);
    const done = { ...items, [ids[0]]: listing(ids[0], { rule: "7" }), [ids[1]]: listing(ids[1], { rule: "7" }), [ids[2]]: listing(ids[2], { policy: "Parcels", rule: "7" }) };
    const quiet = memoryStore();
    await seedSnapshot(quiet, NOW, ids.map((item_id) => ({ item_id, price: 10 })));
    expect(await reviewCombinedPostage({ ...env, store: quiet }, NOW, { rules: async () => good, read: async (_, id) => done[id] })).toMatch(/is fine and on every listing/);
    expect(await quiet.proposals.listWhere([{ f: "kind", op: "=", v: "combined_postage" }])).toHaveLength(0);
  });

  it("reads a listing's postage and rule from GetItem", () => {
    expect(postedFrom(listing("1", { cost: 4.5, rule: "7" }))).toMatchObject({ postage: 4.5, ruleId: "7", byHand: null });
    expect(postedFrom(listing("1", { collection: true })).postage).toBeNull();
  });
});

describe("applying an approved rule", () => {
  let env: Env;
  let calls: { method: string; path: string; call: string | null; body: string }[];
  beforeEach(async () => {
    env = { store: memoryStore(), EBAY_ENV: "sandbox", WRITE_MODE: "approval", EBAY_SITE_ID: "3", EBAY_MARKETPLACE: "EBAY_GB", PUBLIC_URL: "https://test.example", SIGNING_KEY: "k", NTFY_TOPIC: "" } as Env;
    await withEbayTokens(env.store);
    calls = [];
    const getItem = (id: string, policy = false) =>
      `<GetItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><Item><ItemID>${id}</ItemID><Title>Item ${id}</Title>${policy ? "<SellerProfiles><SellerShippingProfile><ShippingProfileName>Parcels</ShippingProfileName></SellerShippingProfile></SellerProfiles>" : ""}<ShippingDetails><ShippingType>Flat</ShippingType><ShippingServiceOptions><ShippingServicePriority>1</ShippingServicePriority><ShippingService>UK_RoyalMailSecondClassStandard</ShippingService><ShippingServiceCost currencyID="GBP">3.20</ShippingServiceCost></ShippingServiceOptions><ShippingDiscountProfileID>0</ShippingDiscountProfileID></ShippingDetails></Item></GetItemResponse>`;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: any, init: any) => {
        const url = new URL(String(u));
        const call = init?.headers?.["X-EBAY-API-CALL-NAME"] ?? null;
        calls.push({ method: init?.method ?? "GET", path: url.pathname, call, body: String(init?.body ?? "") });
        if (call === "GetItem") {
          const id = String(init.body).match(/<ItemID>(\d+)<\/ItemID>/)![1];
          return new Response(getItem(id, id === "110000000003"));
        }
        if (call === "ReviseFixedPriceItem") return new Response(`<ReviseFixedPriceItemResponse><Ack>Success</Ack></ReviseFixedPriceItemResponse>`);
        if (url.pathname.endsWith("/create_flat_shipping_rules")) return new Response(null, { status: 204 });
        if (url.pathname.endsWith("/combined_shipping_rules"))
          return new Response(JSON.stringify({ combinedDuration: "DAYS_14", flatShippingRule: { combinedShippingRuleType: "EACH_ADDITIONAL_AMOUNT", combinedShippingRules: [{ combinedShippingRuleId: "555", combinedShippingRuleName: "EbayManager combined postage", eachAdditionalAmount: { currency: "GBP", value: "0.00" } }] } }));
        return new Response("unexpected", { status: 500 });
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("makes the rule, reads its id back, sets it on each listing, and lists the rest as a to-do", async () => {
    const p = await createProposal(env, { kind: "combined_postage", payload: { action: "create", ruleType: "EACH_ADDITIONAL_AMOUNT", value: 0, duration: "DAYS_14", itemIds: ["110000000001", "110000000003"] } });
    expect(await decide(env, p.id, "approve")).toBe("Combined postage rule made: each extra item adds £0.00; set on 1 of 2 listings; 1 left to set by hand (see the Inbox)");
    expect((await getProposal(env, p.id))?.status).toBe("applied");
    const create = calls.find((c) => c.path.endsWith("/create_flat_shipping_rules"))!;
    expect(create.method).toBe("POST");
    expect(JSON.parse(create.body).flatShippingRule.combinedShippingRules[0].eachAdditionalAmount).toEqual({ currency: "GBP", value: "0.00" });
    const revise = calls.filter((c) => c.call === "ReviseFixedPriceItem");
    expect(revise).toHaveLength(1);
    expect(revise[0].body).toContain("<ItemID>110000000001</ItemID>");
    expect(revise[0].body).toContain("<ShippingDiscountProfileID>555</ShippingDiscountProfileID>");
    expect((await env.store.audit.recent(10)).map((r) => `${r.call}:${r.outcome}`).sort()).toEqual(["ReviseFixedPriceItem:applied", "createFlatShippingRules:applied"]);
    expect(await env.store.kv.getJson<CombinedPostageState>(COMBINED_POSTAGE_KEY)).toMatchObject({ ruleId: "555", verified: true });
    const todo = (await env.store.todos.list("open")).find((t) => t.code === COMBINED_BY_HAND)!;
    expect(todo.detail).toMatch(/Item 110000000003: on the postage policy "Parcels"/);
  });

  it("gives a new listing the rule from the start once eBay has taken it", async () => {
    await env.store.kv.setJson(COMBINED_POSTAGE_KEY, { ruleId: "555", ruleType: "EACH_ADDITIONAL_AMOUNT", value: 0, verified: true, at: NOW });
    const built = callFor({ kind: "create_listing", item_id: null, payload: JSON.stringify({ title: "t", description: "d", categoryId: "1", price: 5, conditionId: "3000", postcode: "AB1 2CD", shippingCost: 3, shippingDiscountProfileId: "555" }) });
    expect(built.xml).toContain("<ShippingDiscountProfileID>555</ShippingDiscountProfileID></ShippingDetails>");
    const plain = callFor({ kind: "create_listing", item_id: null, payload: JSON.stringify({ title: "t", description: "d", categoryId: "1", price: 5, conditionId: "3000", postcode: "AB1 2CD", shippingCost: 3 }) });
    expect(plain.xml).not.toContain("ShippingDiscountProfileID");
  });
});

describe("an order's discount", () => {
  it("comes from eBay's discounted cost, else its promotions, and is unknown when eBay says neither", () => {
    const o = (li: any) => toOrder({ orderId: "1", creationDate: "2026-12-01T00:00:00Z", lineItems: [{ legacyItemId: "9", title: "x", quantity: 1, lineItemCost: { value: "10.00" }, ...li }] }).items[0];
    expect(o({ discountedLineItemCost: { value: "9.00" }, appliedPromotions: [] }).discount).toBe(1);
    expect(o({ appliedPromotions: [{ discountAmount: { value: "0.50" } }] }).discount).toBe(0.5);
    expect(o({ appliedPromotions: [] }).discount).toBe(0);
    expect(o({}).discount).toBeUndefined();
  });
});
