// Dev-only stand-in for the app's /api, so the screens can be built and screenshotted without an account.
// Used by `MOCK=1 npm run dev:web`. Never bundled into the app.
import type { Plugin } from "vite";
import { draftsMock } from "./mock-drafts";
import { todoPoints } from "../src/brief";

const now = Date.now();
const h = 3_600_000;

const me = {
  user: { id: "u1", name: "K", role: "owner" },
  ebayEnv: "sandbox",
  writeMode: "approval",
  writesPaused: false,
  writesBlocked: null,
  ebayConnected: true,
  ebayScopes: "full",
  vapidPublicKey: "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U",
  lastPushAt: now - 2 * h,
};

let proposals: any[] = [
  {
    id: "q1", kind: "message", item_id: "110591497601", item_title: "TEST White Ceramic Coffee Mug 350ml", item_price: 6,
    payload: { recipientId: "buyer_one", parentMessageId: "m1", question: "Hi, is this dishwasher safe?", body: "Hi, the listing doesn't say, so I'll check the base and reply shortly." },
    reason: "Drafted from the listing's own details.", status: "pending", dry_run: 0, created_at: now - 12 * 60_000, expires_at: now + 7 * 24 * h, decided_at: null, result: null,
  },
  {
    id: "o1", kind: "best_offer_response", item_id: "110591497965", item_title: "TEST Classic Strategy Board Game Complete", item_price: 12,
    payload: { bestOfferId: "bo1", buyer: "offer_buyer", offerPrice: 9, listPrice: 12, buyerMessage: "Would you take 9? Can collect today.", action: "counter", counterPrice: 10.5, message: "Thanks! I can do £10.50.", flags: [] },
    reason: "25% below the asking price; meets halfway.", status: "pending", dry_run: 0, created_at: now - 30 * 60_000, expires_at: now + 2 * 24 * h, decided_at: null, result: null,
  },
  {
    id: "p1", kind: "price", item_id: "110591497601", item_title: "TEST White Ceramic Coffee Mug 350ml", item_price: 6,
    payload: { oldPrice: 6, newPrice: 5.5, flags: [] }, reason: "Three identical mugs sold for £5.00 to £5.80 in the last 30 days; 9 are listed now.",
    status: "pending", dry_run: 0, created_at: now - 40 * 60_000, expires_at: now + 7 * 24 * h, decided_at: null, result: null,
  },
  {
    id: "p2", kind: "revise", item_id: "110591497599", item_title: "TEST The Hobbit by J.R.R. Tolkien Paperback", item_price: 4.5,
    payload: { title: "The Hobbit J.R.R. Tolkien HarperCollins Paperback 2012 Very Good", itemSpecifics: { Author: ["J.R.R. Tolkien"] } },
    reason: "Adds publisher, year and condition to the title; buyers search for these.", status: "pending", dry_run: 0,
    created_at: now - 3 * h, expires_at: now + 6 * 24 * h, decided_at: null, result: null,
  },
  {
    id: "p3", kind: "price", item_id: "110591497965", item_title: "TEST Classic Strategy Board Game Complete", item_price: 12,
    payload: { oldPrice: 12, newPrice: 9.5, flags: ["more than 10% from 12", "price already changed in the last 7 days"] },
    reason: "Collection-only games of this kind sell for £8 to £10 locally.", status: "pending", dry_run: 0,
    created_at: now - 5 * h, expires_at: now + 6 * 24 * h, decided_at: null, result: null,
  },
  {
    // An older price label, from before short points: the Inbox reads its reason into points (src/brief.ts).
    id: "p5", kind: "price", item_id: "110591497700", item_title: "Microsoft Surface Dock 1661 with Power Supply", item_price: 5.46,
    payload: { oldPrice: 5.46, newPrice: 4.99, flags: [] },
    reason: "Seen (27 views in 7 days) but nobody is watching after 155 days: check the price. Compete: Buyers paid: 60 sales in the same condition at £1.77 to £75.00. The cheapest listing (£3.89) is below the cheaper end of those (£5.00), so this holds at £4.99 rather than chasing it down. 151 close or different-condition sales set aside, as there are sales in the same condition. Options: £4.99, £5.60. Confidence 52%.\nEngine: compete, recommended £4.99. Buyers paid: 60 sales in the same condition at £1.77 to £75.00. The cheapest listing (£3.89) is below the cheaper end of those (£5.00), so this holds at £4.99 rather than chasing it down. 151 close or different-condition sales set aside, as there are sales in the same condition.",
    status: "pending", dry_run: 0, created_at: now - 20 * 60_000, expires_at: now + 7 * 24 * h, decided_at: null, result: null,
  },
  {
    id: "p6", kind: "promote", item_id: "110591497599", item_title: "TEST The Hobbit by J.R.R. Tolkien Paperback", item_price: 4.5,
    payload: { action: "promote", rate: 2.5, currentRate: null, suggestedRate: 5, campaign: "General (cost per sale)", payback: { adFee: 0.3, daysNow: 40, daysPromoted: 28, valueNow: 3.1, valuePromoted: 3.4 } },
    reason: "Not being seen: only 3 views in 7 days and nobody watching after 20 days. A crowded market: 4.2 weeks of supply. A 2.5% general ad (paid only if it sells through the ad: £0.30) puts it in front of more buyers, and on the engine's figures adds about £0.30 in expected value. eBay suggests 5%.",
    status: "pending", dry_run: 0, created_at: now - 2 * h, expires_at: now + 7 * 24 * h, decided_at: null, result: null,
  },
  {
    id: "p7", kind: "offer_to_watchers", item_id: "110591497965", item_title: "TEST Classic Strategy Board Game Complete", item_price: 12,
    payload: {
      percent: 5, price: 12, offerPrice: 11.4, watchers: 5, message: "Thanks for your interest in this. Here's a little off if you'd still like it.", durationDays: 2,
      brief: { change: "5% off to interested buyers: £12.00 → £11.40", why: ["5 watching but no sale after 30 days"], market: null, options: [], confidence: null, details: "eBay says this can take an offer after 30 days: 5 people are watching it. A small offer reminds them: 5% off, £11.40 instead of £12.00, open for 2 days." },
    },
    reason: "eBay says this can take an offer after 30 days: 5 people are watching it. A small offer reminds them: 5% off, £11.40 instead of £12.00, open for 2 days.",
    status: "pending", dry_run: 0, created_at: now - 4 * h, expires_at: now + 7 * 24 * h, decided_at: null, result: null,
  },
  {
    id: "p4", kind: "create_listing", item_id: null, item_title: null, item_price: null,
    payload: { title: "Sony WH-1000XM4 Headphones Black, Boxed", price: 120, collectionOnly: false, verifiedFees: 0 },
    reason: "Sold comps for boxed, used pairs: £115 to £140; priced at the lower end.", status: "pending", dry_run: 0,
    created_at: now - 26 * h, expires_at: now + 5 * 24 * h, decided_at: null, result: null,
  },
];

const listings = [
  { item_id: "110591497599", title: "TEST The Hobbit by J.R.R. Tolkien Paperback", price: 4.5, currency: "GBP", watch_count: 2, view_count: 31, quantity_available: 1, start_time: new Date(now - 12 * 24 * h).toISOString(), image_url: null, taken_at: now - 3 * h, floor_price: 3.5, collection_only: 0, pending: 1 },
  { item_id: "110591497601", title: "TEST White Ceramic Coffee Mug 350ml", price: 6, currency: "GBP", watch_count: 0, view_count: 9, quantity_available: 1, start_time: new Date(now - 12 * 24 * h).toISOString(), taken_at: now - 3 * h, floor_price: null, collection_only: 0, pending: 1 },
  { item_id: "110591497965", title: "TEST Classic Strategy Board Game Complete", price: 12, currency: "GBP", watch_count: 5, view_count: 64, quantity_available: 1, start_time: new Date(now - 30 * 24 * h).toISOString(), taken_at: now - 3 * h, floor_price: 8, collection_only: 1, pending: 1 },
];

const activity = [
  { id: 6, at: now - 50 * 60_000, env: "sandbox", proposal_id: "x6", call: "ReviseFixedPriceItem", outcome: "applied", actor: "Sam", response: null, kind: "price", item_id: "110591497601" },
  { id: 5, at: now - 2 * h, env: "sandbox", proposal_id: "x5", call: "ReviseFixedPriceItem", outcome: "refused", response: "Writes are paused", kind: "price", item_id: "110591497599" },
  { id: 4, at: now - 9 * h, env: "sandbox", proposal_id: "x4", call: "AddFixedPriceItem", outcome: "applied", actor: "K", response: null, kind: "create_listing", item_id: null },
  { id: 3, at: now - 10 * h, env: "sandbox", proposal_id: "x3", call: "AddFixedPriceItem", outcome: "failed", response: "AddFixedPriceItem failed: If you wish to offer either flat or calculated postage, then you must select at least one domestic postage service.", kind: "create_listing", item_id: null },
];

// Inbox to-dos (src/todos.ts), sample data: one of each kind.
const todo = (id: string, kind: string, code: string, title: string, detail: string, extra: Record<string, unknown> = {}) => ({
  id: `todo:${id}`, code, kind, source: "audit", item_id: null, item_title: null, title, detail, question: null, status: "open",
  created_at: now - 2 * h, at: now - 2 * h, decided_at: null as number | null, decided_by: null as string | null, note: null as string | null, ...extra,
});
const todos = [
  todo("a1", "answer", "engine_question", "Answer the pricing engine's question", "Your answer is saved as a fact about this listing, then the engine prices it again.", { item_id: "110591497601", item_title: "Designer ceiling lights x2, brushed brass", question: 'What exactly is the "ceiling light" (brand and model)?' }),
  todo("a2", "answer", "measurements", "Add the measurements", "Missing: Item Width, Item Height, Item Depth. They're saved as facts, and Claude puts them in the item specifics on a label for you to approve.", { item_id: "110591497700", item_title: "Hemnes TV bench, white stain, 148 cm", question: "Measurements, for example: Width 110 cm, Height 44 cm, Weight 32 kg" }),
  todo("c1", "claude", "claude_review", "Let Claude improve this listing", "6 specifics found in published specs: Brand, Model, Colour, Material, Type, Style, from the published specifications for the IKEA Hemnes TV bench.\nThin description: 140 characters. Add condition, what's included and measurements if known.", { item_id: "110591497700", item_title: "Hemnes TV bench, white stain, 148 cm" }),
  todo("c2", "claude", "claude_review", "Let Claude improve this listing", "1 specifics found in published specs: Connectivity, from the published specifications for the Galaxy Buds 2 Pro.", { item_id: "178245985136", item_title: "Samsung Galaxy Buds 2 Pro Case" }),
  todo("y1", "you", "photos", "Add more photos", "4 photos now. More angles, the label or model number, and close-ups of any wear help it sell.", { item_id: "110591497601", item_title: "Designer ceiling lights x2, brushed brass" }),
  todo("y3", "you", "simple_delivery", "Switch postage to Simple Delivery: Small parcel, up to 1 kg", "\u26a0 Picking a smaller size than this means we pay the difference when it sells.\n1. Seller Hub \u2192 Listings \u2192 Active \u2192 Edit this listing.\n2. Delivery \u2192 Simple Delivery.\n3. Package size: Small parcel, up to 1 kg (45 x 35 x 16 cm). Save.", { source: "app", item_id: "880118019228", item_title: "HTI Traditional Games Chess Set 2 Player Folding Board" }),
  todo("r1", "you", "ebay_refused_price", "eBay refused the price change", "You approved the price change, but eBay didn't accept it, so nothing changed on eBay.\neBay said: ReviseFixedPriceItem failed: The amount that will be automatically declined can't be greater than or equal to the Buy It Now price.", { source: "app", item_id: "110591497700", item_title: "Microsoft Surface Dock 1661 with Power Supply" }),
  todo("y2", "you", "health", "Freshen this listing", "Listed 112 days with no watchers.\nOnly 0 views in the last 7 days.\nClaude: A clearer title with the brand and diameter should bring it into more searches.", { source: "nightly", item_id: "110591497601", item_title: "Designer ceiling lights x2, brushed brass" }),
];

const devices = [{ endpoint: "https://fcm.googleapis.com/fcm/send/abc", user_agent: "Mozilla/5.0 (Linux; Android 15) Chrome/141.0", created_at: now - 26 * h, last_ok_at: now - 2 * h, last_error: null }];

/** One file from a multipart/form-data body (dev only). */
function multipartFile(raw: Buffer, contentType: string, name: string): { bytes: Buffer; type: string } | null {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType);
  if (!boundary) return null;
  const sep = Buffer.from(`--${boundary[1] ?? boundary[2]}`);
  let at = raw.indexOf(sep);
  while (at >= 0) {
    const next = raw.indexOf(sep, at + sep.length);
    if (next < 0) break;
    const part = raw.subarray(at + sep.length + 2, next - 2);
    const headEnd = part.indexOf("\r\n\r\n");
    const head = part.subarray(0, headEnd).toString();
    if (head.includes(`name="${name}"`)) return { bytes: part.subarray(headEnd + 4), type: /Content-Type:\s*([^\r\n]+)/i.exec(head)?.[1] ?? "image/jpeg" };
    at = next;
  }
  return null;
}

export function mockApi(): Plugin {
  return {
    name: "mock-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith("/api/")) return next();
        const url = new URL(req.url, "http://x");
        let body: any = {};
        let raw = Buffer.alloc(0);
        if (req.method === "POST") {
          const chunks: Buffer[] = [];
          for await (const c of req) chunks.push(c as Buffer);
          raw = Buffer.concat(chunks);
          try { body = JSON.parse(raw.toString() || "{}"); } catch {}
        }
        const send = (d: unknown, status = 200) => { res.statusCode = status; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(d)); };
        const p = url.pathname.slice(4);
        if (process.env.MOCK === "signedout" && p !== "/login") return send({ error: "Sign in" }, 401);
        // The photo editor's AI tools (src/imageai.ts): hands the photo back after a pause, as if edited.
        // MOCK_AI=off answers "not set up"; MOCK_AI_SLOW=1 takes long enough to show the "waking" message.
        const ai = p.match(/^\/photo-ai\/(remove_background|erase|upscale)$/);
        if (ai && req.method === "POST") {
          const image = multipartFile(raw, String(req.headers["content-type"] ?? ""), "image");
          if (!image) return send({ error: 'Send the photo as "image".' }, 400);
          await new Promise((r) => setTimeout(r, process.env.MOCK_AI_SLOW ? 8000 : 2500));
          if (process.env.MOCK_AI === "off") return send({ error: "AI tools aren't set up yet.", code: "not_set_up" }, 503);
          res.statusCode = 200;
          res.setHeader("Content-Type", image.type);
          res.setHeader("X-Edit", { remove_background: "ai_background", erase: "ai_erase", upscale: "ai_upscale" }[ai[1]]!);
          return res.end(image.bytes);
        }
        if (p === "/me") return send(me);
        // New listing: the real drafts server with stand-ins (mock-drafts.ts); its labels join the sample Inbox.
        if (process.env.MOCK !== "signedout" && (await draftsMock(server, req, res, raw, { proposals }))) return;
        if (p === "/login") return body.key === "demo" ? send({ ok: true }) : send({ error: "Wrong key" }, 401);
        if (p.startsWith("/bundles")) {
          const items = [["110591497965", "TEST Classic Strategy Board Game Complete", 12], ["110591497599", "TEST Family Word Game", 8]].map(([itemId, title, price]) => ({ itemId, title, price }));
          const tiers = [{ count: 2, percent: 10 }];
          const examples = [{ count: 2, percent: 10, low: { titles: ["a", "b"], full: 21.6, pays: 19.46, saves: 2.14, listed: 20, youGet: 18 }, high: null }];
          const group = { id: "g1", name: "Board games", source: "rules", reason: "Both are board games.", itemIds: items.map((x) => x.itemId), items, leftOut: [], tiers, examples, valid: true };
          const x = { key: "k1", action: "activate", groupId: "g1", title: "Start the Board games bundle", why: "Two related games, neither selling alone.", itemIds: group.itemIds, exclude: ["110591497601"], tiers, examples, guide: [{ where: "eBay app", steps: ["Open Selling, then Bundles.", "Set Buy 2 to 10%.", "Exclude the listings below, then Save."] }] };
          return send({ listings: [...items, { itemId: "110591497601", title: "TEST White Ceramic Coffee Mug 350ml", price: 6 }].map((l) => ({ ...l, unfit: null })), active: null, suggestion: x, groups: [group], history: [], splits: [] });
        }
        if (p === "/suggestions/attention") return send([]);
        if (p === "/suggestions/seen") return send({ ok: true });
        if (p === "/suggestions/history") {
          const day = 86_400_000;
          const all = [
            { key: "proposal:h1", source: "proposal", id: "h1", kind: "price", item_id: "110591497700", item_title: "TEST TV stand", title: "Price £40.00 to £55.00", detail: "Just under the cheapest used one.", outcome: { group: "done", words: "Applied by K" }, at: Date.now() - day, filed_at: Date.now() - 2 * day },
            { key: "todo:h2:1", source: "todo", id: "todo:h2", kind: "measurements", item_id: "110591497700", item_title: "TEST TV stand", title: "Add measurements", detail: null, outcome: { group: "declined", words: "Dismissed by K" }, at: Date.now() - 3 * day, filed_at: Date.now() - 4 * day },
            { key: "proposal:h3", source: "proposal", id: "h3", kind: "promote", item_id: "110591497601", item_title: null, title: "Promote at 2%", detail: null, outcome: { group: "closed", words: "Ran out after 7 days" }, at: Date.now() - 9 * day, filed_at: Date.now() - 16 * day },
          ];
          const want = url.searchParams.get("outcome");
          return send({ rows: all.filter((r) => !want || r.outcome.group === want), next: null });
        }
        if (p === "/summary" && req.method === "GET")
          return send({
            push: false,
            summary: {
              day: new Date(now).toISOString().slice(0, 10), at: now - 6 * h, since: now - 30 * h,
              total: "8 listings: 41 views this week (+12%), 9 watching (+1), 1 offer, no sales",
              listings: [
                { itemId: "178305367532", title: "Techlink Arena TV stand", headline: "1 new watcher (5 \u2192 6), 14 views (+40%)", status: "Offer to watchers brought forward tonight", points: ["Views 14 this week (10 the week before)", "Watchers 6 (+1 since yesterday)", "Offer to watchers suggested tonight"], triggered: true },
                { itemId: "178310678490", title: "Microsoft Surface Dock 1661", headline: "27 views this week, no watchers", status: "Waiting: price change suggested; next step Wed", points: ["Views 27 (+8%)", "No watchers after 155 days"], triggered: false },
                { itemId: "880118019228", title: "HTI Chess Set", headline: "No change", status: "Nothing needed now; next price check Fri", points: ["Views 3 (same as last week)"], triggered: false },
              ],
            },
          });
        if (p === "/summary/push" && req.method === "POST") return send({ push: true });
        if (p === "/todos") return send(todos.filter((x) => x.status === (url.searchParams.get("status") ?? "open")).map((x) => ({ ...x, points: todoPoints(x.detail) })));
        const todoAction = p.match(/^\/todos\/(todo:[\w-]+)\/(done|dismiss|answer|claude|retry)$/);
        if (todoAction) {
          const x = todos.find((y) => y.id === todoAction[1]);
          if (!x || x.status !== "open") return send({ error: "Already dealt with" }, 409);
          await new Promise((r) => setTimeout(r, 400));
          const note = { answer: "Saved. The engine is pricing it again; you'll get a notification.", claude: "Claude is reviewing it. Its changes arrive as labels to approve.", done: null, dismiss: null }[todoAction[2] as "done"];
          Object.assign(x, { status: todoAction[2] === "dismiss" ? "dismissed" : "done", decided_at: Date.now(), decided_by: "K", note });
          return send({ ok: true, note: note ?? undefined });
        }
        if (p === "/offers") return send({ offers: [{ best_offer_id: "bo1", item_id: "110591497965", item_title: "TEST Classic Strategy Board Game Complete", buyer: "offer_buyer", price: 12, list_price: 12, full_price: true, first_seen: now - h, expires_at: now + 20 * h, outcome: null, proposal_id: "o1", open: true, waiting_on: "you", floor: 8, label_status: "pending", label_result: null }], canMessage: false, lastPoll: { at: now - 120_000, errors: [] } });
        if (p === "/sales") return send([{ id: "s1", at: now - 26 * h, title: "TEST Desk Lamp", price: 14, itemIds: ["110591497600"], state: "paid" }]);
        if (p === "/conversations") {
          const c = (id: string, otherParty: string, itemId: string | null, itemTitle: string | null, itemPrice: number | null, lastText: string, lastMine: boolean, ago: number, unread = 0) => ({ id, otherParty, itemId, itemTitle, itemPrice, image: null, lastText, lastMine, lastAt: now - ago, unread });
          return send({ canMessage: true, conversations: [
            c("c1", "sample_buyer", "110591497965", "TEST Classic Strategy Board Game Complete", 12, "That sounds good, I'll pick it up on Saturday then.", false, h, 2),
            c("c2", "another_sample", "110591497601", "TEST White Ceramic Coffee Mug 350ml", 6, "Posted this morning, second class.", true, 27 * h),
            c("c3", "long_ago_sample", null, null, null, "Thanks, it arrived safely.", false, 52 * 24 * h),
          ] });
        }
        if (/^\/conversations\/c\d/.test(p)) {
          const day = 24 * h;
          const msg = (n: number, side: string, text: string, ago: number) => ({ id: "m" + n, side, text, at: now - ago });
          return send({ older: null, sends: [{ id: "s1", body: "Saturday works. Any time after ten is fine.", status: "pending", result: null, at: now - 10 * 60_000 }], messages: [
            msg(1, "buyer", "Hi, are all the pieces there?", 3 * day),
            msg(2, "me", "Hi, yes. I counted them against the list in the box and nothing is missing.", 3 * day - h),
            msg(3, "buyer", "Great.", 3 * day - 2 * h),
            msg(4, "buyer", "Could I collect it instead of having it posted? I'm only a few miles away and it would save you packing it up. If that's awkward then posting is fine as well, I'm in no rush at all.", 3 * day - 2 * h - 60_000),
            msg(5, "me", "Collection is fine, just choose it at the checkout.", 2 * day),
            msg(6, "buyer", "Ordered. Thanks On Fri, 20 Nov 2026, 10:13 pm Sample Buyer, <sample@example.com> wrote: Collection is fine", day),
            msg(7, "buyer", "Is the weekend any good?", 2 * h),
            msg(8, "buyer", "That sounds good, I'll pick it up on Saturday then.", h),
          ] });
        }
        if (p === "/inbox/poll") return send({ questions: 0, offers: 0, errors: [] });
        if (p === "/listings") return send(listings);
        if (p === "/listings/refresh") return send({ count: listings.length });
        if (p === "/activity") return send(activity);
        if (p === "/push/devices") return send(devices);
        if (p === "/people") return send({ people: [{ id: "u1", name: "K", role: "owner", email: "k@example.com" }, { id: "u2", name: "Sam", role: "manager", email: "sam@example.com" }] });
        if (p === "/metrics") {
          const days = (n: number, f: (i: number) => any) =>
            Array.from({ length: n }, (_, i) => ({ day: new Date(now - (n - 1 - i) * 24 * h).toISOString().slice(0, 10), ...f(i) }));
          const ago = (d: number) => new Date(now - d * 24 * h).toISOString().slice(0, 10);
          return send({
            listings: days(30, (i) => ({ active: 3 + Math.floor(i / 6), asking: 22.5 + Math.floor(i / 6) * 18 + (i % 5), watchers: 2 + Math.round(3 * Math.sin(i / 4) + i / 5) })),
            sales: [{ day: ago(3), orders: 1, revenue: 12.5, fees: 1.6 }, { day: ago(11), orders: 2, revenue: 31, fees: 3.9 }, { day: ago(19), orders: 1, revenue: 8.75, fees: 1.1 }],
            spend: days(30, (i) => ({ usd: i % 7 === 3 ? 0.42 : 0.01 + (i % 3) * 0.006, calls: 4 })),
            sold30: { items: 4, revenue: 52.25, fees: 6.6, sellThrough: 0.36 },
            avgDaysToSell: 17.4,
            proposals: { applied: 9, rejected: 2, pending: 4 },
            medianMinutesToDecide: 95,
            flags: [{ item_id: "110591497601", flag: "stale", detail: "Listed 34 days with no watchers.", title: "TEST White Ceramic Coffee Mug 350ml" }],
            lastNightly: { at: now - 5 * h, steps: { snapshot: "3 listings", orders: "0 orders", traffic: "failed: 500", health: "1 flagged", triage: "skipped" }, triaged: 0, proposals: 0 },
          });
        }
        if (p === "/firstday") return send({ report: mockReport });
        if (/^\/items\/\d+\/settings$/.test(p)) return send({ floorPrice: 55, notes: "Width 110 cm" });
        if (p === "/firstday/run") { await new Promise((r) => setTimeout(r, 800)); return send({ report: { ...mockReport, at: Date.now() } }); }
        // K's standing rules for listings (src/guidance.ts), kept in memory here.
        if (p === "/listing-rules" && req.method === "GET") return send({ rules: mockRules });
        if (p === "/listing-rules/draft") return send({ draft: { ok: true, kind: /home|every item/i.test(String(body.feedback)) ? "fact" : "wording", text: String(body.feedback).trim().replace(/^./, (c: string) => c.toUpperCase()), replaces: null, note: "" } });
        if (p === "/listing-rules") { mockRules.push({ id: Date.now().toString(36), kind: body.kind === "fact" ? "fact" : "wording", text: String(body.text), at: Date.now(), by: "K" }); return send({ rules: mockRules }); }
        if (p.startsWith("/listing-rules/")) { mockRules = mockRules.filter((r) => r.id !== p.split("/").pop()); return send({ rules: mockRules }); }
        if (p === "/style" && req.method === "GET") return send({ style: mockStyle });
        if (p === "/style") { Object.assign(mockStyle, body.style, { editedBy: "K", at: Date.now() }); return send({ style: mockStyle }); }
        if (p === "/usage/credit") { mockCredit = body.usd == null ? null : Number(body.usd); return send({ ok: true }); }
        if (p === "/usage") {
          const left = mockCredit == null ? null : Math.max(0, Math.round((mockCredit - 0.61) * 100) / 100);
          const claude = mockCredit == null
            ? { id: "claude", name: "Claude", left: null, total: null, unit: "usd", summary: "Balance not entered", notes: ["Today: $0.04 of the $1.00 daily budget used."], level: "unknown" }
            : { id: "claude", name: "Claude", left, total: mockCredit, unit: "usd", summary: `$${left!.toFixed(2)} left`, notes: ["Today: $0.04 of the $1.00 daily budget used.", `From $${mockCredit.toFixed(2)} entered today, less $0.61 the app has used since.`], level: left! <= 2 ? "low" : "ok" };
          return send({
            today: { usd: 0.04, calls: 6 }, month: { usd: 0.61, calls: 88 }, byJob: [{ job: "audit", calls: 40, usd: 0.52 }, { job: "triage", calls: 48, usd: 0.09 }], dailyBudgetUsd: 1, apiKeySet: true,
            allowances: [
              claude,
              { id: "trawl", name: "Trawl (sold prices)", left: 224, total: 500, unit: "searches", summary: "Key 2 in use: 224 of 250 left", notes: ["Resets 2026-12-01.", "As reported by Trawl just now."], level: "ok", keys: [{ slot: 1, left: 0, total: 250, inUse: false, reported: true }, { slot: 2, left: 224, total: 250, inUse: true, reported: true }] },
              { id: "compsapi", name: "CompsAPI (sold prices)", left: 13, total: 100, unit: "searches", summary: "13 of 100 searches left this month", notes: ["Resets on the 1st of each month."], level: "low" },
            ],
          });
        }
        if (p === "/audit") { await new Promise((r) => setTimeout(r, 600)); return send({ error: "ANTHROPIC_API_KEY is not set in this environment yet." }, 503); }
        if (p === "/settings/writes") { me.writesPaused = Boolean(body.paused); (me as any).writesBlocked = me.writesPaused ? "Writes are paused" : null; return send({ writesPaused: me.writesPaused }); }
        return send({ ok: true });
      });
    },
  };
}

let mockCredit: number | null = null;

let mockRules: { id: string; kind: "wording" | "fact"; text: string; at: number; by: string | null }[] = [{ id: "r1", kind: "wording", text: "Head the list of flaws 'Problems', not 'Flaws'.", at: Date.now() - 3 * 86_400_000, by: "K" }];

// The first-day audit report and style guide (src/firstday.ts, src/style.ts), sample data.
const day = 86_400_000;
const mockStyle = {
  tone: "Warm and brief",
  length: "One or two sentences",
  greeting: "Hi there,",
  signOff: "Thanks, K",
  habits: ["British English", "Answers the question first", "No emoji"],
  phrasings: [
    { topic: "Postage", example: "I post within [n] working days by Royal Mail, tracked." },
    { topic: "Offers", example: "You're welcome to make an offer through the listing." },
  ],
  avoid: ["Agreeing prices in messages"],
  source: { replies: 14, from: "2025-11-20", to: "2026-10-30", learned: true },
  at: Date.now() - 2 * day,
  editedBy: null,
};
const finding = (severity: string, title: string, detail: string, fix: string, itemTitle: string | null = null, area = "listing") => ({ area, severity, title, detail, fix, itemTitle });
const mockReport = {
  at: Date.now() - 3 * 3_600_000,
  env: "production",
  seller: { userId: "k-sells", feedbackScore: 41, positivePercent: 100, businessType: "Private" },
  listings: [
    {
      itemId: "110591497700", title: "Samsung Galaxy Buds 2 Pro Case", url: null, price: 18.99, postage: 2.7, collectionOnly: false, listedDays: 113, watchers: 5, views7d: 2,
      photos: 3, specifics: 2, descriptionChars: 90,
      pricing: { strategy: "compete", price: 15.5, why: "A crowded market: 14 weeks of supply at the recent sales rate.", confidence: 0.55 },
      promotion: { action: "promote", rate: 2.5, why: "Saturated market and 113 days listed without a sale. A 2.5% general ad should cut the wait from about 60 to 48 days.", suggestedRate: 6.4 },
      findings: [finding("high", "Above the market by 23%", "Compete at £15.50.", "proposal"), finding("medium", "Short title", "Uses 31 of 80 characters.", "claude"), finding("medium", "Thin description", "90 characters.", "claude")],
    },
    {
      itemId: "110591497601", title: "Designer ceiling lights x2, brushed brass", url: null, price: 45, postage: null, collectionOnly: true, listedDays: 111, watchers: 0, views7d: 1,
      photos: 2, specifics: 1, descriptionChars: 0,
      pricing: { strategy: "ask", price: null, why: "", confidence: 0, question: "Which brand and model are the lights, and what diameter?" },
      promotion: null,
      findings: [finding("high", "No description", "Say what it is.", "claude"), finding("high", "2 photos", "Buyers want every side.", "you"), finding("medium", "Engine needs your answer", "Which brand and model are the lights?", "you")],
    },
  ],
  sold: {
    count: 23, revenue: 612.4, median: 21.5, first: "2025-03-08", last: "2026-09-27",
    byMonth: [{ month: "2025-03", sales: 4, revenue: 88 }, { month: "2025-06", sales: 6, revenue: 140.5 }, { month: "2026-01", sales: 7, revenue: 201.9 }, { month: "2026-09", sales: 6, revenue: 182 }],
    top: [{ title: "Sony WH-1000XM3 headphones", price: 95, date: "2026-01-14" }, { title: "Kindle Paperwhite 10th gen", price: 48, date: "2025-06-02" }],
    avgDaysToSell: 18.4, timedSales: 5, feeShare: null, askingVsSold: [],
  },
  unsold: [{ itemId: "1", title: "Phone case bundle", price: 9.99, days: 30, watchers: 3, views: 80, likely: "3 people watched it but nobody bought: the price was probably a little high." }],
  messages: { replies: 14, questionsAnswered: 9, note: "Learned from 14 of your past messages." },
  settings: {
    policies: {
      returns: [{ id: "r1", name: "Returns accepted", accepted: true, periodDays: 30, buyerPaysReturnPostage: true }],
      postage: [{ id: "f1", name: "Royal Mail 2nd", handlingDays: 2, services: [{ service: "UK_RoyalMailSecondClassStandard", cost: 2.7, free: false }], collection: false }],
      payment: [{ id: "p1", name: "eBay payments" }],
    },
    note: "1 return, 1 postage and 1 payment policies.",
  },
  findings: [
    finding("high", "Above the market by 23%", "Compete at £15.50: a crowded market.", "proposal", "Samsung Galaxy Buds 2 Pro Case"),
    finding("high", "No description", "Say what it is, its condition in plain words, and what's included.", "claude", "Designer ceiling lights x2, brushed brass"),
    finding("high", "2 photos", "Buyers want every side, labels and any flaws. eBay allows 24.", "you", "Designer ceiling lights x2, brushed brass"),
    finding("medium", "Promote at 2.5%", "Saturated market and 113 days listed without a sale.", "proposal", "Samsung Galaxy Buds 2 Pro Case", "promotion"),
    finding("medium", "Ended unsold: Phone case bundle", "3 people watched it but nobody bought: the price was probably a little high.", "you", "Phone case bundle", "unsold"),
  ],
  proposals: [{ id: "x", kind: "price", itemId: "110591497700" }, { id: "y", kind: "promote", itemId: "110591497700" }],
  forClaude: ["110591497700", "110591497601"],
  steps: { snapshot: "4 listings", listings: "4 read in full", prices: "2 priced, 1 proposed, 1 need your answer", promotion: "4 checked, 1 proposed", messages: "9 answered questions, 5 sent messages", style: "learned from 14 replies", policies: "1 return, 1 postage and 1 payment policies." },
};
