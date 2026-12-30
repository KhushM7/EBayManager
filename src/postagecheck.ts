import type { Env } from "./env";
import { getActiveListings, getItem, type ActiveListing } from "./ebay/trading";
import { log, swallow } from "./log";
import { simpleDeliveryTodo } from "./newlisting";
import { push } from "./notify";
import { postageOf } from "./pricing/engine";
import type { DraftRow, MeasuredParcel, PostageCheckRow, TodoInput } from "./store";
import { list, num } from "./util";

// The postage-size check (docs/listing-assistant.md, "Postage size check"). A manager sometimes
// forgot to change a new listing's postage size, and the Clipology sale went out as a letter when it was a small
// parcel, so the difference came out of the owner's pocket. This check compares each live listing's postage size on eBay
// with the size of the packed item, often, and keeps a to-do in the Inbox until eBay shows a size that fits, or a
// person confirms the packed size. It never changes eBay.
//
// The item's size, best first: the packed size a person confirmed in the Inbox; the packed parcel from Add
// Listing (Claude's estimate or the measurements typed there); the item's own size from its item specifics on
// eBay and its published specs (no packaging, so only a lower bound). No Claude call and no web search here.
//
// The listing's size, from the GetItem reply the check already reads: eBay's package type
// (ShippingPackageDetails.ShippingPackage, such as Letter or LargeEnvelope), else a size in a postage service's
// code (such as "LargeLetter"), else the parcel weight and measurements declared on the listing. A listing with
// none of those (a flat Royal Mail charge, as Add Listing publishes) has no size the app can read: a person
// confirms it instead, and that confirmation lasts until the listing's postage settings change.

/** Royal Mail's sizes, smallest first; "courier" is bigger than a medium parcel. */
export type Tier = "letter" | "large_letter" | "small_parcel" | "medium_parcel" | "courier";

export interface TierLimit {
  tier: Exclude<Tier, "courier">;
  name: string;
  maxCm: [number, number, number];
  maxKg: number;
}

/**
 * Royal Mail's UK limits. Large letter is Royal Mail's own (35.3 x 25 x 2.5 cm, 750 g), stricter on weight than
 * eBay's Simple Delivery "large letter up to 1 kg" (src/postage.ts): a too-small size is what costs money, so the
 * check errs that way. Small and medium parcel match src/postage.ts.
 */
export const TIER_LIMITS: TierLimit[] = [
  { tier: "letter", name: "Letter", maxCm: [24, 16.5, 0.5], maxKg: 0.1 },
  { tier: "large_letter", name: "Large letter", maxCm: [35.3, 25, 2.5], maxKg: 0.75 },
  { tier: "small_parcel", name: "Small parcel", maxCm: [45, 35, 16], maxKg: 2 },
  { tier: "medium_parcel", name: "Medium parcel", maxCm: [61, 46, 46], maxKg: 20 },
];
export const TIERS: Tier[] = ["letter", "large_letter", "small_parcel", "medium_parcel", "courier"];
export const tierRank = (t: Tier) => TIERS.indexOf(t);
export const isTier = (v: unknown): v is Tier => typeof v === "string" && (TIERS as string[]).includes(v);

const kgText = (kg: number) => (kg < 1 ? `${Math.round(kg * 1000)} g` : `${kg} kg`);
/** "Large letter" */
export const tierName = (t: Tier) => TIER_LIMITS.find((x) => x.tier === t)?.name ?? "A courier (bigger than a medium parcel)";
/** "Large letter (up to 35.3 x 25 x 2.5 cm, 750 g)" */
export function tierWithLimits(t: Tier): string {
  const z = TIER_LIMITS.find((x) => x.tier === t);
  return z ? `${z.name} (up to ${z.maxCm.join(" x ")} cm, ${kgText(z.maxKg)})` : "a courier (bigger than a medium parcel or over 20 kg)";
}

/** What's known of an item's size: any of its sides (cm) and its weight (kg). */
export interface SizeFacts {
  sides: number[];
  kg: number | null;
}

/**
 * The smallest size the facts allow. With only some figures known it's a lower bound: each known side, longest
 * first, must fit the size's longest sides, and a known weight its weight limit.
 */
export function neededTier(f: SizeFacts): Tier {
  const sides = f.sides.filter((x) => x > 0).sort((a, b) => b - a).slice(0, 3);
  for (const z of TIER_LIMITS) {
    const max = [...z.maxCm].sort((a, b) => b - a);
    if (sides.every((x, i) => x <= max[i]) && (f.kg == null || f.kg <= z.maxKg)) return z.tier;
  }
  return "courier";
}

const parcelFacts = (p: MeasuredParcel): SizeFacts => ({ sides: [p.lengthCm, p.widthCm, p.heightCm], kg: p.weightKg });
const parcelText = (p: MeasuredParcel) => `${p.lengthCm} x ${p.widthCm} x ${p.heightCm} cm, ${kgText(p.weightKg)}`;

// ---------------------------------------------------------------- the item's size from its specifics

const LENGTH_UNITS: [RegExp, number][] = [
  [/^mm$|^millimet/, 0.1],
  [/^cm$|^centimet/, 1],
  [/^m$|^met(re|er)s?$/, 100],
  [/^(in|inch|inches|")$/, 2.54],
];
const WEIGHT_UNITS: [RegExp, number][] = [
  [/^(g|gr|gram|grams|grammes?)$/, 0.001],
  [/^(kg|kgs|kilo|kilos|kilograms?)$/, 1],
  [/^(lb|lbs|pounds?)$/, 0.4536],
  [/^(oz|ounces?)$/, 0.02835],
];
const unitOf = (u: string, table: [RegExp, number][]) => table.find(([re]) => re.test(u.toLowerCase().trim()))?.[1] ?? null;

/** Every length in a value, in cm ("45 cm", "30 x 20 x 5 cm", "450mm"). Numbers without a unit take the value's last unit. */
export function lengthsCm(value: string): number[] {
  const parts = [...value.replace(/,/g, ".").matchAll(/(\d+(?:\.\d+)?)\s*(mm|cm|m|in|inch|inches|"|millimet\w*|centimet\w*|met(?:re|er)s?)?/gi)];
  const last = [...parts].reverse().find((p) => p[2])?.[2];
  const k = last ? unitOf(last, LENGTH_UNITS) : null;
  if (k == null) return [];
  return parts.map((p) => Number(p[1]) * (p[2] ? (unitOf(p[2], LENGTH_UNITS) ?? k) : k)).filter((x) => x > 0 && x < 1000);
}

/** A weight in kg ("300 g", "1.2 kg", "2 lb"), or null. */
export function weightKgOf(value: string): number | null {
  const m = value.replace(/,/g, ".").match(/(\d+(?:\.\d+)?)\s*([a-z]+)/i);
  const k = m ? unitOf(m[2], WEIGHT_UNITS) : null;
  const kg = m && k != null ? Number(m[1]) * k : NaN;
  return kg > 0 && kg < 500 ? Math.round(kg * 1000) / 1000 : null;
}

const WEIGHT_NAME = /^(item |product |net |unit |package |packaged |shipping |gross )*weight$/i;
const SIDE_NAME = /^(item |product |package |packaged |overall )*(length|width|height|depth|thickness)$/i;
const DIMS_NAME = /^(item |product |package |packaged |overall )*(dimensions?|size \(l ?x ?w ?x ?h\))$/i;

/** The item's own size from name/value pairs (item specifics, published specs). Bare item: no packaging. */
export function sizeFromSpecifics(pairs: { name: string; value: string }[]): SizeFacts {
  const sides = new Map<string, number>();
  let dims: number[] = [];
  let kg: number | null = null;
  for (const { name, value } of pairs) {
    const n = name.trim();
    if (WEIGHT_NAME.test(n)) kg = Math.max(kg ?? 0, weightKgOf(value) ?? 0) || kg;
    else if (SIDE_NAME.test(n)) {
      const [cm] = lengthsCm(value);
      const word = n.toLowerCase().match(/length|width|height|depth|thickness/)![0];
      const which = word === "depth" || word === "thickness" ? "height" : word;
      if (cm) sides.set(which, Math.max(sides.get(which) ?? 0, cm));
    } else if (DIMS_NAME.test(n)) {
      const cms = lengthsCm(value);
      if (cms.length >= 2) dims = cms.slice(0, 3);
    }
  }
  return { sides: sides.size >= dims.length ? [...sides.values()] : dims, kg };
}

// ---------------------------------------------------------------- the listing's size on eBay

/** eBay's package types (ShippingPackageCodeType) as Royal Mail's sizes; unlisted types tell nothing. */
const PACKAGE_TIER: Record<string, Tier> = {
  Letter: "letter",
  LargeEnvelope: "large_letter",
  PackageThickEnvelope: "small_parcel",
  ParcelOrPaddedEnvelope: "small_parcel",
  PaddedBags: "small_parcel",
  ToughBags: "small_parcel",
  MailingBoxes: "medium_parcel",
  LargePackage: "medium_parcel",
  ExtraLargePack: "medium_parcel",
  VeryLargePack: "courier",
  BulkyGoods: "courier",
  Crate: "courier",
  Europallet: "courier",
  FurnitureItems: "courier",
};

/** A size in a postage service's code ("UK_RoyalMailLargeLetter"), or null. */
export function serviceTier(code: string): Tier | null {
  const c = code.toLowerCase().replace(/[^a-z]/g, "");
  if (/largeletter|largeenvelope/.test(c)) return "large_letter";
  if (/smallparcel/.test(c)) return "small_parcel";
  if (/mediumparcel/.test(c)) return "medium_parcel";
  if (/letter/.test(c)) return "letter";
  return null;
}

const toKg = (v: any): number | null => {
  const n = num(v);
  if (n == null || n <= 0) return null;
  const unit = String(v?.["@_unit"] ?? "").toLowerCase();
  return unit.startsWith("lb") ? n * 0.4536 : unit === "oz" ? n * 0.02835 : /^(g|gm|gr|gram)/.test(unit) ? n / 1000 : n;
};
const toCm = (v: any): number | null => {
  const n = num(v);
  if (n == null || n <= 0) return null;
  return String(v?.["@_unit"] ?? "").toLowerCase().startsWith("inch") ? n * 2.54 : n;
};

export interface ListedPostage {
  tier: Tier | null;
  /** How the size was read, in words, or what eBay shows when no size could be read. */
  label: string;
  /** eBay's postage settings: a confirmation is kept only while these stay the same. */
  fingerprint: string;
  collectionOnly: boolean;
}

/** The postage fields of a GetItem reply, compact, for the log: no buyer or address data is in them. */
export function postageShape(item: any): string {
  const sd = item?.ShippingDetails ?? {};
  const options = list<any>(sd.ShippingServiceOptions).map((o) => `${o?.ShippingService ?? "?"} ${o?.ShippingServiceCost?.["#text"] ?? o?.ShippingServiceCost ?? ""}`.trim());
  const pick = (o: any) => (o && typeof o === "object" ? Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith("@_")).map(([k, v]) => [k, typeof v === "object" ? ((v as any)?.["#text"] ?? JSON.stringify(v)) : v])) : o ?? null);
  return JSON.stringify({ type: sd.ShippingType ?? null, services: options, package: pick(item?.ShippingPackageDetails), calculated: pick(sd.CalculatedShippingRate), profile: item?.SellerProfiles?.SellerShippingProfile?.ShippingProfileName ?? null }).slice(0, 900);
}

/** The postage size a listing is set to, from a GetItem reply. */
export function listedPostage(item: any): ListedPostage {
  const sd = item?.ShippingDetails ?? {};
  const options = list<any>(sd.ShippingServiceOptions);
  const services = options.map((o) => String(o?.ShippingService ?? "")).filter(Boolean);
  const pd = item?.ShippingPackageDetails ?? sd.CalculatedShippingRate ?? {};
  const pkg = String(pd.ShippingPackage ?? "");
  const kg = (toKg(pd.WeightMajor) ?? 0) + (toKg(pd.WeightMinor) ?? 0);
  const sides = [toCm(pd.PackageLength), toCm(pd.PackageWidth), toCm(pd.PackageDepth)].filter((x): x is number => x != null);
  const post = postageOf(item);
  const collectionOnly = post.kind === "collection" || (services.length > 0 && services.every((s) => /collect/i.test(s)));
  const fingerprint = JSON.stringify([services, pkg, Math.round(kg * 1000), sides.map(Math.round), post.cost]);
  const posted = services.filter((s) => !/collect/i.test(s));

  const fromPkg = PACKAGE_TIER[pkg];
  if (fromPkg) return { tier: fromPkg, label: `${tierName(fromPkg)} (eBay's package type ${pkg})`, fingerprint, collectionOnly };
  const fromServices = posted.map(serviceTier).filter((t): t is Tier => t != null);
  if (fromServices.length) {
    // The smallest size any of its services allows: that's the label a buyer's choice could buy.
    const t = fromServices.sort((a, b) => tierRank(a) - tierRank(b))[0];
    return { tier: t, label: `${tierName(t)} (postage service ${posted.find((s) => serviceTier(s) === t)})`, fingerprint, collectionOnly };
  }
  if (kg > 0) {
    const t = neededTier({ sides, kg });
    return { tier: t, label: `${tierName(t)} (the parcel declared on the listing: ${sides.length === 3 ? `${sides.map((x) => Math.round(x * 10) / 10).join(" x ")} cm, ` : ""}${kgText(Math.round(kg * 1000) / 1000)})`, fingerprint, collectionOnly };
  }
  const shown = posted.length ? `${posted[0].replace(/^UK_/, "").replace(/([a-z])([A-Z])/g, "$1 $2")}${post.cost != null ? `, £${post.cost.toFixed(2)}` : ""}` : "no postage service";
  return { tier: null, label: shown, fingerprint, collectionOnly };
}

// ---------------------------------------------------------------- the verdict

export type Verdict = "ok" | "too_small" | "too_big" | "unverified" | "switch" | "skip";
export type NeededSource = "verified" | "packed" | "item" | "none";

export interface PostageFacts {
  collectionOnly: boolean;
  /** The listing's size: eBay's, else a person's confirmation while eBay's settings are unchanged. */
  listed: Tier | null;
  needed: Tier | null;
  neededSource: NeededSource;
  /** All three sides and the weight are known. */
  complete: boolean;
  /** Listed in the last NEW_DAYS days. */
  isNew: boolean;
  /** Add Listing planned Simple Delivery (switched in Seller Hub after publishing), or a courier. */
  planned: "simple_delivery" | "courier" | null;
}

/** Listings this new are checked even when a size is unknown, and more often. */
export const NEW_DAYS = 14;

/**
 * Pure. too_small: the listing's size is smaller than the item needs (costs the seller money; sticky to-do). unverified:
 * a new listing where either size is unknown (sticky to-do). switch: a new Add Listing listing still waiting to be
 * switched to Simple Delivery (the same sticky to-do it was filed with). too_big: two or more sizes bigger than a
 * known packed size (a note; buyers pay more than they need). skip: not checked (collection, courier, older
 * listing with an unknown size).
 */
export function judgePostage(f: PostageFacts): Verdict {
  if (f.collectionOnly) return "skip";
  if (f.listed && f.needed && tierRank(f.listed) < tierRank(f.needed)) return "too_small";
  if (!f.listed) {
    if (f.planned === "courier") return "skip";
    if (!f.isNew) return "skip";
    return f.planned === "simple_delivery" ? "switch" : "unverified";
  }
  if (!f.needed) return f.isNew ? "unverified" : "skip";
  // Fits. A packed size (measured, confirmed or from Add Listing) settles it; the bare item's own size is a lower
  // bound, so on a letter size, where packaging can tip it over, a new listing still needs a person's check.
  const settled = f.neededSource === "verified" || f.neededSource === "packed" || (f.complete && tierRank(f.listed) >= tierRank("small_parcel"));
  if (!settled) return f.isNew ? "unverified" : "ok";
  if (f.neededSource !== "item" && f.complete && f.needed !== "courier" && tierRank(f.listed) - tierRank(f.needed) >= 2) return "too_big";
  return "ok";
}

// ---------------------------------------------------------------- the to-dos

/** To-dos the check files. The first two can't be closed by hand while the problem is there. */
export const POSTAGE_CODE = "postage_size";
export const SWITCH_CODE = "simple_delivery";
export const TOO_BIG_CODE = "postage_too_big";
export const POSTAGE_CODES = [POSTAGE_CODE, SWITCH_CODE, TOO_BIG_CODE];
export const STICKY_CODES = [POSTAGE_CODE, SWITCH_CODE];

export interface Checked {
  itemId: string;
  title: string;
  verdict: Verdict;
  listed: ListedPostage;
  /** The listing's size used: eBay's, or a person's confirmation. */
  listedTier: Tier | null;
  listedBy: "ebay" | "person" | null;
  needed: Tier | null;
  neededSource: NeededSource;
  /** Where the item's size came from, in words. */
  neededFrom: string;
  draft: DraftRow | null;
}

const KEEP_HERE = "This stays in the Inbox until the app sees a size that fits on eBay (it checks every 15 minutes, and when you tap Re-check), or you confirm the packed size below.";

export function postageTodo(c: Checked): TodoInput | null {
  const base = { itemId: c.itemId, itemTitle: c.title, kind: "you" as const };
  const listedWords = c.listedTier ? `${tierWithLimits(c.listedTier)}${c.listedBy === "person" ? ", as confirmed in the Inbox" : ""}` : null;
  if (c.verdict === "too_small") {
    const need = tierName(c.needed!);
    return {
      ...base,
      code: POSTAGE_CODE,
      title: `Postage too small: set to ${tierName(c.listedTier!)}, needs ${need}`,
      detail: [
        `This listing's postage is set to ${listedWords}, but the item needs at least ${tierWithLimits(c.needed!)}: ${c.neededFrom}.`,
        `Sent like this, the post office charges the difference (and eBay can add a fee), and that comes out of your pocket.`,
        `To fix it: in Seller Hub, open the listing, choose Edit, and under Postage choose ${need}. Save, then tap Re-check here.`,
        KEEP_HERE,
        `If the packed item really fits a ${tierName(c.listedTier!)}, measure it and confirm the size below.`,
      ].join("\n"),
      fingerprint: `too_small|${c.listedTier}|${c.needed}`,
    };
  }
  if (c.verdict === "unverified") {
    const why = !c.listedTier
      ? `The app can't read a postage size on this listing (eBay shows ${c.listed.label}).`
      : `eBay shows ${listedWords}, but the app doesn't know the packed item's size well enough to be sure it fits${c.needed ? ` (${c.neededFrom}, without packaging)` : ""}.`;
    return {
      ...base,
      code: POSTAGE_CODE,
      title: "Check the postage size: not verified yet",
      detail: [
        why,
        `A size too small costs you the difference at the post office. ${TIER_LIMITS.slice(0, 3).map((z) => tierWithLimits(z.tier)).join("; ")}.`,
        `Measure the packed item, make sure the listing's postage size in Seller Hub fits it, then confirm both below.`,
        KEEP_HERE,
      ].join("\n"),
      fingerprint: `unverified|${c.listedTier ?? "-"}|${c.needed ?? "-"}`,
    };
  }
  if (c.verdict === "switch") {
    const t = c.draft ? simpleDeliveryTodo(c.draft) : null;
    if (!t) return null;
    return { ...base, code: SWITCH_CODE, title: t.title, detail: `${t.detail}\n${KEEP_HERE}`, fingerprint: t.title };
  }
  if (c.verdict === "too_big") {
    return {
      ...base,
      code: TOO_BIG_CODE,
      title: `Postage may be bigger than needed: ${tierName(c.listedTier!)} for a ${tierName(c.needed!).toLowerCase()}`,
      detail: [
        `This listing's postage is set to ${listedWords}, but ${c.neededFrom} fits ${tierWithLimits(c.needed!)}.`,
        `Buyers pay for the bigger size, which can put them off. If it really does fit, choose ${tierName(c.needed!)} in Seller Hub; dismiss this if there's a reason for the bigger size.`,
      ].join("\n"),
      fingerprint: `too_big|${c.listedTier}|${c.needed}`,
    };
  }
  return null;
}

// ---------------------------------------------------------------- the check

const DAY = 86_400_000;

/** Where an item's size comes from, best first, for one listing. */
async function neededSize(env: Env, item: any, state: PostageCheckRow | null, draft: DraftRow | null): Promise<{ facts: SizeFacts | null; source: NeededSource; from: string; complete: boolean }> {
  if (state?.verified) {
    const v = state.verified;
    return { facts: parcelFacts(v), source: "verified", from: `${v.by} confirmed the packed size as ${parcelText(v)} on ${new Date(v.at).toISOString().slice(0, 10)}`, complete: true };
  }
  if (draft?.parcel) return { facts: parcelFacts(draft.parcel), source: "packed", from: `the packed parcel from Add Listing is ${parcelText(draft.parcel)}`, complete: true };
  const pairs: { name: string; value: string }[] = list<any>(item?.ItemSpecifics?.NameValueList).map((nv) => ({ name: String(nv?.Name ?? ""), value: list(nv?.Value).join(", ") }));
  const itemId = String(item?.ItemID ?? "");
  const lookup = await env.store.listings.getSpecs(itemId, String(item?.Title ?? "")).catch(() => null);
  if (lookup) {
    try {
      for (const s of JSON.parse(lookup).specs ?? []) pairs.push({ name: String(s.name ?? ""), value: String(s.value ?? "") });
    } catch {}
  }
  const f = sizeFromSpecifics(pairs);
  if (!f.sides.length && f.kg == null) return { facts: null, source: "none", from: "the item's size isn't known", complete: false };
  const bits = [f.sides.length ? `${f.sides.map((x) => Math.round(x * 10) / 10).join(" x ")} cm` : "", f.kg != null ? kgText(f.kg) : ""].filter(Boolean).join(", ");
  return { facts: f, source: "item", from: `the item itself is ${bits} (from its item specifics and published specs)`, complete: f.sides.length === 3 && f.kg != null };
}

/** Drafts published from Add Listing, by the eBay item they became. */
async function draftsByItem(env: Env): Promise<Map<string, DraftRow>> {
  const rows = await env.store.drafts.list("published").catch(() => [] as DraftRow[]);
  return new Map(rows.filter((d) => d.item_id).map((d) => [String(d.item_id), d]));
}

/**
 * Checks listings from GetItem replies already read (no eBay call here), saves what each showed, files the to-dos
 * and notifies once for each new one. The run is responsible for these listings only.
 */
export async function checkPostageItems(env: Env, items: any[], now = Date.now()): Promise<{ summary: string; checked: Checked[] }> {
  const drafts = await draftsByItem(env);
  const openSwitch = new Set((await env.store.todos.list("open")).filter((t) => t.code === SWITCH_CODE && t.item_id).map((t) => t.item_id!));
  const checked: Checked[] = [];
  for (const item of items) {
    const itemId = String(item?.ItemID ?? "");
    if (!itemId) continue;
    const state = await env.store.listings.getPostage(itemId);
    const draft = drafts.get(itemId) ?? null;
    const listed = listedPostage(item);
    // When eBay's postage settings for a listing first appear or change, what eBay sent is logged, so a switch made
    // in Seller Hub (Simple Delivery, whose fields aren't documented for the API) can be seen in the logs.
    if (state?.listed_fingerprint !== listed.fingerprint)
      await log(env, "info", "postage.settings", { itemId, detail: `${listed.label}; eBay sent ${postageShape(item)}` });
    const confirmed = !listed.tier && state?.confirmed_listed?.fingerprint === listed.fingerprint && isTier(state.confirmed_listed.tier) ? state.confirmed_listed.tier : null;
    const listedTier = listed.tier ?? confirmed;
    const size = await neededSize(env, item, state, draft);
    const needed = size.facts ? neededTier(size.facts) : null;
    const started = Date.parse(item?.ListingDetails?.StartTime ?? "") || draft?.published_at || 0;
    const facts: PostageFacts = {
      collectionOnly: listed.collectionOnly || Boolean(draft?.postage?.collectionOnly),
      listed: listedTier,
      needed,
      neededSource: size.source,
      complete: size.complete,
      isNew: started > 0 && now - started < NEW_DAYS * DAY,
      planned: draft?.postage?.mode === "courier" ? "courier" : draft?.postage?.mode === "simple_delivery" && draft.postage.size ? "simple_delivery" : null,
    };
    let verdict = judgePostage(facts);
    // An older listing's switch to-do, still open from when it was published, stays until it's done and seen.
    if (verdict === "skip" && !facts.collectionOnly && !facts.listed && facts.planned === "simple_delivery" && openSwitch.has(itemId)) verdict = "switch";
    checked.push({ itemId, title: String(item?.Title ?? ""), verdict, listed, listedTier, listedBy: listed.tier ? "ebay" : confirmed ? "person" : null, needed, neededSource: size.source, neededFrom: size.from, draft });
    await env.store.listings.putPostage(itemId, {
      checked_at: now,
      listed_tier: listed.tier,
      listed_label: listed.label,
      listed_fingerprint: listed.fingerprint,
      needed_tier: needed,
      needed_source: size.source,
      verdict,
    });
  }
  const todos = checked.map(postageTodo).filter((t): t is TodoInput => t != null);
  const before = new Set((await env.store.todos.list("open")).filter((t) => t.code === POSTAGE_CODE).map((t) => t.id));
  const r = await env.store.todos.sync("postage", { codes: POSTAGE_CODES, itemIds: checked.map((c) => c.itemId), sticky: STICKY_CODES }, todos, now);
  if (r.opened) {
    // Once when it first appears (or comes back), never on every run.
    const fresh = (await env.store.todos.list("open")).filter((t) => t.code === POSTAGE_CODE && !before.has(t.id));
    for (const t of fresh)
      await push(env, t.title, `${t.item_title ?? "A listing"}: ${t.detail.split("\n")[0]}`.slice(0, 240), undefined, `postage-${t.id}`).catch(swallow(env, "push.failed", { detail: t.title }));
  }
  const count = (v: Verdict) => checked.filter((c) => c.verdict === v).length;
  const summary = `${checked.length} checked: ${count("too_small")} too small, ${count("unverified") + count("switch")} not verified, ${count("too_big")} bigger than needed${r.opened ? `, ${r.opened} new` : ""}${r.resolved ? `, ${r.resolved} fixed` : ""}`;
  return { summary, checked };
}

/** What happened to a listing's postage to-do after a re-check, in words for the Inbox. */
export function recheckNote(c: Checked | undefined): { fixed: boolean; note: string } {
  if (!c) return { fixed: false, note: "The listing couldn't be read from eBay just now. It stays here and is checked again within 15 minutes." };
  switch (c.verdict) {
    case "ok":
    case "skip":
    case "too_big":
      return { fixed: true, note: `Checked on eBay: ${c.listedTier ? `${tierName(c.listedTier)} fits the item` : "nothing to check"}. Closed.` };
    case "too_small":
      return { fixed: false, note: `Still too small: eBay shows ${tierName(c.listedTier!)}, and the item needs ${tierName(c.needed!)} (${c.neededFrom}). Change it in Seller Hub, then re-check.` };
    case "switch":
      return { fixed: false, note: `eBay doesn't show the Simple Delivery size on this listing yet (it shows ${c.listed.label}). Once it's switched, confirm the packed size and the size you chose below.` };
    default:
      return { fixed: false, note: `Still not verified: ${c.listedTier ? "the packed item's size isn't known" : `the app can't read a postage size on the listing (eBay shows ${c.listed.label})`}. Confirm the packed size${c.listedTier ? "" : " and the size chosen on eBay"} below.` };
  }
}

/**
 * Reads one listing from eBay now and checks it again (the Inbox's Re-check and its size confirmation). With
 * `confirmListed`, a person's word for the size the listing is set to is kept, tied to eBay's settings as read now.
 */
export async function recheckPostage(env: Env, itemId: string, now = Date.now(), opts: { confirmListed?: { tier: Tier; by: string } } = {}, read: (env: Env, id: string) => Promise<any> = getItem) {
  const item = await read(env, itemId).catch(() => null);
  if (!item) return recheckNote(undefined);
  if (opts.confirmListed)
    await env.store.listings.putPostage(itemId, { confirmed_listed: { tier: opts.confirmListed.tier, fingerprint: listedPostage(item).fingerprint, by: opts.confirmListed.by, at: now } });
  const { checked } = await checkPostageItems(env, [item], now);
  return recheckNote(checked[0]);
}

/** A person's measurements of the packed item, or why they can't be used. */
export function measuredParcel(b: any): MeasuredParcel | string {
  const p = { lengthCm: Number(b?.lengthCm), widthCm: Number(b?.widthCm), heightCm: Number(b?.heightCm), weightKg: Number(b?.weightKg) };
  if (![p.lengthCm, p.widthCm, p.heightCm].every((x) => x > 0 && x < 500)) return "Give the packed item's length, width and height in cm (thickness counts: 0.4 for 4 mm).";
  if (!(p.weightKg > 0 && p.weightKg < 200)) return "Give the packed item's weight in kg (0.25 for 250 g).";
  return p;
}

// ---------------------------------------------------------------- the schedule

/** How often each listing is read again, and the most eBay reads one run makes. */
export const POSTAGE_SCHEDULE = {
  /** A listing with an open postage to-do: every run (the timer's checks run every 15 minutes). */
  openMinutes: 10,
  /** Listed in the last 2 days: hourly. Then every 6 hours to NEW_DAYS, then daily. */
  freshHours: 1,
  newHours: 6,
  oldHours: 24,
  /** The active-listing list (one GetMyeBaySelling call per 200 listings) is read again at most hourly. */
  listMinutes: 60,
  maxReadsPerRun: 10,
} as const;

interface ActiveCache {
  at: number;
  items: { itemId: string; title: string; startTime: string }[];
}

/**
 * The frequent run (every 15 minutes, with the allowance and service checks): reads the listings that are due,
 * at most POSTAGE_SCHEDULE.maxReadsPerRun GetItem calls, and checks them. Listings with an open postage to-do come
 * first, then the newest, then the longest unchecked; the rest wait for a later run.
 */
export async function runPostageChecks(
  env: Env,
  now = Date.now(),
  deps: { active?: (env: Env) => Promise<ActiveListing[]>; read?: (env: Env, id: string) => Promise<any> } = {},
): Promise<string> {
  const S = POSTAGE_SCHEDULE;
  let cache = await env.store.kv.getJson<ActiveCache>("postage_active").catch(() => null);
  if (!cache || now - cache.at >= S.listMinutes * 60_000) {
    const fresh = await (deps.active ?? getActiveListings)(env).catch(() => null);
    if (fresh) {
      cache = { at: now, items: fresh.map((l) => ({ itemId: l.itemId, title: l.title, startTime: l.startTime })) };
      await env.store.kv.setJson("postage_active", cache);
    } else if (!cache) {
      const latest = await env.store.listings.latestSet();
      cache = { at: 0, items: latest.map((l) => ({ itemId: l.item_id, title: l.title, startTime: l.start_time })) };
    }
  }
  const active = new Map(cache.items.map((i) => [i.itemId, i]));
  // Published from Add Listing since the list was read: checked before the next list read finds them.
  for (const d of (await draftsByItem(env)).values())
    if (d.item_id && !active.has(d.item_id) && (d.published_at ?? 0) > cache.at) active.set(d.item_id, { itemId: d.item_id, title: d.listing?.title ?? "", startTime: new Date(d.published_at!).toISOString() });

  const states = await env.store.listings.postageAll();
  const open = new Set((await env.store.todos.list("open")).filter((t) => STICKY_CODES.includes(t.code) && t.item_id).map((t) => t.item_id!));
  const age = (i: { startTime: string }) => now - (Date.parse(i.startTime) || 0);
  const interval = (i: { itemId: string; startTime: string }) =>
    open.has(i.itemId) ? S.openMinutes * 60_000 : age(i) < 2 * DAY ? S.freshHours * 3_600_000 : age(i) < NEW_DAYS * DAY ? S.newHours * 3_600_000 : S.oldHours * 3_600_000;
  const due = [...active.values()]
    .filter((i) => now - (states.get(i.itemId)?.checked_at ?? 0) >= interval(i))
    .sort((a, b) => Number(open.has(b.itemId)) - Number(open.has(a.itemId)) || age(a) - age(b) || (states.get(a.itemId)?.checked_at ?? 0) - (states.get(b.itemId)?.checked_at ?? 0))
    .slice(0, S.maxReadsPerRun);
  if (!due.length) return `nothing due (${active.size} listings)`;
  const items: any[] = [];
  for (const i of due) {
    const item = await (deps.read ?? getItem)(env, i.itemId).catch(() => null);
    if (item) items.push(item);
  }
  return (await checkPostageItems(env, items, now)).summary;
}
