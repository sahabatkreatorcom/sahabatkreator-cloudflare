import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import {
  advanceRun,
  decideApproval,
  parseGraph,
  pendingApprovals,
  resumeDueRuns,
  runFlowsForMessage,
  simulateFlow,
  startRun,
  type FlowGraph,
  type FlowRow,
} from "../src/lib/flows";

/**
 * The flow engine is the most intricate part of the app: it walks a graph, writes
 * to five tables and parks runs for later. It was previously a 1.210-line file
 * with no tests — these cover the paths that would silently corrupt data rather
 * than throw (wrong branch taken, run never resumed, tag not merged).
 *
 * Everything here avoids `message` / `ai_reply` / `webhook` nodes: those reach the
 * network. The engine's branching and persistence are what matter, and they are
 * fully exercisable with tag / assign / deal / condition / delay / approval.
 */

const TENANT = "tnt_flowtest";
const CONTACT = "ct_flowtest";
const CONVO = "cv_flowtest";
const USER = "usr_flowtest";

async function resetFixtures(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM flow_steps WHERE run_id IN (SELECT id FROM flow_runs WHERE tenant_id = ?)`,
    ).bind(TENANT),
    env.DB.prepare(`DELETE FROM flow_runs WHERE tenant_id = ?`).bind(TENANT),
    env.DB.prepare(`DELETE FROM flows WHERE tenant_id = ?`).bind(TENANT),
    env.DB.prepare(`DELETE FROM deals WHERE tenant_id = ?`).bind(TENANT),
  ]);

  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR REPLACE INTO tenants (id, slug, name, plan, status)
       VALUES (?, 'flowtest', 'Flow Test', 'trial', 'active')`,
    ).bind(TENANT),
    env.DB.prepare(
      `INSERT OR REPLACE INTO users (id, email, password_hash, name)
       VALUES (?, 'flowtest@example.test', 'not-a-real-hash', 'Flow Tester')`,
    ).bind(USER),
    env.DB.prepare(
      `INSERT OR REPLACE INTO memberships (id, tenant_id, user_id, role, status)
       VALUES ('mem_flowtest', ?, ?, 'owner', 'active')`,
    ).bind(TENANT, USER),
    env.DB.prepare(
      `INSERT OR REPLACE INTO contacts (id, tenant_id, name, stage, tags)
       VALUES (?, ?, 'Budi', 'lead', '[]')`,
    ).bind(CONTACT, TENANT),
    env.DB.prepare(
      `INSERT OR REPLACE INTO conversations (id, tenant_id, contact_id, platform, status)
       VALUES (?, ?, ?, 'instagram', 'open')`,
    ).bind(CONVO, TENANT, CONTACT),
  ]);
}

async function makeFlow(
  id: string,
  graph: FlowGraph,
  options: { status?: string; triggerType?: string; triggerConfig?: Record<string, unknown> } = {},
): Promise<FlowRow> {
  await env.DB.prepare(
    `INSERT OR REPLACE INTO flows (id, tenant_id, name, status, trigger_type, trigger_config, graph)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      TENANT,
      `Flow ${id}`,
      options.status ?? "active",
      options.triggerType ?? "inbound_message",
      JSON.stringify(options.triggerConfig ?? {}),
      JSON.stringify(graph),
    )
    .run();

  const row = await env.DB.prepare(`SELECT * FROM flows WHERE id = ?`)
    .bind(id)
    .first<FlowRow>();
  return row as FlowRow;
}

/** trigger → tag → condition ─yes→ assign → deal → end
 *                            └─no─→ end
 */
function branchingGraph(): FlowGraph {
  return {
    nodes: [
      { id: "t1", position: { x: 0, y: 0 }, data: { kind: "trigger" } },
      { id: "g1", position: { x: 0, y: 1 }, data: { kind: "tag", config: { tags: ["vip", "hot"] } } },
      {
        id: "c1",
        position: { x: 0, y: 2 },
        data: { kind: "condition", config: { field: "message", operator: "contains", value: "harga" } },
      },
      { id: "a1", position: { x: 0, y: 3 }, data: { kind: "assign", config: { userId: USER } } },
      {
        id: "d1",
        position: { x: 0, y: 4 },
        data: { kind: "deal", config: { stage: "qualified", value: 250000, title: "Lead panas" } },
      },
      { id: "e1", position: { x: 0, y: 5 }, data: { kind: "end" } },
    ],
    edges: [
      { id: "e_t1_g1", source: "t1", target: "g1" },
      { id: "e_g1_c1", source: "g1", target: "c1" },
      { id: "e_c1_yes", source: "c1", target: "a1", sourceHandle: "yes" },
      { id: "e_c1_no", source: "c1", target: "e1", sourceHandle: "no" },
      { id: "e_a1_d1", source: "a1", target: "d1" },
      { id: "e_d1_e1", source: "d1", target: "e1" },
    ],
  };
}

async function runGraph(graph: FlowGraph, message: string, flowId = "flw_test") {
  const flow = await makeFlow(flowId, graph);
  const runId = await startRun(env, flow, {
    conversationId: CONVO,
    contactId: CONTACT,
    message,
  });
  const outcome = await advanceRun(env, runId);
  return { runId, outcome };
}

beforeEach(resetFixtures);

// ─── Graph parsing ──────────────────────────────────────────────────────────

describe("parseGraph", () => {
  it("survives junk instead of throwing", () => {
    // A corrupted row must not take down the worker — the editor can still open
    // the flow and the operator can fix it.
    expect(parseGraph(null)).toEqual({ nodes: [], edges: [] });
    expect(parseGraph("")).toEqual({ nodes: [], edges: [] });
    expect(parseGraph("{not json")).toEqual({ nodes: [], edges: [] });
    expect(parseGraph('{"nodes":"nope","edges":5}')).toEqual({ nodes: [], edges: [] });
  });

  it("keeps a well-formed graph intact", () => {
    const graph = parseGraph(JSON.stringify(branchingGraph()));
    expect(graph.nodes.length).toBe(6);
    expect(graph.edges.length).toBe(6);
  });
});

// ─── Dry run ────────────────────────────────────────────────────────────────

describe("simulateFlow", () => {
  it("follows the yes branch when the condition matches", () => {
    const { steps, completed } = simulateFlow(branchingGraph(), "berapa harga paket?");
    expect(completed).toBe(true);
    expect(steps.map((s) => s.nodeId)).toEqual(["t1", "g1", "c1", "a1", "d1", "e1"]);
    expect(steps.find((s) => s.nodeId === "c1")?.detail).toContain("→ yes");
  });

  it("follows the no branch otherwise", () => {
    const { steps, completed } = simulateFlow(branchingGraph(), "halo kak");
    expect(completed).toBe(true);
    expect(steps.map((s) => s.nodeId)).toEqual(["t1", "g1", "c1", "e1"]);
    expect(steps.find((s) => s.nodeId === "c1")?.detail).toContain("→ no");
  });

  it("stops at a cycle instead of looping forever", () => {
    const cycle: FlowGraph = {
      nodes: [
        { id: "t1", position: { x: 0, y: 0 }, data: { kind: "trigger" } },
        { id: "x1", position: { x: 0, y: 1 }, data: { kind: "tag", config: { tags: ["a"] } } },
      ],
      edges: [
        { id: "e1", source: "t1", target: "x1" },
        { id: "e2", source: "x1", target: "t1" },
      ],
    };

    const { steps, completed } = simulateFlow(cycle, "hi");
    expect(completed).toBe(false);
    expect(steps.length).toBeLessThanOrEqual(24);
  });
});

// ─── Real run ───────────────────────────────────────────────────────────────

describe("advanceRun", () => {
  it("executes every side effect on the yes branch", async () => {
    const { runId, outcome } = await runGraph(branchingGraph(), "saya mau tanya harga");
    expect(outcome).toBe("completed");

    const contact = await env.DB.prepare(`SELECT tags FROM contacts WHERE id = ?`)
      .bind(CONTACT)
      .first<{ tags: string }>();
    expect(JSON.parse(contact?.tags ?? "[]")).toEqual(["vip", "hot"]);

    const deal = await env.DB.prepare(
      `SELECT stage, value FROM deals WHERE tenant_id = ? AND contact_id = ?`,
    )
      .bind(TENANT, CONTACT)
      .first<{ stage: string; value: number }>();
    expect(deal).toMatchObject({ stage: "qualified", value: 250000 });

    const convo = await env.DB.prepare(`SELECT assignee_id FROM conversations WHERE id = ?`)
      .bind(CONVO)
      .first<{ assignee_id: string }>();
    expect(convo?.assignee_id).toBe(USER);

    const steps = await env.DB.prepare(
      `SELECT node_type, status FROM flow_steps WHERE run_id = ? ORDER BY created_at, rowid`,
    )
      .bind(runId)
      .all<{ node_type: string; status: string }>();
    const kinds = steps.results.map((s) => s.node_type);
    expect(kinds).toContain("trigger");
    expect(kinds).toContain("tag");
    expect(kinds).toContain("condition");
    expect(kinds).toContain("deal");
    expect(kinds.at(-1)).toBe("end");
    expect(steps.results.every((s) => s.status === "ok")).toBe(true);
  });

  it("skips the side effects on the no branch", async () => {
    const { outcome } = await runGraph(branchingGraph(), "halo kak", "flw_test_no");
    expect(outcome).toBe("completed");

    const deals = await env.DB.prepare(`SELECT COUNT(*) AS c FROM deals WHERE tenant_id = ?`)
      .bind(TENANT)
      .first<{ c: number }>();
    expect(deals?.c).toBe(0);

    const convo = await env.DB.prepare(`SELECT assignee_id FROM conversations WHERE id = ?`)
      .bind(CONVO)
      .first<{ assignee_id: string | null }>();
    expect(convo?.assignee_id).toBeNull();
  });

  it("merges tags without duplicating them on a second run", async () => {
    await runGraph(branchingGraph(), "harga?", "flw_test_merge");
    // Same flow again: the tag node must not append "vip" twice.
    const flow = await env.DB.prepare(`SELECT * FROM flows WHERE id = 'flw_test_merge'`).first<FlowRow>();
    const second = await startRun(env, flow as FlowRow, { conversationId: CONVO, contactId: CONTACT, message: "harga lagi" });
    await advanceRun(env, second);

    const contact = await env.DB.prepare(`SELECT tags FROM contacts WHERE id = ?`)
      .bind(CONTACT)
      .first<{ tags: string }>();
    expect(JSON.parse(contact?.tags ?? "[]")).toEqual(["vip", "hot"]);
  });

  it("marks the run failed when the flow was deleted mid-flight", async () => {
    const flow = await makeFlow("flw_orphan", branchingGraph());
    const runId = await startRun(env, flow, { conversationId: CONVO, contactId: CONTACT, message: "harga" });
    await env.DB.prepare(`DELETE FROM flows WHERE id = 'flw_orphan'`).run();

    // The run row survives (no FK on flow deletion in this path) but the flow is
    // gone, so advancing must fail loudly rather than throw.
    const outcome = await advanceRun(env, runId);
    expect(outcome).toBe("failed");
  });
});

// ─── Delay + resume ─────────────────────────────────────────────────────────

describe("delay and resume", () => {
  const delayGraph = (): FlowGraph => ({
    nodes: [
      { id: "t1", position: { x: 0, y: 0 }, data: { kind: "trigger" } },
      { id: "w1", position: { x: 0, y: 1 }, data: { kind: "delay", config: { amount: 1, unit: "minutes" } } },
      { id: "g1", position: { x: 0, y: 2 }, data: { kind: "tag", config: { tags: ["followup"] } } },
      { id: "e1", position: { x: 0, y: 3 }, data: { kind: "end" } },
    ],
    edges: [
      { id: "e1", source: "t1", target: "w1" },
      { id: "e2", source: "w1", target: "g1" },
      { id: "e3", source: "g1", target: "e1" },
    ],
  });

  it("parks the run with a due date", async () => {
    const { runId, outcome } = await runGraph(delayGraph(), "halo");
    expect(outcome).toBe("waiting");

    const run = await env.DB.prepare(`SELECT status, next_run_at, current_node FROM flow_runs WHERE id = ?`)
      .bind(runId)
      .first<{ status: string; next_run_at: string | null; current_node: string | null }>();
    expect(run?.status).toBe("waiting");
    expect(run?.next_run_at).toBeTruthy();
    // Resumes *after* the delay node, not on it.
    expect(run?.current_node).toBe("g1");
  });

  it("resumes a run whose due date has passed, and only that one", async () => {
    const { runId } = await runGraph(delayGraph(), "halo");
    const future = await runGraph(delayGraph(), "halo lagi", "flw_future");

    // Push the first run's due date into the past; leave the second one alone.
    await env.DB.prepare(`UPDATE flow_runs SET next_run_at = datetime('now','-1 minutes') WHERE id = ?`)
      .bind(runId)
      .run();

    const resumed = await resumeDueRuns(env, 10);
    expect(resumed).toBe(1);

    const done = await env.DB.prepare(`SELECT status FROM flow_runs WHERE id = ?`)
      .bind(runId)
      .first<{ status: string }>();
    expect(done?.status).toBe("completed");

    const still = await env.DB.prepare(`SELECT status FROM flow_runs WHERE id = ?`)
      .bind(future.runId)
      .first<{ status: string }>();
    expect(still?.status).toBe("waiting");

    const contact = await env.DB.prepare(`SELECT tags FROM contacts WHERE id = ?`)
      .bind(CONTACT)
      .first<{ tags: string }>();
    expect(JSON.parse(contact?.tags ?? "[]")).toContain("followup");
  });
});

// ─── Approval gate ──────────────────────────────────────────────────────────

describe("approval gate", () => {
  const approvalGraph = (): FlowGraph => ({
    nodes: [
      { id: "t1", position: { x: 0, y: 0 }, data: { kind: "trigger" } },
      { id: "p1", position: { x: 0, y: 1 }, data: { kind: "approval", config: { note: "Cek dulu ya" } } },
      { id: "g1", position: { x: 0, y: 2 }, data: { kind: "tag", config: { tags: ["approved"] } } },
      { id: "e1", position: { x: 0, y: 3 }, data: { kind: "end" } },
    ],
    edges: [
      { id: "e1", source: "t1", target: "p1" },
      { id: "e2", source: "p1", target: "g1" },
      { id: "e3", source: "g1", target: "e1" },
    ],
  });

  it("parks without a due date so the cron sweeper ignores it", async () => {
    const { runId, outcome } = await runGraph(approvalGraph(), "halo");
    expect(outcome).toBe("waiting");

    const run = await env.DB.prepare(`SELECT next_run_at FROM flow_runs WHERE id = ?`)
      .bind(runId)
      .first<{ next_run_at: string | null }>();
    expect(run?.next_run_at).toBeNull();

    // Crucially: a parked approval must not be picked up by the delay sweeper.
    expect(await resumeDueRuns(env, 10)).toBe(0);
  });

  it("lists the pending gate with the note from the node", async () => {
    await runGraph(approvalGraph(), "halo");
    const pending = await pendingApprovals(env, TENANT);

    expect(pending.length).toBe(1);
    expect(pending[0].note).toBe("Cek dulu ya");
    expect(pending[0].flowName).toBe("Flow flw_test");
  });

  it("resumes on approval", async () => {
    const { runId } = await runGraph(approvalGraph(), "halo");
    const result = await decideApproval(env, TENANT, runId, true);

    expect(result.ok).toBe(true);
    expect(result.outcome).toBe("completed");

    const contact = await env.DB.prepare(`SELECT tags FROM contacts WHERE id = ?`)
      .bind(CONTACT)
      .first<{ tags: string }>();
    expect(JSON.parse(contact?.tags ?? "[]")).toContain("approved");
  });

  it("closes the run on rejection without running the rest", async () => {
    const { runId } = await runGraph(approvalGraph(), "halo");
    const result = await decideApproval(env, TENANT, runId, false);

    expect(result.ok).toBe(true);

    const contact = await env.DB.prepare(`SELECT tags FROM contacts WHERE id = ?`)
      .bind(CONTACT)
      .first<{ tags: string }>();
    expect(JSON.parse(contact?.tags ?? "[]")).not.toContain("approved");

    const run = await env.DB.prepare(`SELECT status, error FROM flow_runs WHERE id = ?`)
      .bind(runId)
      .first<{ status: string; error: string }>();
    expect(run).toMatchObject({ status: "completed", error: "rejected" });
  });

  it("refuses a run that is not waiting for approval", async () => {
    const { runId } = await runGraph(branchingGraph(), "harga");
    const result = await decideApproval(env, TENANT, runId, true);

    expect(result.ok).toBe(false);
    expect(result.error).toBe("not_waiting_for_approval");
  });

  it("is tenant-scoped", async () => {
    const { runId } = await runGraph(approvalGraph(), "halo");
    const result = await decideApproval(env, "tnt_nusantara", runId, true);
    expect(result.ok).toBe(false);
    expect(result.error).toBe("not_found");
  });
});

// ─── Trigger matching ───────────────────────────────────────────────────────

describe("runFlowsForMessage", () => {
  const trivial: FlowGraph = {
    nodes: [
      { id: "t1", position: { x: 0, y: 0 }, data: { kind: "trigger" } },
      { id: "g1", position: { x: 0, y: 1 }, data: { kind: "tag", config: { tags: ["ran"] } } },
      { id: "e1", position: { x: 0, y: 2 }, data: { kind: "end" } },
    ],
    edges: [
      { id: "e1", source: "t1", target: "g1" },
      { id: "e2", source: "g1", target: "e1" },
    ],
  };

  it("starts only the flows whose keyword matches", async () => {
    await makeFlow("flw_promo", trivial, { triggerType: "keyword", triggerConfig: { keywords: ["promo"] } });
    await makeFlow("flw_lain", trivial, { triggerType: "keyword", triggerConfig: { keywords: ["refund"] } });

    const result = await runFlowsForMessage(env, {
      tenantId: TENANT,
      conversationId: CONVO,
      contactId: CONTACT,
      platform: "instagram",
      text: "ada promo hari ini?",
    });

    expect(result.runs.map((r) => r.flowId)).toEqual(["flw_promo"]);
    // No `message` node was reached, so the generic AI reply must still be allowed.
    expect(result.handled).toBe(false);
  });

  it("reports handled only when a flow actually answered", async () => {
    // No channel on the conversation, so `sendViaChannel` is skipped and the
    // message is recorded locally — no network, same code path.
    const answering: FlowGraph = {
      nodes: [
        { id: "t1", position: { x: 0, y: 0 }, data: { kind: "trigger" } },
        {
          id: "m1",
          position: { x: 0, y: 1 },
          data: { kind: "message", config: { text: "Halo, ada yang bisa dibantu?" } },
        },
        { id: "e1", position: { x: 0, y: 2 }, data: { kind: "end" } },
      ],
      edges: [
        { id: "e1", source: "t1", target: "m1" },
        { id: "e2", source: "m1", target: "e1" },
      ],
    };

    await makeFlow("flw_answer", answering, { triggerType: "inbound_message" });

    const result = await runFlowsForMessage(env, {
      tenantId: TENANT,
      conversationId: CONVO,
      contactId: CONTACT,
      platform: "instagram",
      text: "halo",
    });

    expect(result.handled).toBe(true);

    const message = await env.DB.prepare(
      `SELECT text, direction, author_type FROM messages WHERE tenant_id = ? AND conversation_id = ?`,
    )
      .bind(TENANT, CONVO)
      .first<{ text: string; direction: string; author_type: string }>();
    expect(message).toMatchObject({ direction: "outgoing", author_type: "flow" });
  });

  it("ignores flows that are not active", async () => {
    await makeFlow("flw_draft", trivial, {
      status: "draft",
      triggerType: "keyword",
      triggerConfig: { keywords: ["promo"] },
    });

    const result = await runFlowsForMessage(env, {
      tenantId: TENANT,
      conversationId: CONVO,
      contactId: CONTACT,
      platform: "instagram",
      text: "promo dong",
    });

    expect(result.runs).toEqual([]);
  });

  it("honours the platform filter", async () => {
    await makeFlow("flw_wa", trivial, {
      triggerType: "inbound_message",
      triggerConfig: { platforms: ["whatsapp"] },
    });

    const result = await runFlowsForMessage(env, {
      tenantId: TENANT,
      conversationId: CONVO,
      contactId: CONTACT,
      platform: "instagram",
      text: "halo",
    });

    expect(result.runs).toEqual([]);
  });

  it("does not start a flow from another tenant", async () => {
    await makeFlow("flw_other", trivial, { triggerType: "inbound_message" });

    const result = await runFlowsForMessage(env, {
      tenantId: "tnt_nusantara",
      conversationId: null,
      contactId: null,
      platform: "instagram",
      text: "halo",
    });

    expect(result.runs).toEqual([]);
  });
});
