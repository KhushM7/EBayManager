# Documentation

Start with the [project README](../README.md) for what EBayManager is. The docs are grouped by who they're for.

## Using the app

| Doc | What it covers |
| --- | --- |
| [app.md](app.md) | Installing the app, every screen, notifications, and when things run |
| [approvals.md](approvals.md) | What needs approval, to-dos, a suggestion's lifecycle, History, how to approve |
| [add-listing.md](add-listing.md) | Making a new listing: the wizard, photo edits, postage, publishing |
| [listing-assistant.md](listing-assistant.md) | Claude's help: the first-day audit, listing reviews, facts and photo rules, reply style, your listing rules |

## How the selling system works

| Doc | What it covers |
| --- | --- |
| [selling-system.md](selling-system.md) | **Start here.** The selling system explained like a stock market, with diagrams, and every selling and pricing rule with its numbers |
| [pricing-engine.md](pricing-engine.md) | The engine's technical reference: pipeline, maths, learning, data and research |
| [sold-price-data.md](sold-price-data.md) | Where sold prices come from (Trawl, CompsAPI, eBay) and the rules for using them |

## Operating and deploying

| Doc | What it covers |
| --- | --- |
| [setup.md](setup.md) | Requirements, setting up Sandbox, and going live on your real account |
| [operations.md](operations.md) | People, everyday commands, deploying from GitHub, monitoring, renewals, costs, scripts |
| [architecture.md](architecture.md) | How it runs on Azure: functions, resources, data store, logs, build and deploy |
| [security.md](security.md) | Sign-in, roles, the hidden site, layers of protection, every eBay call allowed |
| [safety-and-environments.md](safety-and-environments.md) | Sandbox and production, the write gate, pausing, the audit log, read-only mode |
| [imageai.md](imageai.md) | The optional photo AI container: models, costs, deploying |
| [power-platform.md](power-platform.md) | The optional Power BI, Power Automate, Power Apps and Copilot Studio pieces |
| [parcel2go-api.md](parcel2go-api.md) | Reference for the Parcel2Go Quoting API used for postage |

## Development

| Doc | What it covers |
| --- | --- |
| [development.md](development.md) | Commands, code map, the rules the tests enforce, keeping docs right |
| [design-system.md](design-system.md) | The app's colours, type, motion and signature components |

## Elsewhere in the repository

| Where | What |
| --- | --- |
| [.dev.vars.example](../.dev.vars.example) | Every setting and secret, explained |
| [imageai/README.md](../imageai/README.md) | The photo AI container's API, models and licences |
| [powerplatform/](../powerplatform/README.md) | Step-by-step guides for each Power Platform piece |
| [showcase/](showcase/) | A portfolio showcase on sample data: `index.html` (the page) and `slides.html` are the sources, with screenshots in `img/`; `EBayManager-showcase.html` (one self-contained file), `EBayManager-slides.pdf` and `EBayManager-tour.mp4` are built from them by `node scripts/showcase-build.mjs` |
