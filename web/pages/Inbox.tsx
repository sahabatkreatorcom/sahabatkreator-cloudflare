import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, apiPatch } from "../api";
import { useApp } from "../App";
import { Avatar, Badge, EmptyState, Icon, PlatformIcon, Spinner, Toggle, useToast } from "../ui";
import { relativeTime, stageMeta } from "../lib/format";
import { useI18n } from "../lib/i18n";
import SavedReplies from "../components/SavedReplies";

interface Conv {
  id: string;
  platform: string;
  status: string;
  unreadCount: number;
  aiEnabled: boolean;
  aiPausedReason: string | null;
  preview: string;
  lastMessageAt: string;
  assigneeId: string | null;
  assigneeName: string | null;
  contact: { id: string; name: string; avatarUrl: string | null; stage: string; score: number; tags: string[] };
  channel: { username: string; name: string };
}

interface Message {
  id: string;
  direction: string;
  authorType: string;
  text: string;
  status: string;
  error: string | null;
  isInternal: boolean;
  createdAt: string;
}

const FILTERS = ["all", "open", "pending", "closed"] as const;

export default function Inbox() {
  const { t } = useI18n();
  const { me } = useApp();
  const toast = useToast();

  const [conversations, setConversations] = useState<Conv[]>([]);
  const [counts, setCounts] = useState({ open: 0, pending: 0, closed: 0, unread: 0 });
  const [filter, setFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [draft, setDraft] = useState("");
  const [internal, setInternal] = useState(false);
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  const [snippetQuery, setSnippetQuery] = useState("");
  const [sending, setSending] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  const loadList = useCallback(async () => {
    try {
      const params = new URLSearchParams({ status: filter, limit: "50" });
      if (query) params.set("q", query);
      const data = await api<{ conversations: Conv[]; counts: typeof counts }>(`/api/inbox?${params.toString()}`);
      setConversations(data.conversations);
      setCounts(data.counts);
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setLoadingList(false);
    }
  }, [filter, query, toast]);

  const loadDetail = useCallback(
    async (id: string) => {
      setLoadingDetail(true);
      try {
        const data = await api<any>(`/api/inbox/${id}`);
        setDetail(data);
        setSummary(null);
        requestAnimationFrame(() => {
          bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight });
        });
      } catch (err: any) {
        toast.push(err.message, "error");
      } finally {
        setLoadingDetail(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    loadList();
  }, [loadList]);

  // On mobile the list and the thread are separate screens, so only the
  // desktop layout auto-opens the first conversation.
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 861px)").matches;
    if (desktop && !selected && conversations.length) setSelected(conversations[0].id);
  }, [conversations, selected]);

  useEffect(() => {
    if (selected) loadDetail(selected);
  }, [selected, loadDetail]);

  // Realtime: Durable Object socket, with polling as a fallback.
  useEffect(() => {
    let ws: WebSocket | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;

    try {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${location.host}/api/realtime`);
      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === "message.created" || data.type === "conversation.updated") {
            loadList();
            if (selected && data.payload?.conversationId === selected) loadDetail(selected);
          }
        } catch {
          /* ignore malformed frames */
        }
      };
      ws.onerror = () => {
        ws?.close();
      };
    } catch {
      /* fall through to polling */
    }

    poll = setInterval(() => {
      loadList();
      if (selected) loadDetail(selected);
    }, 20000);

    return () => {
      ws?.close();
      if (poll) clearInterval(poll);
    };
  }, [loadList, loadDetail, selected]);

  /**
   * Typing "/harga" at the end of the draft opens the snippet picker filtered
   * by that token. The anchor is deliberately strict (`^` or whitespace) so a
   * URL like "https://x" or "and/or" never triggers it.
   */
  const onDraftChange = (value: string) => {
    setDraft(value);
    const match = /(?:^|\s)\/([a-z0-9-]{0,24})$/i.exec(value);
    if (match) {
      setSnippetQuery(match[1]);
      setSnippetsOpen(true);
    }
  };

  const send = async () => {
    if (!draft.trim() || !selected) return;
    setSending(true);
    try {
      const res = await api<{ ok: boolean; error?: string }>(`/api/inbox/${selected}/messages`, {
        body: { text: draft, isInternal: internal },
      });
      if (!res.ok) toast.push(res.error ?? t("inbox.sendFailed"), "error");
      else toast.push(internal ? t("inbox.noteSaved") : t("inbox.sent"), "success");
      setDraft("");
      await loadDetail(selected);
      loadList();
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setSending(false);
    }
  };

  const suggest = async () => {
    if (!selected) return;
    setAiBusy(true);
    try {
      const res = await api<{ reply: string | null; action: string; reasoning: string | null }>(
        `/api/inbox/${selected}/suggest`,
        { method: "POST" },
      );
      if (res.reply) {
        setDraft(res.reply);
        toast.push(t("inbox.suggestDone"), "success");
      } else {
        toast.push(t("inbox.agentChose", { action: res.action, reason: res.reasoning ?? "" }), "info");
      }
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setAiBusy(false);
    }
  };

  const aiReply = async () => {
    if (!selected) return;
    setAiBusy(true);
    try {
      const res = await api<{ ok: boolean; action: string; reply?: string; error?: string }>(
        `/api/inbox/${selected}/ai-reply`,
        { method: "POST" },
      );
      if (res.ok) toast.push(t("inbox.aiReplied"), "success");
      else toast.push(res.error ?? t("inbox.aiNoReply", { action: res.action }), "info");
      await loadDetail(selected);
      loadList();
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setAiBusy(false);
    }
  };

  const summarize = async () => {
    if (!selected) return;
    setAiBusy(true);
    try {
      const res = await api<{ summary: string }>(`/api/inbox/${selected}/summarize`, { method: "POST" });
      setSummary(res.summary);
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setAiBusy(false);
    }
  };

  const patch = async (body: Record<string, unknown>) => {
    if (!selected) return;
    await apiPatch(`/api/inbox/${selected}`, body);
    await loadDetail(selected);
    loadList();
  };

  const active = detail?.conversation;
  const messages: Message[] = detail?.messages ?? [];

  const grouped = useMemo(() => conversations, [conversations]);
  const filterLabel = (key: string) => (key === "all" ? t("common.all") : t(`conv.status.${key}`));

  return (
    <div className={`inbox ${selected ? "has-active" : ""}`}>
      <div className="inbox-list">
        <div className="inbox-list-head">
          <div className="search">
            <Icon name="search" size={14} />
            <input
              className="input"
              placeholder={t("inbox.searchPlaceholder")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="tabs">
            {FILTERS.map((key) => (
              <button key={key} className={`tab ${filter === key ? "active" : ""}`} onClick={() => setFilter(key)}>
                {filterLabel(key)}
                {key === "open" && counts.open > 0 ? ` ${counts.open}` : ""}
              </button>
            ))}
          </div>
        </div>

        <div className="conv-scroll">
          {loadingList && <Spinner />}
          {!loadingList && grouped.length === 0 && (
            <EmptyState icon="inbox" title={t("inbox.emptyTitle")} description={t("inbox.emptyBody")} />
          )}
          {grouped.map((c) => (
            <div
              key={c.id}
              className={`conv-item ${selected === c.id ? "active" : ""}`}
              onClick={() => setSelected(c.id)}
            >
              <div style={{ position: "relative" }}>
                <Avatar name={c.contact?.name} src={c.contact?.avatarUrl} />
                <div style={{ position: "absolute", bottom: -3, right: -4 }}>
                  <PlatformIcon platform={c.platform} size={16} />
                </div>
              </div>
              <div className="conv-body">
                <div className="conv-top">
                  <span className="conv-name">{c.contact?.name ?? t("common.unknown")}</span>
                  <span className="conv-time">{relativeTime(c.lastMessageAt)}</span>
                </div>
                <div className="conv-preview">{c.preview ?? "—"}</div>
                <div className="row" style={{ gap: 4, marginTop: 4 }}>
                  {c.aiEnabled ? <Badge tone="purple">AI</Badge> : <Badge tone="amber">{t("inbox.human")}</Badge>}
                  {c.status === "pending" && <Badge tone="blue">{t("inbox.waiting")}</Badge>}
                  {c.assigneeName && <span className="tiny muted truncate">· {c.assigneeName}</span>}
                </div>
              </div>
              {c.unreadCount > 0 && <div className="unread-dot" style={{ alignSelf: "center" }} />}
            </div>
          ))}
        </div>
      </div>

      <div className="thread">
        {!selected && (
          <EmptyState icon="message" title={t("inbox.selectTitle")} description={t("inbox.selectBody")} />
        )}
        {selected && loadingDetail && !detail && <Spinner label={t("inbox.loading")} />}

        {active && (
          <>
            <div className="thread-head">
              <button
                className="btn btn-sm btn-ghost btn-icon conv-back"
                onClick={() => setSelected(null)}
                title={t("common.back")}
              >
                <Icon name="chevronLeft" size={16} />
              </button>
              <Avatar name={active.contact?.name} src={active.contact?.avatarUrl} />
              <div style={{ minWidth: 0 }}>
                <div className="row" style={{ gap: 7 }}>
                  <span className="strong">{active.contact?.name ?? t("common.unknown")}</span>
                  <Badge tone={stageMeta(active.contact?.stage).tone}>{stageMeta(active.contact?.stage).label}</Badge>
                </div>
                <div className="tiny muted">
                  {active.channel?.name ?? active.platform}
                  {active.channel?.isDemo ? ` · ${t("inbox.demoMode")}` : ""}
                </div>
              </div>
              <div className="spacer" />
              <div className="row thread-actions" style={{ gap: 5 }}>
                <button
                  className="btn btn-sm"
                  onClick={() => patch({ status: active.status === "closed" ? "open" : "closed" })}
                >
                  <Icon name={active.status === "closed" ? "refresh" : "check"} size={13} />
                  <span className="hide-sm">
                    {active.status === "closed" ? t("inbox.reopen") : t("inbox.close")}
                  </span>
                </button>
                <button className="btn btn-sm" onClick={() => patch({ assigneeId: me.user.id })}>
                  <Icon name="users" size={13} /> <span className="hide-sm">{t("inbox.take")}</span>
                </button>
                <div className="row" style={{ gap: 6, marginLeft: 4 }} title={t("inbox.aiToggle")}>
                  <span className="tiny muted">AI</span>
                  <Toggle checked={!!active.aiEnabled} onChange={(next) => patch({ aiEnabled: next })} label="AI" />
                </div>
              </div>
            </div>

            <div className="thread-body" ref={bodyRef}>
              {messages.map((m) => {
                const out = m.direction === "outgoing";
                const cls = m.isInternal ? "note" : m.authorType === "ai" ? "ai" : m.authorType === "flow" ? "ai" : "";
                return (
                  <div key={m.id} className={`bubble-row ${out ? "out" : ""}`}>
                    <div className={`bubble ${cls}`}>
                      {m.text}
                      <div className="bubble-meta">
                        {m.isInternal
                          ? t("inbox.internalNote")
                          : m.authorType === "ai"
                            ? t("inbox.sahabatAi")
                            : m.authorType === "flow"
                              ? t("inbox.flow")
                              : m.authorType === "agent"
                                ? t("inbox.agent")
                                : active.contact?.name ?? t("common.contact")}
                        <span>·</span>
                        <span>{relativeTime(m.createdAt)}</span>
                        {m.status === "failed" && (
                          <span style={{ color: "var(--red)" }}>
                            · {t("common.failed")}
                            {m.error ? `: ${m.error}` : ""}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
              {!messages.length && <EmptyState title={t("inbox.noMessages")} icon="message" />}
            </div>

            <div className="composer">
              <div className="composer-tools">
                <button className="btn btn-sm" onClick={suggest} disabled={aiBusy}>
                  <Icon name="wand" size={13} /> <span className="hide-sm">{t("inbox.suggest")}</span>
                </button>
                <button className="btn btn-sm" onClick={aiReply} disabled={aiBusy}>
                  <Icon name="sparkles" size={13} /> <span className="hide-sm">{t("inbox.aiReply")}</span>
                </button>
                <button className="btn btn-sm btn-ghost" onClick={summarize} disabled={aiBusy}>
                  <Icon name="bolt" size={13} /> <span className="hide-sm">{t("inbox.summarize")}</span>
                </button>
                <button className="btn btn-sm btn-ghost" onClick={() => setSnippetsOpen(true)}>
                  <Icon name="message" size={13} /> <span className="hide-sm">{t("snippets.button")}</span>
                </button>
                <div className="spacer" />
                <button
                  className={`btn btn-sm ${internal ? "btn-primary" : "btn-ghost"}`}
                  onClick={() => setInternal((v) => !v)}
                  title={t("inbox.noteHint")}
                >
                  <Icon name="edit" size={13} /> <span className="hide-sm">{t("common.note")}</span>
                </button>
              </div>

              <div className="composer-box">
                <textarea
                  value={draft}
                  onChange={(e) => onDraftChange(e.target.value)}
                  placeholder={internal ? t("inbox.notePlaceholder") : t("inbox.replyPlaceholder")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
                  }}
                />
                <button className="btn btn-primary" onClick={send} disabled={sending || !draft.trim()}>
                  {sending ? <div className="spinner" /> : <Icon name="send" size={15} />}
                </button>
              </div>
              <div className="tiny muted" style={{ marginTop: 6 }}>
                {t("inbox.sendHint")}
                {aiBusy ? ` · ${t("inbox.thinking")}` : ""}
              </div>
            </div>
          </>
        )}
      </div>

      <aside className="contact-panel">
        {!active && <div className="tiny muted">{t("inbox.contactPanel")}</div>}
        {active && (
          <>
            <div className="col" style={{ alignItems: "center", gap: 6, textAlign: "center" }}>
              <Avatar name={active.contact?.name} src={active.contact?.avatarUrl} size="lg" />
              <div className="strong">{active.contact?.name ?? t("common.unknown")}</div>
              <div className="tiny muted">{active.contact?.company ?? active.contact?.email ?? "—"}</div>
              <div className="row" style={{ gap: 5, marginTop: 2 }}>
                <Badge tone="purple">{t("inbox.score", { n: active.contact?.score ?? 0 })}</Badge>
                <Badge tone={stageMeta(active.contact?.stage).tone}>{stageMeta(active.contact?.stage).label}</Badge>
              </div>
            </div>

            <div className="panel-section">
              <div className="panel-label">{t("common.contact")}</div>
              <div className="kv">
                <span>{t("common.email")}</span>
                <span className="truncate">{active.contact?.email ?? "—"}</span>
              </div>
              <div className="kv">
                <span>{t("contacts.phone")}</span>
                <span>{active.contact?.phone ?? "—"}</span>
              </div>
              <div className="kv">
                <span>{t("inbox.sentiment")}</span>
                <span>{active.contact?.sentiment ?? "—"}</span>
              </div>
            </div>

            <div className="panel-section">
              <div className="panel-label">{t("common.tags")}</div>
              <div className="row wrap" style={{ gap: 5 }}>
                {(active.contact?.tags ?? []).length === 0 && (
                  <span className="tiny muted">{t("inbox.noTags")}</span>
                )}
                {(active.contact?.tags ?? []).map((tag: string) => (
                  <span className="chip" key={tag}>
                    <Icon name="tag" size={10} />
                    {tag}
                  </span>
                ))}
              </div>
            </div>

            <div className="panel-section">
              <div className="panel-label">{t("inbox.aiSummary")}</div>
              {summary ? (
                <div className="small dim" style={{ whiteSpace: "pre-wrap" }}>
                  {summary}
                </div>
              ) : (
                <button className="btn btn-sm" onClick={summarize} disabled={aiBusy} style={{ width: "100%" }}>
                  <Icon name="sparkles" size={13} /> {t("inbox.summarizeCta")}
                </button>
              )}
            </div>

            <div className="panel-section">
              <div className="panel-label">{t("inbox.agentTrace")}</div>
              {(detail?.aiRuns ?? []).length === 0 && <div className="tiny muted">{t("inbox.noAiActivity")}</div>}
              {(detail?.aiRuns ?? []).map((run: any, i: number) => (
                <div key={i} className="row between" style={{ fontSize: 11.5, padding: "3px 0" }}>
                  <span className="dim">{run.outcome}</span>
                  <span className="muted">{relativeTime(run.created_at)}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </aside>

      <SavedReplies
        open={snippetsOpen}
        onClose={() => {
          setSnippetsOpen(false);
          setSnippetQuery("");
        }}
        initialQuery={snippetQuery}
        onPick={(body) =>
          setDraft((prev) => {
            const match = /(?:^|\s)\/([a-z0-9-]{0,24})$/i.exec(prev);
            if (match) {
              const cut = prev.length - match[1].length - 1;
              return (prev.slice(0, cut).trimEnd() + " " + body).trim();
            }
            return prev.trim() ? `${prev.trimEnd()}\n${body}` : body;
          })
        }
      />
    </div>
  );
}
