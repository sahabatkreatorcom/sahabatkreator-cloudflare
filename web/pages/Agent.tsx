import React, { useCallback, useEffect, useState } from "react";
import { api, apiDelete, apiPatch, apiPost } from "../api";
import { Badge, EmptyState, Field, Icon, Modal, Spinner, Toggle, useToast } from "../ui";
import { useI18n } from "../lib/i18n";

interface AgentData {
  agent: {
    id: string;
    name: string;
    persona: string;
    tone: string;
    language: string;
    model: string | null;
    temperature: number;
    isActive: boolean;
    autoReply: boolean;
    maxTurns: number;
    escalateAfter: number;
    handoffKeywords: string[];
    enabledTools: string[];
    confidenceFloor: number;
  } | null;
  tools: string[];
  stats: { runs: number; replied: number; escalated: number; avg_latency: number; tokens: number };
}

const TOOL_KEYS: Record<string, string> = {
  search_knowledge: "search_knowledge",
  get_contact: "get_contact",
  update_contact: "update_contact",
  add_tag: "add_tag",
  set_stage: "set_stage",
  create_deal: "create_deal",
  schedule_post: "schedule_post",
  handoff: "handoff",
};

export default function Agent() {
  const { t } = useI18n();
  const toast = useToast();
  const [data, setData] = useState<AgentData | null>(null);
  const [knowledge, setKnowledge] = useState<any[]>([]);
  const [form, setForm] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const [knOpen, setKnOpen] = useState(false);
  const [kn, setKn] = useState({ title: "", content: "" });
  const [testMsg, setTestMsg] = useState("");
  const [testResult, setTestResult] = useState<any>(null);
  const [testing, setTesting] = useState(false);
  const [tab, setTab] = useState<"persona" | "tools" | "knowledge" | "playground">("persona");

  const load = useCallback(async () => {
    try {
      const [agentData, kb] = await Promise.all([
        api<AgentData>("/api/agents"),
        api<{ knowledge: any[] }>("/api/agents/knowledge"),
      ]);
      setData(agentData);
      setKnowledge(kb.knowledge);
      if (agentData.agent) setForm(agentData.agent);
    } catch (err: any) {
      toast.push(err.message, "error");
    }
  }, [toast]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!testMsg) setTestMsg(t("agent.playgroundSample"));
  }, [t, testMsg]);

  const save = async () => {
    if (!form) return;
    setSaving(true);
    try {
      await apiPatch("/api/agents", form);
      toast.push(t("agent.saved"), "success");
      load();
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const toggleTool = (tool: string) => {
    const has = form.enabledTools.includes(tool);
    setForm({
      ...form,
      enabledTools: has ? form.enabledTools.filter((x: string) => x !== tool) : [...form.enabledTools, tool],
    });
  };

  const addKnowledge = async () => {
    try {
      await apiPost("/api/agents/knowledge", kn);
      toast.push(t("agent.kbAdded"), "success");
      setKnOpen(false);
      setKn({ title: "", content: "" });
      load();
    } catch (err: any) {
      toast.push(err.message, "error");
    }
  };

  const removeKnowledge = async (id: string) => {
    if (!confirm(t("agent.kbDeleteConfirm"))) return;
    await apiDelete(`/api/agents/knowledge/${id}`);
    load();
  };

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api<any>("/api/agents/test", { body: { message: testMsg } });
      setTestResult(res);
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setTesting(false);
    }
  };

  if (!data) return <Spinner label={t("agent.loading")} />;

  const stats = data.stats;

  return (
    <div className="col" style={{ gap: 16 }}>
      {form && (
        <div className="card card-pad agent-hero">
          <div className="row" style={{ gap: 14, alignItems: "center", flexWrap: "wrap" }}>
            <div className="agent-mark">
              <Icon name="sparkles" size={20} />
            </div>
            <div className="col" style={{ gap: 4, minWidth: 220 }}>
              <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span className="agent-name">{form.name}</span>
                <Badge tone={form.isActive ? "green" : "gray"} dot>
                  {form.isActive ? t("common.active") : t("common.inactive")}
                </Badge>
              </div>
              <div className="tiny muted">{t("agent.heroSub")}</div>
            </div>
            <div className="spacer" />
            <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <div className="row" style={{ gap: 7, alignItems: "center" }}>
                <span className="tiny muted">{t("common.active")}</span>
                <Toggle
                  checked={form.isActive}
                  onChange={(v) => setForm({ ...form, isActive: v })}
                  label={t("common.active")}
                />
              </div>
              <button className="btn" onClick={() => setTab("playground")}>
                <Icon name="play" size={14} /> {t("agent.quickTest")}
              </button>
              <button className="btn btn-primary" onClick={save} disabled={saving}>
                {saving ? <Spinner /> : <Icon name="check" size={14} />} {t("common.save")}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="stat-grid agent-stat-grid">
        {[
          { label: t("agent.statReplies"), value: stats.runs, icon: "message" },
          { label: t("agent.statAuto"), value: stats.replied, icon: "bolt" },
          { label: t("agent.statEscalated"), value: stats.escalated, icon: "users" },
          {
            label: t("agent.statLatency"),
            value: stats.avg_latency ? `${(stats.avg_latency / 1000).toFixed(1)}s` : "—",
            icon: "clock",
          },
        ].map((s) => (
          <div className="stat" key={s.label}>
            <div className="stat-label">
              <Icon name={s.icon} size={13} />
              {s.label}
            </div>
            <div className="stat-value">{s.value}</div>
          </div>
        ))}
      </div>

      <div className="row wrap" style={{ gap: 8 }}>
        <div className="segmented">
          {[
            { k: "persona", l: t("agent.tab.persona") },
            { k: "tools", l: t("agent.tab.tools") },
            { k: "knowledge", l: t("agent.tab.knowledge", { n: knowledge.length }) },
            { k: "playground", l: t("agent.tab.playground") },
          ].map((item) => (
            <button key={item.k} className={tab === item.k ? "active" : ""} onClick={() => setTab(item.k as any)}>
              {item.l}
            </button>
          ))}
        </div>
      </div>

      {tab === "persona" && form && (
        <div className="grid agent-persona-grid">
          <div className="card card-pad col agent-section" style={{ gap: 14 }}>
            <div className="agent-section-head">
              <span className="agent-section-icon">
                <Icon name="wand" size={13} />
              </span>
              <span className="small strong">{t("agent.tab.persona")}</span>
            </div>
            <Field label={t("agent.name")}>
              <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </Field>
            <Field label={t("agent.persona")} hint={t("agent.personaHint")}>
              <textarea
                className="textarea"
                style={{ minHeight: 210 }}
                value={form.persona}
                onChange={(e) => setForm({ ...form, persona: e.target.value })}
              />
            </Field>
            <div className="grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
              <Field label={t("agent.language")}>
                <select
                  className="select"
                  value={form.language}
                  onChange={(e) => setForm({ ...form, language: e.target.value })}
                >
                  <option value="id">Bahasa Indonesia</option>
                  <option value="en">English</option>
                </select>
              </Field>
              <Field label={t("agent.tone")}>
                <select className="select" value={form.tone} onChange={(e) => setForm({ ...form, tone: e.target.value })}>
                  <option value="friendly">{t("agent.tone.friendly")}</option>
                  <option value="professional">{t("agent.tone.professional")}</option>
                  <option value="casual">{t("agent.tone.casual")}</option>
                  <option value="formal">{t("agent.tone.formal")}</option>
                </select>
              </Field>
            </div>
          </div>

          <div className="col" style={{ gap: 14 }}>
            <div className="card card-pad col agent-section" style={{ gap: 12 }}>
              <div className="agent-section-head">
                <span className="agent-section-icon">
                  <Icon name="bolt" size={13} />
                </span>
                <span className="small strong">{t("agent.autoReply")}</span>
              </div>
              <div className="row between">
                <span className="small strong">{t("agent.autoReply")}</span>
                <Toggle checked={form.autoReply} onChange={(v) => setForm({ ...form, autoReply: v })} />
              </div>
              <div className="tiny muted">{t("agent.autoReplyHint")}</div>

              <Field label={t("agent.confidence", { value: form.confidenceFloor.toFixed(2) })}>
                <input
                  type="range"
                  min="0.2"
                  max="0.9"
                  step="0.05"
                  value={form.confidenceFloor}
                  onChange={(e) => setForm({ ...form, confidenceFloor: Number(e.target.value) })}
                  style={{ width: "100%", accentColor: "var(--primary)" }}
                />
              </Field>

              <Field label={t("agent.temperature", { value: form.temperature.toFixed(1) })}>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.1"
                  value={form.temperature}
                  onChange={(e) => setForm({ ...form, temperature: Number(e.target.value) })}
                  style={{ width: "100%", accentColor: "var(--primary)" }}
                />
              </Field>
            </div>

            <div className="card card-pad col agent-section" style={{ gap: 10 }}>
              <div className="agent-section-head">
                <span className="agent-section-icon">
                  <Icon name="users" size={13} />
                </span>
                <span className="small strong">{t("agent.handoffKeywords")}</span>
              </div>
              <Field label={t("agent.handoffKeywords")} hint={t("agent.handoffHint")}>
                <input
                  className="input"
                  value={form.handoffKeywords.join(", ")}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      handoffKeywords: e.target.value
                        .split(",")
                        .map((s: string) => s.trim())
                        .filter(Boolean),
                    })
                  }
                />
              </Field>
              <div className="row" style={{ gap: 6 }}>
                <span className="tiny muted">{t("agent.model")}:</span>
                <span className="mono tiny">{form.model ?? t("agent.modelDefault")}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === "tools" && form && (
        <div className="card">
          <div className="card-header">
            <div>
              <div className="card-title">{t("agent.toolsTitle")}</div>
              <div className="tiny muted">{t("agent.toolsSub")}</div>
            </div>
            <button className="btn btn-primary btn-sm" onClick={save} disabled={saving}>
              {t("common.save")}
            </button>
          </div>
          <div className="card-pad grid" style={{ gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            {data.tools.map((tool) => {
              const key = TOOL_KEYS[tool];
              const enabled = form.enabledTools.includes(tool);
              return (
                <div
                  key={tool}
                  className="card card-pad row"
                  style={{
                    background: "var(--bg-elev)",
                    gap: 10,
                    borderColor: enabled ? "color-mix(in srgb, var(--primary) 40%, transparent)" : undefined,
                  }}
                >
                  <div style={{ flex: 1 }}>
                    <div className="small strong">{key ? t(`tool.${key}.label`) : tool}</div>
                    <div className="tiny muted">{key ? t(`tool.${key}.desc`) : ""}</div>
                  </div>
                  <Toggle checked={enabled} onChange={() => toggleTool(tool)} />
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === "knowledge" && (
        <div className="card">
          <div className="card-header">
            <div>
              <div className="card-title">{t("agent.kbTitle")}</div>
              <div className="tiny muted">{t("agent.kbSub")}</div>
            </div>
            <button className="btn btn-primary btn-sm" onClick={() => setKnOpen(true)}>
              <Icon name="plus" size={14} /> {t("agent.kbAdd")}
            </button>
          </div>
          {knowledge.length === 0 && (
            <EmptyState icon="bolt" title={t("agent.kbEmptyTitle")} description={t("agent.kbEmptyBody")} />
          )}
          {knowledge.map((k) => (
            <div key={k.id} style={{ padding: "13px 18px", borderBottom: "1px solid var(--border)" }}>
              <div className="row between" style={{ marginBottom: 4 }}>
                <span className="small strong">{k.title}</span>
                <button className="btn btn-sm btn-ghost btn-icon" onClick={() => removeKnowledge(k.id)}>
                  <Icon name="trash" size={13} />
                </button>
              </div>
              <div className="small muted" style={{ whiteSpace: "pre-wrap", lineHeight: 1.6 }}>
                {k.content.slice(0, 260)}
                {k.content.length > 260 ? "…" : ""}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === "playground" && (
        <div className="grid agent-play-grid">
          <div className="card card-pad col" style={{ gap: 12 }}>
            <Field label={t("agent.playgroundMsg")} hint={t("agent.playgroundHint")}>
              <textarea
                className="textarea"
                style={{ minHeight: 110 }}
                value={testMsg}
                onChange={(e) => setTestMsg(e.target.value)}
              />
            </Field>
            <button className="btn btn-primary" onClick={runTest} disabled={testing || !testMsg.trim()}>
              {testing ? <div className="spinner" /> : <Icon name="play" size={14} />} {t("agent.run")}
            </button>
            <div className="tiny muted">{t("agent.playgroundNote")}</div>
          </div>

          <div className="card card-pad col" style={{ gap: 10 }}>
            <div className="row between">
              <span className="small strong">{t("agent.result")}</span>
              {testResult && (
                <Badge
                  tone={testResult.action === "replied" ? "green" : testResult.action === "escalated" ? "amber" : "gray"}
                >
                  {testResult.action}
                </Badge>
              )}
            </div>
            {!testResult && <div className="tiny muted">{t("agent.noResult")}</div>}
            {testResult && (
              <>
                {testResult.reply && (
                  <div className="bubble ai" style={{ maxWidth: "100%" }}>
                    {testResult.reply}
                  </div>
                )}
                <div className="row wrap" style={{ gap: 6 }}>
                  {testResult.confidence != null && (
                    <Badge tone="purple">{t("agent.confidenceBadge", { value: testResult.confidence })}</Badge>
                  )}
                  <Badge tone="gray">{testResult.latencyMs}ms</Badge>
                  <Badge tone="gray">
                    {t("agent.tokens", { in: testResult.tokens?.in ?? 0, out: testResult.tokens?.out ?? 0 })}
                  </Badge>
                </div>
                {(testResult.toolCalls ?? []).length > 0 && (
                  <div>
                    <div className="panel-label">{t("agent.toolsCalled")}</div>
                    {testResult.toolCalls.map((call: any, i: number) => (
                      <div key={i} className="tiny mono dim" style={{ padding: "2px 0" }}>
                        {call.tool}({JSON.stringify(call.args).slice(0, 60)})
                      </div>
                    ))}
                  </div>
                )}
                {testResult.reasoning && (
                  <div>
                    <div className="panel-label">{t("agent.reasoning")}</div>
                    <div className="tiny muted">{testResult.reasoning}</div>
                  </div>
                )}
                {testResult.error && <div className="tiny" style={{ color: "var(--red)" }}>{testResult.error}</div>}
              </>
            )}
          </div>
        </div>
      )}

      <Modal
        open={knOpen}
        onClose={() => setKnOpen(false)}
        title={t("agent.addKbTitle")}
        description={t("agent.addKbSub")}
        footer={
          <>
            <button className="btn" onClick={() => setKnOpen(false)}>
              {t("common.cancel")}
            </button>
            <button className="btn btn-primary" onClick={addKnowledge} disabled={!kn.title || !kn.content}>
              {t("common.save")}
            </button>
          </>
        }
      >
        <Field label={t("agent.kbTitleField")}>
          <input className="input" value={kn.title} onChange={(e) => setKn({ ...kn, title: e.target.value })} />
        </Field>
        <Field label={t("agent.kbBody")}>
          <textarea
            className="textarea"
            style={{ minHeight: 160 }}
            value={kn.content}
            onChange={(e) => setKn({ ...kn, content: e.target.value })}
          />
        </Field>
      </Modal>
    </div>
  );
}
