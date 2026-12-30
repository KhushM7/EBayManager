# Running it

Day-to-day operation: people, deploying, checking health, reading logs, renewals and costs. First-time set-up is in
[setup.md](setup.md); how it runs on Azure in [architecture.md](architecture.md).

Every production command needs `$env:EBAY_CONFIRM_PRODUCTION='yes'` in the same window.

## People: one owner and up to two managers

People are managed **only** from your computer with `scripts/people.mjs`; the app has no way to add or change anyone.
Each command updates the vars file, uploads it to Key Vault and restarts the app.

| You want to | Run |
| --- | --- |
| See who's set up | `node scripts/people.mjs <env> list` |
| Show the hidden sign-in address | `node scripts/people.mjs <env> link` |
| Add a manager | `node scripts/people.mjs <env> add --email sam@example.com --name Sam --role manager` |
| Give someone a new phone or authenticator | `node scripts/people.mjs <env> new-code --email sam@example.com` |
| Fix a mistyped email (same authenticator) | `node scripts/people.mjs <env> change-email --email old@example.co --to new@example.com` |
| Remove a manager (ends their sessions) | `node scripts/people.mjs <env> remove --email sam@example.com` |
| A fresh sign-in address (if the old one leaked) | `node scripts/people.mjs <env> new-link` |
| The sign-in page only loads some of the time | `node scripts/people.mjs <env> refresh` |

**Adding a manager:** run `add` with the manager beside you or on a video call, so the QR code only ever appears on
your screen. They scan it, then you send them the sign-in address privately. On their phone they sign in, install the
app and turn on notifications.

| | Owner | Manager |
| --- | :---: | :---: |
| See everything, approve or reject changes, edit reply drafts, create listings | ✓ | ✓ |
| Pause all changes | ✓ | ✓ |
| Resume changes, connect eBay | ✓ | |
| Set prices directly, answer questions about items, set listing rules, run the first-day audit | ✓ | |
| See who can sign in, sign other people out | ✓ | |

If a manager loses their phone, sign them out from **Settings → People → Sign out everywhere**, then run `new-code`
when they have a new one.

## Everyday commands

| Task | Command |
| --- | --- |
| Health check (read-only) | `node scripts/check-production.mjs [sandbox]` |
| Read logs | `node scripts/logs.mjs <env> [--since 24h] [--errors] [--item <id>] [--run <id>]` |
| Query the database (read-only) | `node scripts/prod-query.mjs <env> <container> "SELECT ..."` |
| Save background job results before they expire (30 days) | `node scripts/export-jobs.mjs <env>` (to `exports/`, gitignored) |
| Deploy code | `node scripts/azure-deploy.mjs <env>` |
| Update infrastructure | `node scripts/azure-infra.mjs <env>` |
| Upload changed secrets | `node scripts/azure-secrets.mjs <env>`, then `node scripts/people.mjs <env> refresh` |
| Check the Power Platform APIs | `node scripts/check-power-platform.mjs [production]` |
| Pause every change to eBay | **Settings → Changes to eBay → Pause all changes** (instant; only the owner resumes) |

## Deploying from GitHub

`.github/workflows/deploy.yml` deploys from the Actions tab (**deploy → Run workflow**), so no computer with the
repository is needed. Sandbox deploys at once; production waits for a required reviewer and deploys only from `main`.
Typecheck and tests run first; a failure stops before anything is published.

One-time set-up per environment, signed in to Azure (Azure Cloud Shell works):

```sh
node scripts/azure-github-oidc.mjs sandbox
EBAY_CONFIRM_PRODUCTION=yes node scripts/azure-github-oidc.mjs production
```

Each run prints five values to add as variables of a GitHub environment of the same name. On `production`, add
yourself as a required reviewer and allow only `main`. No password is stored: GitHub signs in with OpenID Connect as
an identity that can only publish to that one Function App.

`.github/workflows/imageai.yml` builds and publishes the photo AI container when `imageai/` changes on `main`
([imageai.md](imageai.md)).

## Monitoring

- **Uptime:** set the repository variable `UPTIME_URL` to your production address and
  `.github/workflows/uptime.yml` checks it hourly; GitHub emails you when it fails.
- **Inside the app:** the nightly run watches the 5-minute poll and the poll watches the nightly run; a stopped or
  failing check files an Inbox to-do with a notification. Each outside service (eBay, Claude, sold data, Parcel2Go,
  photo AI) is watched the same way, and **Settings → Usage and APIs** shows its state.
- **Allowances:** Claude credit and sold-data searches raise a to-do when they run low.

## Renewals

- The eBay connection lasts about 18 months; Settings then shows **Connect your eBay account** again.
- Sessions last 30 days on a device where *Stay signed in* was ticked (12 hours idle otherwise).
- Azure caches Key Vault values for up to 24 hours: after changing a secret, run `people.mjs <env> refresh`.

## Costs

| Service | Typical monthly cost |
| --- | --- |
| Claude (Anthropic API) | About $2 to $8. Nightly checks cost cents; each new listing about $0.30 to $0.80. Hard cap of $1 a day, shown under Settings → Usage and APIs. Set `claudeDailyBudgetUsd = '0'` in a `.bicepparam` file to switch Claude off |
| Azure Functions, Cosmos DB, storage, Key Vault | £0 to £3, mostly inside Azure's free allowances. Log volume is capped daily; a budget alert emails at 50% and 100% of $5 |
| Photo AI container (optional) | £0 when idle (scales to zero) |
| Trawl, CompsAPI, Parcel2Go (optional) | Their own plans; the app enforces monthly caps |

## Scripts

| Script | What it does |
| --- | --- |
| `azure-infra.mjs`, `azure-deploy.mjs`, `azure-secrets.mjs`, `azure-github-oidc.mjs` | Infrastructure, deploys, secrets and GitHub deploy identities (`azure-common.mjs` is shared by them) |
| `build-azure.mjs`, `make-zip.mjs` | Build the Function App bundle and its zip (used by `azure-deploy.mjs` and `npm run build:azure`) |
| `make-keys.mjs` | Generates the app's own keys into a vars file |
| `people.mjs` | Manages the people who can sign in |
| `check-production.mjs`, `check-power-platform.mjs` | Read-only checks of a deployed environment |
| `logs.mjs`, `prod-query.mjs`, `export-jobs.mjs` | Diagnosis: logs, database queries, saving job results |
| `sandbox-listing-check.mjs` | An end-to-end New listing run against the deployed Sandbox |
| `sandbox-buyer.mjs` | Acts as a Sandbox test buyer to make Best Offers (Sandbox only) |
| `parcel2go-quote.mjs` | Asks Parcel2Go for sample quotes, to check the reply format |
| `powerbi-open.ps1` | Opens the Power BI report with the read-only key, outside the repository |
| `make-icons.mjs` | Redraws the app icons in `web/public/` from the logo |
| `showcase-build.mjs` | Builds the shareable showcase files in `docs/showcase/` (needs Chrome and ffmpeg) |
| `test-cosmos.mjs` | Runs the store tests against the Cosmos DB emulator (`npm run test:cosmos`) |
