# Safety and environments

How EBayManager keeps the real eBay account safe: separate environments, a single write gate, a pause switch and
an audit log. What needs approval is in [approvals.md](approvals.md); sign-in and access in [security.md](security.md).

## Three stages

| Stage | `EBAY_ENV` | `WRITE_MODE` | Seller account | What can happen on eBay |
| --- | --- | --- | --- | --- |
| Sandbox | `sandbox` | `approval` | An eBay Sandbox test user | Approved changes to test listings |
| Production, read-only | `production` | `off` | The real account | Reads only. Proposals are dry runs and can never be applied |
| Production | `production` | `approval` | The real account | Approved changes only |

New features are built and tried on Sandbox first. A new deployment of production is connected read-only first,
then switched to approval mode once the [go-live checklist](setup.md#7-going-live-on-your-real-account) passes.

## Configuration

Each stage is a separate Azure deployment (`infra/sandbox.bicepparam`, `infra/production.bicepparam`) with its own
resource group, Function App, Key Vault, storage and Cosmos DB database (`ebay-sandbox`, `ebay-production`), so test
data and real data never mix. Each app's managed identity reaches only its own database, vault and storage.

```bicep
// infra/production.bicepparam
param env = 'production'
param writeMode = 'approval'   // 'off' for read-only
```

The template refuses test sign-in and `/mcp` in production whatever the parameters say, and the app refuses to
start in production with either switched on.

`EBAY_ENV` selects the hosts and the keyset:

| | Sandbox | Production |
| --- | --- | --- |
| OAuth | `auth.sandbox.ebay.com` | `auth.ebay.com` |
| REST APIs and token endpoint | `api.sandbox.ebay.com` | `api.ebay.com` |
| Trading API | `api.sandbox.ebay.com/ws/api.dll` | `api.ebay.com/ws/api.dll` |
| Keyset secrets | Sandbox App ID, Cert ID, Dev ID, RuName | Production App ID, Cert ID, Dev ID, RuName |

`ebayHosts(env)` in `src/ebay/hosts.ts` is the only place hosts are chosen (a test checks this). An unset or
misspelt `EBAY_ENV` throws rather than defaulting to production.

**Market searches on Sandbox.** Sandbox has almost no realistic listings, so the optional `EBAY_COMPS_APP_ID` and
`EBAY_COMPS_CERT_ID` let Sandbox's price checks search production's public listings with an application token. That
links no seller account and can't write anything.

## The write gate

Every eBay call that changes something goes through one function, `ebayWrite()` in `src/ebay/write.ts`. No other
module may call an eBay write endpoint.

`ebayWrite(env, proposalId)` reads the proposal from the store itself, so a caller can't talk it into anything. It
refuses, and records the refusal, unless **all** of these hold:

1. `WRITE_MODE` is `approval`.
2. Changes aren't paused.
3. The proposal is approved and isn't a dry run. The gate claims it atomically (approved → applying), so a double tap
   can't apply it twice.
4. The kind has a builder, and the payload is valid: a reply isn't empty, an offer hasn't expired on eBay, an offer
   to watchers is exactly 5%, an ad rate is 2% to 4%.

Expiry is checked when someone decides: an expired proposal can't be approved, and its signed links stop working.

**Second guard.** The Trading client's `trading()` only sends verbs on a read allowlist (`READ_VERBS` in
`src/ebay/trading.ts`). Only `write.ts` may use the lower-level `tradingRequest()`. Every REST call is checked
against `src/ebay/allowlist.ts`.

Tests enforce all of this (`test/gate.test.ts`, `test/safety.test.ts`):

- Every refusal path: writes off or unset, paused, pending, rejected, expired, failed, already applied, dry run, a
  kind without a builder, an expired link.
- Source scans fail if any file other than `src/ebay/write.ts` names an eBay write call, if anything else uses
  `tradingRequest`, if a new module makes network calls, or if an eBay host appears outside `hosts.ts`.

### Pause all changes

**Settings → Changes to eBay → Pause all changes** (or the `pause_writes` tool) stops the gate at once, with no
redeploy. Anyone can pause; only the owner resumes (Claude can pause but never resume). Proposals keep arriving
while paused; ones approved meanwhile stay approved and are applied on resume.

### Audit log

Every outcome (applied, refused or failed) is written to the `audit` container: time, environment, proposal, the
eBay call, the request (tokens removed), the response and the outcome. The **Activity** screen shows it.

## Read-only production

While production runs with `WRITE_MODE=off`, four layers stop writes:

1. **`WRITE_MODE=off`.** The write gate refuses everything. This is the main guard.
2. **Read allowlist.** The Trading client refuses any verb that isn't a read.
3. **Read-only OAuth scopes.** While writes are off, connecting eBay asks only for the `.readonly` `sell.*` scopes
   (`src/ebay/auth.ts`; `?readonly=1` forces this at any time), so eBay rejects REST writes.
4. **Dry runs.** Proposals made while writes are off are stored as dry runs, get no approve link, and can never be
   applied, even after writes are switched on.

Layer 3 doesn't cover the Trading API, which existing listings use: eBay's traditional APIs ignore OAuth scopes
([eBay](https://developer.ebay.com/api-docs/static/oauth-trad-apis.html)), and a Sandbox test confirmed a read-only
token could still revise a price. Layers 1 and 2 are what protect the account in read-only mode.

Switching to approval mode needs a fresh eBay sign-in with full permissions, so it can't happen by accident.
