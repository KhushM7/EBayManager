import { describe, expect, it } from "vitest";
import { briefFor, briefFromText, briefPoints, briefText, changeFor, marketFrom, priceBrief, priceChange, sentences, tidyWhy, todoPoints } from "../src/brief";

// The short version of every Inbox suggestion (src/brief.ts): a few points instead of a block of text.

/** A real price label's reason from before briefs: the ladder's note, the review's text and the engine's, pasted twice. */
const SURFACE_DOCK =
  "Seen (27 views in 7 days) but nobody is watching after 155 days: check the price. Compete: Buyers paid: 60 sales in the same condition at £1.77 to £75.00. The cheapest listing (£3.89) is below the cheaper end of those (£5.00), so this holds at £4.99 rather than chasing it down. 151 close or different-condition sales set aside, as there are sales in the same condition. Options: £4.99, £5.60. Confidence 52%.\nEngine: compete, recommended £4.99. Buyers paid: 60 sales in the same condition at £1.77 to £75.00. The cheapest listing (£3.89) is below the cheaper end of those (£5.00), so this holds at £4.99 rather than chasing it down. 151 close or different-condition sales set aside, as there are sales in the same condition.";

describe("sentences", () => {
  it("splits lines and sentences, cuts strategy prefixes and keeps each sentence once", () => {
    const s = sentences(SURFACE_DOCK);
    expect(s.filter((x) => x.startsWith("Buyers paid"))).toHaveLength(1);
    expect(s.filter((x) => x.includes("set aside"))).toHaveLength(1);
    expect(s).toContain("Engine: compete, recommended £4.99.");
    expect(s.some((x) => x.startsWith("Compete:"))).toBe(false);
  });
  it("doesn't split prices or initials", () => {
    expect(sentences("Sold at £1.77 by J.R.R. Tolkien fans. Next one.")).toEqual(["Sold at £1.77 by J.R.R. Tolkien fans.", "Next one."]);
  });
});

describe("old proposals: the reason read into points", () => {
  it("the Surface Dock price label: short points, no repeats, the workings in Details", () => {
    const b = briefFor({ kind: "price", payload: { oldPrice: 5.46, newPrice: 4.99, flags: [] }, reason: SURFACE_DOCK });
    expect(b.change).toBe("£5.46 → £4.99 (−9%)");
    expect(b.why).toEqual(["27 views this week but no watchers after 155 days"]);
    expect(b.market).toBe("60 sold in this condition at £1.77–£75.00, most from £5.00; cheapest live listing £3.89 (not chasing it)");
    expect(b.options).toEqual(["£4.99 (recommended)", "£5.60"]);
    expect(b.confidence).toBe(52);
    expect(b.details).toContain("151 close or different-condition sales set aside");
    expect(b.details).not.toContain("Engine: compete");
    // Each sentence of the engine's reason once in Details, not twice.
    expect(b.details!.match(/Buyers paid/g)).toHaveLength(1);
    expect(briefText(b)).toBe(
      [
        "Change: £5.46 → £4.99 (−9%)",
        "Why: 27 views this week but no watchers after 155 days",
        "Market: 60 sold in this condition at £1.77–£75.00, most from £5.00; cheapest live listing £3.89 (not chasing it)",
        "Options: £4.99 (recommended) · £5.60",
        "Confidence: 52%",
      ].join("\n"),
    );
  });

  it("a one-line reason is the why, with nothing in Details", () => {
    const b = briefFor({ kind: "revise", payload: { title: "The Hobbit Paperback 2012" }, reason: "Adds publisher, year and condition to the title; buyers search for these." });
    expect(b.change).toBe("New title");
    expect(b.why).toEqual(["Adds publisher, year and condition to the title; buyers search for these"]);
    expect(b.details).toBeNull();
  });

  it("a long reason keeps two sentences as the why and the rest in Details", () => {
    const b = briefFromText("One. Two. Three. Four.");
    expect(b.why).toEqual(["One", "Two"]);
    expect(b.details).toBe("Three. Four.");
  });

  it("the owner's own drafts have nothing to explain", () => {
    expect(briefFor({ kind: "new_message", payload: {}, reason: "Your message." }).why).toEqual([]);
    expect(briefFor({ kind: "best_offer_response", payload: { action: "accept", offerPrice: 10, listPrice: 12 }, reason: "Your answer." }).why).toEqual([]);
  });

  it("an offer answer: the market sentence becomes the Market line", () => {
    const b = briefFor({
      kind: "best_offer_response",
      payload: { action: "counter", offerPrice: 9, listPrice: 12, counterPrice: 10.5 },
      reason: "£9.00 is below what carrying on is worth (about £10.20, listing at £11.99 and waiting for a buyer). Counter at £10.50. Market: Sales clear at £11.50 (usual £12.00), 4 listed, about 2.1 weeks of supply.",
    });
    expect(b.change).toBe("Counter £9.00 with £10.50 (asking £12.00)");
    expect(b.why[0]).toBe("£9.00 is below what carrying on is worth (about £10.20, listing at £11.99 and waiting for a buyer)");
    expect(b.market).toBe("Sales clear at £11.50 (usual £12.00), 4 listed, about 2.1 weeks of supply");
  });
});

describe("new proposals: built from the engine's decision", () => {
  const decision = {
    strategy: "compete",
    price: 4.99,
    options: [{ price: 4.59 }, { price: 4.99 }, { price: 5.39 }],
    why: "Buyers paid: 60 sales in the same condition at £1.77 to £75.00. The cheapest listing (£3.89) is below the cheaper end of those (£5.00), so this holds at £4.99 rather than chasing it down. 151 close or different-condition sales set aside, as there are sales in the same condition.",
    confidence: 0.52,
    market: "60 sold in this condition at £1.77–£75.00, most from £5.00; cheapest live listing £3.89 (not chasing it)",
  };

  it("a price change: the given reason once, the engine's market, options and confidence", () => {
    const b = priceBrief({ oldPrice: 5.46, newPrice: 4.99, why: "Seen (27 views in 7 days) but nobody is watching after 155 days: check the price.", decision });
    expect(briefPoints(b).map((p) => `${p.label}: ${p.text}`)).toEqual([
      "Change: £5.46 → £4.99 (−9%)",
      "Why: 27 views this week but no watchers after 155 days",
      `Market: ${decision.market}`,
      "Options: £4.59 · £4.99 (recommended) · £5.39",
      "Confidence: 52%",
    ]);
    expect(b.details).toContain("set aside");
  });

  it("a reason that only repeats the engine falls back to the strategy in plain words", () => {
    const b = priceBrief({ oldPrice: 5.46, newPrice: 4.99, why: decision.why, decision });
    expect(b.why).toEqual(["Priced to sell against what's selling now"]);
  });

  it("an engine without a market line still gets one from its reason", () => {
    const b = priceBrief({ oldPrice: 6, newPrice: 5.5, why: null, decision: { ...decision, market: undefined } });
    expect(b.market).toBe(decision.market);
  });

  it("stored briefs are used as filed, with the change line from the payload", () => {
    const brief = priceBrief({ oldPrice: 5.46, newPrice: 4.99, why: "Short reason.", decision });
    const b = briefFor({ kind: "price", payload: { oldPrice: 5.46, newPrice: 4.99, brief }, reason: "anything" });
    expect(b).toEqual(brief);
  });
});

describe("the change line for each kind", () => {
  it("reads the payload", () => {
    expect(priceChange(null, 4.99)).toBe("£4.99");
    expect(priceChange(10, 11)).toBe("£10.00 → £11.00 (+10%)");
    expect(changeFor("best_offer_response", { action: "accept", offerPrice: 10, listPrice: 12 })).toBe("Accept £10.00 on £12.00");
    expect(changeFor("best_offer_response", { action: "decline", offerPrice: 4, listPrice: 12 })).toBe("Decline £4.00 on £12.00");
    expect(changeFor("promote", { action: "promote", rate: 2.5, payback: { adFee: 0.3 } })).toBe("Promote at 2.5% (fee £0.30, only if it sells through the ad)");
    expect(changeFor("promote", { action: "lower", rate: 2, currentRate: 4 })).toBe("Ad rate 4% → 2%");
    expect(changeFor("promote", { action: "end", currentRate: 3 })).toBe("End the 3% ad");
    expect(changeFor("offer_to_watchers", { percent: 5, price: 20, offerPrice: 19 })).toBe("5% off to interested buyers: £20.00 → £19.00");
    expect(changeFor("revise", { itemSpecifics: { Brand: ["X"] }, bestOfferEnabled: true })).toBe("New item specifics, Best Offer on");
    expect(changeFor("photos", { photos: [1, 2, 3], uploads: 1 })).toBe("3 photos, 1 new or edited");
    expect(changeFor("create_listing", { price: 120, collectionOnly: true })).toBe("List at £120.00, collection only");
    expect(changeFor("message", {})).toBeNull();
  });

  it("promotion: the reason splits into why, market and details", () => {
    const b = briefFor({
      kind: "promote",
      payload: { action: "promote", rate: 2.5, payback: { adFee: 0.3 } },
      reason: "Not being seen: only 3 views in 7 days and nobody watching after 20 days. A crowded market: 4.2 weeks of supply. A 2.5% general ad (paid only if it sells through the ad: £0.30) puts it in front of more buyers, and on the engine's figures adds about £1.20 in expected value. eBay suggests 5%.",
    });
    expect(b.why).toEqual([
      "Not being seen: only 3 views in 7 days and nobody watching after 20 days",
      "A 2.5% general ad (paid only if it sells through the ad: £0.30) puts it in front of more buyers, and on the engine's figures adds about £1.20 in expected value",
    ]);
    expect(b.market).toBe("Crowded: 4.2 weeks of supply");
    expect(b.details).toContain("eBay suggests 5%");
  });
});

describe("helpers", () => {
  it("tidyWhy drops the ladder's instruction", () => {
    expect(tidyWhy("3 watching, an offer already went out, and still no sale: check the price.")).toBe("3 watching, an offer already went out, and still no sale");
  });
  it("marketFrom reads the other engine reasons", () => {
    expect(marketFrom("Priced just under the cheapest of 12 listings in the same condition (£8.50), to be the one bought next. Buyers paid: 9 sales in the same condition at £7.00 to £12.00.")).toBe(
      "9 sold in this condition at £7.00–£12.00; priced just under the cheapest of 12 live (£8.50)",
    );
    expect(marketFrom("One sale in the same condition at £20.00, and nothing listed to compete with, so it's priced at what buyers pay.")).toBe("1 sold in this condition at £20.00; nothing listed to compete with");
    expect(marketFrom("Nothing about the market here.")).toBeNull();
  });
  it("to-do details: lines or sentences as points, the rest and diagnostics apart", () => {
    expect(todoPoints("One. Two. Three. Four.")).toEqual({ points: ["One.", "Two.", "Three."], more: ["Four."], diagnostics: null });
    expect(todoPoints("Line one\nLine two\n--- diagnostics ---\nraw")).toEqual({ points: ["Line one", "Line two"], more: [], diagnostics: "raw" });
    // A warning line comes out on its own, ahead of the steps, which keep all three places.
    expect(todoPoints("\u26a0 Mind this.\n1. One\n2. Two\n3. Three")).toEqual({ points: ["1. One", "2. Two", "3. Three"], more: [], diagnostics: null, warnings: ["Mind this."] });
  });
});
