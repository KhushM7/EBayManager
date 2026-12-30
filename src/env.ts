import type { Store } from "./store";
import type { PhotoStore } from "./photos";

export interface Env {
  /** The data store: Cosmos DB on Azure, in memory in tests (src/store). */
  store: Store;
  /** sandbox | production. Selects eBay hosts and keyset; anything else fails closed. */
  EBAY_ENV: string;
  /** off | approval. The write gate refuses every eBay write unless this is "approval". */
  WRITE_MODE: string;
  EBAY_MARKETPLACE: string;
  EBAY_SITE_ID: string;
  PUBLIC_URL: string;
  EBAY_APP_ID: string;
  EBAY_CERT_ID: string;
  EBAY_DEV_ID: string;
  EBAY_RUNAME: string;
  /** Optional production keyset used only for Browse comps (public data, no seller account). */
  EBAY_COMPS_APP_ID?: string;
  EBAY_COMPS_CERT_ID?: string;
  /** Listing photos, private (Blob Storage on Azure, in memory in tests). Unset: photo uploads are refused. */
  photos?: PhotoStore;
  /** Dashboard and PWA static files (web/dist), with the single-page-app fallback. Set by the platform layer. */
  ASSETS?: { serve(request: Request): Promise<Response> };
  /**
   * Hands a background job to the platform's queue (Azure Storage Queue). Unset in tests and local runs, where
   * jobs run inline instead (src/background.ts).
   */
  enqueue?: (message: { jobId: string }) => void | Promise<void>;
  /** Azure's logger for this invocation (src/log.ts). Unset in tests. */
  logSink?: (level: "info" | "warn" | "error", line: string) => void;
  /** The owner's operations key: reads /health (X-Health-Key). On Sandbox only, also a test sign-in. */
  DASHBOARD_KEY: string;
  /**
   * The people who may sign in, with their authenticator secrets (JSON, src/auth/people.ts). Set only by the owner with
   * scripts/people.mjs, through Key Vault. Unset or malformed: nobody can sign in.
   */
  PEOPLE?: string;
  /** The secret part of the hidden sign-in page's address, /s/<SIGNIN_PATH> (src/signin.ts). */
  SIGNIN_PATH?: string;
  /** VAPID key pair as a P-256 private JWK, for Web Push. */
  VAPID_KEY?: string;
  /** The owner's Anthropic API key, for the audit and nightly triage. */
  ANTHROPIC_API_KEY?: string;
  /** Lowers the Claude daily budget for this environment; "0" stops Claude (src/rules.ts, claudeDailyBudgetUsd). */
  CLAUDE_DAILY_BUDGET_USD?: string;
  /** "true" on Sandbox only: DASHBOARD_KEY signs in as a test owner. */
  ALLOW_KEY_LOGIN?: string;
  /** "true" to serve /mcp (Sandbox). Off in production. */
  MCP_ENABLED?: string;
  /** Verification token for eBay marketplace account deletion notifications (32 to 80 characters). */
  EBAY_DELETION_TOKEN?: string;
  /** Third-party sold-price data (optional): Trawl and CompsAPI keys. Search words only are sent. */
  TRAWL_API_KEY?: string;
  COMPSAPI_KEY?: string;
  /** The second free-plan keys: used once the first key's monthly searches run out (src/solddata.ts). */
  TRAWL_API_KEY_2?: string;
  COMPSAPI_KEY_2?: string;
  /** Parcel2Go API credentials for postage quotes on new listings (src/postage.ts); "true" uses their sandbox. */
  PARCEL2GO_CLIENT_ID?: string;
  PARCEL2GO_CLIENT_SECRET?: string;
  PARCEL2GO_SANDBOX?: string;
  /** The self-hosted photo AI container (imageai/, docs/imageai.md): its https address and shared key. Unset: not set up. */
  IMAGEAI_URL?: string;
  IMAGEAI_KEY?: string;
  /**
   * The read-only key for Microsoft Power Platform (src/ro/handler.ts, docs/power-platform.md): reads /api/ro/*
   * and nothing else. Unset or under 32 characters: that API doesn't exist.
   */
  RO_API_KEY?: string;
  /** The Stock Room intake key (src/intake.ts): may create new-listing drafts and nothing else. Unset: off. */
  INTAKE_API_KEY?: string;
  /** Where the nightly run writes the Power BI export files (a private Blob container). Unset: built on request. */
  exports?: Pick<PhotoStore, "put" | "get">;
  MCP_TOKEN: string;
  SIGNING_KEY: string;
  NTFY_TOPIC: string;
}
