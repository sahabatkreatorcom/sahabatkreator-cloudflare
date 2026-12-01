import React, { useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../App";
import { AreaChart, Avatar, Badge, Donut, EmptyState, Icon, PlatformIcon, Spinner } from "../ui";
import {
  formatCurrency,
  formatNumber,
  platformMeta,
  postStatusMeta,
  relativeTime,
  dealStageMeta,
  DEAL_STAGES,
} from "../lib/format";
import { useI18n } from "../lib/i18n";
import { locale } from "../lib/i18n-core";

interface DashData {
  kpis: {
    contacts: number;
    newContacts: number;
    contactsTrend: number;
    openConversations: number;
    inbound7d: number;
    outbound7d: number;
    inboundTrend: number;
    publishedPosts: number;
    scheduledPosts: number;
    pendingPosts: number;
    revenueWon: number;
    pipelineValue: number;
    aiRuns7d: number;
    aiEscalations7d: number;
    aiAutomationRate: number;
  };
  series: Array<{ day: string; inbound: number; outbound: number }>;
  byPlatform: Array<{ platform: string; n: number }>;
  recent: Array<any>;
  agent: { runs: number; avgLatencyMs: number; replied: number; escalated: number; tokens: number };
  pipeline: Array<{ stage: string; n: number; value: number }>;
  upcoming: Array<any>;
}

function Stat({
  label,
  value,
  icon,
  foot,
  trend,
}: {
  label: string;
  value: string;
  icon: string;
  foot?: React.ReactNode;
  trend?: number;
}) {
  return (
    <div className="stat">
      <div className="stat-label">
        <Icon name={icon} size={13} />
        {label}
      </div>
      <div className="stat-value">{value}</div>
      <div className="stat-foot">
        {trend !== undefined && trend !== 0 && (
          <span className={`trend ${trend > 0 ? "up" : "down"}`}>
            <Icon name={trend > 0 ? "arrowUp" : "arrowDown"} size={10} />
            {Math.abs(trend)}%
          </span>
        )}
        {foot}
      </div>
    </div>
  );
}

export default function Dashboard() {
  const { t } = useI18n();
  const { navigate } = useApp();
  const [data, setData] = useState<DashData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<DashData>("/api/dashboard")
      .then(setData)
      .catch((e) => setError(e.message));
  }, []);

  if (error) return <EmptyState icon="bolt" title={t("dash.loadError")} description={error} />;
  if (!data) return <Spinner label={t("dash.loading")} />;

  const k = data.kpis;
  const totalPlatform = data.byPlatform.reduce((n, p) => n + p.n, 0) || 1;

  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="stat-grid">
        <Stat
          label={t("dash.newContacts30")}
          value={formatNumber(k.newContacts)}
          icon="users"
          trend={k.contactsTrend}
          foot={<span>{t("dash.ofTotal", { n: formatNumber(k.contacts) })}</span>}
        />
        <Stat
          label={t("dash.openConversations")}
          value={formatNumber(k.openConversations)}
          icon="inbox"
          foot={
            <span>
              {t("dash.inOut", { in: formatNumber(k.inbound7d), out: formatNumber(k.outbound7d) })}
            </span>
          }
          trend={k.inboundTrend}
        />
        <Stat
          label={t("dash.scheduledPosts")}
          value={formatNumber(k.scheduledPosts)}
          icon="calendar"
          foot={
            <span>
              {t("dash.publishedPending", {
                published: formatNumber(k.publishedPosts),
                pending: k.pendingPosts,
              })}
            </span>
          }
        />
        <Stat
          label={t("dash.revenueWon")}
          value={formatCurrency(k.revenueWon)}
          icon="target"
          foot={<span>{t("dash.pipelineValue", { value: formatCurrency(k.pipelineValue) })}</span>}
        />
      </div>

      <div className="grid" style={{ gridTemplateColumns: "1.6fr 1fr" }}>
        <div className="card">
          <div className="card-header">
            <div>
              <div className="card-title">{t("dash.volume")}</div>
              <div className="tiny muted">{t("dash.last14")}</div>
            </div>
            <div className="row" style={{ gap: 14 }}>
              <span className="row tiny dim" style={{ gap: 5 }}>
                <span style={{ width: 14, height: 2, background: "var(--primary)", borderRadius: 2 }} />
                {t("dash.incoming")}
              </span>
              <span className="row tiny dim" style={{ gap: 5 }}>
                <span
                  style={{
                    width: 14,
                    height: 2,
                    background: "var(--accent)",
                    borderRadius: 2,
                    opacity: 0.85,
                  }}
                />
                {t("dash.outgoing")}
              </span>
            </div>
          </div>
          <div style={{ padding: "12px 14px 6px" }}>
            <AreaChart series={data.series} height={186} />
            <div className="row between" style={{ padding: "4px 6px 8px" }}>
              <span className="tiny muted">
                {new Date(data.series[0]?.day).toLocaleDateString(locale(), { day: "numeric", month: "short" })}
              </span>
              <span className="tiny muted">{t("common.today")}</span>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <div className="card-title">{t("common.channels")}</div>
            <button className="btn btn-ghost btn-sm" onClick={() => navigate("/channels")}>
              {t("dash.manage")}
            </button>
          </div>
          <div style={{ padding: 16 }}>
            <div className="row" style={{ gap: 16, alignItems: "center" }}>
              <Donut
                size={120}
                data={data.byPlatform.map((p) => ({
                  label: platformMeta(p.platform).label,
                  value: p.n,
                  color: platformMeta(p.platform).color,
                }))}
              />
              <div className="col" style={{ gap: 7, flex: 1 }}>
                {data.byPlatform.slice(0, 5).map((p) => (
                  <div className="row between" key={p.platform} style={{ gap: 8 }}>
                    <span className="row small dim" style={{ gap: 7 }}>
                      <span
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: 2,
                          background: platformMeta(p.platform).color,
                        }}
                      />
                      {platformMeta(p.platform).label}
                    </span>
                    <span className="small strong">{Math.round((p.n / totalPlatform) * 100)}%</span>
                  </div>
                ))}
                {!data.byPlatform.length && <span className="small muted">{t("dash.noConversations")}</span>}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: "1.6fr 1fr" }}>
        <div className="card">
          <div className="card-header">
            <div className="card-title">{t("dash.recentMessages")}</div>
            <button className="btn btn-ghost btn-sm" onClick={() => navigate("/inbox")}>
              {t("dash.openInbox")}
            </button>
          </div>
          <div>
            {data.recent.length === 0 && <EmptyState title={t("dash.noMessages")} icon="message" />}
            {data.recent.map((m) => (
              <div
                key={m.id}
                className="row"
                style={{ padding: "11px 16px", borderBottom: "1px solid var(--border)", gap: 10 }}
              >
                <PlatformIcon platform={m.platform ?? "manual"} size={26} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="row" style={{ gap: 6 }}>
                    <span className="small strong truncate">{m.contact_name ?? t("common.unknown")}</span>
                    {m.author_type === "ai" && <Badge tone="purple">AI</Badge>}
                    {m.direction === "incoming" && <Badge tone="blue">{t("dash.incomingTag")}</Badge>}
                  </div>
                  <div className="small muted truncate">{m.text}</div>
                </div>
                <span className="tiny muted" style={{ whiteSpace: "nowrap" }}>
                  {relativeTime(m.created_at)}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="col" style={{ gap: 16 }}>
          <div className="card card-pad">
            <div className="row between" style={{ marginBottom: 12 }}>
              <div className="row" style={{ gap: 7 }}>
                <Icon name="sparkles" size={15} style={{ color: "var(--accent)" }} />
                <span className="card-title">{t("nav.agent")}</span>
              </div>
              <Badge tone={data.agent.runs > 0 ? "green" : "gray"} dot>
                {data.agent.runs > 0 ? t("dash.agentActive") : t("dash.agentIdle")}
              </Badge>
            </div>
            <div className="row" style={{ gap: 18, marginBottom: 12 }}>
              <div>
                <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: "-0.03em" }}>
                  {k.aiAutomationRate}%
                </div>
                <div className="tiny muted">{t("dash.auto")}</div>
              </div>
              <div>
                <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: "-0.03em" }}>{k.aiRuns7d}</div>
                <div className="tiny muted">{t("dash.replies7d")}</div>
              </div>
              <div>
                <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: "-0.03em" }}>
                  {data.agent.avgLatencyMs > 0 ? `${(data.agent.avgLatencyMs / 1000).toFixed(1)}s` : "—"}
                </div>
                <div className="tiny muted">{t("dash.latency")}</div>
              </div>
            </div>
            <div className="tiny muted">{t("dash.escalations", { n: k.aiEscalations7d })}</div>
            <button className="btn btn-sm" style={{ marginTop: 12 }} onClick={() => navigate("/agent")}>
              <Icon name="wand" size={13} /> {t("dash.openAgent")}
            </button>
          </div>

          <div className="card">
            <div className="card-header">
              <div className="card-title">{t("dash.pipeline")}</div>
              <button className="btn btn-ghost btn-sm" onClick={() => navigate("/contacts")}>
                {t("common.details")}
              </button>
            </div>
            <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
              {DEAL_STAGES.map((stage) => {
                const row = data.pipeline.find((p) => p.stage === stage);
                const max = Math.max(1, ...data.pipeline.map((p) => p.n));
                return (
                  <div key={stage}>
                    <div className="row between" style={{ marginBottom: 4 }}>
                      <span className="small dim">{dealStageMeta(stage).label}</span>
                      <span className="tiny muted">
                        {row?.n ?? 0} · {formatCurrency(row?.value ?? 0)}
                      </span>
                    </div>
                    <div style={{ height: 5, background: "rgba(255,255,255,0.06)", borderRadius: 3 }}>
                      <div
                        style={{
                          width: `${((row?.n ?? 0) / max) * 100}%`,
                          height: "100%",
                          borderRadius: 3,
                          background: "var(--primary)",
                          opacity: 0.75,
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div className="card-title">{t("dash.upcoming")}</div>
          <button className="btn btn-ghost btn-sm" onClick={() => navigate("/calendar")}>
            {t("nav.calendar")}
          </button>
        </div>
        {data.upcoming.length === 0 ? (
          <EmptyState icon="calendar" title={t("dash.noUpcoming")} />
        ) : (
          data.upcoming.map((p) => {
            const st = postStatusMeta(p.status);
            return (
              <div
                key={p.id}
                className="row"
                style={{ padding: "11px 16px", borderBottom: "1px solid var(--border)", gap: 10 }}
              >
                <div className="row" style={{ gap: 4 }}>
                  {(p.platforms ?? []).slice(0, 3).map((target: any, i: number) => (
                    <PlatformIcon key={i} platform={target.platform} size={22} />
                  ))}
                </div>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="small strong truncate">{p.title ?? t("posts.untitled")}</div>
                  <div className="tiny muted truncate">{p.content?.slice(0, 90)}</div>
                </div>
                <Badge tone={st.tone}>{st.label}</Badge>
                <span className="tiny muted" style={{ whiteSpace: "nowrap", minWidth: 78, textAlign: "right" }}>
                  {p.scheduled_for
                    ? new Date(p.scheduled_for).toLocaleDateString(locale(), {
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })
                    : "—"}
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
