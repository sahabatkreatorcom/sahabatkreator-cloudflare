import React, { useState } from "react";
import { api, ApiError } from "../api";
import { Icon, useToast } from "../ui";
import { useI18n } from "../lib/i18n";
import LanguageSwitch from "../components/LanguageSwitch";
import type { Branding } from "../App";

export default function Login({ branding, onDone }: { branding: Branding; onDone: () => void }) {
  const { t } = useI18n();
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [workspace, setWorkspace] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "login") {
        await api("/api/auth/login", { body: { email, password } });
      } else {
        await api("/api/auth/signup", { body: { email, password, name, workspaceName: workspace } });
      }
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("auth.connectionError"));
    } finally {
      setBusy(false);
    }
  };

  const useDemo = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/login", {
        body: { email: "owner@sahabatkreator.com", password: "sahabat123" },
      });
      toast.push(t("auth.demoToast"), "success");
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("auth.demoFailed"));
    } finally {
      setBusy(false);
    }
  };

  const features = [
    { icon: "sparkles", title: t("auth.f1Title"), desc: t("auth.f1Desc") },
    { icon: "calendar", title: t("auth.f2Title"), desc: t("auth.f2Desc") },
    { icon: "shield", title: t("auth.f3Title"), desc: t("auth.f3Desc") },
  ];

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

          {features.map((f) => (
            <div className="feature-row" key={f.title}>
              <div className="feature-icon">
                <Icon name={f.icon} size={15} />
              </div>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{f.title}</div>
                <div className="small muted">{f.desc}</div>
              </div>
            </div>
          ))}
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

        <form className="login-form" onSubmit={submit}>
          <div>
            <div className="login-title">
              {mode === "login" ? t("auth.welcomeBack") : t("auth.createWorkspace")}
            </div>
            <div className="login-sub">
              {mode === "login"
                ? branding.loginHeadline ?? t("auth.sub")
                : t("auth.trial")}
            </div>
          </div>

          {mode === "signup" && (
            <>
              <div className="field">
                <label>{t("auth.fullName")}</label>
                <input
                  className="input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t("auth.namePlaceholder")}
                  required
                />
              </div>
              <div className="field">
                <label>{t("auth.workspaceName")}</label>
                <input
                  className="input"
                  value={workspace}
                  onChange={(e) => setWorkspace(e.target.value)}
                  placeholder={t("auth.workspacePlaceholder")}
                />
              </div>
            </>
          )}

          <div className="field">
            <label>{t("auth.email")}</label>
            <input
              className="input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t("auth.emailPlaceholder")}
              autoComplete="email"
              required
            />
          </div>

          <div className="field">
            <label>{t("auth.password")}</label>
            <input
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t("auth.passwordPlaceholder")}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              required
            />
          </div>

          {error && (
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
              {error}
            </div>
          )}

          <button className="btn btn-primary" type="submit" disabled={busy} style={{ height: 40 }}>
            {busy ? <div className="spinner" /> : <Icon name={mode === "login" ? "logout" : "plus"} size={15} />}
            {mode === "login" ? (busy ? t("auth.signingIn") : t("auth.signIn")) : t("auth.createWorkspaceCta")}
          </button>

          <div className="center small muted">
            {mode === "login" ? (
              <>
                {t("auth.noWorkspace")}{" "}
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMode("signup")}>
                  {t("auth.signUp")}
                </button>
              </>
            ) : (
              <>
                {t("auth.haveAccount")}{" "}
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMode("login")}>
                  {t("auth.signIn")}
                </button>
              </>
            )}
          </div>

          {mode === "login" && (
            <div
              className="card card-pad"
              style={{ background: "var(--bg-elev)", display: "flex", flexDirection: "column", gap: 8 }}
            >
              <div className="row between">
                <div className="tiny muted">{t("auth.demoAccount")}</div>
                <span className="badge gray">{t("auth.demoReady")}</span>
              </div>
              <div className="small dim">
                owner@sahabatkreator.com · <span className="mono">sahabat123</span>
              </div>
              <button type="button" className="btn btn-sm" onClick={useDemo} disabled={busy}>
                <Icon name="bolt" size={13} /> {t("auth.quickDemo")}
              </button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
