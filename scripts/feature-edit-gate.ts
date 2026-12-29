/**
 * feature-edit-gate.ts
 *
 * The code-edit hook's feature branch (0.9.6, DEV-16 B3b; B0 §5.3 rows 1–15; docs/task-state-contract.md
 * § Feature work: the code-edit hook). Called by edit-approval.ts checkEdit only when no bug task is in
 * progress (row 8: bug behaviour is unchanged). Read-only; never writes, never takes a lock.
 *
 * Identified — exactly one feature has in-progress tasks under the scanned roots, and at least one of
 * them is a run that began on the current branch (execution.baseline.branch) and records
 * execution.planning.breakdown. Then:
 *
 *   recorded breakdown malformed (absolute, `..`, `\`, not a string)       → deny FEATURE_EXECUTION_INVALID (row 11)
 *   recorded breakdown missing, moved, aliased away, another kind/feature,
 *     or not the breakdown the feature resolves to                        → deny FEATURE_PLAN_MISSING      (row 9)
 *   planning chain not approved and current (feature-planning.ts — the
 *     Feature Flow's own decision, through content-bound approvals)       → deny FEATURE_PLAN_NOT_APPROVED (rows 2, 4)
 *   planning approved and current                                         → ask, with the task's scope note (row 1)
 *
 * Not identified — several features (row 6), runs only from another branch or a detached HEAD
 * (rows 5, 7), legacy runs without the field (row 10), an unreadable store (row 12) → ask with a note.
 * Recovery never grants permission.
 *
 * 0.9.7 R2 (feature scope authorisation; reassessment row 6): when planning is approved and current,
 * an edit to a file the in-progress task's approved row names in "files touched" — or a conventional
 * test of such a file (edit-approval.ts testsFor) — is `allow`: the developer's planning approval
 * already covered it, as a bug's cycle approval covers its scope. Anything else asks (a scope
 * expansion, one native confirmation). The row is read with and without its HTML comments; when the
 * two readings name different files, a comment is hiding or adding scope and the edit asks — never
 * allow on an ambiguous scope. Only identified, approved and current runs reach this.
 *
 * D-q4: never reads the questions file — question blockers are the task-state gate's (B3a), not this.
 */

import { blockOf, parseExecutionBlocks } from "./execution-blocks.ts";
import { execFileSync } from "child_process";
import { existsSync, readdirSync, readFileSync } from "fs";
import { join, relative, sep, isAbsolute } from "path";
import { resolveFeatureDocs } from "./feature-docs.ts";
import { planningStep } from "./feature-planning.ts";
import { validateRecordedBreakdown } from "./feature-execution.ts";
import { filesFromCell, rowCells } from "./task-resume.ts";
import { PLUGIN_NAME } from "./next-command.ts";
import { MIN_DIR_SEGMENTS, scopePath, testsFor } from "./edit-approval.ts";

export interface FeatureEditVerdict {
  decision: "allow" | "ask" | "deny";
  outcome: string;
  reason: string;
  hook_note: string;
  work_id?: string;
}

interface InProgress {
  root: string;
  feature: string;
  task: string;
  record: Record<string, any>;
}

const cmd = (c: string) => `/${PLUGIN_NAME}:${c}`;

function branchOf(root: string): string | null {
  try {
    // The same reading as the run's recorded baseline (task-resume.ts gitState): works on an unborn branch; null when detached.
    const b = execFileSync("git", ["-C", root, "symbolic-ref", "-q", "--short", "HEAD"], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return b === "" ? null : b;
  } catch {
    return null;
  }
}

/** In-progress feature tasks under each root (docs/tasks/<feature>-task-state.json, raw), and unreadable stores. */
function scan(roots: string[]): { tasks: InProgress[]; unreadable: string[] } {
  const tasks: InProgress[] = [];
  const unreadable: string[] = [];
  for (const root of roots) {
    const dir = join(root, "docs/tasks");
    if (!existsSync(dir)) continue;
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((x) => x.endsWith("-task-state.json")).sort();
    } catch {
      unreadable.push(dir);
      continue;
    }
    for (const f of names) {
      try {
        const j = JSON.parse(readFileSync(join(dir, f), "utf-8"));
        for (const [task, t] of Object.entries((j?.tasks ?? {}) as Record<string, any>)) {
          if (t?.state === "in-progress") tasks.push({ root, feature: f.replace(/-task-state\.json$/, ""), task, record: t });
        }
      } catch {
        unreadable.push(join(dir, f));
      }
    }
  }
  return { tasks, unreadable };
}

const label = (t: InProgress) => `${t.feature} ${t.task}`;
/** The existing not-identified guidance (edit-approval.ts workflowGuidance), kept word for word, then why. */
const guidance = (ts: InProgress[]) => `Feature task in progress: ${ts.map(label).join(", ")} (${cmd("implement-task")}). Approve this edit only if it belongs to that task.`;

/** The feature verdict for a code file, or null when no feature task is in progress (the caller keeps its behaviour). */
export function featureEditVerdict(abs: string, roots: string[]): FeatureEditVerdict | null {
  const { tasks, unreadable } = scan(roots);
  const storeNote = unreadable.length ? ` Unreadable task state (not evidence of either): ${unreadable.join(", ")}.` : "";
  if (tasks.length === 0) {
    if (unreadable.length === 0) return null;
    return { decision: "ask", outcome: "FEATURE_STATE_UNREADABLE", reason: "a feature task-state file cannot be read", hook_note: `A feature task-state file cannot be read, so no feature run is identified.${storeNote} ${cmd("implement-task")} reports the store.` };
  }
  const features = [...new Set(tasks.map((t) => `${t.root}\u0000${t.feature}`))];
  if (features.length > 1) {
    return { decision: "ask", outcome: "FEATURE_NOT_IDENTIFIED", reason: "several features have tasks in progress", hook_note: `${guidance(tasks)} Several features have tasks in progress, so no single feature run is identified.${storeNote}` };
  }
  const root = tasks[0].root;
  const feature = tasks[0].feature;
  const branch = branchOf(root);
  // A record with no execution block (written before ENG-003) has no run to identify: legacy, like row 10.
  const hasExec = (t: InProgress) => t.record?.execution !== undefined && t.record?.execution !== null && typeof t.record.execution === "object";
  const noExec = tasks.filter((t) => !hasExec(t));
  const onBranch = tasks.filter((t) => hasExec(t) && branch !== null && t.record.execution.baseline?.branch === branch);
  const elsewhere = tasks.filter((t) => hasExec(t) && !onBranch.includes(t));
  const elsewhereNote = elsewhere.length ? ` Also in progress, not on this branch: ${elsewhere.map((t) => `${label(t)} (${t.record?.execution?.baseline?.branch ?? "no recorded branch"})`).join(", ")}.` : "";
  if (onBranch.length === 0 && noExec.length === 0) {
    return { decision: "ask", outcome: "FEATURE_NOT_IDENTIFIED", reason: branch === null ? "detached HEAD or no branch" : "no in-progress run began on this branch", hook_note: `${guidance(tasks)} No run of it began on ${branch === null ? "this checkout (detached HEAD)" : `branch ${branch}`}, so it is not identified.${elsewhereNote}${storeNote}` };
  }
  const recorded = onBranch.filter((t) => "planning" in t.record.execution);
  const legacy = [...noExec, ...onBranch.filter((t) => !recorded.includes(t))];
  const legacyNote = legacy.length ? ` Started before the breakdown was recorded (enforcement begins at the run's next authorising write): ${legacy.map(label).join(", ")}.` : "";
  if (recorded.length === 0) {
    return { decision: "ask", outcome: "FEATURE_LEGACY_RUN", reason: "the run records no breakdown (started before B3b)", hook_note: `${guidance(legacy)}${legacyNote}${elsewhereNote}${storeNote}` };
  }
  const deny = (outcome: string, t: InProgress, why: string): FeatureEditVerdict => ({
    decision: "deny",
    outcome,
    work_id: `${feature} ${t.task}`,
    reason: why,
    hook_note: `[${outcome}] Feature ${feature}, task ${t.task} (run ${t.record?.runId ?? "?"}): ${why}. Recovery: ${cmd("implement-task")} ${feature} ${t.task} — it shows the resume verdict and asks for the approval or regeneration needed — or abandon the run (task-state.ts abandon --root <dir> --feature ${feature} --task ${t.task} --run ${t.record?.runId ?? "<runId>"} --reason "<text>"). Approval metadata is never edited by hand.`,
  });
  // From here a run is identified and enforced: required data that cannot be read fails closed (deny),
  // never as a routine ask (row 13's helper-error ask covers a helper that cannot run at all).
  try {
    return enforce(root, feature, abs, recorded, deny, legacyNote, elsewhereNote, storeNote);
  } catch (e) {
    return deny("FEATURE_PLAN_MISSING", recorded[0], `required planning data cannot be read (${(e as Error).message})`);
  }
}

function enforce(root: string, feature: string, abs: string, recorded: InProgress[], deny: (outcome: string, t: InProgress, why: string) => FeatureEditVerdict, legacyNote: string, elsewhereNote: string, storeNote: string): FeatureEditVerdict {
  // Rows 9 and 11 first, for every identified run: a recorded path is validated, never trusted.
  let breakdownRel: string | null = null;
  for (const t of recorded) {
    const planning = t.record.execution.planning;
    const v = validateRecordedBreakdown(root, feature, planning !== null && typeof planning === "object" ? planning.breakdown : undefined);
    if (!v.ok) return deny(v.code, t, v.message);
    breakdownRel = breakdownRel ?? v.rel;
  }
  // Rows 2 and 4: the planning chain, as the Feature Flow decides it (approval only; no questions).
  const r = resolveFeatureDocs(root, feature, breakdownRel);
  if (!r.ok) return deny("FEATURE_PLAN_NOT_APPROVED", recorded[0], `the feature's planning documents cannot be resolved: ${r.reason}`);
  const step = planningStep(r);
  if (step.state !== "complete") {
    const why =
      step.state === "waiting"
        ? `${step.docs.filter((d) => !d.approved).map((d) => `${d.rel} (${d.approval?.status ?? "not approved"})`).join(", ") || step.primary.rel} — not approved and current`
        : step.state === "upstream-stale"
          ? `the ${step.stale} must be regenerated first (${step.command}): ${step.summary ?? "its upstream changed after it was generated"}`
          : `planning is incomplete (${step.state})`;
    return deny("FEATURE_PLAN_NOT_APPROVED", recorded[0], `planning is not approved and current: ${why}`);
  }
  // Row 1: approved and current. In the task's approved scope → allow (0.9.7 R2); otherwise ask.
  const t = recorded[0];
  const rel = (() => {
    const x = relative(root, abs);
    return x.startsWith("..") || isAbsolute(x) ? null : x.split(sep).join("/");
  })();
  // 0.9.10 (D9): a task of an Execution Block edits within its block's approved scope — the union of the
  // block's rows (they were grouped because they share components), never beyond it.
  const tbText = r.tb?.buf?.toString("utf-8") ?? "";
  const blk = blockOf(parseExecutionBlocks(tbText), t.task);
  const sc = blk === null ? taskScope(tbText, t.task) : blk.tasks.map((x) => taskScope(tbText, x)).reduce((a, b) => ({ files: [...new Set([...a.files, ...b.files])], allowed: [...new Set([...a.allowed, ...b.allowed])].sort(), ambiguous: a.ambiguous ?? b.ambiguous }));
  const files = sc.files;
  const head = `Feature ${feature}, task ${t.task} (run ${t.record?.runId ?? "?"}): planning approved and current.`;
  const tail = `${recorded.length > 1 ? ` Other runs in progress: ${recorded.slice(1).map(label).join(", ")}.` : ""}${legacyNote}${elsewhereNote}${storeNote}`;
  if (rel !== null && sc.ambiguous === null && recorded.length === 1 && sc.allowed.some((p) => (p.endsWith("/") ? rel.startsWith(p) : rel === p))) {
    return {
      decision: "allow",
      outcome: "FEATURE_SCOPE_APPROVED",
      work_id: `${feature} ${t.task}`,
      reason: "in the approved scope of the task the developer's planning approval covers",
      hook_note: `${head} ${rel} is in ${blk === null ? `${t.task}'s` : `${blk.id}'s (${t.task}'s block)`} approved scope.${tail}`,
    };
  }
  const why =
    rel === null ? ""
    : sc.ambiguous !== null ? ` ${t.task}'s files touched read differently with and without the breakdown's HTML comments, so its scope is not trusted — approve only if ${rel} belongs to the task.`
    : recorded.length > 1 ? ` Several runs are in progress, so no single task's scope applies — approve only if ${rel} belongs to ${t.task}.`
    : ` ${rel} is NOT in ${t.task}'s files touched${files.length ? ` (${files.join(", ")})` : ""} — approve only if it belongs to the task (a scope expansion).`;
  return {
    decision: "ask",
    outcome: "FEATURE_PLAN_APPROVED",
    work_id: `${feature} ${t.task}`,
    reason: "feature planning approved and current; this edit is outside the task's approved scope",
    hook_note: `${head}${why}${tail}`,
  };
}

/**
 * A feature task's approved scope (0.9.7 R2): the row's files touched, as scope paths (relative, no `..`,
 * a directory only when at least MIN_DIR_SEGMENTS deep), plus each code file's conventional tests.
 * `ambiguous` is set when the row reads differently with its HTML comments removed.
 */
export function taskScope(markdown: string, task: string): { files: string[]; allowed: string[]; ambiguous: string | null } {
  const norm = (xs: string[]) => [...new Set(xs.map((p) => scopePath(p) ?? `?${p}`))].sort();
  const raw = filesFromCell(rowCells(markdown, task)?.["files touched"]);
  const text = filesFromCell(rowCells(markdown.replace(/<!--[\s\S]*?-->/g, ""), task)?.["files touched"]);
  const ambiguous = norm(raw).join("\n") !== norm(text).join("\n") ? "comment disagreement" : null;
  const allowed = new Set<string>();
  for (const f of text) {
    const p = scopePath(f);
    if (p === null) continue;
    if (p.endsWith("/")) {
      if (p.split("/").filter(Boolean).length >= MIN_DIR_SEGMENTS) allowed.add(p);
      continue;
    }
    allowed.add(p);
    for (const tf of testsFor(p)) allowed.add(tf);
  }
  return { files: text, allowed: [...allowed].sort(), ambiguous };
}
