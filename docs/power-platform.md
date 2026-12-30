# Microsoft Power Platform

Optional Microsoft Power Platform pieces around EBayManager: two custom connectors, a Power BI report, Power
Automate flows, a Power Apps intake app and a Copilot Studio agent. This page covers the app's side (a read-only
API, a nightly export and a draft-only intake), the rules it keeps, and how to switch it on. The pieces built in
the Microsoft tenant have their own guides in [`powerplatform/`](../powerplatform/README.md).

Both APIs are **off until their keys are set**: without a key, each answers the same blank 404 as the rest of the
hidden site.

## The rules, and how the code keeps them

| Rule | How it's kept |
| --- | --- |
| The write gate stays the only way to change eBay. No Power Platform piece holds eBay tokens or calls eBay | `src/ro/` and `src/intake.ts` import no eBay client, no proposal code and not the write gate. `test/readonly.test.ts` follows every import from those files and fails if one reaches `src/ebay/write.ts`, `src/proposals.ts`, an eBay client or Claude |
| No new way to approve | The read-only API only repeats the signed, expiring approval links the notifications carry (`src/links.ts`), and only on the live account, where the page also needs a signed-in device. Replies and offer answers get no link |
| Read-only access can never create, approve or reject | `RO_API_KEY`, sent as `X-Api-Key`. Every route is a GET; the tests run each against a store whose writes throw. 60 requests a minute. A wrong key gets the blank 404 without touching the store |
| No buyer personal data leaves | Orders are stored without buyer fields; proposals leave with allowlisted fields only (`PAYLOAD_FIELDS` in `src/ro/tables.ts`); eBay's order number is replaced by a hash; floor prices and notes are never sent. A test plants a buyer's details and searches every route, tool and export for them |
| The app stays the main tool | Nothing here decides or edits; every button opens the app |

The one thing outside "read-only", on purpose and with its own key: the Stock Room intake makes **drafts**. A draft
isn't a proposal and can't reach eBay without the wizard and an approved `create_listing` proposal.

## The app's side

### Read-only API (`/api/ro/*`, `src/ro/`)

| Route | Gives |
| --- | --- |
| `GET /status` | Environment, live listings, changes waiting, last nightly run |
| `GET /listings` | Live listings: price, watchers, views, days listed, health flags |
| `GET /sales?days=` | Sales: item, price, days to sell |
| `GET /proposals?days=&status=` | Suggested changes and what happened to each |
| `GET /proposals/waiting` | What's waiting, who for, hours waited and left, the link to open |
| `GET /pricing`, `GET /pricing/{itemId}` | The engine's latest price and its reasoning |
| `GET /pricing-accuracy?days=` | Each sale beside the engine's last price before it sold, and the mean error |
| `GET /health-flags?days=` | Nightly health flags, night by night |
| `GET /spend?days=` | Claude spend per day, job and model, with the daily budget |
| `GET /digest?days=` | The week in plain English, as text and as email HTML |
| `GET /export/{name}.csv` | The Power BI files (below) |
| `POST /mcp` | The same reads as nine tools for an agent (MCP over HTTP) |

### Nightly export (`src/ro/export.ts`)

The 02:00 run writes eight CSV files to the private `exports` Blob container: `listings`, `listings_daily`,
`sales`, `proposals`, `price_accuracy`, `price_decisions`, `health_flags`, `claude_spend`. `/api/ro/export/<name>.csv`
serves the stored file, or builds it on the spot if there isn't one (`?live=1` always builds). Power BI reads them
through the API with the read-only key, so it never holds a storage key. Cells a spreadsheet would run as a formula
are defused.

### Stock Room intake (`POST /api/intake/drafts`, `src/intake.ts`)

Its own key (`INTAKE_API_KEY`). Takes an item's name, owner, location, rough condition and optionally a photo, and
makes a new-listing draft: one per Stock Room row, 30 a day, 50 open drafts in all. A photo goes through the same
checks as any upload. What was typed goes in the draft's label only, not into the item's facts, so the wizard still
asks.

## Switching it on

```powershell
node scripts/make-keys.mjs --power-platform          # adds RO_API_KEY and INTAKE_API_KEY to .dev.vars
node scripts/azure-infra.mjs sandbox                 # the two app settings and the exports container
node scripts/azure-secrets.mjs sandbox               # uploads the keys
node scripts/azure-deploy.mjs sandbox
node scripts/check-power-platform.mjs                # reads only, prints no key; add "production" for the live account
```

For production, the same with `.prod.vars` and `$env:EBAY_CONFIRM_PRODUCTION='yes'`, then point the connectors at
the production host. On production the read-only key can read listing titles, prices, sales and the AI's reasons,
and nothing about buyers.

To turn an API off, delete its secret from Key Vault and restart the app. Removing the line from the vars file
isn't enough: the upload script only adds and replaces.

## The tenant side

Built by hand in the Microsoft tenant from the files in [`powerplatform/`](../powerplatform/README.md), against
Sandbox:

| Piece | Folder | State |
| --- | --- | --- |
| Custom connectors (read-only and intake) | `connector/` | Imported and tested |
| Power BI "Shop Health" report | `powerbi/` | Runs in Power BI Desktop; all five pages checked |
| Power Automate: approval nudges and weekly digest | `flows/` | Built and tested, then turned off so nothing sends email |
| Power Automate: Teams card | `flows/` | Not built: needs a Teams licence |
| Power Apps "Stock Room" | `stockroom/` | Built and tested |
| Copilot Studio "Ask the shop" | `copilot/` | Built with its nine read-only tools; untested (needs Copilot credits) |

Notes for the tenant:

- A personal Microsoft account can't sign in to Power Platform. Use a work account in your own Microsoft Entra
  directory with the free Power Apps Developer Plan.
- A Developer Plan environment is for one person; sharing Stock Room or the agent with others needs licences.
- The Power BI file holds the read-only key as a Power Query parameter. Keep it private; publishing to the Power BI
  service needs Pro.
- `/pricing-accuracy` measures error as (sold price − engine's last price) as a share of the sold price.
- Not provided as files: a `.pbix` (the model is given as text, `pbip/`), and exported flow or solution packages
  (they carry tenant ids; the guides give every step instead).
