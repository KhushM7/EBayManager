# Approvals

Every change to the eBay account needs a person's approval: prices, titles, item specifics, ad rates, offers,
messages and new listings alike. Claude and the scheduled jobs can only create **proposals** (shown in the app as
suggestions). A proposal changes eBay only after someone approves it, and only through the
[write gate](safety-and-environments.md#the-write-gate).

## What needs approval

| Kind | What it changes | eBay call | Built |
| --- | --- | --- | --- |
| `price` | A listing's price, moving any Best Offer auto-accept and auto-decline prices with it | Trading `GetItem`, then `ReviseFixedPriceItem` | Yes |
| `revise` | Title, description, item specifics, Best Offer setting | Trading `ReviseFixedPriceItem` | Yes |
| `photos` | A live listing's photos (order, edits, removed, added), from **Edit photos**: filed and approved by the same tap | Media `createImageFromFile` for new and edited photos, then Trading `ReviseFixedPriceItem` with `PictureDetails` only | Yes |
| `create_listing` | Publishes a new listing with its photos | Media `createImageFromFile`, Trading `AddFixedPriceItem` | Yes |
| `message` | A reply to a buyer's question | Trading `AddMemberMessageRTQ` | Yes |
| `new_message` | A message a person wrote to a buyer | Message `sendMessage` | Yes |
| `best_offer_response` | Accept, decline or counter a Best Offer | Trading `RespondToBestOffer` | Yes |
| `offer_to_watchers` | 5% off for 2 days to interested buyers | Negotiation `sendOfferToInterestedBuyers` | Yes |
| `promote` | Start, change (2% to 4%) or end a Promoted Listings ad | Marketing `createCampaign`, `createAdByListingId`, `updateBid`, `deleteAd` | Yes |
| `end_listing` | End a listing early | Trading `EndFixedPriceItem` | No builder yet: can be approved but waits |
| `relist` | Relist an ended, unsold item | Trading `RelistFixedPriceItem` | No builder yet |
| `policy` | A return, postage or payment business policy | Account API | No builder yet |
| `combined_postage` | The shop's flat combined postage rule (made or changed: at most £20 for each extra item, or a percentage off), and that rule set on the listings named | Account v2 `createFlatShippingRules` or `updateFlatShippingRules`, then `getCombinedShippingRules` to read its id; per listing Trading `GetItem` and `ReviseFixedPriceItem` with the postage copied whole plus `ShippingDiscountProfileID`. Listings it can't change safely go in one Inbox to-do | Yes |

Every kind except `revise` and `relist` is in `LOCKED_KINDS` (`src/rules.ts`): it can never be applied without a
person's tap, whatever any setting says. Changing that list needs a code change and a deploy. There is no
auto-apply today; the list is the guard if one is ever added.

## What doesn't need approval

These never change anything on eBay:

- Reading listings, orders, messages, traffic and market data.
- Nightly snapshots, price checks, Claude's analysis and drafts. Creating a proposal changes nothing.
- The owner's settings kept in the app: floor price, own price, facts, collection only, listing rules, reply style.
- Inbox to-dos (below).

## To-dos

The Inbox holds two things: **suggestions** (proposals, which change eBay once approved) and **to-dos**, which
never change eBay. A to-do is something only a person can do, filed by the first-day audit and the nightly run
(`src/todos.ts`). Each leads with what to do and names the listing:

| Kind | Example | Action | Who |
| --- | --- | --- | --- |
| Answer | The pricing engine's question, missing measurements, a fault to describe | The answer is saved as the owner's facts for the listing (cited "from you"); an engine question also starts a fresh price check | Owner |
| Claude can do this | "Let Claude improve this listing" | Runs the Claude listing review, which files ordinary suggestions | Anyone |
| For you to do | Add photos, turn on Best Offer, set bundle discounts on eBay | Done or Dismiss | Anyone |
| Postage size | "Postage too small", "Check the postage size", "Switch postage to Simple Delivery" ([postage size check](listing-assistant.md#postage-size-check)) | **Re-check** or **Confirm the packed size**; these can't be dismissed or ticked off | Anyone |
| eBay refused | A change eBay turned down, with each call sent and eBay's reply | Done or Dismiss; for a refused price, **Try again** files the same price as a new suggestion (floor checked again) | Anyone |

- A health flag alone is never a to-do: the sales ladder files the step that can be taken as a suggestion, and
  nothing when there isn't one.
- A finding that already has a suggestion gets no to-do. One to-do per check and listing: the audit and the nightly
  file the same one, not two.
- A rerun refreshes open to-dos and resolves those whose problem has gone. A dismissed or done to-do stays closed
  unless the problem changes. To-dos for ended listings close.
- With Claude switched off, to-dos only Claude could act on aren't filed.

## Proposal lifecycle

```mermaid
stateDiagram-v2
    [*] --> pending: filed with a reason and flags
    pending --> rejected
    pending --> expired: after 7 days, superseded, or the listing sold or ended
    pending --> approved
    approved --> applying: the gate claims it
    approved --> approved: held while changes are paused
    applying --> applied
    applying --> failed: eBay refused (shown in the Inbox)
    pending --> agreed: approved while read-only (dry run, never applied)
```

- **One at a time:** one pending price, revision or ad proposal per listing; a newer one replaces the older.
  Replies and offer answers never replace each other, since each answers a different buyer.
- **Unfinished drafts:** a draft that can't become an eBay call yet (an empty reply, a kind without a builder) stays
  pending when someone taps Approve, with the reason.
- **Editing:** pending replies and offer answers can be edited in the Inbox before approving.
- **Answered elsewhere:** a draft reply closes by itself when its question is answered outside the app (in the
  eBay app, say). Each poll closes any whose question eBay no longer lists as unanswered, and approving one checks
  eBay first, so a buyer never gets a second answer. An offer answered on eBay closes the same way.
- **Paused:** an approved proposal is applied at once by the write gate. While changes are paused it stays approved
  and is applied when the owner resumes.
- **Read-only:** while the live account is read-only, proposals are dry runs: approving one records it as agreed
  and nothing is sent.
- **Sold or ended listings:** the nightly closes their pending price, edit, ad, offer and end proposals and their
  to-dos. Replies stay.
- Each proposal stores the old value, the new value, the reason and any guardrail flags (for example "more than
  10% change").
- **Short points** (`src/brief.ts`): each suggestion also carries a brief on its payload, shown in the Inbox and sent
  as the push body: **Change** (for example £5.46 → £4.99 (−9%)), **Why** (one or two short reasons with their
  numbers), **Market** (one line: what sold and the cheapest live listing), **Options** (the engine's prices, the
  recommended one marked) and **Confidence**. Everything else (set-aside counts, the engine's full reasoning) sits
  behind a collapsed **Details**. Price briefs are built from the engine's decision; Claude's reason is one sentence
  of 15 words or fewer and never repeats the engine. Older proposals without a brief have one read from their
  reason: split into sentences, repeats dropped, options and confidence picked out. To-do details show as a few
  points, with the rest under Details.

## History

The Inbox has two tabs. **To decide** holds pending suggestions and open to-dos. **History** holds everything
closed, each with one plain outcome, filters and search.

- **Events** (`src/store/events.ts`): every change to a suggestion or to-do writes one event in the same batch,
  never changed or deleted: filed, notified, seen, edited, approved, sending, applied, failed, rejected, expired,
  done, dismissed, resolved, reopened, with who and why.
- **Why it closed** (`closed_reason`): ran out of time, replaced by a newer one, problem gone, listing sold or
  ended, answered on eBay outside the app, replaced by a later run, or the buyer's account deleted.
- **No buyer's words:** suggestion events carry ids and codes only.
- Background job results are kept 30 days; `node scripts/export-jobs.mjs <env>` saves them to `exports/` (gitignored)
  before they expire.

## How to approve

| Channel | How | Protected by |
| --- | --- | --- |
| Push notification | **Approve** and **Reject** buttons; the service worker posts the signed decision without opening the app | An HMAC-signed link with a 7-day expiry, plus, on the live account, the receiving device's session |
| Inbox | One at a time (swipe or tap), or tick several and approve together. Shows old against new | The session cookie and the `X-EbayManager` header |
| ntfy (optional fallback) | Opens the signed `/decide/:id` page, whose button posts the decision | The signed link |

- Deciding needs a POST. A GET only shows the confirmation page, so link previews can't approve anything.
- The signature covers the proposal id, the decision and the expiry. Claude's tools never see the signing key.
- No tool, MCP or otherwise, can apply a proposal: only `/decide/:id` and the app's API can.
- Batch approval decides each proposal on its own, so one failure doesn't block the rest.
