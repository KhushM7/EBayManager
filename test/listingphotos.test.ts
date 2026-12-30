// Edit photos on a live listing (src/listingphotos.ts): the picture proxy's allowlist, the photos revision the
// write gate builds (order kept, unchanged photos' eBay addresses reused, nothing but the pictures), and the
// gate's guards, end to end through the app's API.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryStore } from "../src/store";
import type { Env } from "../src/env";
import { handleApi } from "../src/api";
import { memoryPhotoStore } from "../src/photos";
import { createProposal, decide, getProposal } from "../src/proposals";
import { callFor, ebayWrite, setWritesPaused, WriteRefused } from "../src/ebay/write";
import { fetchPictureForEdit, isEbayPictureUrl, largestPicture, pictureUrls } from "../src/ebay/pictures";
import { photosChanged, photosToSend, samePictures } from "../src/listingphotos";
import { LOCKED_KINDS } from "../src/rules";
import { withEbayTokens } from "./fixtures";

/** A minimal JPEG of w×h (a frame header and a little scan data). */
function jpeg(w: number, h: number): Uint8Array {
  const seg = (marker: number, payload: number[]) => [0xff, marker, ((payload.length + 2) >> 8) & 255, (payload.length + 2) & 255, ...payload];
  return new Uint8Array([0xff, 0xd8, ...seg(0xc0, [8, (h >> 8) & 255, h & 255, (w >> 8) & 255, w & 255, 1, 1, 0x11, 0]), ...seg(0xda, [1, 1, 0, 0, 63, 0]), 1, 2, 3, 0xff, 0xd9]);
}

const A = "https://i.ebayimg.com/images/g/aaa/s-l1600.jpg";
const B = "https://i.ebayimg.com/images/g/bbb/s-l1600.jpg";
const C = "https://i.ebayimg.com/00/s/MTYwMFgxMjAw/z/ccc/$_1.JPG?set_id=880000500F";
const ITEM = "110591497601";

describe("picture proxy: eBay's picture hosts only", () => {
  it("accepts https addresses on eBay's picture hosts and nothing else", () => {
    expect(isEbayPictureUrl(A)).toBe(true);
    expect(isEbayPictureUrl("https://i.ebayimg.sandbox.ebay.com/images/x.jpg")).toBe(true);
    for (const bad of ["http://i.ebayimg.com/a.jpg", "https://i.ebayimg.com.evil.example/a.jpg", "https://evilebayimg.com/a.jpg", "https://ebay.com/a.jpg", "https://example.com/i.ebayimg.com/a.jpg", "javascript:alert(1)", ""])
      expect(isEbayPictureUrl(bad), bad).toBe(false);
  });

  it("asks for eBay's largest size, keeping the host", () => {
    expect(largestPicture("https://i.ebayimg.com/images/g/aaa/s-l500.webp")).toBe("https://i.ebayimg.com/images/g/aaa/s-l1600.jpg");
    expect(largestPicture(C)).toBe("https://i.ebayimg.com/00/s/MTYwMFgxMjAw/z/ccc/$_57.JPG?set_id=880000500F");
    expect(largestPicture("https://i.ebayimg.com/other/path.jpg")).toBe("https://i.ebayimg.com/other/path.jpg");
  });

  it("fetches only from eBay's picture hosts, with no redirects, falling back to the address eBay gave", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: any, init: any) => {
        calls.push(String(u));
        expect(init?.redirect).toBe("error");
        if (String(u).includes("$_57")) return new Response("gone", { status: 404 });
        return new Response(jpeg(800, 600) as unknown as BodyInit, { headers: { "Content-Type": "image/jpeg" } });
      }),
    );
    try {
      expect(await fetchPictureForEdit("https://evil.example/s-l500.jpg")).toBeNull();
      expect(await fetchPictureForEdit("http://i.ebayimg.com/images/g/x/s-l500.jpg")).toBeNull();
      expect(calls).toEqual([]);
      expect(await fetchPictureForEdit(C)).toMatchObject({ type: "image/jpeg" });
      expect(calls).toEqual(["https://i.ebayimg.com/00/s/MTYwMFgxMjAw/z/ccc/$_57.JPG?set_id=880000500F", C]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reads GetItem's picture list in order, one or many", () => {
    expect(pictureUrls({ PictureDetails: { PictureURL: A } })).toEqual([A]);
    expect(pictureUrls({ PictureDetails: { PictureURL: [A, B] } })).toEqual([A, B]);
    expect(pictureUrls({})).toEqual([]);
    expect(samePictures([A, C], [A, C.replace("880000500F", "880000500A")])).toBe(true);
    expect(samePictures([A, B], [B, A])).toBe(false);
  });
});

describe("the photos revision", () => {
  const xmlFor = (photos: unknown, itemId: string | null = ITEM) => callFor({ kind: "photos", item_id: itemId, payload: JSON.stringify({ photos }) }).xml;

  it("sends the whole picture list in order, and nothing but the pictures", () => {
    const xml = xmlFor([{ url: B }, { url: A }, { url: C }]);
    expect(xml).toBe(`<Item><ItemID>${ITEM}</ItemID><PictureDetails><PictureURL>${B}</PictureURL><PictureURL>${A}</PictureURL><PictureURL>${C.replace("&", "&amp;")}</PictureURL></PictureDetails></Item>`);
    for (const field of ["Title", "Description", "StartPrice", "ItemSpecifics", "BestOffer", "Quantity", "Shipping"]) expect(xml).not.toContain(field);
  });

  it("marks stored photos for upload by the gate", () => {
    expect(xmlFor([{ url: A }, { key: "drafts/draft_x/p1.jpg" }])).toContain("<PictureURL>photo-to-upload-2</PictureURL>");
  });

  it("refuses an empty list, too many photos, addresses off eBay and keys outside drafts", () => {
    expect(() => xmlFor([])).toThrow(WriteRefused);
    expect(() => xmlFor(Array.from({ length: 25 }, () => ({ url: A })))).toThrow(/24/);
    expect(() => xmlFor([{ url: "https://evil.example/a.jpg" }])).toThrow(WriteRefused);
    expect(() => xmlFor([{ key: "../secrets/x.jpg" }])).toThrow(WriteRefused);
    expect(() => xmlFor([{ url: A }], null)).toThrow(/needs a listing/);
  });

  it("is always a person's own tap, never auto-applied", () => {
    expect(LOCKED_KINDS).toContain("photos");
  });

  it("keeps unchanged photos' eBay addresses and uploads only new and edited ones", () => {
    const base = { id: "p", key: "drafts/draft_x/p.jpg", width: 1, height: 1, bytes: 1, issues: [], hash: null, added_at: 0 };
    const d = {
      edit_of: { itemId: ITEM, title: "Mug", urls: [A, B] },
      photos: [
        { ...base, id: "b", ebay_url: B },
        { ...base, id: "a", key: "drafts/draft_x/a.jpg", ebay_url: A, edited: { key: "drafts/draft_x/a-edit.jpg", bytes: 1, width: 1, height: 1, at: 1, edits: ["rotate"] }, use_edited: true },
        { ...base, id: "n", key: "drafts/draft_x/n.jpg" },
      ],
    };
    expect(photosToSend(d)).toEqual([{ url: B }, { key: "drafts/draft_x/a-edit.jpg" }, { key: "drafts/draft_x/n.jpg" }]);
    expect(photosChanged(d)).toBe(true);
    expect(photosChanged({ ...d, photos: [d.photos[1], d.photos[0]].map((p) => ({ ...p, use_edited: false })) })).toBe(false);
  });
});

describe("Edit photos, end to end", () => {
  let env: Env;
  let cookie = "";
  let pictures: string[];
  let sent: { call: string; body: string }[];
  let picturesFetched: string[];

  const call = (path: string, init: { body?: BodyInit; json?: unknown } = {}) => {
    const url = new URL(`https://test.example/api${path}`);
    const method = init.body !== undefined || init.json !== undefined ? "POST" : "GET";
    return handleApi(env, new Request(url, { method, body: init.json !== undefined ? JSON.stringify(init.json) : init.body, headers: { "X-EbayManager": "1", Cookie: cookie } }), url);
  };
  const post = async (path: string, json: unknown = {}) => {
    const r = await call(path, { json });
    return { status: r.status, body: (await r.json()) as any };
  };
  const revisions = () => sent.filter((c) => c.call === "ReviseFixedPriceItem");
  const uploads = () => sent.filter((c) => c.call === "UploadSiteHostedPictures");

  beforeEach(async () => {
    pictures = [A, B, C];
    sent = [];
    picturesFetched = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: any, init?: RequestInit) => {
        const url = String(u);
        if (url.includes("ebayimg.com")) {
          picturesFetched.push(url);
          return new Response(jpeg(1600, 1200) as unknown as BodyInit, { headers: { "Content-Type": "image/jpeg" } });
        }
        if (url.includes("/ws/api.dll")) {
          const verb = String((init?.headers as any)?.["X-EBAY-API-CALL-NAME"]);
          const body = init?.body instanceof Uint8Array ? new TextDecoder().decode((init.body as Uint8Array).slice(0, 2000)) : String(init?.body ?? "");
          sent.push({ call: verb, body });
          const reply =
            verb === "GetItem"
              ? `<Ack>Success</Ack><Item><ItemID>${ITEM}</ItemID><Title>White Mug</Title><SellingStatus><ListingStatus>Active</ListingStatus></SellingStatus><PictureDetails>${pictures.map((p) => `<PictureURL>${p.replace(/&/g, "&amp;")}</PictureURL>`).join("")}</PictureDetails></Item>`
              : verb === "UploadSiteHostedPictures"
                ? `<Ack>Success</Ack><SiteHostedPictureDetails><FullURL>https://i.ebayimg.com/images/g/new${uploads().length}/s-l1600.jpg</FullURL></SiteHostedPictureDetails>`
                : verb === "ReviseFixedPriceItem"
                  ? `<Ack>Success</Ack><ItemID>${ITEM}</ItemID>`
                  : verb === "GetMyeBaySelling"
                    ? "<Ack>Success</Ack>"
                    : "<Ack>Success</Ack>";
          return new Response(`<?xml version="1.0"?><${verb}Response xmlns="urn:ebay:apis:eBLBaseComponents">${reply}</${verb}Response>`);
        }
        return new Response("not stubbed", { status: 500 });
      }),
    );
    env = { store: memoryStore(), photos: memoryPhotoStore(), EBAY_ENV: "sandbox", WRITE_MODE: "approval", EBAY_SITE_ID: "3", SIGNING_KEY: "k", DASHBOARD_KEY: "dash-key", ALLOW_KEY_LOGIN: "true", PUBLIC_URL: "https://test.example" } as unknown as Env;
    await withEbayTokens(env.store);
    cookie = "";
    cookie = ((await call("/login", { json: { key: "dash-key" } })).headers.get("Set-Cookie") ?? "").split(";")[0];
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reads the listing's photos through the app, reorders them, and revises with the same addresses in the new order", async () => {
    const start = await post(`/listings/${ITEM}/photos/start`);
    expect(start.status).toBe(200);
    const d = start.body.draft;
    expect(d.edit_of).toEqual({ itemId: ITEM, title: "White Mug", urls: [A, B, C] });
    expect(d.photos.map((p: any) => p.ebay_url)).toEqual([A, B, C]);
    expect(start.body.changed).toBe(false);
    // Served from the app's own address, so the editor's canvas can use them.
    const served = await call(`/drafts/${d.id}/photos/${d.photos[0].id}`);
    expect(served.headers.get("Content-Type")).toBe("image/jpeg");
    // The largest size was asked for; the old-style address too.
    expect(picturesFetched).toContain("https://i.ebayimg.com/00/s/MTYwMFgxMjAw/z/ccc/$_57.JPG?set_id=880000500F");

    // Not one of the drafts list's, and never a listing step.
    expect(((await (await call("/drafts")).json()) as any[]).map((x) => x.id)).not.toContain(d.id);
    expect((await post(`/drafts/${d.id}/submit`)).status).toBe(409);
    expect((await post(`/drafts/${d.id}/compose`)).status).toBe(409);

    // Nothing changed yet: nothing to save.
    expect((await post(`/listings/${ITEM}/photos/save`, { draftId: d.id })).body.error).toMatch(/Nothing has changed/);

    const [a, b, c] = d.photos.map((p: any) => p.id);
    await post(`/drafts/${d.id}/order`, { order: [c, a, b] });
    const saved = await post(`/listings/${ITEM}/photos/save`, { draftId: d.id });
    expect(saved.status).toBe(200);
    const p = await getProposal(env, saved.body.id);
    expect(p).toMatchObject({ kind: "photos", item_id: ITEM, status: "pending" });

    expect(await decide(env, p!.id, "approve", "K")).toBe("ReviseFixedPriceItem ok, item " + ITEM);
    expect(uploads()).toHaveLength(0);
    expect(revisions()).toHaveLength(1);
    const xml = revisions()[0].body;
    expect(xml).toContain(`<PictureDetails><PictureURL>${C.replace("&", "&amp;")}</PictureURL><PictureURL>${A}</PictureURL><PictureURL>${B}</PictureURL></PictureDetails>`);
    for (const field of ["<Title>", "<Description>", "<StartPrice>"]) expect(xml).not.toContain(field);
    expect((await env.store.drafts.get(d.id))!.status).toBe("published");
    const log = (await env.store.audit.recent(10)).map((r) => `${r.call}:${r.outcome}`);
    expect(log).toEqual(["ReviseFixedPriceItem:applied"]);
  });

  it("uploads only the edited and new photos, and drops removed ones", async () => {
    const d = (await post(`/listings/${ITEM}/photos/start`)).body.draft;
    const [a, b, c] = d.photos.map((p: any) => p.id);
    // Photo 2 rotated, photo 3 removed, a new photo added at the end.
    expect((await call(`/drafts/${d.id}/photos/${b}/edited?edits=rotate`, { body: jpeg(1200, 1600) as unknown as BodyInit })).status).toBe(200);
    await post(`/drafts/${d.id}/photos/${c}/remove`);
    expect((await call(`/drafts/${d.id}/photos`, { body: jpeg(1600, 1200) as unknown as BodyInit })).status).toBe(200);
    const saved = await post(`/listings/${ITEM}/photos/save`, { draftId: d.id });
    const result = await decide(env, saved.body.id, "approve", "K");
    expect(result).toMatch(/^ReviseFixedPriceItem ok/);
    expect(uploads()).toHaveLength(2);
    expect(revisions()[0].body).toContain(
      `<PictureDetails><PictureURL>${A}</PictureURL><PictureURL>https://i.ebayimg.com/images/g/new1/s-l1600.jpg</PictureURL><PictureURL>https://i.ebayimg.com/images/g/new2/s-l1600.jpg</PictureURL></PictureDetails>`,
    );
    expect(revisions()[0].body).not.toContain(B);
    expect(revisions()[0].body).not.toContain("ccc");
    // Each call is in the log, with what was sent, for the diagnostics.
    const log = (await env.store.audit.recent(10)).reverse().map((r) => `${r.call}:${r.outcome}`);
    expect(log).toEqual(["UploadSiteHostedPictures:applied", "UploadSiteHostedPictures:applied", "ReviseFixedPriceItem:applied"]);
    void a;
  });

  it("refuses a listing with a photo the app can't fetch, rather than dropping it", async () => {
    pictures = [A, "https://photos.example.com/mine.jpg"];
    const r = await post(`/listings/${ITEM}/photos/start`);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/Photo 2 isn't on eBay's picture service/);
    expect(picturesFetched).toEqual([]);
  });

  it("won't save over photos changed on eBay since the edit started", async () => {
    const d = (await post(`/listings/${ITEM}/photos/start`)).body.draft;
    await post(`/drafts/${d.id}/photos/${d.photos[2].id}/remove`);
    pictures = [B, A, C];
    const r = await post(`/listings/${ITEM}/photos/save`, { draftId: d.id });
    expect(r.status).toBe(409);
    expect(revisions()).toHaveLength(0);
  });

  it("a refused revision is reported with eBay's answer, and the edit opens again to retry", async () => {
    const d = (await post(`/listings/${ITEM}/photos/start`)).body.draft;
    await post(`/drafts/${d.id}/photos/${d.photos[0].id}/remove`);
    const real = globalThis.fetch as any;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: any, init?: RequestInit) => {
        if (String((init?.headers as any)?.["X-EBAY-API-CALL-NAME"]) === "ReviseFixedPriceItem")
          return new Response(`<ReviseFixedPriceItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Failure</Ack><Errors><ShortMessage>Picture refused</ShortMessage><LongMessage>Picture refused</LongMessage><ErrorCode>21916</ErrorCode></Errors></ReviseFixedPriceItemResponse>`);
        return real(u, init);
      }),
    );
    const saved = await post(`/listings/${ITEM}/photos/save`, { draftId: d.id });
    expect(await decide(env, saved.body.id, "approve", "K")).toMatch(/^Failed: .*Picture refused/);
    const audit = (await env.store.audit.recent(5))[0];
    expect(audit).toMatchObject({ call: "ReviseFixedPriceItem", outcome: "failed" });
    expect(audit.request).toContain("<PictureDetails>");
    const todo = (await env.store.todos.list("open")).find((t: any) => t.code === "ebay_refused_photos");
    expect(todo?.detail).toContain("sent: <Item>");
    // Opening Edit photos again brings back the same edit, to fix and save again.
    const again = await post(`/listings/${ITEM}/photos/start`);
    expect(again.body.draft.id).toBe(d.id);
    expect(again.body.draft.status).toBe("open");
    expect(again.body.draft.photos).toHaveLength(2);
  });
});

describe("the gate's guards on a photos change", () => {
  let env: Env;
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    fetchMock = vi.fn(async () => new Response(`<ReviseFixedPriceItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack></ReviseFixedPriceItemResponse>`));
    vi.stubGlobal("fetch", fetchMock);
    env = { store: memoryStore(), photos: memoryPhotoStore(), EBAY_ENV: "sandbox", WRITE_MODE: "approval", EBAY_SITE_ID: "3", SIGNING_KEY: "k", PUBLIC_URL: "https://test.example" } as unknown as Env;
    await withEbayTokens(env.store);
  });
  afterEach(() => vi.unstubAllGlobals());
  const photos = (e: Env) => createProposal(e, { kind: "photos", itemId: ITEM, payload: { photos: [{ url: B }, { url: A }] } });
  const writes = () => fetchMock.mock.calls.filter(([, init]) => !String((init as any)?.headers?.["X-EBAY-API-CALL-NAME"] ?? "").startsWith("Get"));

  it("never applies a pending one", async () => {
    const p = await photos(env);
    await expect(ebayWrite(env, p.id)).rejects.toThrow(WriteRefused);
    expect(writes()).toHaveLength(0);
  });

  it("holds an approved one while writes are paused", async () => {
    await setWritesPaused(env, true);
    const p = await photos(env);
    expect(await decide(env, p.id, "approve", "K")).toMatch(/^Approved, not applied: Writes are paused/);
    expect(writes()).toHaveLength(0);
    expect((await getProposal(env, p.id))?.status).toBe("approved");
  });

  it("only records it while changes are off (production read-only)", async () => {
    env.WRITE_MODE = "off";
    const p = await photos(env);
    expect(p.dry_run).toBe(1);
    expect(await decide(env, p.id, "approve", "K")).toMatch(/Dry run/);
    expect(writes()).toHaveLength(0);
  });

  it("applies once", async () => {
    const p = await photos(env);
    expect(await decide(env, p.id, "approve", "K")).toMatch(/^ReviseFixedPriceItem ok/);
    expect(await decide(env, p.id, "approve", "K")).toBe("Already applied");
    expect(writes()).toHaveLength(1);
  });
});
