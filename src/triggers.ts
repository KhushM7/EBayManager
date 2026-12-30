import type { Env } from "./env";
import { cachedSold, isJunk, itemNumber, providerEnabled, type Provider, type SoldSale } from "./solddata";

// Event triggers (docs/selling-system.md, "Event triggers"): something changed since yesterday that is worth acting
// on tonight instead of waiting out the sales ladder's week. Each is found from data the nightly already keeps (the
// snapshots, the traffic figures, the sold-data cache), costs nothing to find, and only brings a step forward: eBay's
// rules and the app's own guards (offer eligibility and rejection cooldowns, floors, recent-change holds, the
// engine's confidence) still decide whether anything is suggested.
// - new_watcher: more people watching than in yesterday's snapshot: the offer step comes forward;
// - traffic: views or search impressions doubled or halved week on week, on enough volume to mean something:
//   Claude looks at the listing tonight;
// - new_comps: the sold-data cache for the listing's search was refreshed after its last price check and holds
//   sales newer than any that check saw: the engine prices it again tonight.

const DAY = 86_400_000;

export type TriggerKind = "new_watcher" | "traffic" | "new_comps";

export interface Trigger {
  kind: TriggerKind;
  /** Plain words, shown in the suggestion it leads to and in the daily summary. */
  why: string;
}

/** Week-on-week traffic change that counts: double or half, with at least this many in the busier week. */
export const TRAFFIC_TRIGGER = { up: 2, down: 0.5, minViews: 10, minImpressions: 200 } as const;

/** What a listing's figures were before tonight. null: no record from then. */
export interface ListingBefore {
  /** Watchers in the last snapshot taken at least 12 hours before tonight's. */
  watchersYesterday: number | null;
  /** The 7-day views and impressions recorded about a week ago (5 to 9 days back). */
  viewsPrev7d: number | null;
  impressionsPrev7d: number | null;
}

/** "1 new watcher since yesterday (2 → 3)", or null. Pure. */
export function watcherTrigger(now: number, yesterday: number | null): string | null {
  if (yesterday == null || now <= yesterday) return null;
  const n = now - yesterday;
  return `${n} new watcher${n === 1 ? "" : "s"} since yesterday (${yesterday} → ${now})`;
}

function change(label: string, cur: number | null, prev: number | null, min: number): string | null {
  if (cur == null || prev == null || Math.max(cur, prev) < min) return null;
  if (cur >= prev * TRAFFIC_TRIGGER.up && cur > prev) return `${label} up from ${prev} to ${cur} week on week`;
  if (cur <= prev * TRAFFIC_TRIGGER.down && cur < prev) return `${label} down from ${prev} to ${cur} week on week`;
  return null;
}

/** Views or impressions doubled or halved week on week, on enough volume (1 → 2 views doesn't count). Pure. */
export function trafficTrigger(cur: { views: number | null; impressions: number | null }, prev: { views: number | null; impressions: number | null }): string | null {
  const parts = [change("Views", cur.views, prev.views, TRAFFIC_TRIGGER.minViews), change("Search impressions", cur.impressions, prev.impressions, TRAFFIC_TRIGGER.minImpressions)].filter(Boolean);
  return parts.length ? parts.join("; ") : null;
}

/** The bit of a stored price check this needs: its time, and per search the newest sale it saw. */
interface CheckSeen {
  at: number;
  components: { query: string; evidence?: { sold?: { date: string | null; url: string | null }[] } }[];
}

/**
 * Sales in a cached search newer than any the last price check saw: dated after its newest sale (or, if it saw
 * none, after the 30 days before it), not junk, not the seller's own item, each eBay sale once. Pure.
 */
export function newSales(check: CheckSeen, query: string, cached: SoldSale[], own: { itemId: string; title: string }): SoldSale[] {
  const comp = check.components.find((c) => c.query === query);
  const seen = (comp?.evidence?.sold ?? []).map((s) => s.date?.slice(0, 10)).filter((d): d is string => Boolean(d)).sort();
  const after = seen.at(-1) ?? new Date(check.at - 30 * DAY).toISOString().slice(0, 10);
  const out = new Map<string, SoldSale>();
  for (const s of cached) {
    const date = s.dateSold?.slice(0, 10);
    if (!date || date <= after) continue;
    if (isJunk(s.title, own.title)) continue;
    const id = itemNumber(s.url);
    if (id === own.itemId) continue;
    out.set(id ?? `${s.title}|${date}|${s.price}`, s);
  }
  return [...out.values()];
}

/** The listing's figures from before tonight: yesterday's watchers and last week's traffic. */
export async function listingBefore(env: Env, itemId: string, at: number): Promise<ListingBefore> {
  const h = await env.store.listings.history(itemId, at - 10 * DAY);
  const yesterday = h.snapshots.filter((s) => s.taken_at <= at - 12 * 3_600_000 && s.taken_at >= at - 3 * DAY).at(-1);
  const week = h.traffic.filter((t) => t.taken_at >= at - 9 * DAY && t.taken_at <= at - 5 * DAY);
  // The one nearest a week ago.
  const prev = week.sort((a, b) => Math.abs(at - 7 * DAY - a.taken_at) - Math.abs(at - 7 * DAY - b.taken_at))[0];
  return { watchersYesterday: yesterday?.watch_count ?? null, viewsPrev7d: prev?.views_7d ?? null, impressionsPrev7d: prev?.impressions_7d ?? null };
}

/** New sales of similar items since the listing's last price check, from the cache only (no search is made). */
async function compsTrigger(env: Env, itemId: string, title: string): Promise<string | null> {
  const d = await env.store.pricing.latestDecision(itemId);
  if (!d) return null;
  let check: CheckSeen;
  try {
    check = JSON.parse(d.result);
  } catch {
    return null;
  }
  if (!Array.isArray(check?.components)) return null;
  const found = new Map<string, SoldSale>();
  for (const c of check.components) {
    for (const p of ["compsapi", "trawl"] as Provider[]) {
      if (!providerEnabled(env, p)) continue;
      // The engine's own search (src/pricing/engine.ts, gatherSold): 730 days, CompsAPI at most 365.
      const hit = await cachedSold(env, p, { words: c.query, days: p === "compsapi" ? 365 : 730 });
      if (!hit || hit.fetchedAt <= d.at) continue;
      for (const s of newSales({ ...check, at: d.at }, c.query, hit.sales, { itemId, title })) found.set(itemNumber(s.url) ?? `${s.title}|${s.dateSold}`, s);
    }
  }
  if (!found.size) return null;
  const when = new Date(d.at).toISOString().slice(0, 10);
  return `${found.size} new sale${found.size === 1 ? "" : "s"} of similar items since the last price check (${when})`;
}

export interface TriggerScan {
  triggers: Map<string, Trigger[]>;
  before: Map<string, ListingBefore>;
}

/** Tonight's triggers for every live listing, and the figures they were measured against (the summary reuses them). */
export async function findTriggers(env: Env, at: number): Promise<TriggerScan> {
  const triggers = new Map<string, Trigger[]>();
  const before = new Map<string, ListingBefore>();
  for (const l of await env.store.listings.latestSet()) {
    const b = await listingBefore(env, l.item_id, at);
    before.set(l.item_id, b);
    const found: Trigger[] = [];
    const w = watcherTrigger(l.watch_count ?? 0, b.watchersYesterday);
    if (w) found.push({ kind: "new_watcher", why: w });
    const t = trafficTrigger({ views: l.views_7d, impressions: l.impressions_7d }, { views: b.viewsPrev7d, impressions: b.impressionsPrev7d });
    if (t) found.push({ kind: "traffic", why: t });
    const c = await compsTrigger(env, l.item_id, l.title).catch(() => null);
    if (c) found.push({ kind: "new_comps", why: c });
    if (found.length) triggers.set(l.item_id, found);
  }
  return { triggers, before };
}

/** One kind of trigger for a listing, if it fired tonight. */
export const triggerOf = (t: Map<string, Trigger[]> | undefined, itemId: string, kind: TriggerKind) => t?.get(itemId)?.find((x) => x.kind === kind);

/** A line for the nightly's record. */
export function triggerSummary(t: Map<string, Trigger[]>): string {
  if (!t.size) return "none";
  return [...t].map(([id, ts]) => `${id}: ${ts.map((x) => x.kind).join(", ")}`).join("; ").slice(0, 600);
}
