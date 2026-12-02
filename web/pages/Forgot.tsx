import React, { useState } from "react";
import { api, ApiError } from "../api";
import { Icon } from "../ui";
import { useI18n } from "../lib/i18n";
import AuthCard, { FormError, FormNotice } from "../components/AuthCard";
import type { Branding } from "../App";

/**
 * "Forgot password" screen.
 *
 * The success state is deliberately identical whether or not the address is
 * registered — the server answers the same way for the same reason, and a
 * differing UI here would undo that.
 */
export default function Forgot({
  branding,
  onBack,
}: {
  branding: Branding;
  onBack: () => void;
}) {
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/forgot", { body: { email } });
      setSent(true);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.code === "email_not_configured" ? t("auth.forgotNotConfigured") : err.message);
      } else {
        setError(t("auth.connectionError"));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard branding={branding} title={t("auth.forgotTitle")} subtitle={t("auth.forgotSub")}>
      {sent ? (
        <>
          <FormNotice message={t("auth.forgotSent")} />
          <button className="btn btn-primary" type="button" onClick={onBack} style={{ height: 40 }}>
            <Icon name="logout" size={15} />
            {t("auth.backToLogin")}
          </button>
        </>
      ) : (
        <form onSubmit={submit} className="col" style={{ gap: 14 }}>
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
              autoFocus
            />
          </div>

          <FormError message={error} />

          <button className="btn btn-primary" type="submit" disabled={busy} style={{ height: 40 }}>
            {busy ? <div className="spinner" /> : <Icon name="send" size={15} />}
            {busy ? t("auth.sending") : t("auth.forgotCta")}
          </button>

          <div className="center small muted">
            <button type="button" className="btn btn-ghost btn-sm" onClick={onBack}>
              {t("auth.backToLogin")}
            </button>
          </div>
        </form>
      )}
    </AuthCard>
  );
}
