/**
 * feature-flow.ts — where a feature stands in the Feature Flow, and what comes next.
 *
 *   /analyze-feature → (human approves the FA) → /dev-design-start → (human approves the DD)
 *   → /dev-feature-start → (human approves the Task Breakdown and Dev Plan)
 *   → /implement-task <feature> T1 … Tn → /review-code --feature <feature> → /pre-pr feature:<feature>
 *   → ready for a pull request (commit, push and PR are the Platform Guardian's)
 *
 * The documents and the task-state store are the only state: nothing is recorded here, so an
 * interrupted session resumes by asking again. Each answer is either the next command to offer
 * (`next_command`, built by scripts/next-command.ts and chained only on the developer's explicit
 * yes — docs/command-handoff.md) or what the flow waits on: a human approval, named by file and
 * the line of its `status:` field. The helper never writes a document and never changes a
 * `status`; continuing is never an approval, and every command it names re-runs its own gates.
 *
 * 0.9.6 (DEV-16 B2): "approved" means a VERIFIED, content-bound approval (feature-approval.ts,
 * through the feature-docs.ts seam), never `status: approved`. A stage waiting on a human carries
 * `approval_request` — the exact question to show, the one answer that approves, and the literal
 * approval command — and `waiting_on[].kind` is `chat-approval` (`where` is kept). A document
 * approved before 0.9.6 is `legacy_unbound`: it waits for reconfirmation; a changed one waits for
 * re-approval; a document that cannot be approved as it is stops at `approval-invalid`.
 *
 * Read-only. Always exits 0 and prints one JSON object; callers branch on `stage`.
 *
 *   node --no-warnings scripts/feature-flow.ts status --root <TARGET_ROOT> --feature <feature> [--doc <planning doc>]
 */

import { realpathSync } from "fs";
import { planningSet, planningSetRequest, planningStep } from "./feature-planning.ts";
import { fingerprintBody } from "./migrate-planning-doc.ts";
import { matchesSomeLineEndingForm } from "./line-endings.ts";
import { dependencyVerdict, describeDependencyProblems, readTaskState } from "./task-state.ts";
import { blockContext, blockWorkId, orphanedDeferrals } from "./block-verification.ts";
import { parseExecutionBlocks } from "./execution-blocks.ts";
import { nextCommand, type NextCommand } from "./next-command.ts";
import { resolveFeatureDocs, type FeatureDoc, type ResolvedFeatureDocs } from "./feature-docs.ts";
import { approvalRequest, type ApprovalRequest, type FeatureApprovalKind } from "./feature-approval.ts";
import { verifyFeatureReview } from "./feature-review.ts";
import { verifyPrePr } from "./pre-pr.ts";
import { writeStdout } from "./write-output.ts";
import { questionsGate, questionsPath, KIND_STAGE, type GateResult } from "./feature-questions.ts";

export type Stage =
  | "analysis-missing"
  | "awaiting-approval"
  | "approval-invalid"
  | "questions-blocking"
  | "consistency-assessment-required"
  | "design-missing"
  | "breakdown-missing"
  | "upstream-stale"
  | "implementation"
  | "dependencies-blocked"
  | "block-verification-required"
  | "review-required"
  | "review-blocking"
  | "pre-pr-required"
  | "ready-for-pr";

export interface WaitingOnApproval {
  /** 0.9.6: the developer answers the approval question in the chat; the approval helper records it. */
  kind: "chat-approval";
  document: string;
  doc_kind: string;
  /** The document's frontmatter `status`, as written — not whether it is approved. */
  status: string | null;
  /** The verified approval state: draft | approval_stale | legacy_unbound | partial | invalid. */
  approval_status: string;
  /** `<path>:<line>` of the document's `status:` field — where the recorded approval is visible. */
  where: string;
}

const docRef = (d: FeatureDoc | null) => (d === null ? null : { path: d.rel, status: d.status, approved: d.approved, approval_status: d.approval?.status ?? null });
const approval = (d: FeatureDoc): WaitingOnApproval => ({ kind: "chat-approval", document: d.rel, doc_kind: d.kind, status: d.status, approval_status: d.approval?.status ?? "invalid", where: `${d.rel}:${d.status_line ?? 1}` });
const STAGE_NAME: Record<string, string> = { "feature-analysis": "Feature Analysis", dd: "Detailed Design", "feature-plan": "Dev Plan and Task Breakdown" };

export function featureStatus(req: { root: string; feature: string; doc?: string | null; base?: string | null; data?: string | null }): Record<string, any> {
  const r = resolveFeatureDocs(req.root, req.feature, req.doc ?? null);
  if (!r.ok) return { ok: false, stage: null, outcome: r.outcome, reason: r.reason, ...(r.candidates ? { candidates: r.candidates, kind: r.kind } : {}), next_command: null };
  const f = r.feature;
  const docs = { feature_analysis: docRef(r.fa), dd: docRef(r.dd), task_breakdown: docRef(r.tb), dev_plan: docRef(r.devPlan) };
  const out = (stage: Stage, extra: { next_command?: NextCommand | null; waiting_on?: unknown; message: string; [k: string]: unknown }) => ({
    ok: true,
    stage,
    feature: f,
    documents: docs,
    resolved_by: r.resolved_by,
    warnings: r.warnings,
    waiting_on: null,
    next_command: null,
    ...extra,
  });

  // 1–3. The planning chain, decided once (feature-planning.ts — also the code-edit hook's decision);
  // presented here with the planning question gates and the approval request.
  const step = planningStep(r);
  switch (step.state) {
    case "analysis-missing":
      return out("analysis-missing", { message: `No Feature Analysis names feature "${f}". Start with /analyze-feature and the feature request.`, route: "/analyze-feature <feature request>" });
    case "design-missing": {
      const qg = questionsGate(r.root, f, "design", { approving: null });
      if (!qg.ok) return questionsBlocking(f, "design", "writing the Detailed Design", qg, out);
      return out("design-missing", { next_command: nextCommand("dev-design-start", f), message: `Feature Analysis approved. Next: write the Detailed Design.` });
    }
    case "breakdown-missing": {
      const qg = questionsGate(r.root, f, "breakdown", { approving: null });
      if (!qg.ok) return questionsBlocking(f, "breakdown", "breaking the Design into tasks", qg, out);
      return out("breakdown-missing", { next_command: nextCommand("dev-feature-start", f), message: `Detailed Design approved. Next: break it into tasks.` });
    }
    case "upstream-stale":
      if (step.summary === null) return out("upstream-stale", { stale: "dd", next_command: nextCommand("dev-design-start", f), message: `The Feature Analysis changed after the DD was generated. Next: regenerate the DD (/dev-design-start ${f}); its approval stays a human step.` });
      return out("upstream-stale", { stale: step.stale, chain: step.summary, next_command: nextCommand(step.command.replace(/^\//, ""), f), message: step.summary });
    case "waiting": {
      // 0.9.7 R2: one planning approval. A document waiting for its FIRST approval (a draft) does not stop
      // the flow: the next document is written from it, and the whole set is approved once, at the end.
      const deferred = deferredPlanning(r, step.kind, step.primary, out);
      if (deferred !== null) return deferred;
      const after = step.kind === "feature-analysis" ? nextCommand("dev-design-start", f) : step.kind === "dd" ? nextCommand("dev-feature-start", f) : firstTaskCommand(r);
      return waiting(r.root, step.kind, step.primary, step.docs, after, out);
    }
    case "complete":
      break;
  }
  if (r.tb === null) throw new Error("unreachable: planning complete without a Task Breakdown");

  // 4. Tasks, in breakdown order: the first unfinished task whose dependencies are complete.
  const state = readTaskState(r.root, f, r.tb.abs);
  const ids = Object.keys(state.tasks);
  const done = (id: string) => state.tasks[id]?.deterministicProof === true;
  const unfinished = ids.filter((id) => !done(id));
  // 0.9.10 (D5): derived status — a complete task with criteria deferred to its Execution Block is
  // `implemented` until the block's verification passes, then `verified`. Nothing new is stored.
  const tbText = r.tb.buf.toString("utf-8");
  const parsedBlocks = parseExecutionBlocks(tbText);
  const ctx = blockContext(r.root, f, tbText);
  const verifiedOf = (id: string) => {
    if (!done(id)) return false;
    const b = ctx.blockOf(id);
    return b === null ? true : ctx.fresh(b);
  };
  const tasks = ids.map((id) => ({ id, state: state.tasks[id].state, complete: done(id), ...(ctx.blockOf(id) ? { block: ctx.blockOf(id), verified: verifiedOf(id) } : {}) }));
  // 0.9.10 (D11): an advisory overhead signal — how many runs and consolidated verifications the plan implies. Never a gate.
  const grouped = new Set(parsedBlocks.blocks.flatMap((b) => b.tasks));
  const singles = ids.filter((id) => !grouped.has(id)).length;
  const overhead = { tasks: ids.length, blocks: parsedBlocks.blocks.length, ungrouped: singles, implement_runs: parsedBlocks.blocks.length + singles, block_verifications: parsedBlocks.blocks.length, ...(ids.length > 15 && singles > 15 ? { signal: "BREAKDOWN_LARGE_UNGROUPED" } : {}) };
  const blockSummary = { overhead, ...(parsedBlocks.present ? { execution_blocks: parsedBlocks.blocks.map((b) => ({ id: b.id, tasks: b.tasks, risk: b.risk, implemented: b.tasks.every(done), verified: b.tasks.every(done) && ctx.fresh(b.id) })) } : {}) };
  // 0.9.10 (D8): a block whose tasks are all complete is verified next, once — before more work builds on it.
  // During implementation a block verified once stays verified for ordering (its files may change under later
  // tasks); once every task is done, a block whose verification went stale is verified again, before the review.
  const toVerify = parsedBlocks.blocks.find((b) => b.tasks.length > 0 && b.tasks.every(done) && !(unfinished.length > 0 ? ctx.verified(b.id) : ctx.fresh(b.id)));
  // Review 0.9.10 (P1): a complete task whose deferred criteria no block verifies any more (the plan changed) is not verified:
  // it goes back for a new attempt that checks them inside the task — never silently through to the review.
  const orphans = orphanedDeferrals(r.root, f, tbText);
  if (orphans.length > 0 && unfinished.length === 0) {
    return out("implementation", { tasks, ...blockSummary, next_task: orphans[0], deferred_unverified: orphans, next_command: nextCommand("implement-task", `${f} ${orphans[0]}`), message: `${orphans.join(", ")} deferred acceptance criteria to an Execution Block that no longer verifies them (the plan changed). Next: a new attempt of ${orphans[0]} that checks them inside the task.` });
  }
  if (toVerify !== undefined) {
    return out("block-verification-required", {
      tasks, ...blockSummary, block: toVerify.id,
      next_command: nextCommand("verify-block", blockWorkId(f, toVerify.id)),
      message: unfinished.length === 0 && ctx.verified(toVerify.id)
        ? `${toVerify.id} was verified, but later work changed its files. Next: verify it again before the review.`
        : `${toVerify.id} (${toVerify.tasks.join(", ")}) is implemented. Next: its one consolidated verification (${toVerify.risk} risk).`,
    });
  }
  if (unfinished.length > 0) {
    // 0.9.9 (dependency integrity): the same deterministic verdict as the task gate — the transitive
    // closure, every declared dependency (ranges expanded, an unreadable part a stop, never dropped).
    const verdicts = new Map(unfinished.map((id) => [id, dependencyVerdict(state.tasks, id, ctx)]));
    const runnable = unfinished.find((id) => verdicts.get(id)!.ok);
    if (runnable === undefined) {
      const invalid = unfinished.flatMap((id) => verdicts.get(id)!.problems.filter((p) => (p.reason === "unreadable" || p.reason === "missing" || p.reason === "cycle" || p.reason === "removed") && p.path.length > 1 || p.reason === "unreadable"));
      return out("dependencies-blocked", {
        tasks, ...blockSummary,
        ...(invalid.length ? { dependency_problems: invalid, next_command: nextCommand("dev-feature-start", f) } : {}),
        message: invalid.length
          ? `Tasks ${unfinished.join(", ")} can't start: the Task Breakdown's dependency declarations are invalid — ${describeDependencyProblems(invalid)}. Next: correct the depends-on cells (task ids, or a range such as T39–T50) and approve the planning again.`
          : `Tasks ${unfinished.join(", ")} wait on dependencies that are not complete.`,
      });
    }
    const s = state.tasks[runnable].state;
    const verb = s === "in-progress" ? "resume" : s === "blocked" || s === "failed" ? "retry" : "implement";
    // 0.9.10 (D3): a task in an Execution Block runs in its block's one run — every remaining task of the block, in dependency order.
    const inBlock = ctx.blockOf(runnable);
    if (inBlock !== null) {
      const left = parsedBlocks.blocks.find((b) => b.id === inBlock)!.tasks.filter((t) => !done(t));
      return out("implementation", { tasks, ...blockSummary, next_task: runnable, next_block: inBlock, next_command: nextCommand("implement-task", `${f} ${inBlock}`), message: `Next: ${verb} ${inBlock} — ${left.join(", ")} in one run (${ids.length - unfinished.length}/${ids.length} tasks complete).` });
    }
    return out("implementation", { tasks, ...blockSummary, next_task: runnable, next_command: nextCommand("implement-task", `${f} ${runnable}`), message: `Next: ${verb} ${runnable} (${ids.length - unfinished.length}/${ids.length} tasks complete).` });
  }

  // 6. Internal review, bound to the intended pull request's scope.
  const review = verifyFeatureReview({ root: r.root, feature: f, doc: req.doc ?? null, base: req.base ?? null });
  if (review.status !== "fresh") {
    return out("review-required", { tasks, review: { status: review.status, reasons: review.reasons ?? [] }, next_command: nextCommand("review-code", `--feature ${f}`), message: review.status === "missing" ? `All ${ids.length} tasks complete. Next: internal code review.` : `The internal review is ${review.status} (${(review.reasons ?? []).map((x: any) => x.code).join(", ")}). Next: review again.` });
  }
  if (review.counts.blocking > 0) {
    return out("review-blocking", { tasks, review: { status: review.status, counts: review.counts, record_path: review.record_path }, route: `/fix-review-comments ${review.record_path}`, next_command: nextCommand("fix-review-comments", review.record_path), message: `The internal review has ${review.counts.blocking} blocking finding(s). Next: fix them, then review again.` });
  }

  // 7. Pre-PR regression checklist, owned by this plugin.
  const prePr = verifyPrePr({ root: r.root, work: `feature:${f}`, data: req.data ?? null, base: req.base ?? null, doc: req.doc ?? null });
  if (prePr.status !== "fresh") {
    return out("pre-pr-required", { tasks, review: { status: "fresh", counts: review.counts }, pre_pr: { status: prePr.status, reasons: prePr.reasons ?? [] }, next_command: nextCommand("pre-pr", `feature:${f}`), message: `Internal review fresh (${review.counts.major} major). Next: the Pre-PR regression checklist.` });
  }
  return out("ready-for-pr", {
    tasks,
    review: { status: "fresh", counts: review.counts },
    pre_pr: { status: "fresh", pdf: prePr.pdf_path, pdf_available: prePr.pdf_available },
    next_command: nextCommand("create-dev-qa-notes", f),
    message: "Pre-PR done. Next: the QA handoff and the developer's ready decision, then one commit, the push and a draft PR (0.9.7 R3).",
  });
}

/**
 * 0.9.7 R2 (reassessment row 3): the Feature Analysis and the Design are not approved one by one when they
 * are first written. While the waiting document is a draft, the flow goes on to write the next document;
 * once the set is complete and clean (feature-planning.ts planningSet), it waits for ONE approval of all
 * of it. Anything else — a reconfirmation, a changed approved document, a migration, an assessment, an
 * open question — returns null and keeps the 0.9.6 one-document path.
 */
function deferredPlanning(r: ResolvedFeatureDocs, kind: FeatureApprovalKind, primary: FeatureDoc, out: (stage: Stage, extra: any) => Record<string, any>): Record<string, any> | null {
  if (kind !== "feature-plan" && primary.approval?.status !== "draft") return null;
  const f = r.feature;
  // Defer only a draft whose own approval would be clean now: its open questions, a migration or an
  // assessment are surfaced at once, by the 0.9.6 path, never discovered after more is written on it.
  if (kind !== "feature-plan") {
    let own: ReturnType<typeof approvalRequest> = null;
    try {
      own = approvalRequest(r.root, kind, primary.abs);
    } catch {
      return null;
    }
    if (own === null || own.command === null || own.migrate_first?.length || !own.consistency.ok || !own.questions_gate.ok) return null;
  }
  if (kind === "feature-analysis" && r.dd === null) {
    const qg = questionsGate(r.root, f, "design", { approving: null });
    if (!qg.ok) return questionsBlocking(f, "design", "writing the Detailed Design", qg, out);
    return out("design-missing", { next_command: nextCommand("dev-design-start", f), planning_approval: "deferred", message: `Feature Analysis written; it is approved with the plan, as one decision. Next: write the Detailed Design.` });
  }
  if (kind === "feature-analysis" && r.dd !== null) {
    const src = r.dd.fm.source_fingerprint ?? null;
    if (src !== null && src !== fingerprintBody(r.fa!.buf) && !matchesSomeLineEndingForm(src, r.fa!.buf, fingerprintBody)) {
      return out("upstream-stale", { stale: "dd", planning_approval: "deferred", next_command: nextCommand("dev-design-start", f), message: `The Feature Analysis changed after the DD was written. Next: regenerate the DD (/dev-design-start ${f}).` });
    }
  }
  if ((kind === "feature-analysis" || kind === "dd") && r.dd !== null && r.tb === null && (r.dd.approved || r.dd.approval?.status === "draft")) {
    const qg = questionsGate(r.root, f, "breakdown", { approving: null });
    if (!qg.ok) return questionsBlocking(f, "breakdown", "breaking the Design into tasks", qg, out);
    return out("breakdown-missing", { next_command: nextCommand("dev-feature-start", f), planning_approval: "deferred", message: `Detailed Design written; it is approved with the plan, as one decision. Next: break it into tasks.` });
  }
  const set = planningSet(r);
  if (set === null) return null;
  const request = planningSetRequest(set);
  if (request.command === null) return null;
  return out("awaiting-approval", {
    waiting_on: set.pending.flatMap((p) => (p.kind === "feature-plan" ? [p.doc, r.devPlan].filter((d): d is FeatureDoc => d !== null) : [p.doc])).map(approval),
    approval_request: request,
    planning_approval: "set",
    message: `The planning for "${f}" waits for your one approval. ${request.question}`,
    after_approval: firstTaskCommand(r),
  });
}

/**
 * A stage that waits on a human: `awaiting-approval` with the approval request built from the
 * verification — or, when the documents cannot be approved as they are, `approval-invalid` with the
 * reasons and the command that regenerates them. Never an instruction to edit `status`.
 */
function waiting(root: string, kind: FeatureApprovalKind, primary: FeatureDoc, docs: FeatureDoc[], after: NextCommand | null, out: (stage: Stage, extra: any) => Record<string, any>): Record<string, any> {
  const name = STAGE_NAME[kind];
  let request: ApprovalRequest | null = null;
  try {
    request = approvalRequest(root, kind, primary.abs);
  } catch {
    request = null;
  }
  if (request !== null && request.migrate_first?.length) {
    const list = request.migrate_first.map((m) => `${m.path} (doc_schema_version ${m.doc_schema_version ?? "none"} → ${m.current})`).join(", ");
    return out("awaiting-approval", {
      waiting_on: docs.map(approval),
      approval_request: request,
      message: `The ${name} was written against an older document contract: first load ${list} through the planning-doc-migration skill (frontmatter only; it never approves), then ask for its approval again — the question will be: ${request.question}`,
      after_approval: after,
    });
  }
  if (request === null || request.command === null) {
    const reasons = primary.approval?.reasons ?? [];
    const regen = kind === "feature-analysis" ? "analyze-feature" : kind === "dd" ? "dev-design-start" : "dev-feature-start";
    return out("approval-invalid", {
      waiting_on: null,
      approval: { kind, status: primary.approval?.status ?? "invalid", reasons },
      ...(request?.command_unavailable ? { command_unavailable: request.command_unavailable } : {}),
      next_command: nextCommand(regen, primary.fm.feature ?? ""),
      message: `The ${name} cannot be approved as it is (${request?.command_unavailable ?? (reasons.map((x) => x.code).join(", ") || "not verifiable")}). Next: correct or regenerate it (/${regen}); approval stays a human step.`,
    });
  }
  // B3a §8: after a material upstream change, the document's consistency assessment comes before its approval question.
  if (!request.consistency.ok) {
    const cc = request.consistency;
    return out("consistency-assessment-required", {
      waiting_on: null,
      consistency: { basis: cc.basis, upstream: cc.upstream, prior_upstream: cc.prior_upstream, marker: cc.marker, reasons: cc.reasons },
      next_command: null,
      message: `The ${name} cannot be presented for approval yet: ${cc.reasons.map((r) => r.message).join("; ")}. Assess it against the current upstream — revise or regenerate it where the change requires, or record why no revision is needed — writing ${cc.marker} followed by "**Consistency assessment (revised|unchanged):** <rationale>" into it (docs/command-handoff.md § Approving a feature planning document); then ask for its approval. The marker shows only that an assessment was recorded for this upstream version; its correctness is the approver's judgement.`,
    });
  }
  // DEV-41 B2q: the stage's open questions come before its approval question — approve would refuse.
  if (!request.questions_gate.ok) {
    const qg = { ok: false, stage: KIND_STAGE[kind], file: request.questions_gate.file, path: questionsPath(primary.fm.feature ?? ""), reasons: request.questions_gate.reasons, warnings: [], blocking: [], questions: request.questions } as unknown as GateResult;
    return questionsBlocking(primary.fm.feature ?? "", KIND_STAGE[kind], `the approval of the ${name}`, qg, out);
  }
  const verb = request.mode === "reconfirm" ? "reconfirmation" : request.mode === "complete" ? "completion of its approval" : "approval";
  return out("awaiting-approval", {
    waiting_on: docs.map(approval),
    approval_request: request,
    message: `The ${name} ${kind === "feature-plan" ? "wait" : "waits"} for your ${verb}. ${request.question}`,
    after_approval: after,
  });
}


/**
 * DEV-41 B2q: a stage stopped by its open questions — never an instruction to proceed. The questions
 * are resolved through scripts/feature-questions.ts: an answer from a named person (answer --by
 * --via), a person's risk acceptance (accept, human-only), or a person's withdrawal; an answer that
 * changes a document is incorporated with its token and the document approved again.
 */
function questionsBlocking(feature: string, stage: string, what: string, qg: GateResult, out: (stage: Stage, extra: any) => Record<string, any>): Record<string, any> {
  const codes = [...new Set(qg.reasons.map((x) => x.code))];
  const helper = `scripts/feature-questions.ts`;
  const steps = codes.includes("QUESTIONS_UNMANAGED") || codes.includes("QUESTIONS_UNFILED")
    ? `classify them first (${helper} import --propose --feature ${feature}, then the developer confirms the list)`
    : codes.includes("QUESTIONS_INVALID") || codes.includes("QUESTIONS_MISSING")
      ? `repair or restore ${qg.path} (the reasons say where)`
      : `get each answer from the person who can give it and record it (${helper} answer --id … --by <who answered> --via …), or — a person's decision only — accept the risk or withdraw the question; an answer that changes a document goes into it with its token, and the document is approved again`;
  return out("questions-blocking", {
    questions_gate: { stage, file: qg.file, path: qg.path, reasons: qg.reasons, blocking: qg.blocking },
    route: `${helper} list --feature ${feature}`,
    message: `Open questions stop ${what} (${stage}): ${qg.reasons.map((x) => x.message).join("; ")}. Next: ${steps}.`,
  });
}

function firstTaskCommand(r: ResolvedFeatureDocs): NextCommand | null {
  if (r.tb === null) return null;
  const state = readTaskState(r.root, r.feature, r.tb.abs);
  const first = Object.keys(state.tasks)[0];
  return first ? nextCommand("implement-task", `${r.feature} ${first}`) : null;
}

/* --------------------------------------------------------------------- CLI */

function main(): void {
  const args = process.argv.slice(2);
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(args[i]);
    if (!m) positional.push(args[i]);
    else flags[m[1]] = m[2] !== undefined ? m[2] : args[++i] ?? "";
  }
  const print = (o: unknown): never => {
    writeStdout(JSON.stringify(o, null, 2) + "\n");
    process.exit(0);
  };
  if (positional[0] === "status") print(featureStatus({ root: flags.root ?? "", feature: flags.feature ?? "", doc: flags.doc || null, base: flags.base || null, data: flags.data || null }));
  print({ ok: false, outcome: "UNKNOWN_COMMAND", reason: "usage: feature-flow.ts status --root <dir> --feature <feature> [--doc <path>] [--base <branch>] [--data <plugin data dir>]" });
}

const invokedDirectly = typeof process !== "undefined" && process.argv[1] !== undefined && /feature-flow\.ts$/.test(realpathSync(process.argv[1]));
if (invokedDirectly) main();
