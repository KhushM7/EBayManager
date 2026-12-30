import type { Env } from "../env";
import { completeOnce, MODELS, type MessagesApi } from "../claude";
import { isJunk, wordsFromTitle } from "../solddata";

// Steps 1 and 3 of the pricing engine (docs/pricing-engine.md): Claude Haiku identifies what a listing is from
// its title, item specifics, description and photos (images and text together beat either alone), writes the
// searches, then grades each found sale or listing as an exact or close match, with a value adjustment for
// close ones (as valuers adjust each comparable, not the subject). Without an Anthropic key, word rules stand in.

export interface Component {
  /** Short name for people to read, such as "Fire TV remote". */
  name: string;
  /** Search words for sold and active listings: brand, model, variant, model numbers kept. */
  query: string;
  /** True if this part carries resale value on its own (not a manual, cable or box). */
  valued: boolean;
  /**
   * Other searches for the same product, broader or under other names, used when the main query finds too few
   * sales (2026-11-06: a Lidl air fryer known on its box only by item number 438124, which sellers never use).
   */
  alternates?: string[];
}

export interface Identity {
  /** What it is, exactly, as far as the listing says or shows. */
  product: string;
  /** Category group for learning, such as "headphones", "phone accessories", "lighting". */
  group: string;
  /** "unknown" when the listing doesn't say; never guessed. */
  condition: "new" | "used" | "parts" | "unknown";
  /**
   * For parts (spares or repair) only: "minor" when the sources name one fault with a simple, inexpensive fix
   * and say the rest works; "major" for a serious or several faults; "unknown" when they don't say. Null otherwise.
   */
  fault?: "minor" | "major" | "unknown" | null;
  /** Set when Claude couldn't be asked (or failed) and word rules stood in: shown on the label, confidence lowered. */
  fallback?: string;
  /** Facts that change the price, as found (model number, size, capacity, what's included, flaws). */
  keyFacts: string[];
  /** One for a single item; several for a bundle. */
  components: Component[];
  /** False when even the photos and description don't say what it is. */
  priceable: boolean;
  /** What to ask the owner when it isn't priceable (brand, model, size...). */
  question: string | null;
  /** "claude" or "rules" (no API key, or Claude declined). */
  by: "claude" | "rules";
}

export interface ListingFacts {
  title: string;
  condition?: string | null;
  specifics?: Record<string, string>;
  description?: string | null;
  /** Listing photo URLs; the first few are shown to Claude. */
  photos?: string[];
  /** What the owner has told the app about this item (Inbox answers, facts on the Listings screen): true, and a source. */
  factsFromK?: string | null;
  /** Other names the product is sold under, from published sources (src/specs.ts), such as a model code. */
  aliases?: string[];
}

/** Bump when identification changes, so cached identities are redone. */
export const IDENTITY_VERSION = 9;

const IDENTIFY_SYSTEM = `You identify an item for sale on eBay UK, so its market price can be found from real sold listings. Use every source: the title, the item specifics, the description, the photos (labels, model numbers on the item or box, what's included, visible wear or damage) and any facts from the seller, which are true and count as a source ("(from K)").

Return:
- product: exactly what it is. Never guess a model, size, capacity or variant that no source shows.
- group: a short category group, e.g. "headphones", "phone accessories", "lighting", "kitchen appliances", "toys".
- condition: new, used, or parts (not working), only if a source says or the photos clearly show it (e.g. sealed box = new). Otherwise unknown.
- fault: only for parts. "minor" when a source names exactly one fault with a simple, inexpensive fix (a split hose, a missing charger, a broken clip) AND says the rest works; "major" for a serious fault (motor, board, screen) or several; "unknown" when no source says what's wrong or whether the rest works. "none" when condition isn't parts.
- keyFacts: up to 8 short facts that change the price, each with its source, e.g. "model SSG-4100GB (title)", "45 litres (specifics)", "remote is BN59-01199F (photo)", "box missing (description)".
- components: one entry for a single item. For a bundle of different things (e.g. "keyboard + remote"), one entry per part a buyer would value, each identified as precisely as the sources allow, plus valued=false for throwaway extras (manuals, cables, boxes). Several of the same item ("Lot of 2 pairs") is ONE component whose name says the quantity. Accessories that come with the product as standard (in its own box, e.g. a blaster's clip and bipod, a phone's charger) are part of that product, not separate components: use several components only for separately sold products the seller has put together.
- query for each: 2 to 6 search words: brand, model, variant and model numbers exactly as written, single digits kept ("Galaxy Buds 2 Pro" keeps "2"). Use a model number from the description or photos when the title lacks it. No condition words; no colours unless they change the price.
- alternates for each: up to 3 other searches for the same product, the way other sellers title it, each 2 to 5 words: the manufacturer's model code or model name when the item is known by a retailer's item or catalogue number (Lidl, Aldi and Argos numbers are rarely in eBay titles), any other names the product is sold under, and brand + product type + the one spec that defines it (for example "Silvercrest air fryer 2.4L"). They're searched only when the main query finds too few sales, and every result is still checked against this exact product.
- priceable: false only if no source says what the product is precisely enough to find the same thing. Then question is one short question for the seller naming what's missing.`;

const IDENTIFY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["product", "group", "condition", "fault", "keyFacts", "components", "priceable", "question"],
  properties: {
    product: { type: "string" },
    group: { type: "string" },
    condition: { type: "string", enum: ["new", "used", "parts", "unknown"] },
    fault: { type: "string", enum: ["minor", "major", "unknown", "none"] },
    keyFacts: { type: "array", items: { type: "string" } },
    components: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "query", "valued", "alternates"],
        properties: { name: { type: "string" }, query: { type: "string" }, valued: { type: "boolean" }, alternates: { type: "array", items: { type: "string" } } },
      },
    },
    priceable: { type: "boolean" },
    question: { type: ["string", "null"] },
  },
} as const;

export function identifyByRules(title: string): Identity {
  const query = wordsFromTitle(title);
  const enough = query.split(" ").length >= 2;
  return {
    product: title,
    group: "general",
    condition: /\b(spares|repair|faulty|for parts|not working)\b/i.test(title)
      ? "parts"
      : /\b(new|sealed|bnib)\b/i.test(title) && !/like new/i.test(title)
        ? "new"
        : /\bused|pre-?owned\b/i.test(title)
          ? "used"
          : "unknown",
    keyFacts: [],
    fault: null,
    components: [{ name: title, query, valued: true }],
    priceable: enough,
    question: enough ? null : "Which brand and model is it?",
    by: "rules",
  };
}

const plain = (html: string) =>
  html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

export async function identify(env: Env, listing: ListingFacts, api?: MessagesApi): Promise<Identity> {
  if (!env.ANTHROPIC_API_KEY && !api) return identifyByRules(listing.title);
  const photos = (listing.photos ?? []).filter((u) => /^https:\/\//.test(u)).slice(0, 3);
  const prompt = [
    `Title: ${listing.title}`,
    listing.condition ? `Condition (seller's setting): ${listing.condition}` : "",
    listing.specifics && Object.keys(listing.specifics).length
      ? `Item specifics:\n${Object.entries(listing.specifics).map(([k, v]) => `- ${k}: ${v}`).join("\n")}`
      : "",
    listing.description ? `Description:\n${plain(listing.description).slice(0, 4000)}` : "No description available.",
    photos.length ? `The ${photos.length} photos above are the seller's listing photos.` : "No photos available.",
    listing.factsFromK ? `Facts from the seller (K), true:\n${listing.factsFromK.slice(0, 2000)}` : "",
    listing.aliases?.length ? `Other names this product is sold under (from published sources): ${listing.aliases.join("; ")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  // A failure is never silent (2026-11-05: a schema Claude rejected sent every item to word rules unnoticed):
  // it's logged, and the rules identity carries why, which the engine shows on the label.
  let failure = "";
  const out = await completeOnce<Omit<Identity, "by" | "fault"> & { fault?: string }>(
    env,
    { job: "pricing:identify", model: MODELS.triage, system: IDENTIFY_SYSTEM, prompt, schema: IDENTIFY_SCHEMA, images: photos },
    api,
  ).catch((e) => {
    failure = e instanceof Error ? e.message : String(e);
    console.error(`pricing:identify failed for "${listing.title.slice(0, 80)}": ${failure.slice(0, 500)}`);
    return null;
  });
  if (!out || !out.components?.length)
    return { ...identifyByRules(listing.title), fallback: failure ? `Claude couldn't identify it (${failure.slice(0, 160)})` : "Claude gave no usable identification" };
  return {
    ...out,
    keyFacts: (out.keyFacts ?? []).slice(0, 8),
    fault: out.condition === "parts" && (out.fault === "minor" || out.fault === "major") ? out.fault : out.condition === "parts" ? "unknown" : null,
    components: out.components.slice(0, 6).map((c) => ({
      ...c,
      query: c.query.slice(0, 100),
      alternates: otherSearches(c.query, listing.aliases ?? [], c.alternates ?? []),
    })),
    by: "claude",
  };
}

export interface Grade {
  /** Index into the titles given. */
  i: number;
  grade: "exact" | "close";
  /** For close matches: what the comparable is worth relative to the seller's item (0.8 = the seller's is worth 80% of it). */
  factor: number;
}

const MATCH_SYSTEM = `You grade eBay UK listings as comparables for an item being priced, like a valuer choosing comparable sales.

- exact: the same product, model and variant, the same quantity, the same main contents, the same condition group. factor 1. A listing's "[condition: ...]" is what eBay or the sales data says; trust it over the title. New, new other, and opened but never used are one group; used is another; for parts is another. A title without a model counts as the same product when its brand, product type and the specs that define it (capacity, power, size) all match the item's known facts and nothing in it differs; shops' own brands (Silvercrest, Ambiano, Cooks Professional) are usually listed that way.
- close: the same product line with a difference you can value, e.g. a different capacity or size, a missing or extra accessory, a different colour that affects price, a lot of 2 vs 1, new vs used. Give factor = the price of the seller's item divided by the price of this comparable (e.g. comparable is a pair, seller's is one item: about 0.5; comparable is new, seller's is used: from about 0.5 to 0.9 by how used the seller's item is, going by its known facts (heavy wear, marks, damage or missing parts: 0.5 to 0.6; ordinary use: about 0.7; barely used, clean and complete: 0.8 to 0.9), and about 0.7 when the wear isn't stated; comparable is used, seller's is new or unused: about 1.4; comparable is for parts, seller's works: about 2). The factor is always the seller's item over the comparable, so a comparable worth less than the seller's item has a factor above 1. Only between 0.3 and 2.
- anything else (accessories for it, cases, parts, replacements, other products, other models of very different value): leave it out.

When the seller's item is only roughly known, grade generously as close rather than exact. Return the numbers of exact matches in "exact", and close ones with their factor in "close"; leave everything else out.`;

const MATCH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["exact", "close"],
  properties: {
    exact: { type: "array", items: { type: "integer" } },
    close: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["n", "factor"],
        properties: { n: { type: "integer" }, factor: { type: "number" } },
      },
    },
  },
} as const;

/** Titles per Claude call: small enough that the graded reply always fits. */
const MATCH_BATCH = 60;

/**
 * Grades `titles` as comparables for `component`, by index. Claude sees titles in batches of 60; a batch
 * that fails is retried in halves, then left out (never replaced by looser word rules). Without Claude,
 * junk-word and required-word rules decide (all "exact").
 */
export async function matchTitles(
  env: Env,
  identity: Identity,
  component: Component,
  titles: string[],
  ownTitle: string,
  api?: MessagesApi,
): Promise<{ matches: Grade[]; by: "claude" | "rules" }> {
  const rules = (): Grade[] => {
    const words = component.query.toLowerCase().split(/\s+/).filter((w) => w.length > 1 || /\d/.test(w));
    return titles
      .map((t, i) => ({ t: t.toLowerCase(), i }))
      .filter(({ t }) => !isJunk(t, ownTitle) && words.filter((w) => t.includes(w)).length >= Math.ceil(words.length * 0.75))
      .map(({ i }) => ({ i, grade: "exact" as const, factor: 1 }));
  };
  if (!titles.length) return { matches: [], by: identity.by };
  if (identity.by === "rules" || (!env.ANTHROPIC_API_KEY && !api)) return { matches: rules(), by: "rules" };

  // Titles already graded for this exact item and component (same context Claude saw) aren't sent again: sold
  // data is cached for 30 days, so the same titles come back on every price check.
  const cacheKey = JSON.stringify([IDENTITY_VERSION, component.name, identity.product, identity.condition, identity.keyFacts ?? [], ownTitle]);
  const known = await env.store.pricing.getGrades(cacheKey).catch(() => ({}) as Awaited<ReturnType<Env["store"]["pricing"]["getGrades"]>>);
  const todo = [...new Set(titles)].filter((t) => !(t in known));

  const out: Grade[] = [];
  const fresh: typeof known = {};
  let answered = 0;
  const grade = async (start: number, batch: string[]): Promise<boolean> => {
    const prompt = [
      `Item being priced: ${component.name}${identity.components.length > 1 ? ` (part of: ${identity.product})` : ""}`,
      `Condition: ${identity.condition}`,
      identity.keyFacts?.length ? `Known facts: ${identity.keyFacts.join("; ")}` : "",
      `Seller's title: ${ownTitle}`,
      "",
      "Listings:",
      ...batch.map((t, i) => `${i + 1}. ${t.replace(/\s+/g, " ").slice(0, 160)}`),
    ]
      .join("\n");
    const res = await completeOnce<{ exact: number[]; close: { n: number; factor: number }[] }>(
      env,
      { job: "pricing:match", model: MODELS.triage, system: MATCH_SYSTEM, prompt, schema: MATCH_SCHEMA, maxTokens: 8000 },
      api,
    ).catch((e) => (console.error(`pricing:match failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 500)}`), null));
    if (!res) return false;
    const ok = (n: number) => Number.isInteger(n) && n >= 1 && n <= batch.length;
    for (const t of batch) if (!(t in fresh)) fresh[t] = null;
    for (const n of res.exact ?? []) if (ok(n)) fresh[batch[n - 1]] = { grade: "exact", factor: 1 };
    for (const c of res.close ?? []) if (ok(c.n) && !fresh[batch[c.n - 1]]) fresh[batch[c.n - 1]] = { grade: "close", factor: Math.min(2, Math.max(0.3, Number(c.factor) || 1)) };
    return true;
  };
  for (let start = 0; start < todo.length; start += MATCH_BATCH) {
    const batch = todo.slice(start, start + MATCH_BATCH);
    if (await grade(start, batch)) answered++;
    else {
      const half = Math.ceil(batch.length / 2);
      if (await grade(start, batch.slice(0, half))) answered++;
      if (await grade(start + half, batch.slice(half))) answered++;
    }
  }
  // Only if Claude answered nothing at all (outage, budget used up) and nothing was graded before do the word
  // rules stand in.
  if (!answered && todo.length === [...new Set(titles)].length) return { matches: rules(), by: "rules" };
  if (Object.keys(fresh).length) await env.store.pricing.putGrades(cacheKey, { ...known, ...fresh }, Date.now()).catch(() => null);
  const all = { ...known, ...fresh };
  titles.forEach((t, i) => {
    const g = all[t];
    if (g) out.push({ i, grade: g.grade, factor: g.factor });
  });
  return { matches: out, by: "claude" };
}

/**
 * The other searches for a component, at most 4: the published names (model codes) and Claude's broader searches
 * taken in turn, so a run of model names that find nothing can't crowd out "brand + type + spec" (2026-11-06: an
 * air fryer's model names found one used sale; "Silvercrest air fryer 2.4L" found the new ones). Searches need
 * every word, so long product names (more than 5 words) are left out, and so are single words.
 */
export function otherSearches(query: string, aliases: string[], alternates: string[]): string[] {
  const usable = (a: string) => {
    const n = a.split(/\s+/).length;
    return n >= 2 && n <= 5;
  };
  const a = aliases.map((x) => String(x).trim()).filter(usable);
  const b = alternates.map((x) => String(x).trim()).filter(usable);
  const mixed: string[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) mixed.push(...[a[i], b[i]].filter((x): x is string => Boolean(x)));
  const seen = new Set([query.toLowerCase()]);
  return mixed.filter((x) => !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase())).map((x) => x.slice(0, 100)).slice(0, 4);
}
