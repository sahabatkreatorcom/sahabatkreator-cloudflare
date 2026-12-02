import React, { useCallback, useEffect, useState } from "react";
import { api, apiDelete, apiPatch, apiPost } from "../api";
import { useApp } from "../App";
import { Avatar, Badge, Field, Icon, Modal, Spinner, Toggle, useToast } from "../ui";
import { formatDateTime } from "../lib/format";
import { useI18n } from "../lib/i18n";
import LanguageSwitch from "../components/LanguageSwitch";
import PasswordInput from "../components/PasswordInput";

export default function Settings() {
  const { t } = useI18n();
  const toast = useToast();
  const { me, refreshMe } = useApp();
  const [data, setData] = useState<any>(null);
  const [form, setForm] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<"brand" | "team" | "api" | "plan" | "security">("brand");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invite, setInvite] = useState({ email: "", role: "agent" });
  const [inviteResult, setInviteResult] = useState<string | null>(null);
  const [keyName, setKeyName] = useState("");
  const [newKey, setNewKey] = useState<string | null>(null);
  const [pw, setPw] = useState({ current: "", next: "", confirm: "" });
  const [pwSaving, setPwSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api<any>("/api/settings");
      setData(res);
      setForm({
        name: res.tenant.name,
        domain: res.tenant.domain ?? "",
        logoUrl: res.tenant.logoUrl ?? "",
        primaryColor: res.tenant.primaryColor,
        accentColor: res.tenant.accentColor,
        loginHeadline: res.tenant.loginHeadline ?? "",
        supportEmail: res.tenant.supportEmail ?? "",
        emailFromName: res.tenant.emailFromName ?? "",
        hideBranding: res.tenant.hideBranding,
        timezone: res.tenant.timezone,
      });
    } catch (err: any) {
      toast.push(err.message, "error");
    }
  }, [toast]);

  useEffect(() => {
    load();
  }, [load]);

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pw.next.length < 8) {
      toast.push(t("settings.passwordTooShort"), "error");
      return;
    }
    if (pw.next !== pw.confirm) {
      toast.push(t("settings.passwordMismatch"), "error");
      return;
    }
    if (pw.next === pw.current) {
      toast.push(t("settings.passwordSame"), "error");
      return;
    }
    setPwSaving(true);
    try {
      await apiPost("/api/settings/password", { currentPassword: pw.current, newPassword: pw.next });
      // The server drops every other session; this tab stays signed in.
      setPw({ current: "", next: "", confirm: "" });
      toast.push(t("settings.passwordUpdated"), "success");
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setPwSaving(false);
    }
  };

  const saveBrand = async () => {
    setSaving(true);
    try {
      await apiPatch("/api/settings", form);
      toast.push(t("settings.brandingSaved"), "success");
      await refreshMe();
      const brand = await api<any>("/api/auth/branding");
      document.documentElement.style.setProperty("--tenant-primary", brand.primaryColor);
      document.documentElement.style.setProperty("--tenant-accent", brand.accentColor);
      load();
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const sendInvite = async () => {
    try {
      const res = await api<{ inviteUrl: string }>("/api/settings/invites", { body: invite });
      setInviteResult(res.inviteUrl);
      setInvite({ email: "", role: "agent" });
      load();
    } catch (err: any) {
      toast.push(err.message, "error");
    }
  };

  const changeRole = async (id: string, role: string) => {
    await apiPatch(`/api/settings/members/${id}`, { role });
    toast.push(t("settings.roleUpdated"), "success");
    load();
  };

  const removeMember = async (id: string) => {
    if (!confirm(t("settings.removeMemberConfirm"))) return;
    await apiDelete(`/api/settings/members/${id}`);
    toast.push(t("settings.memberRemoved"), "success");
    load();
  };

  const createKey = async () => {
    try {
      const res = await api<{ key: string }>("/api/settings/api-keys", {
        name: keyName || t("settings.defaultKeyName"),
        scopes: ["read", "write"],
      } as any);
      setNewKey(res.key);
      setKeyName("");
      load();
    } catch (err: any) {
      toast.push(err.message, "error");
    }
  };

  if (!data || !form) return <Spinner label={t("settings.loading")} />;

  const canManage = me.role === "owner" || me.role === "admin";

  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <div className="segmented">
          {[
            { k: "brand", l: t("settings.tab.brand") },
            { k: "team", l: t("settings.tab.team") },
            { k: "api", l: "API" },
            { k: "plan", l: t("settings.tab.plan") },
            { k: "security", l: t("settings.tab.security") },
          ].map((item) => (
            <button key={item.k} className={tab === item.k ? "active" : ""} onClick={() => setTab(item.k as any)}>
              {item.l}
            </button>
          ))}
        </div>
        <div className="spacer" />
        <Badge tone={data.tenant.status === "active" ? "green" : "amber"} dot>
          {data.tenant.status}
        </Badge>
        <Badge tone="purple">{data.tenant.plan}</Badge>
      </div>

      {tab === "brand" && (
        <div className="grid" style={{ gridTemplateColumns: "1.3fr 1fr" }}>
          <div className="card card-pad col" style={{ gap: 14 }}>
            <div>
              <div className="card-title" style={{ marginBottom: 3 }}>
                {t("settings.brandTitle")}
              </div>
              <div className="tiny muted">{t("settings.brandSub")}</div>
            </div>

            <div className="grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
              <Field label={t("settings.brandName")}>
                <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </Field>
              <Field label={t("settings.customDomain")} hint={t("settings.customDomainHint")}>
                <input
                  className="input"
                  value={form.domain}
                  onChange={(e) => setForm({ ...form, domain: e.target.value })}
                  placeholder="app.brandklien.com"
                />
              </Field>
            </div>

            <Field label={t("settings.logoUrl")}>
              <input
                className="input"
                value={form.logoUrl}
                onChange={(e) => setForm({ ...form, logoUrl: e.target.value })}
                placeholder="https://…/logo.svg"
              />
            </Field>

            <Field label={t("settings.loginHeadline")}>
              <input
                className="input"
                value={form.loginHeadline}
                onChange={(e) => setForm({ ...form, loginHeadline: e.target.value })}
              />
            </Field>

            <div className="grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
              <Field label={t("settings.primaryColor")}>
                <div className="row" style={{ gap: 8 }}>
                  <input
                    type="color"
                    value={form.primaryColor}
                    onChange={(e) => setForm({ ...form, primaryColor: e.target.value })}
                    style={{
                      width: 40,
                      height: 34,
                      borderRadius: 8,
                      border: "1px solid var(--border-strong)",
                      background: "none",
                    }}
                  />
                  <input
                    className="input"
                    value={form.primaryColor}
                    onChange={(e) => setForm({ ...form, primaryColor: e.target.value })}
                  />
                </div>
              </Field>
              <Field label={t("settings.accentColor")}>
                <div className="row" style={{ gap: 8 }}>
                  <input
                    type="color"
                    value={form.accentColor}
                    onChange={(e) => setForm({ ...form, accentColor: e.target.value })}
                    style={{
                      width: 40,
                      height: 34,
                      borderRadius: 8,
                      border: "1px solid var(--border-strong)",
                      background: "none",
                    }}
                  />
                  <input
                    className="input"
                    value={form.accentColor}
                    onChange={(e) => setForm({ ...form, accentColor: e.target.value })}
                  />
                </div>
              </Field>
            </div>

            <div className="grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
              <Field label={t("settings.senderName")}>
                <input
                  className="input"
                  value={form.emailFromName}
                  onChange={(e) => setForm({ ...form, emailFromName: e.target.value })}
                  placeholder={t("settings.senderNamePlaceholder")}
                />
              </Field>
              <Field label={t("settings.supportEmail")}>
                <input
                  className="input"
                  value={form.supportEmail}
                  onChange={(e) => setForm({ ...form, supportEmail: e.target.value })}
                />
              </Field>
            </div>

            <div className="row between">
              <div>
                <div className="small strong">{t("settings.hideBranding")}</div>
                <div className="tiny muted">{t("settings.hideBrandingHint")}</div>
              </div>
              <Toggle checked={form.hideBranding} onChange={(v) => setForm({ ...form, hideBranding: v })} />
            </div>

            <div className="row" style={{ gap: 8 }}>
              <button className="btn btn-primary" onClick={saveBrand} disabled={saving || !canManage}>
                {saving ? <div className="spinner" /> : <Icon name="check" size={14} />} {t("settings.saveChanges")}
              </button>
              {!canManage && <span className="tiny muted">{t("settings.adminOnly")}</span>}
            </div>
          </div>

          <div className="col" style={{ gap: 14 }}>
            <div className="card">
              <div className="card-header">
                <div className="card-title">{t("common.preview")}</div>
              </div>
              <div style={{ padding: 16 }}>
                <div
                  style={{
                    borderRadius: 12,
                    padding: 18,
                    background: `linear-gradient(150deg, ${form.primaryColor}22, transparent 70%), var(--bg-elev)`,
                    border: "1px solid var(--border)",
                  }}
                >
                  <div className="row" style={{ gap: 9, marginBottom: 12 }}>
                    <div
                      className="brand-mark"
                      style={{ background: `linear-gradient(135deg, ${form.primaryColor}, ${form.accentColor})` }}
                    >
                      {form.logoUrl ? <img src={form.logoUrl} alt="" /> : (form.name || "S")[0]}
                    </div>
                    <div>
                      <div className="small strong">{form.name}</div>
                      <div className="tiny muted">
                        {form.hideBranding ? t("settings.whiteLabel") : t("settings.poweredBy")}
                      </div>
                    </div>
                  </div>
                  <div className="small dim">{form.loginHeadline || t("settings.previewLogin")}</div>
                  <div
                    className="btn btn-sm"
                    style={{
                      marginTop: 12,
                      background: form.primaryColor,
                      borderColor: form.primaryColor,
                      color: "#fff",
                      width: "100%",
                    }}
                  >
                    {t("auth.signIn")}
                  </div>
                </div>
              </div>
            </div>

            <div className="card card-pad">
              <div className="panel-label">{t("settings.workspaceDetails")}</div>
              <div className="kv">
                <span>Slug</span>
                <span className="mono">{data.tenant.slug}</span>
              </div>
              <div className="kv">
                <span>{t("settings.timezone")}</span>
                <span>{data.tenant.timezone}</span>
              </div>
              <div className="kv">
                <span>{t("settings.created")}</span>
                <span>{formatDateTime(data.tenant.createdAt)}</span>
              </div>
            </div>

            <div className="card card-pad">
              <div className="panel-label">{t("settings.prefs")}</div>
              <div className="row between" style={{ paddingTop: 4 }}>
                <span className="small dim">{t("lang.label")}</span>
                <LanguageSwitch full />
              </div>
              <div className="tiny muted" style={{ marginTop: 6 }}>
                {t("settings.prefsSub")}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === "security" && (
        <form className="card card-pad col" style={{ gap: 14, maxWidth: 520 }} onSubmit={changePassword}>
          <div>
            <div className="card-title" style={{ marginBottom: 3 }}>
              {t("settings.securityTitle")}
            </div>
            <div className="tiny muted">{t("settings.securitySub")}</div>
          </div>

          <Field label={t("settings.currentPassword")}>
            <PasswordInput
              value={pw.current}
              onChange={(v) => setPw((p) => ({ ...p, current: v }))}
              placeholder={t("settings.currentPasswordPlaceholder")}
              autoComplete="current-password"
              required
            />
          </Field>

          <Field label={t("settings.newPassword")} hint={t("settings.passwordHint")}>
            <PasswordInput
              value={pw.next}
              onChange={(v) => setPw((p) => ({ ...p, next: v }))}
              placeholder={t("auth.passwordPlaceholder")}
              autoComplete="new-password"
              required
            />
          </Field>

          <Field label={t("settings.confirmPassword")}>
            <PasswordInput
              value={pw.confirm}
              onChange={(v) => setPw((p) => ({ ...p, confirm: v }))}
              placeholder={t("auth.passwordPlaceholder")}
              autoComplete="new-password"
              required
            />
          </Field>

          <div className="row" style={{ gap: 10 }}>
            <button
              className="btn btn-primary"
              type="submit"
              disabled={pwSaving || !pw.current || !pw.next || !pw.confirm}
            >
              {pwSaving ? <div className="spinner" /> : <Icon name="shield" size={14} />}{" "}
              {t("settings.updatePassword")}
            </button>
          </div>
        </form>
      )}

      {tab === "team" && (
        <div className="card">
          <div className="card-header">
            <div>
              <div className="card-title">{t("settings.members")}</div>
              <div className="tiny muted">{t("settings.seats", { used: data.usage.seats, max: data.limits.seats })}</div>
            </div>
            <button className="btn btn-primary btn-sm" onClick={() => setInviteOpen(true)} disabled={!canManage}>
              <Icon name="plus" size={14} /> {t("settings.invite")}
            </button>
          </div>

          {data.members.map((m: any) => (
            <div
              key={m.id}
              className="row"
              style={{ padding: "12px 18px", borderBottom: "1px solid var(--border)", gap: 10 }}
            >
              <Avatar name={m.name} src={m.avatarUrl} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="row" style={{ gap: 6 }}>
                  <span className="small strong">{m.name}</span>
                  {m.isMe && <Badge tone="blue">{t("settings.you")}</Badge>}
                  {m.status !== "active" && <Badge tone="amber">{m.status}</Badge>}
                </div>
                <div className="tiny muted">{m.email}</div>
              </div>
              {m.role === "owner" || !canManage ? (
                <Badge tone="purple">{t(`settings.role.${m.role}`)}</Badge>
              ) : (
                <select
                  className="select"
                  style={{ width: 110 }}
                  value={m.role}
                  onChange={(e) => changeRole(m.id, e.target.value)}
                >
                  <option value="admin">{t("settings.role.admin")}</option>
                  <option value="agent">{t("settings.role.agent")}</option>
                  <option value="viewer">{t("settings.role.viewer")}</option>
                </select>
              )}
              {canManage && m.role !== "owner" && !m.isMe && (
                <button className="btn btn-sm btn-ghost btn-icon" onClick={() => removeMember(m.id)}>
                  <Icon name="trash" size={13} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {tab === "api" && (
        <div className="grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">{t("settings.apiTitle")}</div>
                <div className="tiny muted">{t("settings.apiSub")}</div>
              </div>
            </div>
            <div className="card-pad col" style={{ gap: 10 }}>
              <div className="row" style={{ gap: 8 }}>
                <input
                  className="input"
                  placeholder={t("settings.keyNamePlaceholder")}
                  value={keyName}
                  onChange={(e) => setKeyName(e.target.value)}
                />
                <button className="btn btn-primary btn-sm" onClick={createKey} disabled={me.role !== "owner"}>
                  {t("common.create")}
                </button>
              </div>

              {newKey && (
                <div
                  className="card card-pad"
                  style={{
                    background: "var(--bg-elev)",
                    borderColor: "color-mix(in srgb, var(--green) 35%, transparent)",
                  }}
                >
                  <div className="tiny muted" style={{ marginBottom: 6 }}>
                    {t("settings.copyNow")}
                  </div>
                  <div className="mono small" style={{ wordBreak: "break-all" }}>
                    {newKey}
                  </div>
                  <button
                    className="btn btn-sm"
                    style={{ marginTop: 8 }}
                    onClick={() => {
                      navigator.clipboard?.writeText(newKey);
                      toast.push(t("settings.copied"), "success");
                    }}
                  >
                    <Icon name="copy" size={12} /> {t("common.copy")}
                  </button>
                </div>
              )}

              {(data.apiKeys ?? []).length === 0 && <div className="tiny muted">{t("settings.noKeys")}</div>}
              {(data.apiKeys ?? []).map((k: any) => (
                <div
                  key={k.id}
                  className="row between"
                  style={{ padding: "7px 0", borderTop: "1px solid var(--border)" }}
                >
                  <div>
                    <div className="small strong">{k.name}</div>
                    <div className="tiny muted mono">
                      {k.key_prefix}… · {k.revoked_at ? t("settings.revoked") : t("common.active")}
                    </div>
                  </div>
                  {!k.revoked_at && (
                    <button
                      className="btn btn-sm btn-ghost btn-icon"
                      onClick={async () => {
                        await apiDelete(`/api/settings/api-keys/${k.id}`);
                        toast.push(t("settings.keyRevoked"), "success");
                        load();
                      }}
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="card card-pad col" style={{ gap: 10 }}>
            <div className="card-title">{t("settings.usageExample")}</div>
            <div className="tiny muted">{t("settings.bearerNote")}</div>
            <pre
              className="mono"
              style={{
                background: "var(--bg-elev)",
                border: "1px solid var(--border)",
                borderRadius: 10,
                padding: 12,
                overflow: "auto",
                fontSize: 11.5,
                lineHeight: 1.6,
              }}
            >
{`curl -X POST ${window.location.origin}/api/v1/posts \\
  -H "Authorization: Bearer sk_live_..." \\
  -H "Content-Type: application/json" \\
  -d '{
    "content": "Hello world",
    "platforms": [{"platform":"instagram"}],
    "scheduledFor": "2027-01-01T09:00:00Z"
  }'`}
            </pre>
            <div className="tiny muted">
              {t("settings.endpoints")} <span className="mono">/api/v1/posts</span>,{" "}
              <span className="mono">/api/v1/contacts</span>,{" "}
              <span className="mono">/api/v1/conversations</span>,{" "}
              <span className="mono">/api/v1/channels</span>.
            </div>
          </div>
        </div>
      )}

      {tab === "plan" && (
        <div className="grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
          <div className="card card-pad col" style={{ gap: 14 }}>
            <div className="card-title">{t("settings.planUsage")}</div>
            {[
              { label: t("settings.seatsRow"), used: data.usage.seats, max: data.limits.seats },
              { label: t("settings.channelsRow"), used: data.usage.channels, max: data.limits.channels },
              { label: t("settings.contactsRow"), used: data.usage.contacts, max: data.limits.contacts },
            ].map((row) => (
              <div key={row.label}>
                <div className="row between" style={{ marginBottom: 5 }}>
                  <span className="small dim">{row.label}</span>
                  <span className="tiny muted">
                    {row.used} / {row.max}
                  </span>
                </div>
                <div style={{ height: 6, background: "rgba(255,255,255,0.07)", borderRadius: 4 }}>
                  <div
                    style={{
                      width: `${Math.min(100, (row.used / row.max) * 100)}%`,
                      height: "100%",
                      borderRadius: 4,
                      background:
                        row.used / row.max > 0.85
                          ? "var(--red)"
                          : row.used / row.max > 0.6
                            ? "var(--amber)"
                            : "var(--primary)",
                    }}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="card card-pad col" style={{ gap: 10 }}>
            <div className="card-title">{t("settings.summary")}</div>
            <div className="kv">
              <span>{t("settings.plan")}</span>
              <span className="strong" style={{ textTransform: "capitalize" }}>
                {data.tenant.plan}
              </span>
            </div>
            <div className="kv">
              <span>{t("settings.conversations")}</span>
              <span>{data.usage.conversations}</span>
            </div>
            <div className="kv">
              <span>{t("settings.totalPosts")}</span>
              <span>{data.usage.posts}</span>
            </div>
            <div className="kv">
              <span>{t("settings.trialEnds")}</span>
              <span>{data.tenant.trialEndsAt ? formatDateTime(data.tenant.trialEndsAt) : "—"}</span>
            </div>
          </div>
        </div>
      )}

      <Modal
        open={inviteOpen}
        onClose={() => {
          setInviteOpen(false);
          setInviteResult(null);
        }}
        title={t("settings.inviteTitle")}
        description={t("settings.inviteSub")}
        footer={
          <>
            <button className="btn" onClick={() => setInviteOpen(false)}>
              {t("common.close")}
            </button>
            <button className="btn btn-primary" onClick={sendInvite} disabled={!invite.email}>
              {t("settings.createInvite")}
            </button>
          </>
        }
      >
        <Field label={t("common.email")}>
          <input
            className="input"
            type="email"
            value={invite.email}
            onChange={(e) => setInvite({ ...invite, email: e.target.value })}
          />
        </Field>
        <Field label={t("settings.role")}>
          <select className="select" value={invite.role} onChange={(e) => setInvite({ ...invite, role: e.target.value })}>
            <option value="admin">{t("settings.role.adminDesc")}</option>
            <option value="agent">{t("settings.role.agentDesc")}</option>
            <option value="viewer">{t("settings.role.viewerDesc")}</option>
          </select>
        </Field>
        {inviteResult && (
          <div className="card card-pad" style={{ background: "var(--bg-elev)" }}>
            <div className="tiny muted" style={{ marginBottom: 6 }}>
              {t("settings.inviteLink")}
            </div>
            <div className="mono tiny" style={{ wordBreak: "break-all" }}>
              {inviteResult}
            </div>
            <button
              className="btn btn-sm"
              style={{ marginTop: 8 }}
              onClick={() => {
                navigator.clipboard?.writeText(inviteResult);
                toast.push(t("settings.linkCopied"), "success");
              }}
            >
              <Icon name="copy" size={12} /> {t("common.copy")}
            </button>
          </div>
        )}
      </Modal>
    </div>
  );
}
