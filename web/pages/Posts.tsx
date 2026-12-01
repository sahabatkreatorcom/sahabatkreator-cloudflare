import React, { useCallback, useEffect, useState } from "react";
import { api, apiDelete } from "../api";
import Composer, { type PostDraft } from "../components/Composer";
import { Badge, EmptyState, Icon, PlatformIcon, Spinner, useToast } from "../ui";
import { formatDateTime, postStatusMeta } from "../lib/format";
import { useI18n } from "../lib/i18n";

const TABS = ["all", "scheduled", "pending_approval", "published", "draft", "failed"] as const;

export default function Posts() {
  const { t } = useI18n();
  const toast = useToast();
  const [tab, setTab] = useState<string>("all");
  const [posts, setPosts] = useState<any[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [composerOpen, setComposerOpen] = useState(false);
  const [editing, setEditing] = useState<PostDraft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<{ posts: any[]; counts: Record<string, number> }>(
        `/api/posts?status=${tab}&limit=100`,
      );
      setPosts(data.posts);
      setCounts(data.counts);
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setLoading(false);
    }
  }, [tab, toast]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const open = () => {
      setEditing(null);
      setComposerOpen(true);
    };
    window.addEventListener("sk:new-post", open);
    return () => window.removeEventListener("sk:new-post", open);
  }, []);

  const act = async (id: string, action: string) => {
    setBusy(id);
    try {
      if (action === "delete") {
        await apiDelete(`/api/posts/${id}`);
        toast.push(t("posts.deleted"), "success");
      } else {
        const res = await api<{ ok?: boolean; status?: string }>(`/api/posts/${id}/${action}`, { method: "POST" });
        const message =
          action === "approve"
            ? t("posts.approved")
            : action === "publish"
              ? res.status === "published"
                ? t("posts.publishedToast")
                : t("posts.statusToast", { status: res.status ?? "" })
              : action === "retry"
                ? t("posts.retrying")
                : action === "duplicate"
                  ? t("posts.duplicated")
                  : t("common.success");
        toast.push(message, "success");
      }
      load();
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setBusy(null);
    }
  };

  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const tabLabel = (key: string) => (key === "all" ? t("common.all") : t(`post.status.${key}`));

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <div className="segmented">
          {TABS.map((key) => (
            <button key={key} className={tab === key ? "active" : ""} onClick={() => setTab(key)}>
              {tabLabel(key)}
              {key !== "all" && counts[key] ? ` ${counts[key]}` : ""}
            </button>
          ))}
        </div>
        <div className="spacer" />
        <span className="small muted">{t("posts.count", { n: total })}</span>
      </div>

      <div className="card" style={{ overflow: "hidden" }}>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t("posts.colContent")}</th>
                <th>{t("common.channel")}</th>
                <th>{t("common.status")}</th>
                <th>{t("posts.colSchedule")}</th>
                <th style={{ width: 150 }}>{t("common.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {loading && (
                <tr>
                  <td colSpan={5}>
                    <Spinner />
                  </td>
                </tr>
              )}
              {!loading && posts.length === 0 && (
                <tr>
                  <td colSpan={5}>
                    <EmptyState icon="send" title={t("posts.emptyTitle")} description={t("posts.emptyBody")} />
                  </td>
                </tr>
              )}
              {posts.map((p) => {
                const st = postStatusMeta(p.status);
                return (
                  <tr key={p.id}>
                    <td style={{ maxWidth: 380 }}>
                      <div className="cell-main truncate">{p.title ?? t("posts.untitled")}</div>
                      <div className="cell-sub truncate">{p.content?.slice(0, 100)}</div>
                      {p.error && (
                        <div className="tiny" style={{ color: "var(--red)", marginTop: 3 }}>
                          {p.error.slice(0, 120)}
                        </div>
                      )}
                    </td>
                    <td>
                      <div className="row" style={{ gap: 4 }}>
                        {(p.platforms ?? []).slice(0, 4).map((target: any, i: number) => (
                          <PlatformIcon key={i} platform={target.platform} size={20} />
                        ))}
                        {(p.platforms ?? []).length === 0 && <span className="tiny muted">—</span>}
                      </div>
                    </td>
                    <td>
                      <Badge tone={st.tone}>{st.label}</Badge>
                      {p.requiresApproval && p.status === "pending_approval" && (
                        <div className="tiny muted" style={{ marginTop: 3 }}>
                          {t("posts.needsAdmin")}
                        </div>
                      )}
                    </td>
                    <td className="small muted" style={{ whiteSpace: "nowrap" }}>
                      {formatDateTime(p.scheduledFor)}
                    </td>
                    <td>
                      <div className="row" style={{ gap: 4 }}>
                        {p.status === "pending_approval" && (
                          <button className="btn btn-sm" onClick={() => act(p.id, "approve")} disabled={busy === p.id}>
                            {t("common.approve")}
                          </button>
                        )}
                        {["draft", "scheduled", "failed", "partial"].includes(p.status) && (
                          <button
                            className="btn btn-sm btn-primary"
                            onClick={() => act(p.id, p.status === "failed" || p.status === "partial" ? "retry" : "publish")}
                            disabled={busy === p.id}
                          >
                            {busy === p.id ? (
                              <div className="spinner" />
                            ) : p.status === "failed" ? (
                              t("common.retry")
                            ) : (
                              t("posts.send")
                            )}
                          </button>
                        )}
                        <button
                          className="btn btn-sm btn-ghost btn-icon"
                          title={t("common.edit")}
                          onClick={() => {
                            setEditing({
                              id: p.id,
                              title: p.title,
                              content: p.content,
                              platforms: p.platforms,
                              media: p.media,
                              scheduledFor: p.scheduledFor,
                              requiresApproval: p.requiresApproval,
                              status: p.status,
                            });
                            setComposerOpen(true);
                          }}
                        >
                          <Icon name="edit" size={13} />
                        </button>
                        <button
                          className="btn btn-sm btn-ghost btn-icon"
                          title={t("common.duplicate")}
                          onClick={() => act(p.id, "duplicate")}
                          disabled={busy === p.id}
                        >
                          <Icon name="copy" size={13} />
                        </button>
                        <button
                          className="btn btn-sm btn-ghost btn-icon"
                          title={t("common.delete")}
                          onClick={() => {
                            if (confirm(t("posts.deleteConfirm"))) act(p.id, "delete");
                          }}
                          disabled={busy === p.id}
                        >
                          <Icon name="trash" size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <Composer open={composerOpen} onClose={() => setComposerOpen(false)} onSaved={load} initial={editing} />
    </div>
  );
}
