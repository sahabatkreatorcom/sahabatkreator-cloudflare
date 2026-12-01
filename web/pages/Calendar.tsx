import React, { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import Composer, { type PostDraft } from "../components/Composer";
import { Badge, EmptyState, Icon, Spinner, useToast } from "../ui";
import { monthMatrix, postStatusMeta, sameDay } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { locale } from "../lib/i18n-core";

const DOW_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

export default function CalendarPage() {
  const { t } = useI18n();
  const toast = useToast();
  const today = new Date();
  const [cursor, setCursor] = useState({ year: today.getFullYear(), month: today.getMonth() });
  const [posts, setPosts] = useState<any[]>([]);
  const [drafts, setDrafts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [composerOpen, setComposerOpen] = useState(false);
  const [editing, setEditing] = useState<PostDraft | null>(null);
  const [defaultDate, setDefaultDate] = useState<string | undefined>();

  const cells = useMemo(() => monthMatrix(cursor.year, cursor.month), [cursor]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const from = new Date(cursor.year, cursor.month, 1).toISOString().slice(0, 10);
      const to = new Date(cursor.year, cursor.month + 1, 0).toISOString().slice(0, 10);
      const data = await api<{ posts: any[]; drafts: any[] }>(`/api/posts/calendar?from=${from}&to=${to}`);
      setPosts(data.posts);
      setDrafts(data.drafts);
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setLoading(false);
    }
  }, [cursor, toast]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const open = () => {
      setEditing(null);
      setDefaultDate(undefined);
      setComposerOpen(true);
    };
    window.addEventListener("sk:new-post", open);
    return () => window.removeEventListener("sk:new-post", open);
  }, []);

  const byDay = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const p of posts) {
      if (!p.scheduledFor) continue;
      const key = new Date(p.scheduledFor).toDateString();
      map.set(key, [...(map.get(key) ?? []), p]);
    }
    return map;
  }, [posts]);

  const openNew = (date?: Date) => {
    setEditing(null);
    setDefaultDate(
      date
        ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
        : undefined,
    );
    setComposerOpen(true);
  };

  const openEdit = (post: any) => {
    setEditing({
      id: post.id,
      title: post.title,
      content: post.content,
      platforms: post.platforms,
      media: post.media,
      scheduledFor: post.scheduledFor,
      requiresApproval: post.requiresApproval,
      status: post.status,
    });
    setDefaultDate(undefined);
    setComposerOpen(true);
  };

  const monthLabel = new Date(cursor.year, cursor.month).toLocaleDateString(locale(), {
    month: "long",
    year: "numeric",
  });

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <button
          className="btn btn-sm btn-icon"
          onClick={() =>
            setCursor((c) => (c.month === 0 ? { year: c.year - 1, month: 11 } : { ...c, month: c.month - 1 }))
          }
        >
          <Icon name="chevronLeft" size={15} />
        </button>
        <div className="strong" style={{ minWidth: 150, textTransform: "capitalize" }}>
          {monthLabel}
        </div>
        <button
          className="btn btn-sm btn-icon"
          onClick={() =>
            setCursor((c) => (c.month === 11 ? { year: c.year + 1, month: 0 } : { ...c, month: c.month + 1 }))
          }
        >
          <Icon name="chevronRight" size={15} />
        </button>
        <button
          className="btn btn-sm btn-ghost"
          onClick={() => setCursor({ year: today.getFullYear(), month: today.getMonth() })}
        >
          {t("common.today")}
        </button>
        <div className="spacer" />
        <div className="row tiny muted cal-legend" style={{ gap: 12 }}>
          <span className="row" style={{ gap: 4 }}>
            <span className="dot" style={{ background: "var(--green)" }} /> {t("post.status.published")}
          </span>
          <span className="row" style={{ gap: 4 }}>
            <span className="dot" style={{ background: "var(--primary)" }} /> {t("post.status.scheduled")}
          </span>
          <span className="row" style={{ gap: 4 }}>
            <span className="dot" style={{ background: "var(--amber)" }} /> {t("post.status.pending_approval")}
          </span>
        </div>
        <button className="btn btn-primary btn-sm" onClick={() => openNew()}>
          <Icon name="plus" size={14} /> {t("cal.newContent")}
        </button>
      </div>

      {loading && <Spinner label={t("cal.loading")} />}

      <div className="calendar">
        {DOW_KEYS.map((d) => (
          <div className="cal-dow" key={d}>
            {t(`cal.dow.${d}`)}
          </div>
        ))}
        {cells.map((date, i) => {
          const inMonth = date.getMonth() === cursor.month;
          const items = byDay.get(date.toDateString()) ?? [];
          return (
            <div
              key={i}
              className={`cal-day ${inMonth ? "" : "out"} ${sameDay(date, today) ? "today" : ""}`}
              onClick={() => openNew(date)}
            >
              <div className="cal-num">{date.getDate()}</div>
              {items.slice(0, 3).map((p) => (
                <div
                  key={p.id}
                  className={`cal-post ${p.status}`}
                  title={p.content}
                  onClick={(e) => {
                    e.stopPropagation();
                    openEdit(p);
                  }}
                >
                  {p.title ?? p.content?.slice(0, 24)}
                </div>
              ))}
              {items.length > 3 && <div className="tiny muted">{t("cal.more", { n: items.length - 3 })}</div>}
            </div>
          );
        })}
      </div>

      <div className="grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
        <div className="card">
          <div className="card-header">
            <div className="card-title">{t("cal.draftsTitle")}</div>
            <Badge tone="gray">{drafts.length}</Badge>
          </div>
          {drafts.length === 0 && <EmptyState icon="edit" title={t("cal.noDrafts")} />}
          {drafts.slice(0, 6).map((p) => (
            <div
              key={p.id}
              className="row"
              style={{ padding: "10px 16px", borderBottom: "1px solid var(--border)", gap: 10, cursor: "pointer" }}
              onClick={() => openEdit(p)}
            >
              <Icon name="edit" size={14} style={{ color: "var(--muted)" }} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="small strong truncate">{p.title ?? t("posts.untitled")}</div>
                <div className="tiny muted truncate">{p.content?.slice(0, 80)}</div>
              </div>
              <Icon name="chevronRight" size={14} style={{ color: "var(--muted)" }} />
            </div>
          ))}
        </div>

        <div className="card">
          <div className="card-header">
            <div className="card-title">{t("cal.monthTitle")}</div>
          </div>
          <div className="card-pad col" style={{ gap: 10 }}>
            {Object.entries(
              posts.reduce<Record<string, number>>((acc, p) => {
                acc[p.status] = (acc[p.status] ?? 0) + 1;
                return acc;
              }, {}),
            ).map(([status, n]) => {
              const meta = postStatusMeta(status);
              return (
                <div className="row between" key={status}>
                  <Badge tone={meta.tone}>{meta.label}</Badge>
                  <span className="small strong">{n}</span>
                </div>
              );
            })}
            {posts.length === 0 && <div className="tiny muted">{t("cal.emptyMonth")}</div>}
          </div>
        </div>
      </div>

      <Composer
        open={composerOpen}
        onClose={() => setComposerOpen(false)}
        onSaved={load}
        initial={editing}
        defaultDate={defaultDate}
      />
    </div>
  );
}
