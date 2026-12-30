# EBayManager

An approval-first selling assistant for eBay UK. It watches your listings, prices them from the live market,
builds new listings from photos, drafts replies to buyers and suggests offers and promotion. **Nothing changes
on your eBay account until a person approves it**, from a push notification or the app's Inbox.

It runs on your own Azure subscription with your own eBay and Anthropic keys, and serves one installable app
(PWA) for phone and desktop.

![The approval inbox on desktop](docs/showcase/img/pwa-approval-desktop.jpg)

## Features

- **Approvals for everything.** Every price, revision, offer, message, promotion and new listing is a proposal
  with a reason. Approve or reject it from a Web Push notification or the Inbox. A History tab keeps every outcome.
- **Market-based pricing.** Each price check searches eBay's live listings for the same item in the same
  condition, adds sold prices from Trawl and CompsAPI when configured, and prices just under realistic competition.
  It never goes below your floor and never moves more than 10% in one step ([the selling system](docs/selling-system.md)).
- **New listings from photos.** A wizard checks your photos, identifies the item, looks up specifications only
  for an exactly identified product (with sources), writes the title and description, prices it and works out
  postage ([add listing](docs/add-listing.md)). Optional self-hosted photo tools remove backgrounds, erase clutter
  and upscale ([photo AI](docs/imageai.md)).
- **A nightly review** at 02:00 UTC: snapshot and sales sync, health flags, a price review, and a "sales ladder"
  that gives a slow listing one push a week (better title and specifics, promotion, an offer to watchers, then price),
  plus bundle discount suggestions.
- **Buyers and offers.** Every 5 minutes it reads Best Offers, questions and sales. The pricing engine suggests
  accept, counter or decline, Claude drafts replies in your style, and you approve each one. Nothing is
  auto-accepted or auto-declined.
- **Store Pulse and Insights** for sales, traffic, spend and service health, plus Inbox to-dos when an outside
  service fails or eBay refuses a change.
- **Up to three people:** one owner and two managers, each signing in with email and an authenticator code.

## How it stays safe

| Safeguard | Where |
| --- | --- |
| One write gate. Only `ebayWrite()` may call eBay write endpoints, and only for an approved proposal with `WRITE_MODE=approval` and changes not paused. Every write is audited | `src/ebay/write.ts` |
| An allowlist of every eBay call the app may make; anything else is refused | `src/ebay/allowlist.ts` |
| Prices, offers, messages, promotion, new and ended listings and policies can never auto-apply, whatever the settings say | `src/rules.ts` |
| Source-scanning tests fail if any other code reaches an eBay write endpoint | `test/safety.test.ts` |
| The site is hidden: a blank 404 for anyone not signed in, with the sign-in page at a secret address | `src/signin.ts` |
| Sandbox and production are separate Azure resource groups and databases; production scripts refuse to run without `EBAY_CONFIRM_PRODUCTION=yes` | `infra/`, `scripts/` |

The full model is in [security.md](docs/security.md) and [approvals.md](docs/approvals.md).

## Architecture

TypeScript on Azure Functions (Flex Consumption), Cosmos DB for NoSQL (free tier), Blob Storage, Key Vault and a
Storage Queue, deployed with Bicep. eBay's Trading API (XML) and REST APIs; Claude through the Anthropic API
(Sonnet for listings and photos, Haiku for triage and drafts). The app is Vite, Preact, Tailwind and Framer
Motion, served by the same Function App. See [architecture.md](docs/architecture.md).

## Quick start

Try the app on sample data, with no accounts:

```sh
npm ci
npm run typecheck && npm test
MOCK=1 npm run dev:web
```

To deploy it for real (Sandbox first, then your own eBay account), follow [docs/setup.md](docs/setup.md). You need
an eBay UK seller account, an eBay developer account, an Anthropic API key and an Azure subscription.

## Documentation

All docs are indexed in [docs/README.md](docs/README.md). The main ones:

- **Using the app:** [the app](docs/app.md), [approvals](docs/approvals.md), [new listings](docs/add-listing.md),
  [listing assistant](docs/listing-assistant.md)
- **How selling works:** [the selling system](docs/selling-system.md) (the stock-market view and every pricing
  rule), [pricing engine](docs/pricing-engine.md), [sold-price data](docs/sold-price-data.md)
- **Operating:** [setup](docs/setup.md), [running it](docs/operations.md), [architecture](docs/architecture.md),
  [security](docs/security.md), [safety and environments](docs/safety-and-environments.md)
- **Development:** [development](docs/development.md), [design system](docs/design-system.md)

A portfolio showcase on sample data is in [docs/showcase/](docs/showcase/).
