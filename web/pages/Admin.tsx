import React, { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { Badge, EmptyState, Icon, Modal, Spinner, Toggle, useToast } from "../ui";
import { formatCurrency, formatDate, formatNumber } from "../lib/format";
import { useI18n } from "../lib/i18n";
import AdminIntegrations from "./AdminIntegrations";

interface Overview {
  tenants: {
    total: number;
    byStatus: Record<string, number>;
    byPlan: Record<string, number>;
    new30d: number;
  };
  users: { total: number; active30d: number };
  messages: { last30d: number };
  mrr: number;
  expiringTrials: {
    id: string;
    name: string;
    slug: string;
    trialEndsAt: string;
    daysLeft: number;
  }[];
}

interface TenantRow {
  id: string;
  slug: string;
  name: string;
  domain: string | null;
  plan: string;
  planName: string;
  priceMonthly: number;
  status: string;
  trialEndsAt: string | null;
  createdAt: string;
  counts: { members: number; contacts: number; channels: number; messages30: number };
}

interface PlanRow {
  code: string;
  name: string;
  priceMonthly: number;
  seats: number;
  channels: number;
  contacts: number;
  features: string[];
  isPublic: boolean;
}

interface AiProviderConfig {
  provider: "workers_ai" | "openai_compatible";
  workersModel: string;
  baseUrl: string;
  endpoint: string;
  openaiModel: string;
  extraHeaders: Record<string, string>;
  timeoutMs: number;
  fallbackWorkers: boolean;
  enabled: boolean;
  apiKeySecret: string;
  hasApiKey: boolean;
  updatedAt: string | null;
}

type AiForm = {
  provider: AiProviderConfig["provider"];
  workersModel: string;
  baseUrl: string;
  openaiModel: string;
  extraHeaders: string;
  timeoutMs: number;
  fallbackWorkers: boolean;
  enabled: boolean;
};

function aiFormFromConfig(config: AiProviderConfig): AiForm {
  return {
    provider: config.provider,
    workersModel: config.workersModel,
    baseUrl: config.baseUrl,
    openaiModel: config.openaiModel,
    extraHeaders: JSON.stringify(config.extraHeaders, null, 2),
    timeoutMs: config.timeoutMs,
    fallbackWorkers: config.fallbackWorkers,
    enabled: config.enabled,
  };
}

const STATUS_TONE: Record<string, string> = {
  active: "green",
  trial: "amber",
  suspended: "red",
};

export default function Admin() {
  const { t } = useI18n();
  const toast = useToast();

  const [overview, setOverview] = useState<Overview | null>(null);
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [plan, setPlan] = useState("");

  const [editing, setEditing] = useState<TenantRow | null>(null);
  const [form, setForm] = useState({ plan: "", status: "", trialEndsAt: "" });
  const [saving, setSaving] = useState(false);

  const [aiConfig, setAiConfig] = useState<AiProviderConfig | null>(null);
  const [aiForm, setAiForm] = useState<AiForm>({
    provider: "workers_ai",
    workersModel: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    baseUrl: "",
    openaiModel: "",
    extraHeaders: "{}",
    timeoutMs: 30000,
    fallbackWorkers: true,
    enabled: true,
  });
  const [aiSaving, setAiSaving] = useState(false);
  const [aiTesting, setAiTesting] = useState(false);
  const [aiResult, setAiResult] = useState<string | null>(null);
  const [aiResultOk, setAiResultOk] = useState(false);

  const statusLabel = (value: string) =>
    value === "active"
      ? t("admin.statusActive")
      : value === "trial"
        ? t("admin.statusTrial")
        : t("admin.statusSuspended");

  useEffect(() => {
    (async () => {
      try {
        const [o, p, ai] = await Promise.all([
          api<Overview>("/api/admin/overview"),
          api<{ plans: PlanRow[] }>("/api/admin/plans"),
          api<{ config: AiProviderConfig }>("/api/admin/ai-provider"),
        ]);
        setOverview(o);
        setPlans(p.plans);
        setAiConfig(ai.config);
        setAiForm(aiFormFromConfig(ai.config));
      } catch {
        toast.push(t("admin.loadFailed"), "error");
      }
    })();
  }, [t, toast]);

  // Debounced so typing in the search box doesn't hammer D1.
  useEffect(() => {
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ limit: "50" });
        if (q.trim()) params.set("q", q.trim());
        if (status) params.set("status", status);
        if (plan) params.set("plan", plan);
        const data = await api<{ tenants: TenantRow[]; total: number }>(
          `/api/admin/tenants?${params.toString()}`,
        );
        setTenants(data.tenants);
        setTotal(data.total);
      } catch {
        toast.push(t("admin.loadFailed"), "error");
      } finally {
        setLoading(false);
      }
    }, q ? 280 : 0);
    return () => window.clearTimeout(timer);
  }, [q, status, plan, t, toast]);

  const openEdit = (tenant: TenantRow) => {
    setEditing(tenant);
    setForm({
      plan: tenant.plan,
      status: tenant.status,
      // <input type="date"> needs YYYY-MM-DD.
      trialEndsAt: tenant.trialEndsAt ? tenant.trialEndsAt.slice(0, 10) : "",
    });
  };

  const save = useCallback(async () => {
    if (!editing) return;
    setSaving(true);
    try {
      await api(`/api/admin/tenants/${editing.id}`, {
        method: "PATCH",
        body: {
          plan: form.plan,
          status: form.status,
          trialEndsAt: form.trialEndsAt || null,
        },
      });
      toast.push(t("admin.saved"), "success");
      setEditing(null);

      const params = new URLSearchParams({ limit: "50" });
      if (q.trim()) params.set("q", q.trim());
      if (status) params.set("status", status);
      if (plan) params.set("plan", plan);
      const data = await api<{ tenants: TenantRow[]; total: number }>(
        `/api/admin/tenants?${params.toString()}`,
      );
      setTenants(data.tenants);
      setTotal(data.total);
      setOverview(await api<Overview>("/api/admin/overview"));
    } catch (err: any) {
      toast.push(err?.message ?? t("admin.saveFailed"), "error");
    } finally {
      setSaving(false);
    }
  }, [editing, form, q, status, plan, t, toast]);

  const aiPayload = useCallback(
    () => ({
      provider: aiForm.provider,
      workersModel: aiForm.workersModel,
      baseUrl: aiForm.baseUrl,
      openaiModel: aiForm.openaiModel,
      extraHeaders: aiForm.extraHeaders,
      timeoutMs: Number(aiForm.timeoutMs),
      fallbackWorkers: aiForm.fallbackWorkers,
      enabled: aiForm.enabled,
    }),
    [aiForm],
  );

  const saveAi = useCallback(async () => {
    setAiSaving(true);
    setAiResult(null);
    try {
      const data = await api<{ config: AiProviderConfig }>("/api/admin/ai-provider", {
        method: "PATCH",
        body: aiPayload(),
      });
      setAiConfig(data.config);
      setAiForm(aiFormFromConfig(data.config));
      toast.push(t("admin.aiSaved"), "success");
    } catch (err: any) {
      toast.push(err?.message ?? t("admin.aiTestFailed"), "error");
    } finally {
      setAiSaving(false);
    }
  }, [aiPayload, t, toast]);

  const testAi = useCallback(async () => {
    setAiTesting(true);
    setAiResult(null);
    try {
      const result = await api<{ ok: boolean; model: string; latencyMs: number }>(
        "/api/admin/ai-provider/test",
        { method: "POST", body: aiPayload() },
      );
      setAiResultOk(true);
      setAiResult(
        t("admin.aiTestOk", { model: result.model, ms: result.latencyMs }),
      );
    } catch (err: any) {
      setAiResultOk(false);
      setAiResult(err?.message ?? t("admin.aiTestFailed"));
    } finally {
      setAiTesting(false);
    }
  }, [aiPayload, t]);

  return (
    <>
      <div className="grid" style={{ gridTemplateColumns: "repeat(4, 1fr)", gap: 12 }}>
        <div className="card" style={{ padding: 16 }}>
          <div className="tiny muted">{t("admin.kpiTenants")}</div>
          <div style={{ fontSize: 26, fontWeight: 650, marginTop: 4 }}>
            {overview ? formatNumber(overview.tenants.total) : "—"}
          </div>
          <div className="tiny muted" style={{ marginTop: 2 }}>
            {overview ? t("admin.kpiNew", { n: overview.tenants.new30d }) : ""}
          </div>
        </div>
        <div className="card" style={{ padding: 16 }}>
          <div className="tiny muted">{t("admin.kpiUsers")}</div>
          <div style={{ fontSize: 26, fontWeight: 650, marginTop: 4 }}>
            {overview ? formatNumber(overview.users.active30d) : "—"}
          </div>
          <div className="tiny muted" style={{ marginTop: 2 }}>
            {overview ? t("admin.ofTotal", { n: overview.users.total }) : ""}
          </div>
        </div>
        <div className="card" style={{ padding: 16 }}>
          <div className="tiny muted">{t("admin.kpiMessages")}</div>
          <div style={{ fontSize: 26, fontWeight: 650, marginTop: 4 }}>
            {overview ? formatNumber(overview.messages.last30d) : "—"}
          </div>
        </div>
        <div className="card" style={{ padding: 16 }}>
          <div className="tiny muted">{t("admin.kpiMrr")}</div>
          <div style={{ fontSize: 26, fontWeight: 650, marginTop: 4 }}>
            {overview ? formatCurrency(overview.mrr) : "—"}
          </div>
        </div>
      </div>

      {overview && overview.expiringTrials.length > 0 && (
        <div className="card" style={{ marginTop: 12, padding: 16 }}>
          <div className="strong" style={{ marginBottom: 8 }}>
            {t("admin.trialsTitle")}
          </div>
          <div className="col" style={{ gap: 6 }}>
            {overview.expiringTrials.map((trial) => (
              <div key={trial.id} className="row" style={{ gap: 10 }}>
                <Badge tone={trial.daysLeft < 0 ? "red" : "amber"}>
                  {trial.daysLeft < 0
                    ? t("admin.expired")
                    : t("admin.daysLeft", { n: trial.daysLeft })}
                </Badge>
                <span className="truncate small">{trial.name}</span>
                <span className="tiny muted truncate">{trial.slug}</span>
                <div className="spacer" />
                <span className="tiny muted">{formatDate(trial.trialEndsAt)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card" style={{ marginTop: 12, padding: 16 }}>
        <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
          <Icon name="sparkles" size={16} />
          <div className="strong">{t("admin.aiTitle")}</div>
          <Badge tone={aiConfig?.provider === "openai_compatible" ? "purple" : "blue"}>
            {aiConfig?.provider === "openai_compatible"
              ? t("admin.aiOpenAi")
              : t("admin.aiWorkers")}
          </Badge>
          <div className="spacer" />
          <span className="tiny muted">{t("admin.aiSub")}</span>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
            gap: 12,
            marginTop: 12,
          }}
        >
          <label className="col" style={{ gap: 5 }}>
            <span className="tiny muted">{t("admin.aiProvider")}</span>
            <select
              className="input"
              value={aiForm.provider}
              onChange={(e) =>
                setAiForm({ ...aiForm, provider: e.target.value as AiForm["provider"] })
              }
            >
              <option value="workers_ai">{t("admin.aiWorkers")}</option>
              <option value="openai_compatible">{t("admin.aiOpenAi")}</option>
            </select>
          </label>

          <label className="col" style={{ gap: 5 }}>
            <span className="tiny muted">{t("admin.aiWorkersModel")}</span>
            <input
              className="input"
              value={aiForm.workersModel}
              onChange={(e) => setAiForm({ ...aiForm, workersModel: e.target.value })}
            />
            <span className="tiny muted">{t("admin.aiWorkersHint")}</span>
          </label>

          {aiForm.provider === "openai_compatible" && (
            <>
              <label className="col" style={{ gap: 5 }}>
                <span className="tiny muted">{t("admin.aiBaseUrl")}</span>
                <input
                  className="input"
                  value={aiForm.baseUrl}
                  placeholder={t("admin.aiBasePlaceholder")}
                  onChange={(e) => setAiForm({ ...aiForm, baseUrl: e.target.value })}
                />
              </label>

              <label className="col" style={{ gap: 5 }}>
                <span className="tiny muted">{t("admin.aiModel")}</span>
                <input
                  className="input"
                  value={aiForm.openaiModel}
                  placeholder={t("admin.aiModelPlaceholder")}
                  onChange={(e) => setAiForm({ ...aiForm, openaiModel: e.target.value })}
                />
              </label>

              <label className="col" style={{ gap: 5 }}>
                <span className="tiny muted">{t("admin.aiTimeout")}</span>
                <input
                  className="input"
                  type="number"
                  min={1000}
                  max={120000}
                  step={1000}
                  value={aiForm.timeoutMs}
                  onChange={(e) =>
                    setAiForm({ ...aiForm, timeoutMs: Number(e.target.value) })
                  }
                />
              </label>

              <label className="col" style={{ gap: 5 }}>
                <span className="tiny muted">{t("admin.aiHeaders")}</span>
                <textarea
                  className="input"
                  rows={3}
                  value={aiForm.extraHeaders}
                  onChange={(e) => setAiForm({ ...aiForm, extraHeaders: e.target.value })}
                />
                <span className="tiny muted">{t("admin.aiHeadersHint")}</span>
              </label>
            </>
          )}
        </div>

        <div className="row" style={{ gap: 14, alignItems: "center", flexWrap: "wrap", marginTop: 12 }}>
          <div className="row" style={{ gap: 8, alignItems: "center" }}>
            <Toggle
              checked={aiForm.enabled}
              onChange={(next) => setAiForm({ ...aiForm, enabled: next })}
              label={t("admin.aiEnabled")}
            />
            <span className="small">{t("admin.aiEnabled")}</span>
          </div>
          {aiForm.provider === "openai_compatible" && (
            <div className="row" style={{ gap: 8, alignItems: "center" }}>
              <Toggle
                checked={aiForm.fallbackWorkers}
                onChange={(next) => setAiForm({ ...aiForm, fallbackWorkers: next })}
                label={t("admin.aiFallback")}
              />
              <span className="small">{t("admin.aiFallback")}</span>
            </div>
          )}
        </div>

        <div className="tiny muted" style={{ marginTop: 10 }}>
          {aiConfig?.hasApiKey
            ? t("admin.aiKeyReady")
            : t("admin.aiKeyMissing", {
                name: aiConfig?.apiKeySecret ?? "OPENAI_COMPATIBLE_API_KEY",
              })}
        </div>
        {aiConfig?.endpoint && (
          <div className="tiny muted" style={{ marginTop: 4 }}>
            {t("admin.aiEndpoint")}: <code>{aiConfig.endpoint}</code>
          </div>
        )}

        <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: "wrap" }}>
          <button className="btn btn-primary" onClick={saveAi} disabled={aiSaving}>
            {aiSaving ? <Spinner /> : t("admin.aiSave")}
          </button>
          <button className="btn" onClick={testAi} disabled={aiTesting}>
            {aiTesting ? <Spinner /> : t("admin.aiTest")}
          </button>
          {aiResult && (
            <Badge tone={aiResultOk ? "green" : "red"}>{aiResult}</Badge>
          )}
        </div>
      </div>

      <AdminIntegrations />

      <div className="card" style={{ marginTop: 12, overflow: "hidden" }}>
        <div className="row admin-toolbar" style={{ padding: "12px 14px", gap: 8, flexWrap: "wrap" }}>
          <div className="strong">{t("admin.tenantsTitle")}</div>
          <span className="tiny muted">{t("admin.total", { n: total })}</span>
          <div className="spacer" />
          <div className="search" style={{ maxWidth: 260 }}>
            <Icon name="search" size={14} />
            <input
              className="input"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t("admin.searchPlaceholder")}
            />
          </div>
          <select
            className="input"
            style={{ width: 150, flex: "0 0 auto" }}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">{t("admin.allStatus")}</option>
            <option value="active">{t("admin.statusActive")}</option>
            <option value="trial">{t("admin.statusTrial")}</option>
            <option value="suspended">{t("admin.statusSuspended")}</option>
          </select>
          <select
            className="input"
            style={{ width: 150, flex: "0 0 auto" }}
            value={plan}
            onChange={(e) => setPlan(e.target.value)}
          >
            <option value="">{t("admin.allPlans")}</option>
            {plans.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        <div className="table-wrap">
          <table className="table admin-table">
            <thead>
              <tr>
                <th>{t("admin.colWorkspace")}</th>
                <th>{t("admin.colPlan")}</th>
                <th>{t("admin.colStatus")}</th>
                <th style={{ textAlign: "right" }}>{t("admin.colMembers")}</th>
                <th style={{ textAlign: "right" }}>{t("admin.colContacts")}</th>
                <th style={{ textAlign: "right" }}>{t("admin.colMessages")}</th>
                <th>{t("admin.colCreated")}</th>
                <th style={{ width: 80 }} />
              </tr>
            </thead>
            <tbody>
              {loading && (
                <tr>
                  <td colSpan={8}>
                    <Spinner />
                  </td>
                </tr>
              )}
              {!loading && tenants.length === 0 && (
                <tr>
                  <td colSpan={8}>
                    <EmptyState
                      icon="shield"
                      title={t("admin.emptyTitle")}
                      description={t("admin.emptyBody")}
                    />
                  </td>
                </tr>
              )}
              {!loading &&
                tenants.map((tenant) => (
                  <tr key={tenant.id}>
                    <td>
                      <div className="cell-main truncate">{tenant.name}</div>
                      <div className="cell-sub truncate">
                        {tenant.domain ?? `/${tenant.slug}`}
                      </div>
                    </td>
                    <td>
                      <Badge tone="blue">{tenant.planName}</Badge>
                    </td>
                    <td>
                      <Badge tone={STATUS_TONE[tenant.status] ?? "gray"} dot>
                        {statusLabel(tenant.status)}
                      </Badge>
                    </td>
                    <td style={{ textAlign: "right" }}>{formatNumber(tenant.counts.members)}</td>
                    <td style={{ textAlign: "right" }}>{formatNumber(tenant.counts.contacts)}</td>
                    <td style={{ textAlign: "right" }}>{formatNumber(tenant.counts.messages30)}</td>
                    <td className="tiny muted">{formatDate(tenant.createdAt)}</td>
                    <td>
                      <button className="btn btn-sm btn-ghost" onClick={() => openEdit(tenant)}>
                        {t("admin.edit")}
                      </button>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card" style={{ marginTop: 12, overflow: "hidden" }}>
        <div className="row" style={{ padding: "12px 14px" }}>
          <div className="strong">{t("admin.plansTitle")}</div>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t("admin.colPlan")}</th>
                <th style={{ textAlign: "right" }}>{t("admin.colPrice")}</th>
                <th style={{ textAlign: "right" }}>{t("admin.colSeats")}</th>
                <th style={{ textAlign: "right" }}>{t("admin.colChannels")}</th>
                <th style={{ textAlign: "right" }}>{t("admin.colContacts")}</th>
                <th>{t("admin.colFeatures")}</th>
              </tr>
            </thead>
            <tbody>
              {plans.map((p) => (
                <tr key={p.code}>
                  <td>
                    <span className="cell-main">{p.name}</span>{" "}
                    <span className="tiny muted">{p.code}</span>
                  </td>
                  <td style={{ textAlign: "right" }}>
                    {p.priceMonthly ? formatCurrency(p.priceMonthly, false) : t("admin.free")}
                  </td>
                  <td style={{ textAlign: "right" }}>{formatNumber(p.seats)}</td>
                  <td style={{ textAlign: "right" }}>{formatNumber(p.channels)}</td>
                  <td style={{ textAlign: "right" }}>{formatNumber(p.contacts)}</td>
                  <td className="tiny muted">{p.features.join(" · ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing ? t("admin.editTitle", { name: editing.name }) : ""}
        footer={
          <>
            <button className="btn" onClick={() => setEditing(null)} disabled={saving}>
              {t("common.cancel")}
            </button>
            <button className="btn btn-primary" onClick={save} disabled={saving}>
              {saving ? <Spinner /> : t("admin.save")}
            </button>
          </>
        }
      >
        <div className="col" style={{ gap: 12 }}>
          <label className="col" style={{ gap: 5 }}>
            <span className="tiny muted">{t("admin.fieldPlan")}</span>
            <select
              className="input"
              value={form.plan}
              onChange={(e) => setForm({ ...form, plan: e.target.value })}
            >
              {plans.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="col" style={{ gap: 5 }}>
            <span className="tiny muted">{t("admin.fieldStatus")}</span>
            <select
              className="input"
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value })}
            >
              <option value="active">{t("admin.statusActive")}</option>
              <option value="trial">{t("admin.statusTrial")}</option>
              <option value="suspended">{t("admin.statusSuspended")}</option>
            </select>
          </label>
          <label className="col" style={{ gap: 5 }}>
            <span className="tiny muted">{t("admin.fieldTrial")}</span>
            <input
              className="input"
              type="date"
              value={form.trialEndsAt}
              onChange={(e) => setForm({ ...form, trialEndsAt: e.target.value })}
            />
            <span className="tiny muted">{t("admin.trialHint")}</span>
          </label>
        </div>
      </Modal>
    </>
  );
}
