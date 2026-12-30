# Setting it up

From nothing to a working deployment: Sandbox first, then your real eBay account. Day-to-day running is in
[operations.md](operations.md). Commands are PowerShell; any shell works.

## Requirements

- **An eBay UK seller account.** The marketplace is fixed to eBay UK (`EBAY_GB`, prices in GBP), and postage uses UK
  services (Parcel2Go, eBay Simple Delivery). The pricing engine assumes a private seller (no final value fees).
- **An eBay developer account** ([developer.ebay.com](https://developer.ebay.com)) with a Sandbox keyset, and a
  Production keyset when you go live.
- **An Anthropic API key** ([console.anthropic.com](https://console.anthropic.com)). Typical spend is a few dollars a
  month, with a hard daily cap of $1.
- **An Azure subscription** where you are Owner. Cosmos DB's free tier allows one account per subscription; if yours
  already has one, the deployment fails until you remove it or use another subscription.
- **Node.js 22**, the **Azure CLI** (`az`) with Bicep, and Git.
- **An authenticator app** (Google or Microsoft Authenticator) on each person's phone, which is required to sign in.
- **Optional:** Trawl and CompsAPI keys ([sold-price data](sold-price-data.md)), Parcel2Go API credentials (postage
  quotes), the [photo AI container](imageai.md) and the [Power Platform pieces](power-platform.md).

## 1. Clone and install

```powershell
git clone https://github.com/<you>/EBayManager; cd EBayManager
npm ci
npm run typecheck; npm test
```

## 2. Create the Azure resources

```powershell
az login
node scripts/azure-infra.mjs sandbox
```

This creates `rg-ebay-shared` (the Cosmos DB account) and `rg-ebay-sandbox` (the Function App, storage, Key Vault and
logs), and prints the app's address, `https://ebay-autopilot-sandbox-<suffix>.azurewebsites.net`. The default region
is France Central; set `$env:AZURE_LOCATION` first to choose another region that supports Flex Consumption. If the
budget alert fails to deploy (some subscription offers don't support budgets), add `param createBudget = false` to
`infra/sandbox.bicepparam` and run it again.

## 3. Configure your eBay application

In the eBay developer portal, for the Sandbox keyset:

1. **Application Keys:** copy the App ID, Cert ID and Dev ID.
2. **User Tokens → Get a Token from eBay via Your Application:** add an eBay Redirect URL (RuName). Set its *auth
   accepted URL* to `https://<your app>/oauth/callback` and its *privacy policy URL* to
   `https://<your app>/privacy.html`. Copy the RuName.
3. For the **Production** keyset only, eBay asks for a *marketplace account deletion* endpoint: use
   `https://<your app>/ebay/account-deletion` with the `EBAY_DELETION_TOKEN` from the next step. The app answers
   eBay's challenge and deletes a buyer's stored data when eBay says so.

## 4. Add your secrets

```powershell
Copy-Item .dev.vars.example .dev.vars    # then fill in the eBay keys and ANTHROPIC_API_KEY
node scripts/make-keys.mjs               # generates the signing, push, deletion and photo AI keys
node scripts/azure-secrets.mjs sandbox   # uploads every value to Key Vault (names are printed, values never)
```

Every variable is explained in [.dev.vars.example](../.dev.vars.example). Leave optional services empty to switch
them off. `.dev.vars` and `.prod.vars` are gitignored: never commit them.

## 5. Set yourself up as the owner

```powershell
node scripts/people.mjs sandbox add --email you@example.com --name "Your name" --role owner
```

A QR code opens. Scan it with your authenticator app, then press Enter (the image is deleted). The script uploads
the people list, restarts the app and prints your **hidden sign-in address** (`https://<your app>/s/<secret>`). Keep
it private; everyone else sees a blank page.

## 6. Deploy and connect eBay

```powershell
node scripts/azure-deploy.mjs sandbox        # typecheck, tests, build, upload
node scripts/check-production.mjs sandbox    # read-only checks from outside
```

1. Open your sign-in address and sign in with your email and the 6-digit code.
2. On Android, Chrome menu → **Install app**; then **Settings → Notifications** and turn them on.
3. **Settings → eBay connection → Connect your eBay account**, and sign in to eBay (on Sandbox, as your Sandbox test
   seller).
4. Set floors for your items under **Listings**.

## 7. Going live on your real account

1. Repeat steps 2 to 6 with `production` and `.prod.vars` (copied from the example, with your **Production** eBay
   keyset). Every production command needs `$env:EBAY_CONFIRM_PRODUCTION='yes'` in the same window.
2. **Start read-only.** `infra/production.bicepparam` ships with `writeMode = 'approval'`. Set it to `'off'`, run
   `node scripts/azure-infra.mjs production`, connect eBay, and let one nightly run (02:00 UTC) complete. Every
   proposal is then a dry run that can't reach eBay ([safety-and-environments.md](safety-and-environments.md)).
3. **Check, before switching on:**

   | Check | How |
   | --- | --- |
   | The build is green on the commit you deploy | `npm run typecheck; npm test; npm audit --omit=dev` |
   | The site is hidden, headers and Azure settings are right, `/mcp` is off | `node scripts/check-production.mjs` |
   | Signing in works on your phone (installed app) and a computer, and a test notification arrives | By hand |
   | The listings, prices and recent orders in the app match Seller Hub | Spot-check 5 listings field by field |
   | The first-day audit (Store Pulse) covers every listing, and its to-dos make sense | By hand, in the Inbox |
   | At least 10 dry-run proposals look right: true facts, sensible prices, evidence shown | By hand |
   | Floors are set for the items that need them | Listings |
   | The reply style guide sounds like you | Settings → Reply style |
   | Pause and resume work | Settings → Changes to eBay |

4. **Switch on.** Set `writeMode = 'approval'`, run `azure-infra.mjs production` again, and reconnect eBay in Settings
   so it grants the seller permissions writes need.
5. **Start small.** Make the first change something small and reversible (a title typo), approve it, and check it
   on eBay. Apply the first ten changes one at a time, checking each on eBay before the next.

## Optional extras

| Extra | Guide |
| --- | --- |
| Photo AI (background and spot removal, upscaling) | [imageai.md](imageai.md) |
| Sold-price data (Trawl, CompsAPI) | [sold-price-data.md](sold-price-data.md) |
| Postage quotes (Parcel2Go) | [add-listing.md](add-listing.md#postage), [parcel2go-api.md](parcel2go-api.md) |
| Power BI, Power Automate, Power Apps, Copilot Studio | [power-platform.md](power-platform.md) |
| Deploying from GitHub, uptime checks | [operations.md](operations.md) |
| MCP (`/mcp`, Sandbox only): the app's tools from Claude Desktop or Claude Code | Set `MCP_TOKEN` |
