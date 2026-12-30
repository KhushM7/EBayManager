# Development

How to work on the code: commands, where things live, the rules the tests enforce, and how to keep the docs right.
How it runs in production is in [architecture.md](architecture.md).

## Commands

```sh
npm ci
npm run typecheck        # tsc for src, test and web
npm test                 # vitest
npm run build:web        # the PWA into web/dist
MOCK=1 npm run dev:web   # the app on sample data, no accounts needed (MOCK=signedout: the signed-out screen)
npm run build:azure      # web app + functions bundle into dist/azure
npm run test:cosmos      # store conformance tests against the Cosmos DB emulator, if installed
```

`MOCK=1` serves sample screens from `web/mock.ts`; the New listing wizard runs the real drafts server code on the
in-memory store, with stand-ins only for Claude, eBay, Trawl and Parcel2Go (`web/mock-drafts.ts`). Without `MOCK`,
`/api` is proxied to `localhost:8787`.

## Code map

| Path | Contents |
| --- | --- |
| `src/index.ts` | Routes and the scheduled runs (`handle(request, env)`, `runScheduled()`) |
| `src/api.ts` | The app's JSON API under `/api/*` |
| `src/ebay/` | eBay OAuth, the Trading and REST clients, the allowlist and the write gate (`write.ts`) |
| `src/proposals.ts`, `src/history.ts`, `src/links.ts` | Proposals, signed approval links, outcomes and History |
| `src/pricing/` | The pricing engine ([pricing-engine.md](pricing-engine.md)) |
| `src/ladder.ts`, `src/promotion.ts`, `src/watchers.ts`, `src/bundles.ts` | The sales ladder, promotion, offers to watchers and bundle discounts |
| `src/nightly.ts`, `src/inbox.ts` | The 02:00 nightly run and the 5-minute poll |
| `src/drafts.ts`, `src/newlisting.ts`, `src/postage.ts`, `src/specs.ts` | New listings: drafts, text, price, postage and published specs |
| `src/firstday.ts`, `src/style.ts`, `src/guidance.ts` | The first-day audit, the reply style and the owner's listing rules |
| `src/todos.ts`, `src/health.ts`, `src/monitor.ts`, `src/services.ts`, `src/allowance.ts` | Inbox to-dos, health flags and the app's self-monitoring |
| `src/claude.ts`, `src/tools.ts` | Claude calls (budget, usage logging) and the tools Claude may use, none of which can change eBay |
| `src/auth/`, `src/signin.ts`, `src/session.ts` | People, authenticator codes, sessions and the hidden sign-in page |
| `src/ro/`, `src/intake.ts` | The Power Platform read-only API, export and intake |
| `src/store/` | The data layer: Cosmos DB and an in-memory implementation behind one interface |
| `src/platform/azure/` | The Azure Functions adapter |
| `src/rules.ts` | The fixed house rules (locked kinds, guardrails, returns, offer and ad limits, Claude budget) |
| `web/` | The PWA (Preact, Tailwind, Framer Motion); `web/src/listing/` is the photo editor |
| `infra/` | Bicep templates, per-environment parameters and the container list |
| `imageai/` | The photo AI container (FastAPI, ONNX Runtime) |
| `powerplatform/` | Files for the Microsoft tenant (connectors, Power BI, flows, apps, agent) |
| `scripts/` | Infrastructure, secrets, people, deploy, checks and diagnostics ([operations.md](operations.md#scripts)) |
| `test/` | Vitest, including the write-gate and safety tests |

## Rules the tests enforce

- **One write gate.** Only `src/ebay/write.ts` may name an eBay write call or use `tradingRequest()`; eBay hosts only
  in `src/ebay/hosts.ts`; every eBay call on the allowlist (`src/ebay/allowlist.ts`). See `test/safety.test.ts` and
  `test/gate.test.ts`. Adding an eBay call is a security change: update [security.md](security.md) with it.
- **Network calls** only from reviewed modules. A new outside host needs adding to the safety scans and to
  security.md.
- **Data access** only through `env.store`. Nothing outside `src/store/` reads documents, and `@azure/*` is imported
  only in the store and platform layers. Container definitions live in `infra/cosmos-containers.json`, which a test
  checks against the code; treat edits there like a database migration.
- **Read-only code stays read-only.** `src/ro/` and `src/intake.ts` must not reach the write gate, proposals, eBay or
  Claude (`test/readonly.test.ts`).
- **No silent failures.** Never a bare `.catch(() => null)`: use `swallow()` from `src/log.ts`, which logs.
- **Rules live in code, not prompts.** Floors, steps, percentages and limits are enforced in code (`src/rules.ts` and
  the modules in [selling-system.md](selling-system.md#part-2-the-rules)); prompts may repeat them but never enforce them.

## Docs

The docs describe the code as it is now, not its history (that's what git is for). When you change behaviour:

- Update the doc that owns it (the index is [docs/README.md](README.md)). A rule with a number goes in
  [selling-system.md](selling-system.md) with its file.
- Code comments that point at a doc use its path (for example `docs/pricing-engine.md, "Bundles"`): keep the section
  name when you edit it.
- Diagrams are Mermaid, which GitHub renders.
