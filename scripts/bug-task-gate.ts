/**
 * bug-task-gate.ts
 *
 * Direct-invocation enforcement for bug task state (DEV-21 / DEV-22). Before 0.9.5,
 * `task-state.ts write` for `bug:<key>` work relied on /implement-task's instructions to run the
 * bug gate first; a direct invocation could start or complete a task of a closed bug, of a stale
 * plan or of an earlier cycle. task-state.ts's CLI now loads this module (at run time, so the
 * static import graph has no cycle) for bug work and runs every write under the bug's lifecycle
 * lock, after the preconditions below. The library functions are unchanged; feature work is not
 * touched.
 *
 *   authorising — write in-progress (start · restart · resume), write complete:
 *     the full implementation gate (bug-implementation.ts bugGate, the same one /implement-task
 *     runs): lifecycle (closed, record invalid or missing, reactivation without its new cycle),
 *     a valid plan approved for its current fix cycle, current evidence, QA's verified state where
 *     it is available (partial context without a QA repository passes, as everywhere), and the
 *     task being one of the current cycle's — plus a valid code-edit approval for the cycle
 *     (edit-approval.ts: approved, or approved and waiting for a task to start).
 *   recording — checkpoint: the lifecycle only (a closed bug records nothing new); the run itself
 *     is checked by task-state as before. Evidence of work already done is never refused for a
 *     plan that went stale mid-run — completion decides whether it counts.
 *   stopping — write failed · blocked, abandon: no precondition. Stopping or recovering work never
 *     needs current authorisation.
 */

import { bugGate } from "./bug-implementation.ts";
import { cycleStatus, readRecord } from "./edit-approval.ts";
import { lifecycleStop, planBytes } from "./bug-lifecycle.ts";
import { bugWorkPlanPath, validateBugWorkPlan } from "./bug-work-plan.ts";
import { join } from "path";
import { bugKeyOf, dependencyVerdict, describeDependencyProblems, readTaskState } from "./task-state.ts";
import { withBugLocks } from "./lifecycle-lock.ts";

export type TaskOp = "start" | "restart" | "resume" | "complete" | "checkpoint" | "stop";

const CYCLE_APPROVAL_VALID = new Set(["APPROVED", "WORK_NOT_IN_PROGRESS", "FEATURE_WORK_ACTIVE"]);

/** The refusal for `op` on bug work, or null when it may proceed. */
export function bugTaskPrecondition(root: string, work: string, taskId: string, op: TaskOp, source: { qaRepo?: string; report?: string } = {}): Record<string, any> | null {
  const key = bugKeyOf(work);
  if (key === null || op === "stop") return null;
  const refuse = (reason: string, summary: string, extra: Record<string, unknown> = {}) => ({ status: "refused", path: "", taskId, reason, summary: `Refused: ${summary}`, ...extra });
  if (op === "checkpoint") {
    const buf = planBytes(root, key);
    const life = lifecycleStop(root, key, { planBuf: buf, fixCycle: buf === null ? null : validateBugWorkPlan(buf).frontmatter?.fix_cycle ?? null });
    return life === null ? null : refuse(life.outcome, life.reason, { route: life.route ?? null });
  }
  const g = bugGate({ root, work, task: taskId, qaRepo: source.qaRepo, report: source.report });
  if (g.ok !== true) return refuse(String(g.outcome), String(g.reason), { route: g.route ?? null });
  // A same-cycle correction approval authorises its one task only (0.9.5).
  const rec = readRecord(root, key);
  const pb = planBytes(root, key);
  const cycleNow = pb === null ? null : validateBugWorkPlan(pb).frontmatter?.fix_cycle ?? null;
  const corr = rec !== null && "record" in rec && (rec.record as any).status === "active" && (rec.record as any).fix_cycle === cycleNow ? (rec.record as any).correction_of : undefined;
  if (corr && corr.task !== taskId) {
    return refuse("CORRECTION_TASK_ONLY", `the cycle's code-edit approval is a correction of ${corr.task} only — ${taskId} needs its own approval`);
  }
  // 0.9.9 (dependency integrity): the task's dependencies, deterministically (the same verdict as feature work).
  if (op === "start" || op === "restart" || op === "complete") {
    const rel = bugWorkPlanPath(key);
    if (rel !== null) {
      const dv = dependencyVerdict(readTaskState(root, work, join(root, rel)).tasks, taskId);
      if (!dv.ok) {
        const invalid = dv.problems.some((p) => p.reason !== "unproven" && p.reason !== "in-progress" && p.reason !== "stale");
        return refuse(invalid ? "DEPENDENCY_DECLARATION_INVALID" : "DEPENDENCIES_NOT_PROVEN", `${op} of ${taskId} — ${describeDependencyProblems(dv.problems)}`, { dependency_problems: dv.problems, route: invalid ? `/analyze-bug ${key} — correct the plan's depends-on, then approve it again` : `/implement-task ${work} <the task named last in each path>` });
      }
    }
  }
  const c = cycleStatus({ root, work });
  if (!CYCLE_APPROVAL_VALID.has(String(c.outcome)) || (op === "complete" && c.outcome === "WORK_NOT_IN_PROGRESS")) {
    return refuse("CYCLE_APPROVAL_REQUIRED", `${op} of ${taskId} needs this fix cycle's code-edit approval (edit-approval.ts: ${c.outcome} — ${c.reason}); /implement-task asks for it`, { cycle_approval: c.outcome });
  }
  return null;
}

/** Runs one task-state write for bug work under its lock, after the precondition for `op`. */
export function guardedBugWrite(root: string, work: string, taskId: string, op: TaskOp, source: { qaRepo?: string; report?: string }, run: () => unknown): unknown {
  const key = bugKeyOf(work);
  if (key === null) return run();
  const r = withBugLocks(root, [key], `task-state ${op}`, () => {
    const stop = bugTaskPrecondition(root, work, taskId, op, source);
    return stop !== null ? stop : run();
  });
  if (r && typeof r === "object" && (r as any).ok === false && typeof (r as any).outcome === "string" && String((r as any).outcome).startsWith("LOCK_")) {
    return { status: "refused", path: "", taskId, reason: (r as any).outcome, summary: `Refused: ${(r as any).reason}`, lock: r };
  }
  return r;
}
