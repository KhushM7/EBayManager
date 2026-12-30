# The selling system

How EBayManager decides what to sell things for, and every selling and pricing rule the owner has set. The first
half explains the ideas in plain words, using a stock market as the picture. The second half is the complete rule
list, with the real numbers and where each rule lives in the code.

For the maths behind the engine (formulas, data tables, research), see [pricing-engine.md](pricing-engine.md).
For where sold prices come from, see [sold-price-data.md](sold-price-data.md).

## Part 1: the idea

### A shop as a trading desk

Selling second-hand things on eBay works a lot like trading on a stock market. Each listing is a position the
owner wants to sell; the asking price is the owner's quote; other sellers' listings and past sales are the
market. The app is the analyst and the order-entry system. The owner is the trader who confirms every order.

| On a stock market | In EBayManager |
| --- | --- |
| A position you hold and want to sell | A live listing |
| Your ask (the price you'll sell at) | The listing's asking price |
| Other sellers' asks: the order book | Other live eBay listings of the same item, in the same condition (eBay Browse search) |
| The trade tape: what actually changed hands | Sold prices of the same item, pooled from Trawl and CompsAPI, plus the owner's own past sales |
| A bid that hits your ask | A buyer's Best Offer |
| Bad prints and stale quotes | Outlier sales and wildly overpriced listings, set aside |
| Volume and liquidity | Sales per week, weeks of supply, views, watchers and search impressions |
| Price discovery | The pricing engine working out what the item clears at today |
| Volatility | How spread out recent sale prices are; wide spreads mean lower confidence |
| A reserve price or stop | The owner's floor price for each item: nothing ever goes below it |
| Paying for placement | Promoted Listings: a small ad fee, paid only when the ad brings a sale |
| A basket order | Bundle discounts: a percentage off when one buyer takes 2, 3 or 4+ items |
| A targeted discount to interested buyers | An offer to watchers: 5% off, sent by eBay to people who showed interest |
| The trader confirming each order | Approvals: nothing reaches eBay until a person taps Approve |
| The risk desk and the trading halt | The write gate and the Pause switch |
| End-of-day batch and the intraday feed | The 02:00 UTC nightly run, and the 5-minute poll for offers, questions and sales |
| Recalibrating a model on fills | Learning how fast items sell at each price, from what sold and what didn't |

### Price discovery: reading the tape and the book

For every item the engine first works out **exactly what it is** (brand, model, variant, condition), then looks
at two things:

- **The tape (sold prices).** What buyers actually paid for the same item in the same condition, over the last
  two years, with each sale's date. A used sale doesn't count towards an unused item's price when there are
  sales in the item's own condition.
- **The book (live listings).** What the competition is asking right now, in the same condition.

Everything is compared as **what the buyer pays in total** (price plus postage), because that is how buyers
compare listings.

Then it applies the owner's core rule:

> Be the next one bought. Price just under the cheapest realistic competing listing. But never chase a cheap
> listing below what buyers have actually paid: hold at the lowest real sale instead.

In market terms: sit at the top of the book (the best ask) so the next buyer fills against you, but don't dump
below the last real trades just because someone else posted a silly low quote. And ignore quotes that are far
above the market (more than 1.3 times what buyers pay), because nobody trades there.

### Market regimes: is today's price normal?

The engine classifies each item's market, like a trader reading the trend:

| Regime | What it means | What the engine does |
| --- | --- | --- |
| **Normal** | Recent prices are in their usual band | **Compete**: the owner's core rule above |
| **Race to the bottom** | Recent sales are at least 12% below the long-run price, with plenty of supply | Compares selling now with **holding** until the market recovers. Holds only if past dips in this product recovered within 120 days and holding is worth at least 10% more |
| **Structural decline** | Value is falling at least 6% a month (a new model is out, demand is fading) | **Clear**: price for a quick sale, because every week costs money |
| **Thin** | Under 3 sales' worth of evidence in 90 days (an illiquid market) | Still prices from what little there is, with lower confidence |

If nothing comparable has sold or is listed anywhere, the engine doesn't guess. It **asks the owner** for a price
(an "own price"), then looks again for a market about once a week.

### Confidence: how sure is the quote?

Every price comes with a confidence from 0% to 100%. It grows with the amount of matching evidence (15 exact
sales' worth is full marks) and falls when sale prices are spread out (volatile), when the market is thin, or
when the comparables are in a different condition and had to be adjusted. The nightly review only proposes a
change when the engine is at least **30%** sure and the move is at least **5%**.

### Offers: bids against your ask

A Best Offer is a buyer's bid. The engine works out the owner's **reservation value**: what carrying on is worth
today, meaning keeping the listing at its recommended price and waiting for a buyer, less a small daily holding
cost and impatience. Then:

| Bid | Suggested answer |
| --- | --- |
| At or above the asking price | Accept, always |
| At or above the reservation value | Accept |
| Between half the reservation value and the reservation value | Counter at the reservation value, or halfway between the bid and the ask if that's higher, never above the ask |
| Under half the reservation value | Decline (the owner can still counter from the Inbox) |

The owner's floor always wins: an accept below the floor becomes a counter at the floor.

A listing can also have **standing orders** set on eBay: a Best Offer auto-accept price and an auto-decline price.
When the price moves, those move with it, keeping the same share of the price, so they never block a price change
or end up accepting less than the owner meant.

### Liquidity and the sales ladder: what to do with a slow position

Views, search impressions and watchers are the item's order flow. When a listing isn't selling, the nightly run
puts it on one rung of the **sales ladder**, the single push its own figures call for, and makes at most one
suggestion per listing a week:

```mermaid
flowchart TD
    start([Live listing, checked every night]) --> eligible{eBay says it can take<br/>an offer to interested buyers?}
    eligible -- yes --> offer[Offer to watchers: 5% off for 2 days]
    eligible -- no --> young{Listed under 7 days?}
    young -- yes --> none1([Too soon: nothing])
    young -- no --> recent{A sales suggestion in<br/>the last 7 days?}
    recent -- yes --> wait([Wait: one step at a time])
    recent -- no --> watched{Anyone watching?}
    watched -- yes --> offered{Offer sent in the<br/>last 14 days?}
    offered -- no --> offer
    offered -- yes --> price[Check the price]
    watched -- no --> unseen{Not being seen?<br/>under 5 views in 7 days after 14 days,<br/>or under 100 search impressions}
    unseen -- yes --> edited{Title and specifics<br/>improved in the last 30 days?}
    edited -- no --> listing[Better title and item specifics]
    edited -- yes --> promoted{Already promoted, or an ad<br/>suggested in the last 14 days?}
    promoted -- no --> promote[Promote at 2 to 4%]
    promoted -- yes --> price
    unseen -- no --> seen{Listed 14+ days,<br/>seen but nobody watching?}
    seen -- yes --> price
    seen -- no --> none2([Nothing needed yet])
```

A rung that can't do anything tonight (eBay won't allow an offer, an ad wouldn't pay, the engine has no confident
price change) is passed over. If eBay's answer couldn't be read, the listing waits rather than falling through to a
price cut. A price change of 10% or more is proposed whatever the rung, because then the market has moved.

### Event triggers: when something changes, don't wait the week

With a handful of listings little changes from day to day, so most nights a listing just waits out the ladder's
week. Three events bring a step forward that night instead (`src/triggers.ts`). Each is found from data the nightly
already keeps (snapshots, traffic, the sold-data cache) and costs nothing; each only brings a step forward, and every
guard still applies: eBay's offer eligibility, the 14-day rejection cooldown, floors, the 7-day holds after a price
change or listing edit, and the engine's 5% / 30% confidence bar.

| Event | Measured against | What it brings forward |
| --- | --- | --- |
| **New watcher** | Watchers in the last snapshot at least 12 hours before tonight's | The offer to watchers, past the weekly gap, if eBay says the listing can take one and no offer was rejected or sent in the last 14 days. An offer eBay already allows needed no trigger; it now says why it came |
| **Traffic jump or drop** | The 7-day views and search impressions recorded about a week ago (5 to 9 days back) | Claude's listing review tonight, flagged or not, past the weekly gap (but not past an offer or ad that is the listing's step tonight, nor the 7-day holds). Counts at 2× up or 0.5× down, and only with at least 10 views or 200 impressions in the busier week, so 1 → 2 views doesn't |
| **New sold comparables** | The listing's last price check: its search's cached sales were fetched after it, with sales dated after any it saw (junk titles and the seller's own item left out) | A price check tonight, whatever the last check's age; past the weekly gap, or for a listing that needed nothing, the price becomes its step |

The trigger leads the reason of the suggestion it brings ("1 new watcher since yesterday (2 → 3). eBay says...")
and appears in the daily summary as "Brought forward: ...". The nightly record's `triggers` step lists them.

### The daily summary

Each night ends with a summary built from the night's own figures, with no Claude call and nothing to approve
(`src/summary.ts`): per live listing, views and search impressions this week against the week before, watchers
against yesterday, offers received and sales since the last summary, any trigger, labels filed tonight, and its
ladder status in plain words ("Nothing needed now; next price check Fri", "Waiting: offer sent to watchers, ends
Thu; next step Mon"), plus one line for the shop. One document is kept per night for 120 days. The app shows the
latest as the **Today** card at the top of the Inbox ([app.md](app.md#the-today-card)).

### A listing's price over time

There is **no automatic markdown schedule**. The price only moves when the market moves (competitors list, sell or
reprice) or when the ladder reaches the price rung, and each move is capped. It behaves like a quote that tracks
the best ask, not a timer.

```mermaid
stateDiagram-v2
    [*] --> Drafted: photos, facts, engine price
    Drafted --> Live: owner approves create_listing
    Live --> Repricing: nightly check finds a 5%+ move at 30%+ confidence
    Repricing --> Proposed: at most 10% per step, never below the floor
    Proposed --> Live: owner approves (applied) or rejects
    Live --> Holding: race to the bottom that historically recovers
    Holding --> Live: dip fades, engine competes again
    Live --> Clearing: structural decline
    Clearing --> Proposed: round, quick-sale price
    Live --> OwnPrice: nothing comparable anywhere
    OwnPrice --> Live: a market appears (weekly look)
    Live --> Offered: Best Offer or offer to watchers
    Offered --> Sold: accepted
    Offered --> Live: declined, countered or expired
    Live --> Sold: buyer pays the asking price
    Sold --> [*]: outcome feeds learning
```

Guardrails on every move: at most one price change every 7 days, at most 10% per step (the full target is shown,
and the next step continues towards it), never below the owner's floor. If eBay refuses a price, nothing has
changed, so the owner can **Try again** from the Inbox and the next night can suggest it again.

### Bundles: basket orders

eBay's Bundle discounts give a buyer a percentage off for buying 2, 3 or 4+ of the shop's items, while every
listing stays separate. The app picks **one group of related listings** at a time (games for one console, a
microphone and its stand), works out safe percentages, and tells the owner exactly what to set on eBay, because eBay
has no API for it. Every item at every tier must still leave the owner at or above the floor, and a group worth
under £20 in all isn't worth a discount. When the running group sells down or stops being worth it, or brings no
order of several items in four weeks, the app suggests swapping to the next best group or switching bundle discounts
off. Orders confirm the setting on eBay, the steps link straight to eBay's page and name only what changes, and a
new listing is asked about as it goes live. A **combined postage rule** goes with it (so two items don't pay postage
twice): the app reads the rules nightly and proposes one for approval when it's missing or poor. Approving it sets
only the shop's rule; the owner puts it on listings in Seller Hub, because Simple Delivery listings read as flat Royal
Mail postage through eBay's API and the app must never write that back.

### The whole loop

```mermaid
flowchart LR
    subgraph In[New stock]
        A[Photos in the<br/>New listing wizard] --> B[Claude identifies<br/>the item and writes<br/>the listing]
    end
    subgraph Data[Market data]
        C[Sold prices<br/>Trawl + CompsAPI]
        D[Live listings<br/>eBay Browse]
        E[Owner's own sales<br/>and traffic]
    end
    subgraph Engine[Pricing engine]
        F[Match comparables<br/>same item, same condition] --> G[Market state<br/>regime, liquidity, spread]
        G --> H[Decide<br/>compete / hold / clear / ask]
    end
    B --> F
    C --> F
    D --> F
    E --> G
    H --> I[Proposal with reason,<br/>options and evidence]
    J[Nightly run 02:00<br/>sales ladder] --> I
    K[5-minute poll<br/>Best Offers] --> H
    I --> L{Owner approves?}
    L -- no --> M[Rejected or expired]
    L -- yes --> N[Write gate<br/>checks and audits]
    N --> O[eBay updated]
    O --> P[Sale, or no sale yet]
    P --> Q[Learning: how fast<br/>items sell at each price]
    Q --> G
```

## Part 2: the rules

Every rule below is enforced in code, not left to Claude's judgement. Where a number is the owner's choice, it
says so. File paths are relative to the repository root.

### Approvals and safety

| Rule | Value | Where |
| --- | --- | --- |
| Every change to eBay is a proposal a person approves | Always | `src/ebay/write.ts` (`ebayWrite`) |
| Kinds that can never be auto-applied, whatever any setting says | `price`, `message`, `new_message`, `best_offer_response`, `offer_to_watchers`, `create_listing`, `end_listing`, `policy`, `promote`, `photos`, `combined_postage` | `src/rules.ts` (`LOCKED_KINDS`) |
| A person's own photo edit to a live listing | Filed and approved by the same tap; only the photos are sent | `src/listingphotos.ts` |
| A pending proposal, and its signed approval links, expire after | 7 days | `src/rules.ts` (`PROPOSAL_TTL_DAYS`) |
| One pending price, edit or ad proposal per listing; a newer one replaces the older | Always | `src/proposals.ts` |
| Replies and offer answers on the live account are approved in the app, not from a notification button | On by default | `src/proposals.ts` (`APP_ONLY_KINDS`) |
| Claude spend per UTC day | $1 at most; the `CLAUDE_DAILY_BUDGET_USD` setting can only lower it (0 switches Claude off) | `src/rules.ts` |

### Where a price comes from

| Rule | Value | Where |
| --- | --- | --- |
| Prices are compared as the buyer's total (item + postage) | Always | `src/pricing/engine.ts` |
| Sold history searched | Up to 2 years (CompsAPI gives at most 1) | `src/pricing/engine.ts` |
| Sources | Trawl and CompsAPI pooled, each eBay sale counted once; eBay's live listings | `src/pricing/engine.ts` (`gatherSold`) |
| Best Offer sales whose accepted price isn't known | Left out (they overstate the market) | `src/pricing/engine.ts` |
| The owner's own listing or sale | Never used as evidence for itself | `src/pricing/engine.ts` (`excludeItemIds`) |
| A comparable must be | The same product, model and variant, the same contents and the same **condition group** (new / new other / opened-unused are one group; used is another; for parts another) to count as exact | `src/pricing/identify.ts` (`MATCH_SYSTEM`) |
| A close comparable (a pair against one, new against used) | Adjusted to the owner's item by a factor between 0.3 and 2, and counts as 0.35 of an exact one | `src/pricing/identify.ts`, `src/pricing/engine.ts` (`CLOSE_WEIGHT`) |
| New against used adjustment | About 0.5 to 0.6 for heavy wear or damage, 0.7 for ordinary use (or when wear isn't stated), 0.8 to 0.9 for barely used | `src/pricing/identify.ts` |
| When there are same-condition sales | Close and different-condition sales are set aside, and the reason says how many | `src/pricing/engine.ts` (the owner's rule) |
| When there is nothing in the same condition | Close and different-condition comparables stand in, adjusted; confidence is cut to 60% and the reason says to check | `src/pricing/model.ts` |
| Outlier sales | Dropped when outside the interquartile fence (1.5 x IQR, at least 35% of the median wide, so a real dip survives); needs 4+ sales | `src/pricing/model.ts` (`withoutOutliers`) |
| Too few sales under the main search | Alternate searches tried until 5 sales are found | `src/pricing/engine.ts` (`ENOUGH_SALES`) |
| Seller's postage above the market's typical | Priced as if the typical postage were charged (the owner refunds overpaid postage and offers collection) | `src/pricing/engine.ts` (`pricingPostage`) |
| Can't tell what the item is | No price; the Inbox asks "which brand and model?" | `src/pricing/engine.ts` |
| Claude unavailable, word rules used instead | The reason says so and confidence is halved | `src/pricing/engine.ts` |

### The owner's seller rule (normal market)

The owner's own pricing method, in `sellerTarget()` in `src/pricing/model.ts`. It applies to an ordinary sale:
not a falling market, a dip worth holding through, or a spares item with one known fault.

| # | Rule | Value |
| --- | --- | --- |
| 1 | What buyers pay comes from same-condition sales only, when there are any | |
| 2 | With few such sales, the value is their middle and the range is lowest to dearest; no trend is fitted | Under 6 sales (`FEW_SALES`) |
| 3 | With many, the value is the recent median, and the lower quartile is the "don't go below" line | 6 or more sales |
| 4 | Ignore overpriced listings | Above 1.3 x what buyers pay (`OVERPRICED`), or 15% above the dearest sale, whichever is higher |
| 5 | With realistic competition, price just under the cheapest listing, even above past sales | Under it by the larger of 50p and 1.5% (`undercut`) |
| 6 | Hold rather than chase the cheapest | Never below the lowest same-condition sale (with 6+ sales, the lower quartile); hold there and say why |
| 7 | No realistic competition | Price at what buyers pay |
| 8 | No sales, but same-condition listings | Just under the cheapest realistic one; confidence 15% |
| 9 | A sale or two and no other market measure | Priced by the rule; confidence 20% |

### Strategies by market regime

| Rule | Value | Where |
| --- | --- | --- |
| Recent clearing price | Median of the last 30 days, widening to 60, 90, then 180 days until there are 3 sales' worth | `src/pricing/model.ts` (`marketState`) |
| Long-run price | Median of sales older than 45 days, brought to today's value by the depreciation trend | `src/pricing/model.ts` |
| Depreciation trend | Theil-Sen slope, fitted only with 6+ sales' worth | `src/pricing/model.ts` |
| Thin market | Under 3 sales' worth in 90 days | `src/pricing/model.ts` |
| Structural decline | Losing 6%+ a month | `src/pricing/model.ts` (`declineThreshold`) |
| Race to the bottom | Today 12%+ below the long-run price, and more than 2 weeks of supply | `src/pricing/model.ts` (`dipThreshold`) |
| Hold instead of selling into a dip | Only if past dips recovered within 120 days (`MAX_HOLD_DAYS`) and holding is worth 10%+ more | `src/pricing/model.ts` |
| Holding cost | 2p a day, doubled for each day past 60 days listed (`STALE_AFTER_DAYS`) | `src/pricing/model.ts` |
| Impatience | 0.1% a day (£1 in 30 days is worth about 97p today) | `src/pricing/model.ts` |
| Clear (decline) | Best price within the cheaper quarter of today's sales | `src/pricing/model.ts` |
| Spares with one known, simple fault | From the middle of spares sales up to halfway to the upper quartile, not the cheap end | `src/pricing/model.ts` (`minorFault`) |
| No sales and no listings anywhere | Ask the owner for an own price | `src/pricing/model.ts` |

### Price endings

| Strategy | Ending | Example |
| --- | --- | --- |
| Compete (undercutting a listing) | The nearest .99 (under £20) or .49/.99 (from £20) that is still at least 25p under the listing it undercuts | Under £36: £35.49, not £34.99 |
| Compete (no listing to undercut) | .99 under £20; .49 or .99 from £20 | £18.99, £32.49 |
| Holding at the lowest sale | The nearest .49 or .99, up or down | |
| Hold (temporary dip) | A precise price that avoids .00, .45, .49, .50, .95 and .99 (a precise price signals a patient seller) | £41.85 |
| Clear (decline) | Round: whole pounds, or multiples of £5 from £50 | £37, £60 |
| Counter-offers | Precise, like Hold | |

All in `src/pricing/model.ts` (`charmPrice`, `charmBelow`, `endNear`, `endPrice`).

### Price changes

| Rule | Value | Where |
| --- | --- | --- |
| Every price proposal must be one of the engine's three options (within 1%) from a check in the last 3 days | Enforced | `src/tools.ts` (`enginePriceCheck`) |
| Never below the owner's floor | Refused | `src/tools.ts`, `src/pricing/model.ts` |
| Largest move in one step | 10%; the full target is shown in the reason | `src/rules.ts` (`MAX_PRICE_STEP`), `src/pricing/model.ts` |
| Days between price changes | 7 | `src/rules.ts` (`MIN_DAYS_BETWEEN_PRICE_CHANGES`) |
| The three options shown | Quicker (8% less, never below the floor), recommended, higher (8% more) | `src/pricing/model.ts` |
| Listings re-priced per night | 5, least recently checked first | `src/pricing/review.ts` (`PRICED_PER_NIGHT`) |
| When a listing is due | Its last check is older than 6 days less 6 hours of slack (so last week's check at the same time counts), tonight's sales-ladder step for it is the price, or new sold comparables appeared since its last check, whatever that check's age (those go first) | `src/pricing/review.ts` (`REPRICE_AFTER_MS`), `src/triggers.ts` |
| Proposed only when | The move is 5%+ (`MIN_CHANGE`) and confidence 30%+ (`MIN_CONFIDENCE`) | `src/pricing/review.ts` |
| Skipped | A price change waiting or approved, one agreed in the last 7 days, or one applied in the last 7 days | `src/pricing/review.ts` |
| Proposed whatever the sales ladder says | A move of 10%+ (`MARKET_MOVED`) | `src/pricing/review.ts` |
| Own price (nothing comparable) | Never moved by the engine; a market is looked for every 6 days; when one appears the own price is lifted and the owner is notified | `src/pricing/engine.ts` (`priceOwned`) |
| Own-priced listing unsold for 30 days | The Inbox asks the owner to review the price | `src/todos.ts` |
| Best Offer auto-accept and auto-decline prices | Moved with the price in the same eBay call: each keeps its share of the old price, rounded down to the penny, lifted to the floor if it would fall under it, and always auto-decline < auto-accept < new price | `src/pricing/thresholds.ts` (`planThresholds`), `src/ebay/write.ts` |
| When the floor leaves no room for them | The price isn't proposed or approved (eBay would refuse it) | `src/pricing/thresholds.ts` |
| A price eBay refused | **Try again** on its Inbox to-do files the same price as a new proposal, with the floor checked again | `src/proposals.ts` (`retryFailed`) |

### Best Offers

| Rule | Value | Where |
| --- | --- | --- |
| Offer at or above the asking price | Accept | `src/pricing/offers.ts`, `src/inbox.ts` |
| Reservation value | What listing at the recommended price and waiting is worth today; never below the owner's floor or the item's long-run value floor (the lower quartile of long-run sales) | `src/pricing/offers.ts` |
| Accept | Offer at or above the reservation value | `src/pricing/offers.ts` |
| Counter | At the reservation value or halfway to the asking price, whichever is higher; never above the asking price; precise ending | `src/pricing/offers.ts` |
| Decline | Offer under half the reservation value | `src/pricing/offers.ts` |
| No reliable sale-time estimate | Never suggest accepting less than the asking price: the line is 75% of it (or a floor if higher); counter halfway; decline under 50% | `src/pricing/offers.ts` |
| Engine has no market for the item | Simple guide: accept within 5% of the asking price, otherwise counter halfway (to the nearest 50p) | `src/inbox.ts` (`defaultSuggestion`) |
| Floor | An accept below the floor becomes a counter at the floor; a counter below it is raised to it | `src/inbox.ts` (`enforceFloor`) |
| Engine check used | Always a fresh check; one from the last 3 days only if the fresh one fails | `src/pricing/engine.ts` (`currentPricing`) |
| Claude's role | Writes the short message only; it must match the decided answer and never mention another price | `src/inbox.ts` (`OFFER_SYSTEM`) |
| Polling | Every 5 minutes; up to 7 live listings' offers checked per poll, in turns | `src/inbox.ts` |

### Offers to watchers

| Rule | Value | Where |
| --- | --- | --- |
| When | Whenever eBay says the listing is eligible (watched or not: eBay also counts baskets and earlier watches); a new watcher since yesterday leads the reason | `src/watchers.ts`, `src/ladder.ts`, `src/triggers.ts` |
| Discount | Exactly 5% (eBay's minimum and the owner's maximum); the write gate refuses any other | `src/rules.ts` (`WATCHER_OFFER`) |
| Duration | 2 days (eBay's rule), no counter-offers | `src/rules.ts` |
| Not sent when | It would go below the floor, a price change is in progress, or the owner rejected one for this listing in the last 14 days | `src/watchers.ts` |
| Message | "Thanks for your interest in this. Here's a little off if you'd still like it." | `src/watchers.ts` |

### Promotion (Promoted Listings)

| Rule | Value | Where |
| --- | --- | --- |
| Only when the listing isn't being seen | Under 100 search impressions in 7 days (listed a week or more), or under 5 views in 7 days with nobody watching after 14 days | `src/promotion.ts` (`PROMO`) |
| Never | In a thin market, or for a listing that is being seen (its lever is the price or an offer) | `src/promotion.ts` |
| Campaign type | General (cost per sale): paid only when the ad brings a sale | `src/promotion.ts` |
| Rate | 40% of eBay's suggested rate, in half points, between 2% and 4%, never more than half of eBay's suggestion | `src/promotion.ts`, `src/rules.ts` (`PROMOTION_RATE`) |
| No proposal when | Half of eBay's suggestion is under 2% (the listing already ranks well) | `src/promotion.ts` |
| Must pay back | Assuming an ad makes a sale 25% more likely each day, expected value must rise by at least 25p | `src/promotion.ts` |
| Floor | The ad fee can never take the sale below the floor | `src/promotion.ts` |
| Not suggested again after a rejection | For 14 days | `src/promotion.ts` |
| 14-day review | Working if search impressions rise 25%, views rise 50% and by at least 3, or someone new watches; otherwise an "end" label | `src/promotion.ts` (`PROMO_REVIEW`) |
| Write gate | Refuses a rate outside 2% to 4% | `src/ebay/write.ts` |

### The sales ladder and health checks

| Rule | Value | Where |
| --- | --- | --- |
| Suggestions per listing | One sales suggestion (edit, price, offer, ad) a week | `src/ladder.ts` (`LADDER_GAP_DAYS`) |
| Too soon | Listed under 7 days (except an eligible offer) | `src/ladder.ts` |
| A listing edit has had its chance | 30 days (`EDIT_SETTLE_DAYS`) | `src/ladder.ts` |
| Not counted as a step taken | Dry runs from read-only days, proposals that expired unanswered, and proposals eBay refused (so a refused price can be suggested again the next night) | `src/ladder.ts` |
| Brought forward past the weekly gap | A new watcher (the offer), new sold comparables (the price), a traffic jump or drop (Claude's review) | `src/triggers.ts` (`TRAFFIC_TRIGGER`), `src/ladder.ts` |
| Health flag: stale | 30+ days, no watchers | `src/health.ts` |
| Health flag: watched, not selling | 14+ days, 3+ watchers | `src/health.ts` |
| Health flag: low views | Under 5 views in 7 days, listed 7+ days | `src/health.ts` |
| Health flag: low click-through | 200+ impressions, under 0.5% opened | `src/health.ts` |
| Left alone | A listing with a pending proposal, or changed in the last 7 days | `src/health.ts` |
| Claude listing reviews per night | 5, least recently looked at first; an unchanged listing keeps its last review for 7 days. Unchanged means the same flags, title, price, floor, facts, labels waiting, edit and price limits, watcher count and views band (0-4, 5-9, 10-19, 20-39, ...) | `src/nightly.ts` (`triageFingerprint`) |
| Revise or relist (first-day audit) | Revise if 3+ people watch (ending would lose them); relist with the fixes after 90+ quiet days | `src/firstday.ts` (`reviseOrRelist`) |
| Title or description changes | Not proposed while an offer is open or the listing has a sale (eBay refuses them) | `src/ebay/trading.ts` (`titleLockReason`) |

### Bundle discounts

| Rule | Value | Where |
| --- | --- | --- |
| One group active at a time | Every other listing excluded | `src/bundles.ts` |
| Groups | The owner's own, Claude's (about weekly; its verdict and words must say the items are related, checked in code), and plain word rules nightly; 2 to 6 listings | `src/bundles.ts` |
| Left out | Spares or repair, sold out, and collection-only mixed with posted items | `src/bundles.ts` (`unfit`) |
| Percentages | Multiples of 5: 5, 10, 15 for 2, 3, 4+ items; 10, 15, 20 when the group is slow (median 45+ days listed, fewer than 3 watchers each) or cheap (median under £10); never more than 25% | `src/bundles.ts` (`tiersFor`) |
| Safe for every item | At or above the floor after eBay's buyer fee, and no more than 15% under the engine's quicker price (or 20% under today's price when the engine isn't sure) | `src/bundles.ts` (`maxPercent`), `src/buyerfee.ts` |
| Swap to another group | After 14 days, only for a clearly better group: 25% better, or 50% if the active one brought multi-item orders | `src/bundles.ts` |
| Retire a group that isn't working | 28 days active with no multi-item order: swap to the best other group, or turn bundle discounts off when none is ready; the owner confirms | `src/bundles.ts` (`REVIEW_DAYS`) |
| Sold or ended listings in the running group | Dropped from it quietly, no to-do; their orders still count | `src/bundles.ts` (`dropGone`) |
| The manual step | A link straight to eBay's Bundle discounts page; only the listings to select or unselect once the app knows eBay's exclude list | `src/bundles.ts` (`BUNDLE_URL`, `guide`) |
| A new listing while a group runs | Asked at once (Inbox to-do): exclude it, or keep it in and add it to the group | `src/bundles.ts` (`bundleNewListing`) |
| Is it set on eBay? | A multi-item order from the group with a discount confirms it; such orders without one after "I've done this" (a day's grace) file a to-do | `src/bundles.ts` (`bundleEvidence`) |
| Combined postage rule | Each extra item posts free when typical postage is £4 or less, else a quarter of it to the 50p, at most £2.50; a rule within 50p of that is kept; at most £20 an item (gate). Only the account's rule is set; listings are never revised for it (Simple Delivery reads as flat Royal Mail through the API) and the owner attaches it in Seller Hub from a to-do; one proposal per 30 days after a decision | `src/combinedpostage.ts`, `src/ebay/write.ts` (`combinedPlan`) |
| A dismissed group | Stays dismissed for a year | `src/bundles.ts` |
| "Not now" | Waits two weeks | `src/bundles.ts` |
| Worth splitting a bundle | Its parts come to at least 15% + £5 more apart (less £1 a listing) | `src/bundles.ts` |
| Smallest group worth a discount | £20 of listings in all; a smaller group is shown but never suggested | `src/bundles.ts` (`MIN_GROUP_VALUE`) |
| When the running group can't carry on | Fewer than two listings left, no room for a discount, or under £20 left: a swap to the best other group at once, or a suggestion to turn bundle discounts off; the owner confirms either | `src/bundles.ts` |
| Tiers shown as running | Only rows a buyer can still reach (a "Buy 3" row needs three items left); others are listed apart | `src/bundles.ts` (`reachable`) |

### Listings and shop defaults

| Rule | Value | Where |
| --- | --- | --- |
| Returns | Accepted, 30 days, buyer pays return postage | `src/rules.ts` (`RETURNS`) |
| Shipping | The owner ships, and collection in person is offered as well by default; per item it can be off or collection only | `src/rules.ts` (`DEFAULT_SHIPPING`) |
| Best Offer on new listings | On by default | `src/newlisting.ts` |
| Floor on a new listing | Optional; must be at or below the listing price | `src/newlisting.ts` |
| Postage quotes | Parcel2Go, only eBay's Simple Delivery carriers (Evri, Royal Mail, DHL, InPost), cheapest first | `src/postage.ts` |
| Simple Delivery parcel size | The smallest size every side fits, with the weight kept 5% under the band | `src/postage.ts` |
| Listing facts | Never assumed: every fact has a source (the photo, the owner, or a cited manufacturer page) | `src/drafts.ts`, `src/specs.ts` |
| Photo edits | Clean up around the item; never change the item itself | `src/drafts.ts` (`ALLOWED_EDITS`) |
| Postage size on publishing | A posted item (not collection only or courier) needs a postage size before it can be sent for approval | `src/newlisting.ts` |
| Buyer's fee (for showing what buyers pay, and taken back out of Trawl's sold prices) | 10p + 7% of the first £20 + 4% to £300 + 2% to £4,000 | `src/buyerfee.ts` |

### Postage size check

Live listings are checked so a parcel never goes out on a letter's postage. Details in
[listing-assistant.md](listing-assistant.md#postage-size-check).

| Rule | Value | Where |
| --- | --- | --- |
| Compared | The listing's postage size on eBay against the item's packed size (confirmed in the Inbox, else New listing's parcel, else the item's own size as a lower bound) | `src/postagecheck.ts` |
| Royal Mail limits | Letter 24 x 16.5 x 0.5 cm, 100 g; Large letter 35.3 x 25 x 2.5 cm, 750 g; Small parcel 45 x 35 x 16 cm, 2 kg; Medium parcel 61 x 46 x 46 cm, 20 kg | `src/postagecheck.ts` (`TIER_LIMITS`) |
| Too small | A to-do with one notification, which stays until eBay shows a size that fits or a packed size that fits is confirmed (it can't be dismissed) | `src/postagecheck.ts` |
| Size unknown | "Check the postage size" for listings from the last 14 days, with one notification, kept the same way | `src/postagecheck.ts` (`NEW_DAYS`) |
| Two or more sizes too big | An ordinary to-do that can be dismissed | `src/postagecheck.ts` |
| How often | Every 15 minutes: open to-dos every run; listings under 2 days old hourly, then every 6 hours to 14 days, then daily; at most 10 eBay reads a run | `src/postagecheck.ts` (`POSTAGE_SCHEDULE`) |
| Changes to eBay | None: the owner or a manager fixes the size on eBay | `src/postagecheck.ts` |

### Rules the owner can edit in the app

The owner (only) can add standing rules for how Claude writes listings, under **Settings → Your rules for titles and descriptions**
(or "Teach Claude" in the New listing wizard), stored as `listing_rules` and applied to every later listing (`src/guidance.ts`, `web/src/rules.tsx`).

| Rule | Value |
| --- | --- |
| Kinds | **Wording** (how text is written, headed or laid out) or **Fact** (true of every item, such as "from a pet-free, smoke-free home") |
| Limits | Up to 20 rules, each 4 to 300 characters |
| Refused | Email addresses, web addresses and phone numbers (eBay bans contact details and links in listings), and anything about one item only, prices, postage, or claims that can't be true of every item |
| Priority | Below the fixed rules: sourced facts only, the 80-character title, eBay's own rules |

Per listing, the owner also sets a **floor price**, **facts** about the item (used by Claude and the engine, cited
"from you"), an **own price**, and **collection only**, under Listings.
