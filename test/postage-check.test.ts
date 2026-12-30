import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Pushes are counted, not sent.
const pushed = vi.hoisted(() => [] as string[]);
vi.mock("../src/notify", () => ({ push: vi.fn(async (_env: unknown, title: string) => (pushed.push(title), true)), envPrefix: () => "" }));

import { memoryStore } from "../src/store";
import type { Env } from "../src/env";
import { handleApi } from "../src/api";
import {
  checkPostageItems,
  judgePostage,
  listedPostage,
  neededTier,
  POSTAGE_SCHEDULE,
  runPostageChecks,
  sizeFromSpecifics,
  weightKgOf,
  type PostageFacts,
  postageShape,
} from "../src/postagecheck";
import { withEbayTokens } from "./fixtures";

const NOW = Date.parse("2026-12-30T10:00:00Z");
const DAY = 86_400_000;

/** A GetItem reply's Item, as the XML parser gives it. */
const item = (o: { id?: string; title?: string; pkg?: string; service?: string; cost?: number; startedDaysAgo?: number; specifics?: [string, string][]; collection?: boolean } = {}) => ({
  ItemID: o.id ?? "111",
  Title: o.title ?? "Clipology Clip Kit, Boxed",
  ListingDetails: { StartTime: new Date(NOW - (o.startedDaysAgo ?? 1) * DAY).toISOString() },
  ...(o.collection ? { ShipToLocations: "None" } : {}),
  ShippingDetails: {
    ShippingType: "Flat",
    ShippingServiceOptions: { ShippingService: o.service ?? "UK_RoyalMailSecondClassStandard", ShippingServiceCost: { "#text": o.cost ?? 1.55, "@_currencyID": "GBP" } },
  },
  ...(o.pkg ? { ShippingPackageDetails: { ShippingPackage: o.pkg } } : {}),
  ...(o.specifics ? { ItemSpecifics: { NameValueList: o.specifics.map(([Name, Value]) => ({ Name, Value })) } } : {}),
});

/** The same as eBay's XML, for the API tests that read eBay through fetch. */
const itemXml = (o: Parameters<typeof item>[0] = {}) => {
  const i = item(o);
  return `<?xml version="1.0" encoding="UTF-8"?><GetItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><Item>
    <ItemID>${i.ItemID}</ItemID><Title>${i.Title}</Title><ListingDetails><StartTime>${i.ListingDetails.StartTime}</StartTime></ListingDetails>
    <ShippingDetails><ShippingType>Flat</ShippingType><ShippingServiceOptions><ShippingService>${o.service ?? "UK_RoyalMailSecondClassStandard"}</ShippingService><ShippingServiceCost currencyID="GBP">1.55</ShippingServiceCost></ShippingServiceOptions></ShippingDetails>
    ${o.pkg ? `<ShippingPackageDetails><ShippingPackage>${o.pkg}</ShippingPackage></ShippingPackageDetails>` : ""}
  </Item></GetItemResponse>`;
};

const facts = (f: Partial<PostageFacts>): PostageFacts => ({ collectionOnly: false, listed: null, needed: null, neededSource: "none", complete: false, isNew: true, planned: null, ...f });

/** A published Add Listing draft for item 111 with its packed parcel. */
async function publishedDraft(env: Env, parcel: { lengthCm: number; widthCm: number; heightCm: number; weightKg: number } | null, postage: Record<string, unknown> = {}) {
  const d = await env.store.drafts.create("K", NOW - 2 * DAY);
  await env.store.drafts.patch(d.id, { parcel, postage: { cost: 1.55, carrier: null, service: null, source: "you", collectionOffered: false, collectionOnly: false, postcode: "SW1A 1AA", ...postage } as any }, NOW - 2 * DAY);
  await env.store.drafts.setStatus(d.id, "published", NOW - DAY, { item_id: "111", published_at: NOW - DAY });
}

beforeEach(() => {
  pushed.length = 0;
});

describe("reading sizes", () => {
  it("reads the listing's size from eBay's package type or service, and none from a flat Royal Mail charge", () => {
    expect(listedPostage(item({ pkg: "Letter" })).tier).toBe("letter");
    expect(listedPostage(item({ pkg: "LargeEnvelope" })).tier).toBe("large_letter");
    expect(listedPostage(item({ pkg: "PackageThickEnvelope" })).tier).toBe("small_parcel");
    expect(listedPostage(item({ service: "UK_RoyalMailTracked48LargeLetter" })).tier).toBe("large_letter");
    const flat = listedPostage(item());
    expect(flat).toMatchObject({ tier: null, collectionOnly: false });
    expect(flat.label).toMatch(/Royal Mail Second Class Standard, £1.55/);
    expect(listedPostage(item({ collection: true })).collectionOnly).toBe(true);
    // The fingerprint follows eBay's postage settings.
    expect(listedPostage(item({ cost: 2 })).fingerprint).not.toBe(flat.fingerprint);
  });

  it("works out the size an item needs, from full or partial facts", () => {
    expect(neededTier({ sides: [22, 15, 0.4], kg: 0.08 })).toBe("letter");
    expect(neededTier({ sides: [30, 20, 2], kg: 0.5 })).toBe("large_letter");
    // Clipology: a boxed kit, 4 cm thick.
    expect(neededTier({ sides: [20, 15, 4], kg: 0.25 })).toBe("small_parcel");
    expect(neededTier({ sides: [50, 40, 30], kg: 5 })).toBe("medium_parcel");
    expect(neededTier({ sides: [80, 20, 20], kg: 3 })).toBe("courier");
    // A lower bound from what's known: a weight alone, or one side alone.
    expect(neededTier({ sides: [], kg: 0.8 })).toBe("small_parcel");
    expect(neededTier({ sides: [40], kg: null })).toBe("small_parcel");
  });

  it("reads sizes from item specifics in their usual forms", () => {
    expect(weightKgOf("250 g")).toBe(0.25);
    expect(weightKgOf("1.2kg")).toBe(1.2);
    expect(weightKgOf("2 lb")).toBeCloseTo(0.907, 2);
    expect(sizeFromSpecifics([{ name: "Item Weight", value: "180 g" }, { name: "Item Dimensions", value: "30 x 20 x 5 cm" }])).toEqual({ sides: [30, 20, 5], kg: 0.18 });
    expect(sizeFromSpecifics([{ name: "Item Length", value: "300 mm" }, { name: "Item Width", value: "20 cm" }, { name: "Item Depth", value: "1 in" }])).toEqual({ sides: [30, 20, 2.54], kg: null });
    expect(sizeFromSpecifics([{ name: "Brand", value: "Clipology" }, { name: "Max Load Weight", value: "5 kg" }])).toEqual({ sides: [], kg: null });
  });
});

describe("the verdict", () => {
  it("flags a postage size smaller than the item needs, and a much bigger one as a note", () => {
    expect(judgePostage(facts({ listed: "letter", needed: "small_parcel", neededSource: "packed", complete: true }))).toBe("too_small");
    // Even a bare item's own size, a lower bound, is enough to say a size is too small.
    expect(judgePostage(facts({ listed: "large_letter", needed: "small_parcel", neededSource: "item", isNew: false }))).toBe("too_small");
    expect(judgePostage(facts({ listed: "small_parcel", needed: "small_parcel", neededSource: "packed", complete: true }))).toBe("ok");
    expect(judgePostage(facts({ listed: "medium_parcel", needed: "large_letter", neededSource: "verified", complete: true }))).toBe("too_big");
    expect(judgePostage(facts({ listed: "small_parcel", needed: "large_letter", neededSource: "verified", complete: true }))).toBe("ok");
  });

  it("asks for a check on a new listing when either size is unknown, and leaves older ones and collection alone", () => {
    expect(judgePostage(facts({ listed: "letter" }))).toBe("unverified");
    expect(judgePostage(facts({ needed: "letter", neededSource: "packed", complete: true }))).toBe("unverified");
    // The bare item fits a large letter, but packaging could tip it over.
    expect(judgePostage(facts({ listed: "large_letter", needed: "large_letter", neededSource: "item", complete: true }))).toBe("unverified");
    expect(judgePostage(facts({ listed: "letter", isNew: false }))).toBe("skip");
    expect(judgePostage(facts({ collectionOnly: true, listed: "letter", needed: "medium_parcel" }))).toBe("skip");
    expect(judgePostage(facts({ planned: "simple_delivery", needed: "small_parcel", neededSource: "packed" }))).toBe("switch");
    expect(judgePostage(facts({ planned: "courier", needed: "courier", neededSource: "packed" }))).toBe("skip");
  });
});

describe("the check and its to-dos", () => {
  let env: Env;
  beforeEach(() => {
    env = { store: memoryStore(), EBAY_ENV: "sandbox", WRITE_MODE: "approval" } as Env;
  });

  it("files a to-do naming the listing, its postage and what it should be, and notifies once", async () => {
    await publishedDraft(env, { lengthCm: 20, widthCm: 15, heightCm: 4, weightKg: 0.25 });
    const r = await checkPostageItems(env, [item({ pkg: "Letter" })], NOW);
    expect(r.checked[0]).toMatchObject({ verdict: "too_small", listedTier: "letter", needed: "small_parcel", neededSource: "packed" });
    const [todo] = await env.store.todos.list("open");
    expect(todo).toMatchObject({ code: "postage_size", kind: "you", item_title: "Clipology Clip Kit, Boxed", source: "postage", title: "Postage too small: set to Letter, needs Small parcel" });
    expect(todo.detail).toMatch(/set to Letter \(up to 24 x 16.5 x 0.5 cm, 100 g\), but the item needs at least Small parcel/);
    expect(todo.detail).toMatch(/packed parcel from Add Listing is 20 x 15 x 4 cm, 250 g/);
    expect(pushed).toEqual(["Postage too small: set to Letter, needs Small parcel"]);
    // The next runs refresh it without notifying again.
    await checkPostageItems(env, [item({ pkg: "Letter" })], NOW + 900_000);
    expect(pushed).toHaveLength(1);
    expect(await env.store.todos.list("open")).toHaveLength(1);
  });

  it("files 'not verified' for a new listing whose size is unknown, and nothing for an older one", async () => {
    await checkPostageItems(env, [item({ pkg: "Letter" }), item({ id: "222", pkg: "Letter", startedDaysAgo: 90 })], NOW);
    const open = await env.store.todos.list("open");
    expect(open.map((t) => `${t.item_id} ${t.title}`)).toEqual(["111 Check the postage size: not verified yet"]);
    expect(open[0].detail).toMatch(/doesn't know the packed item's size/);
  });

  it("finds a too-small size from the item specifics alone", async () => {
    await checkPostageItems(env, [item({ pkg: "LargeEnvelope", startedDaysAgo: 60, specifics: [["Item Weight", "1.1 kg"]] })], NOW);
    const [todo] = await env.store.todos.list("open");
    expect(todo.title).toBe("Postage too small: set to Large letter, needs Small parcel");
    expect(todo.detail).toMatch(/the item itself is 1.1 kg \(from its item specifics/);
  });

  it("keeps the to-do while the size is still too small, even after Done, and resolves it once eBay shows a size that fits", async () => {
    await publishedDraft(env, { lengthCm: 20, widthCm: 15, heightCm: 4, weightKg: 0.25 });
    await checkPostageItems(env, [item({ pkg: "Letter" })], NOW);
    const [todo] = await env.store.todos.list("open");
    // Closed by hand somewhere (an old copy of the app): the next check reopens it.
    await env.store.todos.close(todo.id, "done", "Manager", NOW + 1);
    await checkPostageItems(env, [item({ pkg: "Letter" })], NOW + 2);
    expect((await env.store.todos.get(todo.id))!.status).toBe("open");
    await checkPostageItems(env, [item({ pkg: "PackageThickEnvelope" })], NOW + 3);
    expect((await env.store.todos.get(todo.id))!).toMatchObject({ status: "resolved", closed_reason: "problem_gone" });
  });

  it("notes a postage size much bigger than a packed item needs, as an ordinary to-do", async () => {
    await publishedDraft(env, { lengthCm: 30, widthCm: 20, heightCm: 2, weightKg: 0.3 });
    await checkPostageItems(env, [item({ pkg: "LargePackage" })], NOW);
    const [todo] = await env.store.todos.list("open");
    expect(todo).toMatchObject({ code: "postage_too_big", title: "Postage may be bigger than needed: Medium parcel for a large letter" });
    expect(pushed).toEqual([]);
    await env.store.todos.close(todo.id, "dismissed", "K", NOW + 1);
    await checkPostageItems(env, [item({ pkg: "LargePackage" })], NOW + 2);
    expect((await env.store.todos.get(todo.id))!.status).toBe("dismissed");
  });

  it("keeps the Simple Delivery switch to-do of a new Add Listing listing until the size is seen or confirmed", async () => {
    await publishedDraft(env, { lengthCm: 20, widthCm: 15, heightCm: 4, weightKg: 0.25 }, { mode: "simple_delivery", size: "small_parcel_1kg", sizeBy: "app" });
    await checkPostageItems(env, [item()], NOW);
    const [todo] = await env.store.todos.list("open");
    expect(todo).toMatchObject({ code: "simple_delivery", title: "Switch postage to Simple Delivery: Small parcel, up to 1 kg" });
    await env.store.todos.close(todo.id, "done", "Manager", NOW + 1);
    await checkPostageItems(env, [item()], NOW + 2);
    expect((await env.store.todos.get(todo.id))!.status).toBe("open");
  });

  it("reads only the listings that are due, open to-dos and new listings first, a few per run", async () => {
    const active = Array.from({ length: 15 }, (_, i) => ({ itemId: String(100 + i), title: `Item ${i}`, startTime: new Date(NOW - (i + 30) * DAY).toISOString() }));
    const reads: string[] = [];
    const deps = {
      active: async () => active as any,
      read: async (_e: Env, id: string) => (reads.push(id), item({ id, pkg: "PackageThickEnvelope", startedDaysAgo: 40 })),
    };
    expect(await runPostageChecks(env, NOW, deps)).toMatch(/^10 checked/);
    expect(reads).toHaveLength(POSTAGE_SCHEDULE.maxReadsPerRun);
    // The rest next run; then nothing is due until tomorrow.
    reads.length = 0;
    await runPostageChecks(env, NOW + 15 * 60_000, deps);
    expect(reads).toHaveLength(5);
    reads.length = 0;
    expect(await runPostageChecks(env, NOW + 30 * 60_000, deps)).toMatch(/nothing due/);
    expect(reads).toEqual([]);
  });
});

describe("the to-do in the Inbox", () => {
  let env: Env;
  let cookie: string;
  let ebay: { pkg?: string; service?: string };
  const call = (path: string, body?: unknown) => {
    const url = new URL(`https://test.example/api${path}`);
    return handleApi(env, new Request(url, { method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body), headers: { "X-EbayManager": "1", Cookie: cookie } }), url);
  };

  beforeEach(async () => {
    ebay = { pkg: "Letter" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const name = (init?.headers as Record<string, string> | undefined)?.["X-EBAY-API-CALL-NAME"];
        return new Response(name === "GetItem" ? itemXml(ebay) : "<x/>");
      }),
    );
    env = { store: memoryStore(), EBAY_ENV: "sandbox", WRITE_MODE: "approval", SIGNING_KEY: "k", DASHBOARD_KEY: "dash-key", ALLOW_KEY_LOGIN: "true", PUBLIC_URL: "https://test.example", EBAY_SITE_ID: "3" } as Env;
    await withEbayTokens(env.store);
    cookie = "";
    const res = await call("/login", { key: "dash-key" });
    cookie = (res.headers.get("Set-Cookie") ?? "").split(";")[0];
    await publishedDraft(env, { lengthCm: 20, widthCm: 15, heightCm: 4, weightKg: 0.25 });
    await checkPostageItems(env, [item({ pkg: "Letter" })], Date.now());
  });
  afterEach(() => vi.unstubAllGlobals());

  it("can't be dismissed, and Done re-checks eBay: it stays while the size is too small", async () => {
    const [todo] = await env.store.todos.list("open");
    const dismissed = await call(`/todos/${todo.id}/dismiss`, {});
    expect(dismissed.status).toBe(409);
    const done = await call(`/todos/${todo.id}/done`, {});
    expect(done.status).toBe(409);
    expect(((await done.json()) as any).error).toMatch(/^Still too small: eBay shows Letter, and the item needs Small parcel/);
    expect((await env.store.todos.get(todo.id))!.status).toBe("open");
  });

  it("closes on Done once eBay shows a size that fits", async () => {
    const [todo] = await env.store.todos.list("open");
    ebay = { pkg: "PackageThickEnvelope" };
    const res = await call(`/todos/${todo.id}/done`, {});
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).note).toMatch(/Small parcel fits the item\. Closed\./);
    expect((await env.store.todos.get(todo.id))!.status).toBe("resolved");
  });

  it("takes a measured packed size that fits the listing's size, and stops asking", async () => {
    const [todo] = await env.store.todos.list("open");
    expect((await call(`/todos/${todo.id}/postage`, { lengthCm: 22, widthCm: 15 })).status).toBe(400);
    // Too big for the letter it's set to: saved, but it stays.
    const tooBig = await call(`/todos/${todo.id}/postage`, { lengthCm: 22, widthCm: 15, heightCm: 2, weightKg: 0.2 });
    expect(tooBig.status).toBe(409);
    expect(((await tooBig.json()) as any).error).toMatch(/which needs Large letter\. Still too small/);
    // Really a letter: verified, closed, and the next checks don't ask again.
    const ok = await call(`/todos/${todo.id}/postage`, { lengthCm: 22, widthCm: 15, heightCm: 0.4, weightKg: 0.08 });
    expect(ok.status).toBe(200);
    expect((await env.store.todos.get(todo.id))!.status).toBe("resolved");
    expect(await env.store.listings.getPostage("111")).toMatchObject({ verified: { lengthCm: 22, heightCm: 0.4, weightKg: 0.08, by: "Sandbox test key" }, verdict: "ok" });
    await checkPostageItems(env, [item({ pkg: "Letter" })], Date.now() + 60_000);
    expect(await env.store.todos.list("open")).toEqual([]);
  });

  it("takes a person's word for the size on eBay when eBay's reply doesn't show one, until eBay's postage changes", async () => {
    await env.store.listings.putPostage("111", {});
    ebay = {};
    await checkPostageItems(env, [item()], Date.now());
    const [todo] = await env.store.todos.list("open");
    expect(todo.title).toBe("Check the postage size: not verified yet");
    const res = await call(`/todos/${todo.id}/postage`, { lengthCm: 20, widthCm: 15, heightCm: 4, weightKg: 0.25, listed: "small_parcel" });
    expect(res.status).toBe(200);
    expect((await env.store.todos.get(todo.id))!.status).toBe("resolved");
    // eBay's postage settings change: the confirmation no longer counts.
    await checkPostageItems(env, [item({ cost: 2.5 })], Date.now() + 60_000);
    expect((await env.store.todos.get(todo.id))!.status).toBe("open");
  });
});

describe("postageShape", () => {
  it("keeps only the postage fields eBay sent, compactly", () => {
    const shape = JSON.parse(
      postageShape({
        ShippingDetails: { ShippingType: "Flat", ShippingServiceOptions: [{ ShippingService: "UK_RoyalMailSecondClassStandard", ShippingServiceCost: { "#text": 3, "@_currencyID": "GBP" } }] },
        ShippingPackageDetails: { ShippingPackage: "PackageThickEnvelope", WeightMajor: { "#text": 1, "@_unit": "kg" } },
      }),
    );
    expect(shape).toEqual({ type: "Flat", services: ["UK_RoyalMailSecondClassStandard 3"], package: { ShippingPackage: "PackageThickEnvelope", WeightMajor: 1 }, calculated: null, profile: null });
  });
});
