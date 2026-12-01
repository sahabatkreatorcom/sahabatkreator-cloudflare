import React, { useCallback, useEffect, useState } from "react";
import { api, apiPatch, apiPost } from "../api";
import { Avatar, Badge, EmptyState, Icon, Modal, Spinner, useToast } from "../ui";
import { formatCurrency, relativeTime, stageMeta, CONTACT_STAGES } from "../lib/format";
import { useI18n } from "../lib/i18n";

interface Contact {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  stage: string;
  score: number;
  sentiment: string | null;
  source: string | null;
  tags: string[];
  last_seen_at: string | null;
  created_at: string;
}

export default function Contacts() {
  const { t } = useI18n();
  const toast = useToast();
  const [view, setView] = useState<"table" | "pipeline">("table");
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [query, setQuery] = useState("");
  const [stage, setStage] = useState("");
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<any>(null);
  const [pipeline, setPipeline] = useState<any[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", phone: "", company: "", stage: "lead" });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: "100" });
      if (query) params.set("q", query);
      if (stage) params.set("stage", stage);
      const data = await api<{ contacts: Contact[]; total: number; counts: Record<string, number> }>(
        `/api/contacts?${params.toString()}`,
      );
      setContacts(data.contacts);
      setTotal(data.total);
      setCounts(data.counts);
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setLoading(false);
    }
  }, [query, stage, toast]);

  const loadPipeline = useCallback(async () => {
    try {
      const data = await api<{ stages: any[] }>("/api/contacts/pipeline");
      setPipeline(data.stages);
    } catch (err: any) {
      toast.push(err.message, "error");
    }
  }, [toast]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (view === "pipeline") loadPipeline();
  }, [view, loadPipeline]);

  const openDetail = async (id: string) => {
    try {
      const data = await api<any>(`/api/contacts/${id}`);
      setSelected(data);
    } catch (err: any) {
      toast.push(err.message, "error");
    }
  };

  const create = async () => {
    setSaving(true);
    try {
      await apiPost("/api/contacts", form);
      toast.push(t("contacts.created"), "success");
      setCreateOpen(false);
      setForm({ name: "", email: "", phone: "", company: "", stage: "lead" });
      load();
      if (view === "pipeline") loadPipeline();
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const moveStage = async (contactId: string, next: string) => {
    await apiPatch(`/api/contacts/${contactId}`, { stage: next });
    toast.push(t("contacts.stageUpdated"), "success");
    load();
    loadPipeline();
    if (selected?.contact?.id === contactId) openDetail(contactId);
  };

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <div className="search" style={{ maxWidth: 300 }}>
          <Icon name="search" size={14} />
          <input
            className="input"
            placeholder={t("contacts.searchPlaceholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <select className="select" style={{ width: 150 }} value={stage} onChange={(e) => setStage(e.target.value)}>
          <option value="">{t("contacts.allStages")}</option>
          {CONTACT_STAGES.map((s) => (
            <option key={s} value={s}>
              {stageMeta(s).label}
            </option>
          ))}
        </select>
        <div className="segmented">
          <button className={view === "table" ? "active" : ""} onClick={() => setView("table")}>
            {t("contacts.viewTable")}
          </button>
          <button className={view === "pipeline" ? "active" : ""} onClick={() => setView("pipeline")}>
            {t("contacts.viewPipeline")}
          </button>
        </div>
        <div className="spacer" />
        <span className="small muted">{t("contacts.count", { n: total })}</span>
        <button className="btn btn-primary btn-sm" onClick={() => setCreateOpen(true)}>
          <Icon name="plus" size={14} /> {t("contacts.new")}
        </button>
      </div>

      {view === "table" && (
        <div className="card" style={{ overflow: "hidden" }}>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{t("common.contact")}</th>
                  <th>{t("contacts.colStage")}</th>
                  <th>{t("contacts.colScore")}</th>
                  <th>{t("common.tags")}</th>
                  <th>{t("contacts.colSource")}</th>
                  <th>{t("contacts.colLastSeen")}</th>
                </tr>
              </thead>
              <tbody>
                {loading && (
                  <tr>
                    <td colSpan={6}>
                      <Spinner />
                    </td>
                  </tr>
                )}
                {!loading && contacts.length === 0 && (
                  <tr>
                    <td colSpan={6}>
                      <EmptyState
                        icon="users"
                        title={t("contacts.emptyTitle")}
                        description={t("contacts.emptyBody")}
                      />
                    </td>
                  </tr>
                )}
                {contacts.map((c) => {
                  const meta = stageMeta(c.stage);
                  return (
                    <tr key={c.id} onClick={() => openDetail(c.id)}>
                      <td>
                        <div className="row" style={{ gap: 9 }}>
                          <Avatar name={c.name} size="sm" />
                          <div style={{ minWidth: 0 }}>
                            <div className="cell-main truncate">{c.name ?? t("common.unknown")}</div>
                            <div className="cell-sub truncate">{c.email ?? c.phone ?? c.company ?? "—"}</div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                      </td>
                      <td>
                        <div className="row" style={{ gap: 6 }}>
                          <div style={{ width: 34, height: 4, background: "rgba(255,255,255,.08)", borderRadius: 3 }}>
                            <div
                              style={{
                                width: `${Math.min(100, c.score)}%`,
                                height: "100%",
                                borderRadius: 3,
                                background:
                                  c.score > 70 ? "var(--green)" : c.score > 40 ? "var(--amber)" : "var(--muted)",
                              }}
                            />
                          </div>
                          <span className="tiny muted">{c.score}</span>
                        </div>
                      </td>
                      <td>
                        <div className="row wrap" style={{ gap: 4 }}>
                          {c.tags.slice(0, 2).map((tag) => (
                            <span className="chip" key={tag}>
                              {tag}
                            </span>
                          ))}
                          {c.tags.length > 2 && <span className="tiny muted">+{c.tags.length - 2}</span>}
                        </div>
                      </td>
                      <td className="small muted">{c.source ?? "—"}</td>
                      <td className="small muted">{relativeTime(c.last_seen_at ?? c.created_at)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {view === "pipeline" && (
        <div className="kanban">
          {pipeline.map((col) => {
            const meta = stageMeta(col.stage);
            return (
              <div className="kanban-col" key={col.stage}>
                <div className="kanban-head">
                  <span>
                    {meta.label} <span className="muted">({col.contacts.length})</span>
                  </span>
                  <Badge tone={meta.tone}>{meta.label}</Badge>
                </div>
                <div className="kanban-body">
                  {col.contacts.length === 0 && (
                    <div className="tiny muted center" style={{ padding: 12 }}>
                      {t("contacts.emptyCol")}
                    </div>
                  )}
                  {col.contacts.map((c: any) => (
                    <div className="kanban-card" key={c.id} onClick={() => openDetail(c.id)}>
                      <div className="row between" style={{ marginBottom: 6 }}>
                        <span className="small strong truncate">{c.name}</span>
                        <span className="tiny muted">{c.score}</span>
                      </div>
                      <div className="tiny muted truncate">{c.company ?? "—"}</div>
                      {c.open_value > 0 && (
                        <div className="tiny" style={{ color: "var(--accent)", marginTop: 5 }}>
                          {formatCurrency(c.open_value)} · {t("contacts.dealsCount", { n: c.open_deals })}
                        </div>
                      )}
                      <div className="row wrap" style={{ gap: 3, marginTop: 6 }}>
                        {(c.tags ?? []).slice(0, 2).map((tag: string) => (
                          <span className="chip" key={tag} style={{ fontSize: 10 }}>
                            {tag}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={t("contacts.new")}
        description={t("contacts.createSub")}
        footer={
          <>
            <button className="btn" onClick={() => setCreateOpen(false)}>
              {t("common.cancel")}
            </button>
            <button className="btn btn-primary" onClick={create} disabled={saving || !form.name}>
              {saving ? <div className="spinner" /> : <Icon name="check" size={14} />} {t("common.save")}
            </button>
          </>
        }
      >
        <div className="grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
          <div className="field">
            <label>{t("common.name")}</label>
            <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div className="field">
            <label>{t("contacts.company")}</label>
            <input
              className="input"
              value={form.company}
              onChange={(e) => setForm({ ...form, company: e.target.value })}
            />
          </div>
          <div className="field">
            <label>{t("common.email")}</label>
            <input
              className="input"
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </div>
          <div className="field">
            <label>{t("contacts.phone")}</label>
            <input className="input" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          </div>
        </div>
        <div className="field">
          <label>{t("contacts.stage")}</label>
          <select className="select" value={form.stage} onChange={(e) => setForm({ ...form, stage: e.target.value })}>
            {CONTACT_STAGES.map((s) => (
              <option key={s} value={s}>
                {stageMeta(s).label}
              </option>
            ))}
          </select>
        </div>
      </Modal>

      <Modal
        open={!!selected}
        onClose={() => setSelected(null)}
        title={selected?.contact?.name ?? t("common.contact")}
        description={selected?.contact?.company ?? selected?.contact?.email ?? ""}
        wide
        footer={
          <button className="btn" onClick={() => setSelected(null)}>
            {t("common.close")}
          </button>
        }
      >
        {selected && (
          <>
            <div className="row wrap" style={{ gap: 6 }}>
              {CONTACT_STAGES.map((s) => (
                <button
                  key={s}
                  className={`btn btn-sm ${selected.contact.stage === s ? "btn-primary" : ""}`}
                  onClick={() => moveStage(selected.contact.id, s)}
                >
                  {stageMeta(s).label}
                </button>
              ))}
            </div>

            <div className="grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
              <div className="card card-pad">
                <div className="panel-label">{t("contacts.identity")}</div>
                <div className="kv">
                  <span>{t("common.email")}</span>
                  <span>{selected.contact.email ?? "—"}</span>
                </div>
                <div className="kv">
                  <span>{t("contacts.phone")}</span>
                  <span>{selected.contact.phone ?? "—"}</span>
                </div>
                <div className="kv">
                  <span>{t("contacts.colScore")}</span>
                  <span>{selected.contact.score}</span>
                </div>
                <div className="kv">
                  <span>{t("contacts.colSource")}</span>
                  <span>{selected.contact.source ?? "—"}</span>
                </div>
                <div className="row wrap" style={{ gap: 4, marginTop: 8 }}>
                  {(selected.identities ?? []).map((i: any) => (
                    <span className="chip" key={i.external_id}>
                      {i.platform}: {i.username ?? i.external_id}
                    </span>
                  ))}
                </div>
              </div>

              <div className="card card-pad">
                <div className="panel-label">{t("contacts.deals")}</div>
                {(selected.deals ?? []).length === 0 && <div className="tiny muted">{t("contacts.noDeals")}</div>}
                {(selected.deals ?? []).map((d: any) => (
                  <div className="kv" key={d.id}>
                    <span className="truncate">{d.title}</span>
                    <span>{formatCurrency(d.value)}</span>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <div className="panel-label">{t("contacts.activity")}</div>
              {(selected.messages ?? []).slice(-8).map((m: any) => (
                <div
                  key={m.id}
                  className="row"
                  style={{ gap: 8, padding: "7px 0", borderBottom: "1px solid var(--border)" }}
                >
                  <Badge tone={m.direction === "incoming" ? "blue" : m.author_type === "ai" ? "purple" : "gray"}>
                    {m.direction === "incoming"
                      ? t("contacts.incoming")
                      : m.author_type === "ai"
                        ? "AI"
                        : t("contacts.outgoing")}
                  </Badge>
                  <span className="small dim truncate" style={{ flex: 1 }}>
                    {m.text}
                  </span>
                  <span className="tiny muted">{relativeTime(m.created_at)}</span>
                </div>
              ))}
              {!(selected.messages ?? []).length && <div className="tiny muted">{t("contacts.noMessages")}</div>}
            </div>
          </>
        )}
      </Modal>
    </div>
  );
}
