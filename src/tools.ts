import type { Env } from "./env";
import { getActiveListings, getItem, titleLock } from "./ebay/trading";
import { snapshotListings } from "./snapshot";
import { searchActiveComps } from "./ebay/browse";
import { listProposals, proposeAndNotify } from "./proposals";
import { gateClosedReason, priceThresholdPlan, setWritesPaused, verifyNewListing } from "./ebay/write";
import { floorMayBlock, OFFER_THRESHOLDS_NOTE } from "./pricing/thresholds";
import { MAX_PRICE_STEP, MIN_DAYS_BETWEEN_PRICE_CHANGES } from "./rules";
import { currentPricing, priceListing } from "./pricing/engine";
import type { Decision } from "./pricing/model";
import { specsFor } from "./specs";
import { briefFor, briefText, priceBrief } from "./brief";

export interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (env: Env, args: any) => Promise<unknown>;
}

/** What Claude writes as a proposal's reason: the Inbox shows it as one short "Why" point. */
const REASON_HINT =
  "Why, in one plain sentence of 15 words or fewer, with the one number that matters (e.g. '27 views this week but no watchers after 155 days'). Don't repeat the engine's figures, options or confidence: the app adds them.";

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });

export const tools: Tool[] = [
  {
    name: "list_active_listings",
    description: "List every active listing on K's eBay account with price, watchers and start date.",
    inputSchema: obj({}),
    run: (env) => getActiveListings(env),
  },
  {
    name: "get_listing",
    description:
      "Full detail for one listing: description, item specifics, condition, photos, category; FactsFromK: facts K has written about the item (measurements, faults, what's included), true and usable, cited as 'from K'; and PublishedSpecs: the manufacturer's published specifications for the exact product, each with its source page, usable for item specifics and the description, cited with the source.",
    inputSchema: obj({ item_id: { type: "string" } }, ["item_id"]),
    run: async (env, a) => {
      const item = await getItem(env, a.item_id);
      const s = await env.store.listings.getSettings(a.item_id);
      const published = await specsFor(env, item);
      return {
        ...item,
        // Whether eBay would refuse a title or description change now (an open offer or a sale), or null.
        TitleLock: await titleLock(env, a.item_id, item),
        FactsFromK: s?.notes ?? null,
        PublishedSpecs: published?.exact ? { product: published.product, specs: published.specs } : null,
      };
    },
  },
  {
    name: "search_active_comps",
    description:
      "Active competing fixed-price listings for a search, with low/median/high price and how many are active (market saturation). These are asking prices, not sold prices.",
    inputSchema: obj(
      {
        query: { type: "string" },
        condition_ids: { type: "array", items: { type: "string" }, description: "eBay condition IDs, e.g. 1000 new, 3000 used" },
        category_id: { type: "string" },
      },
      ["query"],
    ),
    run: (env, a) => searchActiveComps(env, a.query, { conditionIds: a.condition_ids, categoryId: a.category_id }),
  },
  {
    name: "price_check",
    description:
      "Run the pricing engine on one of K's listings: identifies the item (and a bundle's parts), finds true matching sold sales and current listings, reads the market (clearing price, long-run price, trend, weeks of supply, regime) and recommends a strategy (compete, hold, clear, or ask K) with a price and three options showing expected days to sell. Prices are what K lists; totals include postage. Use its price and 'why' for any price proposal.",
    inputSchema: obj({ item_id: { type: "string" } }, ["item_id"]),
    run: async (env, a) => {
      // Always a fresh check: live listings are searched every time (sold data and grades are cached).
      const r = (await currentPricing(env, a.item_id)) ?? (await priceListing(env, a.item_id));
      // A compact view for Claude: the decision and the market, not every matched title.
      return {
        decision: r.decision,
        method: r.method,
        identity: { product: r.identity.product, group: r.identity.group, priceable: r.identity.priceable },
        components: r.components.map((c) => ({ name: c.name, query: c.query, market: c.market, matched: c.matched, evidence: c.evidence.sold.slice(0, 3), errors: c.errors })),
      };
    },
  },
  {
    name: "set_item_settings",
    description: "Record K's floor price or collection-only flag for an item. Only call with values K stated.",
    inputSchema: obj(
      { item_id: { type: "string" }, floor_price: { type: "number" }, collection_only: { type: "boolean" }, notes: { type: "string" } },
      ["item_id"],
    ),
    run: async (env, a) => {
      await env.store.listings.mergeSettings(a.item_id, { floor_price: a.floor_price ?? null, collection_only: Boolean(a.collection_only), notes: a.notes ?? null });
      return { ok: true };
    },
  },
  {
    name: "propose_price_change",
    description:
      "Propose a new price for a listing. Nothing changes on eBay: K gets a push with Approve/Reject and the price is applied only on K's tap. The app adds the engine's market figures, options and confidence itself, so the reason is only why this listing needs a new price now.",
    inputSchema: obj(
      {
        item_id: { type: "string" },
        new_price: { type: "number" },
        reason: { type: "string", description: REASON_HINT },
      },
      ["item_id", "new_price", "reason"],
    ),
    run: async (env, a) => {
      const settings = await env.store.listings.getSettings(a.item_id);
      if (settings?.floor_price != null && a.new_price < settings.floor_price)
        throw new Error(`Below K's floor of ${settings.floor_price}; not proposed.`);
      // At the floor, the listing's Best Offer thresholds (which must sit below the price, never below the floor)
      // may have nowhere to go: such a price can't be sent, so it isn't proposed.
      if (floorMayBlock(a.new_price, settings?.floor_price)) {
        const plan = await priceThresholdPlan(env, a.item_id, a.new_price);
        if ("blocked" in plan) throw new Error(`Not proposed: ${plan.blocked}.`);
      }
      // Every price comes from the pricing engine: one of its three options from a check in the last 3 days.
      const engine = await engineCheck(env, a.item_id, a.new_price);
      const why = String(a.reason ?? "").trim();
      const d = engine.decision;
      // The full record (History, the audit): the reason given, then the engine's, once even if the reason repeated it.
      a.reason = `${why}\nEngine: ${d.strategy}, recommended £${d.price!.toFixed(2)}.${why.includes(d.why) ? "" : ` ${d.why}`}`;

      const latest = await env.store.listings.latest(a.item_id);
      const last = latest && latest.taken_at ? { price: latest.price } : null;
      const recent = {
        n: (
          await env.store.proposals.listWhere([
            { f: "item_id", op: "=", v: a.item_id },
            { f: "kind", op: "=", v: "price" },
            { f: "status", op: "=", v: "applied" },
            { f: "decided_at", op: ">", v: Date.now() - MIN_DAYS_BETWEEN_PRICE_CHANGES * 86_400_000 },
          ])
        ).length,
      };
      const flags: string[] = [];
      if (last && Math.abs(a.new_price - last.price) / last.price > MAX_PRICE_STEP)
        flags.push(`more than ${MAX_PRICE_STEP * 100}% away from £${Number(last.price).toFixed(2)}`);
      if (recent?.n) flags.push(`price already changed in the last ${MIN_DAYS_BETWEEN_PRICE_CHANGES} days`);

      const from = last ? `${last.price} → ` : "";
      const brief = priceBrief({ oldPrice: last?.price ?? null, newPrice: a.new_price, why, decision: d });
      const out = await proposeAndNotify(
        env,
        { kind: "price", itemId: a.item_id, payload: { oldPrice: last?.price ?? null, newPrice: a.new_price, flags }, reason: a.reason, brief },
        `Price: ${from}${a.new_price}`,
        briefText(brief, [...flags.map((f) => `Note: ${f}`), OFFER_THRESHOLDS_NOTE]),
      );
      return { ...out, flags };
    },
  },
  {
    name: "propose_listing_revision",
    description:
      "Propose a new title, description, item specifics and/or Best Offer setting for a listing. Nothing changes on eBay until K approves. Item specifics replace the listing's current set, so include every specific to keep.",
    inputSchema: obj(
      {
        item_id: { type: "string" },
        title: { type: "string", maxLength: 80 },
        description: { type: "string", description: "HTML or plain text" },
        item_specifics: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } },
        best_offer_enabled: { type: "boolean", description: "Let buyers make offers (K answers every offer)" },
        reason: { type: "string", description: REASON_HINT },
      },
      ["item_id", "reason"],
    ),
    run: async (env, a) => {
      if (a.title || a.description) {
        const lock = await titleLock(env, a.item_id);
        if (lock) throw new Error(`Not proposed: ${lock}. Item specifics and the Best Offer setting can still change.`);
      }
      const bestOffer = typeof a.best_offer_enabled === "boolean" ? a.best_offer_enabled : undefined;
      if (!a.title && !a.description && !a.item_specifics && bestOffer === undefined)
        throw new Error("Give a title, description, item specifics or Best Offer setting.");
      const changed = [
        a.title && "title",
        a.description && "description",
        a.item_specifics && "item specifics",
        bestOffer !== undefined && `Best Offer ${bestOffer ? "on" : "off"}`,
      ].filter(Boolean);
      const payload = { title: a.title, description: a.description, itemSpecifics: a.item_specifics, bestOfferEnabled: bestOffer };
      const brief = briefFor({ kind: "revise", payload, reason: a.reason });
      return proposeAndNotify(
        env,
        { kind: "revise", itemId: a.item_id, payload, reason: a.reason, brief },
        `Revise ${changed.join(", ")}`,
        [a.title ? `Title: ${a.title}` : "", briefText({ ...brief, change: null })].filter(Boolean).join("\n"),
      );
    },
  },
  {
    name: "propose_new_listing",
    description:
      "Propose a new fixed-price listing (GBP, returns accepted, buyer pays return postage). Nothing is listed until K approves. Price must follow the house pricing rule and cite comps in the reason.",
    inputSchema: obj(
      {
        title: { type: "string", maxLength: 80 },
        description: { type: "string" },
        category_id: { type: "string" },
        price: { type: "number" },
        condition_id: { type: "string", description: "eBay condition ID, e.g. 1000 new, 3000 used" },
        quantity: { type: "number" },
        postcode: { type: "string" },
        shipping_cost: { type: "number" },
        collection_only: { type: "boolean" },
        picture_urls: { type: "array", items: { type: "string" } },
        item_specifics: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } },
        best_offer: { type: "boolean", description: "Let buyers make offers (K answers every offer)" },
        reason: { type: "string", description: "Why this price: one or two short sentences citing the comps (what sold, for how much). No more." },
      },
      ["title", "description", "category_id", "price", "condition_id", "postcode", "reason"],
    ),
    run: async (env, a) => {
      const payload = {
        title: a.title,
        description: a.description,
        categoryId: a.category_id,
        price: a.price,
        conditionId: a.condition_id,
        quantity: a.quantity ?? 1,
        postcode: a.postcode,
        shippingCost: a.shipping_cost ?? 0,
        collectionOnly: Boolean(a.collection_only),
        pictureUrls: a.picture_urls ?? [],
        itemSpecifics: a.item_specifics,
        bestOffer: Boolean(a.best_offer),
      };
      // eBay checks the listing first; a rejected listing never reaches the owner. Throws with eBay's reason.
      const { fees } = await verifyNewListing(env, payload);
      const brief = briefFor({ kind: "create_listing", payload, reason: a.reason });
      const out = await proposeAndNotify(
        env,
        { kind: "create_listing", payload: { ...payload, verifiedFees: fees }, reason: a.reason, brief },
        `New listing: ${a.title} at ${a.price}`,
        briefText(brief),
      );
      return { ...out, ebayCheck: "passed", listingFees: fees };
    },
  },
  {
    name: "pause_writes",
    description: "Stop every eBay write immediately (the kill switch). Only K can resume writes, outside this tool set.",
    inputSchema: obj({}),
    run: async (env) => {
      await setWritesPaused(env, true);
      return { paused: true };
    },
  },
  {
    name: "write_status",
    description: "Which eBay environment this is and whether approved changes can currently be applied.",
    inputSchema: obj({}),
    run: async (env) => ({
      ebayEnv: env.EBAY_ENV,
      writeMode: env.WRITE_MODE,
      writesBlocked: (await gateClosedReason(env)) ?? false,
    }),
  },
  {
    name: "list_proposals",
    description: "Proposals by status (pending, applied, rejected, failed).",
    inputSchema: obj({
      status: { type: "string", enum: ["pending", "approved", "applying", "applied", "rejected", "expired", "failed"] },
    }),
    run: (env, a) => listProposals(env, a.status ?? "pending"),
  },
  {
    name: "snapshot_listings",
    description: "Store today's snapshot of all active listings (also runs nightly on its own).",
    inputSchema: obj({}),
    run: (env) => snapshotListings(env),
  },
];

/**
 * A price proposal must be one of the pricing engine's options (within 1%) from a check in the last 3 days,
 * and the engine must not be asking the owner a question instead. Returns the engine's summary for the reason.
 */
export async function enginePriceCheck(env: Env, itemId: string, price: number): Promise<string> {
  return (await engineCheck(env, itemId, price)).summary;
}

/** The check behind enginePriceCheck, with the engine's decision for the proposal's brief (src/brief.ts). */
async function engineCheck(env: Env, itemId: string, price: number): Promise<{ summary: string; decision: Decision & { price: number } }> {
  const row = await env.store.pricing.latestDecision(itemId, Date.now() - 3 * 86_400_000);
  if (!row) throw new Error("Run price_check for this item first: prices come from the pricing engine. Not proposed.");
  const d = JSON.parse(row.result).decision as Decision;
  if (d.strategy === "ask" || d.price == null)
    throw new Error(`The pricing engine can't price this yet: ${d.question ?? d.why} Put that question in your note for K. Not proposed.`);
  const allowed = [d.price, ...d.options.map((o) => o.price)];
  if (!allowed.some((p) => Math.abs(price - p) <= p * 0.01))
    throw new Error(`£${price} isn't one of the engine's prices (${allowed.map((p) => `£${p.toFixed(2)}`).join(", ")}). Use its recommended price. Not proposed.`);
  return { summary: `${d.strategy}, recommended £${d.price.toFixed(2)}. ${d.why}`, decision: d as Decision & { price: number } };
}
