import type { Env } from "./env";
import type { LadderStep } from "./ladder";
import { orderLines } from "./store";
import { listingBefore, type ListingBefore, type Trigger, type TriggerScan } from "./triggers";
import { WATCHER_OFFER } from "./rules";

// The daily summary (docs/app.md, "Today"): built at the end of each nightly run from figures the run already has,
// with no Claude call and nothing to approve. Per live listing: views and search impressions against the week
// before, watchers against yesterday, offers and sales since the last summary, and what the sales ladder does next,
// in plain words. Plus one line for the shop. One document per night (env.store.summaries); the app shows the
// latest as the Today card at the top of the Inbox. A morning notification is optional, off by default.

const DAY = 86_400_000;

/** The setting that turns the morning summary notification on ("1"). Off when missing. */
export const SUMMARY_PUSH_KEY = "summary_push";

/** One listing's figures for the day. */
export interface ListingDay {
  itemId: string;
  title: string;
  price: number;
  watchers: number;
  views: number | null;
  impressions: number | null;
  before: ListingBefore;
  offers: number;
  sales: number;
  status: string;
  triggers: Trigger[];
  /** Labels filed for it tonight, in words ("price change"). */
  suggested: string[];
}

export interface SummaryListing {
  itemId: string;
  title: string;
  /** The collapsed line: the figures that moved. */
  headline: string;
  /** What happens next, in plain words. */
  status: string;
  /** The expanded bullets. */
  points: string[];
  /** Something brought a step forward tonight. */
  triggered: boolean;
}

export interface DailySummary {
  /** The night's date in UK time, YYYY-MM-DD. */
  day: string;
  at: number;
  /** Offers and sales are counted from here (the previous summary, or a day before). */
  since: number;
  /** The one-line shop total. */
  total: string;
  listings: SummaryListing[];
}

const TZ = "Europe/London";
export const ukDay = (at: number) => new Date(at).toLocaleDateString("en-CA", { timeZone: TZ });

/** A day in plain words: "today", "yesterday", "3 days ago", "Fri" within the coming week, else "Fri 8 Jan". */
export function dayName(at: number, now: number): string {
  const days = Math.round((Date.parse(ukDay(at)) - Date.parse(ukDay(now))) / DAY);
  if (days === 0) return "today";
  if (days === -1) return "yesterday";
  if (days < 0) return `${-days} days ago`;
  if (days < 7) return new Date(at).toLocaleDateString("en-GB", { weekday: "short", timeZone: TZ });
  return new Date(at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: TZ });
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const pct = (cur: number, prev: number) => (prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null);
const signed = (n: number) => (n > 0 ? `+${n}` : `${n}`);

const WAITING_ON: Record<string, string> = {
  revise: "listing edit suggested",
  price: "price change suggested",
  offer_to_watchers: "offer to watchers suggested",
  promote: "ad suggested",
};

/**
 * The sales ladder's next step in plain words: "Tonight's step: price check", "Waiting: offer sent to watchers, ends Thu;
 * next step Sat", "Nothing needed now; next price check Fri". Pure.
 */
export function statusWords(step: LadderStep | undefined, ctx: { now: number; nextCheckAt: number | null; offerEndsAt?: number | null }): string {
  const next = ctx.nextCheckAt == null ? "price check tonight" : ctx.nextCheckAt <= ctx.now ? "price check due" : `next price check ${dayName(ctx.nextCheckAt, ctx.now)}`;
  if (!step) return next[0].toUpperCase() + next.slice(1);
  switch (step.rung) {
    case "price":
      return "Tonight's step: price check";
    case "offer":
      return "Tonight's step: offer to interested buyers";
    case "listing":
      return "Tonight's step: title and item specifics";
    case "promote":
      return "Tonight's step: promotion";
    case "wait": {
      const w = step.waitingOn;
      if (!w) return `Waiting: ${step.why.replace(/[.:].*$/, "").toLowerCase()}`;
      const what =
        w.kind === "offer_to_watchers" && ctx.offerEndsAt != null
          ? ctx.offerEndsAt > ctx.now
            ? `offer sent to watchers, ends ${dayName(ctx.offerEndsAt, ctx.now)}`
            : "offer sent to watchers"
          : `${WAITING_ON[w.kind] ?? "change suggested"} ${dayName(w.at, ctx.now)}`;
      return `Waiting: ${what}; next step ${dayName(w.until, ctx.now)}`;
    }
    default:
      return step.why.startsWith("Listed under a week") ? `New listing; ${next}` : `Nothing needed now; ${next}`;
  }
}

/** The collapsed line and the bullets for one listing. Pure. */
export function describeListing(d: ListingDay): SummaryListing {
  const head: string[] = [];
  const points: string[] = [];
  const b = d.before;
  if (d.views != null) {
    const p = b.viewsPrev7d != null ? pct(d.views, b.viewsPrev7d) : null;
    head.push(`${plural(d.views, "view")}${p ? ` (${signed(p)}%)` : ""}`);
    const imp = d.impressions != null ? `, ${d.impressions} in search` : "";
    const was = b.viewsPrev7d != null ? ` (week before: ${b.viewsPrev7d}${b.impressionsPrev7d != null && d.impressions != null ? ` and ${b.impressionsPrev7d}` : ""})` : "";
    points.push(`${plural(d.views, "view")}${imp} this week${was}`);
  } else points.push("No traffic figures from eBay tonight");
  const dw = b.watchersYesterday != null ? d.watchers - b.watchersYesterday : 0;
  head.push(`${d.watchers} watching${dw ? ` (${signed(dw)})` : ""}`);
  points.push(d.watchers ? `${d.watchers} watching${b.watchersYesterday == null ? "" : dw ? ` (${signed(dw)} since yesterday)` : " (same as yesterday)"}` : b.watchersYesterday ? `Nobody watching (${b.watchersYesterday} yesterday)` : "Nobody watching");
  if (d.offers) (head.push(plural(d.offers, "offer")), points.push(`${plural(d.offers, "offer")} received`));
  if (d.sales) (head.push(`sold ${d.sales}`), points.push(`Sold ${d.sales}`));
  for (const t of d.triggers) points.push(`Brought forward: ${t.why}`);
  if (d.suggested.length) points.push(`Suggested tonight: ${d.suggested.join(", ")}`);
  points.push(d.status);
  return { itemId: d.itemId, title: d.title, headline: head.join(" · "), status: d.status, points, triggered: d.triggers.length > 0 };
}

/** The one line for the shop: listings, views against the week before, watchers against yesterday, offers, sales. Pure. */
export function shopTotal(days: ListingDay[], sales: number): string {
  const parts = [plural(days.length, "listing")];
  const withViews = days.filter((d) => d.views != null);
  if (withViews.length) {
    const cur = withViews.reduce((n, d) => n + d.views!, 0);
    const both = withViews.filter((d) => d.before.viewsPrev7d != null);
    const p = both.length ? pct(both.reduce((n, d) => n + d.views!, 0), both.reduce((n, d) => n + d.before.viewsPrev7d!, 0)) : null;
    parts.push(`${plural(cur, "view")} this week${p ? ` (${signed(p)}%)` : ""}`);
  }
  const w = days.reduce((n, d) => n + d.watchers, 0);
  const known = days.filter((d) => d.before.watchersYesterday != null);
  const dw = known.reduce((n, d) => n + d.watchers - d.before.watchersYesterday!, 0);
  parts.push(`${w} watching${dw ? ` (${signed(dw)})` : ""}`);
  const offers = days.reduce((n, d) => n + d.offers, 0);
  parts.push(offers ? plural(offers, "offer") : "no offers");
  parts.push(sales ? `${sales} sold` : "no sales");
  return parts.join(" · ");
}

/** The summary from a night's figures. Pure. Listings that moved or have something happening come first. */
export function summarise(at: number, since: number, days: ListingDay[], sales: number): DailySummary {
  const moved = (d: ListingDay) => d.triggers.length * 4 + d.suggested.length * 3 + (d.offers + d.sales) * 2 + (d.before.watchersYesterday != null && d.watchers !== d.before.watchersYesterday ? 1 : 0);
  return {
    day: ukDay(at),
    at,
    since,
    total: shopTotal(days, sales),
    listings: [...days].sort((a, b) => moved(b) - moved(a)).map(describeListing),
  };
}

const KIND_WORDS: Record<string, string> = {
  price: "price change",
  revise: "listing edit",
  offer_to_watchers: "offer to watchers",
  promote: "ad",
};

/** Gathers tonight's figures and builds the summary. Reads the store only. */
export async function buildDailySummary(env: Env, at: number, o: { ladder?: Map<string, LadderStep>; scan?: TriggerScan | null } = {}): Promise<DailySummary> {
  const today = ukDay(at);
  const prev = (await env.store.summaries.recent<DailySummary>(2)).find((s) => s.day !== today && s.at < at);
  const since = prev && at - prev.at < 3 * DAY ? prev.at : at - DAY;
  const live = await env.store.listings.latestSet();
  const offers = (await env.store.messages.offers()).filter((x) => (x.first_seen ?? x.seen_at ?? 0) >= since);
  const lines = orderLines(await env.store.orders.since(since));
  const decisions = new Map((await env.store.pricing.latestDecisions()).map((d) => [d.item_id, d.at]));
  const sent = await env.store.proposals.listWhere([
    { f: "kind", op: "=", v: "offer_to_watchers" },
    { f: "status", op: "=", v: "applied" },
  ]);
  const tonight = await env.store.proposals.listWhere([{ f: "created_at", op: ">=", v: at }]);
  const days: ListingDay[] = [];
  for (const l of live) {
    const before = o.scan?.before.get(l.item_id) ?? (await listingBefore(env, l.item_id, at));
    const lastCheck = decisions.get(l.item_id);
    const lastSent = Math.max(0, ...sent.filter((p) => p.item_id === l.item_id).map((p) => p.decided_at ?? 0));
    days.push({
      itemId: l.item_id,
      title: l.title,
      price: l.price,
      watchers: l.watch_count ?? 0,
      views: l.views_7d,
      impressions: l.impressions_7d,
      before,
      offers: offers.filter((x) => x.item_id === l.item_id).length,
      sales: lines.filter((x) => x.item_id === l.item_id).reduce((n, x) => n + (x.quantity ?? 1), 0),
      status: statusWords(o.ladder?.get(l.item_id), {
        now: at,
        nextCheckAt: lastCheck != null ? lastCheck + 6 * DAY : null,
        offerEndsAt: lastSent ? lastSent + WATCHER_OFFER.durationDays * DAY : null,
      }),
      triggers: o.scan?.triggers.get(l.item_id) ?? [],
      suggested: [...new Set(tonight.filter((p) => p.item_id === l.item_id).map((p) => KIND_WORDS[p.kind] ?? p.kind.replace(/_/g, " ")))],
    });
  }
  return summarise(at, since, days, lines.reduce((n, x) => n + (x.quantity ?? 1), 0));
}
