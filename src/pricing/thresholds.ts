// A listing's Best Offer thresholds, moved with its price (docs/pricing-engine.md, "Offer thresholds"). eBay
// refuses a price change that leaves the auto-accept or auto-decline price at or above the new Buy It Now price
// ("The amount that will be automatically declined can't be greater than or equal to the Buy It Now price"), so a
// price change carries both thresholds with it, in the same revise call (src/ebay/write.ts). The seller's own settings are kept
// as a share of the price: an auto-accept at 90% of the old price is 90% of the new one. Never below the floor,
// and always auto-decline < auto-accept < price, as eBay requires. Pure: no I/O.

import { num } from "../util";

export interface OfferThresholds {
  /** ListingDetails.BestOfferAutoAcceptPrice, or null when the listing has none. */
  autoAccept: number | null;
  /** ListingDetails.MinimumBestOfferPrice (auto-decline below this), or null when the listing has none. */
  autoDecline: number | null;
}

export interface ListingOfferSettings extends OfferThresholds {
  /** The listing's price on eBay now. */
  price: number | null;
  currency: string;
}

/** What a price change does to the thresholds: the new ones to send, none to send, or a reason it can't go ahead. */
export type ThresholdPlan = { send: false } | { send: true; thresholds: OfferThresholds; currency: string; note: string } | { blocked: string };

const pence = (x: number) => Math.round(x * 100);
const pounds = (p: number) => p / 100;
const money = (x: number) => `£${x.toFixed(2)}`;

/** The Best Offer settings GetItem returns for one of the seller's own listings (ListingDetails is only shown to the seller). */
export function offerSettingsOf(item: any): ListingOfferSettings {
  const ld = item?.ListingDetails ?? {};
  const price = item?.StartPrice ?? item?.BuyItNowPrice ?? item?.SellingStatus?.CurrentPrice;
  const positive = (x: unknown) => {
    const n = num(x);
    return n != null && n > 0 ? n : null;
  };
  return {
    autoAccept: positive(ld.BestOfferAutoAcceptPrice),
    autoDecline: positive(ld.MinimumBestOfferPrice),
    price: positive(price),
    currency: String(price?.["@_currencyID"] ?? ld.BestOfferAutoAcceptPrice?.["@_currencyID"] ?? ld.MinimumBestOfferPrice?.["@_currencyID"] ?? "GBP"),
  };
}

/**
 * The thresholds to send with a new price. Each keeps its share of the old price (rounded down to the penny), is
 * raised to the floor if it would fall below it, and is kept under the new price (auto-accept a penny under at most,
 * auto-decline a penny under the auto-accept). Blocked when that can't be done without going under the floor.
 */
export function planThresholds(s: ListingOfferSettings, newPrice: number, floor: number | null): ThresholdPlan {
  if (s.autoAccept == null && s.autoDecline == null) return { send: false };
  const np = pence(newPrice);
  const fl = floor != null && floor > 0 ? pence(floor) : 0;
  const old = s.price != null ? pence(s.price) : null;
  // The owner's share of the price; without the old price the threshold is kept as it is, then clamped.
  const scale = (t: number) => (old ? Math.floor((pence(t) * np) / old) : pence(t));

  let accept = s.autoAccept != null ? scale(s.autoAccept) : null;
  let decline = s.autoDecline != null ? scale(s.autoDecline) : null;
  // With both set, the auto-accept stays at least a penny over the floor, so the auto-decline fits at the floor.
  if (accept != null) accept = Math.min(Math.max(accept, fl + (decline != null && fl > 0 ? 1 : 0)), np - 1);
  if (decline != null) decline = Math.min(Math.max(decline, fl), (accept ?? np) - 1);

  const below = (x: number | null) => x != null && (x < fl || x <= 0);
  if (fl >= np || below(accept) || below(decline)) {
    const which = [s.autoAccept != null && "auto-accept", s.autoDecline != null && "auto-decline"].filter(Boolean).join(" and ");
    return {
      blocked: `this listing has a Best Offer ${which} price, which eBay needs below the new price of ${money(newPrice)}, and your floor of ${money(floor ?? 0)} doesn't leave room for ${s.autoAccept != null && s.autoDecline != null ? "them" : "it"}`,
    };
  }
  const thresholds = { autoAccept: accept != null ? pounds(accept) : null, autoDecline: decline != null ? pounds(decline) : null };
  const moved = [
    thresholds.autoAccept != null && `auto-accept ${money(s.autoAccept!)} to ${money(thresholds.autoAccept)}`,
    thresholds.autoDecline != null && `auto-decline ${money(s.autoDecline!)} to ${money(thresholds.autoDecline)}`,
  ].filter(Boolean);
  return { send: true, thresholds, currency: s.currency, note: `Best Offer ${moved.join(", ")}` };
}

/** Whether a floor this close to the new price could block the change (only then is the listing looked up early). */
export const floorMayBlock = (newPrice: number, floor: number | null | undefined) => floor != null && floor > 0 && pence(floor) > pence(newPrice) - 2;

/** What a price label says about the thresholds (the push; web/src/screens.tsx says the same on the label). */
export const OFFER_THRESHOLDS_NOTE = "Any Best Offer auto-accept and auto-decline prices move with it, keeping their share of the price and never below your floor.";
