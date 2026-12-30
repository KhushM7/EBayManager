import type { Env } from "./env";
import { titleLock } from "./ebay/trading";
import { isQuestionOpen } from "./ebay/inbox";
import { callFor, ebayWrite, priceThresholdPlan, WriteRefused } from "./ebay/write";
import { floorMayBlock } from "./pricing/thresholds";
import { log } from "./log";
import { push } from "./notify";
import { swallow } from "./log";
import { snapshotListings } from "./snapshot";
import { PROPOSAL_TTL_DAYS } from "./rules";
import { newProposalId } from "./store/proposals";
import { signDecision, verifyDecision } from "./links";
import { bundleOnPublish } from "./bundles";
import type { Brief } from "./brief";

export type ProposalKind =
  | "price"
  | "revise"
  /** A live listing's photos, from "Edit photos" (src/listingphotos.ts). */
  | "photos"
  | "create_listing"
  | "end_listing"
  | "relist"
  | "promote"
  | "offer_to_watchers"
  | "message"
  | "new_message"
  | "best_offer_response"
  | "policy"
  /** The shop's combined postage rule, and the listings it goes on (src/combinedpostage.ts). */
  | "combined_postage";

const SUPERSEDING_KINDS: ProposalKind[] = ["price", "revise", "promote"];

export interface Proposal {
  id: string;
  kind: ProposalKind;
  item_id: string | null;
  payload: string;
  reason: string | null;
  status: string;
  dry_run: number;
  created_at: number;
  expires_at: number;
}

/** Records a proposal. While WRITE_MODE is off it is a dry run that can never be applied. */
export async function createProposal(
  env: Env,
  p: {
    kind: ProposalKind;
    itemId?: string;
    payload: unknown;
    reason?: string;
    /** The short version for the Inbox and the push (src/brief.ts), kept on the payload; without one it's read from the reason. */
    brief?: Brief;
    /** Lapses sooner than usual, as a buyer's offer does. */ expiresAt?: number | null;
  },
): Promise<Proposal> {
  const now = Date.now();
  const row: Proposal = {
    id: newProposalId(p.itemId ?? null),
    kind: p.kind,
    item_id: p.itemId ?? null,
    payload: JSON.stringify(p.brief && p.payload && typeof p.payload === "object" ? { ...p.payload, brief: p.brief } : p.payload),
    reason: p.reason ?? null,
    status: "pending",
    dry_run: env.WRITE_MODE === "approval" ? 0 : 1,
    created_at: now,
    expires_at: Math.min(now + PROPOSAL_TTL_DAYS * 86_400_000, p.expiresAt ?? Infinity),
  };
  // A newer price, revision or ad rate for the same item supersedes the pending one, in the same transaction.
  // Replies and offer responses never do: each answers a different buyer.
  await env.store.proposals.create(row, Boolean(row.item_id) && SUPERSEDING_KINDS.includes(row.kind));
  return row;
}

export async function listProposals(env: Env, status = "pending"): Promise<Proposal[]> {
  return (await env.store.proposals.listByStatus(status, "asc")) as Proposal[];
}

export async function getProposal(env: Env, id: string): Promise<Proposal | null> {
  return (await env.store.proposals.get(id)) as (Proposal & { decided_by?: string | null; result?: string | null }) | null;
}

/** Marks pending proposals past their expiry as expired. Runs nightly. */
export async function expireStale(env: Env): Promise<void> {
  await env.store.proposals.expireStale(Date.now());
}

// --- One-tap approval links. Only a link signed with SIGNING_KEY can approve; Claude never holds that key path. ---

// The signing itself lives in src/links.ts, which imports nothing that can write, so read-only code can use it.
export { signDecision, verifyDecision };

/** Signed approve/reject links, valid until the proposal expires. Dry runs get none. */
export async function decisionLinks(env: Env, p: Proposal) {
  if (p.dry_run) return undefined;
  const link = async (d: "approve" | "reject") =>
    `${env.PUBLIC_URL}/decide/${p.id}?d=${d}&e=${p.expires_at}&s=${await signDecision(env, p.id, d, p.expires_at)}`;
  return { approve: await link("approve"), reject: await link("reject") };
}

/**
 * Records a proposal and pushes it to the owner's phone with Approve/Reject (or marked as a dry run). With
 * `links: false` the push only points to the app, for proposals that must be finished first (an empty reply).
 */
export async function proposeAndNotify(
  env: Env,
  p: Parameters<typeof createProposal>[1],
  title: string,
  body: string,
  opts: { links?: boolean } = {},
) {
  const row = await createProposal(env, p);
  // On the real account, replies and offer answers are approved in the app, not from the lock screen.
  const appOnly = env.EBAY_ENV === "production" && APP_ONLY_KINDS.includes(row.kind) && (await requireAppForReplies(env));
  const links = opts.links === false || appOnly ? undefined : await decisionLinks(env, row);
  // "Notified" is recorded only when a device took the push.
  const delivered = await push(env, row.dry_run ? `Dry run: ${title}` : title, body, links, row.id);
  if (delivered) await env.store.proposals.markNotified(row.id, Date.now()).catch(swallow(env, "history.notified", { proposalId: row.id }));
  return { proposalId: row.id, status: row.dry_run ? "dry run: cannot be applied while writes are off" : "pending K's approval" };
}

const APP_ONLY_KINDS = ["message", "new_message", "best_offer_response"];

/** Settings switch, on unless the owner turns it off: replies and offer answers need the app, not a notification tap. */
export async function requireAppForReplies(env: Env): Promise<boolean> {
  return (await env.store.kv.get("require_app_for_replies")) !== "0";
}

/** Kinds whose pending drafts the owner may edit in the Inbox before approving. */
export const EDITABLE_KINDS = ["message", "new_message", "best_offer_response"];

/** The owner's edit to a pending draft: the reply text, or the offer action, counter price and message. */
export async function editProposal(env: Env, id: string, changes: Record<string, unknown>, actor: string | null = null): Promise<string> {
  const p = await getProposal(env, id);
  if (!p) return "Not found";
  if (p.status !== "pending") return `Already ${p.status}`;
  if (!EDITABLE_KINDS.includes(p.kind)) return `A ${p.kind} proposal can't be edited`;
  const payload = JSON.parse(p.payload);
  if (p.kind === "message" || p.kind === "new_message") {
    if (typeof changes.body !== "string") return "Give the reply text";
    payload.body = changes.body.slice(0, 2000);
  } else {
    if (!["accept", "counter", "decline"].includes(String(changes.action))) return "Choose accept, counter or decline";
    payload.action = changes.action;
    payload.counterPrice = changes.action === "counter" ? Number(changes.counterPrice) || null : null;
    if (changes.action === "counter" && !payload.counterPrice) return "A counter-offer needs a price";
    if (typeof changes.message === "string") payload.message = changes.message.slice(0, 250);
  }
  payload.editedByK = true;
  payload.editedBy = actor;
  if (!(await env.store.proposals.editPayload(id, JSON.stringify(payload), actor))) return "Already decided";
  return "Saved";
}

/** Listing changes show on the Listings screen straight away; a failed re-read waits for the nightly one. */
async function refreshAfterChange(env: Env, kind: string) {
  if (!["price", "revise", "photos", "create_listing", "end_listing", "relist"].includes(kind)) return;
  await snapshotListings(env).catch(swallow(env, "listings.refresh_failed"));
}

/** A new listing just went live: while a bundle discount runs, ask now whether to exclude it (src/bundles.ts). */
async function afterApplied(env: Env, id: string) {
  const p = await getProposal(env, id).catch(() => null);
  if (p?.kind === "create_listing") await bundleOnPublish(env, p).catch(swallow(env, "bundles.new_listing_failed", { proposalId: id }));
}

/** Applies proposals approved while writes were paused. Run when writes resume. */
export async function applyApproved(env: Env): Promise<{ id: string; result: string }[]> {
  const approved = (await env.store.proposals.listWhere([
    { f: "status", op: "=", v: "approved" },
    { f: "dry_run", op: "=", v: 0 },
  ])).sort((a, b) => (a.decided_at ?? 0) - (b.decided_at ?? 0));
  const out: { id: string; result: string }[] = [];
  for (const { id } of approved) {
    try {
      const result = await ebayWrite(env, id);
      await env.store.proposals.setOutcome(id, { status: "applied", result });
      out.push({ id, result });
      await refreshAfterChange(env, "revise");
      await afterApplied(env, id);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!(e instanceof WriteRefused)) {
        await env.store.proposals.setOutcome(id, { status: "failed", result: msg });
        const p = await getProposal(env, id);
        if (p) await reportWriteFailure(env, p, msg);
      }
      out.push({ id, result: msg });
      if (e instanceof WriteRefused && /paused|Writes are off/.test(msg)) break;
    }
  }
  return out;
}

/** The marker between a to-do's plain words and its raw diagnostics (web/src/todos.tsx shows those as a copyable block). */
export const DIAGNOSTICS_MARK = "--- diagnostics ---";

const KIND_WORDS: Record<string, string> = {
  promote: "the promotion change",
  offer_to_watchers: "the offer to watchers",
  price: "the price change",
  revise: "the listing edit",
  photos: "the photo change",
  create_listing: "the new listing",
  message: "the reply",
  new_message: "the message",
  best_offer_response: "the offer answer",
  combined_postage: "the combined postage change",
};
const failedCode = (kind: string) => `ebay_refused_${kind}`;

/**
 * eBay refused or failed an approved change (never silently). An Inbox to-do says so in plain
 * words and carries the raw diagnostics from the audit log (each call sent for this label, what was sent, and
 * eBay's whole reply), so the owner can paste them to whoever fixes it; a notification points to it. One to-do per
 * listing and kind, refreshed by a later failure and resolved when the same kind of change next goes through.
 */
export async function reportWriteFailure(env: Env, p: Pick<Proposal, "id" | "kind" | "item_id" | "payload">, message: string, now = Date.now()) {
  const what = KIND_WORDS[p.kind] ?? `the ${p.kind.replace(/_/g, " ")}`;
  const calls = ((await env.store.audit.recent(40).catch(swallow(env, "refusal.audit_read_failed", { proposalId: p.id }))) ?? []).filter((r) => r.proposal_id === p.id).reverse();
  const title = (() => {
    try {
      return String(JSON.parse(p.payload).itemTitle ?? JSON.parse(p.payload).title ?? "") || null;
    } catch {
      return null;
    }
  })();
  const diagnostics = [
    `time: ${new Date(now).toISOString()}`,
    `environment: ${env.EBAY_ENV}`,
    `label: ${p.id} (${p.kind})`,
    `listing: ${p.item_id ?? "none"}`,
    `payload: ${p.payload.slice(0, 1500)}`,
    `error: ${message}`,
    ...calls.flatMap((c, i) => [`call ${i + 1}: ${c.call} -> ${c.outcome}`, `  sent: ${String(c.request ?? "").slice(0, 2500)}`, `  reply: ${String(c.response ?? "").slice(0, 4000)}`]),
  ].join("\n");
  const next = RETRYABLE_KINDS.includes(p.kind)
    ? "Try again files a fresh label for the same change, for you to approve. If eBay refuses it the same way, copy the diagnostics below to Claude to get it fixed."
    : "Copy the diagnostics below to Claude to get it fixed. Approving the label again won't help until then.";
  const detail = `You approved ${what}, but eBay didn't accept it, so nothing changed on eBay.\neBay said: ${message.split("\n")[0].slice(0, 300)}\n${next}\n${DIAGNOSTICS_MARK}\n${diagnostics}`;
  await env.store.todos
    .sync("gate", { codes: [failedCode(p.kind)], itemIds: p.item_id ? [p.item_id] : null }, [{ code: failedCode(p.kind), kind: "you", itemId: p.item_id, itemTitle: title, subject: p.item_id ? null : p.id, title: `eBay refused ${what}`, detail, fingerprint: `${p.id}:${now}` }], now)
    .catch(swallow(env, "refusal.todo_failed", { proposalId: p.id }));
  await push(env, `eBay refused ${what}`, `${title ? `${title.slice(0, 60)}: ` : ""}${message.split("\n")[0].slice(0, 160)} The details are in the Inbox.`, undefined, `refused-${p.id}`).catch(swallow(env, "refusal.push_failed", { proposalId: p.id }));
}

/** Kinds whose "eBay refused" to-do can file the same change again (retryFailed). */
export const RETRYABLE_KINDS = ["price"];

/** Whether an "eBay refused" to-do can be tried again from the Inbox. */
export const isRetryableTodo = (code: string) => RETRYABLE_KINDS.some((k) => code === failedCode(k));

/**
 * Try again, from an "eBay refused" to-do: a fresh label for the same change, approved as usual (a failed
 * label stays failed: it's the record of what eBay refused). For a price, a price eBay refused because of the
 * listing's Best Offer thresholds goes through now that they move with it (src/pricing/thresholds.ts). The floor is
 * checked again; the rest is checked when it's approved and applied, as for any price label.
 */
export async function retryFailed(env: Env, todo: { code: string; item_id: string | null; fingerprint: string }): Promise<{ id: string } | { error: string }> {
  if (!isRetryableTodo(todo.code) || !todo.item_id) return { error: "This to-do can't be tried again from here" };
  // The to-do's fingerprint is "<label id>:<time>" (reportWriteFailure).
  const failedId = todo.fingerprint.slice(0, todo.fingerprint.lastIndexOf(":"));
  const p = failedId ? await getProposal(env, failedId) : null;
  if (!p || p.kind !== "price" || p.item_id !== todo.item_id) return { error: "The refused label isn't known any more" };
  if (p.status !== "failed") return { error: `That label is ${p.status}, not refused` };
  const a = JSON.parse(p.payload);
  const newPrice = Number(a.newPrice);
  if (!(newPrice > 0)) return { error: "The refused label has no price" };
  const floor = (await env.store.listings.getSettings(p.item_id))?.floor_price ?? null;
  if (floor != null && newPrice < floor) return { error: `£${newPrice.toFixed(2)} is below your floor of £${floor.toFixed(2)}, so it isn't filed again` };
  const latest = await env.store.listings.latest(p.item_id);
  const oldPrice = latest && latest.taken_at ? latest.price : (a.oldPrice ?? null);
  if (oldPrice != null && Math.abs(oldPrice - newPrice) < 0.005) return { error: `The listing is already at £${newPrice.toFixed(2)}: nothing to change` };
  const row = await createProposal(env, {
    kind: "price",
    itemId: p.item_id,
    payload: { ...a, oldPrice, retryOf: p.id },
    reason: [p.reason, "Filed again after eBay refused it."].filter(Boolean).join("\n"),
    // The refused label's points, saying it's a second try; an older label without points is read from the reason.
    ...(a.brief ? { brief: { ...a.brief, why: [...(a.brief.why ?? []).slice(0, 1), "Filed again after eBay refused it"] } } : {}),
  });
  await log(env, "info", "gate.retry_filed", { itemId: p.item_id, proposalId: row.id, detail: `again for ${p.id}` });
  return { id: row.id };
}

/** The same kind of change has now gone through for this listing: its "eBay refused" to-do, if any, is resolved. */
async function clearWriteFailure(env: Env, p: Pick<Proposal, "id" | "kind" | "item_id">, now = Date.now()) {
  if (p.item_id) await env.store.todos.sync("gate", { codes: [failedCode(p.kind)], itemIds: [p.item_id] }, [], now).catch(swallow(env, "refusal.clear_failed", { proposalId: p.id }));
}

export const DRY_RUN_AGREED = "Dry run: recorded as approved. Nothing was sent to eBay, and it can't be.";

/**
 * Whether a proposal holds its listing against a repeat suggestion (the nightly triage and price review). While
 * changes are off every proposal is a dry run and holds, so the same change isn't suggested night after night.
 * Once writes are on, dry runs left over from the read-only days no longer hold: they never
 * reached eBay, so the listing gets fresh, real suggestions straight away. Real proposals (waiting, approved or
 * applied) still hold, so nothing repeats.
 */
export const holdsListing = (env: Pick<Env, "WRITE_MODE">, p: { dry_run?: number | null }) => !(env.WRITE_MODE === "approval" && Boolean(p.dry_run));

/** Closes a draft reply, once, because its question was answered outside the app (the eBay app or website). */
export async function closeAnsweredReply(env: Env, p: { id: string; item_id: string | null }, now: number): Promise<boolean> {
  if (!(await env.store.proposals.expire(p.id, now, "answered_on_ebay"))) return false;
  await env.store.proposals.setOutcome(p.id, { result: "Answered on eBay, outside the app: nothing sent." });
  await log(env, "info", "inbox.question_answered_elsewhere", { itemId: p.item_id ?? undefined, proposalId: p.id });
  return true;
}

export async function decide(env: Env, id: string, decision: "approve" | "reject", actor: string | null = null): Promise<string> {
  const p = await getProposal(env, id);
  if (!p) return "Not found";
  if (p.status !== "pending") return `Already ${p.status}`;
  const now = Date.now();
  if (EDITABLE_KINDS.includes(p.kind)) await log(env, "info", "inbox.decided", { itemId: p.item_id ?? undefined, proposalId: id, detail: `${p.kind} ${decision}` });
  if (p.expires_at < now) {
    await env.store.proposals.expire(id, now);
    return "Expired";
  }
  if (decision === "reject") {
    if (!(await env.store.proposals.decide(id, "rejected", now, actor))) return "Already decided";
    return "Rejected";
  }
  // A dry run can be judged but never applied: approving records the agreement as 'agreed', a status the write
  // gate never claims (it applies only 'approved' rows that aren't dry runs).
  if (p.dry_run) {
    if (!(await env.store.proposals.decide(id, "agreed", now, actor, DRY_RUN_AGREED))) return "Already decided";
    return DRY_RUN_AGREED;
  }
  // A draft that can't become an eBay call yet (an empty reply, a kind not built) stays pending for the owner to finish.
  try {
    callFor(p);
  } catch (e) {
    return `Not approved yet: ${e instanceof Error ? e.message : String(e)}`;
  }
  // Someone may have answered the question in the eBay app since the last poll: never send a second answer. A failed
  // read doesn't hold the reply up (it sends, as before).
  if (p.kind === "message") {
    const parent = String(JSON.parse(p.payload).parentMessageId ?? "");
    const open = parent ? await isQuestionOpen(env, parent).catch(async (err) => (await log(env, "warn", "inbox.question_check_failed", { itemId: p.item_id ?? undefined, proposalId: id, err }), true)) : true;
    if (!open) {
      await closeAnsweredReply(env, p, now);
      return "Already answered on eBay: nothing sent.";
    }
  }
  // An offer can arrive after a revision was proposed; eBay would then refuse a new title or description.
  if (p.kind === "revise" && p.item_id) {
    const a = JSON.parse(p.payload);
    if (a.title || a.description) {
      const lock = await titleLock(env, p.item_id);
      if (lock) return `Not approved yet: ${lock}. Approve it again after that.`;
    }
  }
  // A floor at (or a penny under) the new price leaves no room for the listing's Best Offer thresholds, which eBay
  // needs below the price: such a change isn't sent. Only then is the listing read here; the write gate reads it anyway.
  if (p.kind === "price" && p.item_id) {
    const newPrice = Number(JSON.parse(p.payload).newPrice);
    if (floorMayBlock(newPrice, (await env.store.listings.getSettings(p.item_id))?.floor_price)) {
      const plan = await priceThresholdPlan(env, p.item_id, newPrice);
      if ("blocked" in plan) return `Not approved yet: ${plan.blocked}. Lower the floor or the Best Offer prices in Seller Hub, or reject this price.`;
    }
  }

  // Approve once, and only while still pending and unexpired: one conditional write.
  if (!(await env.store.proposals.decide(id, "approved", now, actor, undefined, now))) return "Already decided";
  try {
    const result = await ebayWrite(env, id);
    await env.store.proposals.setOutcome(id, { status: "applied", result });
    await refreshAfterChange(env, p.kind);
    await afterApplied(env, id);
    await clearWriteFailure(env, p, now);
    return result;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (e instanceof WriteRefused) {
      // Stays approved; nothing reached eBay.
      await env.store.proposals.setOutcome(id, { result: msg });
      return `Approved, not applied: ${msg}`;
    }
    await env.store.proposals.setOutcome(id, { status: "failed", result: msg });
    await reportWriteFailure(env, p, msg, now);
    return `Failed: ${msg}`;
  }
}
