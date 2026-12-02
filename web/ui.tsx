import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { initials, platformMeta } from "./lib/format";
import { t } from "./lib/i18n-core";

// ─── Icons ──────────────────────────────────────────────────────────────────

const PATHS: Record<string, string> = {
  dashboard: "M3 3h7v7H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 14h7v7H3z",
  inbox: "M21 12a8 8 0 0 1-8 8H7l-4 3v-7a8 8 0 1 1 18-4z",
  users: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  calendar: "M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z",
  send: "M22 2 11 13M22 2l-7 20-4-9-9-4z",
  share: "M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6M6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6M8.6 13.5l6.8 4M15.4 6.5l-6.8 4",
  sparkles: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z",
  settings: "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16M21 21l-4.3-4.3",
  plus: "M12 5v14M5 12h14",
  close: "M18 6 6 18M6 6l12 12",
  check: "M20 6 9 17l-5-5",
  chevronLeft: "M15 18l-6-6 6-6",
  chevronRight: "M9 18l6-6-6-6",
  chevronDown: "M6 9l6 6 6-6",
  more: "M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2M19 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2M5 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2",
  trash: "M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6",
  refresh: "M23 4v6h-6M1 20v-6h6M3.5 9a9 9 0 0 1 14.9-3.4L23 10M1 14l4.6 4.4A9 9 0 0 0 20.5 15",
  clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 6v6l4 2",
  external: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3",
  copy: "M20 9h-9a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1",
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  image: "M3 3h18v18H3zM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3M21 15l-5-5L5 21",
  video: "M23 7l-7 5 7 5zM1 5h15v14H1z",
  filter: "M22 3H2l8 9.5V19l4 2v-8.5z",
  arrowUp: "M12 19V5M5 12l7-7 7 7",
  arrowDown: "M12 5v14M19 12l-7 7-7-7",
  bolt: "M13 2 3 14h9l-1 8 10-12h-9z",
  link: "M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
  target: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4",
  message: "M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8z",
  bell: "M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0",
  tag: "M20.6 13.4 12 22l-9-9V3h10l7.6 7.6a2 2 0 0 1 0 2.8M7.5 7.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2",
  edit: "M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.5 2.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z",
  play: "M5 3l14 9-14 9z",
  pause: "M6 4h4v16H6zM14 4h4v16h-4z",
  wand: "M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8 19 13M17.8 6.2 19 5M3 21l9-9M12.2 6.2 11 5",
  globe: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z",
  key: "M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.8 7.8 5.5 5.5 0 0 1 7.8-7.8zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4",
  flow: "M5 3h6v6H5zM13 15h6v6h-6zM8 9v4a2 2 0 0 0 2 2h3",
  branch: "M6 3v12M18 9a9 9 0 0 1-9 9M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6M18 6a3 3 0 1 0 0-6 3 3 0 0 0 0 6",
  stop: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M9 9h6v6H9z",
  save: "M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2M17 21v-8H7v8M7 3v5h8",
  zoomIn: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16M21 21l-4.3-4.3M11 8v6M8 11h6",
  zoomOut: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16M21 21l-4.3-4.3M8 11h6",
  globe2: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M2 12h20",
  chart: "M3 3v18h18M7 15l4-5 3 3 5-7",
  // Single-path versions of the usual eye/eye-off pair, so they fit the
  // one-`d`-per-icon registry above.
  eye: "M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6",
  eyeOff:
    "M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19M14.12 14.12a3 3 0 1 1-4.24-4.24M1 1l22 22",
};

export function Icon({
  name,
  size = 17,
  strokeWidth = 1.8,
  style,
}: {
  name: keyof typeof PATHS | string;
  size?: number;
  strokeWidth?: number;
  style?: React.CSSProperties;
}) {
  const d = PATHS[name] ?? PATHS.dashboard;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flexShrink: 0, ...style }}
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

// ─── Primitives ─────────────────────────────────────────────────────────────

export function Avatar({
  name,
  src,
  size = "md",
}: {
  name?: string | null;
  src?: string | null;
  size?: "sm" | "md" | "lg";
}) {
  return (
    <div className={`avatar ${size === "md" ? "" : size}`}>
      {src ? <img src={src} alt={name ?? ""} /> : initials(name)}
    </div>
  );
}

export function Badge({
  children,
  tone = "gray",
  dot,
}: {
  children: React.ReactNode;
  tone?: string;
  dot?: boolean;
}) {
  return (
    <span className={`badge ${tone}`}>
      {dot && <span className="dot" />}
      {children}
    </span>
  );
}

// Vector glyphs keep platform marks crisp at every size. `currentColor` is
// always white here; the brand colour comes from `platformMeta().color`.
const PLATFORM_GLYPHS: Record<string, React.ReactNode> = {
  instagram: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="17.4" cy="6.6" r="1.25" fill="currentColor" />
    </>
  ),
  instagram_standalone: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="17.4" cy="6.6" r="1.25" fill="currentColor" />
    </>
  ),
  facebook: (
    <path d="M22 12a10 10 0 1 0-11.56 9.88v-6.99H7.9V12h2.54V9.8c0-2.5 1.49-3.89 3.77-3.89 1.09 0 2.24.2 2.24.2v2.46h-1.26c-1.24 0-1.63.77-1.63 1.56V12h2.78l-.44 2.89h-2.34v6.99A10 10 0 0 0 22 12z" fill="currentColor" />
  ),
  threads: (
    <>
      <circle cx="12" cy="12" r="8.4" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M15.8 12a3.8 3.8 0 1 0-3.8 3.8c1.7 0 3.1-1.1 3.1-2.6 0-1.3-.9-2.2-2.1-2.2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </>
  ),
  whatsapp: (
    <path d="M12.04 2a10 10 0 0 0-8.6 15.1L2 22l4.99-1.31A10 10 0 1 0 12.04 2zm0 18.2c-1.6 0-3.1-.43-4.39-1.18l-.31-.19-2.96.78.79-2.89-.2-.3A8.2 8.2 0 1 1 12.04 20.2zm-1.66-4.49c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15s-.77.97-.94 1.17c-.17.2-.35.22-.65.07-.3-.15-1.26-.47-2.4-1.49-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37s-1.04 1.02-1.04 2.48 1.07 2.88 1.22 3.08c.15.2 2.1 3.2 5.08 4.49.71.31 1.26.49 1.69.63.71.22 1.36.19 1.87.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.41-.07-.12-.27-.2-.57-.35z" fill="currentColor" fillRule="evenodd" />
  ),
  x: (
    <path d="M18.9 2H22l-6.77 7.74L23.2 22h-6.25l-4.9-6.4L5.83 22H2.7l7.24-8.28L2 2h6.4l4.43 5.86L18.9 2zm-1.1 18h1.73L7.38 3.89H5.52L17.8 20z" fill="currentColor" fillRule="evenodd" />
  ),
  tiktok: (
    <path d="M14 3c.4 2.1 1.8 3.6 4 3.8v2.7c-1.6 0-3-.5-4.2-1.3v6.2a5.7 5.7 0 1 1-5.7-5.7c.3 0 .6 0 .9.1v2.9a2.8 2.8 0 1 0 1.9 2.7V3H14z" fill="currentColor" fillRule="evenodd" />
  ),
  linkedin: (
    <path d="M6.5 8.5h3V21h-3zM8 3a1.8 1.8 0 1 1 0 3.6A1.8 1.8 0 0 1 8 3zM12 8.5h2.9v1.7h.1c.5-.9 1.7-1.9 3.5-1.9 3.7 0 4.4 2.4 4.4 5.5V21h-3v-5.7c0-1.4 0-3.2-2-3.2s-2.3 1.5-2.3 3.1V21h-3z" fill="currentColor" />
  ),
  linkedin_org: (
    <path d="M6.5 8.5h3V21h-3zM8 3a1.8 1.8 0 1 1 0 3.6A1.8 1.8 0 0 1 8 3zM12 8.5h2.9v1.7h.1c.5-.9 1.7-1.9 3.5-1.9 3.7 0 4.4 2.4 4.4 5.5V21h-3v-5.7c0-1.4 0-3.2-2-3.2s-2.3 1.5-2.3 3.1V21h-3z" fill="currentColor" />
  ),
  youtube: (
    <>
      <rect x="2" y="5" width="20" height="14" rx="4" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M10 9l5.2 3-5.2 3z" fill="currentColor" />
    </>
  ),
  pinterest: (
    <path d="M12 2a10 10 0 0 0-3.64 19.31c-.09-.79-.17-2 .03-2.87.18-.77 1.17-4.96 1.17-4.96s-.3-.6-.3-1.48c0-1.39.81-2.43 1.81-2.43.86 0 1.27.64 1.27 1.41 0 .86-.55 2.14-.83 3.33-.24 1 .5 1.81 1.48 1.81 1.78 0 3.14-1.88 3.14-4.59 0-2.4-1.73-4.08-4.2-4.08-2.86 0-4.54 2.15-4.54 4.37 0 .86.33 1.79.75 2.29.08.1.09.19.07.29-.08.32-.25 1-.29 1.14-.05.18-.15.22-.35.13-1.31-.61-2.13-2.53-2.13-4.07 0-3.31 2.41-6.35 6.94-6.35 3.64 0 6.47 2.6 6.47 6.07 0 3.63-2.29 6.55-5.46 6.55-1.07 0-2.07-.56-2.42-1.22l-.66 2.51c-.24.92-.89 2.07-1.32 2.84A10 10 0 1 0 12 2z" fill="currentColor" fillRule="evenodd" />
  ),
  bluesky: (
    <path d="M12 10.5C10.6 8 8 4 5.6 3 3.5 2.1 2 2.8 2 5c0 2 1.2 5.6 2 6.6.7.9 1.7 1.2 2.7.9-3 .5-3.8 2.2-2 3.8 2.9 2.7 4.5-.7 5-2.2.1-.2.2-.4.3-.6.1.3.4.8.8 1.3 1.5 2 3.8 2.7 5 .5 1.3-2.1.2-3.8-1.8-4.1 1.1.1 2.1-.4 2.8-1.3.8-1 2-4.6 2-6.6 0-2.2-1.5-2.9-3.6-2-2.4 1-5 5-6.4 7.5z" fill="currentColor" fillRule="evenodd" />
  ),
  google_business: (
    <path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z" fill="currentColor" fillRule="evenodd" />
  ),
  telegram: (
    <path d="M21.8 3.2 2.4 10.7c-.9.4-.85 1.7.1 2l4.8 1.5 1.9 5.9c.3.9 1.5 1 2 .2l2.6-3.8 4.8 3.5c.7.5 1.7.1 1.8-.7l2.8-15c.1-.9-.8-1.6-1.6-1.2zM8.6 13.7l9.3-6.1-7.1 8.2.1 2.6-1.3-1.3-.9 1.3z" fill="currentColor" fillRule="evenodd" />
  ),
  reddit: (
    <path d="M12 2C9.8 2 8 3.8 8 6.2c0 .3 0 .6.1.9C5.2 8 3 10.4 3 13.4c0 3.9 4 6.6 9 6.6s9-2.7 9-6.6c0-3-2.2-5.4-5.1-6.3.1-.3.1-.6.1-.9C16 3.8 14.2 2 12 2zM7.3 13.7a1.4 1.4 0 1 1 0-2.8 1.4 1.4 0 0 1 0 2.8zm9.4 0a1.4 1.4 0 1 1 0-2.8 1.4 1.4 0 0 1 0 2.8zM12 17.5c-1.9 0-3.4-.8-3.7-1.9h7.4c-.3 1.1-1.8 1.9-3.7 1.9z" fill="currentColor" fillRule="evenodd" />
  ),
  manual: (
    <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  ),
};

export function PlatformIcon({ platform, size = 30 }: { platform: string; size?: number }) {
  const meta = platformMeta(platform);
  const glyph = PLATFORM_GLYPHS[platform] ?? (
    <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="2" />
  );
  return (
    <div
      className="platform-icon"
      style={{ width: size, height: size, background: meta.color, borderRadius: size * 0.3 }}
      title={meta.label}
      aria-label={meta.label}
    >
      <svg
        width={size * 0.62}
        height={size * 0.62}
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
      >
        {glyph}
      </svg>
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      className={`toggle ${checked ? "on" : ""}`}
      onClick={() => onChange(!checked)}
      aria-pressed={checked}
      aria-label={label}
    />
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="field">
      <label>{label}</label>
      {children}
      {hint && <span className="tiny muted">{hint}</span>}
    </div>
  );
}

export function EmptyState({
  icon = "inbox",
  title,
  description,
  action,
}: {
  icon?: string;
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="empty">
      <Icon name={icon} size={30} />
      <div className="strong" style={{ color: "var(--text-dim)" }}>
        {title}
      </div>
      {description && <div className="small" style={{ maxWidth: 340 }}>{description}</div>}
      {action}
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="row" style={{ padding: 20, justifyContent: "center", color: "var(--muted)" }}>
      <div className="spinner" />
      {label && <span className="small">{label}</span>}
    </div>
  );
}

// ─── Modal ──────────────────────────────────────────────────────────────────

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="overlay" onClick={onClose}>
      <div className={`modal ${wide ? "wide" : ""}`} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h3 style={{ fontSize: 15.5 }}>{title}</h3>
            {description && <div className="small muted" style={{ marginTop: 3 }}>{description}</div>}
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Tutup">
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

// ─── Toasts ─────────────────────────────────────────────────────────────────

type Toast = { id: number; message: string; tone: "success" | "error" | "info" };
const ToastCtx = createContext<{ push: (message: string, tone?: Toast["tone"]) => void }>({
  push: () => {},
});

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const push = useCallback((message: string, tone: Toast["tone"] = "info") => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, message, tone }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4200);
  }, []);

  const value = useMemo(() => ({ push }), [push]);

  return (
    <ToastCtx.Provider value={value}>
      {children}
      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone}`}>
            {t.message}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);

// ─── Charts (hand-rolled SVG, no chart dependency) ──────────────────────────

export function AreaChart({
  series,
  height = 160,
}: {
  series: Array<{ day: string; inbound: number; outbound: number }>;
  height?: number;
}) {
  if (!series.length) return <div className="empty small">{t("common.empty")}</div>;

  const width = 720;
  const pad = 6;
  const max = Math.max(4, ...series.flatMap((s) => [s.inbound, s.outbound]));
  const stepX = (width - pad * 2) / Math.max(1, series.length - 1);

  const path = (key: "inbound" | "outbound") => {
    const points = series.map((s, i) => {
      const x = pad + i * stepX;
      const y = height - pad - (s[key] / max) * (height - pad * 2);
      return [x, y] as const;
    });
    return points
      .map(([x, y], i) => (i === 0 ? `M${x},${y}` : `L${x},${y}`))
      .join(" ");
  };

  const areaPath = `${path("inbound")} L${pad + (series.length - 1) * stepX},${height - pad} L${pad},${height - pad} Z`;

  return (
    <svg viewBox={`0 0 ${width} ${height}`} style={{ width: "100%", height, display: "block" }} preserveAspectRatio="none">
      <defs>
        <linearGradient id="areaFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.34" />
          <stop offset="100%" stopColor="var(--primary)" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0.25, 0.5, 0.75].map((f) => (
        <line
          key={f}
          x1={pad}
          x2={width - pad}
          y1={pad + f * (height - pad * 2)}
          y2={pad + f * (height - pad * 2)}
          stroke="rgba(255,255,255,0.055)"
          strokeWidth="1"
        />
      ))}
      <path d={areaPath} fill="url(#areaFill)" />
      <path d={path("inbound")} fill="none" stroke="var(--primary)" strokeWidth="2.2" strokeLinecap="round" />
      <path
        d={path("outbound")}
        fill="none"
        stroke="var(--accent)"
        strokeWidth="1.8"
        strokeDasharray="4 3"
        strokeLinecap="round"
        opacity="0.85"
      />
    </svg>
  );
}

export function Donut({
  data,
  size = 132,
}: {
  data: Array<{ label: string; value: number; color: string }>;
  size?: number;
}) {
  const total = data.reduce((n, d) => n + d.value, 0) || 1;
  const radius = size / 2 - 10;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="12" />
      {data.map((d, i) => {
        const length = (d.value / total) * circumference;
        const el = (
          <circle
            key={i}
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={d.color}
            strokeWidth="12"
            strokeDasharray={`${length} ${circumference - length}`}
            strokeDashoffset={-offset}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
            strokeLinecap="butt"
          />
        );
        offset += length;
        return el;
      })}
    </svg>
  );
}
