import type { Env } from "./env";
import type { DraftPhoto, DraftRow } from "./store";
import { acceptPhoto, MAX_PHOTOS } from "./photos";
import { startJob } from "./background";
import { chooseCategory, choosePrice, editListing, missingSteps, quotePostage, reopenDraft, saveFacts, savePostage, submitDraft } from "./newlisting";

// New-listing drafts and their photos (docs/add-listing.md). Any of the three people can draft and approve
// (K's decision, 2026-11-05). Nothing here writes to eBay: submitting runs eBay's check and files a
// create_listing label, which reaches eBay only through the write gate after approval. Photos are stored
// privately and served only to a signed-in person; the nightly cleanup deletes an abandoned draft's photos
// after 30 days, and a published listing's 30 days after it went live (eBay keeps its own copies).

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
/** Open drafts at once: a guard against runaway uploads, far above what K needs. */
export const MAX_OPEN_DRAFTS = 50;
export const DRAFT_ABANDON_DAYS = 30;
export const PUBLISHED_PHOTO_DAYS = 30;
/** The edits an edited copy may record (docs/add-listing.md, decision 4): ordinary edits, and since 2026-11-13 the photo AI tools (src/imageai.ts). */
export const ALLOWED_EDITS = ["rotate", "crop", "straighten", "exposure", "contrast", "white_balance", "background", "sharpen", "ai_background", "ai_erase", "ai_upscale"];

export const photoKey = (draftId: string, photoId: string, suffix = "") => `drafts/${draftId}/${photoId}${suffix}.jpg`;

/** A draft for the app: photo addresses, and what's still needed before it can be submitted. */
export const view = (d: DraftRow) => ({
  ...d,
  photos: d.photos.map((p) => ({ ...p, url: `/api/drafts/${d.id}/photos/${p.id}`, originalUrl: `/api/drafts/${d.id}/photos/${p.id}?original=1` })),
  missing: d.status === "open" && !d.edit_of ? missingSteps(d) : [],
});

async function readJson(request: Request): Promise<any> {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

const fail = (e: unknown, status = 400) => json({ error: e instanceof Error ? e.message : String(e) }, status);

/** The /api/drafts routes, or null if the path isn't one. Called after sign-in and the request checks. */
export async function handleDrafts(env: Env, request: Request, url: URL, path: string, user: { name: string }): Promise<Response | null> {
  if (!path.startsWith("/drafts")) return null;
  const method = request.method;
  const now = Date.now();

  // A live listing's photo edit ("Edit photos", src/listingphotos.ts) is a draft too, but not one of the drafts list's.
  const listed = (rows: DraftRow[]) => rows.filter((d) => !d.edit_of);
  if (path === "/drafts" && method === "GET") return json(listed(await env.store.drafts.list("open")).map(view));
  if (path === "/drafts/submitted" && method === "GET") {
    const rows = listed([...(await env.store.drafts.list("submitted")), ...(await env.store.drafts.list("published"))]).slice(0, 30);
    // Each submitted one says how its label is doing (a failed one shows as such in the list).
    return json(
      await Promise.all(
        rows.map(async (d) => {
          const p = d.status === "submitted" && d.proposal_id ? await env.store.proposals.get(d.proposal_id) : null;
          return { ...view(d), label: p ? { status: p.status, result: p.result ?? null } : null };
        }),
      ),
    );
  }
  if (path === "/drafts/defaults" && method === "GET") return json({ postcode: await env.store.kv.get("seller_postcode") });
  if (path === "/drafts" && method === "POST") {
    if ((await env.store.drafts.list("open")).length >= MAX_OPEN_DRAFTS) return json({ error: `There are already ${MAX_OPEN_DRAFTS} drafts open. Finish or delete some first.` }, 400);
    return json(view(await env.store.drafts.create(user.name, now)));
  }

  const m = path.match(/^\/drafts\/(draft_[\w-]{1,64})(?:\/photos(?:\/([\w-]{1,40})(?:\/(remove|edited|use))?)?|\/([a-z-]{1,20}))?$/);
  if (!m) return json({ error: "Not found" }, 404);
  const [, id, photoId, photoAction, action] = m;
  const isPhotos = path.includes("/photos");
  const draft = await env.store.drafts.get(id);
  if (!draft) return json({ error: "Not found" }, 404);

  // A photo (the version chosen for the listing, or ?original=1), served to a signed-in person only.
  if (isPhotos && photoId && !photoAction && method === "GET") {
    const p = draft.photos.find((x) => x.id === photoId);
    const key = p ? (url.searchParams.get("original") !== "1" && p.use_edited && p.edited ? p.edited.key : p.key) : null;
    const bytes = key && env.photos ? await env.photos.get(key) : null;
    if (!bytes) return json({ error: "Not found" }, 404);
    return new Response(bytes as unknown as BodyInit, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600", "Content-Disposition": "inline" } });
  }
  if (!isPhotos && !action && method === "GET") {
    // A submitted draft also says how its label is doing, so a failed one can be sent again from the draft.
    const p = draft.status === "submitted" && draft.proposal_id ? await env.store.proposals.get(draft.proposal_id) : null;
    return json({ ...view(draft), label: p ? { status: p.status, result: p.result ?? null } : null });
  }
  if (method !== "POST") return json({ error: "Not found" }, 404);

  // Upload one photo: the JPEG bytes as the body; what the phone's checks found and the shot's fingerprint in
  // the query (?issues=dark,blur&hash=<16 hex>).
  if (isPhotos && !photoId) {
    if (!env.photos) return json({ error: "Photo storage isn't set up here." }, 503);
    if (draft.status !== "open") return json({ error: "This draft has been submitted and can't be changed." }, 409);
    if (draft.photos.length >= MAX_PHOTOS) return json({ error: `eBay allows ${MAX_PHOTOS} photos per listing.` }, 400);
    let photo: ReturnType<typeof acceptPhoto>;
    try {
      photo = acceptPhoto(new Uint8Array(await request.arrayBuffer()));
    } catch (e) {
      return fail(e);
    }
    const pid = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
    const key = photoKey(id, pid);
    const issues = (url.searchParams.get("issues") ?? "").split(",").filter((x) => /^[a-z_]{1,20}$/.test(x)).slice(0, 8);
    const hash = /^[0-9a-f]{16}$/.test(url.searchParams.get("hash") ?? "") ? url.searchParams.get("hash") : null;
    const meta: DraftPhoto = { id: pid, key, width: photo.width, height: photo.height, bytes: photo.bytes.length, issues, hash, added_at: now };
    await env.photos.put(key, photo.bytes, "image/jpeg");
    try {
      return json(view((await env.store.drafts.addPhoto(id, meta, MAX_PHOTOS, now))!));
    } catch (e) {
      await env.photos.delete(key); // not added to the draft: don't keep it
      return fail(e);
    }
  }

  if (isPhotos && photoId) {
    const p = draft.photos.find((x) => x.id === photoId);
    if (!p) return json({ error: "Not found" }, 404);
    try {
      if (photoAction === "remove") {
        const d = await env.store.drafts.removePhoto(id, photoId, now);
        await env.photos?.delete(p.key);
        if (p.edited) await env.photos?.delete(p.edited.key);
        return json(view(d!));
      }
      if (photoAction === "edited") {
        // A tidied copy made on the phone with ordinary edits only; the original is kept and stays selectable.
        if (!env.photos) return json({ error: "Photo storage isn't set up here." }, 503);
        const edits = [...new Set((url.searchParams.get("edits") ?? "").split(",").filter((x) => ALLOWED_EDITS.includes(x)))];
        if (!edits.length) return json({ error: "Say which edits were made." }, 400);
        const issues = (url.searchParams.get("issues") ?? "").split(",").filter((x) => /^[a-z_]{1,20}$/.test(x)).slice(0, 8);
        const photo = acceptPhoto(new Uint8Array(await request.arrayBuffer()));
        // A new key for each edit, so a second edit (a crop after a tidy) never serves the old one from cache.
        const key = photoKey(id, photoId, `-edit-${now.toString(36)}`);
        await env.photos.put(key, photo.bytes, "image/jpeg");
        const d = (await env.store.drafts.setEdited(id, photoId, { key, bytes: photo.bytes.length, width: photo.width, height: photo.height, at: now, edits, issues }, true, now))!;
        if (p.edited && p.edited.key !== key) await env.photos.delete(p.edited.key); // the edit it replaces
        return json(view(d));
      }
      if (photoAction === "use") {
        const b = await readJson(request);
        return json(view((await env.store.drafts.setEdited(id, photoId, undefined, b.edited === true, now))!));
      }
    } catch (e) {
      return fail(e);
    }
    return json({ error: "Not found" }, 404);
  }

  // A photo edit takes photo changes, their order and Delete only: never a listing step, and never "submit",
  // which would publish it as a second listing. Saving it goes through src/listingphotos.ts.
  if (draft.edit_of && !["order", "delete"].includes(action ?? "")) return json({ error: "This is a photo edit for a live listing: only its photos can change here." }, 409);

  const b = await readJson(request);
  const job = async (kind: "draft_review" | "draft_compose" | "draft_price" | "draft_postage") => {
    if (draft.status !== "open") return json({ error: "This draft has been submitted and can't be changed." }, 409);
    const j = await startJob(env, kind, { draftId: id }, user.name);
    return json(j.status === "queued" ? j : view(j.result as DraftRow));
  };

  try {
    switch (action) {
      case undefined: {
        const title = typeof b.title === "string" ? b.title.trim().slice(0, 120) || null : undefined;
        // A name for the drafts list only; it changes nothing Claude or eBay sees.
        const name = typeof b.name === "string" ? b.name.trim().slice(0, 80) || null : undefined;
        const fields = { ...(title === undefined ? {} : { title }), ...(name === undefined ? {} : { name }) };
        const d = await env.store.drafts.update(id, fields, now);
        if (!d) return json({ error: "This draft has been submitted and can't be changed." }, 409);
        return json(view(d));
      }
      case "order":
        if (!Array.isArray(b.order) || !b.order.every((x: unknown) => typeof x === "string")) return json({ error: "Send the photo order" }, 400);
        return json(view((await env.store.drafts.orderPhotos(id, b.order.slice(0, MAX_PHOTOS), now))!));
      case "delete":
        // Deleting a draft deletes its photos at once.
        if (draft.status === "submitted") return json({ error: "Its label is waiting in the Inbox: reject it, then delete the draft." }, 409);
        await env.store.drafts.setStatus(id, "abandoned", now);
        await env.photos?.deletePrefix(`drafts/${id}/`);
        return json({ ok: true });
      case "review":
        return await job("draft_review");
      case "facts":
        return json(view(await saveFacts(env, id, b)));
      case "category":
        return json(view(await chooseCategory(env, id, String(b.categoryId ?? ""))));
      case "compose":
        return await job("draft_compose");
      case "listing":
        return json(view(await editListing(env, id, b)));
      case "price-check":
        return await job("draft_price");
      case "price":
        return json(view(await choosePrice(env, id, b)));
      case "postage":
        return json(view(await savePostage(env, id, b)));
      case "quotes":
        return json(view(await quotePostage(env, id, b)));
      case "postage-plan":
        return await job("draft_postage");
      case "submit": {
        const out = await submitDraft(env, id);
        return json({ ...view(out.draft), note: out.note });
      }
      case "reopen":
        return json(view(await reopenDraft(env, id)));
    }
  } catch (e) {
    return fail(e);
  }
  return json({ error: "Not found" }, 404);
}

/**
 * Nightly: drafts nobody has touched for 30 days are abandoned and their photos deleted; a published
 * listing's photos are deleted 30 days after it went live (eBay keeps its own copies).
 */
export async function cleanUpDrafts(env: Env, now: number): Promise<string> {
  const stale = await env.store.drafts.stale(now - DRAFT_ABANDON_DAYS * 86_400_000);
  let photos = 0;
  for (const d of stale) {
    await env.store.drafts.setStatus(d.id, "abandoned", now);
    photos += (await env.photos?.deletePrefix(`drafts/${d.id}/`)) ?? 0;
  }
  const published = await env.store.drafts.publishedBefore(now - PUBLISHED_PHOTO_DAYS * 86_400_000);
  for (const d of published) {
    photos += (await env.photos?.deletePrefix(`drafts/${d.id}/`)) ?? 0;
    await env.store.drafts.setStatus(d.id, "published", now, { photos_deleted_at: now });
  }
  return `${stale.length} abandoned, ${published.length} published cleared, ${photos} photos deleted`;
}
