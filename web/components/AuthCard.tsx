import React from "react";
import { Icon } from "../ui";
import { useI18n } from "../lib/i18n";
import LanguageSwitch from "./LanguageSwitch";
import type { Branding } from "../App";

/**
 * Shared two-column shell for the public auth screens (sign in, forgot, reset).
 *
 * Extracted so the password-reset pages look like they belong to the same
 * product without copying the login layout three times — and so a branding
 * change lands in one place.
 */
export default function AuthCard({
  branding,
  title,
  subtitle,
  children,
  footer,
}: {
  branding: Branding;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const { t } = useI18n();

  return (
    <div className="login-page">
      <div className="login-art">
        <div className="row" style={{ gap: 10, position: "relative", zIndex: 1 }}>
          <div className="brand-mark" style={{ width: 38, height: 38 }}>
            {branding.logoUrl ? <img src={branding.logoUrl} alt="" /> : (branding.appName ?? "S")[0]}
          </div>
          <div>
            <div style={{ fontWeight: 650 }}>{branding.appName}</div>
            <div className="tiny muted">{t("auth.tagline")}</div>
          </div>
        </div>

        <div style={{ position: "relative", zIndex: 1, maxWidth: 460 }}>
          <h2 style={{ fontSize: 32, lineHeight: 1.2, letterSpacing: "-0.03em" }}>
            {t("auth.heroLine1")}
            <br />
            {t("auth.heroLine2")}
            <br />
            {t("auth.heroLine3")}
          </h2>
          <p className="dim" style={{ marginTop: 14, fontSize: 14 }}>
            {t("auth.heroBody")}
          </p>

          <div className="feature-row">
            <div className="feature-icon">
              <Icon name="shield" size={15} />
            </div>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>{t("auth.f3Title")}</div>
              <div className="small muted">{t("auth.f3Desc")}</div>
            </div>
          </div>
        </div>

        <div className="tiny muted" style={{ position: "relative", zIndex: 1 }}>
          © {new Date().getFullYear()} {branding.name ?? branding.appName}
          {!branding.hideBranding && ` · ${t("auth.poweredBy")}`}
        </div>
      </div>

      <div className="login-form-wrap">
        <div className="login-lang">
          <LanguageSwitch />
        </div>

        <div className="login-form">
          <div>
            <div className="login-title">{title}</div>
            {subtitle && <div className="login-sub">{subtitle}</div>}
          </div>

          {children}

          {footer}
        </div>
      </div>
    </div>
  );
}

/** Inline error strip — same treatment the login form uses. */
export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div
      className="small"
      style={{
        color: "var(--red)",
        background: "color-mix(in srgb, var(--red) 10%, transparent)",
        border: "1px solid color-mix(in srgb, var(--red) 25%, transparent)",
        padding: "8px 11px",
        borderRadius: 8,
      }}
    >
      {message}
    </div>
  );
}

/** Inline success strip. */
export function FormNotice({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div
      className="small"
      style={{
        color: "var(--green, #16a34a)",
        background: "color-mix(in srgb, var(--green, #16a34a) 10%, transparent)",
        border: "1px solid color-mix(in srgb, var(--green, #16a34a) 25%, transparent)",
        padding: "8px 11px",
        borderRadius: 8,
      }}
    >
      {message}
    </div>
  );
}
