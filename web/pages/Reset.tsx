import React, { useMemo, useState } from "react";
import { api, ApiError } from "../api";
import { Icon } from "../ui";
import { useI18n } from "../lib/i18n";
import PasswordInput from "../components/PasswordInput";
import AuthCard, { FormError, FormNotice } from "../components/AuthCard";
import type { Branding } from "../App";

/**
 * Password reset screen — the destination of the emailed link.
 *
 * The token comes from `?token=` and is never stored: it is read once on mount
 * and posted straight back. If it is missing, the screen explains why rather
 * than rendering a form that would certainly fail.
 */
export default function Reset({
  branding,
  onBack,
}: {
  branding: Branding;
  onBack: () => void;
}) {
  const { t } = useI18n();
  const token = useMemo(
    () => new URLSearchParams(window.location.search).get("token") ?? "",
    [],
  );

  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (password.length < 8) {
      setError(t("auth.weakPassword", { n: 8 }));
      return;
    }
    if (password !== confirm) {
      setError(t("auth.passwordMismatch"));
      return;
    }

    setBusy(true);
    try {
      await api("/api/auth/reset", { body: { token, password } });
      setDone(true);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.code === "invalid_token" ? t("auth.resetInvalid") : err.message);
      } else {
        setError(t("auth.connectionError"));
      }
    } finally {
      setBusy(false);
    }
  };

  if (!token) {
    return (
      <AuthCard branding={branding} title={t("auth.resetTitle")}>
        <FormError message={t("auth.resetInvalid")} />
        <button className="btn btn-primary" type="button" onClick={onBack} style={{ height: 40 }}>
          <Icon name="logout" size={15} />
          {t("auth.backToLogin")}
        </button>
      </AuthCard>
    );
  }

  return (
    <AuthCard branding={branding} title={t("auth.resetTitle")} subtitle={t("auth.resetSub")}>
      {done ? (
        <>
          <FormNotice message={t("auth.resetDone")} />
          <button className="btn btn-primary" type="button" onClick={onBack} style={{ height: 40 }}>
            <Icon name="logout" size={15} />
            {t("auth.backToLogin")}
          </button>
        </>
      ) : (
        <form onSubmit={submit} className="col" style={{ gap: 14 }}>
          <div className="field">
            <label>{t("auth.newPassword")}</label>
            <PasswordInput
              value={password}
              onChange={setPassword}
              placeholder="••••••••"
              autoComplete="new-password"
              required
            />
          </div>

          <div className="field">
            <label>{t("auth.confirmPassword")}</label>
            <PasswordInput
              value={confirm}
              onChange={setConfirm}
              placeholder="••••••••"
              autoComplete="new-password"
              required
            />
          </div>

          <FormError message={error} />

          <button className="btn btn-primary" type="submit" disabled={busy} style={{ height: 40 }}>
            {busy ? <div className="spinner" /> : <Icon name="shield" size={15} />}
            {busy ? t("auth.saving") : t("auth.resetCta")}
          </button>
        </form>
      )}
    </AuthCard>
  );
}
