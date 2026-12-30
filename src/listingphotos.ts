import type { Env } from "./env";
import type { DraftPhoto, DraftRow } from "./store";
import { getItem } from "./ebay/trading";
import { fetchPictureForEdit, isEbayPictureUrl, pictureUrls } from "./ebay/pictures";
import { isJpeg, jpegSize, MAX_PHOTO_BYTES, MAX_PHOTOS, stripJpegMetadata } from "./photos";
import { photoKey, view } from "./drafts";
import { createProposal } from "./proposals";
import { log } from "./log";

// "Edit photos" on a live listing (docs/add-listing.md, "Edit a live listing's photos"). The listing's photos are
// read from eBay (GetItem, then each photo from eBay's picture host through src/ebay/pictures.ts) into a draft,
// so the person edits them with New listing's own photo tools: order, rotate, crop, straighten, light, the
// Magic tools, remove and add. The app serves them from its own address, so the editor's canvas can use them.
//
// Saving files a `photos` label, which the person approves with the same tap (like a message or an offer
// answer they wrote). Only the write gate changes eBay: it uploads new and edited photos, keeps every unchanged
// photo's eBay address, and revises the listing with the whole picture list and nothing else, so the
// title, description, price and the rest of the listing stay as they are.

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const bad = (error: string, status = 400) => json({ error }, status);

/** A label still on its way to eBay: the edit waits for it rather than starting another. */
const IN_FLIGHT = ["pending", "approved", "applying"];

/** One photo from eBay, checked as an upload is (a JPEG of readable size, metadata stripped), without the 500 px minimum: it's already on the listing. */
function acceptEbayPhoto(bytes: Uint8Array): { bytes: Uint8Array; width: number; height: number } {
  if (bytes.length > MAX_PHOTO_BYTES || !isJpeg(bytes)) throw new Error("not a JPEG");
  const size = jpegSize(bytes);
  if (!size) throw new Error("its size couldn't be read");
  return { bytes: stripJpegMetadata(bytes), ...size };
}

/**
 * A listing's photos as the list the gate sends: each photo's eBay address while its original is used, else the
 * stored photo (new, or an edited copy) for the gate to upload. Order as in the draft, main photo first.
 */
export function photosToSend(d: Pick<DraftRow, "photos">): ({ url: string } | { key: string })[] {
  return d.photos.map((p) => {
    if (p.use_edited && p.edited) return { key: p.edited.key };
    if (p.ebay_url) return { url: p.ebay_url };
    return { key: p.key };
  });
}

/** Whether saving would change anything on eBay: a new or edited photo, one removed, or a new order. */
export function photosChanged(d: Pick<DraftRow, "photos" | "edit_of">): boolean {
  const list = photosToSend(d);
  const was = d.edit_of?.urls ?? [];
  return list.length !== was.length || list.some((x, i) => !("url" in x) || x.url !== was[i]);
}

/** The same photos in the same order, by their eBay path (a query part like ?set_id may differ between reads). */
export function samePictures(a: string[], b: string[]): boolean {
  const path = (u: string) => {
    try {
      const x = new URL(u);
      return x.host + x.pathname;
    } catch {
      return u;
    }
  };
  return a.length === b.length && a.every((u, i) => path(u) === path(b[i]));
}

/** The newest photo edit for a listing, any status. */
async function latestEdit(env: Env, itemId: string): Promise<DraftRow | null> {
  const rows = [...(await env.store.drafts.list("open")), ...(await env.store.drafts.list("submitted"))].filter((d) => d.edit_of?.itemId === itemId);
  return rows.sort((a, b) => b.updated_at - a.updated_at)[0] ?? null;
}

/** Reads the listing's photos from eBay into a new photo-edit draft. Throws with words the user can act on. */
async function importListing(env: Env, itemId: string, by: string, now: number): Promise<DraftRow> {
  if (!env.photos) throw new Error("Photo storage isn't set up here.");
  const item = await getItem(env, itemId).catch(async (err) => {
    await log(env, "warn", "photos.getitem_failed", { itemId, err });
    throw new Error("eBay didn't give this listing's details. Try again in a minute; what it answered is in the log.");
  });
  const status = String(item?.SellingStatus?.ListingStatus ?? "Active");
  if (status !== "Active") throw new Error(`This listing has ${status === "Completed" || status === "Ended" ? "ended" : `the status ${status}`}, so its photos can't be changed.`);
  const urls = pictureUrls(item);
  if (urls.length > MAX_PHOTOS) throw new Error(`This listing has ${urls.length} photos, more than eBay's ${MAX_PHOTOS}.`);
  // A photo that can't be read is never left out: saving would then delete it from the listing.
  const foreign = urls.findIndex((u) => !isEbayPictureUrl(u));
  if (foreign >= 0) throw new Error(`Photo ${foreign + 1} isn't on eBay's picture service, so the app can't edit this listing's photos. Change them in Seller Hub.`);

  const d = await env.store.drafts.create(by, now, { edit_of: { itemId, title: String(item?.Title ?? ""), urls } });
  const photos: DraftPhoto[] = [];
  try {
    for (const [i, url] of urls.entries()) {
      const pic = await fetchPictureForEdit(url);
      let photo: ReturnType<typeof acceptEbayPhoto>;
      try {
        if (!pic) throw new Error("eBay's picture service didn't send it");
        photo = acceptEbayPhoto(pic.bytes);
      } catch (e) {
        await log(env, "warn", "photos.import_failed", { itemId, detail: `photo ${i + 1} ${url}: ${(e as Error).message}` });
        throw new Error(`Photo ${i + 1} couldn't be read from eBay (${(e as Error).message}). Try again in a minute.`);
      }
      const pid = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
      const key = photoKey(d.id, pid);
      await env.photos.put(key, photo.bytes, "image/jpeg");
      photos.push({ id: pid, key, width: photo.width, height: photo.height, bytes: photo.bytes.length, issues: [], hash: null, added_at: now, ebay_url: url });
    }
    for (const p of photos) await env.store.drafts.addPhoto(d.id, p, MAX_PHOTOS, now);
  } catch (e) {
    await env.store.drafts.setStatus(d.id, "abandoned", now);
    await env.photos.deletePrefix(`drafts/${d.id}/`);
    throw e;
  }
  await log(env, "info", "photos.edit_started", { itemId, detail: `${photos.length} photos read` });
  return (await env.store.drafts.get(d.id))!;
}

/** A photo edit for the app, with its label's state when it has been saved. */
async function editView(env: Env, d: DraftRow) {
  const p = d.status === "submitted" && d.proposal_id ? await env.store.proposals.get(d.proposal_id) : null;
  return { draft: view(d), label: p ? { id: p.id, status: p.status, result: p.result ?? null } : null, changed: photosChanged(d) };
}

/** The /api/listings/:id/photos routes, or null if the path isn't one. Called after sign-in and the request checks. */
export async function handleListingPhotos(env: Env, request: Request, path: string, user: { name: string }): Promise<Response | null> {
  const m = path.match(/^\/listings\/(\d{6,20})\/photos\/(start|save|discard)$/);
  if (!m) return null;
  if (request.method !== "POST") return bad("Not found", 404);
  const [, itemId, action] = m;
  const now = Date.now();
  let b: any = {};
  try {
    b = await request.json();
  } catch {}

  try {
    if (action === "start") {
      // Carry on with an unsaved edit, or show one being sent. One that was refused, rejected or only recorded
      // (writes off) opens again with the person's work, to fix and save again. `fresh` starts over from eBay.
      let d = await latestEdit(env, itemId);
      if (d && b.fresh === true && d.status === "open") {
        await env.store.drafts.setStatus(d.id, "abandoned", now);
        await env.photos?.deletePrefix(`drafts/${d.id}/`);
        d = null;
      }
      if (d?.status === "submitted") {
        const p = d.proposal_id ? await env.store.proposals.get(d.proposal_id) : null;
        if (p && IN_FLIGHT.includes(p.status)) return json(await editView(env, d));
        if (p?.status === "applied") d = null;
        else d = (await env.store.drafts.setStatus(d.id, "open", now, { proposal_id: null, submitted_at: null }))!;
      }
      return json(await editView(env, d ?? (await importListing(env, itemId, user.name, now))));
    }

    const d = typeof b.draftId === "string" ? await env.store.drafts.get(b.draftId) : null;
    if (!d || d.edit_of?.itemId !== itemId) return bad("That photo edit isn't known. Open Edit photos again.", 404);

    if (action === "discard") {
      if (d.status !== "open") return bad("It has been saved already.", 409);
      await env.store.drafts.setStatus(d.id, "abandoned", now);
      await env.photos?.deletePrefix(`drafts/${d.id}/`);
      return json({ ok: true });
    }

    // Save: a `photos` label with the whole list, which the app then approves with the same tap.
    if (d.status !== "open") return bad("It has been saved already.", 409);
    if (!d.photos.length) return bad("A listing needs at least one photo.");
    if (!photosChanged(d)) return bad("Nothing has changed yet.");
    // Someone may have changed the photos on eBay since this edit started: never put back ones they removed.
    const live = await getItem(env, itemId).catch(async (err) => (await log(env, "warn", "photos.recheck_failed", { itemId, err }), null));
    if (live && !samePictures(pictureUrls(live), d.edit_of.urls))
      return bad("The listing's photos were changed on eBay since this edit started. Discard it and open Edit photos again.", 409);
    const photos = photosToSend(d);
    const fresh = photos.filter((x) => "key" in x).length;
    const p = await createProposal(env, {
      kind: "photos",
      itemId,
      payload: { itemTitle: d.edit_of.title, draftId: d.id, photos, was: d.edit_of.urls.length, uploads: fresh },
      reason: `Your photo edit: ${photos.length} photo${photos.length === 1 ? "" : "s"}, ${fresh} new or edited.`,
    });
    await env.store.drafts.setStatus(d.id, "submitted", now, { proposal_id: p.id, submitted_at: now });
    await log(env, "info", "photos.saved", { itemId, proposalId: p.id, detail: `${photos.length} photos, ${fresh} to upload` });
    return json({ id: p.id });
  } catch (e) {
    return bad(e instanceof Error ? e.message : String(e));
  }
}
