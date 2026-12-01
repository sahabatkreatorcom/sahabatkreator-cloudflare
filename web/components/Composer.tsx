import React, { useEffect, useRef, useState } from "react";
import { api, apiPost } from "../api";
import { Badge, Field, Icon, Modal, PlatformIcon, useToast } from "../ui";
import { toLocalInput } from "../lib/format";
import { useI18n } from "../lib/i18n";

export interface ChannelLite {
  id: string;
  platform: string;
  username: string | null;
  displayName: string | null;
  canPublish: boolean;
  isDemo: boolean;
}

export interface PostDraft {
  id?: string;
  title?: string;
  content?: string;
  platforms?: Array<{ channelId?: string; platform: string }>;
  media?: Array<{ url: string; type: string }>;
  scheduledFor?: string | null;
  requiresApproval?: boolean;
  status?: string;
}

export default function Composer({
  open,
  onClose,
  onSaved,
  initial,
  defaultDate,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  initial?: PostDraft | null;
  defaultDate?: string;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [channels, setChannels] = useState<ChannelLite[]>([]);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [media, setMedia] = useState<Array<{ url: string; type: string }>>([]);
  const [scheduledFor, setScheduledFor] = useState("");
  const [approval, setApproval] = useState(false);
  const [brief, setBrief] = useState("");
  const [generating, setGenerating] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [variants, setVariants] = useState<string[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    api<{ channels: ChannelLite[] }>("/api/channels")
      .then((d) => {
        const publishable = d.channels.filter((c) => c.canPublish);
        setChannels(publishable);
        if (!initial?.platforms?.length && publishable.length) {
          setSelected([publishable[0].id]);
        }
      })
      .catch(() => undefined);
  }, [open, initial]);

  useEffect(() => {
    if (!open) return;
    setTitle(initial?.title ?? "");
    setContent(initial?.content ?? "");
    setMedia(initial?.media ?? []);
    setScheduledFor(
      initial?.scheduledFor ? toLocalInput(initial.scheduledFor) : defaultDate ? `${defaultDate}T09:00` : "",
    );
    setApproval(!!initial?.requiresApproval);
    setVariants([]);
    if (initial?.platforms?.length) {
      setSelected(initial.platforms.map((p) => p.channelId ?? "").filter(Boolean));
    }
  }, [open, initial, defaultDate]);

  const toggleChannel = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const generate = async () => {
    if (!brief.trim()) return;
    setGenerating(true);
    try {
      const platform = channels.find((c) => c.id === selected[0])?.platform ?? "instagram";
      const res = await api<{
        hook: string;
        body: string;
        hashtags: string[];
        cta: string;
        variants: string[];
      }>("/api/agents/generate-post", { body: { brief, platform } });

      const parts = [res.hook, res.body, res.cta, res.hashtags.map((h) => (h.startsWith("#") ? h : `#${h}`)).join(" ")]
        .filter(Boolean)
        .join("\n\n");
      setContent(parts);
      setVariants(res.variants ?? []);
      if (!title) setTitle(brief.slice(0, 50));
      toast.push(t("composer.aiDone"), "success");
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setGenerating(false);
    }
  };

  const upload = async (file: File) => {
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await api<{ media: { url: string; type: string } }>("/api/media/upload", {
        method: "POST",
        body: form,
      });
      setMedia((prev) => [...prev, res.media]);
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setUploading(false);
    }
  };

  const save = async (publishNow = false, asDraft = false) => {
    if (!content.trim() && !media.length) {
      toast.push(t("composer.needContent"), "error");
      return;
    }
    if (!asDraft && !selected.length) {
      toast.push(t("composer.needChannel"), "error");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        title: title || content.slice(0, 60),
        content,
        platforms: channels
          .filter((c) => selected.includes(c.id))
          .map((c) => ({ channelId: c.id, platform: c.platform })),
        media,
        scheduledFor: scheduledFor ? new Date(scheduledFor).toISOString() : null,
        requiresApproval: approval,
        publishNow,
        status: asDraft ? "draft" : undefined,
      };

      if (initial?.id) {
        await api(`/api/posts/${initial.id}`, {
          method: "PATCH",
          body: {
            ...payload,
            status: asDraft ? "draft" : publishNow ? "scheduled" : "scheduled",
          },
        });
        if (publishNow) await apiPost(`/api/posts/${initial.id}/publish`);
      } else {
        await apiPost("/api/posts", payload);
      }

      toast.push(
        publishNow ? t("composer.sent") : asDraft ? t("composer.savedDraft") : t("composer.scheduled"),
        "success",
      );
      onSaved();
      onClose();
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={initial?.id ? t("composer.editTitle") : t("composer.newTitle")}
      description={t("composer.sub")}
      wide
      footer={
        <>
          <button className="btn" onClick={() => save(false, true)} disabled={saving}>
            {t("composer.saveDraft")}
          </button>
          <button className="btn" onClick={() => save(false)} disabled={saving}>
            <Icon name="calendar" size={14} /> {t("composer.scheduleBtn")}
          </button>
          <button className="btn btn-primary" onClick={() => save(true)} disabled={saving}>
            {saving ? <div className="spinner" /> : <Icon name="send" size={14} />} {t("composer.sendNow")}
          </button>
        </>
      }
    >
      <div className="grid composer-grid" style={{ gridTemplateColumns: "1.35fr 1fr", gap: 18 }}>
        <div className="col" style={{ gap: 12 }}>
          <Field label={t("composer.titleLabel")}>
            <input
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("common.optional")}
            />
          </Field>

          <Field label={t("composer.contentLabel")}>
            <textarea
              className="textarea"
              style={{ minHeight: 190 }}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={t("composer.contentPlaceholder")}
            />
          </Field>

          <div className="row between">
            <span className="tiny muted">{t("composer.chars", { n: content.length })}</span>
            <div className="row" style={{ gap: 6 }}>
              <button className="btn btn-sm" onClick={() => fileRef.current?.click()} disabled={uploading}>
                {uploading ? <div className="spinner" /> : <Icon name="image" size={13} />} {t("composer.media")}
              </button>
              <input
                ref={fileRef}
                type="file"
                hidden
                accept="image/*,video/mp4,video/quicktime,video/webm"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) upload(f);
                  e.target.value = "";
                }}
              />
            </div>
          </div>

          {media.length > 0 && (
            <div className="row wrap" style={{ gap: 6 }}>
              {media.map((m, i) => (
                <div key={i} className="chip" style={{ gap: 6, paddingRight: 4 }} title={m.url}>
                  <Icon name={m.type === "video" ? "video" : "image"} size={11} />
                  <span className="truncate" style={{ maxWidth: 90 }}>
                    {m.type}
                  </span>
                  <button
                    className="btn btn-ghost btn-sm"
                    style={{ height: 18, padding: "0 4px" }}
                    onClick={() => setMedia(media.filter((_, idx) => idx !== i))}
                  >
                    <Icon name="close" size={10} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
            <Field label={t("composer.schedule")}>
              <input
                className="input"
                type="datetime-local"
                value={scheduledFor}
                onChange={(e) => setScheduledFor(e.target.value)}
              />
            </Field>
            <Field label={t("composer.approval")}>
              <label className="row" style={{ gap: 8, height: 36, cursor: "pointer" }}>
                <input type="checkbox" checked={approval} onChange={(e) => setApproval(e.target.checked)} />
                <span className="small dim">{t("composer.approvalHint")}</span>
              </label>
            </Field>
          </div>
        </div>

        <div className="col" style={{ gap: 12 }}>
          <div className="card card-pad" style={{ background: "var(--bg-elev)" }}>
            <div className="row" style={{ gap: 6, marginBottom: 8 }}>
              <Icon name="sparkles" size={14} style={{ color: "var(--accent)" }} />
              <span className="small strong">{t("composer.aiTitle")}</span>
            </div>
            <textarea
              className="textarea"
              style={{ minHeight: 62, fontSize: 12.5 }}
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
              placeholder={t("composer.aiPlaceholder")}
            />
            <button
              className="btn btn-sm btn-primary"
              style={{ marginTop: 8, width: "100%" }}
              onClick={generate}
              disabled={generating || !brief.trim()}
            >
              {generating ? <div className="spinner" /> : <Icon name="wand" size={13} />} {t("composer.generate")}
            </button>
            {variants.length > 0 && (
              <div className="col" style={{ gap: 6, marginTop: 10 }}>
                <span className="tiny muted">{t("composer.variants")}</span>
                {variants.map((v, i) => (
                  <button
                    key={i}
                    className="btn btn-sm"
                    style={{ justifyContent: "flex-start", textAlign: "left", height: "auto", padding: 8 }}
                    onClick={() => setContent(v)}
                  >
                    <span className="small truncate" style={{ whiteSpace: "normal" }}>
                      {v}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <div className="panel-label">{t("composer.channels")}</div>
            <div className="col" style={{ gap: 5 }}>
              {channels.length === 0 && <div className="tiny muted">{t("composer.noChannels")}</div>}
              {channels.map((c) => (
                <button
                  key={c.id}
                  className={`btn btn-sm ${selected.includes(c.id) ? "btn-primary" : ""}`}
                  style={{ justifyContent: "flex-start", gap: 8 }}
                  onClick={() => toggleChannel(c.id)}
                >
                  <PlatformIcon platform={c.platform} size={18} />
                  <span className="truncate">{c.displayName ?? c.username ?? c.platform}</span>
                  {c.isDemo && <Badge tone="gray">{t("common.demo")}</Badge>}
                  {selected.includes(c.id) && <Icon name="check" size={13} style={{ marginLeft: "auto" }} />}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
