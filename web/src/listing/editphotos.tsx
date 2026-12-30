import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useRef, useState } from "preact/hooks";
import { api, SignedOut } from "../api";
import { plural } from "../format";
import { PhotosStep, PhotoTips, usePhotoUploads, type Draft } from "../wizard";
import { EASE_OUT, Icons, Toasts, useToasts } from "../ui";

// Edit photos on a live listing (docs/add-listing.md, "Edit a live listing's photos"): the listing's photos, read
// from eBay by the server (src/listingphotos.ts) into a draft, in New listing's own photo step: order, the editor
// (rotate, crop, straighten, light, Magic tools), remove, add. Save files a photos label and approves it with the
// same tap; the write gate uploads only new and edited photos and changes nothing but the pictures.

interface Edit {
  draft: Draft;
  /** The saved edit's label, while it's on its way to eBay (or held). */
  label: { id: string; status: string; result: string | null } | null;
}

/** The URL for a listing's photo edit (?photos=<item id> on Listings). */
export const photosParam = () => new URLSearchParams(location.search).get("photos");
export function openPhotos(itemId: string | null) {
  history.pushState(null, "", itemId ? `/listings?photos=${encodeURIComponent(itemId)}` : "/listings");
  dispatchEvent(new PopStateEvent("popstate"));
  scrollTo({ top: 0 });
}

/** What saving would do, in words; null when nothing has changed (the same as the server's photosChanged). */
function changes(d: Draft): string | null {
  const was = d.edit_of?.urls ?? [];
  const now = d.photos.map((p) => (p.use_edited && p.edited ? null : (p.ebay_url ?? null)));
  const fresh = now.filter((u) => u === null).length;
  const removed = was.filter((u) => !now.includes(u)).length;
  const moved = now.length === was.length && !fresh && now.some((u, i) => u !== was[i]);
  const parts = [fresh && `${fresh} new or edited`, removed && `${removed} removed`, moved && "new order"].filter(Boolean);
  if (!parts.length && now.length === was.length && now.every((u, i) => u === was[i])) return null;
  return parts.join(", ") || "new order";
}

export function EditPhotos({ itemId, onSignedOut, onChanged }: { itemId: string; onSignedOut: () => void; onChanged: () => void }) {
  const [edit, setEdit] = useState<Edit | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [done, setDone] = useState(false);
  const [outcome, setOutcome] = useState<{ tone: "good" | "info" | "bad"; text: string } | null>(null);
  const toasts = useToasts();
  const camRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const draft = edit?.draft ?? null;

  const fail = (e: unknown) => {
    if (e instanceof SignedOut) return onSignedOut();
    toasts.push("bad", (e as Error).message || "Something went wrong", 6000);
  };
  const take = (d: Draft) => (setEdit((x) => (x ? { ...x, draft: d } : { draft: d, label: null })), d);
  const start = async (fresh = false) => {
    setLoadError(null);
    try {
      setEdit(await api<Edit>(`/listings/${itemId}/photos/start`, { body: { fresh } }));
    } catch (e) {
      if (e instanceof SignedOut) return onSignedOut();
      setLoadError((e as Error).message);
    }
  };
  useEffect(() => {
    start();
  }, [itemId]);

  const { pending, grades, setGrades, add, send, drop } = usePhotoUploads(draft?.id ?? "", draft, take, onSignedOut, toasts);
  const run = async (name: string, fn: () => Promise<unknown>) => {
    setBusy(name);
    try {
      const out: any = await fn();
      if (out && typeof out === "object" && "photos" in out) take(out as Draft);
      return true;
    } catch (e) {
      fail(e);
      return false;
    } finally {
      setBusy(null);
    }
  };
  const post = (path: string, body: unknown = {}) => api<Draft>(`/drafts/${draft!.id}${path}`, { body });
  const move = async (photoId: string, by: number) => {
    const ids = draft!.photos.map((p) => p.id);
    const i = ids.indexOf(photoId);
    const j = i + by;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    await run("order", () => post("/order", { order: ids }));
  };

  /** Approves the photos label: the same decision path as the Inbox, so the write gate applies it. */
  const approve = async (id: string) => {
    const { results } = await api<{ results: { id: string; result: string }[] }>("/proposals/decide", { body: { ids: [id], decision: "approve" } });
    const result = results[0]?.result ?? "No answer";
    onChanged();
    if (/^ReviseFixedPriceItem ok/.test(result)) {
      // Done: the edit's draft is closed by the gate. Nothing is read from eBay again until asked.
      setEdit(null);
      setDone(true);
      return;
    }
    if (/^Failed:/.test(result)) setOutcome({ tone: "bad", text: `eBay refused the change, so the listing still has its old photos. ${result.replace(/^Failed:\s*/, "")} Your edit is kept: fix it and save again. The details are in the Inbox.` });
    else setOutcome({ tone: "info", text: result });
    await start();
  };
  const save = () =>
    run("save", async () => {
      setOutcome(null);
      const { id } = await api<{ id: string }>(`/listings/${itemId}/photos/save`, { body: { draftId: draft!.id } });
      await approve(id);
    });
  const discard = () =>
    run("discard", async () => {
      await api(`/listings/${itemId}/photos/discard`, { body: { draftId: draft!.id } });
      openPhotos(null);
    });

  const back = (
    <button class="btn-link inline-flex items-center gap-1 text-sm" disabled={busy !== null} onClick={() => openPhotos(null)}>
      <Icons.arrowLeft size={14} /> Listings
    </button>
  );
  if (done)
    return (
      <motion.div class="grid max-w-md gap-4 py-6" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.42, ease: EASE_OUT }}>
        {back}
        <span class="grid size-14 place-items-center rounded-2xl bg-green-soft text-green">
          <Icons.check size={26} />
        </span>
        <h1>The new photos are on eBay</h1>
        <p class="text-muted">Only the photos changed: the title, description and price are as they were.</p>
        <div class="flex flex-wrap gap-2">
          <motion.button whileTap={{ scale: 0.95 }} class="btn btn-primary" onClick={() => openPhotos(null)}>
            Back to listings
          </motion.button>
          <motion.button whileTap={{ scale: 0.95 }} class="btn btn-secondary" onClick={() => (setDone(false), start())}>
            <Icons.pencil size={16} /> Edit again
          </motion.button>
        </div>
      </motion.div>
    );
  if (loadError)
    return (
      <div class="grid max-w-md gap-4 py-6">
        {back}
        <h1>Edit photos</h1>
        <p class="error">{loadError}</p>
        <button class="btn btn-secondary w-fit" onClick={() => start()}>
          <Icons.refresh size={16} /> Try again
        </button>
      </div>
    );
  if (!draft)
    return (
      <div class="grid gap-4" aria-busy="true">
        {back}
        <div class="skeleton h-10 w-64" />
        <p class="text-sm text-muted">Reading the listing's photos from eBay…</p>
        <div class="grid gap-5 sm:grid-cols-2">
          <div class="skeleton aspect-[4/3] w-full" />
          <div class="skeleton aspect-[4/3] w-full" />
        </div>
      </div>
    );

  const label = edit!.label;
  const open = draft.status === "open" && !label;
  const what = changes(draft);
  const canSave = open && busy === null && Boolean(what) && draft.photos.length > 0 && pending.every((p) => p.state === "error");

  return (
    <div class="pb-28">
      <div class="mb-4 flex items-center justify-between gap-3">
        {back}
        <span class="truncate text-sm text-muted">Item {itemId}</span>
      </div>
      <div class="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div>
          <p class="text-sm font-semibold text-accent">Live listing</p>
          <h1 class="mt-1 text-3xl sm:text-4xl">Edit photos</h1>
          {draft.edit_of?.title && <p class="mt-2 line-clamp-2 font-semibold text-ink-2">{draft.edit_of.title}</p>}
          <p class="mt-3 max-w-md text-muted">
            Put them in order, straighten, crop, brighten, remove or add, with the same tools as a new listing. Only the photos change: the title, description and price stay as they are.
          </p>
          <AnimatePresence>
            {outcome && (
              <motion.p key={outcome.text} class={outcome.tone === "bad" ? "error mt-5" : "result mt-5"} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.3, ease: EASE_OUT }} role="status">
                {outcome.text}
              </motion.p>
            )}
          </AnimatePresence>
          {label && (
            <div class="card mt-5 grid gap-3">
              <p class="font-semibold">{label.status === "pending" ? "Saved, not sent yet" : label.status === "applying" ? "Being sent to eBay" : "Approved, held"}</p>
              <p class="text-sm text-muted">
                {label.status === "pending"
                  ? "It's waiting in the Inbox. Approve it to send the new photos to eBay."
                  : label.status === "approved"
                    ? `It goes to eBay when changes are switched back on.${label.result ? ` ${label.result}` : ""}`
                    : "This takes a few seconds per new photo."}
              </p>
              {label.status === "pending" && (
                <motion.button whileTap={{ scale: 0.95 }} class="btn btn-approve w-fit" disabled={busy !== null} onClick={() => run("save", () => approve(label.id))}>
                  <Icons.check size={16} /> Approve and send
                </motion.button>
              )}
            </div>
          )}
          {open && what && (
            <button class="btn-link mt-5 inline-flex items-center gap-1.5 text-sm" disabled={busy !== null} onClick={() => run("fresh", () => start(true))}>
              <Icons.undo size={14} /> Start again from eBay's photos
            </button>
          )}
          <PhotoTips draft={draft} grades={grades} />
        </div>

        <div>
          <PhotosStep
            draft={draft}
            open={open}
            pending={pending}
            grades={grades}
            busy={busy}
            camRef={camRef}
            fileRef={fileRef}
            onAdd={add}
            onKeep={send}
            onDrop={drop}
            onMove={move}
            onArrange={async (ids) => {
              if (!(await run("order", () => post("/order", { order: ids })))) throw new Error("Couldn't save the order. Try again.");
            }}
            onGraded={(pid, g) => setGrades((cur) => ({ ...cur, [pid]: g }))}
            onRemove={(pid) => run("remove", () => post(`/photos/${pid}/remove`))}
            onChanged={take}
            onError={fail}
          />
        </div>
      </div>

      {/* Save and discard: always reachable with a thumb, like the wizard's step bar */}
      {open && (
        <div class="fixed inset-x-0 z-40 px-4 min-[861px]:pl-[calc(var(--sidebar)+16px)]" style={{ bottom: "calc(var(--tabbar) + max(16px, env(safe-area-inset-bottom)))" }}>
          <div class="mx-auto flex max-w-3xl items-center justify-between gap-3 rounded-2xl border border-line-strong bg-glass p-2 shadow-float backdrop-blur-xl">
            {confirm ? (
              <motion.button whileTap={{ scale: 0.95 }} class="btn btn-text text-red" disabled={busy !== null} onClick={discard} onBlur={() => setConfirm(false)}>
                <Icons.trash size={16} /> Discard changes?
              </motion.button>
            ) : (
              <motion.button whileTap={{ scale: 0.95 }} class="btn btn-text" disabled={busy !== null} onClick={() => (what ? setConfirm(true) : discard())}>
                <Icons.x size={16} /> {what ? "Discard" : "Close"}
              </motion.button>
            )}
            <span class="truncate text-sm text-muted">{busy === "save" ? "Sending to eBay…" : busy ? "Working…" : what ? `${plural(draft.photos.length, "photo")}: ${what}` : "No changes yet"}</span>
            <motion.button whileTap={{ scale: 0.95 }} class="btn btn-approve" disabled={!canSave} onClick={save}>
              <Icons.upload size={16} /> {busy === "save" ? "Saving…" : "Save to eBay"}
            </motion.button>
          </div>
        </div>
      )}
      <AnimatePresence>
        <Toasts items={toasts.items} />
      </AnimatePresence>
    </div>
  );
}
