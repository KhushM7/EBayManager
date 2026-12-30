import { motion } from "framer-motion";
import { useEffect, useState } from "preact/hooks";
import { api, SignedOut, type Me } from "./api";
import { ago } from "./format";
import { EASE_OUT, Icons } from "./ui";

// The Today card (src/summary.ts, docs/app.md): last night's figures per listing, at the top of the Inbox. One line
// for the shop, then each listing collapsed to what moved; open one for the bullets and what happens next. Built by
// the nightly run with no Claude call; nothing here changes eBay.

export interface SummaryListing {
  itemId: string;
  title: string;
  headline: string;
  status: string;
  points: string[];
  triggered: boolean;
}

export interface DailySummary {
  day: string;
  at: number;
  since: number;
  total: string;
  listings: SummaryListing[];
}

export function TodayCard({ me, onSignedOut }: { me: Me; onSignedOut: () => void }) {
  const [data, setData] = useState<{ summary: DailySummary | null; push: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const caught = (e: unknown) => (e instanceof SignedOut ? onSignedOut() : setError((e as Error).message));
  useEffect(() => {
    api<{ summary: DailySummary | null; push: boolean }>("/summary").then(setData).catch(caught);
  }, []);
  const s = data?.summary;
  if (!s) return null;
  const owner = me.user.role === "owner";
  const setPush = async (on: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ push: boolean }>("/summary/push", { body: { on } });
      setData({ ...data!, push: r.push });
    } catch (e) {
      caught(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <motion.section aria-label="Today" class="card mb-6" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.42, ease: EASE_OUT }}>
      <div class="flex items-start gap-3">
        <span class="grid size-10 flex-none place-items-center rounded-xl bg-accent-soft text-accent">
          <Icons.sun size={18} />
        </span>
        <div class="min-w-0 flex-1">
          <p class="text-xs font-semibold text-muted">Today · nightly check {ago(s.at)}</p>
          <h2 class="mt-0.5 text-[15px] leading-snug tabular-nums">{s.total}</h2>
        </div>
      </div>
      {s.listings.length > 0 && (
        <ul class="m-0 mt-3 grid list-none gap-0 border-t border-line p-0">
          {s.listings.map((l) => (
            <li key={l.itemId} class="border-b border-line last:border-b-0">
              <details class="group">
                <summary class="flex cursor-pointer list-none items-center gap-2 py-2.5 [&::-webkit-details-marker]:hidden">
                  <span class="min-w-0 flex-1">
                    <span class="block truncate text-sm font-semibold">{l.title}</span>
                    <span class="block truncate text-xs text-muted tabular-nums">
                      {l.headline} · {l.status}
                    </span>
                  </span>
                  {l.triggered && <span class="state state-info">Brought forward</span>}
                  <Icons.chevron size={16} class="flex-none text-muted transition-transform group-open:rotate-180" />
                </summary>
                <ul class="todo-points mt-0 text-sm tabular-nums">
                  {l.points.map((p) => (
                    <li>{p}</li>
                  ))}
                </ul>
              </details>
            </li>
          ))}
        </ul>
      )}
      {error && <p class="error mt-3">{error}</p>}
      {owner && (
        <label class="mt-3 flex items-center gap-2 text-xs font-semibold text-muted">
          <input type="checkbox" checked={data!.push} disabled={busy} onChange={() => setPush(!data!.push)} />
          Morning summary notification
        </label>
      )}
    </motion.section>
  );
}
