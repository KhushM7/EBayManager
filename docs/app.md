# Using the app

EBayManager is one web app for phone and desktop. It is a Progressive Web App (PWA): open it in Chrome and choose
**Install app**, and it gets its own icon, runs full screen and receives push notifications with **Approve** and
**Reject** buttons. It is served by the same Azure Function App as the backend, so there is nothing else to install.

Signing in, roles and the hidden site are covered in [security.md](security.md); what needs approval in
[approvals.md](approvals.md).

## Getting started on a phone

1. Open your private sign-in address, and sign in with your email and the 6-digit code from your authenticator
   app. Leave **Stay signed in on this device** ticked on your own phone.
2. In Chrome's menu, choose **Install app**.
3. In the installed app, open **Settings → Notifications** and turn them on.

## Screens

| Screen | What it shows | What you can do |
| --- | --- | --- |
| **Inbox** (home) | **To decide:** the Today card (last night's summary), then to-dos (questions to answer, things Claude can do, things to do yourself), then suggestions waiting for approval, each with old → new values, a few short points (why, market, options, confidence; the rest under Details, see [approvals.md](approvals.md)) and any warnings. Suggestions approved but not finished (held, sending, refused by eBay) are pinned at the top. **History:** every closed suggestion and to-do with its outcome, with filters and search | Approve or reject (swipe or tap), approve several at once, edit a reply before approving, answer or dismiss a to-do |
| **Offers** | Every Best Offer eBay has shown the app, live and past, with the engine's suggested answer, and recent sales | Accept, counter or decline (each becomes a suggestion to approve) |
| **Messages** | Conversations with buyers, latest at the bottom | Reply (the reply becomes a suggestion to approve) |
| **Listings** | Every live listing as a card: photo, price, watchers, views, days listed, floor and pending suggestions | Price check, review with Claude, **Edit photos** (reorder, edit, remove or add a live listing's photos: [add-listing.md](add-listing.md#editing-a-live-listings-photos)), and per listing (owner): floor price, facts about the item, own price, collection only |
| **Sell** (`/new`) | The New listing wizard: photos, facts, description, price, postage, review ([add-listing.md](add-listing.md)) | Save drafts, send for approval |
| **Insights** | Sales, revenue, sell-through, traffic, Claude spend and store health over 30 days | Run the nightly check now |
| **Bundles** | The Bundle discount assistant: groups of related listings, safe percentages and the steps to set them on eBay ([selling-system.md](selling-system.md#bundles-basket-orders)) | Activate, swap, dismiss, "I've done this" |
| **Store Pulse** | The first-day audit: a ring of passed checks and a summary of listings, sold history, ended listings and settings ([listing-assistant.md](listing-assistant.md)) | Run it again (owner) |
| **Activity** | The audit log: every eBay change, refusal and failure, and who approved it | Filter by outcome |
| **Settings** | **Changes to eBay** first (Pause all changes, and why changes are held), then Account (sign out, people), Notifications, eBay connection, Reply style, your rules for titles and descriptions, and Usage and APIs (Claude credit, sold-data searches, service health) | Pause or resume, manage devices, edit the reply style and listing rules, enter the Claude balance (owner) |

A small pill at the top of every screen shows where you are: **Sandbox · test account** (amber) or **Live account
· read-only** (blue). On the live account with changes on, there is no pill. Notification titles carry the same
prefix, for example `[SANDBOX] Price: 24.99 → 22.50`.

## The Today card

The top of the Inbox shows last night's summary (`web/src/today.tsx`, built by `src/summary.ts`, served by
`GET /api/summary`). One line for the shop ("7 listings · 52 views this week (+12%) · 9 watching (+1) · 1 offer · no
sales"), then one row per live listing, the ones that moved first: its title and a collapsed line of the figures
that moved and what happens next. Tap a row for the bullets: views and search impressions against the week before,
watchers against yesterday, offers and sales, anything brought forward tonight ("Brought forward: 1 new watcher
since yesterday"), labels filed tonight, and the sales ladder's next step. It is information only: nothing on it
changes eBay.

**Morning summary notification** (a tick box on the card, owner only, off by default; `POST /api/summary/push`)
sends the shop line as a notification after each nightly run.

## Notifications

A notification arrives for each new suggestion, with **Approve** and **Reject** buttons. On the live account, the
buttons also need the signed-in session of the phone that received it, so a forwarded link is useless. By default
there, replies to buyers and offer answers open the app to approve, so they can be read and edited first.

Settings → Notifications shows this device's status, every device that gets notifications and when the last one
was sent. A notification can fail to arrive if Chrome's site data is cleared, its notification permission is turned
off, or Android puts Chrome's battery use on **Restricted**. The app re-subscribes each time it opens.

[ntfy](https://ntfy.sh) can be set up as a fallback channel (`NTFY_TOPIC`); its notifications open the signed
approval page.

## When things run

| When | What |
| --- | --- |
| 02:00 UTC nightly | Listing snapshot and traffic, sales sync, health checks, event triggers, the sales ladder, price review, promotion, offers to watchers, Claude listing reviews, learning, bundles, clean-up, the daily summary, the Power BI export and service checks |
| Every 5 minutes | New Best Offers, buyer questions and sales |
| When you ask | Price checks, Claude listing reviews, the first-day audit and new listings run as background jobs; the screen updates when they finish |

## How it's built

- **Frontend:** Vite, Preact and TypeScript in `web/`, built to `web/dist` and bundled into the Function App, which
  serves it with security headers. Tailwind v4 and Framer Motion. Look and motion: [design-system.md](design-system.md).
- **API:** JSON routes under `/api/*` in `src/api.ts`, behind the session cookie and the `X-EbayManager` header.
- **Push:** Web Push with one `VAPID_KEY` secret. Encryption (RFC 8291) and VAPID (RFC 8292) are written on Web
  Crypto in `src/push.ts`, with no library.
- **Service worker** (`web/public/sw.js`): shows notifications, posts the signed decision when a button is tapped,
  and caches the app shell so the app opens offline. Data is always fetched live.
