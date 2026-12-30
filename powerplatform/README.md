# Microsoft Power Platform pieces

Everything here is built by hand in the Microsoft tenant, from these files. Nothing in this folder runs in the app.
The app's side (the read-only API, the nightly export and the Stock Room intake) is in `src/ro/` and
`src/intake.ts`; the design, the rules and how to switch it on are in
[docs/power-platform.md](../docs/power-platform.md).

| Folder | What it is |
| --- | --- |
| `connector/` | The two custom connectors as OpenAPI 2.0 files: `ebaymanager-readonly.swagger.json` (reads only) and `ebaymanager-intake.swagger.json` (makes drafts only) |
| `powerbi/` | The Shop Health report: a Power BI Project with the model and all five pages (`pbip/`), plus the same model as Power Query, DAX and one TMDL script, and the page-by-page guide |
| `flows/` | The Power Automate flows: approval reminders, the weekly digest, and the Teams card |
| `stockroom/` | The Stock Room canvas app: Dataverse tables, Power Fx, and the flow that sends "sell" items as drafts |
| `copilot/` | The "Ask the shop" Copilot Studio agent: instructions, tools and test questions |

What has been built and tested in the tenant is listed in
[docs/power-platform.md](../docs/power-platform.md#the-tenant-side). The app's side is tested in
`test/readonly.test.ts`.
