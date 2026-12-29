/**
 * work-approval.ts
 *
 * Content-bound approval for work packages — Bug Development Flow, Step 3. A package is
 * approved for exactly the content a human approved. The approval fingerprint binds:
 *   - the planning-document body;
 *   - the text above the frontmatter;
 *   - the identity and evidence fields implementation trusts.
 * Any edit to them, or a new fix cycle, leaves the approval stale until a human approves
 * again. Approval validity never depends on a clock.
 *
 * 0.9.6 (DEV-16 B1): the Feature Flow kinds (feature-analysis, dd, feature-plan, feature-qa-handoff)
 * are defined in feature-approval.ts (docs/feature-approval-contract.md); this CLI hands `--kind
 * <feature kind>` to it. This module's library functions and the bug kind are unchanged.
 *
 * One bug kind, `bug-work-plan` (docs/bug-work-plan-contract.md, "Approval"). Every
 * kind-specific choice is held in PACKAGES, so another work package can be added there:
 *   - how to validate the package;
 *   - which frontmatter fields are bound;
 *   - which field names the current cycle;
 *   - the algorithm id.
 *
 *   verify   read-only. One of `draft` | `approved` | `approval_stale` | `invalid`, with
 *            the reasons. A stale plan is reported, never rewritten back to draft.
 *   approve  needs an explicit human identity (--by); the approver is never inferred. Needs
 *            the approval fingerprint of the content the human was shown (--fingerprint, from
 *            `verify`); any other content is refused (0.9.5, DEV-21/22). For a bug's plan it also
 *            refuses a closed bug, a reactivated bug without a new cycle, and — from fix cycle 2
 *            on — earlier cycles that differ from the approved content (approved-history
 *            integrity), and it keeps a content-addressed snapshot of what it approved.
 *            Writes exactly four frontmatter values: status, approved_by,
 *            approved_fingerprint, approved_cycle. It then asserts:
 *              - the body and the text above the frontmatter are byte-identical;
 *              - the result verifies as approved;
 *            and writes atomically, over exactly the bytes it checked. Same content and same
 *            approver is an idempotent no-op. The fingerprint algorithm is unchanged.
 *
 * Always exits 0 and prints one JSON object; callers branch on `status`.
 *
 *   node --no-warnings scripts/work-approval.ts verify  <path> [--kind bug-work-plan]
 *   node --no-warnings scripts/work-approval.ts approve <path> --by <identity> --fingerprint <approval_fingerprint> [--kind bug-work-plan]
 */

import { readFileSync, writeFileSync, renameSync, unlinkSync, existsSync, statSync, openSync, fsyncSync, closeSync, realpathSync, lstatSync } from "fs";
import { execFileSync } from "child_process";
import { createHash, randomBytes } from "crypto";
import { basename, dirname, join, relative, resolve, sep } from "path";
import { fingerprintBody, splitDocument } from "./migrate-planning-doc.ts";
import { fingerprintPayload, plainIdentityProblem, rewriteFrontmatterValues } from "./approval-core.ts";
import { validateBugWorkPlan } from "./bug-work-plan.ts";
import { sectionFingerprints } from "./task-resume.ts";
import { readDisposition } from "./bug-disposition.ts";
import { lifecycleStop } from "./bug-lifecycle.ts";
import { containedPath, writeOnce } from "./atomic-file.ts";
import { withBugLocks } from "./lifecycle-lock.ts";
import { canonicalLineEndings, lineEndingForms, matchesSomeLineEndingForm } from "./line-endings.ts";
import { writeStdout } from "./write-output.ts";
import { expectedUnresolved } from "./expected-result.ts";
import { premiseProblem } from "./plan-premises.ts";

const sha = (b: string | Buffer): string => `sha256:${createHash("sha256").update(b).digest("hex")}`;

// 0.9.6 (DEV-16 B1): moved unchanged to approval-core.ts, shared with feature-approval.ts (the only
// addition, rewriteFrontmatterValues' optional insertAfter, is never used by a bug caller);
// re-exported here so every existing caller is unchanged.
export { fingerprintPayload, plainIdentityProblem, rewriteFrontmatterValues };

/** The frontmatter values approval writes, in order. Nothing else is ever written. */
export const APPROVAL_FIELDS = ["status", "approved_by", "approved_fingerprint", "approved_cycle"] as const;

/** The bug-work-plan frontmatter fields an approval binds — what implementation trusts. */
export const APPROVAL_BOUND_FIELDS = [
  "bug_key",
  "qa_bug_id",
  "external_ref",
  "origin",
  "found_in_build",
  "platform",
  "device_type",
  "surfaces",
  "capability",
  "related_feature",
  "bug_evidence_fingerprint",
  "fix_cycle",
] as const;

interface PackageKind {
  /** Names the algorithm inside the fingerprint, so a future change can never collide with it. */
  algorithm: string;
  boundFields: readonly string[];
  /** Fields bound as sets: order-free, de-duplicated, sorted. */
  setFields: readonly string[];
  cycleField: string;
  validate(buf: Buffer): { ok: boolean; errors?: Array<{ code: string; message: string }>; frontmatter?: Record<string, any> };
}

const PACKAGES: Record<string, PackageKind> = {
  "bug-work-plan": {
    algorithm: "work-approval/bug-work-plan/v1",
    boundFields: APPROVAL_BOUND_FIELDS,
    setFields: ["surfaces"],
    cycleField: "fix_cycle",
    validate: validateBugWorkPlan,
  },
};

export type ApprovalStatus = "draft" | "approved" | "approval_stale" | "invalid";
type Reason = { code: string; message: string };

/* ----------------------------------------------------------- fingerprint */

/**
 * What an approval binds, for a structurally valid package; null otherwise:
 *   { algorithm, body: fingerprintBody, leading: sha256 of the bytes above the
 *     frontmatter block, fields: the bound fields' typed values }
 */
export function approvalPayload(buf: Buffer, kind = "bug-work-plan"): { algorithm: string; body: string; leading: string; fields: Record<string, unknown> } | null {
  const pkg = PACKAGES[kind];
  if (!pkg) return null;
  const split = splitDocument(buf);
  const v = pkg.validate(buf);
  if ("error" in split || !v.ok || !v.frontmatter) return null;
  const fields: Record<string, unknown> = {};
  for (const f of pkg.boundFields) {
    const x = v.frontmatter[f] ?? null;
    fields[f] = pkg.setFields.includes(f) && Array.isArray(x) ? [...new Set(x as string[])].sort() : x;
  }
  return { algorithm: pkg.algorithm, body: fingerprintBody(buf) as string, leading: sha(split.leading), fields };
}

export function approvalFingerprint(buf: Buffer, kind = "bug-work-plan"): string | null {
  const p = approvalPayload(buf, kind);
  return p === null ? null : fingerprintPayload(p);
}

/* ---------------------------------------------------------------- verify */

export function verifyApproval(buf: Buffer, kind = "bug-work-plan"): Record<string, any> {
  const pkg = PACKAGES[kind];
  if (!pkg) return { ok: false, status: "invalid", kind, reasons: [{ code: "UNKNOWN_KIND", message: `no approval contract for kind "${kind}" (known: ${Object.keys(PACKAGES).join(", ")})` }] };
  const v = pkg.validate(buf);
  const fm = v.frontmatter ?? {};
  const recorded = { status: fm.status ?? null, approved_by: fm.approved_by ?? null, approved_fingerprint: fm.approved_fingerprint ?? null, approved_cycle: fm.approved_cycle ?? null };
  const cycle = fm[pkg.cycleField] ?? null;
  if (!v.ok) {
    return {
      ok: false,
      status: "invalid",
      kind,
      reasons: [{ code: "PLAN_INVALID", message: `the ${kind} is not structurally valid, so it cannot be approved: ${(v.errors ?? []).map((e) => e.code).join(", ")}` }],
      errors: v.errors ?? [],
      approval_fingerprint: null,
      cycle,
      recorded,
    };
  }
  const fingerprint = approvalFingerprint(buf, kind) as string;
  const base = { kind, approval_fingerprint: fingerprint, cycle, recorded };
  if (recorded.status !== "approved") {
    return { ok: false, status: "draft", reasons: [{ code: "NOT_APPROVED", message: `status is ${recorded.status ?? "unset"} — a human approves with \`approve --by <identity>\`` }], ...base };
  }

  // A hand-written or partial approval: never valid, whatever the content.
  const incomplete: Reason[] = [];
  if (!recorded.approved_by) incomplete.push({ code: "APPROVER_MISSING", message: "status is approved but approved_by is empty" });
  if (!recorded.approved_fingerprint) incomplete.push({ code: "APPROVAL_FINGERPRINT_MISSING", message: "status is approved but approved_fingerprint is empty" });
  if (recorded.approved_cycle === null) incomplete.push({ code: "APPROVAL_CYCLE_MISSING", message: "status is approved but approved_cycle is empty" });
  if (incomplete.length) return { ok: false, status: "invalid", reasons: incomplete, ...base };

  // A complete approval for other content, or for another cycle: stale until approved again.
  // DEV-46 (verification-time compatibility; the fingerprint contract and its literals are unchanged):
  // an approval recorded when the plan had other line endings (Git's core.autocrlf on another
  // platform) still binds the same text — only the LF/CRLF forms of the current bytes are tried.
  const stale: Reason[] = [];
  const exact = recorded.approved_fingerprint === fingerprint;
  if (!exact && !matchesSomeLineEndingForm(recorded.approved_fingerprint, buf, (f) => approvalFingerprint(f, kind))) {
    stale.push({ code: "APPROVAL_FINGERPRINT_MISMATCH", message: `approved_fingerprint ${recorded.approved_fingerprint} does not match the current ${fingerprint} — the approved content, identity or cycle changed` });
  }
  if (recorded.approved_cycle !== cycle) {
    stale.push({ code: "APPROVAL_CYCLE_MISMATCH", message: `approved_cycle ${recorded.approved_cycle} is not the current ${pkg.cycleField} ${cycle} — each cycle needs its own approval` });
  }
  if (stale.length) return { ok: false, status: "approval_stale", reasons: stale, ...base };
  return exact ? { ok: true, status: "approved", reasons: [], ...base } : { ok: true, status: "approved", reasons: [], ...base, line_endings: "converted" };
}

/* --------------------------------------------------------------- approve */

function refuse(code: string, message: string, extra: Record<string, unknown> = {}): Record<string, any> {
  return { ok: false, status: "invalid", code, error: message, changed: false, ...extra };
}

/* ------------------------------------------------- approved-content snapshots */

/**
 * Content-addressed copies of approved Bug Work Plans (DEV-21 / DEV-22, approved-history
 * integrity): docs/bugs/<bug_key>/approvals/<approval fingerprint hex>.md holds the exact bytes of
 * the plan as approved. A fingerprint alone is not recoverable content; the snapshot is. It is
 * written before the plan itself is replaced, so an interrupted approval leaves at most an unused
 * snapshot — which is never used, because a snapshot is trusted only when its recomputed approval
 * fingerprint equals an approval actually recorded. Identical content is written once.
 *
 * Retention (minimum for lifecycle correctness): the plugin never deletes or prunes these files.
 * They are committed with the bug's other artifacts so a plan edited after approval stays
 * recoverable on another machine. Long-term storage, archival and pruning belong to DEV-32.
 */
const FP_HEX = /^sha256:([0-9a-f]{64})$/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The repository root and bug key of a plan at its canonical place (docs/bugs/<key>/bug-work-plan.md), or null. */
export function canonicalPlan(path: string): { root: string; key: string; rel: string } | null {
  let abs: string;
  try {
    abs = realpathSync(path);
  } catch {
    return null;
  }
  const dir = dirname(abs);
  const key = basename(dir);
  if (basename(abs) !== "bug-work-plan.md" || !KEY.test(key) || key.includes("..")) return null;
  if (basename(dirname(dir)) !== "bugs" || basename(dirname(dirname(dir))) !== "docs") return null;
  return { root: resolve(dir, "../../.."), key, rel: `docs/bugs/${key}/bug-work-plan.md` };
}

export const snapshotRel = (key: string, fingerprint: string): string | null => {
  const m = FP_HEX.exec(fingerprint);
  return m && KEY.test(key) && !key.includes("..") ? `docs/bugs/${key}/approvals/${m[1]}.md` : null;
};

/** A verified snapshot's bytes: path-contained, a regular file, and recomputing to `fingerprint`. Null otherwise. */
export function readApprovedSnapshot(root: string, key: string, fingerprint: string): Buffer | null {
  const rel = snapshotRel(key, fingerprint);
  if (rel === null) return null;
  const abs = join(root, rel);
  try {
    if (!lstatSync(abs).isFile()) return null;
    const realRoot = realpathSync(root);
    if (relative(realRoot, realpathSync(abs)).split(sep).join("/") !== rel) return null;
    const buf = readFileSync(abs);
    // DEV-46: a snapshot checked out with other line endings is still the approved text.
    return matchesSomeLineEndingForm(fingerprint, buf, (f) => approvalFingerprint(f)) ? buf : null;
  } catch {
    return null;
  }
}

/**
 * The exact content approved as `fingerprint`, from its snapshot or — for an approval older than
 * snapshots — from a commit (any ref) whose plan recomputes to that fingerprint. Never
 * reconstructed: a candidate is used only when its approval fingerprint verifies.
 */
export function recoverApproved(root: string, key: string, fingerprint: string): { source: "snapshot" | "git"; bytes: Buffer; path?: string; commit?: string } | null {
  const snap = readApprovedSnapshot(root, key, fingerprint);
  if (snap !== null) return { source: "snapshot", bytes: snap, path: snapshotRel(key, fingerprint) as string };
  const rel = `docs/bugs/${key}/bug-work-plan.md`;
  let commits: string[];
  try {
    commits = execFileSync("git", ["-C", root, "log", "--all", "--format=%H", "-n", "300", "--", rel], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 24 }).toString().trim().split("\n").filter(Boolean);
  } catch {
    return null;
  }
  for (const c of commits) {
    try {
      const bytes = execFileSync("git", ["-C", root, "show", `${c}:${rel}`], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 26 });
      // DEV-46: Git stores LF; an approval made on a CRLF checkout matches the same text's CRLF form.
      if (matchesSomeLineEndingForm(fingerprint, bytes, (f) => approvalFingerprint(f))) return { source: "git", bytes, commit: c };
    } catch {
      /* the path is not in that commit */
    }
  }
  return null;
}

/** Writes the snapshot of approved bytes (no-op when an identical-content snapshot exists). */
export function ensureSnapshot(root: string, key: string, approvedBytes: Buffer): { ok: true; path: string; written: boolean } | { ok: false; code: string; message: string } {
  const fp = approvalFingerprint(approvedBytes);
  const rel = fp === null ? null : snapshotRel(key, fp);
  if (fp === null || rel === null) return { ok: false, code: "SNAPSHOT_INVALID", message: "the content has no approval fingerprint" };
  if (readApprovedSnapshot(root, key, fp) !== null) return { ok: true, path: rel, written: false };
  const abs = containedPath(root, rel);
  if (abs === null) return { ok: false, code: "SNAPSHOT_UNSAFE", message: `${rel} does not resolve to its place inside the repository (a symlink?) — nothing was written` };
  if (existsSync(abs)) return { ok: false, code: "SNAPSHOT_CONFLICT", message: `${rel} exists but does not verify as the approved content — it is kept, never overwritten` };
  const w = writeOnce(abs, approvedBytes);
  return w.ok ? { ok: true, path: rel, written: w.written } : { ok: false, code: w.code, message: w.message };
}

/** The anchors frozen once cycle `n` is current: cycle 1's tasks and every earlier `### Cycle k`. */
export function protectedAnchors(n: number): string[] {
  return ["tasks", ...Array.from({ length: Math.max(0, n - 2) }, (_, i) => `cycle-${i + 2}`)];
}

/** Which protected anchors differ between two plan bodies. */
export function historyMoved(beforeBuf: Buffer, afterBuf: Buffer, n: number): string[] {
  // DEV-46: two texts compared now; LF/CRLF alone is not a change of history (nothing else is ignored).
  const body = (b: Buffer) => ((splitDocument(canonicalLineEndings(b)) as any).body as Buffer).toString("utf-8");
  const a = sectionFingerprints(body(beforeBuf)), b = sectionFingerprints(body(afterBuf));
  return protectedAnchors(n).filter((k) => a[k] !== b[k]);
}

/**
 * Approved-history integrity at approval: from fix cycle 2 on, the earlier cycles must be exactly
 * what was approved before. The reference is the content of the approval being replaced (its
 * snapshot or a verified commit). When that content cannot be recovered, only an explicit,
 * recorded `history-unverified` decision bound to this exact body lets the approval proceed — it
 * discloses the limitation and never claims the earlier history was approved.
 */
export function historyCheck(root: string, key: string, buf: Buffer, recordedFp: string | null, cycle: number): { ok: true; basis: string } | { ok: false; code: string; message: string; moved?: string[] } {
  if (cycle < 2) return { ok: true, basis: "cycle 1 has no earlier history" };
  if (recordedFp !== null) {
    const got = recoverApproved(root, key, recordedFp);
    if (got !== null) {
      const moved = historyMoved(got.bytes, buf, cycle);
      if (moved.length) return { ok: false, code: "HISTORY_CHANGED", message: `approving would make changed history look approved: ${moved.join(", ")} differ from the approved content (${got.source}) — earlier cycles are immutable; restore them or plan the change as a new cycle`, moved };
      return { ok: true, basis: `the approved content of ${recordedFp} (${got.source})` };
    }
  }
  // An explicitly recorded unverified-history decision binds the history as it was accepted: the
  // protected sections must still be exactly those (a later cycle may be added and filled on top).
  const d = readDisposition(root, key, buf);
  const accepted = d.status === "valid" ? [...d.events].reverse().find((e) => e.type === "history-unverified" && (e.state as any).recorded_approval === recordedFp) : undefined;
  if (accepted !== undefined) {
    const then = (accepted.params.anchors ?? {}) as Record<string, string>;
    // DEV-46: the anchors were recorded from the plan as it was then; the decision still holds for the
    // same text in another line-ending form — one form must match every anchor, nothing else is ignored.
    const movedIn = (form: Buffer) => {
      const now = sectionFingerprints((((splitDocument(form) as any).body ?? Buffer.alloc(0)) as Buffer).toString("utf-8"));
      return protectedAnchors(cycle).filter((k) => k in then && then[k] !== now[k]);
    };
    const moved = lineEndingForms(buf).map(movedIn).reduce((best, m) => (m.length < best.length ? m : best));
    if (moved.length) return { ok: false, code: "HISTORY_CHANGED", message: `the history accepted as unverified changed since (${moved.join(", ")}) — nothing was written`, moved };
    if (matchesSomeLineEndingForm(accepted.params.body_fingerprint, buf, fingerprintBody) || protectedAnchors(cycle).some((k) => k in then)) return { ok: true, basis: "a recorded history-unverified decision; the earlier cycles are unchanged since it" };
  }
  return {
    ok: false,
    code: "HISTORY_UNVERIFIABLE",
    message: `the earlier cycles of this plan cannot be verified against approved content (${recordedFp ?? "no recorded approval"} has no snapshot and no matching commit) — record the limitation explicitly with bug-transition.ts accept-unverified-history, or restore the approved content; nothing was written`,
  };
}

/* --------------------------------------------------------------- approve */

/**
 * Approves the package. `fingerprint` is REQUIRED: the approval fingerprint of the content the
 * human was shown (from `verify`). If the document's content, identity or cycle differs in any way,
 * nothing is approved (FINGERPRINT_MISMATCH) — a helper can never approve content other than the
 * content presented. An invocation without it (an older caller) fails with FINGERPRINT_REQUIRED.
 */
export function approveWorkPackage(path: string, options: { by?: string; kind?: string; fingerprint?: string }): Record<string, any> {
  const kind = options.kind ?? "bug-work-plan";
  const by = options.by;
  const who = plainIdentityProblem(by);
  if (who !== null) return refuse(who.code, who.message);
  if (!PACKAGES[kind]) return refuse("UNKNOWN_KIND", `no approval contract for kind "${kind}"`);
  if (!existsSync(path) || !statSync(path).isFile()) return refuse("UNREADABLE", `file not found: ${path}`);
  const buf = readFileSync(path);

  const now = verifyApproval(buf, kind);
  if (now.status === "invalid" && now.reasons.some((r: Reason) => r.code === "PLAN_INVALID")) {
    return refuse("PLAN_INVALID", now.reasons[0].message, { errors: now.errors });
  }
  if (options.fingerprint === undefined || options.fingerprint === "") {
    return refuse("FINGERPRINT_REQUIRED", "approval needs --fingerprint <approval_fingerprint>: the fingerprint `verify` reports for the content shown to the approver — so only that exact content can be approved. Run verify, present the plan, ask, then approve with its fingerprint; nothing was approved", { route: "work-approval.ts verify <path>", approval_fingerprint: now.approval_fingerprint ?? null });
  }
  if (!FP_HEX.test(options.fingerprint)) return refuse("FINGERPRINT_INVALID", `--fingerprint must be sha256:<64 hex>, not ${JSON.stringify(options.fingerprint)}`);
  const fingerprint = now.approval_fingerprint as string;
  if (fingerprint !== options.fingerprint) {
    return refuse("FINGERPRINT_MISMATCH", `the document is not the content that was presented: its approval fingerprint is ${fingerprint}, not ${options.fingerprint} — present the current plan again and ask again; nothing was approved`, { approval_fingerprint: fingerprint });
  }
  const cycle = now.cycle as number;

  // A plan at its canonical place is a bug's plan: its lifecycle and history apply.
  const where = kind === "bug-work-plan" ? canonicalPlan(path) : null;
  if (where !== null) {
    const stop = lifecycleStop(where.root, where.key, { planBuf: buf, fixCycle: cycle });
    if (stop !== null) return refuse(stop.outcome, stop.reason, { route: stop.route ?? null });
    const h = historyCheck(where.root, where.key, buf, now.recorded.approved_fingerprint ?? null, cycle);
    if (!h.ok) return refuse(h.code, h.message, h.moved ? { moved: h.moved } : {});
    // 0.9.9 (FR-A4): a bug whose expected behaviour is unknown or ambiguous is never approved.
    // A plan becoming approved (new or changed) needs verified provenance; re-approving the approved content doesn't.
    const open = expectedUnresolved(where.root, where.key, canonicalLineEndings((splitDocument(buf) as any).body as Buffer).toString("utf-8"), undefined, { newApproval: now.status !== "approved" });
    if (open !== null) return refuse(open.code, `${open.message} — nothing was approved`, { route: "/analyze-bug <bug-ref>" });
    // 0.9.9 (C4): never approve a plan whose repository premises are gone.
    if (now.status !== "approved") {
      // A premise that changed refuses; one not recorded for this version of the plan is recorded by `check`,
      // which the command always runs before approval. (Deleting the record itself is tampering with a helper
      // record — a stated limitation, like any local record a process could rewrite.)
      const pp = premiseProblem(where.root, where.key, buf.toString("utf-8"));
      if (pp !== null && pp.code === "PLAN_PREMISE_CHANGED") return refuse(pp.code, `${pp.message} — nothing was approved`, { route: "/analyze-bug <bug-ref>", ...(pp.changed ? { changed: pp.changed } : {}) });
    }
  }

  const body = (splitDocument(buf) as any).body as Buffer;
  const bodySha = createHash("sha256").update(body).digest("hex");
  const result = (changed: boolean, previous: Record<string, unknown> | null, snapshot: Record<string, unknown> | null) => ({
    ok: true,
    status: "approved" as ApprovalStatus,
    kind,
    changed,
    approval_fingerprint: fingerprint,
    approved_by: by,
    approved_cycle: cycle,
    previous,
    snapshot,
    body_sha256: { before: bodySha, after: bodySha },
  });

  // Idempotent: the same approver already approved exactly this content and cycle.
  if (now.status === "approved" && now.recorded.approved_by === by) {
    const s = where === null ? null : ensureSnapshot(where.root, where.key, buf);
    if (s !== null && !s.ok) return refuse(s.code, s.message);
    return result(false, null, s === null ? null : { path: (s as any).path, written: (s as any).written });
  }

  const values: Record<string, string> = { status: "approved", approved_by: by as string, approved_fingerprint: fingerprint, approved_cycle: String(cycle) };
  const rewritten = rewriteFrontmatterValues(buf, values);
  if (!rewritten.ok) return refuse(rewritten.code, `${rewritten.message} — nothing was written`);
  const out = rewritten.buf;
  if (verifyApproval(out, kind).status !== "approved") return refuse("APPROVAL_SELF_CHECK", "the rewritten document does not verify as approved — nothing was written");

  // The snapshot first: an interruption leaves an unused snapshot, never an unrecoverable approval.
  let snapshot: Record<string, unknown> | null = null;
  if (where !== null) {
    const s = ensureSnapshot(where.root, where.key, out);
    if (!s.ok) return refuse(s.code, `${s.message} — nothing was approved`);
    snapshot = { path: s.path, written: s.written };
  }

  // Atomic and durable, as in the migration framework: temp sibling, fsync, rename — and only over
  // exactly the bytes that were checked (another writer's change is kept, never overwritten).
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.work-approval.tmp`);
  try {
    writeFileSync(tmp, out);
    const fd = openSync(tmp, "r+");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (!readFileSync(path).equals(buf)) {
      unlinkSync(tmp);
      return refuse("CONTENT_CHANGED", `${path} changed while it was being approved — nothing was approved; present it again`);
    }
    renameSync(tmp, path);
  } catch (err) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      /* best effort */
    }
    return refuse("WRITE_FAILED", `could not write ${path}: ${(err as Error).message} — nothing was written`);
  }
  return result(true, now.recorded.status === "approved" ? now.recorded : null, snapshot);
}

/* --------------------------------------------------------------------- CLI */

/** The feature kinds the CLI hands to feature-approval.ts (a test pins this equal to its FEATURE_KIND_NAMES). */
export const FEATURE_KINDS_CLI: ReadonlySet<string> = new Set(["feature-analysis", "dd", "feature-plan", "feature-qa-handoff"]);

function main(): void {
  const args = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const i = args.indexOf(`--${name}`);
    return i !== -1 ? args[i + 1] : undefined;
  };
  const print = (o: unknown): never => {
    writeStdout(JSON.stringify(o, null, 2) + "\n");
    process.exit(0);
  };
  const [cmd, path] = args;
  const kind = flag("kind") ?? "bug-work-plan";
  // 0.9.6 (DEV-16 B1): the feature kinds live in feature-approval.ts (no bug module on their path);
  // loaded only for them, so the bug path is unchanged.
  // 0.9.7 R2: the Feature Flow's one planning decision (feature-planning.ts approvePlanningSet).
  if (kind === "feature-planning") {
    if (cmd !== "approve" || !path || path.startsWith("--")) print(refuse("UNKNOWN_COMMAND", "usage: work-approval.ts approve <task breakdown> --kind feature-planning --by <identity> --fingerprint <plan set fingerprint> [--root <dir>]"));
    import("./feature-planning.ts").then((m) => print(m.approvePlanningSet(path, { by: flag("by"), fingerprint: flag("fingerprint"), root: flag("root") })));
    return;
  }
  if (FEATURE_KINDS_CLI.has(kind)) {
    // B4b: through feature-qa-handoff.ts, which registers the QA handoff kind's evidence and preconditions.
    import("./feature-qa-handoff.ts").then((m) => print(m.featureCli(args)));
    return;
  }
  if (cmd !== "verify" && cmd !== "approve") print(refuse("UNKNOWN_COMMAND", "usage: work-approval.ts verify <path> | approve <path> --by <identity> --fingerprint <approval_fingerprint> [--kind bug-work-plan]"));
  if (!path || path.startsWith("--")) print(refuse("MISSING_ARGUMENT", `${cmd} needs <path>`));
  if (cmd === "approve") {
    const run = () => approveWorkPackage(path, { by: flag("by"), kind, fingerprint: flag("fingerprint") });
    // A bug's plan is approved under its lifecycle lock, so an approval never interleaves with a
    // close, a replan or a task start on the same bug.
    const where = kind === "bug-work-plan" && existsSync(path) ? canonicalPlan(path) : null;
    if (where === null) print({ path, ...run() });
    const r = withBugLocks((where as { root: string }).root, [(where as { key: string }).key], "work-approval approve", run);
    print({ path, ...(("ok" in r && r.ok === false && "outcome" in r) ? refuse(String((r as any).outcome), String((r as any).reason), { lock: r }) : r) });
  }
  if (!existsSync(path) || !statSync(path).isFile()) print(refuse("UNREADABLE", `file not found: ${path}`));
  print({ path, ...verifyApproval(readFileSync(path), kind) });
}

const invokedDirectly = typeof process !== "undefined" && process.argv[1] !== undefined && /work-approval\.ts$/.test(realpathSync(process.argv[1]));
if (invokedDirectly) main();
