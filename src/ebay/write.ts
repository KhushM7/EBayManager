import type { Env } from "../env";
import type { Proposal } from "../proposals";
import { PROMOTION_RATE, RETURNS, WATCHER_OFFER } from "../rules";
import { EbayCallError, esc, getItem, mediaUpload, restWrite, tradingRequest, tradingUpload } from "./trading";
import { getCampaigns, getCombinedShippingRules, getPromotedListings, type CombinedPostageRules } from "./sell";
import { ebayHosts } from "./hosts";
import { isEbayPictureUrl } from "./pictures";
import { structure } from "./inbox";
import { NEW_MESSAGE_PATH, newMessageBody } from "./messages";
import { log, swallow } from "../log";
import { seqId } from "../store/doc";
import { offerSettingsOf, planThresholds, type ThresholdPlan } from "../pricing/thresholds";

// The write gate. This is the only module that may send an eBay write (enforced by test/safety.test.ts).
// It reads the proposal's state from the store itself, so a caller can't talk it into applying something.

export class WriteRefused extends Error {}

export async function writesPaused(env: Env): Promise<boolean> {
  return (await env.store.kv.get("writes_paused")) === "1";
}

export async function setWritesPaused(env: Env, paused: boolean): Promise<void> {
  await env.store.kv.set("writes_paused", paused ? "1" : "0");
}

interface WriteCall {
  call: string;
  /** What is sent, for the audit log: Trading XML, or the JSON of a REST call. */
  xml: string;
  /** A single REST write (Negotiation API), instead of a Trading call. */
  rest?: { method: "POST"; path: string; body: unknown };
  /** A Promoted Listings change: several REST calls, worked out when applied (applyPromotion). */
  promote?: { action: "promote" | "lower" | "end"; rate: number | null };
  /** A combined postage rule and the listings it goes on: worked out when applied (applyCombinedPostage). */
  combined?: CombinedPostagePlan;
}

// --- Combined postage (src/combinedpostage.ts files the proposal; this applies it) ---

/** Where the app keeps the combined postage rule it set, and whether a listing has taken it (kv). */
export const COMBINED_POSTAGE_KEY = "combined_postage";

export interface CombinedPostageState {
  ruleId: string | null;
  ruleType: string | null;
  value: number | null;
  /** True once eBay accepted the rule's id on a listing: only then do new listings carry it from the start. */
  verified: boolean;
  at: number | null;
}

/** The flat rule types the app may set: what each extra item adds, or takes off, the postage. */
export const COMBINED_RULE_TYPES = ["EACH_ADDITIONAL_AMOUNT", "EACH_ADDITIONAL_AMOUNT_OFF", "EACH_ADDITIONAL_PERCENT_OFF"] as const;
export type CombinedRuleType = (typeof COMBINED_RULE_TYPES)[number];
/** The most a rule may add or take off for each extra item, in pounds; a percentage is 0 to 100. */
export const COMBINED_MAX_AMOUNT = 20;
export const COMBINED_RULE_NAME = "EbayManager combined postage";

export interface CombinedPostagePlan {
  action: "create" | "update" | "attach";
  ruleId: string | null;
  ruleType: CombinedRuleType;
  value: number;
  duration: string | null;
  itemIds: string[];
}

/** The payload's plan, checked: the gate refuses anything outside the owner's limits whatever the proposal says. */
export function combinedPlan(a: any): CombinedPostagePlan {
  const action = a?.action === "create" || a?.action === "update" || a?.action === "attach" ? a.action : null;
  if (!action) throw new WriteRefused(`Unknown combined postage action ${a?.action}`);
  const ruleType = COMBINED_RULE_TYPES.find((t) => t === a.ruleType);
  if (!ruleType) throw new WriteRefused(`A combined postage rule must be one of ${COMBINED_RULE_TYPES.join(", ")}, not ${a.ruleType}.`);
  const value = Number(a.value);
  const max = ruleType === "EACH_ADDITIONAL_PERCENT_OFF" ? 100 : COMBINED_MAX_AMOUNT;
  if (!(Number.isFinite(value) && value >= 0 && value <= max)) throw new WriteRefused(`A combined postage rule's figure must be 0 to ${max}, not ${a.value}.`);
  const ruleId = a.ruleId == null || a.ruleId === "" ? null : String(a.ruleId);
  if (ruleId != null && !/^[\w-]{1,40}$/.test(ruleId)) throw new WriteRefused("That isn't an eBay rule id.");
  if (action !== "create" && !ruleId) throw new WriteRefused("Changing or applying a combined postage rule needs its eBay id.");
  const itemIds: string[] = Array.isArray(a.itemIds) ? a.itemIds.map(String) : [];
  if (itemIds.length > 100 || itemIds.some((id) => !/^\d{9,15}$/.test(id))) throw new WriteRefused("A combined postage change names at most 100 listings, by eBay item number.");
  if (action === "attach" && !itemIds.length) throw new WriteRefused("No listings to put the rule on.");
  const duration = typeof a.duration === "string" && /^(DAYS_\d{1,2}|INELIGIBLE)$/.test(a.duration) ? a.duration : null;
  return { action, ruleId, ruleType, value: Math.round(value * 100) / 100, duration, itemIds };
}

const ruleFigure = (type: CombinedRuleType, value: number) =>
  type === "EACH_ADDITIONAL_PERCENT_OFF"
    ? { eachAdditionalPercentOffShippingCost: value }
    : { [type === "EACH_ADDITIONAL_AMOUNT" ? "eachAdditionalAmount" : "eachAdditionalAmountOffShippingCost"]: { currency: "GBP", value: value.toFixed(2) } };

/** The body of createFlatShippingRules or updateFlatShippingRules (Account API v2) for one rule. */
export function flatRuleBody(x: CombinedPostagePlan) {
  return {
    ...(x.duration ? { combinedDuration: x.duration } : {}),
    flatShippingRule: {
      combinedShippingRuleType: x.ruleType,
      combinedShippingRules: [{ ...(x.action === "update" ? { combinedShippingRuleId: x.ruleId } : {}), combinedShippingRuleName: COMBINED_RULE_NAME, ...ruleFigure(x.ruleType, x.value) }],
    },
  };
}

/** The rule eBay made: by the app's name, else the one with this type and figure. */
export function findRule(rules: CombinedPostageRules, x: Pick<CombinedPostagePlan, "ruleType" | "value">): string | null {
  if (rules.flatType && rules.flatType !== x.ruleType) return null;
  const figure = (r: CombinedPostageRules["flat"][number]) => (x.ruleType === "EACH_ADDITIONAL_AMOUNT" ? r.eachAdditional : x.ruleType === "EACH_ADDITIONAL_AMOUNT_OFF" ? r.amountOff : r.percentOff);
  const same = rules.flat.filter((r) => figure(r) != null && Math.abs(figure(r)! - x.value) < 0.005);
  return (same.find((r) => r.name === COMBINED_RULE_NAME) ?? same[same.length - 1])?.id ?? null;
}

const SHIPPING_OPTION_FIELDS = new Set(["ShippingService", "ShippingServiceCost", "ShippingServiceAdditionalCost", "ShippingServicePriority", "FreeShipping", "ExpeditedService", "ShippingTimeMin", "ShippingTimeMax"]);
const listOf = (x: unknown): any[] => (x == null ? [] : Array.isArray(x) ? x : [x]);
const money = (v: any): string | null => {
  const n = Number(typeof v === "object" && v != null ? v["#text"] : v);
  return Number.isFinite(n) ? n.toFixed(2) : null;
};

/**
 * A listing's postage details sent back as eBay has them, with the combined postage rule set
 * (ShippingDetails.ShippingDiscountProfileID). eBay drops any postage detail left out of a revision, so only a
 * listing whose postage the app can copy whole is revised: flat UK postage, no international services, no postage
 * policy. Anything else is left for the owner to do by hand, with the reason.
 */
export function postageRevision(item: any, ruleId: string): { xml: string } | { skip: string } {
  if (item?.ShipToLocations === "None") return { skip: "collection only, so no postage to combine" };
  if (item?.SellerProfiles?.SellerShippingProfile) return { skip: `on the postage policy "${String(item.SellerProfiles.SellerShippingProfile.ShippingProfileName ?? "?")}": add the rule to that policy in Business policies` };
  const sd = item?.ShippingDetails;
  if (!sd) return { skip: "eBay showed no postage details" };
  if (String(sd.ShippingType ?? "") !== "Flat") return { skip: `its postage is ${String(sd.ShippingType ?? "not set")}, not flat rate` };
  if (listOf(sd.InternationalShippingServiceOption).length) return { skip: "it has international postage, which the app doesn't copy" };
  if (sd.RateTableDetails) return { skip: "it uses a postage rate table" };
  const options = listOf(sd.ShippingServiceOptions);
  if (!options.length) return { skip: "it has no postage service" };
  const parts: string[] = [];
  for (const o of options) {
    const unknown = Object.keys(o ?? {}).filter((k) => !SHIPPING_OPTION_FIELDS.has(k));
    if (unknown.length) return { skip: `its postage has settings the app doesn't copy (${unknown.join(", ")})` };
    const cost = money(o.ShippingServiceCost);
    if (!o.ShippingService || cost == null) return { skip: "a postage service has no cost" };
    const extra = money(o.ShippingServiceAdditionalCost);
    parts.push(
      `<ShippingServiceOptions><ShippingServicePriority>${Number(o.ShippingServicePriority ?? parts.length + 1)}</ShippingServicePriority><ShippingService>${esc(String(o.ShippingService))}</ShippingService><ShippingServiceCost currencyID="GBP">${cost}</ShippingServiceCost>${extra != null ? `<ShippingServiceAdditionalCost currencyID="GBP">${extra}</ShippingServiceAdditionalCost>` : ""}${String(o.FreeShipping) === "true" ? "<FreeShipping>true</FreeShipping>" : ""}</ShippingServiceOptions>`,
    );
  }
  const excluded = listOf(sd.ExcludeShipToLocation).map((l) => `<ExcludeShipToLocation>${esc(String(l))}</ExcludeShipToLocation>`).join("");
  const promo = String(sd.PromotionalShippingDiscount ?? "") === "true" ? "<PromotionalShippingDiscount>true</PromotionalShippingDiscount>" : "";
  return {
    xml: `<Item><ItemID>${esc(String(item.ItemID))}</ItemID><ShippingDetails><ShippingType>Flat</ShippingType>${parts.join("")}${excluded}<ShippingDiscountProfileID>${esc(ruleId)}</ShippingDiscountProfileID>${promo}</ShippingDetails></Item>`,
  };
}

/** The listing's combined postage rule on eBay, or null (eBay shows 0 for none). */
export const listingRuleId = (item: any): string | null => {
  const v = item?.ShippingDetails?.ShippingDiscountProfileID;
  return v == null || String(v) === "0" || String(v) === "" ? null : String(v);
};

/** The app's own Promoted Listings campaign: general (cost per sale), one for every listing it promotes. */
export const CAMPAIGN_NAME = "EBayManager general";

const bestOfferXml = (on: unknown) =>
  typeof on === "boolean" ? `<BestOfferDetails><BestOfferEnabled>${on}</BestOfferEnabled></BestOfferDetails>` : "";

const cdata = (s: string) => `<![CDATA[${s.replace(/]]>/g, "]]]]><![CDATA[>")}]]>`;

/**
 * A price change's Best Offer thresholds, sent in the same ReviseFixedPriceItem call (src/pricing/thresholds.ts):
 * ListingDetails.BestOfferAutoAcceptPrice and ListingDetails.MinimumBestOfferPrice, each with its currency.
 */
function thresholdsXml(t: unknown): string {
  const x = t as { autoAccept?: unknown; autoDecline?: unknown; currency?: unknown } | null;
  if (!x || typeof x !== "object") return "";
  const cur = esc(String(x.currency ?? "GBP"));
  const amount = (tag: string, v: unknown) => (Number(v) > 0 ? `<${tag} currencyID="${cur}">${Number(v).toFixed(2)}</${tag}>` : "");
  const inner = amount("BestOfferAutoAcceptPrice", x.autoAccept) + amount("MinimumBestOfferPrice", x.autoDecline);
  return inner ? `<ListingDetails>${inner}</ListingDetails>` : "";
}

/**
 * What a new price does to this listing's Best Offer thresholds, from eBay's own copy of the listing (GetItem, a
 * read) and the floor. If eBay can't be read, nothing is sent with the price (as before), and eBay itself refuses
 * a change it can't make.
 */
export async function priceThresholdPlan(env: Env, itemId: string, newPrice: number): Promise<ThresholdPlan> {
  const item = await getItem(env, itemId).catch(swallow(env, "price.offer_thresholds_unread", { itemId }));
  if (!item) return { send: false };
  const floor = (await env.store.listings.getSettings(itemId))?.floor_price ?? null;
  return planThresholds(offerSettingsOf(item), newPrice, floor);
}

function specificsXml(specifics: Record<string, string | string[]> | undefined): string {
  if (!specifics || !Object.keys(specifics).length) return "";
  const lists = Object.entries(specifics).map(
    ([name, values]) =>
      `<NameValueList><Name>${esc(name)}</Name>${[values].flat().map((v) => `<Value>${esc(String(v))}</Value>`).join("")}</NameValueList>`,
  );
  return `<ItemSpecifics>${lists.join("")}</ItemSpecifics>`;
}

/** Stands in for a photo the gate uploads when applying; never sent (ebayWrite refuses a call that still holds one). */
const TO_UPLOAD = "photo-to-upload-";
/** eBay's most photos per listing. */
const MAX_PICTURES = 24;

/**
 * A `photos` proposal's list, in order (main photo first): each entry is an eBay address kept as it is, or the
 * storage key of a new or edited photo, uploaded by the gate. Refuses anything else.
 */
export function photoList(a: any): ({ url: string } | { key: string })[] {
  const list: unknown[] = Array.isArray(a?.photos) ? a.photos : [];
  if (!list.length) throw new WriteRefused("A listing needs at least one photo.");
  if (list.length > MAX_PICTURES) throw new WriteRefused(`eBay allows ${MAX_PICTURES} photos per listing, not ${list.length}.`);
  return list.map((x: any, i) => {
    if (typeof x?.url === "string" && isEbayPictureUrl(x.url)) return { url: x.url };
    if (typeof x?.key === "string" && /^drafts\/draft_[\w-]{1,64}\/[\w-]{1,80}\.jpg$/.test(x.key)) return { key: x.key };
    throw new WriteRefused(`Photo ${i + 1} isn't an eBay picture or a stored photo.`);
  });
}

/** Builds the eBay call for a proposal. Kinds without a builder can be approved but not applied yet. */
export function callFor(p: Pick<Proposal, "kind" | "item_id" | "payload">): WriteCall {
  const a = JSON.parse(p.payload);
  switch (p.kind) {
    case "price":
      return {
        call: "ReviseFixedPriceItem",
        // The listing's Best Offer thresholds move with the price when it has them (filled in by ebayWrite).
        xml: `<Item><ItemID>${esc(p.item_id!)}</ItemID><StartPrice>${Number(a.newPrice).toFixed(2)}</StartPrice>${thresholdsXml(a.offerThresholds)}</Item>`,
      };
    case "revise": {
      const fields = [
        a.title ? `<Title>${esc(a.title)}</Title>` : "",
        a.description ? `<Description>${cdata(a.description)}</Description>` : "",
        specificsXml(a.itemSpecifics),
        bestOfferXml(a.bestOfferEnabled),
      ].join("");
      if (!fields) throw new Error("Revision has no title, description, item specifics or Best Offer setting");
      return { call: "ReviseFixedPriceItem", xml: `<Item><ItemID>${esc(p.item_id!)}</ItemID>${fields}</Item>` };
    }
    case "photos": {
      // A live listing's photos, replaced as a whole list in the order given (eBay's first is the main photo).
      // Only the pictures: the title, description, price and everything else are left out, so eBay keeps them.
      if (!p.item_id) throw new WriteRefused("A photo change needs a listing.");
      const urls = photoList(a).map((x, i) => ("url" in x ? x.url : `${TO_UPLOAD}${i + 1}`));
      return {
        call: "ReviseFixedPriceItem",
        xml: `<Item><ItemID>${esc(p.item_id)}</ItemID><PictureDetails>${urls.map((u) => `<PictureURL>${esc(u)}</PictureURL>`).join("")}</PictureDetails></Item>`,
      };
    }
    case "create_listing": {
      const pictures = (a.pictureUrls ?? []).map((u: string) => `<PictureURL>${esc(u)}</PictureURL>`).join("");
      // eBay rejects collection in person as the only flat-rate service; collection only = no postage, ship nowhere.
      // Collection offered as well as postage is a second, free service.
      const collect = a.collectionOffered
        ? `<ShippingServiceOptions><ShippingServicePriority>2</ShippingServicePriority><ShippingService>UK_CollectInPerson</ShippingService><ShippingServiceCost currencyID="GBP">0.00</ShippingServiceCost></ShippingServiceOptions>`
        : "";
      const shipping = a.collectionOnly
        ? `<ShipToLocations>None</ShipToLocations>`
        : `<ShippingDetails><ShippingType>Flat</ShippingType><ShippingServiceOptions><ShippingServicePriority>1</ShippingServicePriority><ShippingService>UK_RoyalMailSecondClassStandard</ShippingService><ShippingServiceCost currencyID="GBP">${Number(a.shippingCost ?? 0).toFixed(2)}</ShippingServiceCost></ShippingServiceOptions>${collect}${
            // The combined postage rule, once eBay has taken it on a listing (filled in by ebayWrite).
            typeof a.shippingDiscountProfileId === "string" && /^[\w-]{1,40}$/.test(a.shippingDiscountProfileId) ? `<ShippingDiscountProfileID>${esc(a.shippingDiscountProfileId)}</ShippingDiscountProfileID>` : ""
          }</ShippingDetails>`;
      return {
        call: "AddFixedPriceItem",
        xml: `<Item>
  <Title>${esc(a.title)}</Title>
  <Description>${cdata(a.description)}</Description>
  <PrimaryCategory><CategoryID>${esc(String(a.categoryId))}</CategoryID></PrimaryCategory>
  <StartPrice currencyID="GBP">${Number(a.price).toFixed(2)}</StartPrice>
  <ConditionID>${esc(String(a.conditionId))}</ConditionID>
  <Quantity>${Number(a.quantity ?? 1)}</Quantity>
  <Country>GB</Country><Currency>GBP</Currency><Site>UK</Site>
  <PostalCode>${esc(a.postcode)}</PostalCode>
  <DispatchTimeMax>2</DispatchTimeMax><ListingDuration>GTC</ListingDuration><ListingType>FixedPriceItem</ListingType>
  ${bestOfferXml(a.bestOffer === true ? true : undefined)}
  ${pictures ? `<PictureDetails>${pictures}</PictureDetails>` : ""}
  ${specificsXml(a.itemSpecifics)}
  <ReturnPolicy><ReturnsAcceptedOption>ReturnsAccepted</ReturnsAcceptedOption><ReturnsWithinOption>Days_${RETURNS.periodDays}</ReturnsWithinOption><ShippingCostPaidByOption>Buyer</ShippingCostPaidByOption></ReturnPolicy>
  ${shipping}
</Item>`,
      };
    }
    case "message": {
      const body = String(a.body ?? "").trim();
      if (!body) throw new WriteRefused("The reply is empty. Write it in the Inbox before approving.");
      return {
        call: "AddMemberMessageRTQ",
        xml: `<ItemID>${esc(p.item_id!)}</ItemID><MemberMessage><Body>${esc(body.slice(0, 2000))}</Body><ParentMessageID>${esc(
          String(a.parentMessageId),
        )}</ParentMessageID><RecipientID>${esc(String(a.recipientId))}</RecipientID></MemberMessage>`,
      };
    }
    case "new_message": {
      const body = newMessageBody(a, p.item_id);
      if (!body.messageText) throw new WriteRefused("The message is empty. Write it before approving.");
      if (!a.conversationId && !String(a.recipientId ?? "").trim()) throw new WriteRefused("The message has nobody to go to.");
      return { call: "sendMessage", xml: JSON.stringify(body), rest: { method: "POST", path: NEW_MESSAGE_PATH, body } };
    }
    case "best_offer_response": {
      if (a.expiresAt != null && Number(a.expiresAt) < Date.now()) throw new WriteRefused("This offer has expired on eBay, so it can't be answered.");
      const action = a.action === "accept" ? "Accept" : a.action === "decline" ? "Decline" : a.action === "counter" ? "Counter" : null;
      if (!action) throw new WriteRefused(`Unknown offer action ${a.action}`);
      if (action === "Counter" && !(Number(a.counterPrice) > 0)) throw new WriteRefused("A counter-offer needs a price.");
      return {
        call: "RespondToBestOffer",
        xml: `<ItemID>${esc(p.item_id!)}</ItemID><BestOfferID>${esc(String(a.bestOfferId))}</BestOfferID><Action>${action}</Action>${
          a.message ? `<SellerResponse>${esc(String(a.message).slice(0, 250))}</SellerResponse>` : ""
        }${
          action === "Counter"
            ? `<CounterOfferPrice currencyID="GBP">${Number(a.counterPrice).toFixed(2)}</CounterOfferPrice><CounterOfferQuantity>1</CounterOfferQuantity>`
            : ""
        }`,
      };
    }
    case "offer_to_watchers": {
      // The owner's rule, enforced here: a small reminder discount only (WATCHER_OFFER), whatever the proposal says.
      const percent = Number(a.percent);
      if (!(percent >= WATCHER_OFFER.minPercent && percent <= WATCHER_OFFER.maxPercent))
        throw new WriteRefused(`An offer to watchers must be ${WATCHER_OFFER.minPercent === WATCHER_OFFER.maxPercent ? WATCHER_OFFER.minPercent : `${WATCHER_OFFER.minPercent}% to ${WATCHER_OFFER.maxPercent}`}% off, not ${a.percent}%.`);
      if (!p.item_id) throw new WriteRefused("An offer to watchers needs a listing.");
      const body = {
        allowCounterOffer: false,
        message: String(a.message ?? "").slice(0, 2000),
        offerDuration: { unit: "DAY", value: WATCHER_OFFER.durationDays },
        offeredItems: [{ listingId: p.item_id, quantity: 1, discountPercentage: String(percent) }],
      };
      return { call: "sendOfferToInterestedBuyers", xml: JSON.stringify(body), rest: { method: "POST", path: "/sell/negotiation/v1/send_offer_to_interested_buyers", body } };
    }
    case "promote": {
      const action = a.action === "promote" || a.action === "lower" || a.action === "end" ? a.action : null;
      if (!action) throw new WriteRefused(`Unknown promotion action ${a.action}`);
      if (!p.item_id) throw new WriteRefused("A promotion needs a listing.");
      const rate = action === "end" ? null : Number(a.rate);
      if (rate != null && !(rate >= PROMOTION_RATE.min && rate <= PROMOTION_RATE.max))
        throw new WriteRefused(`An ad rate must be ${PROMOTION_RATE.min}% to ${PROMOTION_RATE.max}%, not ${a.rate}%.`);
      return { call: "promote", xml: JSON.stringify({ action, rate, listingId: p.item_id }), promote: { action, rate } };
    }
    case "combined_postage": {
      const plan = combinedPlan(a);
      return { call: "combinedPostage", xml: JSON.stringify(plan), combined: plan };
    }
    default:
      throw new WriteRefused(`Applying ${p.kind} is not built yet`);
  }
}

/**
 * Asks eBay to check a new listing without creating it (VerifyAddFixedPriceItem), so the owner is never asked to
 * approve a listing eBay will reject. Changes nothing on eBay, so it needs no approval. Throws eBay's errors.
 */
export async function verifyNewListing(env: Env, payload: unknown): Promise<{ fees: number }> {
  const { xml } = callFor({ kind: "create_listing", item_id: null, payload: JSON.stringify(payload) });
  const res = await tradingRequest(env, "VerifyAddFixedPriceItem", xml);
  const fees = [res.Fees?.Fee ?? []].flat().reduce((sum: number, f: any) => sum + Number(f.Fee?.["#text"] ?? f.Fee ?? 0), 0);
  return { fees: Math.round(fees * 100) / 100 };
}

/** What went wrong, for the audit log: the message, and for a REST call eBay's status, request id and whole reply. */
const failure = (e: unknown) =>
  e instanceof EbayCallError
    ? `${e.message}\nHTTP ${e.status}${e.requestId ? `, eBay request id ${e.requestId}` : ""}\nRaw reply: ${e.raw || "(empty)"}`
    : e instanceof Error
      ? e.message
      : String(e);

async function audit(env: Env, proposalId: string, call: string, request: string, outcome: string, response: string) {
  // Who approved it (read now, after the decision), what kind of change and for which item, for Activity.
  const p = await env.store.proposals.get(proposalId);
  const at = Date.now();
  await env.store.audit.record(
    {
      at,
      env: env.EBAY_ENV,
      proposal_id: proposalId,
      call,
      request: request.slice(0, 8000),
      response: response.slice(0, 8000),
      outcome,
      actor: p?.decided_by ?? null,
      kind: p?.kind ?? null,
      item_id: p?.item_id ?? null,
    },
    seqId(at),
  );
}

/** Why the gate would refuse right now, before looking at the proposal; null if writes are open. */
export async function gateClosedReason(env: Env): Promise<string | null> {
  if (env.WRITE_MODE !== "approval") return `Writes are off (WRITE_MODE=${env.WRITE_MODE || "unset"})`;
  if (await writesPaused(env)) return "Writes are paused";
  return null;
}

/**
 * Applies an approved proposal to eBay. Refuses (WriteRefused, logged) unless writes are on, not paused,
 * and the proposal is approved, not a dry run, and not already applied. Claims the proposal atomically,
 * so a double tap can't apply it twice.
 */
export async function ebayWrite(env: Env, proposalId: string): Promise<string> {
  const p = (await env.store.proposals.get(proposalId)) as Proposal | null;
  if (!p) throw new WriteRefused("Proposal not found");

  let built: WriteCall;
  try {
    built = callFor(p);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await audit(env, p.id, p.kind, p.payload, "refused", msg);
    throw e instanceof WriteRefused ? e : new WriteRefused(msg);
  }

  const closed = await gateClosedReason(env);
  // The claim is one conditional write: approved and not a dry run -> applying, at most once.
  const claimed = closed ? false : await env.store.proposals.claimForApply(p.id);
  if (closed || !claimed) {
    const reason = closed ?? (p.dry_run ? "Dry-run proposal" : `Proposal is ${p.status}, not approved`);
    await audit(env, p.id, built.call, built.xml, "refused", reason);
    throw new WriteRefused(reason);
  }

  try {
    // A new listing from a draft: its photos go to eBay's picture service first (as uploaded bytes; they never
    // get a public address), then the listing is built with eBay's picture addresses.
    let note = "";
    if (p.kind === "create_listing") {
      const a = JSON.parse(p.payload);
      let extra: Record<string, unknown> = {};
      if (Array.isArray(a.photoKeys) && a.photoKeys.length) {
        const pictures = await uploadPictures(env, p.id, a.photoKeys);
        if (pictures.sandboxDown) note = " (without photos: eBay Sandbox's picture service is down)";
        extra = { pictureUrls: pictures.urls };
      }
      // A new posted listing gets the combined postage rule from the start, once eBay has taken the rule's id on a listing.
      const rule = await env.store.kv.getJson<CombinedPostageState>(COMBINED_POSTAGE_KEY).catch(() => null);
      if (rule?.verified && rule.ruleId && !a.collectionOnly) extra = { ...extra, shippingDiscountProfileId: rule.ruleId };
      if (Object.keys(extra).length) built = callFor({ ...p, payload: JSON.stringify({ ...a, ...extra }) });
    }
    // A live listing's new photo list: only new and edited photos are uploaded; the rest keep their eBay address.
    if (p.kind === "photos") {
      const a = JSON.parse(p.payload);
      const list = photoList(a);
      const keys = list.flatMap((x) => ("key" in x ? [x.key] : []));
      if (keys.length) {
        const up = await uploadPictures(env, p.id, keys);
        // Never revise with fewer photos than were chosen (Sandbox's picture service being down would do that).
        if (up.sandboxDown || up.urls.length !== keys.length) throw new Error("eBay's picture service didn't take the new photos, so the listing wasn't changed");
        let n = 0;
        built = callFor({ ...p, payload: JSON.stringify({ ...a, photos: list.map((x) => ("key" in x ? { url: up.urls[n++] } : x)) }) });
      }
      if (built.xml.includes(TO_UPLOAD)) throw new Error("A photo wasn't uploaded, so the listing wasn't changed");
    }
    // A new price carries the listing's Best Offer thresholds with it: eBay refuses a price at or under either.
    if (p.kind === "price" && p.item_id) {
      const a = JSON.parse(p.payload);
      const plan = await priceThresholdPlan(env, p.item_id, Number(a.newPrice));
      if ("blocked" in plan) throw new Error(`Not sent: ${plan.blocked}. Lower the floor or the Best Offer prices in Seller Hub, or reject this price.`);
      if (plan.send) {
        built = callFor({ ...p, payload: JSON.stringify({ ...a, offerThresholds: { ...plan.thresholds, currency: plan.currency } }) });
        note = ` (${plan.note})`;
      }
    }
    if (built.promote) return await applyPromotion(env, p.id, p.item_id!, built.promote);
    if (built.combined) return await applyCombinedPostage(env, p.id, built.combined);
    if (built.rest) {
      const res = await restWrite(env, built.rest.method, built.rest.path, built.rest.body);
      await audit(env, p.id, built.call, built.xml, "applied", JSON.stringify(res.body).slice(0, 4000));
      return p.kind === "offer_to_watchers" ? watcherOfferSummary(res.body) : `${built.call} ok`;
    }
    const toBuyer = p.kind === "best_offer_response" || p.kind === "message";
    if (toBuyer) await log(env, "info", "inbox.sending", { itemId: p.item_id ?? undefined, proposalId: p.id, detail: built.call });
    const res = await tradingRequest(env, built.call, built.xml);
    if (toBuyer) await log(env, "info", "inbox.ebay_answer", { itemId: p.item_id ?? undefined, proposalId: p.id, detail: `${built.call}: ${String(res.Ack ?? "no ack")}; ${structure(res, 30)}` });
    if (p.kind === "best_offer_response") {
      // eBay can acknowledge the call and still refuse the offer inside it.
      const states = [res.RespondToBestOffer?.BestOffer ?? []].flat().map((o: any) => String(o?.CallStatus ?? ""));
      if (states.some((x) => x && x !== "Success")) throw new Error(`eBay answered the call but refused the offer (${states.join(", ")})`);
      const a = JSON.parse(p.payload);
      await env.store.messages.answered(String(a.bestOfferId), String(a.action), Date.now()).catch(swallow(env, "inbox.mark_answered_failed", { proposalId: p.id }));
    }
    const summary = (res.ItemID ? `${built.call} ok, item ${res.ItemID}` : `${built.call} ok`) + note;
    await audit(env, p.id, built.call, built.xml, "applied", JSON.stringify(res));
    if (p.kind === "photos") {
      const a = JSON.parse(p.payload);
      // The edit's photos are kept for 30 days, then deleted (eBay keeps its own copies), as for a new listing.
      if (typeof a.draftId === "string") await env.store.drafts.setStatus(a.draftId, "published", Date.now(), { published_at: Date.now() }).catch(swallow(env, "photos.draft_close_failed", { proposalId: p.id }));
    }
    if (p.kind === "revise" && p.item_id) {
      const a = JSON.parse(p.payload);
      if (typeof a.title === "string" && a.title) await env.store.listings.retitleSpecs(p.item_id, a.title).catch(() => null);
    }
    if (p.kind === "create_listing" && res.ItemID) {
      const a = JSON.parse(p.payload);
      if (typeof a.draftId === "string") {
        await env.store.drafts.setStatus(a.draftId, "published", Date.now(), { item_id: String(res.ItemID), published_at: Date.now() }).catch(() => null);
        // The draft's published specs (looked up for the exact product) carry over to the live listing, so its
        // first review doesn't pay for the same web search again.
        const d = await env.store.drafts.get(a.draftId).catch(() => null);
        if (d?.specs?.exact && d.specs.specs.length) {
          const itemId = String(res.ItemID);
          const title = String(a.title ?? "");
          await env.store.listings.putSpecs(itemId, title, Date.now(), JSON.stringify({ itemId, title, at: Date.now(), ...d.specs, dropped: 0, costUsd: 0 })).catch(() => null);
        }
      }
      // What the seller does next in Seller Hub (Simple Delivery can't be set through the API): an Inbox to-do, not a write.
      const t = a.afterPublish;
      if (t && typeof t.code === "string" && typeof t.title === "string")
        await env.store.todos
          .sync("listing", { codes: [t.code], itemIds: [String(res.ItemID)] }, [{ code: t.code, kind: "you", itemId: String(res.ItemID), itemTitle: String(a.title ?? ""), title: String(t.title), detail: String(t.detail ?? ""), fingerprint: String(t.title) }], Date.now())
          .catch(() => null);
    }
    return summary;
  } catch (e) {
    // A promotion's own calls are already in the log, each with its outcome.
    if (["best_offer_response", "message", "new_message"].includes(p.kind)) await log(env, "error", "inbox.send_failed", { itemId: p.item_id ?? undefined, proposalId: p.id, detail: built.call, err: e });
    if (!built.promote && !built.combined) await audit(env, p.id, built.call, built.rest ? `${built.rest.method} ${built.rest.path} ${built.xml}` : built.xml, "failed", failure(e));
    throw e;
  }
}

/**
 * What eBay did with an offer to watchers, in words for the label's result and History. Offers to watchers never
 * appear in eBay Messages: each interested buyer gets an offer notification, and eBay's reply lists one offer per
 * buyer it sent to (often fewer than the watchers: only those eBay counts as interested). The duration is eBay's own,
 * which can differ from what was asked (2 days were asked for on 2026-11-26 and eBay recorded 4).
 */
export function watcherOfferSummary(body: unknown): string {
  const offers: any[] = Array.isArray((body as any)?.offers) ? (body as any).offers : [];
  if (!offers.length) return "sendOfferToInterestedBuyers ok, but eBay listed no offers sent";
  const ids = offers.map((o) => String(o?.offerId ?? "?")).join(", ");
  const states = [...new Set(offers.map((o) => String(o?.offerStatus ?? "").toLowerCase()).filter(Boolean))].join(", ");
  const d = offers[0]?.offerDuration;
  const days = d && Number(d.value) > 0 ? `, open ${Number(d.value)} ${String(d.unit ?? "DAY").toLowerCase()}${Number(d.value) === 1 ? "" : "s"}` : "";
  return `Offer sent to ${offers.length} interested buyer${offers.length === 1 ? "" : "s"} (eBay offer ${ids}${states ? `, ${states}` : ""}${days})`;
}

const lastPart = (location: string | null) => (location ? (location.split("?")[0].split("/").filter(Boolean).pop() ?? null) : null);

/**
 * Applies an approved `promote` proposal through eBay's Marketing API, only after the gate's claim. Promote:
 * the listing's ad is created in the app's general campaign (made on first use), or its rate changed if it
 * already has one. Lower: the ad's rate is changed. End: the ad is removed. Each call is in the audit log.
 */
async function applyPromotion(env: Env, proposalId: string, itemId: string, x: { action: "promote" | "lower" | "end"; rate: number | null }): Promise<string> {
  const base = "/sell/marketing/v1/ad_campaign";
  const send = async (call: string, method: "POST" | "DELETE", path: string, body?: unknown) => {
    try {
      const res = await restWrite(env, method, path, body);
      await audit(env, proposalId, call, `${method} ${path} ${body === undefined ? "" : JSON.stringify(body)}`, "applied", res.location ?? JSON.stringify(res.body).slice(0, 2000));
      return res;
    } catch (e) {
      await audit(env, proposalId, call, `${method} ${path} ${body === undefined ? "" : JSON.stringify(body)}`, "failed", failure(e));
      throw e;
    }
  };
  const ad = (await getPromotedListings(env)).find((a) => a.listingId === itemId) ?? null;
  const bid = x.rate == null ? "" : x.rate.toFixed(1);
  const adPath = () => {
    if (!ad?.adId) throw new Error("eBay didn't give this listing's ad id, so its promotion can't be changed here. Change it in Seller Hub.");
    return `${base}/${encodeURIComponent(ad.campaignId)}/ad/${encodeURIComponent(ad.adId)}`;
  };
  if (x.action === "end") {
    if (!ad) return "The listing isn't promoted any more: nothing to end.";
    await send("deleteAd", "DELETE", adPath());
    return `Promotion ended (was ${ad.rate ?? "?"}%)`;
  }
  if (ad) {
    if (ad.rate != null && Math.abs(ad.rate - x.rate!) < 0.01) return `Already promoted at ${ad.rate}%: nothing to change.`;
    await send("updateBid", "POST", `${adPath()}/update_bid`, { bidPercentage: bid });
    return `Ad rate changed from ${ad.rate ?? "?"}% to ${x.rate}%`;
  }
  if (x.action === "lower") return "The listing isn't promoted any more: nothing to lower.";
  let campaignId = (await getCampaigns(env)).find((c) => c.campaignName === CAMPAIGN_NAME && c.fundingModel === "COST_PER_SALE")?.campaignId ?? null;
  if (!campaignId) {
    const made = await send("createCampaign", "POST", base, {
      campaignName: CAMPAIGN_NAME,
      marketplaceId: env.EBAY_MARKETPLACE,
      startDate: new Date().toISOString(),
      fundingStrategy: { fundingModel: "COST_PER_SALE", bidPercentage: bid },
    });
    campaignId = lastPart(made.location) ?? (made.body?.campaignId != null ? String(made.body.campaignId) : null);
    if (!campaignId) throw new Error("eBay created the campaign but didn't say its id. Approve again in a few minutes.");
  }
  await send("createAdByListingId", "POST", `${base}/${encodeURIComponent(campaignId)}/ad`, { listingId: itemId, bidPercentage: bid });
  return `Promoted at ${x.rate}% in "${CAMPAIGN_NAME}"`;
}

/** The listings a combined postage change couldn't revise, for the owner to set by hand (an Inbox to-do). */
export const COMBINED_BY_HAND = "combined_postage_by_hand";

/**
 * Applies an approved `combined_postage` proposal, only after the gate's claim: the flat rule is made or changed
 * (Account API v2), its id read back, and the rule set on each listing named (Trading ReviseFixedPriceItem with
 * the listing's own postage copied whole: postageRevision). A listing that can't be revised safely, or that eBay
 * refuses, is listed in one Inbox to-do with the steps to do it in Seller Hub. Each call is in the audit log.
 */
async function applyCombinedPostage(env: Env, proposalId: string, x: CombinedPostagePlan): Promise<string> {
  const send = async (call: string, path: string, body: unknown) => {
    try {
      const res = await restWrite(env, "POST", path, body);
      await audit(env, proposalId, call, `POST ${path} ${JSON.stringify(body)}`, "applied", `HTTP ${res.status} ${JSON.stringify(res.body).slice(0, 2000)}`);
    } catch (e) {
      await audit(env, proposalId, call, `POST ${path} ${JSON.stringify(body)}`, "failed", failure(e));
      throw e;
    }
  };
  const base = "/sell/account/v2/combined_shipping_rules";
  let ruleId = x.ruleId;
  const words = x.ruleType === "EACH_ADDITIONAL_AMOUNT" ? `each extra item adds £${x.value.toFixed(2)}` : x.ruleType === "EACH_ADDITIONAL_AMOUNT_OFF" ? `£${x.value.toFixed(2)} off the postage for each extra item` : `${x.value}% off the postage for each extra item`;
  const done: string[] = [];
  if (x.action === "create") {
    await send("createFlatShippingRules", `${base}/create_flat_shipping_rules`, flatRuleBody(x));
    // eBay answers 204 with no id: read the rules back to find the one just made.
    ruleId = findRule(await getCombinedShippingRules(env), x);
    if (!ruleId) throw new Error("eBay took the combined postage rule but didn't list it when read back, so it wasn't put on any listing. It will be checked again tonight.");
    done.push(`Combined postage rule made: ${words}`);
  } else if (x.action === "update") {
    await send("updateFlatShippingRules", `${base}/update_flat_shipping_rules`, flatRuleBody(x));
    done.push(`Combined postage rule changed: ${words}`);
  }
  const before = (await env.store.kv.getJson<CombinedPostageState>(COMBINED_POSTAGE_KEY).catch(() => null)) ?? null;
  const state: CombinedPostageState = { ruleId, ruleType: x.ruleType, value: x.value, verified: Boolean(before?.verified && before.ruleId === ruleId), at: Date.now() };
  await env.store.kv.setJson(COMBINED_POSTAGE_KEY, state);

  const byHand: { itemId: string; title: string; why: string }[] = [];
  let set = 0;
  for (const itemId of x.itemIds) {
    let item: any;
    try {
      item = await getItem(env, itemId);
    } catch (e) {
      byHand.push({ itemId, title: itemId, why: `eBay couldn't be read (${e instanceof Error ? e.message.slice(0, 120) : String(e)})` });
      continue;
    }
    const title = String(item?.Title ?? itemId);
    if (listingRuleId(item) === ruleId) continue;
    const r = postageRevision(item, ruleId!);
    if ("skip" in r) {
      byHand.push({ itemId, title, why: r.skip });
      continue;
    }
    try {
      const res = await tradingRequest(env, "ReviseFixedPriceItem", r.xml);
      await audit(env, proposalId, "ReviseFixedPriceItem", r.xml, "applied", JSON.stringify(res).slice(0, 4000));
      set++;
      if (!state.verified) await env.store.kv.setJson(COMBINED_POSTAGE_KEY, Object.assign(state, { verified: true }));
    } catch (e) {
      await audit(env, proposalId, "ReviseFixedPriceItem", r.xml, "failed", failure(e));
      byHand.push({ itemId, title, why: `eBay refused it: ${(e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 200)}` });
    }
  }
  if (x.itemIds.length) done.push(`set on ${set} of ${x.itemIds.length} ${x.itemIds.length === 1 ? "listing" : "listings"}`);
  const now = Date.now();
  await env.store.todos
    .sync(
      "postage",
      { codes: [COMBINED_BY_HAND] },
      byHand.length
        ? [
            {
              code: COMBINED_BY_HAND,
              kind: "you",
              itemId: null,
              itemTitle: null,
              subject: "combined_postage",
              title: `Set combined postage by hand on ${byHand.length} ${byHand.length === 1 ? "listing" : "listings"}`,
              detail: [
                `The app couldn't put the combined postage rule (${words}) on ${byHand.length === 1 ? "this listing" : "these listings"}:`,
                ...byHand.slice(0, 25).map((b) => `- ${b.title}: ${b.why}`),
                "In Seller Hub, open each listing and choose Edit. Under Postage, find Combined postage and choose the rule from the list, then save. A listing on a postage policy: open Business policies, edit the policy, tick the rule under Combined postage discounts and save. Tap Done when they're set.",
              ].join("\n"),
              fingerprint: byHand.map((b) => b.itemId).sort().join(",").slice(0, 2000),
            },
          ]
        : [],
      now,
    )
    .catch(swallow(env, "postage.combined_todo_failed", { proposalId }));
  return `${done.join("; ")}${byHand.length ? `; ${byHand.length} left to set by hand (see the Inbox)` : ""}`.replace(/^./, (c) => c.toUpperCase());
}

/**
 * Uploads a new listing's photos to eBay's picture service, sent as the image bytes, and returns eBay's
 * addresses for them, in order. Only called while applying an approved create_listing or photos change (a live
 * listing's new and edited photos), after the gate's claim.
 * Each upload is in the audit log.
 *
 * Production uses the Media API (createImageFromFile): eBay retired Trading's UploadSiteHostedPictures there
 * (it answered "Resource not found" for the first real listing, and its reference page is gone).
 * eBay publishes no Media API host for Sandbox, so Sandbox keeps UploadSiteHostedPictures and its fallback.
 */
async function uploadPictures(env: Env, proposalId: string, keys: string[]): Promise<{ urls: string[]; sandboxDown?: boolean }> {
  if (!env.photos) throw new Error("Photo storage isn't set up, so the listing's photos can't be sent to eBay");
  const urls: string[] = [];
  for (const [i, key] of keys.slice(0, 24).entries()) {
    const bytes = await env.photos.get(key);
    if (!bytes) throw new Error(`Photo ${i + 1} is missing from storage`);
    const media = ebayHosts(env).media !== null;
    const call = media ? "createImageFromFile" : "UploadSiteHostedPictures";
    const xml = `<PictureName>photo-${i + 1}</PictureName><PictureSet>Supersize</PictureSet>`;
    const sent = media ? `photo-${i + 1}.jpg (${bytes.length} bytes)` : xml;
    try {
      let url: string;
      if (media) url = await mediaUpload(env, bytes, `photo-${i + 1}.jpg`);
      else {
        const res = await tradingUpload(env, "UploadSiteHostedPictures", xml, bytes, `photo-${i + 1}.jpg`);
        url = String(res?.SiteHostedPictureDetails?.FullURL ?? "");
      }
      if (!/^https:\/\//.test(url)) throw new Error("eBay returned no picture address");
      urls.push(url);
      await audit(env, proposalId, call, sent, "applied", url);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await audit(env, proposalId, call, sent, "failed", msg);
      // eBay Sandbox's picture service has been down since 2025 (eBay's API status page: "The
      // UploadSiteHostedPictures API call in the Sandbox environment is not working"), answering every upload with
      // error 10007. On Sandbox only, the first photo failing that way lists the item without photos, so the rest
      // of publishing can still be tested. Production always stops: a listing never goes live without its photos.
      if (env.EBAY_ENV === "sandbox" && i === 0 && /Internal error to the application/i.test(msg)) return { urls: [], sandboxDown: true };
      throw e;
    }
  }
  return { urls };
}
