// Flow engine — walks a visual graph and performs side effects.
//
// Design notes:
//   * The graph is stored as reactflow JSON; the engine only needs nodes,
//     edges and `data.kind` / `data.config`.
//   * Runs are persisted so a `delay` node can park the run and let the cron
//     sweeper resume it minutes or days later (a Worker never stays alive).
//   * Every node is idempotent-ish and the step budget (MAX_STEPS) prevents a
//     malformed graph from looping forever.
//
// This file is the public surface. Callers keep importing `from "../lib/flows"`
// and are unaffected by how the engine is split internally.

export * from "./types";
export * from "./send";
export * from "./run";
export * from "./triggers";
export * from "./broadcast";
export * from "./approvals";
export * from "./simulate";
