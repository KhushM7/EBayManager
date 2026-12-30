# New listings

How a new listing is made, from photos to a `create_listing` proposal, and the rules behind it. The fact and photo
rules it follows are in [listing-assistant.md](listing-assistant.md); its price comes from the
[pricing engine](selling-system.md).

## The wizard

**Sell** (`/new`, `web/src/wizard.tsx`) runs on the drafts server (`/api/drafts`: `src/drafts.ts`,
`src/newlisting.ts`). Any of the three people can draft and approve a new listing.

| Step | What happens |
| --- | --- |
| 1. **Show it off** | Take or upload up to 12 photos. Each is checked on the phone, instantly and free: resolution, brightness, glare, blur, framing, a repeated shot, with retake advice and "Keep anyway". Photos are resized to at most 2400 px and re-encoded, which drops location data, then stored privately |
| 2. **What is it?** | One Claude (Sonnet) look at the whole set: what the item is, and which shots are missing for this kind of item. A short form asks only what the owner alone knows: condition in plain words, does it fully work, any marks, what's included |
| 3. **Tell its story** | eBay's category suggestions; item specifics filled only from confirmed facts; a title (80 characters, the words buyers search) and a description in the owner's voice, following the owner's listing rules. Every field can be edited |
| 4. **Set your price** | The pricing engine on the draft, with its evidence. Nothing comparable: "Set the price yourself" (an own price, re-checked weekly). Floor price optional; Best Offer on by default |
| 5. **Postage** | Live quotes for the parcel, or collection |
| 6. **Ready to list** | eBay checks the listing (`VerifyAddFixedPriceItem`), errors explained in plain words, fees shown. It then becomes a `create_listing` proposal in the Inbox |

**Publishing, on approval only.** Through the write gate: the photos are uploaded to eBay as bytes (Media
`createImageFromFile` on production, `UploadSiteHostedPictures` on Sandbox), never as a link to our storage, then
`AddFixedPriceItem`, then the audit log. The new listing appears in Listings.

**Drafts** are saved at every step and resumable from the drafts list, where each can be renamed (the name is for
the list only) or deleted. A draft untouched for 30 days is abandoned and its photos deleted; a published listing's
photos are deleted from our storage 30 days after it goes live (eBay keeps its own copies).

## Photo edits

**The item must stay true; its surroundings can be cleaned up.** eBay requires photos to show the actual item, and a
buyer must be able to trust them.

- **Allowed:** crop and straighten, exposure, contrast, white balance and sharpening on the whole photo; brightening
  a plain background to white (the edge-based "magic wand"); **AI background removal** (the item cut out onto white);
  **spot removal of clutter around the item** (a cable, a box, a mark on the wall behind it); and **AI upscale** up
  to 2400 px. The AI tools run in the owner's own container ([imageai.md](imageai.md)) and cost nothing unless used.
- **Never:** removing, hiding or retouching anything on the item itself (marks, scratches, wear, damage, missing
  parts), changing its colour, shape or size, or adding objects that aren't there. The spot-removal brush is for the
  background only, and the editor says so.
- **Always:** the original is kept and one tap switches back. Every edit is recorded on the photo (`ALLOWED_EDITS` in
  `src/drafts.ts`), and the photo checks run again on the result.

**Adjust** (`web/src/listing/adjust.tsx`, maths in `frame.ts`): rotate in quarter turns, drag, pinch or slide to
zoom, a thirds grid, and the shapes Square, 4:3 or Original. **Centre on item** puts the item's estimated centre in
the middle so it fills about two thirds of the frame, never cutting it off or going under eBay's 500 px minimum.
**Arrange** (`arrange.tsx`): drag the tiles into order; the first is the main photo.

## Editing a live listing's photos

For photos uploaded wrongly (in the wrong order, crooked, badly cropped) on a listing that's already live, without
making the listing again. **Edit photos** on a listing's card in Listings opens `/listings?photos=<item id>`
(`web/src/listing/editphotos.tsx`), with the same photo step as New listing: arrange, the editor (rotate, crop and
shape, straighten, light, Magic tools), remove, take or upload more. It works on phone and desktop.

- **Reading the photos** (`src/listingphotos.ts`): the server reads the listing (`GetItem`) and fetches each photo
  from eBay's picture host through `src/ebay/pictures.ts` (https, eBay's picture hosts only, no redirects, eBay's
  largest size first), then stores them privately as a draft marked `edit_of`, served from the app's own address
  so the editor can use them. A listing with a photo off eBay's picture service, or one that can't be read, is
  refused rather than shown without it, since saving would delete that photo. Edit drafts never show in the drafts
  list and take photo changes only.
- **Saving** files a `photos` proposal and approves it with the same tap, as with a message a person writes; anyone
  who can make a new listing can do it. The write gate uploads only new and edited photos (each upload audited),
  keeps every unchanged photo's eBay address, and sends `ReviseFixedPriceItem` with `PictureDetails` alone, in the
  chosen order (the first is the main photo). The title, description, price and the rest are never sent. With
  writes off it's recorded only; with changes paused it's held until resumed. If the photos were changed on eBay
  since the edit started, saving refuses, so nothing removed there comes back.
- **A refusal** shows eBay's answer, files the usual "eBay refused" to-do, and reopens the edit with the work kept.
  The edit's photos are deleted 30 days after it's applied, like a published draft's.

## Postage

Quotes come from the **Parcel2Go Quoting API** (`src/postage.ts`, reference in [parcel2go-api.md](parcel2go-api.md)):

1. The parcel's size and weight (and value) are sent to Parcel2Go. Never an address.
2. Only the carriers eBay uses for Simple Delivery are kept: **Evri, Royal Mail, DHL and InPost**.
3. The cheapest is shown as the postage estimate, with the carrier and service named.

Collection in person is offered as well by default, and a listing can be collection only. **Simple Delivery** can't
be set through eBay's API (nor seen through it: a switched listing still reports its flat Royal Mail charge), so after
a listing is published the app files one ordinary to-do (Done or Dismiss) to switch it in Seller Hub: three short
steps naming the exact package size to pick, under a red warning that a smaller size means paying the difference
when it sells. The size is the smallest every side fits, with the weight kept 5% under the band; items over £750
need their own postage.

A posted item (not collection only or courier) needs a postage size before the draft can be sent for approval, so
the to-do can name it.

## Safety

- Publishing is a `create_listing` proposal through `ebayWrite()`: no new way to change eBay.
- Photos never get a public address: Claude receives them as image data, eBay as uploaded bytes. They are served
  only to a signed-in person, and location data is stripped on the phone and again on the server.
- Only facts with a source go into the listing; a test checks that a draft's specifics come only from facts marked
  "photo", "from you" or a cited page.

## Cost

About $0.30 to $0.80 of Claude per listing (photo review, identification, specifications, text) and 2 to 4
sold-data searches. Nothing is spent until the photo review is asked for.

## Tests

`test/drafts.test.ts`, `test/newlisting.test.ts`, `test/listing-checks.test.ts`, `test/listing-frame.test.ts`,
`test/listing-tidy.test.ts`, `test/editor-geometry.test.ts`, `test/editor-pixels.test.ts`, `test/postage-plan.test.ts`,
`test/listingphotos.test.ts`.
