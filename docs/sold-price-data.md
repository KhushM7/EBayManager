# Sold-price data

Where the pricing engine's "trade tape" (what buyers actually paid) comes from, and the rules for using it. How the
engine uses the sales is in [pricing-engine.md](pricing-engine.md) and [selling-system.md](selling-system.md).

## Why not eBay's own sold data

eBay's only official API for other sellers' sold prices, **Marketplace Insights**, is a limited-release API for
businesses eBay approves, reportedly closed to new applicants, and limited to 90 days even when granted
([eBay overview](https://developer.ebay.com/api-docs/buy/marketplace-insights/overview.html)). The old Finding API
`findCompletedItems` was decommissioned in February 2025, and its replacement, the Browse API, covers **active
listings only**. Terapeak (Seller Hub research) has no API or export. Scraping eBay's sold pages yourself breaks
eBay's User Agreement and would put the account at risk, so the app never does it.

## The sources

| Source | What it gives | Where |
| --- | --- | --- |
| **The owner's own sales** | Exact price, postage and date of every order, from the Fulfillment API (90 days) and the nightly sync | `src/sales.ts`, `orders` container |
| **eBay Browse** (official) | Live competing listings: asking price, postage, condition. Not sales, but the "order book" the seller rule prices against | `src/ebay/browse.ts` |
| **Trawl** (`api.trawl.dev/ebay/v1/sold`) | Sold ebay.co.uk listings with price, postage, condition and date, going back years | `src/solddata.ts` |
| **CompsAPI** (`api.compsapi.com/v1/sold`) | Sold ebay.co.uk listings for 1 year, including the real accepted Best Offer price | `src/solddata.ts` |

Neither Trawl nor CompsAPI is an official eBay API, and neither says exactly how it collects its data. So:

- **Only search words leave the app**, never the owner's item numbers, account or buyers.
- Each provider works only when its key is set; remove a key and pricing carries on from the other sources.
- Every price label names its evidence, so their numbers are never presented as eBay's.

## How sold data is used

| Rule | Value |
| --- | --- |
| Both providers are searched and **pooled**, each eBay item once | Where both saw a sale, the record with the real price wins (CompsAPI knows accepted Best Offer prices) and gaps such as postage are filled from the other (`poolSales`) |
| Best Offer sales known only at the listed price | Left out of the price (they overstate what the buyer paid) |
| Trawl's UK prices include eBay's Buyer Protection fee | Taken back out (10p + 7% of the first £20 + 4% to £300 + 2% to £4,000, the inverse of `src/buyerfee.ts`), so they compare with the owner's own sale prices (`withoutBuyerFee`) |
| CompsAPI prices are in USD | GBP from `native_price`; rows without it use the rate implied by the others |
| Cache | Each search is kept 30 days, so the same search never costs twice |
| Monthly caps (free tiers), enforced before any call | Trawl 250 credits (1 per page of up to 100 sales), CompsAPI 100 requests |
| A second key per provider (`TRAWL_API_KEY_2`, `COMPSAPI_KEY_2`) | Takes over when the first runs out for the month, by the provider's own figures, the app's count, or the provider refusing it |
| History searched | Up to 2 years (CompsAPI at most 1) |
| When sold data is searched | Price checks, the nightly price review (5 listings a night), offer answers and new listings |

When both providers are out of searches, prices fall back to live listings and the owner's own sales, with lower
confidence.

## Allowances and alerts

**Settings → Usage and APIs** shows what's left of each provider's month, per key. An Inbox to-do and a
notification are filed when searches run low: with two keys, once the first is used up and the second is under
10% (`src/allowance.ts`).

## Setting it up

Add `TRAWL_API_KEY` and `COMPSAPI_KEY` (and optionally the `_2` keys) to the vars file, then run
`node scripts/azure-secrets.mjs <env>`. Free plans: [Trawl](https://trawl.dev/docs),
[CompsAPI](https://compsapi.com/docs).
