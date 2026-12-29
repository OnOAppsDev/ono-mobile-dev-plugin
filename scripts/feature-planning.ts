/**
 * feature-planning.ts
 *
 * The planning-approval decision of the Feature Flow (0.9.6, DEV-16 B3b): whether a feature's planning
 * chain is approved and current — the Feature Analysis, the Detailed Design (regenerated first when the
 * approved analysis moved), the upstream chain verdict, and the Dev Plan / Task Breakdown set — through
 * the content-bound approval (feature-docs.ts → feature-approval.ts verify) and task-resume's chain
 * verdict. One decision, two consumers:
 *
 *   - feature-flow.ts status presents it (stages, approval questions, the planning question gates);
 *   - feature-edit-gate.ts (the code-edit hook's feature branch) denies on anything but `complete`.
 *
 * It never reads the questions file: the stage question gates and the approval request belong to the
 * flow's presentation, not to this decision (D-q4 — the code-edit hook never reads questions). Read-only.
 */

import { fingerprintBody } from "./migrate-planning-doc.ts";
import { matchesSomeLineEndingForm } from "./line-endings.ts";
import { chainStatus } from "./task-resume.ts";
import { resolveFeatureDocs, type FeatureDoc, type ResolvedFeatureDocs } from "./feature-docs.ts";
import { approvalRequest, approveFeature, contentFingerprint, resolveRoot, WORK_APPROVAL_SCRIPT, type ApprovalRequest, type FeatureApprovalKind } from "./feature-approval.ts";
import { FEATURE_SLUG, withFeatureLock } from "./lifecycle-lock.ts";
import { readFrontmatter } from "./task-resume.ts";
import { existsSync, readFileSync, realpathSync } from "fs";
import { relative, resolve, sep } from "path";
import { breakdownBlockProblems, breakdownBlockWarnings, breakdownDependencyProblems } from "./task-state.ts";
import { parseExecutionBlocks } from "./execution-blocks.ts";

export type PlanningStep =
  | { state: "analysis-missing" }
  | { state: "waiting"; kind: FeatureApprovalKind; primary: FeatureDoc; docs: FeatureDoc[] }
  | { state: "design-missing" }
  | { state: "breakdown-missing" }
  | { state: "upstream-stale"; stale: string; command: string; summary: string | null }
  | { state: "complete" };

/** The first planning step that is not approved and current, in flow order — or `complete`. */
export function planningStep(r: ResolvedFeatureDocs): PlanningStep {
  // 1. Feature Analysis.
  if (r.fa === null) return { state: "analysis-missing" };
  if (!r.fa.approved) return { state: "waiting", kind: "feature-analysis", primary: r.fa, docs: [r.fa] };
  // 2. Detailed Design — regenerated when the approved analysis moved since it was built.
  if (r.dd === null) return { state: "design-missing" };
  const ddSrc = r.dd.fm.source_fingerprint ?? null;
  // DEV-46: the same analysis text in another line-ending form is not a change (only LF/CRLF forms are tried).
  if (ddSrc !== null && ddSrc !== fingerprintBody(r.fa.buf) && !matchesSomeLineEndingForm(ddSrc, r.fa.buf, fingerprintBody)) {
    return { state: "upstream-stale", stale: "dd", command: "/dev-design-start", summary: null };
  }
  if (!r.dd.approved) return { state: "waiting", kind: "dd", primary: r.dd, docs: [r.dd] };
  // 3. Task Breakdown and Dev Plan. The upstream chain first: a breakdown generated from a Design that
  // has since changed is regenerated before its approval is asked for again (0.9.6 B2, regenerate-first).
  if (r.tb === null) return { state: "breakdown-missing" };
  const chain = chainStatus(r.root, r.tb.abs);
  if (chain.earliestStale !== null) return { state: "upstream-stale", stale: chain.earliestStale.stage, command: chain.earliestStale.command, summary: chain.summary };
  // The Dev Plan and Task Breakdown are approved together, as one set (verified through the breakdown).
  if (!r.tb.approved || (r.devPlan !== null && !r.devPlan.approved)) {
    return { state: "waiting", kind: "feature-plan", primary: r.tb, docs: [r.tb, r.devPlan].filter((d): d is FeatureDoc => d !== null) };
  }
  return { state: "complete" };
}

/* ------------------------------------------------------- 0.9.7 R2: one planning approval */

/**
 * One planning approval (0.9.7 R2; reassessment row 3). The Feature Analysis, the Detailed Design and the
 * Dev Plan + Task Breakdown are written as drafts first and approved together, by one decision of the
 * developer — one native confirmation. Nothing about each document's approval changes: each is still
 * approved by approveFeature, bound to its own content fingerprint, upstream first. The decision is bound
 * to the plan set's content fingerprint, which already binds the Design's content, which binds the
 * Analysis's (contentFingerprint's `upstream`), so a change to any of them after it was presented
 * approves nothing.
 *
 * The set is offered only when it is clean: every document present and current against its upstream,
 * at least two of them waiting for a first approval (mode "approve" — never a reconfirmation, a stale
 * re-approval, a partial set, a migration or a consistency assessment), and no open question gating
 * any of them. Anything else keeps the 0.9.6 one-document-at-a-time path, unchanged.
 */
export interface PlanningSet {
  feature: string;
  fingerprint: string;
  pending: Array<{ kind: FeatureApprovalKind; doc: FeatureDoc; request: ApprovalRequest }>;
}

export function planningSet(r: ResolvedFeatureDocs): PlanningSet | null {
  if (r.fa === null || r.dd === null || r.tb === null) return null;
  const ddSrc = r.dd.fm.source_fingerprint ?? null;
  if (ddSrc !== null && ddSrc !== fingerprintBody(r.fa.buf) && !matchesSomeLineEndingForm(ddSrc, r.fa.buf, fingerprintBody)) return null;
  if (chainStatus(r.root, r.tb.abs).earliestStale !== null) return null;
  const wanted: Array<{ kind: FeatureApprovalKind; doc: FeatureDoc; pending: boolean }> = [
    { kind: "feature-analysis", doc: r.fa, pending: !r.fa.approved },
    { kind: "dd", doc: r.dd, pending: !r.dd.approved },
    { kind: "feature-plan", doc: r.tb, pending: !r.tb.approved || (r.devPlan !== null && !r.devPlan.approved) },
  ];
  const pending: PlanningSet["pending"] = [];
  for (const w of wanted.filter((x) => x.pending)) {
    let request: ApprovalRequest | null = null;
    try {
      request = approvalRequest(r.root, w.kind, w.doc.abs);
    } catch {
      return null;
    }
    if (request === null || request.command === null || request.mode !== "approve" || request.migrate_first?.length || !request.consistency.ok || !request.questions_gate.ok) return null;
    pending.push({ kind: w.kind, doc: w.doc, request });
  }
  if (pending.length < 2 || pending[pending.length - 1].kind !== "feature-plan") return null;
  const c = contentFingerprint(r.root, "feature-plan", r.tb.abs);
  if (!c.ok) return null;
  return { feature: r.feature, fingerprint: c.fingerprint, pending };
}

const NAMES: Record<string, string> = { "feature-analysis": "Feature Analysis", dd: "Detailed Design", "feature-plan": "Dev Plan and Task Breakdown" };

/** The approval request for a clean planning set — the same shape as a single document's, kind `feature-planning`. */
export function planningSetRequest(set: PlanningSet): Record<string, any> {
  const tb = set.pending[set.pending.length - 1].doc.abs.split(sep).join("/");
  const documents = set.pending.flatMap((p) => p.request.documents);
  const names = set.pending.map((p) => NAMES[p.kind]).join(", the ");
  const questions = set.pending.flatMap((p) => p.request.questions ?? []);
  // 0.9.10 (D2): the blocks are presented with the plan, inside the same one decision; the size signal is advisory.
  const tbText = set.pending[set.pending.length - 1].doc.buf.toString("utf-8");
  const blocks = parseExecutionBlocks(tbText).blocks;
  const warnings = breakdownBlockWarnings(tbText);
  const blockNote = blocks.length ? ` Its Execution Blocks — ${blocks.map((b) => `${b.id} (${b.tasks.join(", ")}; ${b.risk ?? "?"} risk)`).join(", ")} — are each implemented in one run and verified once, together; high-risk blocks are checked inside each task.` : "";
  const warnNote = warnings.length ? ` Note: ${warnings.map((w) => w.message).join(" ")}.` : "";
  return {
    kind: "feature-planning",
    feature: set.feature,
    mode: "approve",
    approval_status: "draft",
    approval_fingerprint: set.fingerprint,
    documents,
    question: `The planning for "${set.feature}" is ready for your review — the ${names}: ${documents.map((d) => d.path).join(", ")}. Do you approve them, as they stand, as one decision? It also authorises implementing every task in the plan, with code edits inside each task's files allowed without asking again.${blockNote}${warnNote}`,
    answer: "Approve",
    command: /["$`\\\r\n%!]/.test(WORK_APPROVAL_SCRIPT + tb) ? null : `node --no-warnings "${WORK_APPROVAL_SCRIPT}" approve "${tb}" --kind feature-planning --by "<your name>" --fingerprint ${set.fingerprint}`,
    questions,
    questions_gate: { ok: true, file: null, reasons: [] },
    consistency: { ok: true },
    ...(blocks.length ? { execution_blocks: blocks.map((b) => ({ id: b.id, tasks: b.tasks, risk: b.risk })) } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}

/**
 * `work-approval.ts approve <task breakdown> --kind feature-planning --by <label> --fingerprint <plan set>`:
 * the developer's one planning decision. Under the feature's lock: the set is resolved again, must still be
 * clean, and its fingerprint must be the one presented; then each pending document is approved in flow
 * order by approveFeature (its own checks, its own fingerprint). Nothing is approved on any refusal before
 * the first write; a refusal after it names what was approved — all of it inside the developer's decision.
 */
export function approvePlanningSet(path: string, options: { by?: string; fingerprint?: string; root?: string }): Record<string, any> {
  const refuse = (code: string, reason: string, extra: Record<string, unknown> = {}) => ({ ok: false, outcome: "REFUSED", code, reason, ...extra });
  const abs = resolve(path);
  if (!existsSync(abs)) return refuse("UNREADABLE", `file not found: ${path}`);
  const root = resolveRoot(abs, options.root);
  if (root === null) return refuse("ROOT_UNRESOLVED", `${path} is not inside a Git repository and no --root was given`);
  const slug = readFrontmatter(readFileSync(abs))?.feature ?? null;
  if (slug === null || !FEATURE_SLUG.test(slug)) return refuse("FEATURE_INVALID", "the Task Breakdown names no feature — nothing was approved");
  const r = withFeatureLock(root, slug, "work-approval approve", () => {
    const docs = resolveFeatureDocs(root, slug, relative(realpathSync.native(root), realpathSync.native(abs)).split(sep).join("/"));
    if (!docs.ok) return refuse(docs.outcome, `${docs.reason} — nothing was approved`);
    if (docs.tb === null || realpathSync.native(docs.tb.abs) !== realpathSync.native(abs)) return refuse("NOT_THE_BREAKDOWN", `${path} is not the Task Breakdown feature "${slug}" resolves to — nothing was approved`);
    const set = planningSet(docs);
    if (set === null) return refuse("PLANNING_SET_UNAVAILABLE", "the planning documents are not a clean set waiting for one approval (one is missing, stale, already approved alone, or needs a migration, an assessment or an answer first) — run feature-flow.ts status and follow it; nothing was approved");
    // 0.9.9 (dependency integrity): checked before any member is approved, so a refusal approves nothing.
    const dp = breakdownDependencyProblems(readFileSync(docs.tb.abs, "utf-8"));
    if (dp.length) return refuse("TASK_DEPENDENCY_INVALID", `${docs.tb.rel}: the depends-on declarations are invalid — ${dp.join("; ")}. Use task ids, or a range such as T39–T50; nothing was approved`, { dependency_problems: dp });
    const bp = breakdownBlockProblems(readFileSync(docs.tb.abs, "utf-8"));
    if (bp.length) return refuse("EXECUTION_BLOCKS_INVALID", `${docs.tb.rel}: the Execution Blocks are invalid — ${bp.join("; ")}; nothing was approved`, { block_problems: bp });
    if (options.fingerprint !== set.fingerprint) return refuse("FINGERPRINT_MISMATCH", `the planning documents are not the content that was presented: their fingerprint is ${set.fingerprint}, not ${options.fingerprint ?? "(none)"} — present them again and ask again; nothing was approved`, { approval_fingerprint: set.fingerprint });
    const approved: string[] = [];
    for (const p of set.pending) {
      const fp = p.kind === "feature-plan" ? set.fingerprint : p.request.approval_fingerprint;
      const one = approveFeature(root, p.kind, p.doc.abs, { by: options.by, fingerprint: fp, feature: slug });
      if (one.ok !== true) return { ...refuse(String(one.code ?? one.outcome ?? "REFUSED"), `${one.reason ?? "refused"} — ${approved.length ? `approved before the refusal: ${approved.join(", ")}` : "nothing was approved"}`), approved };
      approved.push(p.doc.rel);
    }
    const warnings = breakdownBlockWarnings(readFileSync(docs.tb.abs, "utf-8"));
    return { ok: true, outcome: "PLANNING_APPROVED", feature: slug, approval_fingerprint: set.fingerprint, approved, approved_by: options.by, ...(warnings.length ? { warnings } : {}) };
  });
  return r as Record<string, any>;
}
