/**
 * bug-transition.ts
 *
 * Human-authorised Bug Flow lifecycle transitions (DEV-21 / DEV-22). Every transition is two
 * calls:
 *
 *   preview  read-only, needs no authorisation. Computes the transition's material state — the
 *            bug's lifecycle record, plan bytes and approval, task state, cycle approval,
 *            verification, review, QA handoff, evidence snapshot, and the transition's own inputs
 *            (target bug, files, code blobs) — and the consequences, and returns them with a
 *            `token`: sha256 over all of it. The command shows exactly this to the human.
 *   apply    state-changing. Needs `--expect <token>` (what the human was shown), `--by <identity>`
 *            (the name the human gave; never inferred) and `--reason <text>` (the human's own
 *            words). Under the lock of every bug it involves, it recomputes the token; any change
 *            since the preview is STATE_CHANGED and nothing is written — a new preview and a new
 *            decision are needed, never an automatic retry. Applying the same token again after it
 *            completed is a no-op that finishes any interrupted follow-up step.
 *
 * Transitions:
 *
 *   replan                     a developer-initiated fix cycle (DEV-21): appends `### Cycle n+1`
 *                              with the developer labels to the same plan (analyze-bug.ts
 *                              appendCycle). Triggers: verification | drift | decision |
 *                              reactivation | history-unverified. Commit point: the plan write.
 *   close                      cancel (no task state) or abandon (task state exists) — the kind is
 *                              derived, never asserted. Commit point: the disposition event; then
 *                              the cycle approval is revoked and the plan's lifecycle marker set.
 *   supersede                  close as superseded by another active bug (--to bug:<key>).
 *   reactivate                 a cancelled or abandoned bug continues. If its plan was ever
 *                              approved, every gate then requires a NEW fix cycle (replan
 *                              --trigger reactivation) and a fresh approval.
 *   transfer                   hand a closed bug's remaining files (--files) to an active bug
 *                              (--to) whose approved current cycle states the incorporated work.
 *   attest                     the narrow shared-file attestation (--file, --boundary index|head).
 *   restore-approved           restore a plan's verified approved content over unapproved edits,
 *                              preserving the edits under docs/bugs/<key>/unapproved/.
 *   accept-unverified-history  record that the approved content cannot be recovered.
 *
 * The token binds the decision to the exact state; `by` is only a plain identity; neither proves
 * that a human, rather than a tool, made the decision — that rests on the command instructions
 * and on the Guardian (docs/guardian-integration.md). Nothing here reverts code, stages or
 * unstages files, deletes artifacts or synchronises with a central branch.
 *
 * Always exits 0 and prints one JSON object.
 *
 *   node --no-warnings scripts/bug-transition.ts preview <transition> bug:<bug_key> --root <TARGET_ROOT> [params]
 *   node --no-warnings scripts/bug-transition.ts apply   <transition> bug:<bug_key> --root <TARGET_ROOT> [params] --expect <token> --by <identity> --reason <text>
 *
 *   params: --trigger <t> (replan) · --to bug:<key> (supersede, transfer) · --files <a,b> (transfer)
 *           · --file <path> --boundary index|head [--active bug:<key>] (attest)
 *           · --qa-repo <path> | --report <file> | --origin <o> | --external <key> (replan with new evidence)
 */

import { execFileSync } from "child_process";
import { existsSync, readFileSync, realpathSync } from "fs";
import { join } from "path";
import { createHash } from "crypto";
import { canonical } from "./qa-release-gate.ts";
import { readDisposition, withEvent, withPlanMarker, type Disposition, type DispositionFile } from "./bug-disposition.ts";
import { lifecycleStop } from "./bug-lifecycle.ts";
import { validateBugWorkPlan, bugWorkPlanPath, DEVELOPER_CYCLE_LABEL } from "./bug-work-plan.ts";
import { plainIdentityProblem, recoverApproved, verifyApproval } from "./work-approval.ts";
import { appendCycle, startBug, type BugRequest } from "./analyze-bug.ts";
import { revokeCycle } from "./edit-approval.ts";
import { activeScopes, boundaryView, claimSet, classifyClosedBug, diffFingerprint } from "./bug-claims.ts";
import { containedPath, readOrNull, writeAtomic, writeOnce } from "./atomic-file.ts";
import { foldKey, withBugLocks } from "./lifecycle-lock.ts";
import { fingerprintBody, splitDocument } from "./migrate-planning-doc.ts";
import { sectionFingerprints } from "./task-resume.ts";
import { writeStdout } from "./write-output.ts";

export const TRANSITIONS = ["replan", "close", "supersede", "reactivate", "transfer", "attest", "restore-approved", "accept-unverified-history"] as const;
export type Transition = (typeof TRANSITIONS)[number];
const TRIGGERS = ["verification", "drift", "decision", "reactivation", "history-unverified"] as const;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const sha = (b: string | Buffer) => `sha256:${createHash("sha256").update(b).digest("hex")}`;
const fileSha = (abs: string) => {
  const b = readOrNull(abs);
  return b === null ? null : sha(b);
};

export interface TransitionRequest {
  root: string;
  work: string;
  transition: string;
  trigger?: string;
  to?: string;
  files?: string[];
  file?: string;
  boundary?: string;
  active?: string;
  qaRepo?: string;
  report?: string;
  origin?: string;
  external?: string;
}

type Stop = { ok: false; outcome: string; reason: string; [k: string]: unknown };
type Material = {
  ok: true;
  key: string;
  locks: string[];
  state: Record<string, unknown>;
  consequences: string[];
  show: Record<string, unknown>;
  apply: (ctx: ApplyCtx) => Record<string, any>;
  /** For a duplicate apply: the transition already completed with this token — finish follow-ups. */
  already?: (token: string) => Record<string, any> | null;
};
type ApplyCtx = { token: string; by: string; reason: string };

const stop = (outcome: string, reason: string, extra: Record<string, unknown> = {}): Stop => ({ ok: false, outcome, reason, ...extra });

/* ------------------------------------------------------------ shared state */

function bugPaths(key: string) {
  return {
    plan: `docs/bugs/${key}/bug-work-plan.md`,
    disposition: `docs/bugs/${key}/bug-disposition.json`,
    snapshot: `docs/bugs/${key}/bug-report.json`,
    store: `docs/tasks/bugs/${key}.task-state.json`,
    cycleApproval: `docs/tasks/bugs/${key}.cycle-approval.json`,
    handoff: `docs/qa/bug-${key}-qa-handoff.md`,
  };
}

/** The bug's material state common to every transition. */
function common(root: string, key: string, d: Disposition): Record<string, unknown> {
  const p = bugPaths(key);
  const planBuf = readOrNull(join(root, p.plan));
  const v = planBuf === null ? null : validateBugWorkPlan(planBuf);
  const ap = planBuf === null ? null : verifyApproval(planBuf);
  const cycle = v?.frontmatter?.fix_cycle ?? null;
  return {
    disposition: { status: d.status, state: d.state, head: d.head },
    plan: planBuf === null ? null : { sha256: sha(planBuf), valid: v?.ok === true, fix_cycle: cycle, approval: ap?.status ?? null, approved_fingerprint: v?.frontmatter?.approved_fingerprint ?? null, approved_cycle: v?.frontmatter?.approved_cycle ?? null },
    task_state: fileSha(join(root, p.store)),
    cycle_approval: fileSha(join(root, p.cycleApproval)),
    verification: cycle === null ? null : fileSha(join(root, `docs/bugs/${key}/verification-c${cycle}.md`)),
    review: cycle === null ? null : fileSha(join(root, `docs/bugs/${key}/review-c${cycle}.md`)),
    handoff: fileSha(join(root, p.handoff)),
    snapshot: fileSha(join(root, p.snapshot)),
  };
}

function rawTasks(root: string, key: string): Record<string, any> | null | "unreadable" {
  const b = readOrNull(join(root, bugPaths(key).store));
  if (b === null) return null;
  try {
    const j = JSON.parse(b.toString("utf-8"));
    return j && typeof j.tasks === "object" && j.tasks !== null ? j.tasks : "unreadable";
  } catch {
    return "unreadable";
  }
}

/** Appends one event to the bug's record, over exactly the bytes read (compare-before-write). */
function appendEvent(root: string, key: string, d: Disposition, e: Parameters<typeof withEvent>[2]): { ok: true; event: any; file: DispositionFile } | Stop {
  if (d.status !== "valid" && d.status !== "none") return stop("BUG_DISPOSITION_INVALID", "the lifecycle record cannot be extended");
  const current = d.status === "valid" ? (JSON.parse((d.bytes as Buffer).toString("utf-8")) as DispositionFile) : null;
  const next = withEvent(key, current, e);
  if (!next.ok) return stop("TRANSITION_INVALID", next.reason);
  const target = containedPath(root, bugPaths(key).disposition);
  if (target === null) return stop("RECORD_UNSAFE", `${bugPaths(key).disposition} does not resolve to its place inside the repository (a symlink?) — nothing was written`);
  const w = writeAtomic(target, next.bytes, { expect: d.status === "valid" ? (d.bytes as Buffer) : null });
  if (!w.ok) return stop(w.code === "CONTENT_CHANGED" ? "STATE_CHANGED" : "WRITE_FAILED", w.message);
  return { ok: true, event: next.event, file: next.file };
}

/** Follow-ups after the first event: the plan's lifecycle marker (so a lost record is detectable). */
function ensureMarker(root: string, key: string, firstFp: string): string | null {
  const abs = join(root, bugPaths(key).plan);
  const buf = readOrNull(abs);
  if (buf === null) return "the plan is missing — no marker written";
  const m = withPlanMarker(buf, firstFp);
  if (!m.ok) return `the plan's lifecycle marker could not be written: ${m.reason}`;
  if (m.buf.equals(buf)) return null;
  const w = writeAtomic(abs, m.buf, { expect: buf });
  return w.ok ? null : w.message;
}

function closeFollowUps(root: string, key: string, file: DispositionFile): Record<string, unknown> {
  const revoke = revokeCycle({ root, work: `bug:${key}` });
  const marker = ensureMarker(root, key, file.events[0].fp);
  return { cycle_approval: revoke.outcome ?? revoke.code ?? null, plan_marker: marker === null ? "set" : marker };
}

function lastEventWith(d: Disposition, token: string) {
  return d.status === "valid" ? [...d.events].reverse().find((e) => e.token === token) ?? null : null;
}

/* ------------------------------------------------------------- transitions */

function material(req: TransitionRequest): Material | Stop {
  const m = /^bug:(.+)$/.exec(req.work ?? "");
  if (!m || !KEY.test(m[1]) || m[1].includes("..")) return stop("BUG_WORK_ID_INVALID", `"${req.work}" is not bug work — bug:<bug_key>`);
  if (!req.root || !existsSync(req.root)) return stop("BUG_ROOT_INVALID", `repository root ${req.root ?? ""} does not exist`);
  if (!(TRANSITIONS as readonly string[]).includes(req.transition)) return stop("TRANSITION_UNKNOWN", `transition must be one of ${TRANSITIONS.join(", ")}`);
  const root = realpathSync(req.root);
  const key = m[1];
  const planAbs = join(root, bugWorkPlanPath(key) as string);
  const planBuf = readOrNull(planAbs);
  const d = readDisposition(root, key, planBuf);
  if (d.status === "invalid") return stop("BUG_DISPOSITION_INVALID", d.reason);
  if (d.status === "missing") return stop("BUG_DISPOSITION_MISSING", d.reason);
  const base = common(root, key, d);
  const t = req.transition as Transition;

  if (t === "replan") {
    const trigger = req.trigger ?? "decision";
    if (!(TRIGGERS as readonly string[]).includes(trigger)) return stop("TRIGGER_INVALID", `--trigger must be one of ${TRIGGERS.join(", ")}`);
    const life = lifecycleStop(root, key, { planBuf, fixCycle: validateBugWorkPlan(planBuf ?? Buffer.from("")).frontmatter?.fix_cycle ?? null });
    if (life !== null && life.outcome !== "BUG_REPLAN_REQUIRED") return life as Stop;
    const breq: BugRequest = { root, ref: req.origin || req.external ? undefined : key, qaRepo: req.qaRepo, report: req.report, origin: req.origin, external: req.external };
    const a = startBug(breq);
    if (a.outcome === "BUG_REPLAN_REQUIRED") {
      if (!(a.triggers ?? []).includes(trigger) && trigger !== "decision") return stop("TRIGGER_MISMATCH", `start reports the replan trigger(s) ${(a.triggers ?? []).join(", ")}, not ${trigger}`);
    } else if (!(a.outcome === "BUG_PLAN_APPROVED" && trigger === "decision")) {
      return stop(a.outcome === "REPLAN_ACTIVE_RUN" ? "REPLAN_ACTIVE_RUN" : "REPLAN_NOT_AVAILABLE", `${a.outcome}: ${a.reason}`, { start: { outcome: a.outcome, recovery: a.recovery ?? null } });
    }
    if (a.outcome === "BUG_PLAN_APPROVED" && (a.plan?.cycle?.recorded ?? 0) === 0) {
      return stop("REPLAN_NOT_NEEDED", "no task of the current cycle has started — revise the plan in place and approve it again; no new fix cycle is needed");
    }
    if (a.plan?.cycle?.handed_off) return stop("REPLAN_AFTER_HANDOFF", "this cycle is handed to QA — QA's re-test decides the next cycle");
    if ((a.plan?.cycle?.active ?? []).length) return stop("REPLAN_ACTIVE_RUN", `a task of this cycle is in progress (${a.plan.cycle.active.join(", ")}) — abandon or finish it first`);
    const vpath = a.verification?.path ?? null;
    const verification = trigger === "verification" && vpath ? { path: vpath, artifact_sha256: fileSha(join(root, vpath)) as string, failed: (a.verification.failed ?? []).map((f: any) => ({ id: f.id, surface: f.surface })) } : null;
    const n = a.plan?.frontmatter?.fix_cycle ?? 0;
    const consequences = [
      `appends developer fix cycle ${n + 1} to ${bugPaths(key).plan}; cycle ${n} becomes history`,
      `the plan approval for cycle ${n} no longer authorises work — cycle ${n + 1} needs one new approval`,
      `the cycle-${n} code-edit approval, verification and review stop applying`,
      ...(a.evidence_class === "changed" ? [`the bug evidence is refreshed (${(a.drift ?? []).join(", ")}); the previous evidence is quoted in the new cycle`] : []),
      ...(trigger === "history-unverified" ? ["the cycle states that the earlier approved content could not be verified"] : []),
      "no code is changed, reverted or staged",
    ];
    return {
      ok: true,
      key,
      locks: [key],
      state: { ...base, start: { outcome: a.outcome, triggers: a.triggers ?? [], drift: a.drift ?? [], evidence_class: a.evidence_class ?? "unchanged", intake_evidence: a.intake?.bug_evidence_fingerprint ?? null }, trigger, verification },
      consequences,
      show: { fix_cycle: n, next_cycle: n + 1, trigger, drift: a.drift ?? [], verification },
      already: (token) => {
        const v = validateBugWorkPlan(readOrNull(planAbs) ?? Buffer.from(""));
        const last = (v.cycles ?? []).slice(-1)[0];
        return last?.kind === "developer" && String(last.replan_decided_by ?? "").includes(token) ? { ok: true, outcome: "ALREADY_APPLIED", changed: false, cycle: last.cycle } : null;
      },
      apply: (ctx) => {
        const r = appendCycle(breq, { trigger: trigger as any, by: ctx.by, reason: `${ctx.reason} (decision ${ctx.token})`, verification, expectPlan: planBuf as Buffer });
        return r.ok === true ? { ...r, outcome: "REPLANNED", transition: "replan" } : r;
      },
    };
  }

  if (t === "close" || t === "supersede") {
    if (d.state === "closed") return stop("BUG_CLOSED", `bug:${key} is already closed`);
    if (planBuf === null) return stop("NOTHING_TO_CLOSE", `bug:${key} has no plan — there is no lifecycle to close`);
    const tasks = rawTasks(root, key);
    if (tasks === "unreadable") return stop("TASK_STATE_UNREADABLE", "the task-state store cannot be read — repair it before closing, so what was implemented is known");
    const active = tasks === null ? [] : Object.entries(tasks).filter(([, x]) => (x as any)?.state === "in-progress").map(([id]) => id);
    if (active.length) return stop("CLOSE_ACTIVE_RUN", `a task is in progress (${active.join(", ")}) — abandon the run first (/implement-task bug:${key} <task> --abandon); closing never discards a running task`);
    const started = tasks !== null && Object.values(tasks).some((x) => (x as any)?.state && (x as any).state !== "unknown");
    const kind = t === "supersede" ? "superseded" : started ? "abandoned" : "cancelled";
    const v = validateBugWorkPlan(planBuf);
    const claims = claimSet(root, key);
    const locks = [key];
    let target: Record<string, unknown> | null = null;
    if (t === "supersede") {
      const tm = /^bug:(.+)$/.exec(req.to ?? "");
      if (!tm || !KEY.test(tm[1])) return stop("TARGET_REQUIRED", "supersede needs --to bug:<bug_key> — the bug that carries the work");
      if (foldKey(tm[1]) === foldKey(key)) return stop("TARGET_INVALID", "a bug cannot supersede itself");
      const tBuf = readOrNull(join(root, bugWorkPlanPath(tm[1]) as string));
      const tv = tBuf === null ? null : validateBugWorkPlan(tBuf);
      if (tv === null || !tv.ok) return stop("TARGET_INVALID", `bug:${tm[1]} has no valid Bug Work Plan`);
      const tl = lifecycleStop(root, tm[1], { planBuf: tBuf, fixCycle: tv.frontmatter.fix_cycle });
      if (tl !== null && tl.outcome !== "BUG_REPLAN_REQUIRED") return stop("TARGET_INVALID", `bug:${tm[1]} is not active (${tl.outcome}) — only an active bug can supersede`);
      const td = readDisposition(root, tm[1], tBuf);
      target = { bug: `bug:${tm[1]}`, plan: sha(tBuf as Buffer), disposition: td.head };
      locks.push(tm[1]);
    }
    const consequences = [
      `bug:${key} becomes closed (${kind}${target ? ` by ${String(target.bug)}` : ""}); every gate refuses work on it`,
      "its cycle approval is revoked; its plan, task records, verification and review stay as history",
      ...(kind === "superseded" ? ["a superseded bug stays closed — it cannot be reactivated"] : ["it can continue later only through an explicit reactivation"]),
      `its claimed files (${claims.status}): ${Object.keys(claims.files).sort().join(", ") || "none"}${claims.dirs.length ? `; directories ${claims.dirs.join(", ")}` : ""} — remaining changes block commits and pull requests until reverted, transferred or attested`,
      "no code is reverted, staged or deleted",
    ];
    const evState = { fix_cycle: v.frontmatter?.fix_cycle ?? null, approval_status: verifyApproval(planBuf).status, approved_fingerprint: v.frontmatter?.approved_fingerprint ?? null, approved_cycle: v.frontmatter?.approved_cycle ?? null, task_state: base.task_state, claims: { status: claims.status, files: Object.keys(claims.files).sort(), dirs: claims.dirs } };
    return {
      ok: true, key, locks,
      state: { ...base, kind, target, claims: evState.claims },
      consequences,
      show: { kind, target: target?.bug ?? null, claims: evState.claims },
      already: (token) => {
        const dd = readDisposition(root, key);
        const e = lastEventWith(dd, token);
        if (!e || dd.status !== "valid") return null;
        return { ok: true, outcome: "ALREADY_APPLIED", changed: false, follow_ups: closeFollowUps(root, key, JSON.parse((dd.bytes as Buffer).toString("utf-8"))) };
      },
      apply: (ctx) => {
        const r = appendEvent(root, key, d, { type: "closed", state: evState, params: { kind, ...(target ? { superseded_by: target.bug } : {}) }, token: ctx.token, by: ctx.by, reason: ctx.reason });
        if (!r.ok) return r;
        return { ok: true, outcome: kind === "superseded" ? "SUPERSEDED" : kind === "cancelled" ? "CANCELLED" : "ABANDONED", changed: true, event: r.event, follow_ups: closeFollowUps(root, key, r.file) };
      },
    };
  }

  if (t === "reactivate") {
    if (d.status !== "valid" || d.state !== "closed" || d.closed === null) return stop("NOT_CLOSED", `bug:${key} is not closed — there is nothing to reactivate`);
    if (d.closed.params.kind === "superseded") return stop("SUPERSEDED_TERMINAL", `bug:${key} was superseded by ${String(d.closed.params.superseded_by)} — continue there; a superseded bug stays closed`);
    const v = planBuf === null ? null : validateBugWorkPlan(planBuf);
    const at = v?.frontmatter?.fix_cycle ?? null;
    if (at === null) return stop("PLAN_INVALID", `bug:${key}'s plan cannot be read — repair it before reactivating`);
    const requiresNew = typeof d.closed.state.approved_fingerprint === "string";
    const consequences = [
      `bug:${key} becomes active again; its closure stays in the record`,
      requiresNew
        ? `its plan had been approved, so nothing is authorised until a new fix cycle (${at + 1}) is planned and approved — the earlier approval and task records stay history`
        : "its plan was never approved: it continues as a draft (no new cycle)",
      "QA's own state is unchanged — reactivation is a developer decision, not a QA reopen",
    ];
    return {
      ok: true, key, locks: [key],
      state: { ...base, close_event: d.closed.fp, requires_new_cycle: requiresNew, fix_cycle_at: at },
      consequences,
      show: { close_event: d.closed.fp, requires_new_cycle: requiresNew, fix_cycle_at: at },
      already: (token) => (lastEventWith(readDisposition(root, key), token) ? { ok: true, outcome: "ALREADY_APPLIED", changed: false } : null),
      apply: (ctx) => {
        const r = appendEvent(root, key, d, { type: "reactivated", state: { fix_cycle_at: at, requires_new_cycle: requiresNew, close_event: d.closed?.fp ?? null }, params: {}, token: ctx.token, by: ctx.by, reason: ctx.reason });
        if (!r.ok) return r;
        return { ok: true, outcome: "REACTIVATED", changed: true, event: r.event, requires_new_cycle: requiresNew, next: requiresNew ? "replan --trigger reactivation, then approve the new cycle" : "continue the draft through /analyze-bug" };
      },
    };
  }

  if (t === "transfer" || t === "attest") {
    if (d.status !== "valid" || d.state !== "closed" || d.closed === null) return stop("NOT_CLOSED", `bug:${key} is not closed — only a closed bug's remaining work can be ${t === "transfer" ? "transferred" : "attested"}`);
    const view = boundaryView(root);
    if (!view.ok) return stop("UNINSPECTABLE", `the remaining changes cannot be inspected: ${view.reason}`);
    if (t === "transfer") {
      const tm = /^bug:(.+)$/.exec(req.to ?? "");
      if (!tm || !KEY.test(tm[1])) return stop("TARGET_REQUIRED", "transfer needs --to bug:<bug_key> — the active bug that takes the work");
      if (foldKey(tm[1]) === foldKey(key)) return stop("TARGET_INVALID", "a bug cannot transfer work to itself");
      const files = (req.files ?? []).map((f) => f.replace(/^\.\//, "")).filter(Boolean);
      if (!files.length) return stop("FILES_REQUIRED", "transfer needs --files <a,b> — the remaining files that move");
      const claims = claimSet(root, key);
      const unclaimed = files.filter((f) => !(f in claims.files) && !claims.dirs.some((dd) => f.startsWith(dd)) && claims.status !== "unknown");
      if (unclaimed.length) return stop("NOT_CLAIMED", `${unclaimed.join(", ")} ${unclaimed.length > 1 ? "are" : "is"} not work of bug:${key}`);
      const tBuf = readOrNull(join(root, bugWorkPlanPath(tm[1]) as string));
      const tv = tBuf === null ? null : validateBugWorkPlan(tBuf);
      if (tv === null || !tv.ok) return stop("TARGET_INVALID", `bug:${tm[1]} has no valid Bug Work Plan`);
      const tl = lifecycleStop(root, tm[1], { planBuf: tBuf, fixCycle: tv.frontmatter.fix_cycle });
      if (tl !== null) return stop("TARGET_INVALID", `bug:${tm[1]} is not active (${tl.outcome})`);
      if (verifyApproval(tBuf as Buffer).status !== "approved") return stop("TARGET_NOT_APPROVED", `bug:${tm[1]}'s plan is not approved as written — incorporating work needs its approved plan to state it`);
      const inc = (tv.incorporations as Array<{ cycle: number; source: string; files: string[]; tasks: string[]; behaviour: string }>).find((x) => x.cycle === tv.frontmatter.fix_cycle && x.source === `bug:${key}`);
      if (!inc) return stop("COVERAGE_MISSING", `bug:${tm[1]}'s current approved cycle does not state "**Incorporated from bug:${key}:** <behaviour> — files: … — tasks: …" — add it through /analyze-bug (a new developer cycle when implementation began) and approve it`);
      const notCovered = files.filter((f) => !inc.files.includes(f));
      if (notCovered.length) return stop("COVERAGE_MISSING", `bug:${tm[1]}'s incorporated work does not name ${notCovered.join(", ")}`);
      const td = readDisposition(root, tm[1], tBuf);
      const blobs = Object.fromEntries(files.map((f) => [f, { base: view.base.get(f) ?? null, head: view.head.get(f) ?? null, index: view.index.get(f) ?? null }]));
      const params = { receiver: `bug:${tm[1]}`, files: [...files].sort(), receiver_fix_cycle: tv.frontmatter.fix_cycle, receiver_approved_fingerprint: tv.frontmatter.approved_fingerprint, coverage_tasks: inc.tasks, incorporation: sha(canonical(inc)), close_event: d.closed.fp };
      return {
        ok: true, key, locks: [key, tm[1]],
        state: { ...base, params, receiver: { plan: sha(tBuf as Buffer), disposition: td.head, task_state: fileSha(join(root, bugPaths(tm[1]).store)) }, blobs, merge_base: view.merge_base },
        consequences: [
          `${files.join(", ")} become bug:${tm[1]}'s responsibility for this pull request — valid only while its approval (cycle ${tv.frontmatter.fix_cycle}) is unchanged and its tasks ${inc.tasks.join(", ")}, verification and review cover them`,
          "the transfer is recorded in bug:" + key + "'s lifecycle record; bug:" + tm[1] + "'s plan is not changed",
        ],
        show: { ...params, incorporated: inc.behaviour },
        already: (token) => (lastEventWith(readDisposition(root, key), token) ? { ok: true, outcome: "ALREADY_APPLIED", changed: false } : null),
        apply: (ctx) => {
          const r = appendEvent(root, key, d, { type: "transferred", state: { merge_base: view.merge_base }, params, token: ctx.token, by: ctx.by, reason: ctx.reason });
          return r.ok ? { ok: true, outcome: "TRANSFERRED", changed: true, event: r.event } : r;
        },
      };
    }
    // attest
    const boundary = req.boundary === "index" ? "index" : req.boundary === "head" ? "head" : null;
    if (boundary === null) return stop("BOUNDARY_REQUIRED", "attest needs --boundary index (a commit) or head (a pull request)");
    const file = (req.file ?? "").replace(/^\.\//, "");
    if (!file) return stop("FILE_REQUIRED", "attest needs --file <path>");
    const actives = activeScopes(root, key);
    const rows = classifyClosedBug(root, key, d, view, boundary, claimSet(root, key), actives);
    const row = rows.find((r) => r.path === file);
    if (!row) return stop("NOT_CLAIMED", `${file} is not claimed by bug:${key} at this boundary`);
    if (row.class !== "AMBIGUOUS") return stop("NOT_ATTESTABLE", `${file} is ${row.class} (${row.reason}) — only genuinely ambiguous residual changes can be attested`);
    const act = req.active ? actives.find((a) => `bug:${a.key}` === req.active) : actives.find((a) => `bug:${a.key}` === row.active);
    if (!act || !act.covers(file)) return stop("ACTIVE_SCOPE_REQUIRED", `${file} must be inside an active bug's approved scope${req.active ? ` (${req.active})` : ""}`);
    let diff: string | null = null;
    try {
      diff = row.base_blob && row.blob
        ? execFileSync("git", ["-C", root, "diff", "--no-color", row.base_blob, row.blob], { stdio: ["ignore", "pipe", "ignore"] }).toString()
        : execFileSync("git", ["-C", root, "cat-file", "blob", (row.blob ?? row.base_blob) as string], { stdio: ["ignore", "pipe", "ignore"] }).toString();
    } catch {
      return stop("UNINSPECTABLE", `the diff of ${file} cannot be shown — an attestation needs the exact diff in front of the human`);
    }
    const params = {
      path: file, boundary, active: `bug:${act.key}`, active_approved_fingerprint: act.approved_fingerprint, active_fix_cycle: act.fix_cycle, scope_fingerprint: act.scope_fingerprint,
      merge_base: view.merge_base, base_blob: row.base_blob, blob: row.blob, diff_fingerprint: diffFingerprint(row.base_blob, row.blob), close_event: d.closed.fp,
    };
    return {
      ok: true, key, locks: [key, act.key],
      state: { ...base, params, diff: sha(diff) },
      consequences: [
        `records that this exact ${boundary === "index" ? "staged" : "committed"} content of ${file} holds none of bug:${key}'s changes; what remains is bug:${act.key}'s approved work`,
        "it lapses as soon as the file, the merge base, bug:" + act.key + "'s approval or scope, or bug:" + key + "'s closure changes",
        "it does not replace bug:" + act.key + "'s approval, verification, review or Pre-PR — those are still required",
      ],
      show: { ...params, diff },
      already: (token) => (lastEventWith(readDisposition(root, key), token) ? { ok: true, outcome: "ALREADY_APPLIED", changed: false } : null),
      apply: (ctx) => {
        const r = appendEvent(root, key, d, { type: "residual-released", state: { merge_base: view.merge_base }, params, token: ctx.token, by: ctx.by, reason: ctx.reason });
        return r.ok ? { ok: true, outcome: "ATTESTED", changed: true, event: r.event } : r;
      },
    };
  }

  // restore-approved · accept-unverified-history
  if (d.state === "closed") return stop("BUG_CLOSED", `bug:${key} is closed`);
  if (planBuf === null) return stop("BUG_PLAN_MISSING", `bug:${key} has no plan`);
  const ap = verifyApproval(planBuf);
  const recorded = ap.recorded?.approved_fingerprint ?? null;
  if (ap.status === "approved") return stop("NOTHING_TO_RECOVER", "the plan verifies as approved — its content is the approved content");
  if (ap.status === "invalid") return stop("PLAN_INVALID", "the plan's approval fields are inconsistent — repair them first");
  if (recorded === null) return stop("NO_RECORDED_APPROVAL", "the plan records no approval — there is no approved content to restore or to account for");
  const got = recoverApproved(root, key, recorded);
  const bodyFp = fingerprintBody(planBuf);
  if (t === "restore-approved") {
    if (got === null) return stop("UNRECOVERABLE", `the approved content ${recorded} has no verified snapshot and no matching commit — use accept-unverified-history to record the limitation`);
    const bodyOf = (b: Buffer) => { const sp = splitDocument(b) as any; return "error" in sp ? "" : (sp.body as Buffer).toString("utf-8"); };
    const before = sectionFingerprints(bodyOf(planBuf));
    const after = sectionFingerprints(bodyOf(got.bytes));
    const changedSections = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => before[k] !== after[k]).sort();
    const preserved = `docs/bugs/${key}/unapproved/${sha(planBuf).slice(7, 19)}.md`;
    return {
      ok: true, key, locks: [key],
      state: { ...base, recorded, source: got.source, commit: got.commit ?? null, recovered: sha(got.bytes) },
      consequences: [
        `the plan is restored to its approved content (${recorded}, from ${got.source}${got.commit ? ` ${got.commit}` : ""})`,
        `the current, unapproved content is preserved first at ${preserved} — nothing is lost`,
        `sections that differ: ${changedSections.join(", ") || "frontmatter only"}`,
      ],
      show: { recorded, source: got.source, commit: got.commit ?? null, preserved, changed_sections: changedSections },
      already: (token) => {
        const dd = readDisposition(root, key);
        const e = lastEventWith(dd, token);
        if (!e) return null;
        const now = readOrNull(planAbs);
        if (now !== null && now.equals(got.bytes)) return { ok: true, outcome: "ALREADY_APPLIED", changed: false };
        const preservedBytes = readOrNull(join(root, preserved));
        if (now !== null && preservedBytes !== null && now.equals(preservedBytes)) {
          const w = writeAtomic(planAbs, got.bytes, { expect: now });
          return w.ok ? { ok: true, outcome: "APPROVED_RESTORED", changed: true, completed_after_interruption: true } : stop("RESTORE_CONFLICT", `${w.message} — the plan changed after the restore was recorded; it is kept, never overwritten`);
        }
        return stop("RESTORE_CONFLICT", "the restore was recorded, but the plan changed since — it is kept, never overwritten");
      },
      apply: (ctx) => {
        const keepAt = containedPath(root, preserved);
        if (keepAt === null) return stop("PRESERVE_FAILED", `${preserved} does not resolve inside the repository — nothing was restored`);
        const keep = writeOnce(keepAt, planBuf);
        if (!keep.ok) return stop("PRESERVE_FAILED", `${keep.message} — nothing was restored`);
        const r = appendEvent(root, key, d, { type: "approved-restored", state: { recorded_approval: recorded, replaced_body_fingerprint: bodyFp }, params: { source: got.source, commit: got.commit ?? null, preserved }, token: ctx.token, by: ctx.by, reason: ctx.reason });
        if (!r.ok) return r;
        const w = writeAtomic(planAbs, got.bytes, { expect: planBuf });
        if (!w.ok) return stop("RESTORE_CONFLICT", `${w.message} — the restore is recorded; the plan was not overwritten`);
        if (r.file.events.length === 1) ensureMarker(root, key, r.event.fp);
        return { ok: true, outcome: "APPROVED_RESTORED", changed: true, preserved, event: r.event };
      },
    };
  }
  // accept-unverified-history
  if (got !== null) return stop("RECOVERABLE", `the approved content can be recovered (${got.source}) — restore it with restore-approved instead of accepting unverified history`);
  const sp = splitDocument(planBuf) as any;
  const anchors = sectionFingerprints("error" in sp ? "" : (sp.body as Buffer).toString("utf-8"));
  return {
    ok: true, key, locks: [key],
    state: { ...base, recorded, body_fingerprint: bodyFp },
    consequences: [
      `records that the approved content of ${recorded} cannot be recovered; the plan as it is now (${bodyFp}) becomes the basis of the next cycle WITH that limitation disclosed`,
      "the earlier cycles are never described as approved; review, QA handoff and the pull request show the limitation",
      "a later approval does not retroactively approve the edited history",
    ],
    show: { recorded, body_fingerprint: bodyFp },
    already: (token) => (lastEventWith(readDisposition(root, key), token) ? { ok: true, outcome: "ALREADY_APPLIED", changed: false } : null),
    apply: (ctx) => {
      const r = appendEvent(root, key, d, { type: "history-unverified", state: { recorded_approval: recorded }, params: { body_fingerprint: bodyFp, anchors }, token: ctx.token, by: ctx.by, reason: ctx.reason });
      if (!r.ok) return r;
      if (r.file.events.length === 1) ensureMarker(root, key, r.event.fp);
      return { ok: true, outcome: "HISTORY_UNVERIFIED_RECORDED", changed: true, event: r.event };
    },
  };
}

/* ------------------------------------------------- completing an applied decision */

/**
 * A decision already applied with `token`: its commit point is on disk. Finishes any follow-up an
 * interruption left (the cycle-approval revoke and the plan marker after a close, the plan write
 * after a recorded restore) and reports ALREADY_APPLIED — never a second event or a second cycle.
 * null when no decision with this token was applied.
 */
export function completeApplied(rootIn: string, key: string, transition: string, token: string): Record<string, any> | null {
  const root = realpathSync(rootIn);
  const planAbs = join(root, bugPaths(key).plan);
  if (transition === "replan") {
    const v = validateBugWorkPlan(readOrNull(planAbs) ?? Buffer.from(""));
    const cycles = (v.cycles ?? []) as Array<{ cycle: number; kind?: string; replan_decided_by?: string | null }>;
    const hit = cycles.find((c) => c.kind === "developer" && String(c.replan_decided_by ?? "").includes(token));
    // An appended cycle whose labels are not filled yet fails validation; look at the raw text then.
    const raw = (readOrNull(planAbs) ?? Buffer.from("")).toString("utf-8");
    const rawHit = new RegExp(`^- \\*\\*${DEVELOPER_CYCLE_LABEL}:\\*\\* .*\\(decision ${token.replace(/[:]/g, "\\:")}\\)\\s*$`, "m").test(raw);
    return hit || rawHit ? { ok: true, outcome: "ALREADY_APPLIED", changed: false, ...(hit ? { cycle: hit.cycle } : {}) } : null;
  }
  const d = readDisposition(root, key);
  const e = lastEventWith(d, token);
  if (!e || d.status !== "valid") return null;
  if (e.type === "closed") return { ok: true, outcome: "ALREADY_APPLIED", changed: false, follow_ups: closeFollowUps(root, key, JSON.parse((d.bytes as Buffer).toString("utf-8"))) };
  if (e.type === "approved-restored") {
    const now = readOrNull(planAbs);
    if (now !== null && verifyApproval(now).status === "approved") return { ok: true, outcome: "ALREADY_APPLIED", changed: false };
    const preservedBytes = readOrNull(join(root, String(e.params.preserved)));
    const got = recoverApproved(root, key, String(e.state.recorded_approval));
    if (now !== null && preservedBytes !== null && got !== null && now.equals(preservedBytes)) {
      const w = writeAtomic(planAbs, got.bytes, { expect: now });
      if (w.ok) ensureMarker(root, key, d.events[0].fp);
      return w.ok ? { ok: true, outcome: "APPROVED_RESTORED", changed: true, completed_after_interruption: true } : stop("RESTORE_CONFLICT", `${w.message} — the plan is kept, never overwritten`);
    }
    return stop("RESTORE_CONFLICT", "the restore was recorded, but the plan changed since — it is kept, never overwritten; restore again after reviewing it");
  }
  if (d.events.length >= 1) ensureMarker(root, key, d.events[0].fp);
  return { ok: true, outcome: "ALREADY_APPLIED", changed: false };
}

/* ------------------------------------------------------------ preview · apply */

export function transitionToken(transition: string, key: string, mat: Material): string {
  return sha(canonical({ schema: 1, transition, bug_key: key, state: mat.state, consequences: mat.consequences }));
}

export function preview(req: TransitionRequest): Record<string, any> {
  const m = material(req);
  if (!m.ok) return { ...m, transition: req.transition };
  return {
    ok: true,
    outcome: "PREVIEW",
    transition: req.transition,
    work_id: `bug:${m.key}`,
    token: transitionToken(req.transition, m.key, m),
    consequences: m.consequences,
    ...m.show,
    question: `${req.transition} bug:${m.key}? 1. Yes — as: <your name>, because: <your reason>  2. No`,
    authorization: "an explicit answer to this exact question — never a generic continue or yes — with the human's own name and reason; then apply with --expect <token>",
  };
}

export function apply(req: TransitionRequest & { expect?: string; by?: string; reason?: string }): Record<string, any> {
  if (!req.expect || !/^sha256:[0-9a-f]{64}$/.test(req.expect)) return stop("TOKEN_REQUIRED", "apply needs --expect <token> from preview — the state the human decided on");
  const who = plainIdentityProblem(req.by);
  if (who) return stop(who.code, who.message);
  const reason = (req.reason ?? "").replace(/\s+/g, " ").trim();
  if (!reason) return stop("REASON_REQUIRED", "apply needs --reason <text>, in the human's own words");
  if (reason.length > 500) return stop("REASON_INVALID", "--reason is at most 500 characters");
  const key = /^bug:(.+)$/.exec(req.work ?? "")?.[1];
  const first = material(req);
  if (!first.ok) {
    // The decision may already have been applied (its commit point is on disk): finish it instead.
    if (key && KEY.test(key) && req.root && existsSync(req.root)) {
      const done = withBugLocks(realpathSync(req.root), [key], `bug-transition ${req.transition}`, () => completeApplied(req.root, key, req.transition, req.expect as string));
      if (done !== null) return { transition: req.transition, work_id: req.work, ...(done as Record<string, any>) };
    }
    return first;
  }
  const held = withBugLocks(realpathSync(req.root), first.locks, `bug-transition ${req.transition}`, () => {
    const m = material(req);
    const token = m.ok ? transitionToken(req.transition, m.key, m) : null;
    if (!m.ok || token !== req.expect) {
      const done = completeApplied(req.root, first.key, req.transition, req.expect as string);
      if (done !== null) return done;
      if (!m.ok) return m;
      return stop("STATE_CHANGED", "the state changed since it was presented — nothing was written; preview again and ask again (never retried automatically)", { token_now: token });
    }
    return m.apply({ token: token as string, by: (req.by as string).trim(), reason });
  });
  return { transition: req.transition, work_id: req.work, ...(held as Record<string, any>) };
}

/* --------------------------------------------------------------------- CLI */

function main(): void {
  const args = process.argv.slice(2);
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(args[i]);
    if (!m) positional.push(args[i]);
    else if (m[2] !== undefined) flags[m[1]] = m[2];
    else flags[m[1]] = args[++i] ?? "";
  }
  const print = (o: unknown): never => {
    writeStdout(JSON.stringify(o, null, 2) + "\n");
    process.exit(0);
  };
  const [cmd, transition, work] = positional;
  const req = {
    root: flags.root ?? "", work: work ?? "", transition: transition ?? "", trigger: flags.trigger, to: flags.to,
    files: flags.files ? flags.files.split(",").map((s) => s.trim()) : undefined, file: flags.file, boundary: flags.boundary, active: flags.active,
    qaRepo: flags["qa-repo"], report: flags.report, origin: flags.origin, external: flags.external,
    expect: flags.expect, by: flags.by, reason: flags.reason,
  };
  if (cmd === "preview") print(preview(req));
  if (cmd === "apply") print(apply(req));
  print({ ok: false, outcome: "UNKNOWN_COMMAND", reason: "usage: bug-transition.ts preview|apply <transition> bug:<bug_key> --root <dir> [params] [--expect <token> --by <name> --reason <text>]" });
}

const invokedDirectly = typeof process !== "undefined" && process.argv[1] !== undefined && /bug-transition\.ts$/.test(realpathSync(process.argv[1]));
if (invokedDirectly) main();
