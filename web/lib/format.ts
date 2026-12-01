// Formatting helpers. Every one of them is locale-aware: they read the active
// language from the i18n core, so switching EN/ID changes numbers, dates and
// relative time in the same render pass as the copy.

import { locale, t } from "./i18n-core";

const numberFormats: Record<string, Intl.NumberFormat> = {};

function nfFor(loc: string): Intl.NumberFormat {
  if (!numberFormats[loc]) numberFormats[loc] = new Intl.NumberFormat(loc);
  return numberFormats[loc];
}

/** Kept for backwards compatibility with older call sites. */
export const nf = { format: (n: number) => nfFor(locale()).format(n) };

export function formatNumber(value: number | null | undefined): string {
  if (value == null) return "0";
  const id = locale() === "id-ID";
  const million = id ? "jt" : "M";
  const thousand = id ? "rb" : "K";
  if (Math.abs(value) >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(".0", "")}${million}`;
  }
  if (Math.abs(value) >= 1_000) {
    return `${(value / 1_000).toFixed(1).replace(".0", "")}${thousand}`;
  }
  return nfFor(locale()).format(value);
}

export function formatCurrency(value: number | null | undefined, compact = true): string {
  const n = value ?? 0;
  const id = locale() === "id-ID";
  const million = id ? "jt" : "M";
  const thousand = id ? "rb" : "K";
  if (compact && Math.abs(n) >= 1_000_000) {
    return `Rp${(n / 1_000_000).toFixed(1).replace(".0", "")}${million}`;
  }
  if (compact && Math.abs(n) >= 1_000) return `Rp${(n / 1_000).toFixed(0)}${thousand}`;
  return `Rp${nfFor(locale()).format(n)}`;
}

/** Parses the two shapes D1 hands back: ISO with T, and "YYYY-MM-DD HH:MM:SS". */
function parse(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso.includes("T") ? iso : `${iso.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function relativeTime(iso: string | null | undefined): string {
  const date = parse(iso);
  if (!date) return "—";
  const diff = Date.now() - date.getTime();
  const mins = Math.round(diff / 60000);

  if (mins < 1) return t("time.justNow");
  if (mins < 60) return t("time.minutes", { n: mins });
  const hours = Math.round(mins / 60);
  if (hours < 24) return t("time.hours", { n: hours });
  const days = Math.round(hours / 24);
  if (days < 7) return t("time.days", { n: days });
  return date.toLocaleDateString(locale(), { day: "numeric", month: "short" });
}

export function formatDateTime(iso: string | null | undefined): string {
  const d = parse(iso);
  if (!d) return "—";
  return d.toLocaleString(locale(), {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatDate(iso: string | null | undefined): string {
  const d = parse(iso);
  if (!d) return "—";
  return d.toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });
}

export function formatTime(iso: string | null | undefined): string {
  const d = parse(iso);
  if (!d) return "—";
  return d.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
}

export function toLocalInput(iso: string | null | undefined): string {
  const d = parse(iso);
  if (!d) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function initials(name: string | null | undefined): string {
  if (!name) return "?";
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

// ─── Platform / status metadata ─────────────────────────────────────────────
// Labels are *not* stored here: they are looked up through the dictionary at
// call time, so they follow the active language.

export const PLATFORM_META: Record<string, { label: string; color: string; short: string }> = {
  instagram: { label: "Instagram", color: "#E1306C", short: "IG" },
  facebook: { label: "Facebook", color: "#1877F2", short: "FB" },
  threads: { label: "Threads", color: "#3f3f46", short: "TH" },
  whatsapp: { label: "WhatsApp", color: "#25D366", short: "WA" },
  x: { label: "X", color: "#1f2937", short: "X" },
  tiktok: { label: "TikTok", color: "#111827", short: "TT" },
  linkedin: { label: "LinkedIn", color: "#0A66C2", short: "IN" },
  youtube: { label: "YouTube", color: "#FF0000", short: "YT" },
  pinterest: { label: "Pinterest", color: "#E60023", short: "PI" },
  bluesky: { label: "Bluesky", color: "#0085FF", short: "BS" },
  google_business: { label: "Google Business", color: "#4285F4", short: "GB" },
  manual: { label: "Manual", color: "#6b7280", short: "MN" },
};

export function platformMeta(platform: string) {
  return (
    PLATFORM_META[platform] ?? {
      label: platform,
      color: "#6b7280",
      short: platform.slice(0, 2).toUpperCase(),
    }
  );
}

/**
 * Platforms where the app can receive and reply to chat messages.
 * Publishing-only platforms must not expose the allow-replying toggle.
 */
const INBOX_PLATFORMS = new Set([
  "instagram",
  "instagram_standalone",
  "facebook",
  "whatsapp",
  "x",
]);

export function platformSupportsInbox(platform: string): boolean {
  return INBOX_PLATFORMS.has(platform);
}

/** Short profile link for a connected channel, when the platform has one. */
export function channelProfileUrl(platform: string, username?: string | null): string | null {
  // Bridge accounts sometimes return a display name ("Sifa Tour Travel")
  // instead of the real handle. Platform handles never contain spaces, so
  // dropping them avoids %20-encoded URLs that 404 on YouTube/TikTok/etc.
  const handle = (username ?? "").trim().replace(/^@/, "").replace(/\s+/g, "");
  if (!handle) return null;
  const user = encodeURIComponent(handle);

  switch (platform) {
    case "instagram":
    case "instagram_standalone":
      return `https://ig.me/m/${user}`;
    case "facebook":
      return `https://fb.me/${user}`;
    case "threads":
      return `https://www.threads.net/@${user}`;
    case "tiktok":
      return `https://www.tiktok.com/@${user}`;
    case "youtube":
      return `https://www.youtube.com/@${user}`;
    case "pinterest":
      return `https://www.pinterest.com/${user}/`;
    case "linkedin":
      return `https://www.linkedin.com/in/${user}/`;
    case "linkedin_org":
      return `https://www.linkedin.com/company/${user}/`;
    case "bluesky":
      return `https://bsky.app/profile/${user}`;
    case "x":
      return `https://x.com/${user}`;
    case "telegram":
      return `https://t.me/${user}`;
    case "reddit":
      return `https://www.reddit.com/u/${user}/`;
    default:
      return null;
  }
}

const POST_TONE: Record<string, string> = {
  draft: "gray",
  pending_approval: "amber",
  scheduled: "blue",
  publishing: "purple",
  published: "green",
  partial: "amber",
  failed: "red",
};

export function postStatusMeta(status: string): { label: string; tone: string } {
  return {
    label: t(`post.status.${status}`),
    tone: POST_TONE[status] ?? "gray",
  };
}

/** Backwards-compatible shim: `POST_STATUS[x].tone` still works. */
export const POST_STATUS: Record<string, { tone: string }> = Object.fromEntries(
  Object.entries(POST_TONE).map(([key, tone]) => [key, { tone }]),
);

const DEAL_TONE: Record<string, string> = {
  new: "gray",
  contacted: "blue",
  proposal: "purple",
  won: "green",
  lost: "red",
};

export function dealStageMeta(stage: string): { label: string; tone: string } {
  return { label: t(`deal.stage.${stage}`), tone: DEAL_TONE[stage] ?? "gray" };
}

export const DEAL_STAGE_META: Record<string, { tone: string }> = Object.fromEntries(
  Object.entries(DEAL_TONE).map(([key, tone]) => [key, { tone }]),
);

const CONTACT_TONE: Record<string, string> = {
  lead: "gray",
  qualified: "blue",
  customer: "green",
  churned: "red",
};

export function stageMeta(stage: string): { label: string; tone: string } {
  return { label: t(`contact.stage.${stage}`), tone: CONTACT_TONE[stage] ?? "gray" };
}

export const STAGE_META: Record<string, { tone: string }> = Object.fromEntries(
  Object.entries(CONTACT_TONE).map(([key, tone]) => [key, { tone }]),
);

export const CONTACT_STAGES = ["lead", "qualified", "customer", "churned"];
export const DEAL_STAGES = ["new", "contacted", "proposal", "won", "lost"];

export function monthMatrix(year: number, month: number): Date[] {
  const first = new Date(year, month, 1);
  const start = new Date(first);
  start.setDate(1 - ((first.getDay() + 6) % 7)); // Monday-first
  const cells: Date[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    cells.push(d);
  }
  return cells;
}

export function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  );
}
