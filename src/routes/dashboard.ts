import { Hono } from "hono";
import type { Env, Variables } from "../types";
import { all, one, parseJson, toIso } from "../lib/db";
import { requireAuth } from "../lib/auth";

const dashboard = new Hono<{ Bindings: Env; Variables: Variables }>();
dashboard.use("*", requireAuth);

dashboard.get("/", async (c) => {
  const { tenant } = c.get("auth");
  const db = c.env.DB;

  const [kpi, previous, series, byPlatform, recent, agentPerf, pipeline, upcoming] =
    await Promise.all([
      one<any>(
        db,
        `SELECT
          (SELECT COUNT(*) FROM contacts WHERE tenant_id = ?) AS contacts,
          (SELECT COUNT(*) FROM contacts WHERE tenant_id = ? AND created_at >= datetime('now','-30 days')) AS new_contacts,
          (SELECT COUNT(*) FROM conversations WHERE tenant_id = ? AND status != 'closed') AS open_conversations,
          (SELECT COUNT(*) FROM messages WHERE tenant_id = ? AND direction = 'incoming' AND created_at >= datetime('now','-7 days')) AS inbound_7d,
          (SELECT COUNT(*) FROM messages WHERE tenant_id = ? AND direction = 'outgoing' AND created_at >= datetime('now','-7 days')) AS outbound_7d,
          (SELECT COUNT(*) FROM posts WHERE tenant_id = ? AND status = 'published') AS published_posts,
          (SELECT COUNT(*) FROM posts WHERE tenant_id = ? AND status = 'scheduled') AS scheduled_posts,
          (SELECT COUNT(*) FROM posts WHERE tenant_id = ? AND status = 'pending_approval') AS pending_posts,
          (SELECT COALESCE(SUM(value),0) FROM deals WHERE tenant_id = ? AND stage = 'won') AS revenue_won,
          (SELECT COALESCE(SUM(value),0) FROM deals WHERE tenant_id = ? AND stage NOT IN ('won','lost')) AS pipeline_value,
          (SELECT COUNT(*) FROM ai_runs WHERE tenant_id = ? AND created_at >= datetime('now','-7 days')) AS ai_runs_7d,
          (SELECT COUNT(*) FROM ai_runs WHERE tenant_id = ? AND outcome = 'escalated' AND created_at >= datetime('now','-7 days')) AS ai_escalations_7d`,
        tenant.id,
        tenant.id,
        tenant.id,
        tenant.id,
        tenant.id,
        tenant.id,
        tenant.id,
        tenant.id,
        tenant.id,
        tenant.id,
        tenant.id,
        tenant.id,
      ),
      one<any>(
        db,
        `SELECT
          (SELECT COUNT(*) FROM messages WHERE tenant_id = ? AND direction = 'incoming' AND created_at BETWEEN datetime('now','-14 days') AND datetime('now','-7 days')) AS inbound_prev,
          (SELECT COUNT(*) FROM contacts WHERE tenant_id = ? AND created_at BETWEEN datetime('now','-60 days') AND datetime('now','-30 days')) AS contacts_prev`,
        tenant.id,
        tenant.id,
      ),
      all<{ day: string; inbound: number; outbound: number }>(
        db,
        `SELECT date(created_at) AS day,
                SUM(CASE WHEN direction='incoming' THEN 1 ELSE 0 END) AS inbound,
                SUM(CASE WHEN direction='outgoing' THEN 1 ELSE 0 END) AS outbound
         FROM messages
         WHERE tenant_id = ? AND created_at >= datetime('now','-14 days')
         GROUP BY date(created_at) ORDER BY day ASC`,
        tenant.id,
      ),
      all<{ platform: string; n: number }>(
        db,
        `SELECT platform, COUNT(*) AS n FROM conversations
         WHERE tenant_id = ? GROUP BY platform ORDER BY n DESC LIMIT 8`,
        tenant.id,
      ),
      all<any>(
        db,
        `SELECT m.id, m.text, m.direction, m.author_type, m.created_at, m.conversation_id,
                c.name AS contact_name, cv.platform
         FROM messages m
         LEFT JOIN conversations cv ON cv.id = m.conversation_id
         LEFT JOIN contacts c ON c.id = cv.contact_id
         WHERE m.tenant_id = ? ORDER BY m.created_at DESC LIMIT 8`,
        tenant.id,
      ),
      one<any>(
        db,
        `SELECT COUNT(*) AS runs,
                COALESCE(AVG(latency_ms),0) AS avg_latency,
                SUM(CASE WHEN outcome='replied' THEN 1 ELSE 0 END) AS replied,
                SUM(CASE WHEN outcome='escalated' THEN 1 ELSE 0 END) AS escalated,
                COALESCE(SUM(input_tokens+output_tokens),0) AS tokens
         FROM ai_runs WHERE tenant_id = ? AND created_at >= datetime('now','-30 days')`,
        tenant.id,
      ),
      all<{ stage: string; n: number; value: number }>(
        db,
        `SELECT stage, COUNT(*) AS n, COALESCE(SUM(value),0) AS value
         FROM deals WHERE tenant_id = ? GROUP BY stage`,
        tenant.id,
      ),
      all<any>(
        db,
        `SELECT id, title, content, status, scheduled_for, platforms
         FROM posts WHERE tenant_id = ? AND status IN ('scheduled','pending_approval')
           AND scheduled_for IS NOT NULL
         ORDER BY scheduled_for ASC LIMIT 5`,
        tenant.id,
      ),
    ]);

  const pct = (curr: number, prev: number) => (prev > 0 ? Math.round(((curr - prev) / prev) * 100) : curr > 0 ? 100 : 0);

  // Fill missing days so the chart has a continuous axis.
  const days: Array<{ day: string; inbound: number; outbound: number }> = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10);
    const found = series.find((s) => s.day === d);
    days.push({ day: d, inbound: found?.inbound ?? 0, outbound: found?.outbound ?? 0 });
  }

  const aiRuns = agentPerf?.runs ?? 0;

  return c.json({
    kpis: {
      contacts: kpi?.contacts ?? 0,
      newContacts: kpi?.new_contacts ?? 0,
      contactsTrend: pct(kpi?.new_contacts ?? 0, previous?.contacts_prev ?? 0),
      openConversations: kpi?.open_conversations ?? 0,
      inbound7d: kpi?.inbound_7d ?? 0,
      outbound7d: kpi?.outbound_7d ?? 0,
      inboundTrend: pct(kpi?.inbound_7d ?? 0, previous?.inbound_prev ?? 0),
      publishedPosts: kpi?.published_posts ?? 0,
      scheduledPosts: kpi?.scheduled_posts ?? 0,
      pendingPosts: kpi?.pending_posts ?? 0,
      revenueWon: kpi?.revenue_won ?? 0,
      pipelineValue: kpi?.pipeline_value ?? 0,
      aiRuns7d: kpi?.ai_runs_7d ?? 0,
      aiEscalations7d: kpi?.ai_escalations_7d ?? 0,
      aiAutomationRate: aiRuns > 0 ? Math.round(((agentPerf.replied ?? 0) / aiRuns) * 100) : 0,
    },
    series: days,
    byPlatform,
    recent: recent.map((m) => ({ ...m, created_at: toIso(m.created_at) })),
    agent: {
      runs: aiRuns,
      avgLatencyMs: Math.round(agentPerf?.avg_latency ?? 0),
      replied: agentPerf?.replied ?? 0,
      escalated: agentPerf?.escalated ?? 0,
      tokens: agentPerf?.tokens ?? 0,
    },
    pipeline,
    upcoming: upcoming.map((p) => ({ ...p, platforms: parseJson(p.platforms, []), scheduled_for: toIso(p.scheduled_for) })),
  });
});

/** Activity feed for the dashboard right column. */
dashboard.get("/activity", async (c) => {
  const { tenant } = c.get("auth");
  const rows = await all<any>(
    c.env.DB,
    `SELECT a.id, a.action, a.target, a.meta, a.created_at, u.name AS user_name
     FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
     WHERE a.tenant_id = ? ORDER BY a.created_at DESC LIMIT 20`,
    tenant.id,
  );
  return c.json({ activity: rows.map((r) => ({ ...r, meta: parseJson(r.meta, {}) })) });
});

export default dashboard;
