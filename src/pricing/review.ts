import type { Env } from "../env";
import { tools } from "../tools";
import { priceListing } from "./engine";
import { holdsListing } from "../proposals";
import { STRATEGY_WHY } from "../brief";

// Nightly price review (docs/pricing-engine.md): the engine re-prices a few of the seller's listings each night, oldest
// check first, and files a price proposal where the market supports a change. No Claude agent decides the
// number: it is the engine's, through the same propose_price_change tool (floor, step and engine checks).

const DAY = 86_400_000;
/** Listings re-priced per night: keeps sold-data searches well inside the monthly caps. */
export const PRICED_PER_NIGHT = 5;
/** A listing's last engine check is old enough to repeat after this: 6 days, less a few hours' slack for run times. */
export const REPRICE_AFTER_MS = 6 * DAY - 6 * 3_600_000;
/** A change smaller than this isn't worth a proposal. */
export const MIN_CHANGE = 0.05;
/** Below this confidence the engine's price is shown on a check, but not proposed. */
export const MIN_CONFIDENCE = 0.3;

/**
 * Prices listings with the engine and proposes changes the market supports. Nightly: a few a night, oldest
 * check first. With `all` (the first-day audit): every listing, however recently checked, up to `limit`.
 * Only a pending price change holds a listing back; a pending listing edit doesn't.
 */
/** What a review priced, and the questions the engine asked: the nightly files those as Inbox to-dos. */
export interface ReviewOut {
  priced: string[];
  asked: { itemId: string; title: string; question: string; reason?: "unidentified" | "no_sales" }[];
}

/** A change this large means the market has moved: proposed whatever the listing's rung on the sales ladder. */
export const MARKET_MOVED = 0.1;

export async function reviewPrices(
  env: Env,
  now = Date.now(),
  opts: { all?: boolean; limit?: number; out?: ReviewOut; /** The sales ladder (src/ladder.ts): each listing's rung tonight. */ ladder?: Map<string, { rung: string; why: string }>; /** Re-priced tonight whatever their last check's age (new sold comparables: src/triggers.ts). */ due?: Set<string> } = {},
): Promise<string> {
  // The latest snapshot set, minus listings with a pending price change (unless all) or one applied in the
  // last 7 days, oldest engine check first.
  const priceProposals = await env.store.proposals.listWhere([{ f: "kind", op: "=", v: "price" }]);
  // A price change waiting, approved, or agreed as a dry run in the last week holds the listing (a dry run doesn't
  // change eBay, so without this the review would propose the same change again the next night).
  const held = new Set(
    priceProposals
      // Once writes are on, dry runs left over from the read-only days no longer hold (holdsListing).
      .filter((p) => holdsListing(env, p))
      .filter((p) => !opts.all && (p.status === "pending" || p.status === "approved" || (p.status === "agreed" && p.created_at > now - 7 * DAY)))
      .map((p) => p.item_id),
  );
  const recentlyChanged = new Set(priceProposals.filter((p) => p.status === "applied" && (p.decided_at ?? 0) > now - 7 * DAY).map((p) => p.item_id));
  const lastCheck = new Map((await env.store.pricing.latestDecisions()).map((d) => [d.item_id, d.at]));
  const results = (await env.store.listings.latestSet())
    .filter((s) => !held.has(s.item_id) && !recentlyChanged.has(s.item_id))
    .map((s) => ({ item_id: s.item_id, title: s.title, price: s.price, last_check: lastCheck.get(s.item_id) ?? null }))
    // Listings a trigger made due come first, then the oldest check.
    .sort((a, b) => (opts.due?.has(a.item_id) ? -1 : (a.last_check ?? 0)) - (opts.due?.has(b.item_id) ? -1 : (b.last_check ?? 0)));
  // Re-priced after 6 days, counted in nights: a check made at about this time 6 nights ago is due, even if
  // tonight's run starts a few seconds earlier than that one did. A listing whose sales-ladder step tonight is the
  // price is re-priced whatever the age of its last check.
  const due = results
    .filter((r) => opts.all || !r.last_check || now - r.last_check > REPRICE_AFTER_MS || opts.ladder?.get(r.item_id)?.rung === "price" || opts.due?.has(r.item_id))
    .slice(0, opts.limit ?? PRICED_PER_NIGHT);
  const propose = tools.find((t) => t.name === "propose_price_change")!;
  let proposed = 0;
  let asked = 0;
  let leftForLadder = 0;
  const failed: string[] = [];
  for (const l of due) {
    try {
      const r = await priceListing(env, l.item_id);
      const d = r.decision;
      opts.out?.priced.push(l.item_id);
      if (d.strategy === "own") continue; // The seller's own price: reported, never re-proposed
      if (d.strategy === "ask" || d.price == null) {
        asked++;
        opts.out?.asked.push({ itemId: l.item_id, title: l.title, question: d.question ?? "Which brand and model is it?", reason: d.reason });
        continue;
      }
      const change = Math.abs(d.price - l.price) / l.price;
      if (change < MIN_CHANGE || d.confidence < MIN_CONFIDENCE) continue;
      // One push at a time (the sales ladder): a price change is proposed when the price is this listing's rung,
      // or when the market has moved far enough that the price is wrong whatever else is going on.
      const step = opts.ladder?.get(l.item_id);
      if (step && step.rung !== "price" && (step.rung === "wait" || change < MARKET_MOVED)) {
        leftForLadder++;
        continue;
      }
      // A short reason only: propose_price_change adds the engine's own (market, options, confidence) once.
      await propose.run(env, {
        item_id: l.item_id,
        new_price: d.price,
        reason:
          step?.rung === "price"
            ? step.why
            : step
              ? `The market has moved: the engine's price is ${Math.round(change * 100)}% ${d.price < l.price ? "below" : "above"} the current one.`
              : `${STRATEGY_WHY[d.strategy] ?? "The engine's price"}.`,
      });
      proposed++;
    } catch (e) {
      failed.push(`${l.item_id}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 120));
    }
  }
  return `${due.length} priced, ${proposed} proposed, ${asked} need your answer${leftForLadder ? `, ${leftForLadder} left for another step first` : ""}${failed.length ? `; failed ${failed.join("; ")}` : ""}`;
}
