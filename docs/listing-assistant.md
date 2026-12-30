# Listing assistant

How Claude helps with listings and buyers, and the rules it works under: the first-day audit, the nightly listing
review, published specifications, photo guidance, the reply style and the owner's standing listing rules. Making a
new listing end to end is in [add-listing.md](add-listing.md).

The app assumes the person listing has never sold on eBay. It explains every step, **never guesses a fact about an
item**, and asks when it can't find something out for certain. Claude only ever drafts: every change is a proposal
a person approves.

| Job | Model | Where |
| --- | --- | --- |
| Identifying items, grading comparables, the nightly listing review, reply drafts, bundle groups, listing rules | Claude Haiku | `src/claude.ts` (`MODELS`) |
| Listing reviews you start, new listing text and photo review, published specifications, learning the reply style | Claude Sonnet | |

All Claude spend is capped at $1 a day ([selling-system.md](selling-system.md#approvals-and-safety)).

## First-day audit (Store Pulse)

A read-only review of the whole account (`src/firstday.ts`), run once when the account is connected and again
whenever the owner asks. It is shown on **Store Pulse**.

| Area | What it reads | What it reports |
| --- | --- | --- |
| Live listings | Every listing in full: title, specifics, description, photos, price, postage, returns, Best Offer, promotion, views, watchers | Missing required or recommended specifics (from eBay's Taxonomy for the category), weak titles, thin descriptions (one that only repeats the title counts as none), photo count, price against the engine, revise-or-relist advice |
| Sold history | Orders (Fulfillment, last 90 days) and the sold list | What sells, at what price, and how fast |
| Ended unsold | Ended listings | Why each likely didn't sell |
| Messages | Questions and the owner's past replies | The reply style guide (below) |
| Settings | Business policies, or each listing's own returns and postage | Whether returns meet the rule: accepted, 30 days, buyer pays return postage |

The audit changes nothing. Its fixes become ordinary proposals (prices from the engine, return-policy fixes) or Inbox
to-dos ([approvals.md](approvals.md#to-dos)): a question only the owner can answer, "let Claude improve this listing",
or something to do by hand. **Revise or relist:** revise when 3 or more people watch (ending the listing would lose
them); relist with the fixes after 90+ quiet days.

## Nightly listing review (triage)

Each night the sales ladder decides which listings need a better title and item specifics
([selling-system.md](selling-system.md#liquidity-and-the-sales-ladder-what-to-do-with-a-slow-position)). Claude
looks at up to 5 of them, least recently looked at first, and may propose one small change. A listing whose views
or search impressions doubled or halved week on week is looked at that night too, past the ladder's weekly wait
([selling-system.md](selling-system.md#event-triggers-when-something-changes-dont-wait-the-week)). An unchanged
listing (same flags, title, price, owner's facts, watchers and views band) keeps its last review for 7 days, and no listing edit is proposed for a listing changed in the last 7 days.
Title and description changes aren't proposed while the listing has an open offer or a sale, since eBay refuses
them.

## Facts: never assume

1. Claude identifies the item from the title, description, photos and the owner's facts.
2. **Only when it is certain of the exact product**, Claude (Sonnet with web search) looks up the manufacturer's
   published specifications: dimensions, weight, model number (`src/specs.ts`). Each spec keeps its source page,
   and the code drops any spec whose source wasn't a page that search returned, and all of them if the product isn't
   exactly identified. Specs are stored per title, so each product is looked up once.
3. **If it isn't certain,** it asks a short, specific question instead of filling in a likely answer, for example
   "Is this the 64 GB or the 128 GB model? The label is under the battery cover."
4. **Condition, faults and what's included** come from the owner and the photos, never from the web.
5. Item specifics are filled only from confirmed facts. Every fact in a draft shows its source: "photo", "from you"
   or a manufacturer page.

The owner's facts for a listing (Listings → the listing's facts box, or an answered to-do) reach Claude and the
pricing engine, cited "from you".

## Taking the photos

Before the camera opens, the app shows a short checklist, then checks each photo on the phone as it's taken
(`web/src/photocheck.ts`, `web/src/listing/checks.ts`) and says exactly what to retake and why:

- **Light:** daylight from a window, or two lamps either side. No flash. Evenly lit, no dark corners.
- **Background:** plain, uncluttered and **the same every time** (a white or light grey sheet, card or wall), so every
  listing looks like it's from the same shop.
- **Framing:** the item fills most of the frame, straight on, with nothing else in shot. Square or 4:3, at least
  1600 px on the long side (eBay's minimum is 500 px).
- **Shots:** front, back, sides, top and bottom, labels, the model number or serial plate, every accessory, the box,
  and a close-up of **every flaw**. For clothes: flat lay front and back, the label, the size tag and the fabric.
- **Scale:** something everyone knows the size of, when size matters.
- **Focus:** blurry photos are flagged for a retake.

## Replies in the owner's voice

Reply drafts follow a **style guide** learned once from the owner's past answers to buyers (`src/style.ts`): tone,
length, greeting, sign-off, habits, example phrasings (with item details replaced by placeholders) and things the
owner avoids. It learns only from replies before a sale, never records typos, refunds or a price stance, and contact
details are scrubbed in code. The owner can edit it under **Settings → Reply style**; relearning never overwrites
those edits unless asked.

The drafting rules always win over the style: only facts from the listing, no price agreements, everything kept on
eBay, no buyer names. Offer messages must match the answer the code decided and never mention another price.

## The owner's listing rules

A suggestion box for how listings are written (`src/guidance.ts`, **Settings → Your rules for titles and
descriptions**, or "Teach Claude" in the New listing wizard; owner only). The owner says what should change ("head
the list of flaws 'Problems'"; "always say it's from a pet-free, smoke-free home"), Claude turns it into a one-line
rule to confirm, and every later listing follows it, with no code change. The limits are in
[selling-system.md](selling-system.md#rules-the-owner-can-edit-in-the-app).
