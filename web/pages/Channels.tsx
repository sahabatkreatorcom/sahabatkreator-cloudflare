import React, { useCallback, useEffect, useState } from "react";
import { api, apiDelete, apiPatch, apiPost } from "../api";
import { Badge, EmptyState, Icon, Modal, PlatformIcon, Spinner, useToast } from "../ui";
import { channelProfileUrl, platformMeta, platformSupportsInbox, relativeTime } from "../lib/format";
import { useI18n } from "../lib/i18n";

interface BridgePlatform {
  id: string;
  label: string;
  localPlatform: string;
}

interface BridgeInfo {
  configured: boolean;
  platforms: BridgePlatform[];
}

interface Channel {
  id: string;
  platform: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  isActive: boolean;
  health: string;
  healthReason: string | null;
  canPublish: boolean;
  canMessage: boolean;
  isDemo: boolean;
  isBridge: boolean;
  bridgeAccountId: string | null;
  tokenMasked: string | null;
  tokenExpiresAt: string | null;
  conversations: number;
  lastMessageAt: string | null;
}

interface BridgeAsset {
  id: string;
  name: string;
  username: string | null;
  picture: string | null;
  hasInstagram: boolean;
  isPersonal: boolean;
}

interface BridgePending {
  pendingId: string;
  platform: string;
  localPlatform: string;
  assets: BridgeAsset[];
  expiresAt: string;
}

export default function Channels() {
  const { t } = useI18n();
  const toast = useToast();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [bridgeInfo, setBridgeInfo] = useState<BridgeInfo>({ configured: false, platforms: [] });
  const [loading, setLoading] = useState(true);
  const [connectingBridge, setConnectingBridge] = useState<string | null>(null);
  const [pending, setPending] = useState<BridgePending | null>(null);
  const [pendingLoading, setPendingLoading] = useState(false);
  const [picking, setPicking] = useState<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api<{
        channels: Channel[];
        bridge?: BridgeInfo;
      }>("/api/channels");
      setChannels(data.channels);
      setBridgeInfo(data.bridge ?? { configured: false, platforms: [] });
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const openPending = useCallback(
    async (pendingId: string) => {
      setPendingLoading(true);
      try {
        const data = await api<BridgePending>(`/api/channels/bridge/pending/${pendingId}`);
        setPending(data);
      } catch (err: any) {
        toast.push(err.message, "error");
      } finally {
        setPendingLoading(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    load();
    const params = new URLSearchParams(window.location.search);
    if (params.get("connect") === "ok") toast.push(t("channels.connectedToast"), "success");
    if (params.get("connect") === "error")
      toast.push(params.get("reason") ?? t("channels.connectError"), "error");
    const pendingId = params.get("bridgePending");
    if (pendingId) {
      openPending(pendingId);
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, [load, toast, t, openPending]);

  const connectBridge = async (platform: string) => {
    setConnectingBridge(platform);
    try {
      const res = await api<{ url: string }>(`/api/channels/bridge/connect/${platform}`, {
        body: { returnTo: "/channels" },
      });
      window.location.href = res.url;
    } catch (err: any) {
      toast.push(err.message, "error");
      setConnectingBridge(null);
    }
  };

  const startBridgeConnect = (p: BridgePlatform) => {
    setConnectOpen(false);
    void connectBridge(p.id);
  };

  const pickAsset = async (assetId: string) => {
    if (!pending) return;
    setPicking(assetId);
    try {
      const res = await apiPost<{ warning?: string | null }>(
        `/api/channels/bridge/select/${pending.pendingId}`,
        { assetId },
      );
      if (res.warning) toast.push(res.warning, "error");
      else toast.push(t("channels.bridgeSelected"), "success");
      setPending(null);
      await load();
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setPicking(null);
    }
  };

  const copyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.push(t("channels.linkCopied"), "success");
    } catch {
      toast.push(t("channels.linkCopyFailed"), "error");
    }
  };

  const toggle = async (ch: Channel, key: "isActive" | "canPublish" | "canMessage") => {
    await apiPatch(`/api/channels/${ch.id}`, { [key]: !ch[key] });
    load();
  };

  const remove = async (ch: Channel) => {
    if (!confirm(t("channels.disconnectConfirm", { name: ch.displayName ?? ch.platform }))) return;
    await apiDelete(`/api/channels/${ch.id}`);
    toast.push(
      ch.isBridge ? t("channels.bridgeDisconnected") : t("channels.disconnected"),
      "success",
    );
    load();
  };

  if (loading) return <Spinner label={t("channels.loading")} />;

  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <button className="btn btn-primary" onClick={() => setConnectOpen(true)}>
          <Icon name="plus" size={14} /> {t("channels.connectNew")}
        </button>
      </div>

      <div className="card">
        <div className="card-header">
          <div className="row" style={{ gap: 8 }}>
            <div className="card-title">{t("channels.connectedTitle")}</div>
            <Badge tone="gray">{channels.length}</Badge>
          </div>
        </div>

        {channels.length === 0 ? (
          <EmptyState icon="share" title={t("channels.emptyTitle")} description={t("channels.emptyBody")} />
        ) : (
          <div className="card-pad grid channel-card-grid">
            {channels.map((ch) => {
              const profileUrl = channelProfileUrl(ch.platform, ch.username);
              const supportsInbox = platformSupportsInbox(ch.platform);
              return (
              <div key={ch.id} className="card card-pad channel-card">
                <div className="row between" style={{ alignItems: "flex-start", gap: 8 }}>
                  <div className="channel-avatar">
                    <PlatformIcon platform={ch.platform} size={38} />
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <button
                      className={`btn btn-sm ${ch.canPublish ? "" : "btn-ghost"}`}
                      onClick={() => toggle(ch, "canPublish")}
                      title={t("channels.allowPost")}
                    >
                      <Icon name="send" size={12} />
                    </button>
                    {supportsInbox && (
                      <button
                        className={`btn btn-sm ${ch.canMessage ? "" : "btn-ghost"}`}
                        onClick={() => toggle(ch, "canMessage")}
                        title={t("channels.allowMessage")}
                      >
                        <Icon name="message" size={12} />
                      </button>
                    )}
                    <button
                      className="btn btn-sm btn-ghost btn-icon"
                      onClick={() => remove(ch)}
                      title={t("channels.disconnect")}
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  </div>
                </div>

                <div className="col" style={{ gap: 7, marginTop: 10 }}>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <span className="strong truncate">{ch.displayName ?? ch.username ?? ch.platform}</span>
                    {ch.isDemo && <Badge tone="gray">{t("common.demo")}</Badge>}
                  </div>
                  <div className="tiny muted truncate">
                    {platformMeta(ch.platform).label}
                    {ch.username ? ` · @${ch.username.replace(/^@/, "")}` : ""}
                  </div>
                  {profileUrl && (
                    <div className="row" style={{ gap: 6, alignItems: "center" }}>
                      <a
                        className="tiny channel-link"
                        href={profileUrl}
                        target="_blank"
                        rel="noreferrer"
                        title={profileUrl}
                      >
                        {profileUrl.replace(/^https?:\/\//, "")}
                      </a>
                      <button
                        className="btn btn-sm btn-ghost btn-icon"
                        onClick={() => copyLink(profileUrl)}
                        title={t("channels.copyLink")}
                      >
                        <Icon name="copy" size={12} />
                      </button>
                    </div>
                  )}
                  <div className="row wrap" style={{ gap: 6 }}>
                    <Badge
                      tone={ch.health === "healthy" ? "green" : ch.health === "warning" ? "amber" : "red"}
                      dot
                    >
                      {t(`health.${ch.health}`)}
                    </Badge>
                    {ch.isActive ? (
                      <Badge tone="green">{t("common.active")}</Badge>
                    ) : (
                      <Badge tone="gray">{t("common.inactive")}</Badge>
                    )}
                  </div>
                  {(ch.conversations > 0 || ch.lastMessageAt) && (
                    <div className="tiny muted">
                      {ch.conversations ? `${t("channels.conversations", { n: ch.conversations })}` : ""}
                      {ch.conversations && ch.lastMessageAt ? " · " : ""}
                      {ch.lastMessageAt ? t("channels.lastActive", { time: relativeTime(ch.lastMessageAt) }) : ""}
                    </div>
                  )}
                  {ch.healthReason && (
                    <div className="tiny" style={{ color: "var(--amber)" }}>
                      {ch.healthReason}
                    </div>
                  )}
                </div>
              </div>
              );
            })}
          </div>
        )}
      </div>

      <Modal
        open={!!pending}
        onClose={() => setPending(null)}
        title={t("channels.bridgePickerTitle")}
        description={t("channels.bridgePickerSub")}
        footer={
          <button className="btn" onClick={() => setPending(null)}>
            {t("common.close")}
          </button>
        }
      >
        {pendingLoading ? (
          <Spinner label={t("channels.loading")} />
        ) : pending && pending.assets.length === 0 ? (
          <div className="small muted">{t("channels.emptyBody")}</div>
        ) : (
          <div className="col" style={{ gap: 8 }}>
            {pending?.assets.map((asset) => {
              const blocked = pending.platform === "instagram" && !asset.hasInstagram;
              return (
                <div
                  key={asset.id}
                  className="row"
                  style={{ gap: 10, padding: "10px 12px", border: "1px solid var(--border)", borderRadius: 10 }}
                >
                  {asset.picture ? (
                    <img
                      src={asset.picture}
                      alt=""
                      style={{ width: 34, height: 34, borderRadius: 8, objectFit: "cover" }}
                    />
                  ) : (
                    <PlatformIcon platform={pending.localPlatform} size={34} />
                  )}
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="small strong truncate">{asset.name}</div>
                    <div className="row wrap tiny muted" style={{ gap: 6 }}>
                      {asset.username ? <span>@{asset.username.replace(/^@/, "")}</span> : null}
                      <Badge tone={asset.isPersonal ? "gray" : "blue"}>
                        {asset.isPersonal ? t("channels.bridgePersonal") : t("channels.bridgeCompany")}
                      </Badge>
                      <Badge tone={asset.hasInstagram ? "green" : "gray"}>
                        {asset.hasInstagram ? t("channels.bridgeHasIg") : t("channels.bridgeNoIg")}
                      </Badge>
                    </div>
                  </div>
                  <button
                    className="btn btn-sm"
                    onClick={() => pickAsset(asset.id)}
                    disabled={blocked || picking === asset.id}
                    title={blocked ? t("channels.bridgeNoIg") : undefined}
                  >
                    {picking === asset.id ? <div className="spinner" /> : null}
                    {picking === asset.id ? t("channels.bridgePicking") : t("channels.bridgePick")}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </Modal>

      <Modal
        open={connectOpen}
        onClose={() => setConnectOpen(false)}
        title={t("channels.connectTitle")}
        description={t("channels.connectNewSub")}
        footer={
          <button className="btn" onClick={() => setConnectOpen(false)}>
            {t("common.close")}
          </button>
        }
      >
        {bridgeInfo.configured && bridgeInfo.platforms.length > 0 ? (
          <div className="grid connect-tile-grid">
            {bridgeInfo.platforms.map((p) => (
              <button
                key={p.id}
                className="connect-tile"
                onClick={() => startBridgeConnect(p)}
                disabled={connectingBridge === p.id}
              >
                <PlatformIcon platform={p.localPlatform} size={30} />
                <span className="small strong truncate">{p.label}</span>
                <span className="tiny muted">
                  {connectingBridge === p.id ? t("common.loading") : ""}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="small muted">{t("channels.emptyBody")}</div>
        )}
      </Modal>
    </div>
  );
}
