# The pricing engine

The technical reference for `src/pricing/`: how a price is worked out, the maths, the data it keeps and the
research behind it. For the ideas in plain words and the complete list of selling rules with their numbers, read
[selling-system.md](selling-system.md) first. Sold-price sources are in [sold-price-data.md](sold-price-data.md).

The engine never writes to eBay. Its result is a decision (a strategy, a price, three options, a reason and a
confidence) that feeds a proposal a person approves.

## The pipeline

```
listing ──► 1 Identify ──► 2 Gather ──► 3 Match ──► 4 Market state ──► 5 Sale model ──► 6 Decide ──► proposal
               │              │                                             ▲                │
               └─ bundle? ────┴─ price each component and add up            └── 7 Learn ◄────┘ outcomes
```

| Step | File | Entry point |
| --- | --- | --- |
| 1, 3 | `src/pricing/identify.ts` | `identify()`, `matchTitles()` |
| 2 to 6, end to end | `src/pricing/engine.ts` | `priceItem()`, `priceListing()`, `currentPricing()` |
| 4 to 6, pure maths | `src/pricing/model.ts` | `marketState()`, `sellerTarget()`, `decide()` |
| 7 | `src/pricing/learn.ts` | `learnParams()` (nightly) |
| Offers | `src/pricing/offers.ts` | `answerOffer()` |
| Nightly review | `src/pricing/review.ts` | `reviewPrices()` |
| Actions from the app | `src/pricing/actions.ts` | `proposeEnginePrice()`, `setOwnPrice()`, `priceCheck()` |

### 1. Identify (Claude Haiku, structured output)

From the listing's title, item specifics, full description, up to 3 photos and the owner's facts, Claude returns:

- **Product identity:** brand, model, variant, model number or GTIN when stated, and key facts with their source.
- **Condition:** new, used, parts or unknown, only when a source says so. For parts, a **fault**: `minor` (one
  named fault with a simple fix, the rest stated working), `major` or `unknown`.
- **Components:** for a bundle ("keyboard + remote + manual"), each part with its own search, and which parts
  carry value. Manuals and cables aren't searched.
- **Search:** 2 to 6 words every match must contain (model numbers and digits kept), plus alternate searches.
- **Can it be priced?** If the listing is too vague, a specific question for the owner instead of a guess.

Identities are cached per listing until the title, condition, description, first photo or the owner's facts change
(`IDENTITY_VERSION` invalidates them all). Without Claude, word rules stand in (`identifyByRules`), and the result
says so with halved confidence.

### 2. Gather

- **Sold:** Trawl and CompsAPI, both used and pooled, each eBay item counted once, up to 2 years back (CompsAPI
  gives at most 1). If the main search finds under 5 sales, alternate searches are tried. Searches are cached for
  30 days and capped per provider each month.
- **Current supply:** eBay Browse active listings (up to 100), with price, postage and condition.
- **The owner's own listing** is excluded from its own evidence.

### 3. Match (Claude Haiku)

Each sold and active title is graded against the identity, with the condition eBay or the provider reports:
**exact** (same product, variant, contents and condition group), **close** (a valued difference, with a factor that
brings the comparable to the owner's item) or dropped. Close comparables count `CLOSE_WEIGHT` = 0.35 of an exact
one. Grades are cached.

### 4. Market state

All prices are buyer totals (price plus postage). Missing postage is filled with the market's typical (median)
postage. `marketState()` calculates:

| Measure | How |
| --- | --- |
| Recent clearing price `mNow` | Weighted median of the last 30 days, widening to 60, 90 and 180 until there are 3 sales' worth; failing that, all history brought to today's value |
| Long-run price `mLong` | Weighted median of sales older than 45 days, brought to today's value |
| Value floor | Lower quartile of the same |
| Depreciation trend | Theil–Sen slope of log price against age, only with 6+ sales' worth |
| Spread | Interquartile range (`p25`, `p75`) of recent sales |
| Demand | Sales per day over the last 28 and 91 days |
| Supply | Matched active listings (weighted), and the cheapest |
| Weeks of supply | Supply divided by weekly demand |
| Dip and recovery | How far `mNow` sits below `mLong`, and the median time past dips took to recover (weekly medians of de-trended prices) |

Outliers are removed first (`withoutOutliers`). The regime (normal, race to the bottom, decline, thin) follows from
these figures; the thresholds are listed in [selling-system.md](selling-system.md#strategies-by-market-regime).

### 5. The sale model

The chance of selling on any day at total price `p`, against market price `m`:

```latex
h(p) = \min\left(0.95,\; \frac{d \cdot \alpha}{n + 1} \cdot \frac{2}{1 + e^{(p - m)/(\tau m)}}\right)
```

- `d / (n + 1)` is a fair share of current demand among `n` competitors; the logistic gives cheaper prices a
  bigger share, up to double.
- `τ` (price sensitivity, default 0.08) and `α` (conversion, default 1) are learned per category group (step 7).
- Expected days to sell is `1 / h(p)`. Estimates over a year are treated as "no reliable estimate"
  (`reliableDays`, `MAX_DAYS`), and then the model's figures aren't used to accept offers or promote.

Days to sell is not shown on price cards: each option shows instead where it sits among live listings and sales.

### 6. Decide

The expected present value of listing at `p`:

```latex
V(p) = \frac{h(p)\,\mathrm{net}(p) - c}{h(p) + \delta}
```

- `net(p)` is the total less fees (0% final value fee for a UK private seller), any ad rate and postage.
- `c` is the holding cost (2p a day); `δ` is impatience (0.1% a day).

For a normal market the price comes from the owner's seller rule (`sellerTarget`): just under the cheapest realistic
same-condition listing, never below the lowest same-condition sale. Without same-condition evidence it optimises
`V(p)` within the cheaper half of current sales. A race to the bottom compares `V` now against holding at the
recovered price; a decline optimises within the cheaper quarter. Then the ending is applied, the floor and the 10%
step are enforced, three options are built (quicker, recommended, higher), and the reason is written last, for the
price actually chosen. Confidence is:

```
min(1, effective sales / 15) × (1 − min(0.5, spread / mNow)) × 0.6 if thin × 0.6 if adjusted
```

A bundle is priced as the **sum of its parts** (`sumOfParts`): each component on its own market, one postage
charge, no bundle premium or discount until real sales of the same bundle show one. A part with no evidence is
left out and named; only an unpriced main part makes the engine ask.

### 7. Learn

Nightly (`learnParams`), from the last 120 days:

- **Competitors' listings:** pairs of daily Browse snapshots of the same search, 3 to 21 days apart. A listing gone
  from the later one probably sold; one still there is a censored (unsold) observation. This is where most data
  comes from, since the shop sells only a few items a month.
- **The owner's own listings:** one observation per stretch at one price (a change of more than 1% starts a new
  stretch), sold or not, weighted 3 times a competitor's.

`fitParams` fits `τ` and `α` by maximum likelihood on the exponential survival model, with a grid search. A fit at
the edge of the grid means the data can't tell, so that parameter stays at the prior. Each fit is shrunk toward
the prior by `n / (n + 20)` and kept within `τ` 0.03 to 0.25 and `α` 0.4 to 2.5. Each category group is shrunk
toward the global fit, which is shrunk toward the defaults. Fewer than 5 outcomes: the prior is used as is.

## Offers

`answerOffer()` judges a Best Offer against the owner's reservation value: the present value of carrying on at the
recommended price (`V` above), never below the floor or the value floor. The accept, counter and decline lines
are in [selling-system.md](selling-system.md#best-offers). It runs from the 5-minute poll (`src/inbox.ts`) on a
fresh engine check; Claude only words the message to the buyer.

## Offer thresholds

eBay refuses a new price at or under a listing's Best Offer auto-accept or auto-decline price. So when a price
proposal is applied, the write gate reads the listing (`GetItem`) and sends `ListingDetails.BestOfferAutoAcceptPrice`
and `ListingDetails.MinimumBestOfferPrice` in the same `ReviseFixedPriceItem` call (`planThresholds()` in
`src/pricing/thresholds.ts`). Each keeps its share of the old price, rounded down to the penny, is lifted to the floor
if it would fall under it, and always auto-decline < auto-accept < price. If the floor leaves no room under the new
price, the price isn't proposed or approved. The price label says the thresholds move with it.

A price eBay refused can be filed again from its Inbox to-do (**Try again**, `retryFailed()` in `src/proposals.ts`;
price only, floor checked again), and a refused proposal doesn't count as the listing's ladder step
(`src/ladder.ts`), so the next night can suggest it again.

## Nightly price review

`reviewPrices()` re-prices up to 5 listings a night, least recently checked first, and files a price proposal
through `propose_price_change` (`src/tools.ts`), which refuses any price that isn't one of the engine's options
from a check in the last 3 days. The skip rules and thresholds are in
[selling-system.md](selling-system.md#price-changes). A listing is due when its last check is older than
`REPRICE_AFTER_MS` (6 days less 6 hours, so a check made at about this time 6 nights ago is due), whenever its
sales-ladder step tonight is the price, or when new sold comparables arrived since its last check (the `new_comps`
trigger, `src/triggers.ts`: its search's cached sales were fetched after the check and include sales dated after any
it saw). Those come first in the night's five. The trigger reads the cache only, so finding it uses no sold-data
search; a check older than 6 days no longer decides whether the price can move once new comparables are in. With
`all` (the first-day audit), every listing is priced.

## Bundles

**Pricing a bundle.** A listing with several items ("keyboard + remote + manual") is priced as the **sum of its components**, each found and matched separately. That's adjusted by:
- **Bundle effect:** only when real sales of the same bundle exist, comparing those against the sum of the parts. Otherwise there's no adjustment, and the label says it's the sum of parts.
- **Postage:** one parcel instead of several.

The proposal shows each component's price.

**The Bundle assistant** (`src/bundles.ts`, the Bundles page). eBay's Bundle discounts do what the owner wants: the listings stay separate and a buyer who picks 2, 3 or 4+ gets a percentage off. They are one setting for the whole shop, with a list of excluded listings, and no API for them was found, so the assistant works it out and the owner sets it on eBay.
- **Groups:** Claude about weekly (its verdict, and its own words, must say the items are related: checked in code), plain rules every night, and the owner's own. A dismissed group stays dismissed for a year. Spares or repair, sold out, and collection-only mixed with posted are left out. A group worth under £20 in all is shown but never suggested: the discount would be pennies, and pairing a £12 item with a £2 one mostly takes money off the dearer item.
- **Percentages:** multiples of 5, usually 5, 10 and 15 (10, 15 and 20 for slow or cheap groups), never falling as more are bought. Every item at every tier must leave the owner at or above the floor after eBay's buyer fee (`src/buyerfee.ts`), and stay at a sensible price (15% under the engine's quicker price, or 20% under today's when it isn't sure). The page shows each tier in pounds. Waiting time plays no part.
- **Rotation:** one group active, all other listings excluded. A swap is considered after 14 days, only for a clearly better group (a quarter better; half as much again if the active one brought orders of several items), or at once when the active group can no longer run: fewer than two listings left, no room for a discount, or the discounted listings worth under £20 together (then a swap to the best other group, or a suggestion to turn bundle discounts off; the owner confirms either). The page shows only the rows of what's set on eBay that a buyer can still reach, and lists any other row apart.
- **Retiring a group that isn't working:** after 28 days active with no order of several of its items, the nightly suggests swapping to the best other group (whatever its score), or turning bundle discounts off when none is ready. The owner confirms, or "Not now" holds it two weeks. Listings of the group that sold or ended leave the stored group quietly, with no to-do; their orders still count for the group.
- **To-do:** the nightly files at most one. It links straight to eBay's Bundle discounts page (`https://www.ebay.co.uk/sh/mktv2/promotionmanager/bundlediscount`, the link on eBay UK's help page for sellers) and, once the app knows what's on eBay's exclude list (from the last "I've done this"), names only the listings to select or unselect there, not the whole list. "I've done this" (or Done in the Inbox) records it as running; "Not now" waits two weeks.
- **New listings:** eBay puts them in the discount by default. When a new listing is approved and goes live while a group runs, an Inbox to-do asks at once whether to exclude it (Done: excluded on eBay; Dismiss: it stays in and joins the group). The nightly leaves it to that question for a week.
- **Checked against orders:** eBay's order lines say what was discounted (`discountedLineItemCost`, else `appliedPromotions`; stored on each order item as `discount`). An order of several of the group's items with a discount on them marks the group "confirmed on eBay". If such orders come with no discount after "I've done this" (allowing eBay's day to apply it, and none discounted since), a to-do says the setting looks off, with the link. Orders read before the discount was stored count neither way.
- **Combined postage** (`src/combinedpostage.ts`): without a combined postage rule a buyer of two items pays postage twice, which undoes a bundle discount. Nightly the app reads the account's rules (Account API v2 `getCombinedShippingRules`, read only) and each live listing's postage (`GetItem`). With no rule, or one that still charges more than the shop's postage warrants, it files one `combined_postage` proposal: "each extra item posts free" when the typical postage is £4 or less (letters and small parcels share a parcel), else a quarter of the typical postage to the 50p, at most £2.50. All of an account's flat rules share one type on eBay, so a poor rule is changed in its own type to the same effect. Approved, the write gate makes or changes **only the account's rule** (`createFlatShippingRules` / `updateFlatShippingRules`, then reads the id back) and files one Inbox to-do listing the listings to put it on in Seller Hub. **It never changes a listing's postage, and new listings never carry the rule:** almost every listing is on eBay Simple Delivery (set in Seller Hub: a package size and eBay's label, from £2.94 to the buyer), yet both the listing page and the API (`GetItem`) report those listings as flat "UK_RoyalMailSecondClassStandard £3.00", so writing a listing's postage back would silently replace Simple Delivery. Simple Delivery listings may not offer combined postage at all; the to-do asks the owner to check. A good rule that listings don't show is never proposed again: it keeps one to-do, which stays dismissed until the rule changes. At most one proposal waits, and none is filed for 30 days after one was approved or rejected. (The postage figures read through the API are the flat £3.00 for Simple Delivery listings, close enough to the real charge for choosing the rule.)
- **Splitting:** a bundle whose parts come to clearly more on their own is listed on the Bundles page.

## Data

| Container | Document type | Holds |
| --- | --- | --- |
| `cache` | `identity` | Claude's identification of each listing, keyed by its inputs |
| `cache` | `match_grades` | Claude's exact and close grades for a set of titles, kept 30 days |
| `cache`, `kv` | `solddata`, `solddata_usage` | Sold-data search results (30 days) and each provider's monthly usage |
| `pricing` | `decision`, `decision_latest` | Every decision: strategy, price, total, market price, predicted days and the full result (for the label, learning and Power BI) |
| `pricing` | `params` | Learned `τ` and `α` per category group, with the number of outcomes behind them |
| `market` | `market_bucket` | Daily matched active listings per search (at most one snapshot a day per search), kept 180 days |
| `kv` | `bundle_assistant` | Bundle groups, what's running, dismissals and history |

## Research behind the design

| Finding | Source | How the engine uses it |
| --- | --- | --- |
| Sell-through matters more than matching the going price; a crowded market is saturated whatever the price | [SellerSupport](https://www.sellersupport.io/blog/ebay-pricing-strategy), [Privy](https://getprivy.co.uk/articles/ebay-pricing-strategy) | Weeks of supply is a core input |
| Cheaper comparable listings sell first | [Privy](https://getprivy.co.uk/articles/ebay-pricing-strategy) | Price just under the cheapest realistic listing |
| On eBay, sale probability depends on price relative to the item's value | [Einav et al.](https://pages.stern.nyu.edu/~tkuchler/PDF/EinavKuchlerLevinSundaresan_AEJMicro.pdf), [Levin et al.](https://web.stanford.edu/~jdlevin/Papers/AFP.pdf) | The sale model uses price relative to market value |
| The price worth holding out for rises with buyer arrivals and falls with the cost of waiting | [Optimal stopping](https://arxiv.org/pdf/2609.23845), [IJPR 2025](https://www.tandfonline.com/doi/full/10.1080/00207543.2025.2461133?af=R) | Hold or sell is expected value with a holding cost and impatience |
| Used goods depreciate steadily; a dip is only temporary once trend and season are removed | [Swappa](https://swappa.com/blog/best-time-to-sell-electronics/), [regime models](https://arxiv.org/pdf/1909.05761) | Regime detection; hold only when history shows recovery |
| Valuers adjust the comparable, not the subject, and pool thin data toward a wider prior | [AVM methods](https://batchdata.io/blog/cma-vs-automated-valuation-models), [Empirical Bayes shrinkage](https://metricgate.com/docs/empirical-bayes-shrinkage/) | Close matches adjusted by a factor and down-weighted; learned parameters shrunk |
| Airbnb's Smart Pricing models booking probability at each price, then recommends within a band | [Ye et al., KDD 2018](https://blog.acolyer.org/2018//03/customized-regression-model-for-airbnb-dynamic-pricing/) | Sale probability per price, with quicker and higher options |
| Round asking prices draw offers sooner but sell 5–8% lower; precise prices signal a patient seller | [Backus, Blake & Tadelis](https://faculty.haas.berkeley.edu/stadelis/round.pdf) | Price endings follow the strategy |
| Overpricing lengthens time on market; stale listings are stigmatised | [Anglin, Rutherford & Springer](https://econpapers.repec.org/RePEc:kap:jrefec:v:26:y:2003:i:1:p:95-111) | Holding cost doubles after 60 days listed; never hold beyond 120 days |
| Mercari guards its price guidance with the lowest observed sale | [Mercari](https://medium.com/mercari-engineering/price-guidance-system-74358bd96081) | Never below the lowest same-condition sale |

Considered and not adopted: **Thompson sampling** (experimenting on a shop that sells a few items a month costs more
than it teaches; watching competitors' listings sell or sit gives the same learning for free) and a **hedonic
regression** across products (needs thousands of sales per category).

## Tests

`test/pricing-model.test.ts`, `test/pricing-engine.test.ts`, `test/pricing-seller.test.ts` (one test per case of the
seller rule), `test/pricing-consistency.test.ts` (price, options and reason agree), `test/pricing-offers.test.ts`,
`test/offer-thresholds.test.ts`,
`test/pricing-fixes.test.ts`, `test/offers.test.ts`, `test/ladder.test.ts`, `test/promotion.test.ts`,
`test/watchers.test.ts`, `test/bundle-assistant.test.ts`.
