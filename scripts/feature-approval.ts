/**
 * feature-approval.ts
 *
 * Content-bound approval for Feature Flow planning documents (0.9.6, DEV-16 B1; contract:
 * docs/feature-approval-contract.md). A feature document is approved for exactly the content a
 * human approved, and that content includes its upstream: approving a Detailed Design binds the
 * content of the Feature Analysis it was written from; approving the plan set binds the Design's.
 *
 * Kinds (the bug kind, `bug-work-plan`, stays in work-approval.ts, unchanged):
 *   feature-analysis    one document                              upstream: none (the source spec is bound through source_link / source_fingerprint)
 *   dd                  one document                              upstream: the Feature Analysis named by feature_analysis_link
 *   feature-plan        a SET: Dev Plan + Task Breakdown, named by the breakdown (its dev_plan_link)
 *                                                                 upstream: the Design named by the breakdown's dd_link
 *   feature-qa-handoff  one document, the feature QA handoff (DEV-16 B4b)    upstream: the plan set named by task_breakdown_link
 *                       its fingerprint also binds evidence supplied by feature-qa-handoff.ts (registerKindHooks):
 *                       the review's findings and reviewed scope, the task state, the Major finding ids and the
 *                       accepted question risks; approving it has preconditions only that helper knows
 *
 * Content fingerprint = sha256 over the canonical JSON of the payload
 *   single: { algorithm, body, leading, fields, upstream }
 *   set:    { algorithm, members: { "dev-plan": { body, leading, fields }, "task-breakdown": { … } }, upstream }
 * `body` is the sha256 of the bytes after the frontmatter, `leading` of the bytes above it — both read
 * with every CRLF as LF (canonicalLineEndings; the only equivalence, amended 0.9.6) — `fields`
 * the kind's bound frontmatter values, `upstream` the upstream document's content fingerprint. No
 * status, approver, date or approval key is ever in it, so re-approving identical content changes
 * nothing downstream, while any material change upstream changes every fingerprint below it.
 * The approval fingerprint of a document IS its content fingerprint. It is computed from content
 * only, never from where the document is stored (forward-compatible with DEV-32 snapshots).
 *
 * Verification order (B0 §6), per document:
 *   1. structurally invalid for its kind (shape, slug, frontmatter, upstream missing or foreign) → invalid
 *   2. status is not the kind's approved value                                             → draft
 *   3. approved value, and none of approved_by / approved_fingerprint / approved_cycle present → legacy_unbound
 *   4. approved value with any of them present — the bound contract:
 *        approved_by or approved_fingerprint missing, empty or malformed                  → invalid (APPROVAL_INCOMPLETE …)
 *        approved_cycle carrying any value (features have no cycles)                       → invalid (APPROVAL_CYCLE_UNEXPECTED)
 *        approved_fingerprint ≠ the current content fingerprint                            → approval_stale
 *        otherwise                                                                         → approved
 * A set is approved only when both members are bound to the set's current fingerprint by the same
 * approver; one member bound to it and the other not is `partial` — never approved — and running
 * approve again with the same --fingerprint completes it.
 *
 * Approval writes only status, approved_by, approved_fingerprint (inserting a missing key right after
 * `status:`; approved_cycle, when present, is set to null). The body and the text above the
 * frontmatter are asserted byte-identical, line endings kept. Each document is replaced through
 * atomic-file.ts writeAtomic, over exactly the bytes that were checked; for a set the Dev Plan is
 * written first, and if the breakdown cannot be written the Dev Plan is restored ONLY when it still
 * holds exactly the bytes this run wrote — otherwise both are left as they are and
 * ROLLBACK_CONFLICT_PRESERVED names the file. The set then verifies as partial or stale: fail closed.
 *
 * The CLI takes the feature's lifecycle lock (lifecycle-lock.ts withFeatureLock) for an approval;
 * the library functions assume the caller holds it and never take it. Imports no bug module.
 *
 * Always exits 0 and prints one JSON object; callers branch on `status`.
 *
 *   node --no-warnings scripts/work-approval.ts verify  <path> --kind feature-analysis|dd|feature-plan [--root <dir>]
 *   node --no-warnings scripts/work-approval.ts approve <path> --kind feature-analysis|dd|feature-plan --by <identity> --fingerprint <approval_fingerprint> [--root <dir>]
 * (`feature-approval.ts` takes the same arguments.) For feature-plan, <path> is the Task Breakdown.
 */

import { execFileSync } from "child_process";
import { lstatSync, readFileSync, realpathSync, statSync } from "fs";
import { dirname, isAbsolute, relative, resolve, sep } from "path";
import { CURRENT_SCHEMA_VERSION, splitDocument, splitValueAndComment } from "./migrate-planning-doc.ts";
import { readFrontmatter, type Frontmatter } from "./task-resume.ts";
import { detectKind, fieldLine } from "./feature-docs.ts";
import { FP_HEX, fingerprintPayload, plainIdentityProblem, rewriteFrontmatterValues, sha } from "./approval-core.ts";
import { writeAtomic, readOrNull } from "./atomic-file.ts";
import { canonicalLineEndings } from "./line-endings.ts";
import { questionsGate, KIND_STAGE, type GateDocs, type GateResult, type QuestionView } from "./feature-questions.ts";
import { FEATURE_SLUG, withFeatureLock } from "./lifecycle-lock.ts";
import { writeStdout } from "./write-output.ts";
import { breakdownBlockProblems, breakdownBlockWarnings, breakdownDependencyProblems } from "./task-state.ts";
import { parseExecutionBlocks } from "./execution-blocks.ts";

export type FeatureApprovalKind = "feature-analysis" | "dd" | "feature-plan" | "feature-qa-handoff";
export type Role = "feature-analysis" | "dd" | "dev-plan" | "task-breakdown" | "qa-handoff";
export type FeatureApprovalStatus = "draft" | "approved" | "approval_stale" | "legacy_unbound" | "partial" | "invalid";
type Reason = { code: string; message: string; [k: string]: unknown };

const DESIGN = ["design_reference_status", "design_reference_type", "design_reference", "figma_link"] as const;

/** The bound (material) frontmatter fields of each document role — B0 §2.2. Everything else is excluded on purpose (§2.3). */
export const BOUND_FIELDS: Record<Role, readonly string[]> = {
  "feature-analysis": ["feature", "source_link", "source_fingerprint", ...DESIGN, "design_reference_fingerprint", "platform", "device_type", "surface", "capability"],
  dd: ["feature", "feature_analysis_link", "source_fingerprint", ...DESIGN, "platform", "device_type"],
  "dev-plan": ["feature", "dd_link", ...DESIGN, "platform", "device_type"],
  "task-breakdown": ["feature", "feature_analysis_link", "source_fingerprint", "dd_link", "dev_plan_link", ...DESIGN, "platform", "device_type"],
  // B4b: acknowledged_majors is bound through the evidence (it must equal the current Major ids, which the evidence binds).
  "qa-handoff": ["feature", "platform", "device_type", "dd_link", "task_breakdown_link"],
};

interface KindDef {
  algorithm: string;
  /** Members in write order; the first one named here is the document the caller points at, except for the set (see primaryRole). */
  members: readonly Role[];
  primaryRole: Role | null;
  approvedStatus: string;
  /** The upstream kind and the link (on the primary document) that names it. */
  upstream: { kind: FeatureApprovalKind; link: string } | null;
  /** False until the package that brings its validator. */
  available: boolean;
  /** B4b: the fingerprint also binds evidence from the kind's registered hooks (registerKindHooks). */
  evidence: boolean;
  /** B3a §8: whether an approval after an upstream change needs a consistency assessment. */
  consistency: boolean;
}

export const FEATURE_KINDS: Record<FeatureApprovalKind, KindDef> = {
  "feature-analysis": { algorithm: "work-approval/feature-analysis/v1", members: ["feature-analysis"], primaryRole: "feature-analysis", approvedStatus: "approved", upstream: null, available: true, evidence: false, consistency: true },
  dd: { algorithm: "work-approval/dd/v1", members: ["dd"], primaryRole: "dd", approvedStatus: "approved", upstream: { kind: "feature-analysis", link: "feature_analysis_link" }, available: true, evidence: false, consistency: true },
  "feature-plan": { algorithm: "work-approval/feature-plan/v1", members: ["dev-plan", "task-breakdown"], primaryRole: "task-breakdown", approvedStatus: "approved", upstream: { kind: "dd", link: "dd_link" }, available: true, evidence: false, consistency: true },
  // B4b: the handoff is regenerated from its evidence, which the fingerprint binds — no consistency assessment.
  "feature-qa-handoff": { algorithm: "work-approval/feature-qa-handoff/v1", members: ["qa-handoff"], primaryRole: "qa-handoff", approvedStatus: "ready-for-qa", upstream: { kind: "feature-plan", link: "task_breakdown_link" }, available: true, evidence: true, consistency: false },
};

/**
 * B4b: what a kind with evidence adds to the generic contract. Registered by the module that owns the
 * kind (feature-qa-handoff.ts), so this module imports no review, task-state or questions-file reader
 * of its own. A kind whose hooks are not registered never verifies or approves (fail closed).
 */
export interface KindHooks {
  /** Bound into the content fingerprint. `ok: false` makes the kind invalid. */
  evidence(root: string, primary: Member, upstream: { kind: FeatureApprovalKind; path: string; fingerprint: string }): { ok: true; evidence: Record<string, unknown> } | { ok: false; reasons: Reason[] };
  /** Checked on a current bound approval; any reason makes it invalid (a hand edit of an approval-written field). */
  verifyBound?(c: Content): Reason[];
  /** The approval's own preconditions, under the feature lock; any reason refuses it. */
  preconditions?(root: string, c: Content, options: ApproveOptions): Reason[];
  /** Further frontmatter the approval writes. */
  approvalValues?(c: Content, options: ApproveOptions): Record<string, string>;
  /** Further literal arguments of the approval command, and the sentence the approval question adds. */
  commandArgs?(c: Content): string;
  questionSentence?(root: string, c: Content): string;
}
const HOOKS: Partial<Record<FeatureApprovalKind, KindHooks>> = {};
export function registerKindHooks(kind: FeatureApprovalKind, hooks: KindHooks): void {
  HOOKS[kind] = hooks;
}
export const FEATURE_KIND_NAMES: ReadonlySet<string> = new Set(Object.keys(FEATURE_KINDS));

/** The approval-binding keys (B0 §6). Present at all → the bound contract applies. */
export const BINDING_KEYS = ["approved_by", "approved_fingerprint", "approved_cycle", "approved_upstream"] as const;
const NULL_RAW = new Set(["", "null", "~"]);
const DOC_MAX_BYTES = 2 * 1024 * 1024;

/* --------------------------------------------------------------- loading */

export interface Member {
  role: Role;
  abs: string;
  rel: string;
  buf: Buffer;
  fm: Frontmatter;
  /** Frontmatter keys present, and their raw value text (comment removed, quotes kept). */
  raw: Record<string, string>;
  leading: Buffer;
}

type Load = { ok: true; m: Member } | { ok: false; reason: Reason };

/** Buffers to use instead of the file on disk, keyed by absolute real path — for the approval self-check. */
export type Overrides = Map<string, Buffer>;

/**
 * `p` (absolute, or relative to root) as a regular file inside root, by its physical path. The
 * native realpath canonicalises every spelling of one place — letter case on a case-insensitive
 * volume, a Windows 8.3 short name — so the root git reports and a path given in another spelling
 * still compare (the 0.9.5 lockDir lesson); the plain realpath keeps the spelling it was given.
 */
function contained(root: string, p: string): { abs: string; rel: string } | null {
  try {
    const realRoot = realpathSync.native(root);
    const abs = realpathSync.native(isAbsolute(p) ? p : resolve(realRoot, p));
    const rel = relative(realRoot, abs);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
    const st = statSync(abs);
    if (!st.isFile() || st.size > DOC_MAX_BYTES) return null;
    return { abs, rel: rel.split(sep).join("/") };
  } catch {
    return null;
  }
}

/** B4b: a feature QA handoff — written by /create-dev-qa-notes from a Task Breakdown; never a bug's. */
export const isFeatureHandoff = (fm: Frontmatter): boolean =>
  !!fm.task_breakdown_link && fm.generated_by === "create-dev-qa-notes" && !fm.bug_key && fm.work_type !== "bug";

const fits = (shape: string | null, role: Role): boolean => shape === role || (shape === "fa-or-plan" && (role === "feature-analysis" || role === "dev-plan"));

/** One planning document in the role given, structurally checked; never a guess about its role. */
export function loadMember(root: string, p: string, role: Role, overrides?: Overrides): Load {
  const where = contained(root, p);
  if (where === null) return { ok: false, reason: { code: "DOCUMENT_UNREADABLE", message: `${p} is not a regular file inside the repository`, path: p, role } };
  const buf = overrides?.get(where.abs) ?? readFileSync(where.abs);
  const split = splitDocument(buf);
  if ("error" in split) return { ok: false, reason: { code: "FRONTMATTER_INVALID", message: `${where.rel}: ${split.error}`, path: where.rel, role } };
  const fm = readFrontmatter(buf);
  if (fm === null) return { ok: false, reason: { code: "FRONTMATTER_INVALID", message: `${where.rel} has no readable frontmatter`, path: where.rel, role } };
  const shape = role === "qa-handoff" ? (isFeatureHandoff(fm) ? "qa-handoff" : detectKind(fm)) : detectKind(fm);
  if (!fits(shape, role)) return { ok: false, reason: { code: "KIND_MISMATCH", message: `${where.rel} is not a ${role} (its frontmatter reads as ${shape ?? "no planning document"})`, path: where.rel, role } };
  if (!FEATURE_SLUG.test(fm.feature ?? "")) return { ok: false, reason: { code: "FEATURE_INVALID", message: `${where.rel}: feature ${JSON.stringify(fm.feature)} is not a feature slug`, path: where.rel, role } };
  const raw: Record<string, string> = {};
  for (const line of split.inner) {
    const m = /^([A-Za-z_][A-Za-z0-9_-]*):(.*)$/.exec(line);
    if (m) raw[m[1]] = splitValueAndComment(m[2]).value.trim();
  }
  return { ok: true, m: { role, abs: where.abs, rel: where.rel, buf, fm, raw, leading: split.leading } };
}

/**
 * The Feature approval content fingerprint reads `body` and `leading` with every CRLF as LF — the
 * only equivalence (0.9.6 amendment; the rule lives in line-endings.ts). Never used for the bytes
 * written, the byte-identity assertions of an approval write, compare-before-write, the Bug Work Plan
 * fingerprint or the SHARED-013 `source_fingerprint` (fingerprintBody).
 */
export { canonicalLineEndings };

const memberPayload = (m: Member) => {
  const fields: Record<string, string | null> = {};
  for (const f of BOUND_FIELDS[m.role]) fields[f] = m.fm[f] ?? null;
  const split = splitDocument(m.buf);
  // loadMember already refused a document without a frontmatter block, so the split succeeds.
  const body = "error" in split ? m.buf : split.body;
  return { body: sha(canonicalLineEndings(body)), leading: sha(canonicalLineEndings(m.leading)), fields };
};

/**
 * DEV-16 B4a: one planning document's own content fingerprint, for a binding that is not an approval —
 * the feature review record (feature-review.ts). Exactly the approval's member payload: the LF body,
 * the LF leading text and the role's BOUND_FIELDS. Never the approval keys or `status` (so a
 * re-approval of the same content does not change it), never the approver, never the upstream (each
 * document is bound by its own value). `unreadable:<code>` when the file is not that role's document.
 */
export const DOCUMENT_CONTENT_ALGORITHM = "feature-review/document-content/v1";
export function documentContentFingerprint(root: string, role: Role, path: string): string {
  const l = loadMember(root, path, role);
  if (!l.ok) return `unreadable:${l.reason.code}`;
  return fingerprintPayload({ algorithm: DOCUMENT_CONTENT_ALGORITHM, role, ...memberPayload(l.m) });
}

/* ------------------------------------------------------- content fingerprint */

export interface Content {
  ok: true;
  kind: FeatureApprovalKind;
  feature: string;
  members: Member[];
  payload: Record<string, unknown>;
  fingerprint: string;
  upstream: { kind: FeatureApprovalKind; path: string; fingerprint: string } | null;
}
type ContentResult = Content | { ok: false; reasons: Reason[] };

/** The kind's documents, loaded from `path` (for feature-plan: the Task Breakdown). */
function loadKind(root: string, kind: FeatureApprovalKind, path: string, overrides?: Overrides): { ok: true; members: Member[] } | { ok: false; reasons: Reason[] } {
  const def = FEATURE_KINDS[kind];
  if (kind !== "feature-plan") {
    const l = loadMember(root, path, def.primaryRole as Role, overrides);
    return l.ok ? { ok: true, members: [l.m] } : { ok: false, reasons: [l.reason] };
  }
  const tb = loadMember(root, path, "task-breakdown", overrides);
  if (!tb.ok) return { ok: false, reasons: [tb.reason] };
  const link = tb.m.fm.dev_plan_link;
  if (!link) return { ok: false, reasons: [{ code: "SET_MEMBER_MISSING", message: `${tb.m.rel} names no dev_plan_link — the plan set needs both documents` }] };
  const plan = loadMember(root, link, "dev-plan", overrides);
  if (!plan.ok) return { ok: false, reasons: [{ ...plan.reason, code: plan.reason.code === "DOCUMENT_UNREADABLE" ? "SET_MEMBER_MISSING" : plan.reason.code }] };
  if (plan.m.fm.feature !== tb.m.fm.feature) return { ok: false, reasons: [{ code: "SET_FEATURE_MISMATCH", message: `${plan.m.rel} is for feature ${plan.m.fm.feature}, ${tb.m.rel} for ${tb.m.fm.feature}` }] };
  // Both documents must be derived from the same Design.
  const a = tb.m.fm.dd_link ? contained(root, tb.m.fm.dd_link) : null;
  const b = plan.m.fm.dd_link ? contained(root, plan.m.fm.dd_link) : null;
  if (a === null || b === null || a.abs !== b.abs) return { ok: false, reasons: [{ code: "SET_LINK_MISMATCH", message: `the Dev Plan's dd_link (${plan.m.fm.dd_link ?? "none"}) and the Task Breakdown's (${tb.m.fm.dd_link ?? "none"}) do not name the same Design` }] };
  return { ok: true, members: [plan.m, tb.m] };
}

/**
 * The content fingerprint of a kind's documents: content and upstream content only (no approval data).
 * Invalid when a document is not structurally the kind, or its upstream is missing, not the upstream
 * kind, or for another feature — never approved.
 */
export function contentFingerprint(root: string, kind: FeatureApprovalKind, path: string, overrides?: Overrides, depth = 0): ContentResult {
  const def = FEATURE_KINDS[kind];
  if (!def) return { ok: false, reasons: [{ code: "UNKNOWN_KIND", message: `no feature approval contract for kind "${kind}"` }] };
  if (!def.available) return { ok: false, reasons: [{ code: "KIND_NOT_AVAILABLE", message: `the ${kind} approval arrives with a later package; nothing is verified or approved as ${kind} yet` }] };
  const loaded = loadKind(root, kind, path, overrides);
  if (!loaded.ok) return loaded;
  const members = loaded.members;
  const primary = members[members.length - 1];
  const feature = primary.fm.feature as string;
  let upstream: Content["upstream"] = null;
  if (def.upstream !== null) {
    const link = primary.fm[def.upstream.link];
    if (!link) return { ok: false, reasons: [{ code: "UPSTREAM_MISSING", message: `${primary.rel} names no ${def.upstream.link}, so its upstream ${def.upstream.kind} cannot be bound` }] };
    if (depth > 4) return { ok: false, reasons: [{ code: "UPSTREAM_INVALID", message: "the upstream chain is deeper than the Feature Flow allows" }] };
    const up = contentFingerprint(root, def.upstream.kind, link, overrides, depth + 1);
    if (!up.ok) {
      const missing = up.reasons.some((r) => r.code === "DOCUMENT_UNREADABLE");
      return { ok: false, reasons: [{ code: missing ? "UPSTREAM_MISSING" : "UPSTREAM_INVALID", message: `${primary.rel}: its upstream ${def.upstream.kind} (${link}) ${missing ? "does not exist" : "is not valid"}`, upstream: up.reasons }] };
    }
    if (up.feature !== feature) return { ok: false, reasons: [{ code: "UPSTREAM_FEATURE_MISMATCH", message: `${primary.rel} is for feature ${feature}, but its upstream ${link} is for ${up.feature}` }] };
    upstream = { kind: def.upstream.kind, path: up.members[up.members.length - 1].rel, fingerprint: up.fingerprint };
  }
  const payload: Record<string, unknown> =
    kind === "feature-plan"
      ? { algorithm: def.algorithm, members: { "dev-plan": memberPayload(members[0]), "task-breakdown": memberPayload(members[1]) }, upstream: upstream?.fingerprint ?? null }
      : { algorithm: def.algorithm, ...memberPayload(members[0]), upstream: upstream?.fingerprint ?? null };
  if (def.evidence) {
    const hooks = HOOKS[kind];
    if (hooks === undefined || upstream === null) return { ok: false, reasons: [{ code: "KIND_HOOKS_UNAVAILABLE", message: `the ${kind} evidence is supplied by its own helper, which is not loaded here — nothing is verified or approved as ${kind} without it` }] };
    const ev = hooks.evidence(root, primary, upstream);
    if (!ev.ok) return ev;
    payload.evidence = ev.evidence;
  }
  return { ok: true, kind, feature, members, payload, fingerprint: fingerprintPayload(payload), upstream };
}

/* ---------------------------------------------------------------- verify */

/** The member's recorded approved_upstream — null when absent or null. */
function recordedUpstream(m: { raw: Record<string, string> }): string | null {
  return "approved_upstream" in m.raw && !NULL_RAW.has(m.raw.approved_upstream) ? m.raw.approved_upstream.replace(/^["']|["']$/g, "") : null;
}

type MemberState = { state: "draft" | "legacy" | "bound" | "invalid"; reasons: Reason[]; recorded: Record<string, string | null> };

function memberState(m: Member, approvedStatus: string, fingerprint: string): MemberState & { stale?: boolean } {
  const recorded = { status: m.fm.status ?? null, approved_by: m.fm.approved_by ?? null, approved_fingerprint: m.fm.approved_fingerprint ?? null, approved_cycle: m.fm.approved_cycle ?? null };
  if (recorded.status !== approvedStatus) return { state: "draft", reasons: [{ code: "NOT_APPROVED", message: `${m.rel}: status is ${recorded.status ?? "unset"}` }], recorded };
  if (!BINDING_KEYS.some((k) => k in m.raw)) {
    return { state: "legacy", reasons: [{ code: "LEGACY_UNBOUND", message: `${m.rel}: status is ${approvedStatus} with no approval binding (written before 0.9.6, or set by hand) — it needs reconfirmation; it is never treated as approved` }], recorded };
  }
  const bad: Reason[] = [];
  if (!recorded.approved_by) bad.push({ code: "APPROVAL_INCOMPLETE", message: `${m.rel}: status is ${approvedStatus} but approved_by is empty`, field: "approved_by" });
  else if (plainIdentityProblem(recorded.approved_by) !== null) bad.push({ code: "APPROVER_INVALID", message: `${m.rel}: approved_by ${JSON.stringify(recorded.approved_by)} is not a plain identity` });
  if (!recorded.approved_fingerprint) bad.push({ code: "APPROVAL_INCOMPLETE", message: `${m.rel}: status is ${approvedStatus} but approved_fingerprint is empty`, field: "approved_fingerprint" });
  else if (!FP_HEX.test(recorded.approved_fingerprint)) bad.push({ code: "APPROVAL_FINGERPRINT_MALFORMED", message: `${m.rel}: approved_fingerprint is not sha256:<64 hex>` });
  if ("approved_cycle" in m.raw && !NULL_RAW.has(m.raw.approved_cycle)) bad.push({ code: "APPROVAL_CYCLE_UNEXPECTED", message: `${m.rel}: approved_cycle is ${m.raw.approved_cycle} — a feature approval has no cycle; only absent or null is valid` });
  // B3a document consistency (§8): approved_upstream records the upstream version an approval was made against.
  const up = recordedUpstream(m);
  if (up !== null && m.role === "feature-analysis") bad.push({ code: "APPROVAL_UPSTREAM_UNEXPECTED", message: `${m.rel}: approved_upstream is set, but a Feature Analysis has no upstream; only absent or null is valid` });
  else if (up !== null && !FP_HEX.test(up)) bad.push({ code: "APPROVAL_UPSTREAM_MALFORMED", message: `${m.rel}: approved_upstream is not sha256:<64 hex>` });
  if (bad.length) return { state: "invalid", reasons: bad, recorded };
  return { state: "bound", reasons: [], recorded, stale: recorded.approved_fingerprint !== fingerprint };
}

/** Read-only verification of a feature kind. Never writes. */
export function verifyFeatureApproval(root: string, kind: FeatureApprovalKind, path: string, overrides?: Overrides): Record<string, any> {
  const def = FEATURE_KINDS[kind];
  if (!def) return { ok: false, status: "invalid", kind, approval_fingerprint: null, reasons: [{ code: "UNKNOWN_KIND", message: `no feature approval contract for kind "${kind}" (known: ${Object.keys(FEATURE_KINDS).join(", ")})` }] };
  const c = contentFingerprint(root, kind, path, overrides);
  if (!c.ok) return { ok: false, status: "invalid", kind, approval_fingerprint: null, reasons: c.reasons };
  const base = { kind, feature: c.feature, approval_fingerprint: c.fingerprint, upstream: c.upstream };
  const states = c.members.map((m) => ({ m, s: memberState(m, def.approvedStatus, c.fingerprint) }));
  const out = (status: FeatureApprovalStatus, reasons: Reason[]) => ({
    ok: status === "approved",
    status,
    ...base,
    reasons,
    ...(kind === "feature-plan"
      ? { members: Object.fromEntries(states.map(({ m, s }) => [m.role, { path: m.rel, state: s.stale ? "stale" : s.state, recorded: s.recorded }])) }
      : { path: c.members[0].rel, recorded: states[0].s.recorded }),
  });

  const invalid = states.filter(({ s }) => s.state === "invalid");
  if (invalid.length) return out("invalid", invalid.flatMap(({ s }) => s.reasons));
  // B3a §8.2: on a current approval the recorded upstream version is exactly the current upstream's.
  const upMismatch = c.upstream === null ? [] : states.filter(({ m, s }) => s.state === "bound" && !s.stale && recordedUpstream(m) !== null && recordedUpstream(m) !== c.upstream!.fingerprint);
  if (upMismatch.length) return out("invalid", upMismatch.map(({ m }) => ({ code: "APPROVAL_UPSTREAM_MISMATCH", message: `${m.rel}: approved_upstream ${recordedUpstream(m)} is not the upstream version this approval binds (${c.upstream!.fingerprint}) — written by hand, not by an approval` })));
  // B4b: an approval-written field the evidence decides (acknowledged_majors), checked on a current approval.
  const verifyBound = HOOKS[kind]?.verifyBound;
  if (verifyBound !== undefined && states.some(({ s }) => s.state === "bound" && !s.stale)) {
    const bad = verifyBound(c);
    if (bad.length) return out("invalid", bad);
  }

  if (states.length === 1) {
    const s = states[0].s;
    if (s.state === "draft") return out("draft", s.reasons);
    if (s.state === "legacy") return out("legacy_unbound", s.reasons);
    if (s.stale) return out("approval_stale", [{ code: "APPROVAL_FINGERPRINT_MISMATCH", message: `${c.members[0].rel}: approved_fingerprint ${s.recorded.approved_fingerprint} does not match the current ${c.fingerprint} — the approved content, a bound field or its upstream changed` }]);
    return out("approved", []);
  }

  // The plan set: approved only when both are bound to this fingerprint by the same approver.
  const bound = states.filter(({ s }) => s.state === "bound");
  const current = bound.filter(({ s }) => !s.stale);
  const all = states.flatMap(({ s }) => s.reasons);
  if (bound.length === 0) {
    if (states.every(({ s }) => s.state === "legacy")) return out("legacy_unbound", all);
    return out("draft", all.length ? all : [{ code: "NOT_APPROVED", message: "the plan set is not approved" }]);
  }
  if (current.length === 2) {
    if (current[0].s.recorded.approved_by === current[1].s.recorded.approved_by) return out("approved", []);
    return out("partial", [{ code: "SET_PARTIAL", message: `the plan set is bound to the current content but by two approvers (${current.map(({ s }) => s.recorded.approved_by).join(", ")}) — an approval was interrupted; approve again to complete it` }]);
  }
  if (current.length === 1) {
    const other = states.find((x) => x !== current[0]) as (typeof states)[number];
    return out("partial", [{ code: "SET_PARTIAL", message: `${current[0].m.rel} is approved for the current plan set but ${other.m.rel} is not (${other.s.stale ? "stale" : other.s.state}) — an approval was interrupted; approve again with the same --fingerprint to complete it; until then nothing in the set is approved` }]);
  }
  return out("approval_stale", [{ code: "APPROVAL_FINGERPRINT_MISMATCH", message: `the plan set changed since it was approved (current ${c.fingerprint}) — its content, a bound field or its upstream Design` }]);
}

/* --------------------------------------------------------------- approve */

function refuse(code: string, message: string, extra: Record<string, unknown> = {}): Record<string, any> {
  return { ok: false, status: "invalid", code, error: message, changed: false, ...extra };
}

/** Repairable by an approval (the approval keys themselves), as opposed to content that is not the kind. */
/**
 * The planning documents a question gate reads for `c` (DEV-41 B2q): the kind's own members and every
 * upstream document, each as verified here — so a token is checked in exactly the bytes approved.
 */
function gateDocs(root: string, c: Content): GateDocs {
  const d: GateDocs = { plan: [] };
  let cur: ContentResult = c;
  for (let depth = 0; cur.ok && depth < 4; depth++) {
    for (const m of cur.members) {
      if (m.role === "feature-analysis") d.fa = m.buf;
      else if (m.role === "dd") d.dd = m.buf;
      else if (m.role === "dev-plan" || m.role === "task-breakdown") d.plan!.push(m.buf);
    }
    if (cur.upstream === null) break;
    cur = contentFingerprint(root, cur.upstream.kind, cur.upstream.path);
  }
  return d;
}

/** The question gate at the approval of `kind` (DEV-41 B2q), for the documents of `c`. */
export function approvalQuestionsGate(root: string, kind: FeatureApprovalKind, c: Content): GateResult {
  return questionsGate(root, c.feature, KIND_STAGE[kind], { approving: kind, docs: gateDocs(root, c) });
}

/* ------------------------------------------------- document consistency (B3a §8) */

export const CONSISTENCY_MARKER = /<!--\s*ono:consistency\b([^>]*?)-->/g;
/** B3a integrity correction B (2026-12-15): the marker is a full line naming the upstream (U) and the assessed downstream content (D). */
const MARKER_LINE_EXACT = /^<!-- ono:consistency (feature-analysis|dd) (sha256:[0-9a-f]{64}) (sha256:[0-9a-f]{64}) -->$/;
const MARKER_ANY = /<!--\s*ono:consistency\b/;
const ASSESSMENT_LABEL = /^\*\*Consistency assessment \((revised|unchanged)\):\*\*(.*)$/;
const ASSESSED_ALGORITHM = "work-approval/consistency-assessed/v1";

export interface Assessment {
  upstream_kind: string;
  upstream_fingerprint: string;
  /** D: the assessed-content fingerprint the marker records. */
  downstream_fingerprint: string;
  outcome: "revised" | "unchanged" | null;
  rationale: string;
  path: string;
  /** [from, to) body lines (LF form) of the block excluded from D: preceding blank, marker, ≤1 blank, the single label line. */
  span: [number, number];
}

const lfBodyLines = (buf: Buffer): string[] => {
  const split = splitDocument(buf);
  return canonicalLineEndings("error" in split ? buf : split.body).toString("utf-8").split("\n");
};

/** Every consistency marker in `buf`'s body (LF form), with its rationale and block span, and the malformed count. */
export function consistencyMarkers(buf: Buffer, path: string): { markers: Assessment[]; malformed: number } {
  const lines = lfBodyLines(buf);
  const blank = (k: number) => k >= 0 && k < lines.length && lines[k].trim() === "";
  const markers: Assessment[] = [];
  let malformed = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!MARKER_ANY.test(lines[i])) continue;
    const exact = MARKER_LINE_EXACT.exec(lines[i]);
    if (!exact) { malformed++; continue; }
    let j = i + 1;
    if (blank(j)) j++;
    const lab = j < lines.length ? ASSESSMENT_LABEL.exec(lines[j].trim()) : null;
    let outcome: Assessment["outcome"] = null;
    let rationale = "";
    let to = i + 1;
    if (lab) {
      outcome = lab[1] as Assessment["outcome"];
      to = j + 1;
      const parts = [lab[2]];
      for (const l of lines.slice(j + 1)) { if (l.trim() === "" || /^<!--/.test(l.trim())) break; parts.push(l); }
      rationale = parts.join(" ").replace(/\s+/g, " ").trim();
    }
    markers.push({ upstream_kind: exact[1], upstream_fingerprint: exact[2], downstream_fingerprint: exact[3], outcome, rationale, path, span: [blank(i - 1) ? i - 1 : i, to] });
  }
  return { markers, malformed };
}

/**
 * D — the assessed-content fingerprint (B3a integrity correction B): every member's approval payload
 * (LF body hash, LF leading hash, BOUND_FIELDS), except that the member carrying `holder` has exactly
 * that block's lines removed from its body. Rationale continuation lines stay in. Never includes itself.
 */
export function assessedFingerprint(kind: FeatureApprovalKind, members: Member[], holder: { path: string; span: [number, number] } | null): string {
  const out: Record<string, unknown> = {};
  for (const m of members) {
    const fields: Record<string, string | null> = {};
    for (const f of BOUND_FIELDS[m.role]) fields[f] = m.fm[f] ?? null;
    let lines = lfBodyLines(m.buf);
    if (holder !== null && holder.path === m.rel) lines = [...lines.slice(0, holder.span[0]), ...lines.slice(holder.span[1])];
    out[m.role] = { body: sha(Buffer.from(lines.join("\n"), "utf-8")), leading: sha(canonicalLineEndings(m.leading)), fields };
  }
  return fingerprintPayload({ algorithm: ASSESSED_ALGORITHM, kind, members: out });
}

/** The approval record a file carries: status approved, bound — from bytes. Null when none. */
function boundRecord(buf: Buffer | null, approvedStatus: string): { approved_fingerprint: string; approved_upstream: string | null; approved_by: string | null } | null {
  if (buf === null) return null;
  const split = splitDocument(buf);
  if ("error" in split) return null;
  const raw: Record<string, string> = {};
  for (const line of split.inner) {
    const mm = /^([A-Za-z_][A-Za-z0-9_-]*):(.*)$/.exec(line);
    if (mm) raw[mm[1]] = splitValueAndComment(mm[2]).value.trim().replace(/^["']|["']$/g, "");
  }
  if (raw.status !== approvedStatus || !raw.approved_fingerprint || !FP_HEX.test(raw.approved_fingerprint)) return null;
  return { approved_fingerprint: raw.approved_fingerprint, approved_upstream: recordedUpstream({ raw }), approved_by: raw.approved_by ?? null };
}

function headBytes(root: string, rel: string): Buffer | null {
  try {
    return execFileSync("git", ["-C", root, "show", `HEAD:${rel}`], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: DOC_MAX_BYTES + 1024 });
  } catch {
    return null;
  }
}

export interface ConsistencyCheck {
  required: boolean;
  ok: boolean;
  /** Why it is (not) required — initial · current · upstream-unchanged · upstream-changed · upstream-unknown */
  basis: string;
  upstream: { kind: string; path: string; fingerprint: string } | null;
  prior_upstream: string | null;
  reasons: Reason[];
  assessment: Assessment | null;
  /** The exact marker the document must carry for the current upstream (null when no upstream). */
  marker: string | null;
}

/**
 * Whether approving `c` needs a consistency assessment, and whether the documents carry it (B3a §8.3).
 * Read-only: one `git show` per member for the committed record. The caller holds the feature lock when approving.
 */
export function consistencyCheck(root: string, kind: FeatureApprovalKind, c: Content): ConsistencyCheck {
  if (!FEATURE_KINDS[kind].consistency) return { required: false, ok: true, basis: "not-applicable", upstream: c.upstream, prior_upstream: null, reasons: [], assessment: null, marker: null };
  if (c.upstream === null) return { required: false, ok: true, basis: "no-upstream", upstream: null, prior_upstream: null, reasons: [], assessment: null, marker: null };
  const up = c.upstream;
  const def = FEATURE_KINDS[kind];
  const found = c.members.map((m) => consistencyMarkers(m.buf, m.rel));
  const all = found.flatMap((f) => f.markers);
  const malformed = found.reduce((n, f) => n + f.malformed, 0);
  const current = all.filter((a) => a.upstream_kind === up.kind && a.upstream_fingerprint === up.fingerprint);
  // The marker to write: D over the content as it is, or with the one existing current block removed (replacement converges).
  const marker = `<!-- ono:consistency ${up.kind} ${up.fingerprint} ${assessedFingerprint(kind, c.members, current.length === 1 ? current[0] : null)} -->`;
  const none = (basis: string, prior: string | null = null): ConsistencyCheck => ({ required: false, ok: true, basis, upstream: up, prior_upstream: prior, reasons: [], assessment: null, marker });
  // 1. The prior content-bound approval: the working-tree record, else the committed one.
  let prior: ReturnType<typeof boundRecord> = null;
  let trusted = true;
  const heads: Array<Buffer | null> = [];
  for (const m of c.members) {
    const wt = boundRecord(m.buf, def.approvedStatus);
    const hb = headBytes(root, m.rel);
    heads.push(hb);
    const head = boundRecord(hb, def.approvedStatus);
    const rec = wt ?? head;
    if (rec === null) continue;
    // §8.2: the same approval committed with another upstream version — the working-tree value is not trusted.
    if (wt !== null && head !== null && wt.approved_fingerprint === head.approved_fingerprint && wt.approved_upstream !== head.approved_upstream) trusted = false;
    if (prior !== null && prior.approved_upstream !== rec.approved_upstream) trusted = false;
    prior = prior ?? rec;
  }
  if (prior === null) return none("initial");
  if (prior.approved_fingerprint === c.fingerprint) return none("current", prior.approved_upstream);
  // Integrity correction A: "upstream unchanged" waives the assessment only when proven — the committed (HEAD)
  // downstream content, bound to the recorded upstream, reproduces the record's approved_fingerprint.
  let unproven = false;
  if (trusted && prior.approved_upstream !== null && prior.approved_upstream === up.fingerprint) {
    if (provenAtHead(root, kind, c, heads, prior)) return none("upstream-unchanged", prior.approved_upstream);
    unproven = true;
  }
  const basis = !trusted || prior.approved_upstream === null || unproven ? "upstream-unknown" : "upstream-changed";
  const name = UPSTREAM_LABEL[kind];
  const why = basis === "upstream-unknown"
    ? `the ${name} version this was last approved against is not recorded reliably (${prior.approved_upstream === null ? "an approval from before approved_upstream existed" : unproven ? "the recorded version could not be proven against the committed approved content" : "the recorded value does not match the committed record"})`
    : `the ${name} changed since the last approval (${prior.approved_upstream} → ${up.fingerprint})`;
  const reasons: Reason[] = [];
  const shape = "<!-- ono:consistency <kind> sha256:<upstream> sha256:<assessed content> --> on its own line";
  if (malformed > 0) reasons.push({ code: "CONSISTENCY_MARKER_MALFORMED", message: `${malformed} malformed ono:consistency marker(s) — a marker is exactly ${shape}; use: ${marker}` });
  let match: Assessment | null = null;
  if (current.length === 0) {
    const other = all.find((a) => a.upstream_kind !== up.kind);
    if (other) reasons.push({ code: "CONSISTENCY_ASSESSMENT_MISMATCH", message: `a consistency marker names the ${other.upstream_kind}, but this document's upstream is the ${name} — it is not an assessment of this document's upstream` });
    else if (all.length) reasons.push({ code: "CONSISTENCY_ASSESSMENT_STALE", message: `${why}; the consistency assessment present is for another ${name} version — assess again against the current one: ${marker}` });
    else reasons.push({ code: "CONSISTENCY_ASSESSMENT_REQUIRED", message: `${why}; before it is approved again, assess it: revise or regenerate it, or record why no revision is needed — add ${marker} followed by "**Consistency assessment (revised|unchanged):** <rationale>"` });
  } else if (current.length > 1) {
    reasons.push({ code: "CONSISTENCY_ASSESSMENT_AMBIGUOUS", message: `${current.length} consistency markers name the current ${name} (${current.map((a) => a.path).join(", ")}) — keep exactly one assessment for it` });
  } else {
    match = current[0];
    if (match.outcome === null || match.rationale.split(/\s+/).filter(Boolean).length < 3) {
      reasons.push({ code: "CONSISTENCY_RATIONALE_MISSING", message: `${match.path}: the consistency marker for the current ${name} is not followed by "**Consistency assessment (revised|unchanged):** <rationale>" with a rationale of at least three words` });
    }
    if (match.downstream_fingerprint !== assessedFingerprint(kind, c.members, match)) {
      reasons.push({ code: "CONSISTENCY_ASSESSMENT_OUTDATED", message: `${match.path}: the content changed after this assessment was recorded — review the assessment against the current content, then replace its marker line with ${marker}` });
    }
  }
  return { required: true, ok: reasons.length === 0, basis, upstream: up, prior_upstream: prior.approved_upstream, reasons, assessment: match, marker };
}

/** Correction A: the committed (HEAD) bytes of every member, with the recorded upstream, reproduce the record's approved_fingerprint. Any gap → false. */
function provenAtHead(root: string, kind: FeatureApprovalKind, c: Content, heads: Array<Buffer | null>, prior: { approved_fingerprint: string; approved_upstream: string | null }): boolean {
  if (prior.approved_upstream === null || heads.some((h) => h === null)) return false;
  try {
    const overrides: Overrides = new Map(c.members.map((m, i) => [m.abs, heads[i] as Buffer]));
    const h = contentFingerprint(root, kind, c.members[c.members.length - 1].abs, overrides);
    return h.ok && fingerprintPayload({ ...h.payload, upstream: prior.approved_upstream }) === prior.approved_fingerprint;
  } catch {
    return false;
  }
}

/** The approval-question sentence for a required, recorded assessment (B3a §8.5): states it, and what the plugin checked. */
export function consistencySentence(kind: FeatureApprovalKind, cc: ConsistencyCheck, verb: "Approving" | "Reconfirming" = "Approving"): string {
  if (!cc.required || !cc.ok || cc.assessment === null) return "";
  const name = LABEL[kind].name, up = UPSTREAM_LABEL[kind];
  return ` The ${up} changed since the ${name} was last approved; the ${name} records its assessment against the current ${up} (${cc.assessment.outcome === "revised" ? "revised for the change" : "no revision needed"}): "${cc.assessment.rationale}". The plugin checked only that this assessment exists, names the current ${up} and was recorded against this exact ${name} content — whether it is right is your judgement; ${verb.toLowerCase()} covers the ${name} with it in.`;
}

const KEY_REASONS = new Set(["APPROVAL_INCOMPLETE", "APPROVER_INVALID", "APPROVAL_FINGERPRINT_MALFORMED", "APPROVAL_CYCLE_UNEXPECTED", "APPROVAL_UPSTREAM_MALFORMED", "APPROVAL_UPSTREAM_MISMATCH"]);

export interface ApproveOptions {
  by?: string;
  fingerprint?: string;
  /** The feature whose lock the caller holds; the document must still name exactly it. */
  feature?: string;
  /** B4b: the Major findings the approver acknowledges, one id each (feature-qa-handoff only). */
  ackMajors?: string[];
  /** Test seam: called before each document is replaced (role, absolute path). */
  beforeWrite?: (role: Role, abs: string) => void;
}

/**
 * Approves a feature kind for the content the human was shown (--fingerprint, from `verify`).
 * The caller holds the feature's lock. Refuses, writing nothing, when: the approver is not a plain
 * identity; the kind is unknown or not available yet; a document is not structurally its kind; a
 * document is not at the current doc_schema_version (migrate first); the fingerprint is missing,
 * malformed or not the current content's; the upstream is not approved (bound).
 */
export function approveFeature(root: string, kind: FeatureApprovalKind, path: string, options: ApproveOptions): Record<string, any> {
  const who = plainIdentityProblem(options.by);
  if (who !== null) return refuse(who.code, who.message);
  const by = options.by as string;
  const def = FEATURE_KINDS[kind];
  if (!def) return refuse("UNKNOWN_KIND", `no feature approval contract for kind "${kind}"`);
  if (!def.available) return refuse("KIND_NOT_AVAILABLE", `the ${kind} approval arrives with a later package; nothing was approved`);

  const now = verifyFeatureApproval(root, kind, path);
  if (now.status === "invalid" && !now.reasons.every((r: Reason) => KEY_REASONS.has(r.code))) {
    return refuse(now.reasons[0].code, `${now.reasons[0].message} — nothing was approved`, { reasons: now.reasons });
  }
  const c = contentFingerprint(root, kind, path) as Content;
  if (options.feature !== undefined && c.feature !== options.feature) {
    return refuse("FEATURE_CHANGED", `the document now names feature ${c.feature}, not ${options.feature} whose lock is held — nothing was approved; run it again`);
  }
  for (const m of c.members) {
    // The QA handoff is not a versioned planning kind (docs/planning-doc-contract.md) — no schema to be current at.
    if (!(m.role in CURRENT_SCHEMA_VERSION)) continue;
    const want = String(CURRENT_SCHEMA_VERSION[m.role as keyof typeof CURRENT_SCHEMA_VERSION]);
    if (m.fm.doc_schema_version !== want) {
      return refuse("SCHEMA_NOT_CURRENT", `${m.rel} is at doc_schema_version ${m.fm.doc_schema_version ?? "none"}, not the current ${want} — migrate it first (the planning-doc-migration skill); a bound approval exists only on a current-schema document; nothing was approved`, { path: m.rel, route: "planning-doc-migration" });
    }
  }
  if (options.fingerprint === undefined || options.fingerprint === "") {
    return refuse("FINGERPRINT_REQUIRED", "approval needs --fingerprint <approval_fingerprint>: the fingerprint `verify` reports for the content shown to the approver — so only that exact content can be approved; nothing was approved", { route: `work-approval.ts verify <path> --kind ${kind}`, approval_fingerprint: c.fingerprint });
  }
  if (!FP_HEX.test(options.fingerprint)) return refuse("FINGERPRINT_INVALID", `--fingerprint must be sha256:<64 hex>, not ${JSON.stringify(options.fingerprint)}`);
  if (options.fingerprint !== c.fingerprint) {
    return refuse("FINGERPRINT_MISMATCH", `the documents are not the content that was presented: their approval fingerprint is ${c.fingerprint}, not ${options.fingerprint} — present them again and ask again; nothing was approved`, { approval_fingerprint: c.fingerprint });
  }
  if (def.upstream !== null && c.upstream !== null) {
    const up = verifyFeatureApproval(root, c.upstream.kind, c.upstream.path);
    if (up.status !== "approved") {
      return refuse("UPSTREAM_NOT_APPROVED", `the upstream ${c.upstream.kind} ${c.upstream.path} is ${up.status}, not approved — ${up.status === "legacy_unbound" ? "reconfirm it" : "approve it"} first; nothing was approved`, { upstream: { kind: c.upstream.kind, path: c.upstream.path, status: up.status } });
    }
  }
  // 0.9.9 (dependency integrity): a Task Breakdown whose declared dependency graph is unreadable, names a
  // task with no row, or has a cycle is never approved — its tasks couldn't be ordered deterministically.
  if (kind === "feature-plan") {
    const tb = c.members.find((m) => m.role === "task-breakdown");
    const dp = tb ? breakdownDependencyProblems(tb.buf.toString("utf-8")) : [];
    if (dp.length) return refuse("TASK_DEPENDENCY_INVALID", `${tb!.rel}: the depends-on declarations are invalid — ${dp.join("; ")}. Use task ids, or a range such as T39–T50; nothing was approved`, { dependency_problems: dp });
    // 0.9.10 (D2): the Execution Blocks are part of what is approved — invalid blocks are never approved.
    const bp = tb ? breakdownBlockProblems(tb.buf.toString("utf-8")) : [];
    if (bp.length) return refuse("EXECUTION_BLOCKS_INVALID", `${tb!.rel}: the Execution Blocks are invalid — ${bp.join("; ")}; nothing was approved`, { block_problems: bp });
  }
  // B4b: the kind's own preconditions (the handoff: approved chain, fresh review, no Blocking finding,
  // every task complete, the Major acknowledgements, the QA sections), under the same lock.
  const pre = HOOKS[kind]?.preconditions?.(root, c, options) ?? [];
  if (pre.length) {
    return refuse(pre[0].code, `${pre.map((r) => r.message).join("; ")} — nothing was approved`, { reasons: pre });
  }
  // DEV-41 B2q: the open questions of this stage, under the same lock (a library call — no nested lock).
  const qg = approvalQuestionsGate(root, kind, c);
  if (!qg.ok) {
    return refuse(qg.reasons[0].code, `${qg.reasons.map((r) => r.message).join("; ")} — nothing was approved`, { questions_gate: { stage: qg.stage, file: qg.file, path: qg.path, reasons: qg.reasons, blocking: qg.blocking } });
  }

  // B3a §8.3: after a material upstream change, an assessment for the current upstream first.
  const cc = consistencyCheck(root, kind, c);
  if (!cc.ok) {
    return refuse(cc.reasons[0].code, `${cc.reasons.map((r) => r.message).join("; ")} — nothing was approved`, { consistency: cc });
  }

  const result = (changed: boolean, written: string[]) => ({
    ok: true,
    status: "approved" as FeatureApprovalStatus,
    kind,
    feature: c.feature,
    changed,
    approval_fingerprint: c.fingerprint,
    approved_by: by,
    written,
    previous: now.status === "approved" || now.status === "approval_stale" || now.status === "partial" ? now.status : null,
  });
  if (now.status === "approved" && c.members.every((m) => m.fm.approved_by === by)) return result(false, []);

  // The new bytes of each member, from exactly the bytes verified above.
  const targets: Array<{ m: Member; out: Buffer }> = [];
  for (const m of c.members) {
    const values: Record<string, string> = { status: def.approvedStatus, approved_by: by, approved_fingerprint: c.fingerprint };
    if ("approved_cycle" in m.raw) values.approved_cycle = "null";
    if (c.upstream !== null) values.approved_upstream = c.upstream.fingerprint;
    Object.assign(values, HOOKS[kind]?.approvalValues?.(c, options) ?? {});
    const rw = rewriteFrontmatterValues(m.buf, values, { insertAfter: "status" });
    if (!rw.ok) return refuse(rw.code, `${m.rel}: ${rw.message} — nothing was written`);
    targets.push({ m, out: rw.buf });
  }
  const overrides: Overrides = new Map(targets.map((t) => [t.m.abs, t.out]));
  const self = verifyFeatureApproval(root, kind, path, overrides);
  if (self.status !== "approved" || self.approval_fingerprint !== c.fingerprint) {
    return refuse("APPROVAL_SELF_CHECK", `the rewritten documents do not verify as approved (${self.status}) — nothing was written`);
  }

  // Write in member order (Dev Plan first). Undo only what this run wrote, and only if untouched since.
  const written: Array<{ m: Member; out: Buffer }> = [];
  for (const t of targets) {
    if (t.out.equals(t.m.buf)) continue;
    options.beforeWrite?.(t.m.role, t.m.abs);
    const w = writeAtomic(t.m.abs, t.out, { expect: t.m.buf });
    if (w.ok) {
      written.push(t);
      continue;
    }
    const rollback: Array<Record<string, unknown>> = [];
    for (const done of [...written].reverse()) {
      const r = writeAtomic(done.m.abs, done.m.buf, { expect: done.out });
      if (r.ok) rollback.push({ path: done.m.rel, outcome: "RESTORED" });
      else if (r.code === "CONTENT_CHANGED") rollback.push({ path: done.m.rel, outcome: "ROLLBACK_CONFLICT_PRESERVED", message: `${done.m.rel} was changed by someone else after this approval wrote it — that change is kept, not rolled back; the plan set does not verify as approved` });
      else rollback.push({ path: done.m.rel, outcome: "ROLLBACK_FAILED", message: r.message });
    }
    const conflict = rollback.some((r) => r.outcome !== "RESTORED");
    return refuse(conflict ? "ROLLBACK_CONFLICT_PRESERVED" : w.code, `${t.m.rel}: ${w.message}${written.length ? (conflict ? " — an earlier document of the set could not be restored (see rollback); nothing in the set verifies as approved" : " — the documents already written were restored") : ""}`, { failed: t.m.rel, rollback });
  }
  return result(written.length > 0, written.map((t) => t.m.rel));
}

/* ------------------------------------------------------- approval request (B2) */

/**
 * What a Feature Flow command shows the developer, and the one command it runs on their answer
 * (0.9.6, DEV-16 B2). Built here, from the verification, so every command asks the same question
 * for the same state and nobody composes an approval call by hand:
 *
 *   mode        approve (draft) · re-approve (stale, or approval keys not written by an approval) ·
 *               reconfirm (legacy_unbound) · complete (a partial plan set)
 *   question    the exact text to show, verbatim — it names the documents and the one answer that approves
 *   answer      "Approve, as <your name>" or "Reconfirm, as <your name>"; anything else is not approval
 *   command     the approval, written as ONE simple command with every path literal (absolute, `/`
 *               separators, double-quoted) — no shell variable, wrapper or substitution — so the
 *               Platform Guardian can read exactly which decision, by whom, on what (0.9.6 field QA
 *               finding A). The only part the command fills in is `<your name>`, from the answer.
 *               null (with `command_unavailable`) when a path holds a character that cannot be
 *               written that way safely; the approval is then not offered.
 *
 * DEV-41 seam: B2q adds the questions a stage depends on to this object (`questions`), from the
 * questions helper; nothing here computes them.
 * Returns null when the kind is approved, or when it cannot be approved as it is (structurally
 * invalid — the reasons say why; the route is to regenerate or repair the document, not to approve).
 */
export interface ApprovalRequest {
  kind: FeatureApprovalKind;
  feature: string;
  mode: "approve" | "re-approve" | "reconfirm" | "complete";
  approval_status: FeatureApprovalStatus;
  approval_fingerprint: string;
  documents: Array<{ role: Role; path: string; where: string }>;
  question: string;
  answer: string;
  command: string | null;
  command_unavailable?: string;
  /**
   * Documents below the current doc_schema_version. A bound approval exists only on a current-schema
   * document, so these are migrated first (the planning-doc-migration skill: frontmatter only, never
   * approval); `command` is then null, and the request is asked for again after the migration — its
   * fingerprint is the migrated content's.
   */
  migrate_first?: Array<{ path: string; kind: Role; doc_schema_version: string | null; current: number }>;
  /**
   * DEV-41 B2q (Q1 rule 4): the questions the approver must see — answered with an impact on this
   * kind, carrying a token in it, or accepted for this stage — with their answer or accepted
   * assumption, provenance and token state. Empty when the feature has none. Never in the fingerprint.
   */
  questions: QuestionView[];
  /** DEV-41 B2q: the question gate at this approval; `ok: false` means approve will refuse. */
  questions_gate: { ok: boolean; file: string; reasons: Array<{ code: string; message: string }> };
  /** B3a §8: whether this approval needs a consistency assessment, and whether the documents carry it; `ok: false` means approve will refuse. */
  consistency: ConsistencyCheck;
}

const LABEL: Record<string, { name: string; plural: boolean }> = {
  "feature-analysis": { name: "Feature Analysis", plural: false },
  dd: { name: "Detailed Design", plural: false },
  "feature-plan": { name: "Dev Plan and Task Breakdown", plural: true },
  "feature-qa-handoff": { name: "QA handoff", plural: false },
};
const UPSTREAM_LABEL: Record<string, string> = { dd: "Feature Analysis", "feature-plan": "Detailed Design", "feature-qa-handoff": "Dev Plan and Task Breakdown" };
/**
 * What the approval question says about open questions (DEV-41 B2q). Empty when the documents carry no
 * question, so the no-questions wording is unchanged. It names the answers incorporated into the
 * documents being approved — each marked there by its token — and says the approval covers the documents
 * with them in, nothing more. An accepted risk is stated as the separate decision it already is; an
 * answer not yet incorporated is stated as blocking. Approving never accepts a risk, clears a mandatory
 * question or decides another question: those are their own decisions (docs/feature-questions-contract.md).
 */
export function questionsSentence(label: { name: string; plural: boolean }, questions: QuestionView[], verb: "Approving" | "Reconfirming" = "Approving"): string {
  if (!questions.length) return "";
  const docs = `The ${label.name}`;
  const count = (n: number) => ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"][n] ?? String(n);
  const list = (items: string[]) => { const t = items.join("; "); return /[.!?]"$/.test(t) ? t : `${t}.`; };
  const answer = (q: QuestionView) => `${q.id} (answered by ${q.answered_by}, via ${q.via}): "${q.answer}"`;
  const inc = questions.filter((q) => q.status === "answered" && q.token_state === "present");
  const notInc = questions.filter((q) => q.status === "answered" && q.token_state !== "present");
  const acc = questions.filter((q) => q.status === "accepted");
  let s = "";
  if (inc.length) {
    s += ` ${docs} ${label.plural ? "incorporate" : "incorporates"} ${inc.length === 1 ? "the answer to one open question, marked in the document by its token" : `the answers to ${count(inc.length)} open questions, each marked in the document by its token`}: ${list(inc.map(answer))}`;
    s += ` ${verb} covers ${label.plural ? "these documents" : "this document"} with ${inc.length === 1 ? "that answer" : "those answers"} in ${label.plural ? "them" : "it"}; it does not accept a risk, clear a mandatory question or decide any other question.`;
  }
  if (notInc.length) s += ` ${docs} ${label.plural ? "do" : "does"} not yet carry the current answer to ${notInc.map((q) => `${q.id} (its token is ${q.token_state})`).join(", ")}, so ${label.plural ? "they" : "it"} cannot be approved until ${label.plural ? "they do" : "it does"}.`;
  if (acc.length) s += ` Separately, ${acc.map((q) => `${q.id} was not answered: ${q.accepted_by} accepted its risk as a decision of its own, proceeding on "${q.assumption}"`).join("; ")}. ${verb} does not change ${acc.length === 1 ? "that decision" : "those decisions"}.`;
  return s;
}

/** The approval helper, by its absolute path with `/` separators — a literal Guardian can read. */
export const WORK_APPROVAL_SCRIPT = resolve(import.meta.dirname ?? dirname(new URL(import.meta.url).pathname), "work-approval.ts").split(sep).join("/");
const UNSAFE_IN_COMMAND = /["$`\\\r\n%!]/;

export function approvalRequest(root: string, kind: FeatureApprovalKind, path: string, verified?: Record<string, any>): ApprovalRequest | null {
  const v = verified ?? verifyFeatureApproval(root, kind, path);
  if (v.status === "approved") return null;
  if (v.status === "invalid" && !(v.reasons ?? []).every((r: Reason) => KEY_REASONS.has(r.code))) return null;
  const c = contentFingerprint(root, kind, path);
  if (!c.ok) return null;
  const label = LABEL[kind];
  const it = label.plural ? "them" : "it";
  const stands = label.plural ? "both as they stand" : "it as it stands";
  const documents = c.members.map((m) => ({ role: m.role, path: m.rel, where: `${m.rel}:${fieldLine(m.buf, "status") ?? 1}` }));
  const paths = documents.map((d) => d.path).join(" and ");
  const others = `Any other reply — including "yes", "ok" or "continue" — leaves ${it} ${v.status === "legacy_unbound" ? "unconfirmed" : "unapproved"}.`;
  let mode: ApprovalRequest["mode"];
  let question: string;
  if (v.status === "legacy_unbound") {
    mode = "reconfirm";
    question = `The ${label.name} for "${c.feature}" (${paths}) ${label.plural ? "are" : "is"} marked approved, but that approval was given before content-bound approval (0.9.6) and records no content, so ${label.plural ? "they are" : "it is"} not treated as approved. Review ${it} and reconfirm ${stands}? To reconfirm, reply: Reconfirm, as <your name>. ${others} Content and task progress are kept as they are.`;
  } else if (v.status === "partial") {
    mode = "complete";
    const m = v.members as Record<string, { path: string; state: string }>;
    const done = Object.values(m).filter((x) => x.state === "bound").map((x) => x.path);
    const open = Object.values(m).filter((x) => x.state !== "bound").map((x) => x.path);
    question = done.length && open.length
      ? `The approval of the Dev Plan and Task Breakdown for "${c.feature}" was interrupted: ${done.join(" and ")} is approved, ${open.join(" and ")} is not. Complete it for both documents as they stand? To approve, reply: Approve, as <your name>. ${others}`
      : `The Dev Plan and Task Breakdown for "${c.feature}" (${paths}) carry approvals by two different people, so neither is approved. Approve both as they stand? To approve, reply: Approve, as <your name>. ${others}`;
  } else if (v.status === "approval_stale") {
    mode = "re-approve";
    const who = [...new Set(c.members.map((m) => m.fm.approved_by).filter(Boolean))].join(" and ");
    const what = UPSTREAM_LABEL[kind]
      ? label.plural ? `their content, a bound field or the ${UPSTREAM_LABEL[kind]} they were written from` : `its content, a bound field or the ${UPSTREAM_LABEL[kind]} it was written from`
      : "its content or a bound field";
    question = `The ${label.name} for "${c.feature}" changed since ${who || "it was"} approved ${it}: ${what} is no longer what was approved. Review the current version (${paths}). Do you approve ${stands} now? To approve, reply: Approve, as <your name>. ${others}`;
  } else if (v.status === "invalid") {
    mode = "re-approve";
    question = `The ${label.name} for "${c.feature}" (${paths}) carries approval fields that were not written by an approval (${(v.reasons as Reason[]).map((r) => r.code).join(", ")}), so ${label.plural ? "they are" : "it is"} not approved. Review ${it}. Do you approve ${stands}? To approve, reply: Approve, as <your name>. ${others}`;
  } else {
    mode = "approve";
    question = `The ${label.name} for "${c.feature}" ${label.plural ? "are" : "is"} ready for your review: ${paths}. Do you approve ${stands}? To approve, reply: Approve, as <your name>. ${others}`;
  }
  const qg = approvalQuestionsGate(root, kind, c);
  const cc = consistencyCheck(root, kind, c);
  // The questions and consistency sentences go before the reply instruction, so the stated answer stays last.
  // 0.9.10 (D2): a Task Breakdown's Execution Blocks are presented with it; the size signal is advisory.
  const tbMember = kind === "feature-plan" ? c.members.find((m) => m.role === "task-breakdown") : undefined;
  const tbText = tbMember ? tbMember.buf.toString("utf-8") : "";
  const blocks = tbMember ? parseExecutionBlocks(tbText).blocks : [];
  const blockWarnings = tbMember ? breakdownBlockWarnings(tbText) : [];
  const blockSentence = (blocks.length ? ` Its Execution Blocks — ${blocks.map((b) => `${b.id} (${b.tasks.join(", ")}; ${b.risk ?? "?"} risk)`).join(", ")} — are each implemented in one run and verified once, together; high-risk blocks are checked inside each task.` : "") + (blockWarnings.length ? ` Note: ${blockWarnings.map((w) => w.message).join(" ")}.` : "");
  const qs = questionsSentence(label, qg.questions, mode === "reconfirm" ? "Reconfirming" : "Approving") + consistencySentence(kind, cc, mode === "reconfirm" ? "Reconfirming" : "Approving") + (HOOKS[kind]?.questionSentence?.(root, c) ?? "") + blockSentence;
  if (qs) {
    const at = question.search(/ To (approve|reconfirm), reply: /);
    question = at < 0 ? question + qs : question.slice(0, at) + qs + question.slice(at);
  }
  const answer = mode === "reconfirm" ? "Reconfirm, as <your name>" : "Approve, as <your name>";
  const versioned = (r: Role): r is keyof typeof CURRENT_SCHEMA_VERSION & Role => r in CURRENT_SCHEMA_VERSION;
  const migrate = c.members.filter((m) => versioned(m.role) && m.fm.doc_schema_version !== String(CURRENT_SCHEMA_VERSION[m.role])).map((m) => ({ path: m.rel, kind: m.role, doc_schema_version: m.fm.doc_schema_version ?? null, current: CURRENT_SCHEMA_VERSION[m.role as keyof typeof CURRENT_SCHEMA_VERSION] }));
  const primary = c.members[c.members.length - 1].abs.split(sep).join("/");
  const unsafe = [WORK_APPROVAL_SCRIPT, primary].find((p) => UNSAFE_IN_COMMAND.test(p));
  const command = unsafe === undefined && migrate.length === 0 ? `node --no-warnings "${WORK_APPROVAL_SCRIPT}" approve "${primary}" --kind ${kind} --by "<your name>" --fingerprint ${c.fingerprint}${HOOKS[kind]?.commandArgs?.(c) ?? ""}` : null;
  return {
    kind,
    feature: c.feature,
    mode,
    approval_status: v.status,
    approval_fingerprint: c.fingerprint,
    documents,
    question,
    answer,
    command,
    ...(unsafe !== undefined ? { command_unavailable: `${unsafe} contains a character that cannot be written into a literal command safely — the approval is not offered; move the document or the plugin to a plain path` } : {}),
    ...(migrate.length ? { migrate_first: migrate } : {}),
    questions: qg.questions,
    questions_gate: { ok: qg.ok, file: qg.file, reasons: qg.reasons.map((r) => ({ code: r.code, message: r.message })) },
    consistency: cc,
    ...(blocks.length ? { execution_blocks: blocks.map((b) => ({ id: b.id, tasks: b.tasks, risk: b.risk })) } : {}),
    ...(blockWarnings.length ? { warnings: blockWarnings } : {}),
  };
}

/* --------------------------------------------------------------------- CLI */

/** The repository root for a document: --root, else the git top level of the document's directory. */
export function resolveRoot(path: string, rootFlag?: string): string | null {
  try {
    if (rootFlag) return realpathSync.native(rootFlag);
    const top = execFileSync("git", ["-C", dirname(resolve(path)), "rev-parse", "--show-toplevel"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    return top ? realpathSync.native(top) : null;
  } catch {
    return null;
  }
}

/** The CLI for the feature kinds — reached from work-approval.ts (--kind <feature kind>) or directly. Returns the JSON object to print. */
export function featureCli(args: string[]): Record<string, any> {
  const flag = (name: string): string | undefined => {
    const i = args.indexOf(`--${name}`);
    return i !== -1 ? args[i + 1] : undefined;
  };
  const [cmd, path] = args;
  const kind = (flag("kind") ?? "") as FeatureApprovalKind;
  const usage = "usage: work-approval.ts verify <path> --kind feature-analysis|dd|feature-plan|feature-qa-handoff [--root <dir>] | approve <path> --kind … --by <identity> --fingerprint <approval_fingerprint> [--ack-major <id>]... [--root <dir>]";
  const ackMajors = args.flatMap((a, i) => (a === "--ack-major" && args[i + 1] !== undefined ? [args[i + 1]] : []));
  if (cmd !== "verify" && cmd !== "approve" && cmd !== "consistency") return refuse("UNKNOWN_COMMAND", usage + " | consistency <path> --kind dd|feature-plan");
  if (!path || path.startsWith("--")) return refuse("MISSING_ARGUMENT", `${cmd} needs <path>`);
  if (!FEATURE_KIND_NAMES.has(kind)) return refuse("UNKNOWN_KIND", `no feature approval contract for kind "${kind}"`);
  const abs = resolve(path);
  try {
    if (!lstatSync(abs).isFile()) return { path, ...refuse("UNREADABLE", `not a regular file: ${path}`) };
  } catch {
    return { path, ...refuse("UNREADABLE", `file not found: ${path}`) };
  }
  const root = resolveRoot(abs, flag("root"));
  if (root === null) return { path, ...refuse("ROOT_UNRESOLVED", `${path} is not inside a Git repository and no --root was given — Feature Flow approval needs a Git repository`) };
  if (cmd === "verify") return { path, ...verifyFeatureApproval(root, kind, abs) };
  if (cmd === "consistency") {
    // B3a §8: read-only — whether an approval needs an assessment, and the exact marker to write.
    const c = contentFingerprint(root, kind, abs);
    if (!c.ok) return { path, ...refuse(c.reasons[0].code, c.reasons[0].message, { reasons: c.reasons }) };
    return { path, ok: true, kind, ...consistencyCheck(root, kind, c) };
  }
  // The feature named by the document decides the lock. It is re-checked under the lock.
  const pre = readOrNull(abs);
  const slug = pre === null ? null : (readFrontmatter(pre)?.feature ?? null);
  if (slug === null || !FEATURE_SLUG.test(slug)) {
    const v = verifyFeatureApproval(root, kind, abs);
    return { path, ...refuse(v.reasons?.[0]?.code ?? "FEATURE_INVALID", `${v.reasons?.[0]?.message ?? "the document names no feature"} — nothing was approved`) };
  }
  const r = withFeatureLock(root, slug, "work-approval approve", () => approveFeature(root, kind, abs, { by: flag("by"), fingerprint: flag("fingerprint"), feature: slug, ackMajors }));
  if ("outcome" in r && (r as any).ok === false) return { path, ...refuse(String((r as any).outcome), String((r as any).reason), { lock: r }) };
  return { path, ...(r as Record<string, any>) };
}

const invokedDirectly = typeof process !== "undefined" && process.argv[1] !== undefined && /feature-approval\.ts$/.test(realpathSync(process.argv[1]));
if (invokedDirectly) {
  // B4b: the QA handoff's hooks are registered by their own module; load it before any kind is handled.
  import("./feature-qa-handoff.ts").then(() => {
    writeStdout(JSON.stringify(featureCli(process.argv.slice(2)), null, 2) + "\n");
    process.exit(0);
  });
}
