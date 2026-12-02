// Dry run behind the editor's "Test" button. Pure: no D1, no network — which is
// what makes it safe to call on every keystroke.

import { MAX_STEPS, entryNode, nodeById, resolveNext, type FlowGraph } from "./types";

// ─── Dry run (the "Test" button) ────────────────────────────────────────────

export interface TraceStep {
  nodeId: string;
  kind: string;
  detail: string;
  status: "ok" | "skipped" | "failed";
}

/** Walks the graph without side effects, so the builder can show a trace. */
export function simulateFlow(graph: FlowGraph, message: string): { steps: TraceStep[]; completed: boolean } {
  const steps: TraceStep[] = [];
  let current = entryNode(graph);
  let guard = 0;
  const vars: Record<string, string> = { message };

  while (current && guard < MAX_STEPS) {
    guard++;
    const kind = current.data?.kind ?? "end";
    const config = current.data?.config ?? {};

    switch (kind) {
      case "trigger":
        steps.push({ nodeId: current.id, kind, detail: "triggered", status: "ok" });
        break;
      case "message":
        steps.push({
          nodeId: current.id,
          kind,
          detail: `would send: ${String(config.text ?? "").slice(0, 120)}`,
          status: config.text ? "ok" : "skipped",
        });
        break;
      case "ai_reply":
        steps.push({ nodeId: current.id, kind, detail: "would ask the AI agent to reply", status: "ok" });
        break;
      case "condition": {
        const field = String(config.field ?? "message");
        const operator = String(config.operator ?? "contains");
        const expected = String(config.value ?? "").toLowerCase();
        const actual = String(vars[field] ?? "").toLowerCase();
        const passed = operator === "equals" ? actual === expected : actual.includes(expected);
        steps.push({
          nodeId: current.id,
          kind,
          detail: `${field} ${operator} "${expected}" → ${passed ? "yes" : "no"}`,
          status: "ok",
        });
        const nextId = resolveNext(graph, current.id, passed ? "yes" : "no");
        current = nodeById(graph, nextId);
        continue;
      }
      case "delay":
        steps.push({
          nodeId: current.id,
          kind,
          detail: `would wait ${config.amount ?? 1} ${config.unit ?? "minutes"}`,
          status: "ok",
        });
        break;
      case "tag":
        steps.push({ nodeId: current.id, kind, detail: `would tag: ${(config.tags ?? []).join(", ")}`, status: "ok" });
        break;
      case "assign":
        steps.push({ nodeId: current.id, kind, detail: "would assign an agent", status: "ok" });
        break;
      case "deal":
        steps.push({
          nodeId: current.id,
          kind,
          detail: `would move deal to ${config.stage ?? "new"}`,
          status: "ok",
        });
        break;
      case "webhook":
        steps.push({ nodeId: current.id, kind, detail: `would POST ${config.url ?? "?"}`, status: "ok" });
        break;
      case "approval":
        steps.push({ nodeId: current.id, kind, detail: "would wait for a human to approve", status: "ok" });
        return { steps, completed: false };
      default:
        steps.push({ nodeId: current.id, kind: "end", detail: "end", status: "ok" });
        return { steps, completed: true };
    }

    const nextId = resolveNext(graph, current.id);
    current = nodeById(graph, nextId);
  }

  return { steps, completed: !current };
}
