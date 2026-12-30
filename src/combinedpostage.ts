import type { Env } from "./env";
import { getCombinedShippingRules, type CombinedPostageRules, type FlatPostageRule } from "./ebay/sell";
import { getItem } from "./ebay/trading";
import { attachTodo, COMBINED_BY_HAND, COMBINED_POSTAGE_KEY, combinedWords, listingRuleId, type CombinedPostageState, type CombinedRuleType } from "./ebay/write";
import { log } from "./log";
import { postageOf } from "./pricing/engine";
import { proposeAndNotify } from "./proposals";
import { r2 } from "./util";

// Combined postage (docs/pricing-engine.md, "Bundles"). Without a combined postage rule a buyer who takes two of
// the seller's items pays postage twice, which undoes a bundle discount. eBay applies a rule at checkout by itself
// once it is set up and put on the listings. Nightly this reads the account's rules (read only) and each live
// listing's postage, and when there is no rule or a poor one, files one `combined_postage` proposal for the owner to
// approve. Approved, the write gate (src/ebay/write.ts) sets only the account's rule. Listings are never changed:
// most are on Simple Delivery, which eBay's API reports as flat Royal Mail postage, so writing a listing's postage
// back would undo it. The owner puts the rule on listings in Seller Hub, from an Inbox to-do.

const DAY = 86_400_000;
/** Postage at or under this is a letter or small parcel: extra small items fit in the same parcel. */
export const SMALL_POSTAGE = 4;
/** The most a recommended rule adds for each extra item. */
const MAX_EXTRA = 2.5;
/** A rule within this of the recommended extra per item is good enough. */
const SLACK = 0.5;
/** After a proposal is approved or rejected, the next waits this long. */
const HOLD_DAYS = 30;

export interface PostedListing {
  itemId: string;
  title: string;
  /** The postage a buyer pays for it alone; null when it isn't flat-rate postage the app can read. */
  postage: number | null;
  /** The combined postage rule on it as eBay reports it, or null. */
  ruleId: string | null;
}

export interface Recommendation {
  /** Pounds added for each extra item. */
  extra: number;
  median: number;
  posted: number;
  small: number;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * What each extra item should add, from the shop's own postage. Most of it small (a letter or small parcel):
 * nothing, as extra small items go in the same parcel. Bigger items: a quarter of the typical postage, to the
 * 50p, at most £2.50. Null with fewer than two posted listings: nothing to combine.
 */
export function recommend(postages: number[]): Recommendation | null {
  const costs = postages.filter((c) => c > 0);
  if (costs.length < 2) return null;
  const mid = r2(median(costs));
  const small = costs.filter((c) => c <= SMALL_POSTAGE + 0.005).length;
  const extra = mid <= SMALL_POSTAGE + 0.005 ? 0 : Math.min(MAX_EXTRA, Math.ceil(mid * 0.25 * 2) / 2);
  return { extra, median: mid, posted: costs.length, small };
}

/** What a rule makes each extra item cost when the postage is the shop's typical one. Null for weight-based rules. */
export function extraUnder(type: string | null, r: FlatPostageRule, postage: number): number | null {
  if (type === "EACH_ADDITIONAL_AMOUNT") return r.eachAdditional;
  if (type === "EACH_ADDITIONAL_AMOUNT_OFF") return r.amountOff == null ? null : r2(Math.max(0, postage - r.amountOff));
  if (type === "EACH_ADDITIONAL_PERCENT_OFF") return r.percentOff == null ? null : r2(postage * (1 - r.percentOff / 100));
  return null;
}

export type Plan =
  | { action: "create" | "update"; ruleId: string | null; ruleType: CombinedRuleType; value: number; why: string }
  | { action: "keep"; ruleId: string; why: string }
  | { action: "none"; why: string };

/**
 * The rule to have. All of an account's flat rules share one type on eBay, so a poor rule is changed in its own
 * type to the same effect rather than replaced.
 */
export function plan(rules: CombinedPostageRules, rec: Recommendation): Plan {
  const extra = `each extra item ${rec.extra > 0 ? `adds £${rec.extra.toFixed(2)}` : "posts free"}`;
  const basis = `${rec.small} of ${rec.posted} posted listings cost £${SMALL_POSTAGE.toFixed(2)} or less to post (typical £${rec.median.toFixed(2)})`;
  if (!rules.flat.length) return { action: "create", ruleId: null, ruleType: "EACH_ADDITIONAL_AMOUNT", value: rec.extra, why: `There's no combined postage rule, so a buyer of two items pays postage twice. ${basis}, so ${extra}.` };
  const scored = rules.flat.map((r) => ({ r, extra: extraUnder(rules.flatType, r, rec.median) })).filter((x) => x.extra != null) as { r: FlatPostageRule; extra: number }[];
  if (!scored.length) return { action: "none", why: `The account's combined postage rules are ${rules.flatType ?? "of an unknown type"}, which the app doesn't change.` };
  const best = scored.sort((a, b) => a.extra - b.extra)[0];
  if (best.extra <= rec.extra + SLACK) return { action: "keep", ruleId: best.r.id, why: `The rule "${best.r.name ?? best.r.id}" makes each extra item £${best.extra.toFixed(2)}.` };
  const type = rules.flatType as CombinedRuleType;
  const value =
    type === "EACH_ADDITIONAL_AMOUNT" ? rec.extra : type === "EACH_ADDITIONAL_AMOUNT_OFF" ? r2(Math.max(0, rec.median - rec.extra)) : Math.min(100, Math.max(0, Math.round((1 - rec.extra / rec.median) * 100)));
  return { action: "update", ruleId: best.r.id, ruleType: type, value, why: `The rule "${best.r.name ?? best.r.id}" still charges £${best.extra.toFixed(2)} for each extra item at the typical postage. ${basis}, so ${extra}.` };
}

const words = (x: { ruleType: string; value: number }) =>
  x.ruleType === "EACH_ADDITIONAL_AMOUNT" ? (x.value > 0 ? `each extra item +£${x.value.toFixed(2)}` : "each extra item posts free") : x.ruleType === "EACH_ADDITIONAL_AMOUNT_OFF" ? `£${x.value.toFixed(2)} off each extra item` : `${x.value}% off each extra item`;

/** A live listing's postage and rule, from eBay's GetItem. A Simple Delivery listing reports flat Royal Mail here. */
export function postedFrom(item: any): PostedListing {
  const p = postageOf(item);
  return { itemId: String(item?.ItemID ?? ""), title: String(item?.Title ?? ""), postage: p.kind === "flat" ? p.cost : null, ruleId: listingRuleId(item) };
}

/**
 * Nightly: reads the rules and each live listing's postage (reads only). With no rule or a poor one it files one
 * proposal to make or change the account's rule; nothing else is ever proposed, and no listing is ever changed. A
 * good rule that listings don't show keeps one Inbox to-do (dismissed, it stays so until the rule changes), as
 * eBay's reading of a listing's rule can't be relied on. Nothing is filed while a proposal waits, or for 30 days
 * after one was approved or rejected.
 */
export async function reviewCombinedPostage(env: Env, now = Date.now(), deps: { rules?: (env: Env) => Promise<CombinedPostageRules>; read?: (env: Env, id: string) => Promise<any> } = {}): Promise<string> {
  const live = await env.store.listings.latestSet();
  if (!live.length) return "skipped: no listings read";
  let rules: CombinedPostageRules;
  try {
    rules = await (deps.rules ?? getCombinedShippingRules)(env);
  } catch (e) {
    await log(env, "warn", "postage.combined_rules_unread", { job: "nightly", err: e });
    return `skipped: eBay's combined postage rules couldn't be read (${e instanceof Error ? e.message.slice(0, 120) : String(e)})`;
  }
  const read = deps.read ?? getItem;
  const listings: PostedListing[] = [];
  for (const l of live.slice(0, 150)) {
    try {
      listings.push(postedFrom(await read(env, l.item_id)));
    } catch (e) {
      await log(env, "warn", "postage.combined_item_unread", { job: "nightly", itemId: l.item_id, err: e });
    }
  }
  const posted = listings.filter((l) => l.postage != null && l.postage > 0);
  const rec = recommend(posted.map((l) => l.postage!));
  if (!rec) return `nothing to combine: ${posted.length} posted ${posted.length === 1 ? "listing" : "listings"}`;
  const p = plan(rules, rec);
  if (p.action === "none") return p.why;

  if (p.action === "keep") {
    const kept = rules.flat.find((r) => r.id === p.ruleId)!;
    const type = rules.flatType as CombinedRuleType;
    const value = (type === "EACH_ADDITIONAL_AMOUNT" ? kept.eachAdditional : type === "EACH_ADDITIONAL_AMOUNT_OFF" ? kept.amountOff : kept.percentOff) ?? 0;
    const state = await env.store.kv.getJson<CombinedPostageState>(COMBINED_POSTAGE_KEY);
    if (state?.ruleId !== p.ruleId) await env.store.kv.setJson(COMBINED_POSTAGE_KEY, { ruleId: p.ruleId, ruleType: type, value, at: now } satisfies CombinedPostageState);
    const missing = posted.filter((l) => l.ruleId !== p.ruleId);
    const todo = attachTodo(combinedWords({ ruleType: type, value }), missing);
    await env.store.todos.sync("postage", { codes: [COMBINED_BY_HAND] }, todo ? [todo] : [], now);
    return `rule ${p.ruleId} is fine${missing.length ? `; ${missing.length} listings don't show it (to-do)` : ""}`;
  }

  const mine = await env.store.proposals.listWhere([{ f: "kind", op: "=", v: "combined_postage" }]);
  if (mine.some((x) => x.status === "pending")) return "a combined postage label is already waiting";
  if (mine.some((x) => x.status !== "expired" && now - (x.decided_at ?? x.created_at) < HOLD_DAYS * DAY)) return `held: a combined postage label was decided in the last ${HOLD_DAYS} days`;

  const itemIds = posted.slice(0, 100).map((l) => l.itemId);
  const payload = { action: p.action, ruleId: p.ruleId, ruleType: p.ruleType, value: p.value, duration: rules.duration, itemIds, medianPostage: rec.median };
  const reason = [
    p.why,
    "Approving it sets only the shop's rule on eBay; no listing is changed. An Inbox to-do then lists the listings to put it on in Seller Hub (Simple Delivery listings may not offer it).",
  ].join(" ");
  const title = `Combined postage: ${words(p)}`;
  await proposeAndNotify(env, { kind: "combined_postage", payload, reason }, title, reason);
  return `proposed: ${title}`;
}
