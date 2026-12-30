// A suggestion's short points (src/brief.ts on the server): what changes, why, the market, the options and how sure
// the engine is, one per line. Everything else waits behind "Details".

export interface Brief {
  change: string | null;
  why: string[];
  market: string | null;
  options: string[];
  confidence: number | null;
  details: string | null;
}

/** The points in reading order; the change is left out where the card's headline already shows it. */
export function points(b: Brief, withChange: boolean): [string, string][] {
  const out: [string, string][] = [];
  if (withChange && b.change) out.push(["Change", b.change]);
  if (b.why.length) out.push(["Why", b.why.join("; ")]);
  if (b.market) out.push(["Market", b.market]);
  if (b.options.length > 1) out.push(["Options", b.options.join(" · ")]);
  if (b.confidence != null) out.push(["Confidence", `${b.confidence}%`]);
  return out;
}

export function BriefPoints({ b, withChange = false }: { b: Brief; withChange?: boolean }) {
  const rows = points(b, withChange);
  if (!rows.length) return null;
  return (
    <ul class="brief">
      {rows.map(([label, text]) => (
        <li key={label}>
          <span class="brief-label">{label}</span>
          <span class={label === "Options" || label === "Confidence" ? "tabular-nums" : ""}>{text}</span>
        </li>
      ))}
    </ul>
  );
}

/** The rest of the explanation, collapsed. */
export function BriefDetails({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  return (
    <details class="brief-details">
      <summary>Details</summary>
      <p>{text}</p>
    </details>
  );
}
