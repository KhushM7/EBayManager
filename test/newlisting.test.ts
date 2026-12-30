import { afterEach, describe, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { memoryStore } from "../src/store";
import type { Env } from "../src/env";
import type { MessagesApi } from "../src/claude";
import { memoryPhotoStore } from "../src/photos";
import { withEbayTokens } from "./fixtures";
import {
  fitTitle,
  choosePrice,
  cleanFacts,
  cleanReview,
  composeDraft,
  COMPOSE_SYSTEM,
  descriptionHtml,
  factsText,
  missingSteps,
  priceDraft,
  reopenDraft,
  REVIEW_SYSTEM,
  reviewDraft,
  saveFacts,
  savePostage,
  sourcedSpecifics,
  submitDraft,
} from "../src/newlisting";
import { decide } from "../src/proposals";
import { cheapestSimpleDelivery, readQuote, simpleDeliveryCarrier } from "../src/postage";

/** Four quotes from a real Parcel2Go reply (live, 2026-11-06, a 1 kg box 25×20×10 cm), trimmed to the fields read. */
const PARCEL2GO_QUOTES = [{"Service":{"CourierName":"DPD","Name":"DPD Drop Off","Slug":"dpd","CollectionType":"Shop","IsPrinterRequired":false},"TotalPrice":7.94,"TotalPriceExVat":6.62,"EstimatedDeliveryDate":"2026-11-10T00:00:00","CurrencyCode":"GBP"},{"Service":{"CourierName":"InPost","Name":"InPost Shop to Home","Slug":"collect-plus-drop-off-service-72hr","CollectionType":"Shop","IsPrinterRequired":false},"TotalPrice":2.64,"TotalPriceExVat":2.2,"EstimatedDeliveryDate":"2026-11-12T00:00:00","CurrencyCode":"GBP"},{"Service":{"CourierName":"DPD","Name":"DPD Collection","Slug":"dpd-collection","CollectionType":"Collection","IsPrinterRequired":true},"TotalPrice":11.99,"TotalPriceExVat":9.99,"EstimatedDeliveryDate":"2026-11-11T00:00:00","CurrencyCode":"GBP"},{"Service":{"CourierName":"Royal Mail","Name":"Royal Mail 48 Tracked Small","Slug":"royalmail-int_2606","CollectionType":"Shop","IsPrinterRequired":false},"TotalPrice":3.75,"TotalPriceExVat":3.13,"EstimatedDeliveryDate":"2026-11-10T00:00:00","CurrencyCode":"GBP"}];

describe("fitting a title to 80 characters", () => {
  it("leaves a title that fits, and cuts a long one at a whole word, never mid-word", () => {
    expect(fitTitle("Sony WH-1000XM4 Headphones")).toBe("Sony WH-1000XM4 Headphones");
    const t = fitTitle("SilverCrest Kitchen Tools Digital Air Fryer 2.4L 1400W 8 Presets Black Opened Never Used");
    expect(t).toBe("SilverCrest Kitchen Tools Digital Air Fryer 2.4L 1400W 8 Presets Black Opened");
    expect(t.length).toBeLessThanOrEqual(80);
    expect(fitTitle("A".repeat(70) + " Black and White Edition")).toBe("A".repeat(70) + " Black");
  });
});

describe("reading Parcel2Go's quotes", () => {
  it("reads a real reply and keeps eBay's Simple Delivery carriers, cheapest first", () => {
    const quotes = PARCEL2GO_QUOTES.map(readQuote).filter((q) => q != null);
    expect(quotes).toHaveLength(4);
    expect(cheapestSimpleDelivery(quotes)).toEqual([
      { carrier: "InPost", service: "InPost Shop to Home", price: 2.64 },
      { carrier: "Royal Mail", service: "Royal Mail 48 Tracked Small", price: 3.75 },
    ]);
  });
  it("skips what it can't read, and other currencies", () => {
    expect(readQuote({})).toBeNull();
    expect(readQuote({ Service: { CourierName: "Evri", Name: "x" }, TotalPrice: "n/a" })).toBeNull();
    expect(readQuote({ ...PARCEL2GO_QUOTES[1], CurrencyCode: "EUR" })).toBeNull();
  });
});

// Add Listing, steps L2 to L5 (docs/add-listing.md), with Claude and eBay stood in for.

const aspects = [
  { name: "Brand", required: true, values: ["Dyson", "Shark"], selectionOnly: false, multiple: false },
  { name: "Model", required: false, values: [], selectionOnly: false, multiple: false },
  { name: "Type", required: false, values: ["Upright", "Cylinder"], selectionOnly: true, multiple: false },
  { name: "Colour", required: false, values: [], selectionOnly: false, multiple: false },
  { name: "Item Weight", required: false, values: [], selectionOnly: false, multiple: false },
];

describe("keeping only sourced facts", () => {
  const ctx = {
    aspects,
    visibleFacts: [{ fact: "Dyson logo and 'Cinetic Big Ball Animal' on the body", photo: 1 }, { fact: "Grey and purple body", photo: 2 }],
    flaws: [{ text: "Split in the hose", photo: 3 }],
    fromK: "Condition: For parts or not working\nWorking: Motor and suction work; the hose is split",
    specs: [{ name: "Item Weight", value: "7.3 kg", source: "https://www.dyson.co.uk/spec" }],
  };

  it("keeps a value found in its photo, the seller's facts or a spec page, and drops the rest with the reason", () => {
    const { kept, dropped } = sourcedSpecifics(
      [
        { name: "Brand", values: ["Dyson"], source: "photo", ref: "1" },
        { name: "Model", values: ["Cinetic Big Ball Animal"], source: "photo", ref: "1" },
        { name: "Type", values: ["upright"], source: "you", ref: "you" },
        { name: "Colour", values: ["Grey"], source: "photo", ref: "2" },
        { name: "Item Weight", values: ["7.3 kg"], source: "spec", ref: "https://www.dyson.co.uk/spec" },
        { name: "Colour", values: ["Red"], source: "photo", ref: "2" },
        { name: "Item Weight", values: ["8 kg"], source: "spec", ref: "https://www.dyson.co.uk/spec" },
        { name: "Power", values: ["1300 W"], source: "you", ref: "you" },
      ],
      ctx,
    );
    expect(kept.map((s) => `${s.name}=${s.values.join("|")}@${s.source}`)).toEqual([
      "Brand=Dyson@photo",
      "Model=Cinetic Big Ball Animal@photo",
      "Colour=Grey@photo",
      "Item Weight=7.3 kg@spec",
    ]);
    // "upright" is one of eBay's values, but the seller never said it: dropped.
    expect(dropped).toEqual([
      "Type: the value isn't in its source (you)",
      "Colour: the value isn't in its source (photo 2)",
      "Item Weight: the value isn't in its source (spec https://www.dyson.co.uk/spec)",
      "Power: not an item specific for this category",
    ]);
  });

  it("uses eBay's own spelling for selection-only values, and refuses values eBay doesn't offer", () => {
    const fromK = "It's an upright vacuum";
    const { kept, dropped } = sourcedSpecifics(
      [
        { name: "Type", values: ["upright"], source: "you", ref: "you" },
        { name: "Type", values: ["Handheld"], source: "you", ref: "you" },
      ],
      { ...ctx, fromK },
    );
    expect(kept).toEqual([{ name: "Type", values: ["Upright"], source: "you", ref: "you" }]);
    expect(dropped).toEqual(["Type: not one of eBay's values for it"]);
  });
});

describe("the review and the seller's facts", () => {
  it("keeps the review within bounds and only calls it exact with a brand and model", () => {
    const r = cleanReview(
      { product: "Dyson vacuum", exact: true, brand: "Dyson", model: "", group: "vacuums", condition: "broken", visibleFacts: [{ fact: "label", photo: 9 }], flaws: [], missingShots: [], photoNotes: [], questions: [{ id: "Works?", question: "Does it work?", why: "x" }, { id: "works", question: "dup", why: "" }] },
      3,
      1,
    );
    expect(r).toMatchObject({ exact: false, condition: "unknown", visibleFacts: [{ fact: "label", photo: 3 }], questions: [{ id: "works_", question: "Does it work?", why: "x" }, { id: "works" }] });
  });

  it("keeps the seller's answers only to the questions asked, condition always theirs", () => {
    const review = cleanReview({ product: "x", questions: [{ id: "works", question: "Does it work?", why: "" }] }, 1, 1);
    const f = cleanFacts({ condition: "parts", works: " Motor works ", answers: { works: "Yes, tested", sneaky: "x" } }, review);
    expect(f).toMatchObject({ condition: "parts", works: "Motor works", answers: { works: "Yes, tested" } });
    expect(factsText(f, review)).toBe("Condition: For parts or not working\nWorking: Motor works\nDoes it work? Yes, tested");
    expect(cleanFacts({ condition: "excellent" }, review).condition).toBeNull();
  });

  it("writes the description as safe HTML", () => {
    expect(descriptionHtml("Used, works.\n\nIncludes <tools> & hose\nline two")).toBe("<p>Used, works.</p>\n<p>Includes &lt;tools&gt; &amp; hose<br>line two</p>");
  });
});

describe("postage", () => {
  it("keeps eBay's Simple Delivery carriers only, cheapest first", () => {
    expect(simpleDeliveryCarrier("Royal Mail Tracked 48")).toBe("Royal Mail");
    expect(simpleDeliveryCarrier("Evri Standard")).toBe("Evri");
    expect(simpleDeliveryCarrier("DPD Next Day")).toBeNull();
    expect(
      cheapestSimpleDelivery([
        { carrier: "DPD", service: "Next Day", price: 5 },
        { carrier: "Royal Mail", service: "Tracked 48", price: 7.99 },
        { carrier: "InPost", service: "Locker to Locker", price: 4.19 },
        { carrier: "Evri", service: "Standard", price: 4.99 },
      ]).map((q) => `${q.carrier} ${q.price}`),
    ).toEqual(["InPost 4.19", "Evri 4.99", "Royal Mail 7.99"]);
  });
});

/** A minimal JPEG of w×h. */
function jpeg(w: number, h: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 1, 2, 0xff, 0xd9]);
}

/** Claude stand-in: answers each job by its system prompt; records what it was shown. */
function fakeClaude() {
  const seen: { system: string; images: number; prompt: string }[] = [];
  const api: MessagesApi = {
    async create(params: any) {
      const system = params.system[0].text as string;
      const content = params.messages[0].content;
      seen.push({ system, images: Array.isArray(content) ? content.filter((b: any) => b.type === "image").length : 0, prompt: Array.isArray(content) ? content.filter((b: any) => b.type === "text").map((b: any) => b.text).join(" ") : String(content) });
      const answer =
        system === REVIEW_SYSTEM
          ? {
              product: "Dyson Cinetic Big Ball Animal upright vacuum",
              exact: false,
              brand: "Dyson",
              model: "Cinetic Big Ball Animal",
              group: "vacuum cleaners",
              condition: "parts",
              visibleFacts: [{ fact: "Dyson Cinetic Big Ball Animal on the body", photo: 1 }],
              flaws: [{ text: "Split hose", photo: 1 }],
              missingShots: [{ shot: "The rating plate underneath", why: "Buyers check the model number" }],
              photoNotes: [],
              questions: [{ id: "works", question: "Does the motor run?", why: "Spares buyers need to know" }],
            }
          : system === COMPOSE_SYSTEM
            ? {
                title: "Dyson Cinetic Big Ball Animal Upright Vacuum Spares or Repair Split Hose",
                description: "For parts: the hose is split.\n\nMotor runs.",
                specifics: [
                  { name: "Brand", values: ["Dyson"], source: "photo", ref: "1" },
                  { name: "Colour", values: ["Purple"], source: "photo", ref: "1" },
                ],
              }
            : /identify an item/.test(system)
              ? { product: "Dyson Cinetic Big Ball Animal", group: "vacuum cleaners", condition: "parts", fault: "minor", keyFacts: [], components: [{ name: "Dyson Cinetic Big Ball Animal", query: "Dyson Cinetic Big Ball Animal", valued: true }], priceable: true, question: null }
              : { exact: [], close: [] };
      return {
        id: "m",
        type: "message",
        role: "assistant",
        model: "x",
        content: [{ type: "text", text: JSON.stringify(answer) }],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      } as unknown as Anthropic.Beta.BetaMessage;
    },
  };
  return { api, seen };
}

describe("a new listing, end to end", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("goes from photos to a label, and on approval uploads the photos and lists the item", async () => {
    const calls: { call: string; body: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const u = String(url);
        if (u.includes("get_category_suggestions"))
          return Response.json({ categorySuggestions: [{ category: { categoryId: "20614", categoryName: "Vacuum Cleaners" }, categoryTreeNodeAncestors: [{ categoryName: "Vacuum Cleaners & Parts" }, { categoryName: "Home, Furniture & DIY" }] }] });
        if (u.includes("get_item_aspects_for_category"))
          return Response.json({ aspects: aspects.map((a) => ({ localizedAspectName: a.name, aspectConstraint: { aspectRequired: a.required, aspectUsage: "RECOMMENDED", aspectMode: a.selectionOnly ? "SELECTION_ONLY" : "FREE_TEXT" }, aspectValues: a.values.map((v) => ({ localizedValue: v })) })) });
        if (u.includes("/identity/v1/oauth2/token")) return Response.json({ access_token: "app", expires_in: 7200 });
        if (u.includes("item_summary/search")) return Response.json({ itemSummaries: [], total: 0 });
        if (u.includes("/ws/api.dll")) {
          const call = String((init?.headers as any)?.["X-EBAY-API-CALL-NAME"]);
          const body = init?.body instanceof Uint8Array ? new TextDecoder().decode((init.body as Uint8Array).slice(0, 2000)) : String(init?.body ?? "");
          calls.push({ call, body });
          const reply =
            call === "VerifyAddFixedPriceItem"
              ? "<Ack>Success</Ack><Fees><Fee><Name>InsertionFee</Name><Fee>0.0</Fee></Fee></Fees>"
              : call === "UploadSiteHostedPictures"
                ? `<Ack>Success</Ack><SiteHostedPictureDetails><FullURL>https://i.ebayimg.com/images/${calls.length}.jpg</FullURL></SiteHostedPictureDetails>`
                : call === "AddFixedPriceItem"
                  ? "<Ack>Success</Ack><ItemID>110599999999</ItemID>"
                  : "<Ack>Success</Ack>";
          return new Response(`<?xml version="1.0"?><${call}Response xmlns="urn:ebay:apis:eBLBaseComponents">${reply}</${call}Response>`);
        }
        return new Response("not stubbed", { status: 500 });
      }),
    );
    const photos = memoryPhotoStore();
    const env = { store: memoryStore(), photos, EBAY_ENV: "sandbox", WRITE_MODE: "approval", EBAY_SITE_ID: "3", EBAY_MARKETPLACE: "EBAY_GB", EBAY_APP_ID: "a", EBAY_CERT_ID: "c", SIGNING_KEY: "k", PUBLIC_URL: "https://test.example", ANTHROPIC_API_KEY: "test" } as unknown as Env;
    await withEbayTokens(env.store);
    const { api, seen } = fakeClaude();

    // L1: a draft with two photos.
    const d0 = await env.store.drafts.create("K", Date.now());
    for (const [i, p] of [jpeg(2400, 1800), jpeg(1800, 2400)].entries()) {
      await photos.put(`drafts/${d0.id}/p${i}.jpg`, p, "image/jpeg");
      await env.store.drafts.addPhoto(d0.id, { id: `p${i}`, key: `drafts/${d0.id}/p${i}.jpg`, width: 2400, height: 1800, bytes: p.length, issues: [], hash: null, added_at: Date.now() }, 24, Date.now());
    }
    expect(missingSteps((await env.store.drafts.get(d0.id))!)[0]).toBe("Check the photos.");

    // L2: the condition comes first (it changes what the photo check may suggest), then Claude sees both photos
    // as image data; eBay suggests the category; the question for the seller.
    await expect(reviewDraft(env, d0.id, api)).rejects.toThrow(/condition/);
    await saveFacts(env, d0.id, { condition: "parts" });
    const reviewed = await reviewDraft(env, d0.id, api);
    expect(seen[0].prompt).toContain("Condition (from K): For parts or not working");
    expect(seen[0]).toMatchObject({ system: REVIEW_SYSTEM, images: 2 });
    expect(reviewed.review).toMatchObject({ brand: "Dyson", questions: [{ id: "works" }], missingShots: [{ shot: "The rating plate underneath" }] });
    expect(reviewed.category).toEqual({ id: "20614", name: "Vacuum Cleaners", path: "Home, Furniture & DIY > Vacuum Cleaners & Parts" });
    expect(reviewed.aspects?.map((a) => a.name)).toContain("Brand");

    await saveFacts(env, d0.id, { condition: "parts", works: "Motor runs, the hose is split", answers: { works: "Yes, it runs" } });

    // L3: the listing text; the unsourced colour is dropped.
    const composed = await composeDraft(env, d0.id, api);
    expect(composed.listing).toMatchObject({ title: "Dyson Cinetic Big Ball Animal Upright Vacuum Spares or Repair Split Hose", specifics: [{ name: "Brand", values: ["Dyson"], source: "photo" }] });
    expect(composed.listing!.dropped).toEqual(["Colour: the value isn't in its source (photo 1)"]);

    // L4: no sold-data providers here, so nothing comparable: an own price is allowed; any other is not.
    const priced = await priceDraft(env, d0.id, api);
    expect(priced.pricing).toMatchObject({ strategy: "ask", reason: "no_sales" });
    await expect(choosePrice(env, d0.id, { value: 30, floor: 40 })).rejects.toThrow(/floor/);
    expect((await choosePrice(env, d0.id, { value: 29.99, floor: 20 })).price).toEqual({ value: 29.99, kind: "own", floor: 20, bestOffer: true });
    await expect(savePostage(env, d0.id, { cost: 18, postcode: "not a postcode" })).rejects.toThrow(/postcode/);
    await savePostage(env, d0.id, { cost: 18, collectionOffered: true, postcode: "sw1a 1aa" });
    expect(await env.store.kv.get("seller_postcode")).toBe("SW1A 1AA");
    // Posted with no size and no parcel to work one out from: the size is a required choice.
    expect(missingSteps((await env.store.drafts.get(d0.id))!)).toEqual([expect.stringMatching(/^Choose the postage size/)]);
    await savePostage(env, d0.id, { cost: 18, collectionOffered: true, postcode: "sw1a 1aa", size: "medium_parcel_10kg" });

    // L5: eBay's check, then a label; the draft is locked while it waits.
    const ready = (await env.store.drafts.get(d0.id))!;
    expect(missingSteps(ready)).toEqual([]);
    const { draft: submitted, note } = await submitDraft(env, d0.id);
    expect(note).toMatch(/Sent for approval/);
    expect(submitted.status).toBe("submitted");
    expect(calls.map((c) => c.call)).toEqual(["VerifyAddFixedPriceItem"]);
    await expect(reopenDraft(env, d0.id)).rejects.toThrow(/still waiting/);
    const label = (await env.store.proposals.get(submitted.proposal_id!))!;
    expect(label).toMatchObject({ kind: "create_listing", status: "pending" });
    expect(JSON.parse(label.payload)).toMatchObject({ price: 29.99, conditionId: "7000", collectionOffered: true, photoKeys: [`drafts/${d0.id}/p0.jpg`, `drafts/${d0.id}/p1.jpg`] });

    // Approval: the gate uploads both photos, then lists the item with eBay's picture addresses.
    const result = await decide(env, label.id, "approve", "K");
    expect(result).toMatch(/AddFixedPriceItem ok, item 110599999999/);
    // (After an approved change the app re-reads its listings: a read, left out here.)
    const writes = calls.filter((c) => c.call !== "GetMyeBaySelling");
    expect(writes.map((c) => c.call)).toEqual(["VerifyAddFixedPriceItem", "UploadSiteHostedPictures", "UploadSiteHostedPictures", "AddFixedPriceItem"]);
    expect(writes[1].body).toMatch(/name="XML Payload"[\s\S]*<PictureName>photo-1<\/PictureName>[\s\S]*filename="photo-1\.jpg"/);
    const add = writes[3].body;
    expect(add).toMatch(/<PictureURL>https:\/\/i\.ebayimg\.com\/images\/2\.jpg<\/PictureURL><PictureURL>https:\/\/i\.ebayimg\.com\/images\/3\.jpg<\/PictureURL>/);
    expect(add).toContain("<ShippingService>UK_CollectInPerson</ShippingService>");
    expect(add).toContain("<ConditionID>7000</ConditionID>");
    expect(add).toContain("<Name>Brand</Name><Value>Dyson</Value>");
    expect((await env.store.drafts.get(d0.id))!).toMatchObject({ status: "published", item_id: "110599999999" });
    const log = await env.store.audit.recent(10);
    expect(log.map((a) => `${a.call}:${a.outcome}`).sort()).toEqual(["AddFixedPriceItem:applied", "UploadSiteHostedPictures:applied", "UploadSiteHostedPictures:applied"]);
  });

  it("never publishes while changes are off: the label is a dry run and nothing reaches eBay", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init?: RequestInit) => {
        calls.push(String((init?.headers as any)?.["X-EBAY-API-CALL-NAME"] ?? "rest"));
        return new Response(`<?xml version="1.0"?><VerifyAddFixedPriceItemResponse><Ack>Success</Ack></VerifyAddFixedPriceItemResponse>`);
      }),
    );
    const photos = memoryPhotoStore();
    const env = { store: memoryStore(), photos, EBAY_ENV: "production", WRITE_MODE: "off", EBAY_SITE_ID: "3", SIGNING_KEY: "k", PUBLIC_URL: "https://test.example" } as unknown as Env;
    await withEbayTokens(env.store);
    const d = await env.store.drafts.create("K", Date.now());
    await env.store.drafts.addPhoto(d.id, { id: "p", key: "k", width: 2400, height: 1800, bytes: 1, issues: [], hash: null, added_at: 1 }, 24, 1);
    await env.store.drafts.patch(
      d.id,
      {
        review: cleanReview({ product: "x" }, 1, 1),
        facts: cleanFacts({ condition: "used" }, null),
        category: { id: "1", name: "Thing", path: "" },
        aspects: [],
        listing: { title: "Thing", description: "Used.", specifics: [], dropped: [], at: 1, editedByK: false },
        price: { value: 10, kind: "own", floor: null, bestOffer: true },
        postage: { cost: 3, carrier: null, service: null, source: "you", collectionOffered: false, collectionOnly: false, postcode: "SW1A 1AA", mode: "courier" },
      },
      1,
    );
    const { draft } = await submitDraft(env, d.id);
    const label = (await env.store.proposals.get(draft.proposal_id!))!;
    expect(label.dry_run).toBe(1);
    expect(await decide(env, label.id, "approve", "K")).toMatch(/Dry run/);
    expect(calls).toEqual(["VerifyAddFixedPriceItem"]);
    // Recorded as a dry run, so the draft can go back to editing.
    expect((await reopenDraft(env, d.id)).status).toBe("open");
  });

  /** A finished draft with one photo, ready to submit. */
  async function readyDraft(env: Env, photos: ReturnType<typeof memoryPhotoStore>) {
    const d = await env.store.drafts.create("K", Date.now());
    await photos.put("k", jpeg(2400, 1800), "image/jpeg");
    await env.store.drafts.addPhoto(d.id, { id: "p", key: "k", width: 2400, height: 1800, bytes: 1, issues: [], hash: null, added_at: 1 }, 24, 1);
    await env.store.drafts.patch(
      d.id,
      {
        review: cleanReview({ product: "x" }, 1, 1),
        facts: cleanFacts({ condition: "used" }, null),
        category: { id: "1", name: "Thing", path: "" },
        aspects: [],
        listing: { title: "Thing", description: "Used.", specifics: [], dropped: [], at: 1, editedByK: false },
        price: { value: 10, kind: "own", floor: null, bestOffer: true },
        postage: { cost: 3, carrier: null, service: null, source: "you", collectionOffered: false, collectionOnly: false, postcode: "SW1A 1AA", mode: "simple_delivery", size: "medium_parcel_10kg", sizeBy: "app" },
        parcel: { lengthCm: 42, widthCm: 33, heightCm: 30, weightKg: 4.4 },
      },
      1,
    );
    return d;
  }

  // Production: eBay retired Trading's picture upload there ("Resource not found", 2026-11-07); photos go
  // through the Media API's image-from-file upload, and its address goes in the listing's PictureURL.
  for (const ok of [true, false])
    it(`on production, uploads photos through the Media API and ${ok ? "lists with eBay's picture address" : "never lists if the upload fails"}`, async () => {
      const seen: { url: string; call: string; body?: unknown }[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (u: string, init?: RequestInit) => {
          const call = String((init?.headers as any)?.["X-EBAY-API-CALL-NAME"] ?? "rest");
          seen.push({ url: String(u), call, body: init?.body });
          if (String(u).includes("/identity/v1/oauth2/token")) return Response.json({ access_token: "t", expires_in: 7200 });
          if (String(u).startsWith("https://apim.ebay.com/commerce/media/v1_beta/image/create_image_from_file"))
            return ok
              ? Response.json({ imageUrl: "https://i.ebayimg.com/images/g/abc/s-l1600.jpg", maxDimensionImageUrl: "https://i.ebayimg.com/x.jpg", expirationDate: "2027-01-01T00:00:00Z" }, { status: 201, headers: { Location: "https://apim.ebay.com/commerce/media/v1_beta/image/abc" } })
              : Response.json({ errors: [{ errorId: 190201, message: "The file size exceeds the limit." }] }, { status: 400 });
          const reply = call === "AddFixedPriceItem" ? "<Ack>Success</Ack><ItemID>110500000002</ItemID>" : "<Ack>Success</Ack>";
          return new Response(`<?xml version="1.0"?><${call}Response>${reply}</${call}Response>`);
        }),
      );
      const photos = memoryPhotoStore();
      const env = { store: memoryStore(), photos, EBAY_ENV: "production", WRITE_MODE: "approval", EBAY_SITE_ID: "3", SIGNING_KEY: "k", PUBLIC_URL: "https://test.example" } as unknown as Env;
      await withEbayTokens(env.store);
      const d = await readyDraft(env, photos);
      const { draft } = await submitDraft(env, d.id);
      const result = await decide(env, draft.proposal_id!, "approve", "K");
      const upload = seen.find((c) => c.url.includes("create_image_from_file"))!;
      expect(upload.body).toBeInstanceOf(FormData);
      expect((upload.body as FormData).get("image")).toBeInstanceOf(Blob);
      expect(seen.map((c) => c.call)).not.toContain("UploadSiteHostedPictures");
      const log = (await env.store.audit.recent(10)).map((a: any) => `${a.call}:${a.outcome}`);
      if (ok) {
        expect(result).toBe("AddFixedPriceItem ok, item 110500000002");
        const add = seen.find((c) => c.call === "AddFixedPriceItem")!;
        expect(String(add.body)).toContain("<PictureURL>https://i.ebayimg.com/images/g/abc/s-l1600.jpg</PictureURL>");
        expect(log).toContain("createImageFromFile:applied");
        expect((await env.store.drafts.get(d.id))!.status).toBe("published");
      } else {
        expect(result).toBe("Failed: eBay's picture upload failed (400): The file size exceeds the limit.");
        expect(seen.map((c) => c.call)).not.toContain("AddFixedPriceItem");
        expect(log).toContain("createImageFromFile:failed");
        expect((await env.store.drafts.get(d.id))!.status).toBe("submitted");
      }
    });

  // eBay Sandbox's picture service answers every upload with error 10007 (eBay's API status page, 2025).
  for (const ebayEnv of ["sandbox"] as const)
    it(`when eBay's picture service fails with error 10007 on ${ebayEnv}, ${ebayEnv === "sandbox" ? "lists without photos and says so" : "never lists"}`, async () => {
      const calls: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_u: string, init?: RequestInit) => {
          const call = String((init?.headers as any)?.["X-EBAY-API-CALL-NAME"] ?? "rest");
          calls.push(call);
          const reply =
            call === "UploadSiteHostedPictures"
              ? "<Ack>Failure</Ack><Errors><ShortMessage>Internal error to the application.</ShortMessage><LongMessage>Internal error to the application.</LongMessage><ErrorCode>10007</ErrorCode></Errors>"
              : call === "AddFixedPriceItem"
                ? "<Ack>Success</Ack><ItemID>110500000001</ItemID>"
                : "<Ack>Success</Ack>";
          return new Response(`<?xml version="1.0"?><${call}Response>${reply}</${call}Response>`);
        }),
      );
      const photos = memoryPhotoStore();
      const env = { store: memoryStore(), photos, EBAY_ENV: ebayEnv, WRITE_MODE: "approval", EBAY_SITE_ID: "3", SIGNING_KEY: "k", PUBLIC_URL: "https://test.example" } as unknown as Env;
      await withEbayTokens(env.store);
      const d = await env.store.drafts.create("K", Date.now());
      await photos.put("k", jpeg(2400, 1800), "image/jpeg");
      await env.store.drafts.addPhoto(d.id, { id: "p", key: "k", width: 2400, height: 1800, bytes: 1, issues: [], hash: null, added_at: 1 }, 24, 1);
      await env.store.drafts.patch(
        d.id,
        {
          review: cleanReview({ product: "x" }, 1, 1),
          facts: cleanFacts({ condition: "used" }, null),
          category: { id: "1", name: "Thing", path: "" },
          aspects: [],
          listing: { title: "Thing", description: "Used.", specifics: [], dropped: [], at: 1, editedByK: false },
          price: { value: 10, kind: "own", floor: null, bestOffer: true },
          postage: { cost: 3, carrier: null, service: null, source: "you", collectionOffered: false, collectionOnly: false, postcode: "SW1A 1AA", mode: "simple_delivery", size: "medium_parcel_10kg", sizeBy: "app" },
          parcel: { lengthCm: 42, widthCm: 33, heightCm: 30, weightKg: 4.4 },
        },
        1,
      );
      const { draft } = await submitDraft(env, d.id);
      const result = await decide(env, draft.proposal_id!, "approve", "K");
      if (ebayEnv === "sandbox") {
        expect(result).toBe("AddFixedPriceItem ok, item 110500000001 (without photos: eBay Sandbox's picture service is down)");
        expect(calls.filter((c) => c !== "GetMyeBaySelling" && c !== "rest")).toEqual(["VerifyAddFixedPriceItem", "UploadSiteHostedPictures", "AddFixedPriceItem"]);
        expect((await env.store.drafts.get(d.id))!.status).toBe("published");
        // Once live, the seller is told to switch it to Simple Delivery at the chosen size (the API can't).
        const [todo] = await env.store.todos.list("open");
        expect(todo).toMatchObject({ kind: "you", item_id: "110500000001", title: "Switch postage to Simple Delivery: Medium parcel, up to 10 kg" });
        expect(todo.detail).toMatch(/Package size: Medium parcel, up to 10 kg \(61 x 46 x 46 cm\)/);
        expect(todo.detail.split("\n")[0]).toBe("\u26a0 Picking a smaller size than this means we pay the difference when it sells.");
      } else {
        expect(result).toMatch(/Internal error to the application/);
        expect(calls).not.toContain("AddFixedPriceItem");
        expect((await env.store.drafts.get(d.id))!.status).toBe("submitted");
      }
    });
});
