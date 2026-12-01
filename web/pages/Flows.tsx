import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import ReactFlow, {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  addEdge,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from "reactflow";
import "reactflow/dist/style.css";
import { api } from "../api";
import { useI18n } from "../lib/i18n";
import { Badge, EmptyState, Icon, Modal, Spinner, useToast } from "../ui";
import { relativeTime, DEAL_STAGES, CONTACT_STAGES } from "../lib/format";

// ─── Types ──────────────────────────────────────────────────────────────────

type Kind =
  | "trigger"
  | "message"
  | "ai_reply"
  | "condition"
  | "delay"
  | "tag"
  | "assign"
  | "deal"
  | "webhook"
  | "approval"
  | "end";

interface NodeData {
  kind: Kind;
  label?: string;
  config?: Record<string, any>;
}

interface FlowSummary {
  id: string;
  name: string;
  description: string | null;
  status: "draft" | "active" | "paused";
  triggerType: string;
  triggerConfig: Record<string, any>;
  graph: { nodes: Node<NodeData>[]; edges: Edge[] };
  runs: number;
  lastRunAt: string | null;
  runStats: { completed: number; waiting: number; failed: number; running: number };
}

interface FlowRun {
  id: string;
  status: string;
  currentNode: string | null;
  nextRunAt: string | null;
  startedAt: string | null;
  contactName?: string | null;
  error?: string | null;
}

interface NodeStat {
  kind: string;
  entered: number;
  ok: number;
  skipped: number;
  failed: number;
}

interface Analytics {
  nodes: Record<string, NodeStat>;
  runs: { completed: number; waiting: number; failed: number; running: number };
  totalRuns: number;
  avgSeconds: number | null;
  daily: Array<{ day: string; runs: number; completed: number }>;
}

/**
 * Per-node run counts. Kept in context because reactflow renders custom nodes
 * outside this component's tree, so props would not reach them.
 */
const StatsCtx = React.createContext<{ show: boolean; stats: Record<string, NodeStat> }>({
  show: false,
  stats: {},
});

const KIND_META: Record<Kind, { icon: string; tone: string }> = {
  trigger: { icon: "bolt", tone: "trigger" },
  message: { icon: "message", tone: "message" },
  ai_reply: { icon: "sparkles", tone: "ai" },
  condition: { icon: "branch", tone: "condition" },
  delay: { icon: "clock", tone: "delay" },
  tag: { icon: "tag", tone: "tag" },
  assign: { icon: "users", tone: "assign" },
  deal: { icon: "target", tone: "deal" },
  webhook: { icon: "link", tone: "webhook" },
  approval: { icon: "shield", tone: "approval" },
  end: { icon: "stop", tone: "end" },
};

// Mirrors the `.fnode-icon.tone-*` colours in styles.css so the minimap
// reads as the same picture as the canvas.
const TONE_HEX: Record<Kind, string> = {
  trigger: "#f5b942",
  message: "#9d92ff",
  ai_reply: "#c084fc",
  condition: "#4dd9ee",
  delay: "#a8b4c8",
  tag: "#4ade80",
  assign: "#6aa4ff",
  deal: "#34d399",
  webhook: "#fb923c",
  approval: "#f472b6",
  end: "#f87171",
};

const PALETTE: Kind[] = [
  "message",
  "ai_reply",
  "condition",
  "delay",
  "tag",
  "assign",
  "deal",
  "webhook",
  "approval",
  "end",
];

// ─── Custom node ────────────────────────────────────────────────────────────

function FlowNodeView({ id, data, selected }: NodeProps<NodeData>) {
  const { t } = useI18n();
  const { show: showStats, stats } = useContext(StatsCtx);
  const kind = data.kind ?? "end";
  const meta = KIND_META[kind] ?? KIND_META.end;
  const config = data.config ?? {};
  const stat = stats[id];

  const summary = (() => {
    switch (kind) {
      case "message":
        return config.text ? String(config.text).slice(0, 64) : t("flows.node.noText");
      case "condition":
        return `${config.field ?? "message"} ${config.operator ?? "contains"} "${config.value ?? ""}"`;
      case "delay":
        return `${config.amount ?? 1} ${t(`flows.unit.${config.unit ?? "minutes"}`)}`;
      case "tag":
        return (config.tags ?? []).join(", ") || t("flows.node.noTags");
      case "deal":
        return t(`deal.stage.${config.stage ?? "new"}`);
      case "webhook":
        return String(config.url ?? "").replace(/^https?:\/\//, "").slice(0, 40) || "—";
      case "trigger":
        return t(`flows.trigger.${config.triggerType ?? "inbound_message"}`);
      case "approval":
        return config.note ? String(config.note).slice(0, 64) : t("flows.node.approvalHint");
      case "ai_reply":
        return t("flows.node.aiHint");
      default:
        return t("flows.node.endHint");
    }
  })();

  return (
    <div className={`fnode ${selected ? "selected" : ""}`}>
      {kind !== "trigger" && (
        <Handle type="target" position={Position.Left} className="fnode-port fnode-in" />
      )}
      <div className="fnode-head">
        <span className={`fnode-icon tone-${meta.tone}`}>
          <Icon name={meta.icon} size={13} />
        </span>
        <span className="fnode-title">{data.label || t(`flows.kind.${kind}`)}</span>
        {showStats && stat && (
          <span
            className={`fnode-stat ${stat.failed ? "bad" : ""}`}
            title={`${stat.entered} ${t("flows.insights.entered")}`}
          >
            {stat.entered}
          </span>
        )}
      </div>
      <div className="fnode-body">{summary}</div>
      {kind === "condition" ? (
        <>
          <Handle
            id="yes"
            type="source"
            position={Position.Right}
            className="fnode-port fnode-out yes"
            style={{ top: "38%" }}
          />
          <Handle
            id="no"
            type="source"
            position={Position.Right}
            className="fnode-port fnode-out no"
            style={{ top: "72%" }}
          />
          <span className="fnode-handle-tag yes">{t("flows.yes")}</span>
          <span className="fnode-handle-tag no">{t("flows.no")}</span>
        </>
      ) : (
        kind !== "end" && <Handle type="source" position={Position.Right} className="fnode-port fnode-out" />
      )}
    </div>
  );
}

const NODE_TYPES = { sk: FlowNodeView };

// ─── Page ───────────────────────────────────────────────────────────────────

export default function Flows() {
  const { t } = useI18n();
  const toast = useToast();

  const [list, setList] = useState<FlowSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [flow, setFlow] = useState<FlowSummary | null>(null);
  const [runs, setRuns] = useState<FlowRun[]>([]);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  const [nodes, setNodes, onNodesChange] = useNodesState<NodeData>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [testOpen, setTestOpen] = useState(false);
  const [testMessage, setTestMessage] = useState("halo, berapa harganya?");
  const [trace, setTrace] = useState<Array<{ nodeId: string; kind: string; detail: string; status: string }> | null>(null);
  const [running, setRunning] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [insightsOpen, setInsightsOpen] = useState(false);
  const [showStats, setShowStats] = useState(true);
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [approvals, setApprovals] = useState<
    Array<{ runId: string; flowName: string; contactName: string | null; note: string | null; startedAt: string | null }>
  >([]);
  const [approvalsOpen, setApprovalsOpen] = useState(false);

  const wrapper = useRef<HTMLDivElement>(null);
  const [instance, setInstance] = useState<any>(null);

  const statsValue = useMemo(
    () => ({ show: showStats, stats: analytics?.nodes ?? {} }),
    [showStats, analytics],
  );

  // Read the trigger from the canvas, not the saved row, so the Broadcast
  // button appears as soon as the user picks that trigger type.
  const isBroadcast =
    (nodes.find((n) => n.data?.kind === "trigger")?.data?.config?.triggerType ?? flow?.triggerType) ===
    "broadcast";

  const loadList = useCallback(async () => {
    const data = await api<{ flows: FlowSummary[] }>("/api/flows");
    setList(data.flows ?? []);
    return data.flows ?? [];
  }, []);

  const loadApprovals = useCallback(async () => {
    try {
      const data = await api<{ approvals: typeof approvals }>("/api/flows/approvals");
      setApprovals(data.approvals ?? []);
    } catch {
      setApprovals([]);
    }
  }, []);

  const loadAnalytics = useCallback(async (id: string) => {
    try {
      const data = await api<Analytics>(`/api/flows/${id}/analytics`);
      setAnalytics(data);
    } catch {
      setAnalytics(null);
    }
  }, []);

  const openFlow = useCallback(async (id: string) => {
    setActiveId(id);
    setLoading(true);
    try {
      const data = await api<{ flow: FlowSummary; runs: FlowRun[] }>(`/api/flows/${id}`);
      setFlow(data.flow);
      setRuns(data.runs ?? []);
      setNodes(data.flow.graph.nodes ?? []);
      setEdges(data.flow.graph.edges ?? []);
      setSelectedId(null);
      setDirty(false);
      void loadAnalytics(id);
    } finally {
      setLoading(false);
    }
  }, [setNodes, setEdges, loadAnalytics]);

  useEffect(() => {
    (async () => {
      const flows = await loadList();
      void loadApprovals();
      if (flows.length) await openFlow(flows[0].id);
      else setLoading(false);
    })();
  }, [loadList, openFlow, loadApprovals]);

  // `fitView` runs on mount, but the builder is a lazily-loaded chunk: the
  // canvas often has no measurable size yet, so the graph lands off-centre
  // with the trigger clipped behind the palette. Re-fit once the nodes are
  // actually in the store and the container has been measured.
  useEffect(() => {
    if (!instance || !nodes.length) return;
    const id = window.setTimeout(() => {
      try {
        instance.fitView({ padding: 0.18, minZoom: 0.12, maxZoom: 0.95 });
      } catch {
        /* viewport not ready yet — the next load will retry */
      }
    }, 160);
    return () => window.clearTimeout(id);
  }, [instance, activeId, nodes.length]);

  const onConnect = useCallback(
    (connection: Connection) => {
      setEdges((eds) =>
        addEdge({ ...connection, id: `e_${Math.random().toString(36).slice(2, 8)}` }, eds),
      );
      setDirty(true);
    },
    [setEdges],
  );

  const save = useCallback(async () => {
    if (!flow) return;
    setSaving(true);
    try {
      const triggerNode = nodes.find((n) => n.data?.kind === "trigger");
      const body: Record<string, unknown> = {
        name: flow.name,
        description: flow.description ?? "",
        graph: { nodes, edges },
      };
      if (triggerNode) {
        const cfg = triggerNode.data.config ?? {};
        body.triggerType = cfg.triggerType ?? flow.triggerType;
        body.triggerConfig = {
          platforms: cfg.platforms ?? [],
          keywords: cfg.keywords ?? [],
          hours: cfg.hours ?? 24,
          stage: cfg.stage ?? "any",
        };
      }
      const data = await api<{ flow: FlowSummary }>(`/api/flows/${flow.id}`, {
        method: "PATCH",
        body,
      });
      setFlow(data.flow);
      setDirty(false);
      await loadList();
      toast.push(t("flows.savedToast"), "success");
    } catch (err) {
      toast.push((err as Error).message, "error");
    } finally {
      setSaving(false);
    }
  }, [flow, nodes, edges, loadList, toast, t]);

  const setStatus = useCallback(
    async (status: "active" | "paused" | "draft") => {
      if (!flow) return;
      if (dirty) await save();
      try {
        await api(`/api/flows/${flow.id}/status`, {
          method: "POST",
          body: { status },
        });
        setFlow({ ...flow, status });
        await loadList();
      } catch (err) {
        toast.push((err as Error).message, "error");
      }
    },
    [flow, dirty, save, loadList, toast],
  );

  const removeFlow = useCallback(async () => {
    if (!flow) return;
    if (!confirm(t("flows.deleteConfirm", { name: flow.name }))) return;
    await api(`/api/flows/${flow.id}`, { method: "DELETE" });
    const remaining = await loadList();
    if (remaining.length) await openFlow(remaining[0].id);
    else {
      setFlow(null);
      setActiveId(null);
      setNodes([]);
      setEdges([]);
    }
  }, [flow, loadList, openFlow, setNodes, setEdges, t]);

  const createFlow = useCallback(async () => {
    const data = await api<{ flow: FlowSummary }>("/api/flows", {
      method: "POST",
      body: { name: newName || t("flows.untitled") },
    });
    setNewOpen(false);
    setNewName("");
    await loadList();
    await openFlow(data.flow.id);
  }, [newName, loadList, openFlow, t]);

  const runTest = useCallback(async () => {
    if (!flow) return;
    if (dirty) await save();
    const data = await api<{ steps: any[] }>(`/api/flows/${flow.id}/test`, {
      method: "POST",
      body: { message: testMessage },
    });
    setTrace(data.steps ?? []);
  }, [flow, dirty, save, testMessage]);

  const runNow = useCallback(async () => {
    if (!flow) return;
    setRunning(true);
    try {
      const res = await api<{ ok: boolean; outcome: string }>(`/api/flows/${flow.id}/run`, {
        method: "POST",
        body: { message: testMessage },
      });
      toast.push(t("flows.runStarted", { outcome: t(`flows.run.${res.outcome}`) }), res.ok ? "success" : "error");
      const fresh = await api<{ flow: FlowSummary; runs: FlowRun[] }>(`/api/flows/${flow.id}`);
      setRuns(fresh.runs ?? []);
      void loadAnalytics(flow.id);
    } catch (err: any) {
      toast.push(err.message, "error");
    } finally {
      setRunning(false);
    }
  }, [flow, testMessage, toast, t, loadAnalytics]);

  // ── Node mutation helpers ──

  const patchNode = useCallback(
    (id: string, updater: (data: NodeData) => NodeData) => {
      setNodes((nds) => nds.map((n) => (n.id === id ? { ...n, data: updater(n.data) } : n)));
      setDirty(true);
    },
    [setNodes],
  );

  const addNode = useCallback(
    (kind: Kind, position: { x: number; y: number }) => {
      const id = `n_${Math.random().toString(36).slice(2, 8)}`;
      setNodes((nds) => [
        ...nds,
        {
          id,
          type: "sk",
          position,
          data: { kind, label: t(`flows.kind.${kind}`), config: defaultConfig(kind) },
        },
      ]);
      setSelectedId(id);
      setDirty(true);
    },
    [setNodes, t],
  );

  const deleteSelected = useCallback(() => {
    if (!selectedId) return;
    setNodes((nds) => nds.filter((n) => n.id !== selectedId));
    setEdges((eds) => eds.filter((e) => e.source !== selectedId && e.target !== selectedId));
    setSelectedId(null);
    setDirty(true);
  }, [selectedId, setNodes, setEdges]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.key === "Delete" || e.key === "Backspace") && selectedId) {
        e.preventDefault();
        deleteSelected();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId, deleteSelected]);

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();
      const kind = event.dataTransfer.getData("application/sk-node") as Kind;
      if (!kind || !instance) return;
      const bounds = wrapper.current?.getBoundingClientRect();
      const position = instance.project({
        x: event.clientX - (bounds?.left ?? 0),
        y: event.clientY - (bounds?.top ?? 0),
      });
      addNode(kind, position);
    },
    [instance, addNode],
  );

  const selected = useMemo(() => nodes.find((n) => n.id === selectedId) ?? null, [nodes, selectedId]);

  // ── Render ──

  if (!loading && !list.length) {
    return (
      <div className="page">
        <EmptyState
          icon="flow"
          title={t("flows.emptyTitle")}
          description={t("flows.emptyBody")}
          action={
            <button className="btn btn-primary" onClick={() => setNewOpen(true)}>
              <Icon name="plus" size={14} /> {t("flows.new")}
            </button>
          }
        />
        <NewFlowModal
          open={newOpen}
          name={newName}
          onName={setNewName}
          onClose={() => setNewOpen(false)}
          onCreate={createFlow}
        />
      </div>
    );
  }

  return (
    <div className="flows">
      <aside className="flows-rail">
        <div className="flows-rail-head">
          <span className="small strong">{t("flows.title")}</span>
          <button className="btn btn-sm btn-icon" onClick={() => setNewOpen(true)} title={t("flows.new")}>
            <Icon name="plus" size={14} />
          </button>
        </div>
        <div className="flows-rail-list">
          {list.map((f) => (
            <button
              key={f.id}
              className={`flow-card ${f.id === activeId ? "active" : ""}`}
              onClick={() => openFlow(f.id)}
            >
              <div className="row" style={{ gap: 6, minWidth: 0 }}>
                <span className={`flow-dot ${f.status}`} />
                <span className="truncate small strong">{f.name}</span>
              </div>
              <div className="row tiny muted" style={{ gap: 6, marginTop: 4 }}>
                <span>{t(`flows.status.${f.status}`)}</span>
                <span>·</span>
                <span>{t("flows.runsCount", { n: f.runs })}</span>
              </div>
            </button>
          ))}
        </div>
      </aside>

      <section className="flow-editor">
        {!flow ? (
          <div className="center-fill">{loading ? <Spinner /> : <EmptyState icon="flow" title={t("flows.selectTitle")} />}</div>
        ) : (
          <>
            <header className="flow-toolbar">
              <input
                className="flow-name"
                value={flow.name}
                onChange={(e) => {
                  setFlow({ ...flow, name: e.target.value });
                  setDirty(true);
                }}
              />
              <Badge tone={flow.status === "active" ? "green" : flow.status === "paused" ? "amber" : "gray"}>
                {t(`flows.status.${flow.status}`)}
              </Badge>
              {dirty && <span className="tiny muted">{t("flows.unsaved")}</span>}
              <div className="spacer" />
              {approvals.length > 0 && (
                <button className="btn btn-sm" onClick={() => setApprovalsOpen(true)}>
                  <Icon name="shield" size={13} /> {t("flows.approvals.button", { n: approvals.length })}
                </button>
              )}
              {isBroadcast && (
                <button className="btn btn-sm" onClick={() => setBroadcastOpen(true)}>
                  <Icon name="send" size={13} /> {t("flows.broadcast.button")}
                </button>
              )}
              <button
                className={`btn btn-sm ${insightsOpen ? "btn-primary" : ""}`}
                onClick={() => {
                  setInsightsOpen((v) => !v);
                  setSelectedId(null);
                }}
              >
                <Icon name="chart" size={13} /> {t("flows.insights")}
              </button>
              <button className="btn btn-sm" onClick={() => setTestOpen(true)}>
                <Icon name="play" size={13} /> {t("flows.test")}
              </button>
              <button className="btn btn-sm" onClick={save} disabled={saving || !dirty}>
                {saving ? <div className="spinner" /> : <Icon name="save" size={13} />} {t("common.save")}
              </button>
              {flow.status === "active" ? (
                <button className="btn btn-sm" onClick={() => setStatus("paused")}>
                  <Icon name="pause" size={13} /> {t("flows.pause")}
                </button>
              ) : (
                <button className="btn btn-sm btn-primary" onClick={() => setStatus("active")}>
                  <Icon name="play" size={13} /> {t("flows.activate")}
                </button>
              )}
              <button className="btn btn-sm btn-ghost btn-icon" onClick={removeFlow} title={t("common.delete")}>
                <Icon name="trash" size={14} />
              </button>
            </header>

            <div className="flow-canvas">
              <div className="flow-palette">
                <div className="tiny muted" style={{ marginBottom: 6, paddingLeft: 2 }}>
                  {t("flows.palette")}
                </div>
                {PALETTE.map((kind) => (
                  <button
                    key={kind}
                    className="palette-item"
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData("application/sk-node", kind)}
                    onClick={() => {
                      const y = 120 + Math.random() * 120;
                      addNode(kind, { x: 220 + Math.random() * 120, y });
                    }}
                  >
                    <span className={`fnode-icon tone-${KIND_META[kind].tone}`}>
                      <Icon name={KIND_META[kind].icon} size={12} />
                    </span>
                    {t(`flows.kind.${kind}`)}
                  </button>
                ))}
              </div>

              <div className="flow-canvas-inner" ref={wrapper} onDrop={onDrop} onDragOver={(e) => e.preventDefault()}>
              <StatsCtx.Provider value={statsValue}>
              <ReactFlow
                nodes={nodes}
                edges={edges}
                nodeTypes={NODE_TYPES}
                onNodesChange={(changes) => {
                  onNodesChange(changes);
                  if (changes.some((c) => c.type === "position" && (c as any).dragging === false)) setDirty(true);
                }}
                onEdgesChange={onEdgesChange}
                onConnect={onConnect}
                onInit={setInstance}
                onNodeClick={(_, node) => {
                  setSelectedId(node.id);
                  setInsightsOpen(false);
                }}
                onPaneClick={() => setSelectedId(null)}
                fitView
                fitViewOptions={{ padding: 0.18, minZoom: 0.12, maxZoom: 0.95 }}
                minZoom={0.12}
                maxZoom={1.8}
                proOptions={{ hideAttribution: true }}
              >
                <Background color="#1e2537" gap={18} size={1} />
                <Controls showInteractive={false} />
                <MiniMap
                  pannable
                  zoomable
                  maskColor="rgba(8,11,20,0.7)"
                  style={{ background: "#0d1220", border: "1px solid #1e2537", width: 138, height: 92 }}
                  nodeColor={(n: any) => TONE_HEX[(n?.data?.kind as Kind) ?? "message"] ?? "#4b5878"}
                  nodeStrokeWidth={0}
                  nodeBorderRadius={3}
                />
              </ReactFlow>
              </StatsCtx.Provider>

              {insightsOpen && !selected && (
                <InsightsPanel
                  analytics={analytics}
                  nodes={nodes}
                  showStats={showStats}
                  onToggleStats={() => setShowStats((v) => !v)}
                  onClose={() => setInsightsOpen(false)}
                />
              )}

              {selected && (
                <NodeInspector
                  node={selected}
                  onClose={() => setSelectedId(null)}
                  onChange={(data) => patchNode(selected.id, () => data)}
                />
              )}
              </div>
            </div>
          </>
        )}
      </section>

      <Modal open={approvalsOpen} title={t("flows.approvals.title")} onClose={() => setApprovalsOpen(false)} wide>
        {!approvals.length ? (
          <div className="tiny muted">{t("flows.approvals.empty")}</div>
        ) : (
          <div className="col" style={{ gap: 8 }}>
            {approvals.map((a) => (
              <div key={a.runId} className="approval-row">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="small strong">{a.flowName}</div>
                  <div className="tiny muted">
                    {a.contactName ?? t("common.unknown")}
                    {a.note ? ` · ${a.note}` : ""}
                    {a.startedAt ? ` · ${relativeTime(a.startedAt)}` : ""}
                  </div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={async () => {
                      await api(`/api/flows/approvals/${a.runId}`, { method: "POST", body: { approve: true } });
                      await loadApprovals();
                      toast.push(t("flows.approvals.approved"), "success");
                    }}
                  >
                    <Icon name="check" size={13} /> {t("flows.approvals.approve")}
                  </button>
                  <button
                    className="btn btn-sm"
                    onClick={async () => {
                      await api(`/api/flows/approvals/${a.runId}`, { method: "POST", body: { approve: false } });
                      await loadApprovals();
                      toast.push(t("flows.approvals.rejected"), "info");
                    }}
                  >
                    {t("flows.approvals.reject")}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Modal>

      {flow && (
        <BroadcastPanel
          flow={flow}
          open={broadcastOpen}
          onClose={() => setBroadcastOpen(false)}
          onSent={() => void loadList()}
        />
      )}

      <Modal open={testOpen} title={t("flows.testTitle")} onClose={() => setTestOpen(false)} wide>
        <div className="col" style={{ gap: 12 }}>
          <div className="field">
            <label>{t("flows.testMessage")}</label>
            <textarea
              className="input"
              rows={2}
              value={testMessage}
              onChange={(e) => setTestMessage(e.target.value)}
            />
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn btn-primary" onClick={runTest}>
              <Icon name="play" size={13} /> {t("flows.runTest")}
            </button>
            <button className="btn" onClick={runNow} disabled={running}>
              {running ? <div className="spinner" /> : <Icon name="bolt" size={13} />} {t("flows.runNow")}
            </button>
          </div>
          <div className="tiny muted">{t("flows.runNowHint")}</div>
          {trace && (
            <div className="trace">
              {trace.length === 0 && <div className="tiny muted">{t("flows.noTrace")}</div>}
              {trace.map((step, i) => (
                <div key={`${step.nodeId}-${i}`} className="trace-row">
                  <span className="trace-index">{i + 1}</span>
                  <span className={`fnode-icon tone-${KIND_META[step.kind as Kind]?.tone ?? "end"}`}>
                    <Icon name={KIND_META[step.kind as Kind]?.icon ?? "stop"} size={11} />
                  </span>
                  <span className="small truncate">{step.detail}</span>
                </div>
              ))}
            </div>
          )}
          {runs.length > 0 && (
            <div>
              <div className="small strong" style={{ marginBottom: 6 }}>
                {t("flows.recentRuns")}
              </div>
              <div className="col" style={{ gap: 4 }}>
                {runs.slice(0, 5).map((r) => (
                  <div key={r.id} className="row tiny muted" style={{ gap: 8 }}>
                    <Badge tone={r.status === "completed" ? "green" : r.status === "failed" ? "red" : "blue"}>
                      {t(`flows.run.${r.status}`)}
                    </Badge>
                    <span className="truncate">{r.contactName ?? r.id}</span>
                    <span className="spacer" />
                    <span>{relativeTime(r.startedAt)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </Modal>

      <NewFlowModal
        open={newOpen}
        name={newName}
        onName={setNewName}
        onClose={() => setNewOpen(false)}
        onCreate={createFlow}
      />
    </div>
  );
}

// ─── Inspector ──────────────────────────────────────────────────────────────

// ─── Insights ───────────────────────────────────────────────────────────────

function InsightsPanel({
  analytics,
  nodes,
  showStats,
  onToggleStats,
  onClose,
}: {
  analytics: Analytics | null;
  nodes: Node<NodeData>[];
  showStats: boolean;
  onToggleStats: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const stats = analytics?.nodes ?? {};

  // Reading order: left to right, then top to bottom — matches how the flow runs.
  const ordered = useMemo(
    () => [...nodes].sort((a, b) => a.position.x - b.position.x || a.position.y - b.position.y),
    [nodes],
  );

  const maxEntered = Math.max(1, ...ordered.map((n) => stats[n.id]?.entered ?? 0));

  // The API only returns days that had runs; pad to a fixed 14 so the
  // sparkline keeps a stable scale instead of stretching a single bar.
  const series = useMemo(() => {
    const byDay = new Map((analytics?.daily ?? []).map((d) => [d.day, d.runs]));
    const out: Array<{ day: string; runs: number }> = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = d.toISOString().slice(0, 10);
      out.push({ day: key, runs: byDay.get(key) ?? 0 });
    }
    return out;
  }, [analytics]);
  const peak = Math.max(1, ...series.map((d) => d.runs));
  const hasData = (analytics?.totalRuns ?? 0) > 0 || ordered.some((n) => stats[n.id]);

  return (
    <div className="flow-insights">
      <div className="row" style={{ gap: 8, marginBottom: 10 }}>
        <span className="fnode-icon tone-condition">
          <Icon name="chart" size={12} />
        </span>
        <span className="small strong">{t("flows.insights.title")}</span>
        <div className="spacer" />
        <button className="btn btn-sm btn-ghost btn-icon" onClick={onClose} title={t("common.close")}>
          <Icon name="close" size={13} />
        </button>
      </div>

      {!hasData ? (
        <div className="tiny muted">{t("flows.insights.noData")}</div>
      ) : (
        <>
          <div className="insight-kpis">
            <div className="insight-kpi">
              <span className="insight-kpi-value">{analytics?.totalRuns ?? 0}</span>
              <span className="insight-kpi-label">{t("flows.insights.totalRuns")}</span>
            </div>
            <div className="insight-kpi">
              <span className="insight-kpi-value tone-good">{analytics?.runs.completed ?? 0}</span>
              <span className="insight-kpi-label">{t("flows.insights.completed")}</span>
            </div>
            <div className="insight-kpi">
              <span className="insight-kpi-value tone-bad">{analytics?.runs.failed ?? 0}</span>
              <span className="insight-kpi-label">{t("flows.insights.failed")}</span>
            </div>
            <div className="insight-kpi">
              <span className="insight-kpi-value">
                {analytics?.avgSeconds != null
                  ? t("flows.insights.seconds", { n: analytics.avgSeconds })
                  : "—"}
              </span>
              <span className="insight-kpi-label">{t("flows.insights.avgTime")}</span>
            </div>
          </div>

          <div style={{ marginTop: 14 }}>
            <div className="tiny muted" style={{ marginBottom: 6 }}>
              {t("flows.insights.last14")}
            </div>
            {/* SVG rather than flex divs: the bars need exact geometry, and
                CSS flex sizing on percentage heights proved unreliable here. */}
            <svg className="insight-spark" viewBox="0 0 140 30" preserveAspectRatio="none" role="img">
              {series.map((d, i) => {
                const h = d.runs ? Math.max(3, (d.runs / peak) * 26) : 2;
                return (
                  <rect
                    key={d.day}
                    x={i * 10 + 1}
                    y={28 - h}
                    width={7.5}
                    height={h}
                    rx={1.5}
                    className={d.runs ? "spark-on" : "spark-off"}
                  >
                    <title>{`${d.day}: ${d.runs}`}</title>
                  </rect>
                );
              })}
            </svg>
          </div>

          <div style={{ marginTop: 14 }}>
            <div className="row" style={{ gap: 6, marginBottom: 8 }}>
              <span className="tiny muted">{t("flows.insights.funnel")}</span>
              <div className="spacer" />
              <label className="insight-toggle">
                <input type="checkbox" checked={showStats} onChange={onToggleStats} />
                {t("flows.insights.showOnCanvas")}
              </label>
            </div>

            <div className="col" style={{ gap: 6 }}>
              {ordered.map((n, i) => {
                const st = stats[n.id];
                const entered = st?.entered ?? 0;
                const prev = i > 0 ? stats[ordered[i - 1].id]?.entered ?? 0 : entered;
                const drop = i > 0 && prev > 0 && entered < prev ? Math.round(((prev - entered) / prev) * 100) : 0;
                const kind = n.data?.kind ?? "end";
                return (
                  <div key={n.id} className="funnel-row">
                    <span className={`fnode-icon tone-${KIND_META[kind]?.tone ?? "end"}`}>
                      <Icon name={KIND_META[kind]?.icon ?? "stop"} size={10} />
                    </span>
                    <span className="small truncate funnel-label">{n.data?.label || t(`flows.kind.${kind}`)}</span>
                    <div className="funnel-track">
                      <div
                        className={`funnel-fill ${st?.failed ? "bad" : ""}`}
                        style={{ width: `${(entered / maxEntered) * 100}%` }}
                      />
                    </div>
                    <span className="funnel-count">{entered}</span>
                    {drop > 0 && <span className="funnel-drop">−{drop}%</span>}
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ─── Broadcast ──────────────────────────────────────────────────────────────

interface BroadcastStats {
  queued: number;
  running: number;
  completed: number;
  failed: number;
  skipped: number;
  cancelled: number;
  total: number;
}

function BroadcastPanel({
  flow,
  open,
  onClose,
  onSent,
}: {
  flow: FlowSummary;
  open: boolean;
  onClose: () => void;
  onSent: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [stage, setStage] = useState("");
  const [tag, setTag] = useState("");
  const [preview, setPreview] = useState<{ total: number; reachable: number } | null>(null);
  const [stats, setStats] = useState<BroadcastStats | null>(null);
  const [sending, setSending] = useState(false);

  const loadStats = useCallback(async () => {
    const data = await api<{ stats: BroadcastStats }>(`/api/flows/${flow.id}/broadcast`);
    setStats(data.stats);
  }, [flow.id]);

  const loadPreview = useCallback(async () => {
    const data = await api<{ total: number; reachable: number }>(`/api/flows/${flow.id}/broadcast/preview`, {
      method: "POST",
      body: { stage: stage || undefined, tag: tag.trim() || undefined },
    });
    setPreview(data);
  }, [flow.id, stage, tag]);

  useEffect(() => {
    if (!open) return;
    void loadStats();
  }, [open, loadStats]);

  // Debounced so typing a tag does not fire a query per keystroke.
  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => void loadPreview().catch(() => setPreview(null)), 320);
    return () => window.clearTimeout(id);
  }, [open, loadPreview]);

  const send = async () => {
    setSending(true);
    try {
      const res = await api<{ enrolled: number; total: number }>(`/api/flows/${flow.id}/broadcast`, {
        method: "POST",
        body: { stage: stage || undefined, tag: tag.trim() || undefined },
      });
      toast.push(t("flows.broadcast.queued", { n: res.enrolled }), "success");
      await loadStats();
      onSent();
    } catch (err) {
      toast.push((err as Error).message, "error");
    } finally {
      setSending(false);
    }
  };

  const cancel = async () => {
    const res = await api<{ cancelled: number }>(`/api/flows/${flow.id}/broadcast/cancel`, { method: "POST" });
    toast.push(t("flows.broadcast.cancelled", { n: res.cancelled }), "info");
    await loadStats();
  };

  return (
    <Modal open={open} title={t("flows.broadcast.title")} onClose={onClose}>
      <div className="col" style={{ gap: 12 }}>
        <div className="field">
          <label>{t("flows.broadcast.stage")}</label>
          <select className="input" value={stage} onChange={(e) => setStage(e.target.value)}>
            <option value="">{t("flows.broadcast.allStages")}</option>
            {CONTACT_STAGES.map((s) => (
              <option key={s} value={s}>
                {t(`contact.stage.${s}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>{t("flows.broadcast.tag")}</label>
          <input
            className="input"
            value={tag}
            onChange={(e) => setTag(e.target.value)}
            placeholder="webinar"
          />
          <div className="tiny muted" style={{ marginTop: 4 }}>
            {t("flows.broadcast.tagHint")}
          </div>
        </div>

        <div className="broadcast-preview">
          <div>
            <div className="insight-kpi-value">{preview?.reachable ?? "—"}</div>
            <div className="insight-kpi-label">{t("flows.broadcast.reachable")}</div>
          </div>
          <div>
            <div className="insight-kpi-value">{preview?.total ?? "—"}</div>
            <div className="insight-kpi-label">{t("flows.broadcast.matched")}</div>
          </div>
        </div>

        {stats && stats.total > 0 && (
          <div>
            <div className="tiny muted" style={{ marginBottom: 6 }}>
              {t("flows.broadcast.progress")}
            </div>
            <div className="broadcast-stats">
              <span className="tiny">{t("flows.broadcast.queuedLabel", { n: stats.queued })}</span>
              <span className="tiny">{t("flows.broadcast.sentLabel", { n: stats.completed })}</span>
              <span className="tiny">{t("flows.broadcast.failedLabel", { n: stats.failed })}</span>
              <span className="tiny">{t("flows.broadcast.skippedLabel", { n: stats.skipped })}</span>
            </div>
          </div>
        )}

        <div className="row" style={{ gap: 8 }}>
          <button
            className="btn btn-primary"
            onClick={send}
            disabled={sending || !preview?.reachable || flow.status !== "active"}
          >
            {sending ? <div className="spinner" /> : <Icon name="send" size={13} />}{" "}
            {t("flows.broadcast.send")}
          </button>
          {!!stats?.queued && (
            <button className="btn" onClick={cancel}>
              {t("flows.broadcast.cancel")}
            </button>
          )}
        </div>

        {flow.status !== "active" && <div className="tiny muted">{t("flows.broadcast.needActive")}</div>}
        <div className="tiny muted">{t("flows.broadcast.hint")}</div>
      </div>
    </Modal>
  );
}

function NodeInspector({
  node,
  onChange,
  onClose,
}: {
  node: Node<NodeData>;
  onChange: (data: NodeData) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const data = node.data ?? { kind: "end" as Kind };
  const config = data.config ?? {};
  const kind = data.kind;

  const setConfig = (patch: Record<string, any>) =>
    onChange({ ...data, config: { ...config, ...patch } });

  return (
    <div className="node-inspector">
      <div className="row" style={{ gap: 8, marginBottom: 10 }}>
        <span className={`fnode-icon tone-${KIND_META[kind]?.tone ?? "end"}`}>
          <Icon name={KIND_META[kind]?.icon ?? "stop"} size={12} />
        </span>
        <span className="small strong">{t(`flows.kind.${kind}`)}</span>
        <div className="spacer" />
        <button className="btn btn-sm btn-ghost btn-icon" onClick={onClose}>
          <Icon name="close" size={13} />
        </button>
      </div>

      <div className="field">
        <label>{t("flows.node.label")}</label>
        <input
          className="input"
          value={data.label ?? ""}
          placeholder={t(`flows.kind.${kind}`)}
          onChange={(e) => onChange({ ...data, label: e.target.value })}
        />
      </div>

      {kind === "trigger" && (
        <>
          <div className="field">
            <label>{t("flows.node.triggerType")}</label>
            <select
              className="input"
              value={config.triggerType ?? "inbound_message"}
              onChange={(e) => setConfig({ triggerType: e.target.value })}
            >
              <option value="inbound_message">{t("flows.trigger.inbound_message")}</option>
              <option value="keyword">{t("flows.trigger.keyword")}</option>
              <option value="contact_created">{t("flows.trigger.contact_created")}</option>
              <option value="deal_stage_changed">{t("flows.trigger.deal_stage_changed")}</option>
              <option value="no_reply_timeout">{t("flows.trigger.no_reply_timeout")}</option>
              <option value="broadcast">{t("flows.trigger.broadcast")}</option>
            </select>
          </div>

          {config.triggerType === "keyword" && (
            <div className="field">
              <label>{t("flows.node.keywords")}</label>
              <input
                className="input"
                value={(config.keywords ?? []).join(", ")}
                placeholder="harga, promo, order"
                onChange={(e) =>
                  setConfig({
                    keywords: e.target.value
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
              />
              <div className="tiny muted" style={{ marginTop: 4 }}>
                {t("flows.node.keywordsHint")}
              </div>
            </div>
          )}

          {config.triggerType === "no_reply_timeout" && (
            <div className="field">
              <label>{t("flows.trigger.hours")}</label>
              <input
                className="input"
                type="number"
                min={1}
                max={720}
                value={config.hours ?? 24}
                onChange={(e) => setConfig({ hours: Math.max(1, Number(e.target.value) || 1) })}
              />
              <div className="tiny muted" style={{ marginTop: 4 }}>
                {t("flows.trigger.noReplyHint")}
              </div>
            </div>
          )}

          {config.triggerType === "deal_stage_changed" && (
            <div className="field">
              <label>{t("flows.trigger.stage")}</label>
              <select
                className="input"
                value={config.stage ?? "any"}
                onChange={(e) => setConfig({ stage: e.target.value })}
              >
                <option value="any">{t("flows.trigger.anyStage")}</option>
                {DEAL_STAGES.map((s) => (
                  <option key={s} value={s}>
                    {t(`deal.stage.${s}`)}
                  </option>
                ))}
              </select>
            </div>
          )}

          {(config.triggerType === "contact_created" ||
            config.triggerType === "deal_stage_changed") && (
            <div className="tiny muted">{t("flows.trigger.eventHint")}</div>
          )}

          {config.triggerType === "broadcast" && (
            <div className="tiny muted">{t("flows.trigger.broadcastHint")}</div>
          )}

          {(config.triggerType === "inbound_message" || config.triggerType === "keyword") && (
            <div className="field">
              <label>{t("flows.node.platforms")}</label>
              <div className="chip-row">
                {["instagram", "facebook", "whatsapp", "x", "tiktok", "threads"].map((p) => {
                  const on = (config.platforms ?? []).includes(p);
                  return (
                    <button
                      key={p}
                      className={`chip ${on ? "on" : ""}`}
                      onClick={() =>
                        setConfig({
                          platforms: on
                            ? (config.platforms ?? []).filter((x: string) => x !== p)
                            : [...(config.platforms ?? []), p],
                        })
                      }
                    >
                      {p}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      {kind === "approval" && (
        <div className="field">
          <label>{t("flows.node.approvalNote")}</label>
          <input
            className="input"
            value={config.note ?? ""}
            placeholder={t("flows.node.approvalNotePlaceholder")}
            onChange={(e) => setConfig({ note: e.target.value })}
          />
          <div className="tiny muted" style={{ marginTop: 4 }}>
            {t("flows.node.approvalHint")}
          </div>
        </div>
      )}

      {kind === "message" && (
        <div className="field">
          <label>{t("flows.node.text")}</label>
          <textarea
            className="input"
            rows={5}
            value={config.text ?? ""}
            placeholder={t("flows.node.textPlaceholder")}
            onChange={(e) => setConfig({ text: e.target.value })}
          />
          <div className="tiny muted" style={{ marginTop: 4 }}>
            {t("flows.node.variablesHint")}
          </div>
        </div>
      )}

      {kind === "condition" && (
        <>
          <div className="field">
            <label>{t("flows.node.field")}</label>
            <select className="input" value={config.field ?? "message"} onChange={(e) => setConfig({ field: e.target.value })}>
              <option value="message">{t("flows.node.fieldMessage")}</option>
              <option value="tag">{t("flows.node.fieldTag")}</option>
              <option value="stage">{t("flows.node.fieldStage")}</option>
            </select>
          </div>
          <div className="field">
            <label>{t("flows.node.operator")}</label>
            <select
              className="input"
              value={config.operator ?? "contains"}
              onChange={(e) => setConfig({ operator: e.target.value })}
            >
              <option value="contains">{t("flows.op.contains")}</option>
              <option value="equals">{t("flows.op.equals")}</option>
              <option value="exists">{t("flows.op.exists")}</option>
            </select>
          </div>
          <div className="field">
            <label>{t("flows.node.value")}</label>
            <input
              className="input"
              value={config.value ?? ""}
              onChange={(e) => setConfig({ value: e.target.value })}
            />
          </div>
        </>
      )}

      {kind === "delay" && (
        <div className="row" style={{ gap: 8 }}>
          <div className="field" style={{ flex: 1 }}>
            <label>{t("flows.node.amount")}</label>
            <input
              className="input"
              type="number"
              min={1}
              value={config.amount ?? 1}
              onChange={(e) => setConfig({ amount: Number(e.target.value) })}
            />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <label>{t("flows.node.unit")}</label>
            <select className="input" value={config.unit ?? "minutes"} onChange={(e) => setConfig({ unit: e.target.value })}>
              <option value="minutes">{t("flows.unit.minutes")}</option>
              <option value="hours">{t("flows.unit.hours")}</option>
              <option value="days">{t("flows.unit.days")}</option>
            </select>
          </div>
        </div>
      )}

      {kind === "tag" && (
        <div className="field">
          <label>{t("flows.node.tags")}</label>
          <input
            className="input"
            value={(config.tags ?? []).join(", ")}
            placeholder="vip, inquiry"
            onChange={(e) =>
              setConfig({
                tags: e.target.value
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
        </div>
      )}

      {kind === "assign" && (
        <div className="field">
          <label>{t("flows.node.assignMode")}</label>
          <select
            className="input"
            value={config.mode ?? "round_robin"}
            onChange={(e) => setConfig({ mode: e.target.value, userId: null })}
          >
            <option value="round_robin">{t("flows.node.roundRobin")}</option>
            <option value="keep">{t("flows.node.keepAssignee")}</option>
          </select>
        </div>
      )}

      {kind === "deal" && (
        <>
          <div className="field">
            <label>{t("flows.node.stage")}</label>
            <select className="input" value={config.stage ?? "new"} onChange={(e) => setConfig({ stage: e.target.value })}>
              {["new", "contacted", "proposal", "won", "lost"].map((s) => (
                <option key={s} value={s}>
                  {t(`deal.stage.${s}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>{t("flows.node.valueIdr")}</label>
            <input
              className="input"
              type="number"
              value={config.value ?? 0}
              onChange={(e) => setConfig({ value: Number(e.target.value) })}
            />
          </div>
        </>
      )}

      {kind === "webhook" && (
        <>
          <div className="field">
            <label>URL</label>
            <input
              className="input"
              value={config.url ?? ""}
              placeholder="https://hooks.example.com/..."
              onChange={(e) => setConfig({ url: e.target.value })}
            />
          </div>
          <div className="field">
            <label>{t("flows.node.method")}</label>
            <select className="input" value={config.method ?? "POST"} onChange={(e) => setConfig({ method: e.target.value })}>
              <option>POST</option>
              <option>GET</option>
            </select>
          </div>
        </>
      )}

      {kind === "ai_reply" && <div className="tiny muted">{t("flows.node.aiHint")}</div>}
      {kind === "end" && <div className="tiny muted">{t("flows.node.endHint")}</div>}
    </div>
  );
}

function NewFlowModal({
  open,
  name,
  onName,
  onClose,
  onCreate,
}: {
  open: boolean;
  name: string;
  onName: (v: string) => void;
  onClose: () => void;
  onCreate: () => void;
}) {
  const { t } = useI18n();
  return (
    <Modal
      open={open}
      title={t("flows.new")}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button className="btn btn-primary" onClick={onCreate}>
            {t("common.create")}
          </button>
        </>
      }
    >
      <div className="field">
        <label>{t("common.name")}</label>
        <input
          className="input"
          autoFocus
          value={name}
          placeholder={t("flows.namePlaceholder")}
          onChange={(e) => onName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && onCreate()}
        />
      </div>
    </Modal>
  );
}

function defaultConfig(kind: Kind): Record<string, any> {
  switch (kind) {
    case "message":
      return { text: "" };
    case "condition":
      return { field: "message", operator: "contains", value: "" };
    case "delay":
      return { amount: 1, unit: "hours" };
    case "tag":
      return { tags: [] };
    case "assign":
      return { mode: "round_robin" };
    case "deal":
      return { stage: "new", value: 0 };
    case "webhook":
      return { url: "", method: "POST" };
    default:
      return {};
  }
}
