import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useState } from "preact/hooks";
import { api, SignedOut, type Me } from "./api";
import { ago } from "./format";
import { useSeen } from "./history";
import { EASE_OUT, Icons, item, list } from "./ui";
import { TodayCard } from "./today";

// Inbox to-dos (src/todos.ts): what needs one of you but isn't an eBay change. Each leads with what to do.
// Answers are saved as the owner's facts; "Let Claude draft" runs the listing review, whose changes come back as
// ordinary labels below. Nothing here changes eBay.

export interface Todo {
  id: string;
  code: string;
  kind: "answer" | "claude" | "you";
  source: string;
  item_id: string | null;
  item_title: string | null;
  title: string;
  detail: string;
  question: string | null;
  status: string;
  created_at: number;
  /** When this time round opened; created_at is the first time it was ever filed. */
  opened_at?: number;
  decided_at: number | null;
  decided_by: string | null;
  note: string | null;
  /** The detail as short points, the rest for Details, and raw diagnostics apart (src/brief.ts, todoPoints). */
  points?: { points: string[]; more: string[]; diagnostics: string | null; warnings?: string[] };
}

const KIND: Record<Todo["kind"], [string, string, (p: { size?: number }) => any]> = {
  answer: ["text-red bg-red-soft", "Needs your answer", Icons.message],
  claude: ["text-accent bg-accent-soft", "Claude can handle this", Icons.sparkles],
  you: ["text-yellow bg-yellow-soft", "For you to do", Icons.check],
};

const DIAGNOSTICS_MARK = "--- diagnostics ---";
/** "eBay refused" to-dos that can file the same change again (src/proposals.ts, RETRYABLE_KINDS). */
const RETRYABLE = ["ebay_refused_price"];

/** Raw diagnostics on an "eBay refused" to-do (src/proposals.ts): shown as they are, with a button to copy them. */
function Diagnostics({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard
      ?.writeText(text)
      .then(() => (setCopied(true), setTimeout(() => setCopied(false), 2000)))
      .catch(() => {});
  return (
    <details class="mt-3 text-sm" open>
      <summary class="cursor-pointer font-semibold">Diagnostics</summary>
      <pre class="mt-2 max-h-72 overflow-auto rounded-xl border border-line bg-surface p-3 text-xs break-all whitespace-pre-wrap">{text}</pre>
      <button class="btn btn-secondary mt-2" onClick={copy}>
        {copied ? "Copied" : "Copy diagnostics"}
      </button>
    </details>
  );
}

function Detail({ text: full }: { text: string }) {
  const cut = full.indexOf(DIAGNOSTICS_MARK);
  if (cut >= 0)
    return (
      <>
        <Detail text={full.slice(0, cut)} />
        <Diagnostics text={full.slice(cut + DIAGNOSTICS_MARK.length).trim()} />
      </>
    );
  const text = full;
  const lines = text.split("\n").filter(Boolean);
  if (lines.length < 2) return text ? <p>{text}</p> : null;
  return (
    <ul class="todo-points">
      {lines.map((l) => (
        <li>{l}</li>
      ))}
    </ul>
  );
}

/** A line the to-do must not be missed for ("\u26a0 " in the detail, src/brief.ts WARNING_MARK): a red callout, shown first. */
function Warning({ text }: { text: string }) {
  return (
    <p class="todo-warning" role="alert">
      <Icons.alert size={18} class="mt-0.5 flex-none" />
      <span>{text}</span>
    </p>
  );
}

/** A to-do's detail as a few points; the rest behind Details. */
function Points({ p }: { p: NonNullable<Todo["points"]> }) {
  return (
    <>
      {(p.warnings ?? []).map((w) => (
        <Warning text={w} />
      ))}
      {p.points.length === 1 ? (
        <p>{p.points[0]}</p>
      ) : (
        <ul class="todo-points">
          {p.points.map((l) => (
            <li>{l}</li>
          ))}
        </ul>
      )}
      {p.more.length > 0 && (
        <details class="brief-details">
          <summary>Details</summary>
          <ul class="todo-points">
            {p.more.map((l) => (
              <li>{l}</li>
            ))}
          </ul>
        </details>
      )}
      {p.diagnostics && <Diagnostics text={p.diagnostics} />}
    </>
  );
}

function TodoLabel({ t, i, owner, onDone, onSignedOut }: { t: Todo; i: number; owner: boolean; onDone: () => void; onSignedOut: () => void }) {
  const seen = useSeen(t.id);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = async (action: "done" | "dismiss" | "answer" | "claude" | "retry", body: object = {}) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ note?: string }>(`/todos/${t.id}/${action}`, { body });
      setResult(r.note ?? (action === "dismiss" ? "Dismissed." : "Done."));
      setTimeout(onDone, 1400);
    } catch (e) {
      if (e instanceof SignedOut) onSignedOut();
      else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const canAnswer = t.kind === "answer" && owner;
  const [tone, word, Icon] = KIND[t.kind];
  return (
    <motion.li ref={seen} layout variants={item} exit={{ opacity: 0, x: 40, transition: { duration: 0.25 } }} class="card glow-hover list-none">
      <div class="flex items-start gap-3">
        <span class={`grid size-10 flex-none place-items-center rounded-xl ${tone}`}>
          <Icon size={18} />
        </span>
        <div class="min-w-0 flex-1">
          <p class="text-xs font-semibold text-muted">{word}</p>
          <h3 class="mt-0.5 text-[15px] leading-snug">{t.title}</h3>
          {t.item_title && <p class="mt-0.5 truncate text-sm text-muted">{t.item_title}</p>}
        </div>
      </div>
      <div class="mt-3 text-[15px] text-ink-2">
        {t.question && <p class="quote">{t.question}</p>}
        {t.points ? <Points p={t.points} /> : <Detail text={t.detail} />}
      </div>
      {canAnswer && !result && (
        <label class="mt-3 grid gap-1.5 text-sm font-semibold text-ink-2">
          Your answer
          <textarea rows={2} value={answer} onInput={(e) => setAnswer((e.target as HTMLTextAreaElement).value)} />
        </label>
      )}
      {t.kind === "answer" && !owner && <p class="mt-2 text-sm text-muted">The owner answers this: answers are saved as the owner's facts about the item.</p>}
      {error && <p class="error mt-3">{error}</p>}
      <AnimatePresence mode="wait">
        {result ? (
          <motion.p key="r" class="result mt-4" role="status" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ ease: EASE_OUT }}>
            {result}
          </motion.p>
        ) : (
          <motion.div key="a" class="mt-4 flex flex-wrap items-center gap-2" exit={{ opacity: 0 }}>
            {canAnswer && (
              <motion.button whileTap={{ scale: 0.95 }} class="btn btn-primary" disabled={busy || !answer.trim()} onClick={() => act("answer", { text: answer })}>
                Save answer
              </motion.button>
            )}
            {t.kind === "claude" && (
              <motion.button whileTap={{ scale: 0.95 }} class="btn btn-primary" disabled={busy} onClick={() => act("claude")}>
                <Icons.sparkles size={16} /> {busy ? "Starting" : "Let Claude draft it"}
              </motion.button>
            )}
            {RETRYABLE.includes(t.code) && (
              <motion.button whileTap={{ scale: 0.95 }} class="btn btn-primary" disabled={busy} onClick={() => act("retry")}>
                {busy ? "Filing" : "Try again"}
              </motion.button>
            )}
            {t.kind === "you" && (
              <motion.button whileTap={{ scale: 0.95 }} class="btn btn-approve" disabled={busy} onClick={() => act("done")}>
                <Icons.check size={16} /> Done
              </motion.button>
            )}
            <motion.button whileTap={{ scale: 0.95 }} class="btn btn-text" disabled={busy} onClick={() => act("dismiss")}>
              Dismiss
            </motion.button>
            <span class="ml-auto text-xs text-muted">
              {t.source === "nightly" ? "Nightly check" : t.source === "audit" ? "Store Pulse" : "EBayManager"} · {ago(t.opened_at ?? t.created_at)}
            </span>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.li>
  );
}

/** The open to-dos, above the labels. Reports how many there are, for the Inbox heading and the badge. */
export function Todos({ me, onSignedOut, onCount, onChanged }: { me: Me; onSignedOut: () => void; onCount: (n: number) => void; onChanged: () => void }) {
  const [rows, setRows] = useState<Todo[] | null>(null);
  const load = () =>
    api<Todo[]>("/todos")
      .then((r) => (setRows(r), onCount(r.length)))
      .catch((e) => e instanceof SignedOut && onSignedOut());
  useEffect(() => {
    load();
  }, []);
  // Last night's summary leads the Inbox, to-dos or not (web/src/today.tsx).
  const today = <TodayCard me={me} onSignedOut={onSignedOut} />;
  if (!rows?.length) return <>{today}</>;
  return (
    <>
    {today}
    <section aria-label="Suggestions">
      <h2 class="inbox-sub flex items-center gap-2">
        <Icons.sparkles size={18} class="text-accent" /> Your assistant suggests
      </h2>
      <motion.ol class="m-0 grid gap-3 p-0" variants={list} initial="hidden" animate="show">
        <AnimatePresence initial={false}>
          {rows.map((t, i) => (
            <TodoLabel key={t.id} t={t} i={i} owner={me.user.role === "owner"} onDone={() => (load(), onChanged())} onSignedOut={onSignedOut} />
          ))}
        </AnimatePresence>
      </motion.ol>
    </section>
    </>
  );
}
