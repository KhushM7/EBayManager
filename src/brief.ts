// The short version of a suggestion: a few scannable points (the change, why, the market, the options and how sure
// the engine is), with everything else kept for a collapsed "Details". Proposals filed now carry one, built from
// structured data where the code has it (payload.brief); older proposals have only their reason text, which
// briefFor() splits, de-duplicates and sorts into the same points. The Inbox shows the points; pushes send them as
// lines. Pure: no imports that touch eBay, the store or Claude, so the web's dev mock can use it too.

export interface Brief {
  /** What changes, e.g. "£5.46 → £4.99 (−9%)". */
  change: string | null;
  /** One or two short reasons, with the numbers that matter. */
  why: string[];
  /** What buyers pay and what's listed, in one line. */
  market: string | null;
  /** The alternatives, e.g. ["£4.99 (recommended)", "£5.60"]. */
  options: string[];
  /** The engine's confidence, 0 to 100. */
  confidence: number | null;
  /** Everything else: shown behind "Details", or dropped. */
  details: string | null;
}

export const emptyBrief = (): Brief => ({ change: null, why: [], market: null, options: [], confidence: null, details: null });

const gbp = (n: number) => `£${n.toFixed(2)}`;
const MINUS = "−";

/** "£5.46 → £4.99 (−9%)", or "£4.99" with no old price. */
export function priceChange(from: number | null | undefined, to: number): string {
  if (from == null || !(from > 0)) return gbp(to);
  const pct = Math.round(((to - from) / from) * 100);
  return `${gbp(from)} → ${gbp(to)}${pct ? ` (${pct > 0 ? "+" : MINUS}${Math.abs(pct)}%)` : ""}`;
}

/**
 * Sentences of a reason, in order, each once. Lines and sentence ends both split; a repeated sentence (the same
 * engine reason appended twice) is kept once. "Engine: compete, recommended £4.99." becomes its own sentence.
 */
export function sentences(text: string | null | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\n+/)) {
    // A strategy or engine prefix glued to the next sentence ("Compete: Buyers paid: …") is cut off it.
    const parts = line.split(/(?<![^\w][A-Z]\.)(?<=[.!?])\s+(?=[A-Z£"“(0-9]|eBay\b)/);
    for (let s of parts) {
      s = s.trim().replace(/^(?:Compete|Hold|Clear|Own|Ask): (?=\S)/, "");
      if (!s) continue;
      const key = s.toLowerCase().replace(/\s+/g, " ").replace(/[.!]$/, "");
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(s);
    }
  }
  return out;
}

/** Trims a nightly sales-ladder sentence to its fact: "Seen (27 views in 7 days) but nobody…: check the price." */
export function tidyWhy(s: string): string {
  let t = s.trim().replace(/:\s*(?:check the price|try again tomorrow)\.?$/i, ".");
  t = t.replace(/^Seen \((\d+) views? in 7 days\) but nobody is watching after (\d+) days/i, (_, v, d) => `${v} view${v === "1" ? "" : "s"} this week but no watchers after ${d} days`);
  return t.replace(/\.$/, "");
}

/** Pulls the market facts out of an engine reason, for the one "Market" line. Null when it has none. */
export function marketFrom(text: string): string | null {
  const bits: string[] = [];
  let sold: string | null = null;
  let from: string | null = null;
  const soldLine = (n: string, kind: string, lo: string, hi?: string) =>
    `${n.toLowerCase() === "one" ? "1" : n} sold ${/same/.test(kind) ? "in this condition" : "(close or different condition)"} at ${hi && hi !== lo ? `${lo}–${hi}` : lo}`;
  for (const s of sentences(text)) {
    let m: RegExpMatchArray | null;
    if ((m = s.match(/Buyers paid: (\d+|one) (sales? in the same condition|close or different-condition sales?) at (£\d+(?:\.\d+)?)(?: to (£\d+(?:\.\d+)?))?/i))) sold = soldLine(m[1], m[2], m[3], m[4]);
    else if ((m = s.match(/^(\d+|One) (sales? in the same condition|close or different-condition sales?) at (£\d+(?:\.\d+)?)(?: to (£\d+(?:\.\d+)?))?, and (no realistically priced listing|nothing listed)/i))) {
      sold = soldLine(m[1], m[2], m[3], m[4]);
      bits.push(m[5].startsWith("nothing") ? "nothing listed to compete with" : "no realistic listing to compete with");
    } else if ((m = s.match(/^The cheapest listing \((£\d+(?:\.\d+)?)\) is below (?:the lowest of those|the cheaper end of those \((£\d+(?:\.\d+)?)\))/))) {
      bits.push(`cheapest live listing ${m[1]} (not chasing it)`);
      from = m[2] ?? null;
    } else if ((m = s.match(/^Priced just under the cheapest of (\d+) listings? .*?\((£\d+(?:\.\d+)?)\)/))) bits.push(`priced just under the cheapest of ${m[1]} live (${m[2]})`);
    else if ((m = s.match(/^No sales found, but (\d+) listed .*?from (£\d+(?:\.\d+)?)/))) bits.push(`no sales yet; ${m[1]} listed from ${m[2]}`);
    else if (/^(?:Sales (?:clear|are clearing) at|Value is falling|Few sales of this item)/.test(s)) bits.push(s.replace(/\.$/, ""));
    else if ((m = s.match(/^Sum of the parts, each priced on its own market: (.+?)\.?$/))) bits.push(`sum of the parts: ${m[1]}`);
    else if ((m = s.match(/^Market: (.+)$/))) bits.push(marketFrom(m[1]) ?? m[1].replace(/\.$/, ""));
    else if ((m = s.match(/^A crowded market: (.+)$/))) bits.push(`crowded: ${m[1].replace(/\.$/, "")}`);
  }
  if (sold) bits.unshift(from ? `${sold}, most from ${from}` : sold);
  if (!bits.length) return null;
  const line = [...new Set(bits)].join("; ");
  return line[0].toUpperCase() + line.slice(1);
}

/** Sentences that only explain the engine's workings: kept for Details, never a point. */
const DETAIL_ONLY = [
  /set aside, as there are sales in the same condition/,
  /ignored as more than buyers pay/,
  /^Engine: /,
  /adjusted for this item's condition/,
  /^Moved by the 10% step limit/,
  /^Raised to your floor/,
  /simple word rules were used/,
  // An offer answer's own action: the change line says it.
  /^Counter at £\d+(?:\.\d+)?\.?$/,
];
/** Sentences that are market evidence: summed up in the Market line, kept whole in Details. */
const MARKET = [/Buyers paid:/, /^The cheapest listing \(/, /^No sales found, but/, /^(?:\d+|One) (?:sales?|close)/, /^(?:Sales (?:clear|are clearing) at|Value is falling|Few sales of this item)/, /^Market: /, /^A crowded market: /, /^Sum of the parts/, /^Priced just under the cheapest/];

/**
 * The points for a reason with no structure: its strategy line, options and confidence are read out, the market
 * evidence is summed up in one line, the first one or two other sentences become "Why", and the rest is Details.
 */
export function briefFromText(reason: string | null | undefined, opts: { recommended?: number | null } = {}): Brief {
  const b = emptyBrief();
  const all = sentences(reason);
  const rest: string[] = [];
  let market = "";
  for (const s of all) {
    let m: RegExpMatchArray | null;
    if ((m = s.match(/^Options?: (.+?)\.?$/))) {
      const prices = [...m[1].matchAll(/£(\d+(?:\.\d+)?)/g)].map((x) => Number(x[1]));
      b.options = optionList(prices, opts.recommended ?? null);
    } else if ((m = s.match(/^Confidence (\d+)%/))) b.confidence = Number(m[1]);
    else if (DETAIL_ONLY.some((r) => r.test(s))) rest.push(s);
    else if (MARKET.some((r) => r.test(s))) {
      market += `${s} `;
      rest.push(s);
    } else if (b.why.length < 2 && !/^(?:Your (?:message|answer|photo edit)|Filed by hand)/.test(s)) b.why.push(tidyWhy(s));
    else rest.push(s);
  }
  b.market = market ? marketFrom(market) : null;
  // Engine lines are noise in Details once the points are there; everything else is kept as written.
  const details = rest.filter((s) => !/^Engine: \w+, recommended £\d+(?:\.\d+)?\.?$/.test(s));
  b.details = details.length ? details.join(" ") : null;
  return b;
}

/** Prices as options, each once and cheapest first, with the recommended one marked. */
export function optionList(prices: number[], recommended: number | null): string[] {
  const xs = [...new Set(prices.filter((p) => p > 0).map((p) => Math.round(p * 100) / 100))].sort((a, z) => a - z);
  return xs.map((p) => (recommended != null && Math.abs(p - recommended) < 0.005 ? `${gbp(p)} (recommended)` : gbp(p)));
}

/** Plain words for the engine's strategy, as the reason when nothing else gives one. */
export const STRATEGY_WHY: Record<string, string> = {
  compete: "Priced to sell against what's selling now",
  hold: "Holding near the usual price while the market dips",
  clear: "Value is falling, so priced to sell soon",
  own: "Your own price",
};

interface EngineDecision {
  strategy: string;
  price: number | null;
  options: { price: number }[];
  why: string;
  confidence: number;
  /** The one-line market summary (src/pricing/model.ts), when the engine wrote one. */
  market?: string;
}

/** A price change: the move, the short reason given, the engine's market line, its options and confidence. */
export function priceBrief(i: { oldPrice: number | null | undefined; newPrice: number; why?: string | null; decision?: EngineDecision | null }): Brief {
  const d = i.decision ?? null;
  const fromWhy = briefFromText(i.why, { recommended: d?.price ?? i.newPrice });
  const engine = d ? briefFromText(d.why, { recommended: d.price }) : emptyBrief();
  // The caller's reason may repeat the engine's (older tools pasted it in): only sentences the engine didn't write count.
  const engineSaid = new Set(sentences(d?.why).map((s) => tidyWhy(s).toLowerCase()));
  const why = fromWhy.why.filter((s) => !engineSaid.has(s.toLowerCase()));
  const strategyWhy = d && STRATEGY_WHY[d.strategy];
  return {
    change: priceChange(i.oldPrice, i.newPrice),
    why: why.length ? why.slice(0, 2) : strategyWhy ? [strategyWhy] : engine.why.slice(0, 1),
    market: d?.market ?? engine.market ?? fromWhy.market,
    options: d ? optionList([...(d.price != null ? [d.price] : []), ...d.options.map((o) => o.price)], d.price) : fromWhy.options,
    confidence: d ? Math.round(d.confidence * 100) : fromWhy.confidence,
    details: sentences([d?.why, fromWhy.details].filter(Boolean).join("\n")).join(" ") || null,
  };
}

/** The headline change of any proposal, from its payload. */
export function changeFor(kind: string, a: any): string | null {
  a = a ?? {};
  switch (kind) {
    case "price":
      return Number(a.newPrice) > 0 ? priceChange(a.oldPrice, Number(a.newPrice)) : null;
    case "best_offer_response": {
      const offer = Number(a.offerPrice);
      const asking = a.listPrice != null ? ` on ${gbp(Number(a.listPrice))}` : "";
      if (a.action === "accept") return `Accept ${gbp(offer)}${asking}`;
      if (a.action === "decline") return `Decline ${gbp(offer)}${asking}`;
      return `Counter ${gbp(offer)} with ${gbp(Number(a.counterPrice))}${asking ? ` (asking${asking.slice(3)})` : ""}`;
    }
    case "promote":
      if (a.action === "end") return `End the ${a.currentRate != null ? `${a.currentRate}% ` : ""}ad`;
      if (a.action === "lower") return `Ad rate ${a.currentRate}% → ${a.rate}%`;
      return `Promote at ${a.rate}%${a.payback?.adFee != null ? ` (fee ${gbp(a.payback.adFee)}, only if it sells through the ad)` : ""}`;
    case "offer_to_watchers":
      return `${a.percent}% off to interested buyers: ${gbp(Number(a.price))} → ${gbp(Number(a.offerPrice))}`;
    case "revise": {
      const parts = [a.title && "title", a.description && "description", a.itemSpecifics && "item specifics"].filter(Boolean);
      const offer = typeof a.bestOfferEnabled === "boolean" ? `Best Offer ${a.bestOfferEnabled ? "on" : "off"}` : "";
      return [parts.length ? `New ${parts.join(", ")}` : "", offer].filter(Boolean).join(", ") || null;
    }
    case "photos": {
      const n = Array.isArray(a.photos) ? a.photos.length : 0;
      return `${n} photo${n === 1 ? "" : "s"}, ${Number(a.uploads ?? 0)} new or edited`;
    }
    case "create_listing":
      return a.price != null ? `List at ${gbp(Number(a.price))}${a.collectionOnly ? ", collection only" : ""}` : null;
    case "policy":
      return a.proposed?.periodDays ? `Returns within ${a.proposed.periodDays} days, buyer pays return postage` : null;
    default:
      return null;
  }
}

/** Reasons the app writes for the owner's own drafts: nothing to explain. */
const OWN = /^(?:Your (?:message|answer)\.|Your photo edit:|Filed by hand on Sandbox)/;

/**
 * The brief of any proposal: the one filed with it (payload.brief) or, for older ones, one read out of its reason.
 * The change line always comes from the payload, so an edit to a draft (a counter price) shows.
 */
export function briefFor(p: { kind: string; payload: any; reason: string | null }): Brief {
  const a = p.payload ?? {};
  const stored = a.brief && typeof a.brief === "object" ? (a.brief as Partial<Brief>) : null;
  const base: Brief = stored
    ? { ...emptyBrief(), ...stored, why: stored.why ?? [], options: stored.options ?? [] }
    : p.reason && OWN.test(p.reason)
      ? emptyBrief()
      : p.kind === "price" && Number(a.newPrice) > 0
        ? { ...briefFromText(p.reason, { recommended: Number(a.newPrice) }), change: null }
        : briefFromText(p.reason);
  return { ...base, change: changeFor(p.kind, a) ?? base.change };
}

/** The points as labelled lines, in reading order. */
export function briefPoints(b: Brief, opts: { change?: boolean } = {}): { label: string; text: string }[] {
  const out: { label: string; text: string }[] = [];
  if (b.change && opts.change !== false) out.push({ label: "Change", text: b.change });
  if (b.why.length) out.push({ label: "Why", text: b.why.join("; ") });
  if (b.market) out.push({ label: "Market", text: b.market });
  if (b.options.length > 1) out.push({ label: "Options", text: b.options.join(" · ") });
  if (b.confidence != null) out.push({ label: "Confidence", text: `${b.confidence}%` });
  return out;
}

/** A push body: the points as short lines, no details. */
export function briefText(b: Brief, extra: string[] = []): string {
  return [...briefPoints(b).map((x) => `${x.label}: ${x.text}`), ...extra].join("\n");
}

/**
 * A to-do's detail as points: one per line, or per sentence for a single long paragraph. The first few are shown;
 * the rest go behind "Details". Raw diagnostics (after the marker) stay separate and whole. Lines starting with
 * WARNING_MARK come out as `warnings`, shown first as a callout in the Inbox.
 */
export const WARNING_MARK = "\u26a0 ";
export function todoPoints(
  detail: string,
  mark = "--- diagnostics ---",
  show = 3,
): { points: string[]; more: string[]; diagnostics: string | null; warnings?: string[] } {
  const cut = detail.indexOf(mark);
  const raw = cut >= 0 ? detail.slice(0, cut) : detail;
  const diagnostics = cut >= 0 ? detail.slice(cut + mark.length).trim() || null : null;
  const isWarning = (l: string) => l.trim().startsWith(WARNING_MARK.trim());
  const warnings = raw.split("\n").filter(isWarning).map((l) => l.trim().slice(WARNING_MARK.trim().length).trim()).filter(Boolean);
  const words = raw.split("\n").filter((l) => !isWarning(l)).join("\n");
  const lines = words.split("\n").map((l) => l.trim()).filter(Boolean);
  const all = lines.length > 1 ? [...new Set(lines)] : sentences(words);
  return { points: all.slice(0, show), more: all.slice(show), diagnostics, ...(warnings.length ? { warnings } : {}) };
}
