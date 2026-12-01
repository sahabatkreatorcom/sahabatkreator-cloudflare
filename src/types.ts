// Shared types for the SahabatKreator Worker.
//
// Channels are connected through the interim bridge service. `src/lib/social/`
// now contains only runtime adapters for existing/demo channels, inbox replies
// and webhook payloads. The Worker exposes its own REST API under `/api/v1`.

export interface Env {
  DB: D1Database;
  MEDIA: R2Bucket;
  JOBS: Queue<JobMessage>;
  AI: Ai;
  INBOX_ROOM: DurableObjectNamespace;
  ASSETS: Fetcher;

  APP_NAME: string;
  APP_URL: string;
  DEFAULT_TENANT: string;
  AI_MODEL: string;
  /** Optional override for the bridge service origin. */
  BRIDGE_BASE_URL?: string;

  // Secrets — `wrangler secret put <NAME>`
  ENCRYPTION_KEY?: string;
  SESSION_SECRET?: string;
  /** Interim bridge API key (`sk_api_...`) while platform app approvals pend. */
  BRIDGE_API_KEY?: string;
  /** API key for the admin-selected OpenAI-compatible provider. */
  OPENAI_COMPATIBLE_API_KEY?: string;

  // Secrets still used by existing-channel runtime paths.
  // Connect/OAuth is bridge-only; these are not direct OAuth app credentials.
  META_APP_SECRET?: string; // webhook signature verification
  META_VERIFY_TOKEN?: string; // webhook subscription challenge
  X_CLIENT_ID?: string; // refresh token rotation for legacy channels
  X_CLIENT_SECRET?: string; // webhook signature + refresh token rotation
  WHATSAPP_APP_SECRET?: string; // webhook signature verification
  WHATSAPP_VERIFY_TOKEN?: string; // webhook subscription challenge
}

export type Role = "owner" | "admin" | "agent" | "viewer";

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  domain: string | null;
  logo_url: string | null;
  favicon_url: string | null;
  primary_color: string;
  accent_color: string;
  login_headline: string | null;
  support_email: string | null;
  email_from_name: string | null;
  email_from_address: string | null;
  hide_branding: number;
  custom_css: string | null;
  plan: string;
  status: string;
  timezone: string;
  locale: string;
  trial_ends_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Channel {
  id: string;
  tenant_id: string;
  platform: string;
  provider_account_id: string | null;
  username: string | null;
  display_name: string | null;
  avatar_url: string | null;
  access_token: string | null;
  refresh_token: string | null;
  token_expires_at: string | null;
  scopes: string | null;
  page_id: string | null;
  is_active: number;
  health: string;
  health_reason: string | null;
  can_publish: number;
  can_message: number;
  webhook_subscribed: number;
  is_demo: number;
  last_sync_at: string | null;
  created_at: string;
  /** 1 = platform token lives in the bridge service, not in our D1. */
  is_bridge?: number;
  bridge_account_id?: string | null;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatar_url: string | null;
  is_super_admin: number;
}

export interface AuthContext {
  user: AuthUser;
  tenant: Tenant;
  role: Role;
  sessionId: string;
}

export type Variables = {
  auth: AuthContext;
  /** Set only by `requireSuperAdmin` — the platform operator, tenant-independent. */
  admin: AuthUser;
  requestId: string;
};

export type JobMessage =
  | { type: "process_webhook"; eventRowId: string }
  | { type: "publish_post"; postId: string; tenantId: string }
  | { type: "agent_reply"; conversationId: string; tenantId: string; messageId: string }
  | { type: "refresh_tokens"; tenantId: string }
  | { type: "reconcile_inbox"; tenantId: string };

export const PLATFORMS = [
  "instagram",
  "facebook",
  "threads",
  "whatsapp",
  "x",
  "tiktok",
  "linkedin",
  "youtube",
  "pinterest",
  "bluesky",
  "google_business",
  "telegram",
  "reddit",
] as const;

export type Platform = (typeof PLATFORMS)[number];

export const POST_STATUSES = [
  "draft",
  "pending_approval",
  "scheduled",
  "publishing",
  "published",
  "failed",
  "partial",
] as const;

export type PostStatus = (typeof POST_STATUSES)[number];

export const ROLE_RANK: Record<Role, number> = {
  owner: 4,
  admin: 3,
  agent: 2,
  viewer: 1,
};
