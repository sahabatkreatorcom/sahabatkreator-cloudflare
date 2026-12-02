import React, { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { Badge, Icon, Spinner, Toggle, useToast } from "../ui";
import { useI18n } from "../lib/i18n";
import PasswordInput from "../components/PasswordInput";

/**
 * Integrations panel in the operator console.
 *
 * Two things are deliberate here:
 *   * The saved secret is never sent back to the browser. The field starts empty
 *     with a "stored" hint, and leaving it empty keeps the current value — so
 *     editing the from-address cannot accidentally wipe the API key.
 *   * "Send test" hits the saved configuration, not the unsaved form. Testing
 *     what is actually stored is the only test that means anything.
 */

interface EmailIntegration {
  id: "email";
  enabled: boolean;
  configured: boolean;
  fromAddress: string;
  fromName: string;
  replyTo: string;
  apiKeyMasked: string | null;
  hasApiKey: boolean;
  updatedAt: string | null;
}

interface TelegramIntegration {
  id: "telegram";
  enabled: boolean;
  configured: boolean;
  chatId: string;
  botTokenMasked: string | null;
  hasBotToken: boolean;
  updatedAt: string | null;
}

interface Status {
  email: EmailIntegration;
  telegram: TelegramIntegration;
  encryptionAvailable: boolean;
}

export default function AdminIntegrations() {
  const { t } = useI18n();
  const toast = useToast();

  const [status, setStatus] = useState<Status | null>(null);
  const [loading, setLoading] = useState(true);

  const [emailForm, setEmailForm] = useState({
    enabled: false,
    fromAddress: "",
    fromName: "",
    replyTo: "",
    apiKey: "",
  });
  const [tgForm, setTgForm] = useState({ enabled: false, chatId: "", botToken: "" });

  const [emailSaving, setEmailSaving] = useState(false);
  const [tgSaving, setTgSaving] = useState(false);
  const [emailTesting, setEmailTesting] = useState(false);
  const [tgTesting, setTgTesting] = useState(false);

  const [emailResult, setEmailResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [tgResult, setTgResult] = useState<{ ok: boolean; text: string } | null>(null);

  const hydrate = useCallback((data: Status) => {
    setStatus(data);
    setEmailForm({
      enabled: data.email.enabled,
      fromAddress: data.email.fromAddress,
      fromName: data.email.fromName,
      replyTo: data.email.replyTo,
      apiKey: "",
    });
    setTgForm({
      enabled: data.telegram.enabled,
      chatId: data.telegram.chatId,
      botToken: "",
    });
  }, []);

  useEffect(() => {
    (async () => {
      try {
        hydrate(await api<Status>("/api/admin/integrations"));
      } catch {
        toast.push(t("admin.loadFailed"), "error");
      } finally {
        setLoading(false);
      }
    })();
  }, [hydrate, t, toast]);

  const save = async (id: "email" | "telegram") => {
    const isEmail = id === "email";
    const setSaving = isEmail ? setEmailSaving : setTgSaving;
    setSaving(true);

    const body = isEmail
      ? {
          enabled: emailForm.enabled,
          config: {
            fromAddress: emailForm.fromAddress,
            fromName: emailForm.fromName,
            replyTo: emailForm.replyTo,
          },
          // Omitted when blank — the server keeps whatever is stored.
          ...(emailForm.apiKey ? { secret: { apiKey: emailForm.apiKey } } : {}),
        }
      : {
          enabled: tgForm.enabled,
          config: { chatId: tgForm.chatId },
          ...(tgForm.botToken ? { secret: { botToken: tgForm.botToken } } : {}),
        };

    try {
      const res = await api<{ integration: EmailIntegration | TelegramIntegration }>(
        `/api/admin/integrations/${id}`,
        { method: "PUT", body },
      );
      const current = await api<Status>("/api/admin/integrations");
      hydrate(current);
      toast.push(t("admin.intSaved"), "success");
      return res;
    } catch (err) {
      const message = err instanceof ApiError ? err.message : t("admin.saveFailed");
      toast.push(message, "error");
      return null;
    } finally {
      setSaving(false);
    }
  };

  const test = async (id: "email" | "telegram") => {
    const isEmail = id === "email";
    const setTesting = isEmail ? setEmailTesting : setTgTesting;
    const setResult = isEmail ? setEmailResult : setTgResult;
    setTesting(true);
    setResult(null);

    try {
      const res = await api<{ ok: boolean; to?: string }>(`/api/admin/integrations/${id}/test`, {
        method: "POST",
        body: isEmail ? { to: emailForm.fromAddress } : {},
      });
      setResult({
        ok: true,
        text: isEmail && res.to ? `${t("admin.intTestOk")} (${res.to})` : t("admin.intTestOk"),
      });
    } catch (err) {
      const message = err instanceof ApiError ? err.message : t("admin.intTestFailed");
      setResult({ ok: false, text: message });
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <div className="card" style={{ marginTop: 12, padding: 20 }}>
        <Spinner />
      </div>
    );
  }

  return (
    <div className="card" style={{ marginTop: 12 }}>
      <div style={{ padding: "14px 16px 0" }}>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <Icon name="bolt" size={15} />
          <div className="strong">{t("admin.intTitle")}</div>
          <div className="spacer" />
          {status && (
            <Badge tone={status.email.configured ? "green" : "gray"}>
              {status.email.configured ? t("admin.intConfigured") : t("admin.intNotConfigured")}
            </Badge>
          )}
        </div>
        <div className="small muted" style={{ marginTop: 4 }}>
          {t("admin.intSubtitle")}
        </div>
        {status && !status.encryptionAvailable && (
          <div
            className="small"
            style={{
              marginTop: 10,
              color: "var(--red)",
              background: "color-mix(in srgb, var(--red) 10%, transparent)",
              border: "1px solid color-mix(in srgb, var(--red) 25%, transparent)",
              padding: "8px 11px",
              borderRadius: 8,
            }}
          >
            {t("admin.intNoEncryption")}
          </div>
        )}
      </div>

      <div className="row" style={{ gap: 12, padding: 16, alignItems: "flex-start", flexWrap: "wrap" }}>
        {/* ── Email ─────────────────────────────────────────────────────── */}
        <div className="col" style={{ gap: 10, flex: "1 1 320px", minWidth: 280 }}>
          <div className="row" style={{ gap: 8 }}>
            <div className="strong" style={{ fontSize: 13 }}>
              {t("admin.intEmailTitle")}
            </div>
            <div className="spacer" />
            <Toggle
              checked={emailForm.enabled}
              onChange={(next) => setEmailForm({ ...emailForm, enabled: next })}
            />
          </div>
          <div className="tiny muted">{t("admin.intEmailDesc")}</div>

          <label className="col" style={{ gap: 5 }}>
            <span className="tiny muted">{t("admin.intFromAddress")}</span>
            <input
              className="input"
              value={emailForm.fromAddress}
              onChange={(e) => setEmailForm({ ...emailForm, fromAddress: e.target.value })}
              placeholder="no-reply@sahabatkreator.my.id"
              autoComplete="off"
            />
          </label>

          <label className="col" style={{ gap: 5 }}>
            <span className="tiny muted">{t("admin.intFromName")}</span>
            <input
              className="input"
              value={emailForm.fromName}
              onChange={(e) => setEmailForm({ ...emailForm, fromName: e.target.value })}
              placeholder="SahabatKreator"
              autoComplete="off"
            />
          </label>

          <label className="col" style={{ gap: 5 }}>
            <span className="tiny muted">{t("admin.intReplyTo")}</span>
            <input
              className="input"
              value={emailForm.replyTo}
              onChange={(e) => setEmailForm({ ...emailForm, replyTo: e.target.value })}
              placeholder="support@sahabatkreator.my.id"
              autoComplete="off"
            />
          </label>

          <label className="col" style={{ gap: 5 }}>
            <span className="tiny muted">{t("admin.intApiKey")}</span>
            <PasswordInput
              value={emailForm.apiKey}
              onChange={(value) => setEmailForm({ ...emailForm, apiKey: value })}
              placeholder={status?.email.apiKeyMasked ?? "re_…"}
              autoComplete="off"
            />
            <span className="tiny muted">
              {status?.email.hasApiKey ? t("admin.intSecretSaved") : t("admin.intApiKeyHint")}
            </span>
          </label>

          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <button className="btn btn-primary btn-sm" onClick={() => save("email")} disabled={emailSaving}>
              {emailSaving ? <Spinner /> : t("admin.intSave")}
            </button>
            <button className="btn btn-sm" onClick={() => test("email")} disabled={emailTesting}>
              {emailTesting ? <Spinner /> : t("admin.intTest")}
            </button>
            {emailResult && <Badge tone={emailResult.ok ? "green" : "red"}>{emailResult.text}</Badge>}
          </div>
        </div>

        {/* ── Telegram ──────────────────────────────────────────────────── */}
        <div className="col" style={{ gap: 10, flex: "1 1 320px", minWidth: 280 }}>
          <div className="row" style={{ gap: 8 }}>
            <div className="strong" style={{ fontSize: 13 }}>
              {t("admin.intTelegramTitle")}
            </div>
            <div className="spacer" />
            <Toggle
              checked={tgForm.enabled}
              onChange={(next) => setTgForm({ ...tgForm, enabled: next })}
            />
          </div>
          <div className="tiny muted">{t("admin.intTelegramDesc")}</div>

          <label className="col" style={{ gap: 5 }}>
            <span className="tiny muted">{t("admin.intChatId")}</span>
            <input
              className="input"
              value={tgForm.chatId}
              onChange={(e) => setTgForm({ ...tgForm, chatId: e.target.value })}
              placeholder="-1001234567890"
              autoComplete="off"
            />
            <span className="tiny muted">{t("admin.intChatIdHint")}</span>
          </label>

          <label className="col" style={{ gap: 5 }}>
            <span className="tiny muted">{t("admin.intBotToken")}</span>
            <PasswordInput
              value={tgForm.botToken}
              onChange={(value) => setTgForm({ ...tgForm, botToken: value })}
              placeholder={status?.telegram.botTokenMasked ?? "123456:ABC…"}
              autoComplete="off"
            />
            <span className="tiny muted">
              {status?.telegram.hasBotToken ? t("admin.intSecretSaved") : t("admin.intBotTokenHint")}
            </span>
          </label>

          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <button className="btn btn-primary btn-sm" onClick={() => save("telegram")} disabled={tgSaving}>
              {tgSaving ? <Spinner /> : t("admin.intSave")}
            </button>
            <button className="btn btn-sm" onClick={() => test("telegram")} disabled={tgTesting}>
              {tgTesting ? <Spinner /> : t("admin.intTest")}
            </button>
            {tgResult && <Badge tone={tgResult.ok ? "green" : "red"}>{tgResult.text}</Badge>}
          </div>
        </div>
      </div>
    </div>
  );
}
