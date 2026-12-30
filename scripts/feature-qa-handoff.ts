/**
 * feature-qa-handoff.ts
 *
 * The feature half of `/create-dev-qa-notes <feature>` (0.9.6, DEV-16 B4b; contract:
 * docs/feature-approval-contract.md § Feature QA handoff). The handoff itself is written by the
 * command, as a draft; it reaches `ready-for-qa` only through one human approval —
 * `work-approval.ts approve <handoff> --kind feature-qa-handoff`, under the feature lock — never by a
 * status edit. This module is read-only: it supplies the kind's evidence and preconditions to
 * feature-approval.ts (registerKindHooks) and reports readiness.
 *
 * Approving the handoff requires (each refused on its own, nothing written):
 *   H1  the approved chain — Feature Analysis, Detailed Design and plan set, each content-bound and current
 *   H2  the handoff's identity (feature, platform, device_type, dd_link) is the Task Breakdown's
 *   H3  a fresh internal review (feature-review.ts verify)
 *   H4  no Blocking finding in it
 *   H5  every task of the breakdown complete with deterministic proof (task-state.ts)
 *   H6  the questions gate at qa-handoff (DEV-41: open, stale or unincorporated questions; an unmanaged
 *       or unfiled questions file) — run by the approval itself, as for every feature kind
 *   H7  the QA contract sections, so the QA Plugin can read it (templates/qa-handoff-template.md)
 *   H8  every accepted question risk needed by qa-handoff is named in the handoff, for QA
 *   H9  one --ack-major per Major finding of the review — none missing, none extra
 *
 * The approval fingerprint binds the handoff content (LF body, leading text, the bound identity
 * fields), the plan set's content fingerprint (upstream), and the evidence: the review record's
 * findings and reviewed-code fingerprints, the task state, the Major finding ids, and the accepted
 * question risks (`Q<n>@sha256(reason)`). Any change to them makes the approval stale.
 * `acknowledged_majors` must equal the Major ids the evidence binds; otherwise the approval is invalid.
 *
 * Works without the QA Plugin: nothing here reads a QA repository or calls a QA command. The bug
 * handoff (qa-handoff-gate.ts) is separate and unchanged; no bug module is imported.
 *
 * Always exits 0 and prints one JSON object.
 *
 *   node --no-warnings scripts/feature-qa-handoff.ts check  --root <dir> --feature <feature> [--doc <Task Breakdown>]
 *   node --no-warnings scripts/feature-qa-handoff.ts verify --root <dir> --feature <feature> [--doc <Task Breakdown>]
 */

import { blocksVerification } from "./block-verification.ts";
import { existsSync, readFileSync, realpathSync } from "fs";
import { join } from "path";
import { sha } from "./approval-core.ts";
import { canonical } from "./qa-release-gate.ts";
import { splitDocument } from "./migrate-planning-doc.ts";
import {
  approvalQuestionsGate, approvalRequest, contentFingerprint, featureCli, loadMember, registerKindHooks, verifyFeatureApproval,
  type ApproveOptions, type Content, type Member,
} from "./feature-approval.ts";
import { FEATURE_REVIEW_SCHEMA, readFeatureReviewRecord, verifyFeatureReview } from "./feature-review.ts";
import { resolveFeatureDocs } from "./feature-docs.ts";
import { parseBreakdown, readTaskState, stateFilePath } from "./task-state.ts";
import { taskRowsText } from "./task-resume.ts";
import { blocks, normText, parseQuestions } from "./feature-questions.ts";
import { nextCommand } from "./next-command.ts";
import { writeStdout } from "./write-output.ts";

export { featureCli };

type Reason = { code: string; message: string; [k: string]: unknown };
const KIND = "feature-qa-handoff" as const;

/** The QA contract sections, in template order (templates/qa-handoff-template.md; QA Plugin 0.7.0 reads the first eight it names). */
export const QA_SECTIONS = [
  "Feature Summary", "How to Test", "Test Accounts & Environment", "Edge Cases", "Known Limitations", "Screens & Flows Touched",
  "Build / Install / Testing Instructions", "i18n / RTL Check", "Accessibility Check", "Pending Verification (owed to QA)",
] as const;

/** 0.9.5 (DEV-28) ownership wording, for the feature handoff. */
export const QA_OWNS = "QA runs this with the QA team's own plugin; the developer runs nothing here and does not need that plugin — the Dev Plugin never registers builds.";

export const defaultHandoffPath = (feature: string) => `docs/qa/${feature}-qa-handoff.md`;

/** A Major finding's stable id: its normalized content, hashed (the bug handoff's rule). */
export const majorId = (f: unknown) => `M-${sha(canonical(f)).slice("sha256:".length, "sha256:".length + 12)}`;

const listOf = (v: string | undefined) => (v ?? "").replace(/^["']|["']$/g, "").replace(/^\[|\]$/g, "").split(",").map((s) => s.trim()).filter(Boolean);

/* --------------------------------------------------------------- evidence */

function reviewRecord(root: string, feature: string) {
  const rec = readFeatureReviewRecord(root, feature);
  if (rec === null || rec === "unreadable") return null;
  const fm = rec.frontmatter;
  if (fm.work_type !== "feature" || fm.feature !== feature || fm.review_schema !== String(FEATURE_REVIEW_SCHEMA)) return null;
  return rec;
}

export function majorsOf(root: string, feature: string): Array<Record<string, any> & { id: string }> {
  const rec = reviewRecord(root, feature);
  return (rec?.findings ?? []).filter((f) => f.severity === "major").map((f) => ({ id: majorId(f), ...f }));
}

function taskStateFingerprint(root: string, feature: string): string | null {
  const p = stateFilePath(root, feature);
  if (!existsSync(p)) return null;
  try {
    return sha(canonical(JSON.parse(readFileSync(p, "utf-8"))));
  } catch {
    return "unreadable";
  }
}

/** Accepted question risks needed by the QA handoff (needed_before ≤ qa-handoff), as `Q<n>@sha256(reason)`. */
export function acceptedQuestions(root: string, feature: string): Array<{ id: string; binding: string; question: string; reason: string; assumption: string | null; accepted_by: string | null }> {
  const p = parseQuestions(root, feature);
  if (p.state !== "managed") return [];
  return p.questions
    .filter((q) => q.status === "accepted" && q.needed_before.some((s) => blocks(s, "qa-handoff")))
    .map((q) => ({ id: q.id, binding: `${q.id}@${sha(normText(q.reason ?? ""))}`, question: q.question, reason: q.reason ?? "", assumption: q.assumption ?? null, accepted_by: q.accepted_by ?? null }))
    .sort((a, b) => (a.binding < b.binding ? -1 : a.binding > b.binding ? 1 : 0));
}

function evidenceFor(root: string, feature: string): Record<string, unknown> {
  const rec = reviewRecord(root, feature);
  return {
    review: rec === null ? null : { findings_fingerprint: rec.frontmatter.findings_fingerprint, scope_fingerprint: rec.frontmatter.scope_fingerprint },
    task_state_fingerprint: taskStateFingerprint(root, feature),
    major_ids: majorsOf(root, feature).map((m) => m.id).sort(),
    accepted_questions: acceptedQuestions(root, feature).map((q) => q.binding),
  };
}

/* ---------------------------------------------------------- preconditions */

function headings(buf: Buffer): Set<string> {
  const split = splitDocument(buf);
  const body = ("error" in split ? buf : split.body).toString("utf-8").replace(/\r\n/g, "\n");
  return new Set([...body.matchAll(/^## (.+?)\s*$/gm)].map((m) => m[1]));
}

/**
 * H1–H5, H7, H8 for the handoff `h` (null: none written yet) of the plan set at `tbAbs`.
 * Each blocker carries the route that resolves it.
 */
export function readinessChecks(root: string, feature: string, tbAbs: string, h: Member | null): Array<Reason & { id: string; route?: string }> {
  const out: Array<Reason & { id: string; route?: string }> = [];
  // H1 — the approved chain.
  const plan = verifyFeatureApproval(root, "feature-plan", tbAbs);
  const chain: Array<{ name: string; v: Record<string, any> }> = [{ name: "Dev Plan and Task Breakdown", v: plan }];
  const ddPath = plan.upstream?.path ?? null;
  const dd = ddPath ? verifyFeatureApproval(root, "dd", join(root, ddPath)) : null;
  if (dd) chain.unshift({ name: "Detailed Design", v: dd });
  const faPath = dd?.upstream?.path ?? null;
  if (faPath) chain.unshift({ name: "Feature Analysis", v: verifyFeatureApproval(root, "feature-analysis", join(root, faPath)) });
  const unapproved = chain.filter((x) => x.v.status !== "approved");
  if (unapproved.length || ddPath === null || faPath === null) {
    out.push({ id: "H1", code: "PLAN_NOT_APPROVED", message: `the planning chain is not approved: ${unapproved.map((x) => `${x.name} (${x.v.status})`).join(", ") || "an upstream document could not be resolved"} — approval is a human step, given in answer to the Feature Flow's approval question`, route: `/dev-feature-start ${feature}` });
  }
  // H2 — the handoff's identity is the breakdown's.
  const tb = loadMember(root, tbAbs, "task-breakdown");
  if (h !== null && tb.ok) {
    const off = (["feature", "platform", "device_type", "dd_link"] as const).filter((k) => (h.fm[k] ?? null) !== (tb.m.fm[k] ?? null));
    if (off.length) out.push({ id: "H2", code: "HANDOFF_IDENTITY_MISMATCH", message: `the handoff's ${off.join(", ")} ${off.length === 1 ? "is" : "are"} not the Task Breakdown's — carry them over verbatim (update the handoff)`, route: `/create-dev-qa-notes ${feature}` });
  }
  // H3, H4 — a fresh review without a Blocking finding.
  const rv = verifyFeatureReview({ root, feature, doc: tbAbs });
  if (rv.status !== "fresh") {
    out.push({ id: "H3", code: `REVIEW_${String(rv.status).toUpperCase()}`, message: `the internal review is ${rv.status}${rv.reasons?.length ? `: ${rv.reasons.map((r: Reason) => r.code).join(", ")}` : ""}`, route: `/review-code --feature ${feature}` });
  } else if ((rv.counts?.blocking ?? 0) > 0) {
    out.push({ id: "H4", code: "BLOCKING_FINDINGS", message: `${rv.counts.blocking} Blocking finding(s) — fix them and review again`, route: `/fix-review-comments ${rv.record_path}` });
  }
  // H5 — every task complete with deterministic proof.
  let ids: string[] = [];
  try {
    ids = Object.keys(parseBreakdown(taskRowsText(readFileSync(tbAbs, "utf-8"))));
  } catch {
    ids = [];
  }
  const view = readTaskState(root, feature, tbAbs);
  const unproven = ids.filter((id) => view.tasks[id]?.deterministicProof !== true);
  if (ids.length === 0) out.push({ id: "H5", code: "TASKS_MISSING", message: "the Task Breakdown has no task rows" });
  else if (unproven.length) {
    out.push({ id: "H5", code: "TASKS_INCOMPLETE", message: `not proven complete: ${unproven.map((id) => `${id} (${view.tasks[id]?.state ?? "unrecorded"}${view.tasks[id]?.stale ? ", stale" : ""})`).join(", ")}`, route: `/implement-task ${feature} ${unproven[0]}` });
  }
  // H5b (0.9.10, D8) — every Execution Block's consolidated verification fresh and passed.
  let tbForBlocks: string | null = null;
  try { tbForBlocks = readFileSync(tbAbs, "utf-8"); } catch { tbForBlocks = null; /* the breakdown was unreadable — H5 above already reports it */ }
  if (tbForBlocks !== null) {
    const bv = blocksVerification(root, feature, tbForBlocks);
    if (bv.unverified.length) out.push({ id: "H5", code: "BLOCK_VERIFICATION_REQUIRED", message: `Execution Block(s) implemented but not verified: ${bv.blocks.filter((b) => b.status !== "passed").map((b) => `${b.block} (${b.status})`).join(", ")}`, route: `/verify-block feature:${feature}/${bv.unverified[0]}` });
    if (bv.orphans.length) out.push({ id: "H5", code: "DEFERRED_CRITERIA_UNVERIFIED", message: `${bv.orphans.join(", ")} deferred criteria to an Execution Block that no longer verifies them (the plan changed) — a new attempt checks them inside the task`, route: `/implement-task ${feature} ${bv.orphans[0]}` });
  }
  if (h !== null) {
    // H7 — the QA contract sections.
    const have = headings(h.buf);
    const missing = QA_SECTIONS.filter((s) => !have.has(s));
    if (missing.length) out.push({ id: "H7", code: "HANDOFF_SECTIONS_MISSING", message: `the handoff lacks the QA contract section(s) ${missing.map((s) => `"## ${s}"`).join(", ")} — every section is present, "None" when empty (QA-COMPLETE-1)`, route: `/create-dev-qa-notes ${feature}` });
    // H8 — accepted question risks are named for QA.
    const body = h.buf.toString("utf-8");
    const unlisted = acceptedQuestions(root, feature).filter((q) => !new RegExp(`\\b${q.id}\\b`).test(body));
    if (unlisted.length) out.push({ id: "H8", code: "ACCEPTED_QUESTIONS_NOT_LISTED", message: `the handoff does not name the accepted question risk(s) ${unlisted.map((q) => q.id).join(", ")} — list each, with its assumption, under Known Limitations for QA`, route: `/create-dev-qa-notes ${feature}` });
  }
  return out;
}

function ackProblems(c: Content, ackMajors: string[] | undefined): Reason[] {
  const want = ((c.payload.evidence as any)?.major_ids ?? []) as string[];
  const given = [...new Set(ackMajors ?? [])].sort();
  const unknown = given.filter((a) => !want.includes(a));
  if (unknown.length) return [{ code: "INVALID_ACK", message: `not a current Major finding id: ${unknown.join(", ")} — acknowledge each Major finding by its id; nothing is acknowledged implicitly` }];
  const missing = want.filter((m) => !given.includes(m));
  if (missing.length) return [{ code: "MAJOR_ACK_REQUIRED", message: `every Major finding must be acknowledged explicitly: ${missing.join(", ")}` }];
  return [];
}

/* ------------------------------------------------------------------ hooks */

registerKindHooks(KIND, {
  evidence(root, primary) {
    return { ok: true, evidence: evidenceFor(root, primary.fm.feature as string) };
  },
  verifyBound(c) {
    const m = c.members[0];
    const acks = listOf(m.raw.acknowledged_majors);
    const want = ((c.payload.evidence as any)?.major_ids ?? []) as string[];
    if (new Set(acks).size !== acks.length || JSON.stringify([...acks].sort()) !== JSON.stringify(want)) {
      return [{ code: "HANDOFF_ACK_MISMATCH", message: `${m.rel}: acknowledged_majors [${acks.join(", ")}] is not exactly the review's Major findings [${want.join(", ")}] — written by hand, not by an approval` }];
    }
    return [];
  },
  preconditions(root, c, options: ApproveOptions) {
    const tb = c.upstream === null ? null : join(root, c.upstream.path);
    const checks = tb === null ? [{ id: "H1", code: "PLAN_NOT_APPROVED", message: "the handoff names no plan set" }] : readinessChecks(root, c.feature, tb, c.members[0]);
    return [...checks, ...ackProblems(c, options.ackMajors)];
  },
  approvalValues(c) {
    return { acknowledged_majors: `[${(((c.payload.evidence as any)?.major_ids ?? []) as string[]).join(", ")}]` };
  },
  commandArgs(c) {
    return (((c.payload.evidence as any)?.major_ids ?? []) as string[]).map((id) => ` --ack-major ${id}`).join("");
  },
  questionSentence(root, c) {
    const ms = majorsOf(root, c.feature);
    const acc = acceptedQuestions(root, c.feature);
    const where = (m: Record<string, any>) => `${m.path ?? "—"}${m.line ? `:${m.line}` : ""}`;
    let s = ms.length
      ? ` Approving hands it to QA (ready-for-qa) and acknowledges, one by one, each Major finding of the internal review: ${ms.map((m) => `${m.id} ([${m.rule}] ${m.description} at ${where(m)})`).join("; ")}. Nothing else is acknowledged.`
      : " Approving hands it to QA (ready-for-qa); the internal review has no Major finding.";
    if (acc.length) s += ` QA is told of ${acc.length === 1 ? "one accepted question risk" : `${acc.length} accepted question risks`}: ${acc.map((q) => `${q.id} (accepted by ${q.accepted_by}, assuming "${q.assumption}")`).join("; ")}.`;
    return s;
  },
});

/* ------------------------------------------------------------ check, verify */

interface Req { root: string; feature: string; doc?: string | null }

function resolve(req: Req) {
  const docs = resolveFeatureDocs(req.root, req.feature, req.doc ?? null);
  if (!docs.ok) return { ok: false as const, outcome: `FEATURE_DOCS_${docs.outcome}`, reason: docs.reason, ...(docs.candidates ? { candidates: docs.candidates } : {}) };
  if (docs.tb === null) return { ok: false as const, outcome: "FEATURE_PLAN_MISSING", reason: `no Task Breakdown for feature "${req.feature}"` };
  const rel = docs.tb.fm.qa_handoff_link || defaultHandoffPath(req.feature);
  return { ok: true as const, root: docs.root, tbAbs: docs.tb.abs, tbRel: docs.tb.rel, handoffRel: rel, handoffAbs: join(docs.root, rel) };
}

/** Read-only: the handoff's approval state (missing · draft · ready-for-qa · approval_stale · legacy_unbound · invalid). */
export function verifyHandoff(req: Req): Record<string, any> {
  const r = resolve(req);
  if (!r.ok) return { ok: false, status: "invalid", reasons: [{ code: r.outcome, message: r.reason }] };
  if (!existsSync(r.handoffAbs)) return { ok: false, status: "missing", path: r.handoffRel, reasons: [] };
  const v = verifyFeatureApproval(r.root, KIND, r.handoffAbs);
  const status = v.status === "approved" ? "ready-for-qa" : v.status;
  return { ...v, ok: v.status === "approved", status, path: r.handoffRel };
}

export function handoffCheck(req: Req): Record<string, any> {
  const r = resolve(req);
  if (!r.ok) return { ok: false, outcome: "HANDOFF_BLOCKED", next: "blocked", blockers: [{ id: "H0", code: r.outcome, message: r.reason }], next_command: null };
  const { root, tbAbs, handoffRel, handoffAbs } = r;
  const exists = existsSync(handoffAbs);
  const loaded = exists ? loadMember(root, handoffAbs, "qa-handoff") : null;
  const member = loaded?.ok ? loaded.m : null;
  const checks = readinessChecks(root, req.feature, tbAbs, member);
  const v = exists ? verifyFeatureApproval(root, KIND, handoffAbs) : null;
  // H6 — the questions gate at qa-handoff, exactly as the approval runs it.
  const c = exists ? contentFingerprint(root, KIND, handoffAbs) : null;
  const qg = c?.ok ? approvalQuestionsGate(root, KIND, c) : null;
  if (qg && !qg.ok) checks.push({ id: "H6", code: qg.reasons[0].code, message: qg.reasons.map((x) => x.message).join("; "), route: `feature-questions.ts list --feature ${req.feature}` });
  if (exists && !loaded?.ok) checks.push({ id: "H2", code: "HANDOFF_NOT_FEATURE", message: `${handoffRel} is not this feature's QA handoff (${loaded && !loaded.ok ? loaded.reason.message : "unreadable"}) — it is never overwritten; name another path`, route: `/create-dev-qa-notes ${req.feature}` });
  else if (v && v.status === "invalid") checks.push({ id: "H2", code: v.reasons?.[0]?.code ?? "HANDOFF_INVALID", message: (v.reasons ?? []).map((x: Reason) => x.message).join("; "), route: `/create-dev-qa-notes ${req.feature}` });
  const majors = majorsOf(root, req.feature);
  const status = v === null ? "missing" : v.status === "approved" ? "ready-for-qa" : v.status;
  const next = status === "ready-for-qa" ? "done" : checks.length ? "blocked" : !exists ? "write" : "approve";
  const request = next === "approve" ? approvalRequest(root, KIND, handoffAbs, v ?? undefined) : null;
  const first = checks[0];
  return {
    ok: checks.length === 0 || next === "done",
    outcome: next === "done" ? "HANDOFF_READY_FOR_QA" : next === "blocked" ? "HANDOFF_BLOCKED" : next === "write" ? "HANDOFF_MISSING" : "HANDOFF_AWAITING_APPROVAL",
    next,
    feature: req.feature,
    task_breakdown: r.tbRel,
    handoff: { path: handoffRel, exists, status, approval_fingerprint: v?.approval_fingerprint ?? null, reasons: v?.reasons ?? [] },
    blockers: next === "done" ? [] : checks,
    next_command: next === "blocked" && first?.route?.startsWith("/") && !/[<>]/.test(first.route) ? routeOf(first.route) : null,
    majors,
    accepted_questions: acceptedQuestions(root, req.feature),
    approval_request: request,
    qa_next_action: `/check-qa-coverage ${req.feature} ${handoffRel}`,
    qa_next_action_owner: "qa",
    qa_owns: QA_OWNS,
  };
}

function routeOf(route: string) {
  const [cmd, ...rest] = route.slice(1).split(" ");
  return nextCommand(cmd, rest.join(" "));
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
  const req = { root: flags.root ?? "", feature: flags.feature ?? "", doc: flags.doc || null };
  if (positional[0] === "check") print(handoffCheck(req));
  if (positional[0] === "verify") print(verifyHandoff(req));
  print({ ok: false, outcome: "UNKNOWN_COMMAND", reason: "usage: feature-qa-handoff.ts check|verify --root <dir> --feature <feature> [--doc <Task Breakdown>]; the approval is work-approval.ts approve <handoff> --kind feature-qa-handoff (from check's approval_request)" });
}

const invokedDirectly = typeof process !== "undefined" && process.argv[1] !== undefined && /feature-qa-handoff\.ts$/.test(realpathSync(process.argv[1]));
if (invokedDirectly) main();
