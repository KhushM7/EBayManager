// Every eBay call the app may make (docs/security.md, "eBay calls the app may make"). Anything else is refused
// before it leaves the app. Changing this list is a security change: update security.md with it.

/** Trading verbs that only read. Callable through trading(). */
export const TRADING_READ = new Set(["GetMyeBaySelling", "GetItem", "GetMemberMessages", "GetMyMessages", "GetBestOffers", "GetUser", "GeteBayOfficialTime"]);

/** Trading verbs that check without changing anything. Only src/ebay/write.ts sends these. */
export const TRADING_CHECK = new Set(["VerifyAddFixedPriceItem"]);

/** Trading verbs that change eBay. Only the write gate sends these, after approval. */
export const TRADING_WRITE = new Set([
  "ReviseFixedPriceItem",
  "AddFixedPriceItem",
  "EndFixedPriceItem",
  "RelistFixedPriceItem",
  "AddMemberMessageRTQ",
  "RespondToBestOffer",
  "UploadSiteHostedPictures",
]);

/** REST calls by method and path prefix: reads and the token endpoint. REST writes are listed separately below and made only by the write gate. */
const REST: { method: string; prefix: string }[] = [
  { method: "POST", prefix: "/identity/v1/oauth2/token" },
  { method: "GET", prefix: "/sell/fulfillment/v1/order" },
  { method: "GET", prefix: "/sell/analytics/v1/traffic_report" },
  { method: "GET", prefix: "/sell/account/v1/fulfillment_policy" },
  { method: "GET", prefix: "/sell/account/v1/return_policy" },
  { method: "GET", prefix: "/sell/account/v1/payment_policy" },
  { method: "GET", prefix: "/buy/browse/v1/item_summary/search" },
  { method: "GET", prefix: "/buy/browse/v1/item/" },
  { method: "GET", prefix: "/commerce/taxonomy/v1/" },
  { method: "GET", prefix: "/sell/marketing/v1/ad_campaign" },
  { method: "POST", prefix: "/sell/recommendation/v1/find" },
  { method: "GET", prefix: "/commerce/notification/v1/public_key/" },
  // Negotiation API findEligibleItems: listings with watchers eBay will let the seller send an offer to (read only).
  { method: "GET", prefix: "/sell/negotiation/v1/find_eligible_items" },
  // Message API: the seller's conversations with buyers (read only; works once that permission is given).
  { method: "GET", prefix: "/commerce/message/v1/conversation" },
  // Media API getImage: a listing photo's eBay address and expiry, after the gate uploaded it.
  { method: "GET", prefix: "/commerce/media/v1_beta/image/" },
  // Account API v2 getCombinedShippingRules (2026-12-30): the account's combined postage rules, read nightly.
  { method: "GET", prefix: "/sell/account/v2/combined_shipping_rules" },
];

/**
 * REST calls that change eBay. Only the write gate sends these, after approval (src/ebay/write.ts).
 * createImageFromFile (Media API): a new listing's photo, uploaded as bytes to eBay Picture Services while applying an
 * approved create_listing (2026-11-07: eBay retired Trading's UploadSiteHostedPictures on production).
 */
export const REST_WRITE: { method: string; prefix: string }[] = [
  { method: "POST", prefix: "/commerce/media/v1_beta/image/create_image_from_file" },
  // Offers to watchers (2026-11-15): Negotiation API sendOfferToInterestedBuyers, for an approved offer_to_watchers.
  { method: "POST", prefix: "/sell/negotiation/v1/send_offer_to_interested_buyers" },
  // Promoted Listings (2026-11-15), for an approved promote: the app's one general (cost per sale) campaign
  // (createCampaign), and a listing's ad in it (createAdByListingId, updateBid, deleteAd). The same prefix covers
  // all four; nothing else under it is called.
  { method: "POST", prefix: "/sell/marketing/v1/ad_campaign" },
  { method: "DELETE", prefix: "/sell/marketing/v1/ad_campaign/" },
  // Message API sendMessage (2026-11-24), for an approved new_message: a message the seller wrote.
  { method: "POST", prefix: "/commerce/message/v1/send_message" },
  // Combined postage (2026-12-30), for an approved combined_postage: Account API v2 createFlatShippingRules and
  // updateFlatShippingRules. Nothing else under combined_shipping_rules is called.
  { method: "POST", prefix: "/sell/account/v2/combined_shipping_rules/create_flat_shipping_rules" },
  { method: "POST", prefix: "/sell/account/v2/combined_shipping_rules/update_flat_shipping_rules" },
];

export class CallNotAllowed extends Error {}

export function assertTrading(verb: string, kind: "read" | "any") {
  const ok = kind === "read" ? TRADING_READ.has(verb) : TRADING_READ.has(verb) || TRADING_CHECK.has(verb) || TRADING_WRITE.has(verb);
  if (!ok) throw new CallNotAllowed(`eBay call ${verb} is not on the allowlist${kind === "read" ? " of read calls" : ""}`);
}

/** A REST call must be on the read list, or on the write list when the write gate asks with kind "write". */
export function assertRest(method: string, url: string, kind: "read" | "write" = "read") {
  const path = new URL(url).pathname;
  const list = kind === "write" ? REST_WRITE : REST;
  if (!list.some((r) => r.method === method.toUpperCase() && path.startsWith(r.prefix)))
    throw new CallNotAllowed(`eBay call ${method.toUpperCase()} ${path} is not on the allowlist${kind === "write" ? " of write calls" : ""}`);
}
