// Graph shape shared by the engine, the routes and the editor.
//
// Deliberately dependency-light: `simulate.ts` needs these types and helpers but
// must not pull in D1, the queue or the realtime broadcaster.

import { parseJson } from "../db";

// ─── Graph types (mirrors the frontend) ─────────────────────────────────────

export type NodeKind =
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

export interface FlowNode {
  id: string;
  type?: string;
  position: { x: number; y: number };
  data: { kind: NodeKind; label?: string; config?: Record<string, any> };
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  label?: string;
}

export interface FlowGraph {
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export interface FlowRow {
  id: string;
  tenant_id: string;
  name: string;
  description: string | null;
  status: string;
  trigger_type: string;
  trigger_config: string;
  graph: string;
  runs_count: number;
  last_run_at: string | null;
}

export const MAX_STEPS = 24;

export function parseGraph(raw: string | null | undefined): FlowGraph {
  const graph = parseJson<FlowGraph>(raw, { nodes: [], edges: [] });
  return {
    nodes: Array.isArray(graph?.nodes) ? graph.nodes : [],
    edges: Array.isArray(graph?.edges) ? graph.edges : [],
  };
}

export function nodeById(graph: FlowGraph, id: string | null | undefined): FlowNode | null {
  if (!id) return null;
  return graph.nodes.find((n) => n.id === id) ?? null;
}

/** First node in the graph — the trigger. Falls back to the topmost node. */
export function entryNode(graph: FlowGraph): FlowNode | null {
  const trigger = graph.nodes.find((n) => n.data?.kind === "trigger");
  if (trigger) return trigger;
  return [...graph.nodes].sort((a, b) => a.position.y - b.position.y)[0] ?? null;
}

export function resolveNext(graph: FlowGraph, nodeId: string, handle?: string): string | null {
  const outgoing = graph.edges.filter((e) => e.source === nodeId);
  if (!outgoing.length) return null;
  if (handle) {
    const match = outgoing.find((e) => (e.sourceHandle ?? "yes") === handle);
    if (match) return match.target;
  }
  return outgoing[0].target;
}
