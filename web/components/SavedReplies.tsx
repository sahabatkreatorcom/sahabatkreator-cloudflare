import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { useI18n } from "../lib/i18n";
import { Icon, Modal, Spinner, useToast } from "../ui";

export interface SavedReply {
  id: string;
  title: string;
  body: string;
  shortcut: string | null;
  tags: string[];
  useCount: number;
}

/**
 * Snippet picker + manager in one panel. It lives next to the composer because
 * that is where you notice a snippet is missing — a separate settings screen
 * would make creating one a detour.
 */
export default function SavedReplies({
  open,
  onClose,
  onPick,
  initialQuery = "",
}: {
  open: boolean;
  onClose: () => void;
  onPick: (body: string) => void;
  /** Pre-filter when the composer opened the picker via a "/" token. */
  initialQuery?: string;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [list, setList] = useState<SavedReply[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<SavedReply | "new" | null>(null);
  const [title, setTitle] = useState("");
  const [shortcut, setShortcut] = useState("");
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<{ replies: SavedReply[] }>("/api/saved-replies");
      setList(data.replies ?? []);
    } catch (err) {
      toast.push((err as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (!open) return;
    void load();
    setEditing(null);
    setQuery(initialQuery);
    setTimeout(() => searchRef.current?.focus(), 80);
  }, [open, load, initialQuery]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.body.toLowerCase().includes(q) ||
        (r.shortcut ?? "").toLowerCase().includes(q),
    );
  }, [list, query]);

  const startNew = () => {
    setEditing("new");
    setTitle("");
    setShortcut("");
    setBody("");
  };

  const startEdit = (reply: SavedReply) => {
    setEditing(reply);
    setTitle(reply.title);
    setShortcut(reply.shortcut ?? "");
    setBody(reply.body);
  };

  const save = async () => {
    if (!title.trim() || !body.trim()) return;
    setSaving(true);
    try {
      if (editing === "new") {
        await api("/api/saved-replies", { method: "POST", body: { title, body, shortcut } });
      } else if (editing) {
        await api(`/api/saved-replies/${editing.id}`, { method: "PATCH", body: { title, body, shortcut } });
      }
      setEditing(null);
      await load();
      toast.push(t("snippets.saved"), "success");
    } catch (err) {
      toast.push((err as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (reply: SavedReply) => {
    if (!confirm(t("snippets.deleteConfirm", { name: reply.title }))) return;
    await api(`/api/saved-replies/${reply.id}`, { method: "DELETE" });
    await load();
  };

  const pick = async (reply: SavedReply) => {
    onPick(reply.body);
    onClose();
    // Fire and forget: the counter is cosmetic, a failure must not block the reply.
    void api(`/api/saved-replies/${reply.id}/use`, { method: "POST" }).catch(() => undefined);
  };

  return (
    <Modal open={open} title={t("snippets.title")} onClose={onClose} wide>
      {editing ? (
        <div className="col" style={{ gap: 12 }}>
          <div className="field">
            <label>{t("snippets.name")}</label>
            <input
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("snippets.namePlaceholder")}
            />
          </div>
          <div className="field">
            <label>{t("snippets.shortcut")}</label>
            <div className="row" style={{ gap: 6 }}>
              <span className="tiny muted">/</span>
              <input
                className="input"
                value={shortcut}
                onChange={(e) => setShortcut(e.target.value.replace(/^\//, ""))}
                placeholder="harga"
              />
            </div>
            <div className="tiny muted" style={{ marginTop: 4 }}>
              {t("snippets.shortcutHint")}
            </div>
          </div>
          <div className="field">
            <label>{t("snippets.body")}</label>
            <textarea
              className="input"
              rows={6}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={t("snippets.bodyPlaceholder")}
            />
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn btn-primary" onClick={save} disabled={saving || !title.trim() || !body.trim()}>
              {saving ? <div className="spinner" /> : <Icon name="save" size={13} />} {t("common.save")}
            </button>
            <button className="btn" onClick={() => setEditing(null)}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      ) : (
        <div className="col" style={{ gap: 10 }}>
          <div className="row" style={{ gap: 8 }}>
            <input
              ref={searchRef}
              className="input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("snippets.search")}
            />
            <button className="btn btn-sm btn-primary" onClick={startNew}>
              <Icon name="plus" size={13} /> {t("snippets.new")}
            </button>
          </div>

          {loading ? (
            <div className="row" style={{ justifyContent: "center", padding: 20 }}>
              <Spinner />
            </div>
          ) : !filtered.length ? (
            <div className="tiny muted" style={{ padding: "14px 2px" }}>
              {list.length ? t("snippets.noMatch") : t("snippets.empty")}
            </div>
          ) : (
            <div className="snippet-list">
              {filtered.map((reply) => (
                <div key={reply.id} className="snippet-row">
                  <button className="snippet-main" onClick={() => pick(reply)}>
                    <div className="row" style={{ gap: 6 }}>
                      <span className="small strong">{reply.title}</span>
                      {reply.shortcut && <span className="snippet-key">/{reply.shortcut}</span>}
                      <div className="spacer" />
                      <span className="tiny muted">{reply.useCount}×</span>
                    </div>
                    <div className="tiny muted snippet-preview">{reply.body}</div>
                  </button>
                  <div className="snippet-actions">
                    <button className="btn btn-sm btn-ghost btn-icon" onClick={() => startEdit(reply)} title={t("common.edit")}>
                      <Icon name="edit" size={13} />
                    </button>
                    <button className="btn btn-sm btn-ghost btn-icon" onClick={() => remove(reply)} title={t("common.delete")}>
                      <Icon name="trash" size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
