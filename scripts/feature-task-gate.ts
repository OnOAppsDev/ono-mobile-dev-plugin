/**
 * feature-task-gate.ts
 *
 * Direct-invocation enforcement for feature task state (0.9.6, DEV-16 B3a and DEV-41's task-level
 * question gate). task-state.ts's CLI loads this module at run time for feature work, as it loads
 * bug-task-gate.ts for bug work, and runs every write under the feature's lifecycle lock after the
 * precondition for what it does. The library functions are unchanged; bug work is not touched.
 *
 *   authorising — write in-progress (start · restart · resume), write complete:
 *     1. the run's --breakdown is the Task Breakdown this feature resolves to (same file, kind
 *        task-breakdown, `feature` exactly the run's slug) — FEATURE_PLAN_MISMATCH otherwise;
 *     2. planning is complete and current, as feature-flow.ts decides it: the Feature Analysis, the
 *        Detailed Design and the Dev Plan / Task Breakdown set approved through the content-bound
 *        approval (feature-approval.ts, transitive upstream), no upstream regenerated-first stage
 *        pending, no stage question blocking — anything else refuses with the flow's own stage,
 *        message and next command (the remediation route; no second approval system);
 *     3. the task's question gate (feature-questions.ts questionsGate at `task:<id>`, with sign-off
 *        strictness): an open `implementation` or `task:<id>` question, a stale acceptance or answer
 *        binding, an answer not incorporated, an unmanaged, unfiled, invalid or missing-but-tracked
 *        questions file — refused.
 *   recording — checkpoint: no precondition beyond task-state's own checks (under the lock).
 *   stopping — write failed · blocked, abandon: no precondition. Stopping or recovering work never
 *     needs current authorisation (D-q4: never refused for approval or question reasons).
 *
 * Not claimed: this gate does not stop a direct code edit — the code-edit hook (approval only, D-q4:
 * it never reads questions) is a separate boundary. In-process library calls are not gated.
 */

import { existsSync, realpathSync } from "fs";
import { writeStdout } from "./write-output.ts";
import { isAbsolute, resolve } from "path";
import { featureStatus } from "./feature-flow.ts";
import { loadFeatureDoc, resolveFeatureDocs } from "./feature-docs.ts";
import { questionsGate, questionsPath, type GateDocs } from "./feature-questions.ts";
import { withFeatureLock } from "./lifecycle-lock.ts";
import { dependencyVerdict, describeDependencyProblems, readTaskState } from "./task-state.ts";
import { blockContext } from "./block-verification.ts";

export type TaskOp = "start" | "restart" | "resume" | "complete" | "checkpoint" | "stop";

/** Flow stages at which every planning approval is in place and current. */
export const PLANNING_COMPLETE = new Set(["implementation", "dependencies-blocked", "block-verification-required", "review-required", "review-blocking", "pre-pr-required", "ready-for-pr"]);

const AUTHORISING = new Set<TaskOp>(["start", "restart", "resume", "complete"]);

function refusal(taskId: string, reason: string, summary: string, extra: Record<string, unknown> = {}): Record<string, any> {
  return { status: "refused", path: "", taskId, reason, summary: `Refused: ${summary}`, ...extra };
}

/**
 * The gate verdict for `op` on feature work — null when it may proceed, else a task-state refusal
 * carrying the reason code, the route and the evidence. Read-only; takes no lock.
 */
export function featureTaskPrecondition(rootIn: string, feature: string, taskId: string, op: TaskOp, breakdown: string | undefined): Record<string, any> | null {
  if (!AUTHORISING.has(op)) return null;
  const root = existsSync(rootIn) ? realpathSync(rootIn) : rootIn;
  if (breakdown === undefined || breakdown === "") return refusal(taskId, "FEATURE_PLAN_MISMATCH", `${op} of ${taskId} needs --breakdown: the Task Breakdown the feature's approvals cover`);

  // 1. The run's breakdown is the feature's own, approved one — never another feature's or another file.
  // The path as given may reach the repository through a symbolic link (macOS /var → /private/var, a
  // Windows short name): it is compared by its real path, never by its spelling.
  const givenRaw = isAbsolute(breakdown) ? breakdown : resolve(root, breakdown);
  const given = loadFeatureDoc(root, existsSync(givenRaw) ? realpathSync(givenRaw) : givenRaw);
  const r = resolveFeatureDocs(root, feature, null);
  if (!r.ok) return refusal(taskId, String(r.outcome), `${op} of ${taskId}: ${r.reason}`, { route: "/analyze-feature <feature request>" });
  const same = (a: string, b: string) => (existsSync(a) && existsSync(b) ? realpathSync(a) === realpathSync(b) : false);
  if (given === null || given.kind !== "task-breakdown" || given.fm.feature !== feature || r.tb === null || !same(givenRaw, r.tb.abs)) {
    const what = given === null ? "is not a feature planning document inside the repository" : given.kind !== "task-breakdown" ? `is a ${given.kind}, not a task breakdown` : given.fm.feature !== feature ? `names feature "${given.fm.feature}", not "${feature}"` : r.tb === null ? `but feature "${feature}" resolves no Task Breakdown` : `but feature "${feature}" resolves its Task Breakdown to ${r.tb.rel}`;
    return refusal(taskId, "FEATURE_PLAN_MISMATCH", `--breakdown ${breakdown} ${what} — a task runs only against the feature's own approved breakdown`, { route: `/implement-task ${feature} ${taskId}` });
  }

  // 2. Planning complete and current — decided by the flow, never re-derived here.
  const flow = featureStatus({ root, feature, doc: r.tb.rel });
  if (flow.ok !== true || !PLANNING_COMPLETE.has(String(flow.stage))) {
    const next = flow.next_command ?? null;
    return refusal(
      taskId,
      "PLANNING_NOT_APPROVED",
      `${op} of ${taskId} needs the feature's planning approved and current — the flow is at "${flow.stage ?? flow.outcome}": ${flow.message ?? flow.reason ?? ""}`,
      {
        flow_stage: flow.stage ?? null,
        ...(flow.approval ? { approval: flow.approval } : {}),
        ...(flow.approval_request ? { approval_request: flow.approval_request } : {}),
        ...(flow.questions_gate ? { questions_gate: flow.questions_gate } : {}),
        ...(flow.stale ? { stale: flow.stale } : {}),
        // Waiting on a person: the route is their approval in the chat (the question the flow asks), never a command to run.
        route: flow.approval_request?.question ? `a person's approval in the chat — ${flow.approval_request.question}` : next?.display ?? next?.command ?? flow.route ?? `/feature-flow status ${feature}`,
        next_command: next,
      },
    );
  }

  // 3. The task's own question gate (DEV-41): implementation and task:<id> questions, sign-off strictness.
  const qg = questionsGate(root, feature, `task:${taskId}`, { signOff: true, docs: docsOf(r) });
  if (!qg.ok) {
    const codes = [...new Set(qg.reasons.map((x) => x.code))];
    return refusal(taskId, "QUESTIONS_BLOCKING_TASK", `${op} of ${taskId} is stopped by ${questionsPath(feature)} (${codes.join(", ")}): ${qg.reasons.map((x) => x.message).join("; ")}`, {
      questions_gate: { stage: `task:${taskId}`, file: qg.file, path: qg.path, reasons: qg.reasons, blocking: qg.blocking },
      route: `scripts/feature-questions.ts list --feature ${feature} — an answer from a named person, a person's risk acceptance or withdrawal; an answer that changes a document is incorporated and the document approved again`,
    });
  }
  // 4. 0.9.9 (dependency integrity): the task's dependencies, deterministically — the transitive closure
  // proven (walkDependencies), no unreadable depends-on part, no missing task, no cycle. A start, a new
  // attempt and a completion are refused otherwise; a resumed run is judged when it completes.
  if (op === "start" || op === "restart" || op === "complete") {
    const ctx = blockContext(root, feature, r.tb.buf.toString("utf-8"));
    const dv = dependencyVerdict(readTaskState(root, feature, r.tb.abs).tasks, taskId, ctx);
    const unv = dv.problems.find((p) => p.reason === "unverified");
    const unverifiedBlock = unv ? ctx.blockOf(unv.path[unv.path.length - 1]) : null;
    if (!dv.ok) {
      const invalid = dv.problems.some((p) => p.reason === "unreadable" || p.reason === "missing" || p.reason === "cycle" || p.reason === "removed");
      return refusal(taskId, invalid ? "DEPENDENCY_DECLARATION_INVALID" : "DEPENDENCIES_NOT_PROVEN", `${op} of ${taskId} — ${invalid ? "its dependency declaration is invalid" : "a dependency is not complete"}: ${describeDependencyProblems(dv.problems)}`, {
        dependency_problems: dv.problems,
        route: invalid
          ? `/dev-feature-start ${feature} — correct the Task Breakdown's depends-on (task ids, or a range such as T39–T50), then approve the planning again`
          : unverifiedBlock !== null
            ? `/verify-block feature:${feature}/${unverifiedBlock} — the dependency is implemented; its Execution Block's verification must pass before work outside the block builds on it`
            : `/implement-task ${feature} <the task named last in each path> — or, for work done outside the plugin, a person records it as a human-attested complete`,
      });
    }
  }
  return null;
}

function docsOf(r: { fa: { buf: Buffer } | null; dd: { buf: Buffer } | null; tb: { buf: Buffer } | null; devPlan: { buf: Buffer } | null }): GateDocs {
  return { fa: r.fa?.buf ?? null, dd: r.dd?.buf ?? null, plan: [r.tb?.buf ?? null, r.devPlan?.buf ?? null] };
}

/** Runs one task-state write for feature work under the feature's lock, after the precondition for `op`. */
export function guardedFeatureWrite(root: string, feature: string, taskId: string, op: TaskOp, breakdown: string | undefined, run: () => unknown): unknown {
  const r = withFeatureLock(root, feature, `task-state ${op}`, () => {
    const stop = featureTaskPrecondition(root, feature, taskId, op, breakdown);
    return stop !== null ? stop : run();
  });
  if (r && typeof r === "object" && (r as any).ok === false && typeof (r as any).outcome === "string" && String((r as any).outcome).startsWith("LOCK_")) {
    return { status: "refused", path: "", taskId, reason: (r as any).outcome, summary: `Refused: ${(r as any).reason}`, lock: r };
  }
  return r;
}

/**
 * CLI, read-only: `feature-task-gate.ts check --root <dir> --feature <slug> --task <id> --breakdown <path>`
 * prints the verdict the next start, resume or completion of the task would get — the same function
 * task-state.ts runs under the lock. Always one JSON object, exit 0.
 */
const invokedDirectly = typeof process !== "undefined" && process.argv[1] !== undefined && /feature-task-gate\.ts$/.test(realpathSync(process.argv[1]));
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const i = args.indexOf(`--${name}`);
    return i !== -1 && args[i + 1] !== undefined && !args[i + 1].startsWith("--") ? args[i + 1] : undefined;
  };
  const task = flag("task") ?? "";
  const out = args[0] !== "check"
    ? { ok: false, code: "UNKNOWN_COMMAND", message: "usage: feature-task-gate.ts check --root <dir> --feature <slug> --task <id> --breakdown <path>" }
    : (() => {
        const stop = featureTaskPrecondition(flag("root") ?? process.cwd(), flag("feature") ?? "", task, "start", flag("breakdown"));
        return stop === null ? { ok: true, task, allowed: true } : { ok: false, task, allowed: false, reason: stop.reason, summary: stop.summary, route: stop.route ?? null, ...Object.fromEntries(Object.entries(stop).filter(([k]) => ["flow_stage", "next_command", "approval_request", "questions_gate", "stale", "dependency_problems"].includes(k))) };
      })();
  writeStdout(JSON.stringify(out, null, 2) + "\n");
  process.exit(0);
}
