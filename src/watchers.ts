import type { Env } from "./env";
import { getEligibleForOffers, type EligibleForOffers } from "./ebay/sell";
import { proposeAndNotify } from "./proposals";
import { briefText, changeFor, emptyBrief, type Brief } from "./brief";
import { WATCHER_OFFER } from "./rules";
import { r2 } from "./util";

// Offers to interested buyers (since 2026-11-30 whenever eBay says a listing is eligible, watched
// or not: eBay sends it to its watchers and anyone else it counts as interested). A small offer reminds them it's
// there. So the discount is as little as eBay allows (WATCHER_OFFER: 5%, eBay's minimum and the owner's maximum; should
// the two ever differ, it starts at the minimum and goes up a point each time the
// listing is offered again unsold, never above 5%), never under the floor. Each offer is an `offer_to_watchers`
// proposal for approval (a locked kind); the write gate sends it and refuses any other percentage.

const DAY = 86_400_000;

export interface WatcherOfferInput {
  price: number;
  watchers: number;
  listedDays: number;
  floor: number | null;
  /** Offers already sent for this listing. */
  sentBefore: number;
  /** When an offer for this listing was last rejected: that holds offers back for the cooldown. */
  lastRejectedAt: number | null;
  /** A price change is waiting or was just applied: the offer would be a percentage off a price about to move. */
  priceMoving: boolean;
  now?: number;
}

export interface WatcherOffer {
  percent: number;
  offerPrice: number;
  why: string;
}

/**
 * The offer to send for a listing eBay says is eligible, or why none. Pure. Whenever eBay says a listing can take
 * an offer, one is proposed: watchers or not (eBay also counts people who put it in their basket),
 * however long it's been listed and however recently the last one went out. Only the floor, a price change still
 * in progress, and a rejection in the last two weeks hold it back.
 */
export function watcherOffer(i: WatcherOfferInput): WatcherOffer | { skip: string } {
  const now = i.now ?? Date.now();
  if (i.priceMoving) return { skip: "its price is changing" };
  if (i.lastRejectedAt != null && now - i.lastRejectedAt < WATCHER_OFFER.cooldownDays * DAY) return { skip: `you rejected an offer for it in the last ${WATCHER_OFFER.cooldownDays} days` };
  // As little off as possible: 2%, then a point more each time it's offered again, up to 5%.
  let percent = Math.min(WATCHER_OFFER.maxPercent, WATCHER_OFFER.minPercent + i.sentBefore);
  const priceAt = (p: number) => r2(i.price * (1 - p / 100));
  // Never under the floor: step back down to the smallest discount that stays above it.
  while (i.floor != null && percent > WATCHER_OFFER.minPercent && priceAt(percent) < i.floor) percent--;
  if (i.floor != null && priceAt(percent) < i.floor) return { skip: `even ${percent}% off would be under your floor of £${i.floor.toFixed(2)}` };
  const offerPrice = priceAt(percent);
  return {
    percent,
    offerPrice,
    why:
      `eBay says this can take an offer after ${i.listedDays} days: ${
        i.watchers > 0 ? `${i.watchers} ${i.watchers === 1 ? "person is" : "people are"} watching it` : "nobody is watching it now, but eBay counts someone as interested (a basket or an earlier watch)"
      }. A small offer reminds them: ${percent}% off, £${offerPrice.toFixed(2)} instead of £${i.price.toFixed(2)}, open for ${WATCHER_OFFER.durationDays} days.` +
      (i.sentBefore ? ` Offered ${i.sentBefore === 1 ? "once" : `${i.sentBefore} times`} before.` : ""),
  };
}

export const WATCHER_MESSAGE = "Thanks for your interest in this. Here's a little off if you'd still like it.";

/**
 * Nightly: for each live listing eBay says can take an offer to its interested buyers, file one
 * `offer_to_watchers` proposal when the rules above allow. Reads eBay only; nothing is sent until it's approved.
 * eligible ids are logged by the nightly's eligible_offers step.
 */
export async function reviewWatcherOffers(
  env: Env,
  now = Date.now(),
  ladder?: Map<string, { rung: string; why: string; trigger?: string }>,
  /** Tonight's answer from eBay, when the ladder already asked; null: that call failed. */
  asked?: EligibleForOffers | null,
): Promise<string> {
  if (asked === null) throw new Error("eBay didn't say which listings can be offered (see the eligible_offers step)");
  const eligible = new Set((asked ?? (await getEligibleForOffers(env))).ids);
  const live = await env.store.listings.latestSet();
  const rows = live.filter((l) => eligible.has(l.item_id));
  const notLive = [...eligible].filter((id) => !live.some((l) => l.item_id === id));
  const earlier = await env.store.proposals.listWhere([{ f: "kind", op: "=", v: "offer_to_watchers" }]);
  const prices = await env.store.proposals.listWhere([{ f: "kind", op: "=", v: "price" }]);
  let proposed = 0;
  const skipped: string[] = [];
  for (const l of rows) {
    // The ladder puts every eligible listing on the offer step; one held back there (its floor, a rejection) says why.
    const step = ladder?.get(l.item_id);
    if (step && step.rung !== "offer") {
      skipped.push(`${l.item_id}: ladder ${step.rung}`);
      continue;
    }
    const mine = earlier.filter((p) => p.item_id === l.item_id);
    // One waiting is enough.
    if (mine.some((p) => p.status === "pending" || p.status === "approved")) {
      skipped.push(`${l.item_id}: one is waiting for you`);
      continue;
    }
    const sent = mine.filter((p) => p.status === "applied");
    const lastRejected = Math.max(0, ...mine.filter((p) => p.status === "rejected").map((p) => p.decided_at ?? p.created_at));
    const priceMoving = prices.some(
      (p) => p.item_id === l.item_id && !p.dry_run && (p.status === "pending" || p.status === "approved" || (p.status === "applied" && (p.decided_at ?? 0) > now - 3 * DAY)),
    );
    const s = await env.store.listings.getSettings(l.item_id);
    const listedDays = Math.floor((now - Date.parse(l.first_start_time ?? l.start_time)) / DAY);
    const offer = watcherOffer({
      price: l.price,
      watchers: l.watch_count ?? 0,
      listedDays,
      floor: s?.floor_price ?? null,
      sentBefore: sent.length,
      lastRejectedAt: lastRejected || null,
      priceMoving,
      now,
    });
    if ("skip" in offer) {
      skipped.push(`${l.item_id}: ${offer.skip}`);
      continue;
    }
    // A trigger that brought the offer forward tonight (a new watcher: src/triggers.ts) leads the reason.
    if (step?.trigger) offer.why = `${step.trigger}. ${offer.why}`;
    const payload = { itemTitle: l.title, percent: offer.percent, price: l.price, offerPrice: offer.offerPrice, watchers: l.watch_count ?? 0, message: WATCHER_MESSAGE, durationDays: WATCHER_OFFER.durationDays };
    const watching = l.watch_count ?? 0;
    const brief: Brief = {
      ...emptyBrief(),
      change: changeFor("offer_to_watchers", payload),
      why: [
        ...(step?.trigger ? [step.trigger] : []),
        watching > 0 ? `${watching} watching but no sale after ${listedDays} days` : `Nobody watching after ${listedDays} days, but eBay counts someone as interested`,
        ...(sent.length ? [`Offered ${sent.length === 1 ? "once" : `${sent.length} times`} before`] : []),
      ],
      details: offer.why,
    };
    await proposeAndNotify(
      env,
      { kind: "offer_to_watchers", itemId: l.item_id, payload, reason: offer.why, brief },
      `Offer interested buyers ${offer.percent}% off: ${l.title}`,
      briefText(brief, [`Open for ${WATCHER_OFFER.durationDays} days.`]),
    );
    proposed++;
  }
  if (notLive.length) skipped.push(`${notLive.join(", ")}: not in tonight's live listings`);
  return `${eligible.size} eligible on eBay (${[...eligible].join(", ") || "none"}), ${proposed} proposed${skipped.length ? `; skipped ${skipped.join("; ").slice(0, 400)}` : ""}`;
}
