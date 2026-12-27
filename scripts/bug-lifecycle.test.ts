/**
 * bug-lifecycle.test.ts
 *
 * Pins DEV-21 (developer verification replan) and DEV-22 (cancellation, abandonment,
 * supersession, reactivation, transfer, shared-file attestation) — 0.9.5, Bug Flow stabilization:
 *
 *   - Katy's pre-implementation revision: revise an approved plan in place, approve it again, no cycle;
 *   - the replan loop is gone: a failed verification that names `replan` is answered by a developer cycle;
 *   - same-cycle implementation corrections stay in the cycle;
 *   - approved-history integrity on the developer path (restore, unverified history);
 *   - lifecycle transitions are bound to the state previewed, and applied under the bug's lock;
 *   - every authorising helper refuses closed / vanished / pending-reactivation work, directly;
 *   - closed work at the commit and PR boundaries; attestation and transfer are narrow.
 *
 *   node --no-warnings scripts/bug-lifecycle.test.ts
 */

import { execFileSync, spawnSync, spawn } from "child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "fs";
import { createHash } from "crypto";
import { tmpdir } from "os";
import { join, dirname } from "path";
import { startBug, appendCycle } from "./analyze-bug.ts";
import { approveWorkPackage, approvalFingerprint, verifyApproval, snapshotRel, recoverApproved, readApprovedSnapshot, historyMoved, historyCheck } from "./work-approval.ts";
import { approveThroughHistory } from "./bug-fixture.ts";
import { validateBugWorkPlan } from "./bug-work-plan.ts";
import { bugGate } from "./bug-implementation.ts";
import { approveCycle, checkEdit, cycleStatus, expandScope } from "./edit-approval.ts";
import { writeTaskState, readTaskState } from "./task-state.ts";
import { generateVerification, recordVerification, checkVerification } from "./bug-verification.ts";
import { reviewContext } from "./bug-review.ts";
import { handoffCheck } from "./qa-handoff-gate.ts";
import { workState, recordPrePr } from "./pre-pr.ts";
import { persistEvidence } from "./analyze-bug.ts";
import { writeReviewRecord } from "./bug-review.ts";
import { writeCheckpoint } from "./task-state.ts";
import { readinessCheck, detectWork } from "./pr-readiness.ts";
import { prScope } from "./pr-scope.ts";
import { preview, apply } from "./bug-transition.ts";
import { readDisposition, verifyRecord, MARKER_FIELD } from "./bug-disposition.ts";
import { closedWork, transferValid } from "./bug-claims.ts";
import { eventFingerprint } from "./bug-disposition.ts";
import { lookupQaBug, normalizeBug } from "./bug-intake.ts";
import { acquire, release } from "./lifecycle-lock.ts";

const HERE = import.meta.dirname ?? __dirname;
const REPO_ROOT = dirname(HERE);
const QA = join(HERE, "fixtures/qa-bugs/acme-qa");

let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}
const show = (r: any) => JSON.stringify([r?.outcome ?? r?.status ?? r?.code, r?.code, r?.reason ?? r?.summary ?? r?.error]).slice(0, 600);
const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const git = (root: string, ...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf-8" }).trim();
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf-8");

const W = "bug:BUG-43";
const MAIN = "app/src/main/java/com/acme/checkout/CheckoutTotals.kt";
const TEST = "app/src/test/java/com/acme/checkout/CheckoutTotalsTest.kt";
const OTHER = "app/src/main/java/com/acme/cart/CartBadge.kt";
const CMD = "./gradlew test --tests CheckoutTotalsTest";
const REPRO = "The reported reproduction path no longer fails: with SAVE10 applied, checkout shows the discounted total";
const PLAN = readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle1.md"), "utf-8").replace("| T1 | S | T1's test passes; existing totals tests pass |", `| T1 | S | ${REPRO}; T1's test passes |`);

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "bug-lifecycle-")));
let n = 0;
interface Repo { root: string; plan: string }
/** main (base) → fix/bug-43 with BUG-43's plan, approved, committed. */
function repo(o: { approve?: boolean; plan?: string } = {}): Repo {
  const root = join(TMP, `repo-${++n}`);
  for (const f of [MAIN, TEST, OTHER]) {
    mkdirSync(join(root, dirname(f)), { recursive: true });
    writeFileSync(join(root, f), "// v0\n");
  }
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "t@t");
  git(root, "config", "user.name", "t");
  git(root, "config", "core.autocrlf", "false");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  git(root, "checkout", "-qb", "fix/bug-43");
  const p = join(root, "docs/bugs/BUG-43/bug-work-plan.md");
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, o.plan ?? PLAN);
  if (o.approve !== false) approveThroughHistory(p);
  git(root, "add", "-A");
  git(root, "commit", "-qm", "plan");
  return { root, plan: p };
}
const DT = { framework: "junit", required: true, testsChanged: [TEST], justification: null, runs: [{ command: CMD, result: "pass" }], notRunReason: null };
function complete(r: Repo, id: string, file = MAIN, criteria = [REPRO, "T1's test passes"]) {
  const s = writeTaskState(r.root, W, id, "in-progress", { platform: "android" } as any, r.plan, { mode: "start" });
  if (s.status !== "written") throw new Error(`start ${id}: ${JSON.stringify(s)}`);
  const c = writeTaskState(r.root, W, id, "complete", {
    platform: "android", filesChanged: [file], standardIds: [], validation: [{ command: CMD, result: "pass" }],
    acceptanceCriteria: criteria.map((x) => ({ criterion: x, met: true })), developerTesting: { ...DT, regression: { command: CMD, failedBefore: true, passesAfter: true } }, deviations: [], blockers: [],
  } as any, r.plan);
  if (c.status !== "written") throw new Error(`complete ${id}: ${JSON.stringify(c)}`);
}
function implemented(r: Repo) {
  writeFileSync(join(r.root, TEST), "@Test fun couponIsApplied() {}\n");
  complete(r, "T1", TEST, ["The test fails on the current code for the documented reproduction"]);
  writeFileSync(join(r.root, MAIN), "fun total() = discountedSubtotal()\n");
  complete(r, "T2", MAIN);
}
function verifyWith(r: Repo, failRoute: "replan" | "implementation" | null) {
  const g = generateVerification({ root: r.root, work: W });
  if (!g.ok) throw new Error(`generate: ${JSON.stringify(g)}`);
  const pairs = g.items.flatMap((it: any) => it.surfaces.map((surface: string) => ({ id: it.id, surface })));
  const results = pairs.map((p: any, i: number) => (i === 0 && failRoute ? { ...p, result: "fail", notes: "still wrong", route: failRoute, ...(failRoute === "implementation" ? { task: "T2" } : {}) } : { ...p, result: "pass" }));
  const rec = recordVerification({ root: r.root, work: W, results, by: "dana", acceptDebt: true });
  if (!rec.ok) throw new Error(`record: ${JSON.stringify(rec)}`);
}
const START = (r: Repo) => startBug({ root: r.root, ref: "BUG-43", qaRepo: QA });
const PV = (r: Repo, transition: string, extra: Record<string, unknown> = {}) => preview({ root: r.root, work: W, transition, qaRepo: QA, ...extra } as any);
const AP = (r: Repo, transition: string, token: string, extra: Record<string, unknown> = {}) => apply({ root: r.root, work: W, transition, qaRepo: QA, expect: token, by: "dana", reason: "the developer decided this", ...extra } as any);
function cli(script: string, args: string[]): any {
  const p = spawnSync(process.execPath, ["--no-warnings", join(HERE, script), ...args], { encoding: "utf-8" });
  try {
    return JSON.parse(p.stdout);
  } catch {
    return { raw: p.stdout + p.stderr };
  }
}
const fill = (text: string, cyc: number, rows: string[]): string => {
  let t = text;
  for (const label of ["Why the previous fix was insufficient", "Fix-design delta", "New risks", "Changed non-goals", "Changed affected files / areas", "Verification delta"]) {
    const re = new RegExp(`^- \\*\\*${label.replace(/[/]/g, "\\/")}:\\*\\*\\s*$`, "m");
    t = t.replace(re, `- **${label}:** ${label === "Changed affected files / areas" ? `\`${MAIN}\`` : label === "Changed non-goals" ? "none" : "[inference] the coupon is applied after rounding"}`);
  }
  const at = t.lastIndexOf(`### Cycle ${cyc}\n`);
  const sep = t.indexOf("|---|---|---|---|---|---|---|\n", at) + "|---|---|---|---|---|---|---|\n".length;
  return `${t.slice(0, sep)}${rows.join("\n")}\n${t.slice(sep)}`;
};
const C2_ROWS = [`| C2-T1 | Apply the coupon after rounding | android | \`${MAIN}\` | T2 | S | ${REPRO}; T1's test passes |`];
const planText = (r: Repo) => readFileSync(r.plan, "utf-8");
const approveNow = (r: Repo) => approveWorkPackage(r.plan, { by: "dana", fingerprint: approvalFingerprint(readFileSync(r.plan)) as string });

try {
  /* ── 1. Katy's pre-implementation revision (YSV-426): revise in place, approve again ── */
  {
    const r = repo();
    // The bug's evidence snapshot, as /analyze-bug writes it (0.9.9: a revised plan is approved again only on it).
    if (persistEvidence({ root: r.root, ref: "BUG-43", qaRepo: QA }).ok === false) throw new Error("persist");
    const approvedBefore = verifyApproval(readFileSync(r.plan));
    const oldFp = approvedBefore.recorded.approved_fingerprint;
    writeFileSync(r.plan, planText(r).replace("Total shows the 10% discount.", "Total shows the 10% discount, rounded down to the cent (as the Android TV app does)."));
    const s = START(r);
    check("K1 an approved plan revised before any task state goes back to approval — no new cycle", s.outcome === "BUG_PLAN_AWAITING_APPROVAL" && s.proceed === "approve", show(s));
    check("K2 the revised plan reads approval_stale, never approved", verifyApproval(readFileSync(r.plan)).status === "approval_stale");
    const stale = approveWorkPackage(r.plan, { by: "dana", fingerprint: oldFp });
    check("K3 the original approval cannot authorise the revised content (FINGERPRINT_MISMATCH)", stale.ok === false && stale.code === "FINGERPRINT_MISMATCH", show(stale));
    const again = approveNow(r);
    check("K4 the revised plan is approved afresh", again.ok === true && again.changed === true && verifyApproval(readFileSync(r.plan)).status === "approved", show(again));
    check("K5 no fix cycle was created", validateBugWorkPlan(readFileSync(r.plan)).frontmatter.fix_cycle === 1 && !/^### Cycle 2/m.test(planText(r)));
    check("K6 no task state and no validation evidence exist to be inherited", !existsSync(join(r.root, "docs/tasks/bugs/BUG-43.task-state.json")) && !existsSync(join(r.root, "docs/bugs/BUG-43/verification-c1.md")));
    const snaps = readdirSync(join(r.root, "docs/bugs/BUG-43/approvals"));
    check("K7 each approved content has exactly one snapshot (two approvals, two contents)", snaps.length === 2, JSON.stringify(snaps));
    approveNow(r);
    check("K8 approving identical content again adds no snapshot", readdirSync(join(r.root, "docs/bugs/BUG-43/approvals")).length === 2);
    const g = bugGate({ root: r.root, work: W, task: "T1", qaRepo: QA });
    check("K9 implementation proceeds from the revised approval", g.ok === true, show(g));
  }

  /* ── 2. DEV-21: a failed verification that names `replan` is answered — the loop is gone ── */
  {
    const r = repo();
    implemented(r);
    verifyWith(r, "replan");
    const s = START(r);
    check("21-1 /analyze-bug no longer points back at /verify-fix-cycle: BUG_REPLAN_REQUIRED (verification)", s.outcome === "BUG_REPLAN_REQUIRED" && s.triggers?.includes("verification") && s.next_command === undefined, show(s));
    const pv = PV(r, "replan", { trigger: "verification" });
    check("21-2 preview is read-only and returns a token and the consequences", pv.ok === true && /^sha256:/.test(pv.token) && pv.consequences.length > 0 && pv.next_cycle === 2, show(pv));
    const before = planText(r);
    check("21-3 apply without a token is refused", apply({ root: r.root, work: W, transition: "replan", qaRepo: QA, by: "dana", reason: "x" } as any).outcome === "TOKEN_REQUIRED" && planText(r) === before);
    check("21-4 apply without a reason is refused", apply({ root: r.root, work: W, transition: "replan", qaRepo: QA, expect: pv.token, by: "dana", reason: "  " } as any).outcome === "REASON_REQUIRED");
    check("21-5 apply with an inferred/placeholder identity is refused", AP(r, "replan", pv.token, { by: "null" }).outcome === "APPROVER_INVALID");
    check("21-6 a token for another state is STATE_CHANGED, nothing written", AP(r, "replan", `sha256:${"1".repeat(64)}`, { trigger: "verification" }).outcome === "STATE_CHANGED" && planText(r) === before);
    const done = AP(r, "replan", pv.token, { trigger: "verification" });
    check("21-7 the replan appends a developer cycle 2", done.ok === true && done.outcome === "REPLANNED" && done.cycle === 2 && done.cycle_kind === "developer", show(done));
    const v = validateBugWorkPlan(readFileSync(r.plan));
    check("21-8 cycle 2 is a developer cycle naming who decided and why", /- \*\*Failed build:\*\* none — developer replan \(not handed to QA\)/.test(planText(r)) && /- \*\*Replan decided by:\*\* dana — verification: the developer decided this \(decision sha256:/.test(planText(r)), planText(r).slice(-1600));
    check("21-9 cycle 1 history is byte-identical", planText(r).includes(before.slice(before.indexOf("## Tasks"), before.indexOf("## Fix Cycles"))));
    const dup = AP(r, "replan", pv.token, { trigger: "verification" });
    check("21-10 applying the same decision again is a no-op", dup.outcome === "ALREADY_APPLIED" && dup.changed === false, show(dup));
    check("21-11 the appended cycle is unfinished analysis → BUG_CYCLE_INCOMPLETE", START(r).outcome === "BUG_CYCLE_INCOMPLETE" && v.ok === false);
    writeFileSync(r.plan, fill(planText(r), 2, C2_ROWS));
    const v2 = validateBugWorkPlan(readFileSync(r.plan));
    check("21-12 the filled developer cycle is valid, kind developer", v2.ok === true && v2.cycles[0].kind === "developer", JSON.stringify(v2.errors));
    check("21-13 the cycle-1 approval no longer authorises work", bugGate({ root: r.root, work: W, task: "C2-T1", qaRepo: QA }).outcome === "BUG_APPROVAL_STALE");
    const ap = approveNow(r);
    check("21-14 cycle 2 is approved on top of cycle 1's approved content (history verified from its snapshot)", ap.ok === true && ap.approved_cycle === 2, show(ap));
    check("21-15 the gate accepts C2-T1 and refuses the earlier cycle's T1", bugGate({ root: r.root, work: W, task: "C2-T1", qaRepo: QA }).ok === true && bugGate({ root: r.root, work: W, task: "T1", qaRepo: QA }).outcome === "BUG_TASK_NOT_CURRENT");
    check("21-16 the cycle-1 verification never stands for cycle 2", checkVerification({ root: r.root, work: W }).status === "missing");
    check("21-17 the cycle-1 code-edit approval does not carry over", cycleStatus({ root: r.root, work: W }).reusable === false);
    // A re-approval of cycle 2 may not change cycle 1's history.
    writeFileSync(r.plan, planText(r).replace("| T1 | Add a failing regression test for the coupon total |", "| T1 | Add a failing regression test for the coupon totals |"));
    const hist = approveNow(r);
    check("21-18 re-approving cycle 2 with an edited cycle-1 task is refused (HISTORY_CHANGED)", hist.ok === false && hist.code === "HISTORY_CHANGED", show(hist));
  }

  /* ── 3. explicit replan without a failed verification; no task state; active run ── */
  {
    const r = repo();
    const none = PV(r, "replan", { trigger: "decision" });
    check("22-1 with no task started, a replan is not needed — revise in place", none.outcome === "REPLAN_NOT_NEEDED", show(none));
    implemented(r);
    const pv = PV(r, "replan", { trigger: "decision" });
    check("22-2 an explicit developer decision may replan an approved plan in implementation", pv.ok === true, show(pv));
    writeTaskState(r.root, W, "T2", "in-progress", { platform: "android" } as any, r.plan, { mode: "restart" });
    const active = PV(r, "replan", { trigger: "decision" });
    check("22-3 a replan never orphans a running task (REPLAN_ACTIVE_RUN)", active.outcome === "REPLAN_ACTIVE_RUN", show(active));
    check("22-4 the earlier preview's token is now stale", AP(r, "replan", pv.token, { trigger: "decision" }).outcome !== "REPLANNED");
  }

  /* ── 4. same-cycle implementation correction stays in the cycle ── */
  {
    const r = repo();
    const ca = approveCycle({ root: r.root, work: W, by: "dana" });
    check("23-1 the cycle is approved for code edits", ca.ok === true, show(ca));
    implemented(r);
    verifyWith(r, "implementation");
    check("23-2 an implementation failure keeps the plan: start still reports it approved (no replan)", START(r).outcome === "BUG_PLAN_APPROVED");
    check("23-3 the complete cycle's code-edit approval is consumed", cycleStatus({ root: r.root, work: W }).outcome === "CYCLE_COMPLETE");
    check("23-4 a correction needs the task named", approveCycle({ root: r.root, work: W, by: "dana" }).code === "CYCLE_COMPLETE");
    const corr = approveCycle({ root: r.root, work: W, by: "dana", task: "T2" });
    check("23-5 a same-cycle correction of T2 is approved", corr.ok === true, show(corr));
    check("23-6 …and is reusable until T2's new run starts", cycleStatus({ root: r.root, work: W }).reusable === true);
    const restart = cli("task-state.ts", ["write", "--root", r.root, "--feature", W, "--task", "T2", "--state", "in-progress", "--mode", "start", "--breakdown", r.plan, "--payload", JSON.stringify({ platform: "android" }), "--qa-repo", QA]);
    check("23-7 the direct task-state start of the correction passes every precondition", restart.status === "written" && restart.attempt === 2, JSON.stringify(restart).slice(0, 400));
    check("23-8 no new fix cycle was created", validateBugWorkPlan(readFileSync(r.plan)).frontmatter.fix_cycle === 1);
    check("23-9 the verification is stale after the correction starts", checkVerification({ root: r.root, work: W }).status === "stale");
  }

  /* ── 5. approved-history integrity on the developer path ── */
  {
    const r = repo();
    implemented(r);
    const approved = readFileSync(r.plan);
    writeFileSync(r.plan, planText(r).replace("the discounted subtotal is computed but never read.", "the coupon is dropped by the view model."));
    const s = START(r);
    check("D1-1 an approved plan edited during implementation is APPROVED_CONTENT_CHANGED, recoverable from its snapshot", s.outcome === "APPROVED_CONTENT_CHANGED" && s.recovery?.recoverable === true && s.recovery.source === "snapshot", show(s));
    check("D1-2 a replan is refused on edited content", PV(r, "replan", { trigger: "decision" }).ok !== true);
    const edited = readFileSync(r.plan);
    const pv = PV(r, "restore-approved");
    check("D1-3 restore-approved previews the source and where the edits are kept", pv.ok === true && pv.source === "snapshot" && /unapproved\//.test(pv.preserved), show(pv));
    const done = AP(r, "restore-approved", pv.token);
    const bodyOf = (b: Buffer) => b.toString("utf-8").split("\n```\n").slice(1).join("\n```\n");
    check("D1-4 the approved content is restored (body byte-for-byte; the approval verifies)", done.outcome === "APPROVED_RESTORED" && bodyOf(readFileSync(r.plan)) === bodyOf(approved) && verifyApproval(readFileSync(r.plan)).status === "approved", show(done));
    check("D1-5 the unapproved edits are preserved, never lost", readFileSync(join(r.root, pv.preserved)).equals(edited));
    check("D1-6 the restore is recorded in the lifecycle record, and the plan carries its marker", readDisposition(r.root, "BUG-43").events?.[0]?.type === "approved-restored" && planText(r).includes(`${MARKER_FIELD}: sha256:`));
    check("D1-7 the plan is approved again and the flow continues", START(r).outcome === "BUG_PLAN_APPROVED");

    // Unrecoverable: no snapshot and no commit holds the approved content.
    const u = repo();
    implemented(u);
    rmSync(join(u.root, "docs/bugs/BUG-43/approvals"), { recursive: true });
    git(u.root, "add", "-A");
    git(u.root, "commit", "-qm", "drop snapshots");
    // rewrite history so no commit holds the approved bytes: amend the plan commit chain away
    const uEdited = planText(u).replace("the discounted subtotal is computed but never read.", "the coupon is dropped by the view model.");
    writeFileSync(u.plan, uEdited);
    const recov = recoverApproved(u.root, "BUG-43", verifyApproval(readFileSync(u.plan)).recorded.approved_fingerprint);
    check("D1-8 a committed approved plan is recoverable from git when its snapshot is gone", recov?.source === "git", JSON.stringify(recov?.source));
    // Make it unrecoverable: a fresh repository whose history never held the approved bytes.
    const v = repo();
    implemented(v);
    rmSync(join(v.root, ".git"), { recursive: true, force: true });
    rmSync(join(v.root, "docs/bugs/BUG-43/approvals"), { recursive: true });
    git(v.root, "init", "-q", "-b", "main");
    git(v.root, "config", "user.email", "t@t");
    git(v.root, "config", "user.name", "t");
    writeFileSync(v.plan, planText(v).replace("the discounted subtotal is computed but never read.", "the coupon is dropped by the view model."));
    git(v.root, "add", "-A");
    git(v.root, "commit", "-qm", "only the edited plan");
    const sv = START(v);
    check("D1-9 unrecoverable approved content is reported as such — never reconstructed", sv.outcome === "APPROVED_CONTENT_CHANGED" && sv.recovery?.recoverable === false, show(sv));
    check("D1-10 restore-approved refuses (UNRECOVERABLE)", PV(v, "restore-approved").outcome === "UNRECOVERABLE");
    const pu = PV(v, "accept-unverified-history");
    const au = AP(v, "accept-unverified-history", pu.token);
    check("D1-11 the limitation is recorded explicitly", au.outcome === "HISTORY_UNVERIFIED_RECORDED", show(au));
    const after = START(v);
    check("D1-12 …and the change continues only as a new developer cycle", after.outcome === "BUG_REPLAN_REQUIRED" && after.triggers?.includes("history-unverified"), show(after));
    {
      // DEV-46: the recorded decision names the plan body as it was; the same body after LF→CRLF is that body.
      const kept = readFileSync(v.plan);
      writeFileSync(v.plan, Buffer.from(kept.toString().replace(/\r?\n/g, "\r\n")));
      const onCrlf = START(v);
      check("EOL-H5 after LF→CRLF the history-unverified decision still names the plan — the same route (BUG_REPLAN_REQUIRED), not APPROVED_CONTENT_CHANGED", onCrlf.outcome === "BUG_REPLAN_REQUIRED" && onCrlf.triggers?.includes("history-unverified"), show(onCrlf));
      writeFileSync(v.plan, Buffer.from(kept.toString().replace("the coupon is dropped by the view model.", "the coupon is dropped by the  view model.").replace(/\r?\n/g, "\r\n")));
      check("EOL-H5 …a further real edit is not covered by that decision", START(v).outcome !== "BUG_REPLAN_REQUIRED" || !START(v).triggers?.includes("history-unverified"), show(START(v)));
      writeFileSync(v.plan, kept);
    }
    const rp = AP(v, "replan", PV(v, "replan", { trigger: "history-unverified" }).token, { trigger: "history-unverified" });
    check("D1-13 the new cycle discloses the unverified history", rp.outcome === "REPLANNED" && /- \*\*History integrity:\*\* unverified/.test(planText(v)), show(rp));
    writeFileSync(v.plan, fill(planText(v), 2, C2_ROWS));
    const apv = approveNow(v);
    check("D1-14 the new cycle is approved with the limitation recorded (never as approved history)", apv.ok === true && readDisposition(v.root, "BUG-43").events?.some((e: any) => e.type === "history-unverified"), show(apv));

    // DEV-46: approved-history integrity across a line-ending conversion only (core.autocrlf).
    const crlf = (b: Buffer | string) => Buffer.from(b.toString().replace(/\r?\n/g, "\r\n"));
    const lfOf = (b: Buffer | string) => Buffer.from(b.toString().replace(/\r\n/g, "\n"));
    {
      const h = repo();
      implemented(h);
      const fp = verifyApproval(readFileSync(h.plan)).recorded.approved_fingerprint as string;
      const snap = join(h.root, snapshotRel("BUG-43", fp) as string);
      const lfSnap = readFileSync(snap);
      writeFileSync(snap, crlf(lfSnap));
      const crlfSnap = readFileSync(snap);
      const got = readApprovedSnapshot(h.root, "BUG-43", fp);
      check("EOL-H1 an approved-content snapshot checked out with CRLF is still the approved content (read as it is, not rewritten)", got !== null && got.equals(crlfSnap) && readFileSync(snap).equals(crlfSnap));
      writeFileSync(snap, crlf(lfSnap.toString().replace("never read.", "never  read.")));
      check("EOL-H1 …a snapshot with any other change does not verify", readApprovedSnapshot(h.root, "BUG-43", fp) === null);
      writeFileSync(snap, lfSnap);
      const planLf = readFileSync(h.plan);
      check("EOL-H2 comparing approved history: the same plan in CRLF moved nothing; a changed earlier section still did", historyMoved(planLf, crlf(planLf), 3).length === 0 && historyMoved(planLf, crlf(planLf.toString().replace("| T1 |", "| T1  |")), 3).length > 0, JSON.stringify(historyMoved(planLf, crlf(planLf), 3)));
      // An approval given on a CRLF checkout, recovered from Git, where the plan is stored as LF.
      const crlfFp = approvalFingerprint(crlf(planLf)) as string;
      rmSync(join(h.root, "docs/bugs/BUG-43/approvals"), { recursive: true });
      git(h.root, "add", "-A");
      git(h.root, "commit", "-qm", "plan stored as LF; no snapshots");
      const rec = recoverApproved(h.root, "BUG-43", crlfFp);
      check("EOL-H3 content approved as CRLF is recovered from the LF commit Git stores", rec?.source === "git" && lfOf(rec.bytes).equals(lfOf(planLf)), JSON.stringify(rec?.source));
      check("EOL-H3 …but never for a fingerprint of other content", recoverApproved(h.root, "BUG-43", approvalFingerprint(crlf(planLf.toString().replace("never read.", "never  read."))) as string) === null);
    }
    {
      // v: cycle 2 approved under a recorded history-unverified decision (D1-11..14).
      const planNow = readFileSync(v.plan);
      const asCrlf = crlf(planNow);
      // The approval the decision was recorded against (unrecoverable), so historyCheck takes the
      // decision's branch — its recorded section anchors — not the snapshot of the newer approval.
      const decision = (readDisposition(v.root, "BUG-43").events ?? []).find((e: any) => e.type === "history-unverified") as any;
      const recFp = decision?.state?.recorded_approval as string;
      const hcLf = historyCheck(v.root, "BUG-43", planNow, recFp, 2);
      const hcCr = historyCheck(v.root, "BUG-43", asCrlf, recFp, 2);
      check("EOL-H4 setup: the decision recorded section anchors, and its approval is unrecoverable (the decision's branch is the one taken)", decision?.params?.anchors?.tasks !== undefined && recoverApproved(v.root, "BUG-43", recFp) === null && /history-unverified decision/.test(hcLf.ok ? hcLf.basis : ""), JSON.stringify(hcLf));
      check("EOL-H4 the history-unverified decision still covers the plan's earlier cycles after LF→CRLF", hcLf.ok === true && hcCr.ok === true, JSON.stringify([hcLf, hcCr]));
      const moved = historyCheck(v.root, "BUG-43", crlf(planNow.toString().replace("| T1 |", "| T1  |")), recFp, 2);
      check("EOL-H4 …and a changed earlier cycle is still HISTORY_CHANGED, in CRLF", moved.ok === false && moved.code === "HISTORY_CHANGED", JSON.stringify(moved));
    }
  }

  /* ── 6. close: cancel / abandon, and every authorising helper refuses closed work directly ── */
  {
    const c = repo();
    const fpBefore = approvalFingerprint(readFileSync(c.plan));
    const pv = PV(c, "close");
    check("22-C1 a bug with no task state closes as cancelled", pv.ok === true && pv.kind === "cancelled", show(pv));
    const done = AP(c, "close", pv.token);
    check("22-C2 CANCELLED, recorded", done.outcome === "CANCELLED" && readDisposition(c.root, "BUG-43").state === "closed", show(done));
    check("22-C3 the plan carries the lifecycle marker; its approval fingerprint is unchanged", planText(c).includes(`${MARKER_FIELD}: sha256:`) && approvalFingerprint(readFileSync(c.plan)) === fpBefore && verifyApproval(readFileSync(c.plan)).status === "approved");
    check("22-C4 analyze-bug start: BUG_CLOSED, with a reactivation route", START(c).outcome === "BUG_CLOSED" && !!START(c).reactivation);
    check("22-C5 the implementation gate refuses it", bugGate({ root: c.root, work: W, task: "T1", qaRepo: QA }).outcome === "BUG_CLOSED");
    check("22-C6 plan approval refuses it", approveNow(c).code === "BUG_CLOSED");
    check("22-C7 cycle approval refuses it", approveCycle({ root: c.root, work: W, by: "dana" }).code === "BUG_CLOSED");
    const direct = cli("task-state.ts", ["write", "--root", c.root, "--feature", W, "--task", "T1", "--state", "in-progress", "--mode", "start", "--breakdown", c.plan, "--payload", '{"platform":"android"}', "--qa-repo", QA]);
    check("22-C8 a direct task-state start is refused (BUG_CLOSED)", direct.status === "refused" && direct.reason === "BUG_CLOSED", JSON.stringify(direct).slice(0, 300));
    check("22-C9 verification refuses it", generateVerification({ root: c.root, work: W }).outcome === "BUG_CLOSED");
    check("22-C10 review refuses it", reviewContext({ root: c.root, work: W }).outcome === "BUG_CLOSED");
    check("22-C11 the QA handoff blocks it", handoffCheck({ root: c.root, work: W, qaRepo: QA } as any).checks?.[0]?.code === "BUG_CLOSED");
    check("22-C12 Pre-PR refuses it", (workState({ root: c.root, work: W }) as any).outcome === "BUG_CLOSED");
    check("22-C13 closing twice is refused", PV(c, "close").outcome === "BUG_CLOSED");
    check("22-C14a every token input binds: a task-state change between preview and apply is STATE_CHANGED", (() => {
      const t = repo();
      writeTaskState(t.root, W, "T1", "in-progress", { platform: "android" } as any, t.plan, { mode: "start" });
      writeTaskState(t.root, W, "T1", "failed", { platform: "android", blockers: ["x"] } as any, t.plan);
      const pv = PV(t, "close");
      // Only the task state moves (same kind, same claims): another helper recorded something meanwhile.
      const store = join(t.root, "docs/tasks/bugs/BUG-43.task-state.json");
      const j = JSON.parse(readFileSync(store, "utf-8"));
      j.tasks.T1.blockers = ["x", "noted after the preview"];
      writeFileSync(store, JSON.stringify(j, null, 2));
      return AP(t, "close", pv.token).outcome === "STATE_CHANGED" && readDisposition(t.root, "BUG-43").status === "none";
    })());
    check("22-C14b …and so does an edit of the plan that leaves its approval valid (an unbound field)", (() => {
      const t = repo();
      const pv = PV(t, "close");
      writeFileSync(t.plan, planText(t).replace("author: android architect", "author: someone else"));
      return verifyApproval(readFileSync(t.plan)).status === "approved" && AP(t, "close", pv.token).outcome === "STATE_CHANGED";
    })());
    check("22-C14 the record verifies", verifyRecord(readFileSync(join(c.root, "docs/bugs/BUG-43/bug-disposition.json")), "BUG-43").ok === true);

    const a = repo();
    approveCycle({ root: a.root, work: W, by: "dana" });
    writeFileSync(join(a.root, TEST), "@Test fun couponIsApplied() {}\n");
    complete(a, "T1", TEST, ["The test fails on the current code for the documented reproduction"]);
    writeTaskState(a.root, W, "T2", "in-progress", { platform: "android" } as any, a.plan, { mode: "start" });
    check("22-A1 closing with a task in progress is refused — never discards a running task", PV(a, "close").outcome === "CLOSE_ACTIVE_RUN");
    const runId = readTaskState(a.root, W, a.plan).tasks.T2.runId;
    const ab = cli("task-state.ts", ["abandon", "--root", a.root, "--feature", W, "--task", "T2", "--run", runId, "--reason", "out of scope", "--breakdown", a.plan]);
    check("22-A2 abandoning the run stays allowed (a stop operation)", ab.status === "written", JSON.stringify(ab).slice(0, 300));
    const pa = PV(a, "close");
    check("22-A3 with task state it closes as abandoned", pa.kind === "abandoned", show(pa));
    const da = AP(a, "close", pa.token);
    check("22-A4 ABANDONED; the cycle approval is revoked", da.outcome === "ABANDONED" && da.follow_ups?.cycle_approval === "REVOKED", show(da));
    check("22-A5 the hook check never allows an edit of a closed bug", checkEdit({ file: join(a.root, MAIN) }).decision === "ask");
    const fl = cli("task-state.ts", ["write", "--root", a.root, "--feature", W, "--task", "T2", "--state", "failed", "--breakdown", a.plan, "--payload", '{"platform":"android","blockers":["x"]}']);
    check("22-A6 recording a stop (failed) stays allowed on a closed bug", fl.status === "written" || fl.reason !== "BUG_CLOSED", JSON.stringify(fl).slice(0, 300));
  }

  /* ── 7. reactivation and supersession ── */
  {
    const d = repo({ approve: false });
    // A draft never approved: complete it minimally by approving? No — close it as a draft.
    const pd = PV(d, "close");
    AP(d, "close", pd.token);
    const rd = PV(d, "reactivate");
    check("22-R1 a never-approved draft reactivates without a new cycle", rd.ok === true && rd.requires_new_cycle === false, show(rd));
    AP(d, "reactivate", rd.token);
    check("22-R2 …and continues as a draft (no cycle)", START(d).outcome === "BUG_PLAN_AWAITING_APPROVAL" && validateBugWorkPlan(readFileSync(d.plan)).frontmatter.fix_cycle === 1, show(START(d)));

    const r = repo();
    implemented(r);
    AP(r, "close", PV(r, "close").token);
    const pr = PV(r, "reactivate");
    check("22-R3 an approved bug reactivates only into a new cycle", pr.requires_new_cycle === true);
    AP(r, "reactivate", pr.token);
    check("22-R4 the old approval never authorises work again: the gate requires a replan", bugGate({ root: r.root, work: W, task: "T1", qaRepo: QA }).outcome === "BUG_REPLAN_REQUIRED");
    check("22-R5 …and the current content cannot be re-approved in place", approveNow(r).code === "BUG_REPLAN_REQUIRED");
    check("22-R6 start reports the reactivation replan", START(r).outcome === "BUG_REPLAN_REQUIRED" && START(r).triggers?.includes("reactivation"));
    const rp = AP(r, "replan", PV(r, "replan", { trigger: "reactivation" }).token, { trigger: "reactivation" });
    check("22-R7 the reactivation replan appends cycle 2", rp.outcome === "REPLANNED" && rp.cycle === 2, show(rp));
    writeFileSync(r.plan, fill(planText(r), 2, C2_ROWS));
    check("22-R8 cycle 2 is approved afresh", approveNow(r).ok === true);
    check("22-R9 old task records are history, never current completion", bugGate({ root: r.root, work: W, task: "T2", qaRepo: QA }).outcome === "BUG_TASK_NOT_CURRENT" && bugGate({ root: r.root, work: W, task: "C2-T1", qaRepo: QA }).ok === true);

    // Supersession.
    const s = repo();
    check("22-S1 supersede needs a target", PV(s, "supersede").outcome === "TARGET_REQUIRED");
    check("22-S2 a bug cannot supersede itself", PV(s, "supersede", { to: "bug:BUG-43" }).outcome === "TARGET_INVALID");
    check("22-S3 the target must have a valid plan", PV(s, "supersede", { to: "bug:BUG-99" }).outcome === "TARGET_INVALID");
    const p99 = join(s.root, "docs/bugs/BUG-99/bug-work-plan.md");
    mkdirSync(dirname(p99), { recursive: true });
    writeFileSync(p99, PLAN.replace(/BUG-43/g, "BUG-99"));
    approveThroughHistory(p99);
    const ps = PV(s, "supersede", { to: "bug:BUG-99" });
    const ds = AP(s, "supersede", ps.token, { to: "bug:BUG-99" });
    check("22-S4 superseded by an active bug", ds.outcome === "SUPERSEDED", show(ds));
    check("22-S5 a superseded bug stays closed (SUPERSEDED_TERMINAL)", PV(s, "reactivate").outcome === "SUPERSEDED_TERMINAL" && START(s).outcome === "SUPERSEDED_TERMINAL");
    // A closed bug cannot be a supersession target; the superseded bug cannot supersede (no cycle).
    const t = repo();
    const p98 = join(t.root, "docs/bugs/BUG-98/bug-work-plan.md");
    mkdirSync(dirname(p98), { recursive: true });
    writeFileSync(p98, PLAN.replace(/BUG-43/g, "BUG-98"));
    approveThroughHistory(p98);
    const c98 = preview({ root: t.root, work: "bug:BUG-98", transition: "close" } as any);
    apply({ root: t.root, work: "bug:BUG-98", transition: "close", expect: c98.token, by: "dana", reason: "dup" } as any);
    check("22-S6 a closed bug is never a supersession target", PV(t, "supersede", { to: "bug:BUG-98" }).outcome === "TARGET_INVALID");
  }

  /* ── 8. a lifecycle record that is corrupted, replaced or missing fails closed ── */
  {
    const r = repo();
    AP(r, "close", PV(r, "close").token);
    const recAbs = join(r.root, "docs/bugs/BUG-43/bug-disposition.json");
    const good = readFileSync(recAbs, "utf-8");
    writeFileSync(recAbs, good.replace("the developer decided this", "someone else decided"));
    check("22-M1 a hand-edited record is invalid and every gate fails closed", readDisposition(r.root, "BUG-43").status === "invalid" && bugGate({ root: r.root, work: W, task: "T1", qaRepo: QA }).outcome === "BUG_DISPOSITION_INVALID" && START(r).outcome === "BUG_DISPOSITION_INVALID");
    writeFileSync(recAbs, good);
    unlinkSync(recAbs);
    check("22-M2 a deleted record is MISSING (the plan's marker establishes it) — closed work never silently reactivates", readDisposition(r.root, "BUG-43").status === "missing" && bugGate({ root: r.root, work: W, task: "T1", qaRepo: QA }).outcome === "BUG_DISPOSITION_MISSING" && approveNow(r).code === "BUG_DISPOSITION_MISSING");
    writeFileSync(recAbs, good);
    git(r.root, "add", "-A");
    git(r.root, "commit", "-qm", "closed");
    unlinkSync(recAbs);
    writeFileSync(r.plan, planText(r).replace(/^lifecycle_record: .*\n/m, ""));
    check("22-M3 with the marker removed too, the committed record (HEAD) still establishes it", readDisposition(r.root, "BUG-43").status === "missing", JSON.stringify(readDisposition(r.root, "BUG-43").status));
    git(r.root, "checkout", "-q", "--", ".");
    check("22-M4 restoring it from git restores the closure", readDisposition(r.root, "BUG-43").state === "closed");
    // Branch change: on a branch where the bug was never closed, it is active there.
    git(r.root, "checkout", "-q", "main");
    check("22-M5 a branch without the bug's record or plan knows nothing of it (documented: branch-local lifecycle)", readDisposition(r.root, "BUG-43").status === "none");
    git(r.root, "checkout", "-q", "fix/bug-43");
    check("22-M6 back on the branch, it is closed again", readDisposition(r.root, "BUG-43").state === "closed");
    // A record replaced by another bug's chain is refused (marker mismatch).
    const other = repo();
    // (A different decision: two identical repositories closed identically would hold identical records.)
    AP(other, "close", PV(other, "close").token, { reason: "another decision on another machine" });
    writeFileSync(join(other.root, "docs/bugs/BUG-43/bug-disposition.json"), good);
    check("22-M7 a record that is not the one the plan's marker names is invalid", readDisposition(other.root, "BUG-43").status === "invalid");
    // A middle event removed and the rest re-fingerprinted: only the prev chain shows it.
    {
      const t = repo();
      AP(t, "close", PV(t, "close").token);
      AP(t, "reactivate", PV(t, "reactivate").token);
      AP(t, "close", PV(t, "close").token, { reason: "closed again" });
      const f = JSON.parse(readFileSync(join(t.root, "docs/bugs/BUG-43/bug-disposition.json"), "utf-8"));
      // Drop the first close and the reactivation; keep the last close as event 1, re-fingerprinted.
      // Its order is legal on its own — only its prev link (to the dropped event) shows the gap.
      const last = { ...f.events[2], seq: 1 };
      delete last.fp;
      const forged = { ...f, events: [{ ...last, fp: eventFingerprint(last) }] };
      check("22-M7b an event removed from the chain is detected even when the rest is re-fingerprinted", verifyRecord(Buffer.from(JSON.stringify(forged)), "BUG-43").ok === false);
    }
    // Legacy: a bug with no record and no marker behaves exactly as before.
    const legacy = repo();
    check("22-M8 no record, no marker: a legacy bug is active as before", readDisposition(legacy.root, "BUG-43").status === "none" && bugGate({ root: legacy.root, work: W, task: "T1", qaRepo: QA }).ok === true);
  }

  /* ── 9. interrupted close: the record is authoritative; the same decision completes it ── */
  {
    const r = repo();
    approveCycle({ root: r.root, work: W, by: "dana" });
    const pv = PV(r, "close");
    // Simulate an interruption after the commit point: write the event only (as apply's first step does).
    const { withEvent } = await import("./bug-disposition.ts");
    const ev = withEvent("BUG-43", null, { type: "closed", state: { fix_cycle: 1, approval_status: "approved", approved_fingerprint: verifyApproval(readFileSync(r.plan)).recorded.approved_fingerprint, approved_cycle: 1, task_state: null, claims: { status: "ok", files: [], dirs: [] } }, params: { kind: "cancelled" }, token: pv.token, by: "dana", reason: "interrupted" });
    writeFileSync(join(r.root, "docs/bugs/BUG-43/bug-disposition.json"), (ev as any).bytes);
    check("22-I1 after an interruption before the revoke, the hook check still never allows edits (record wins)", cycleStatus({ root: r.root, work: W }).outcome === "BUG_CLOSED");
    const again = AP(r, "close", pv.token);
    // The hook's own path: an interrupted close left an active cycle approval AND a running task — the
    // only state in which the per-edit check could otherwise reach APPROVED.
    {
      const h = repo();
      approveCycle({ root: h.root, work: W, by: "dana" });
      writeTaskState(h.root, W, "T1", "in-progress", { platform: "android" } as any, h.plan, { mode: "start" });
      check("22-I1b (control) before the record, an in-scope edit is allowed", checkEdit({ file: join(h.root, MAIN) }).decision === "allow");
      const hv = withEvent("BUG-43", null, { type: "closed", state: { fix_cycle: 1, approval_status: "approved", approved_fingerprint: null, approved_cycle: 1, task_state: null, claims: { status: "ok", files: [], dirs: [] } }, params: { kind: "abandoned" }, token: `sha256:${"b".repeat(64)}`, by: "dana", reason: "interrupted" }) as any;
      writeFileSync(join(h.root, "docs/bugs/BUG-43/bug-disposition.json"), hv.bytes);
      const ce = checkEdit({ file: join(h.root, MAIN) });
      check("22-I1c the per-edit check never allows an edit once the record says closed, even with the cycle approval still active", ce.decision === "ask" && ce.outcome === "BUG_CLOSED", JSON.stringify(ce));
    }
    check("22-I2 applying the same decision completes the follow-ups (revoke, marker)", again.outcome === "ALREADY_APPLIED" && again.follow_ups?.cycle_approval === "REVOKED" && planText(r).includes(`${MARKER_FIELD}: `), show(again));
  }

  /* ── 10. closed work at the commit and PR boundaries; attestation; transfer ── */
  {
    // BUG-43 active (scope: CheckoutTotals.kt + its test); BUG-77 closed, it touched CartBadge.kt and CheckoutTotals.kt.
    const r = repo();
    const p77 = join(r.root, "docs/bugs/BUG-77/bug-work-plan.md");
    mkdirSync(dirname(p77), { recursive: true });
    writeFileSync(p77, PLAN.replace(/BUG-43/g, "BUG-77").replace("`app/src/main/java/com/acme/checkout/CheckoutTotals.kt` | T1 |", "`app/src/main/java/com/acme/checkout/CheckoutTotals.kt`, `app/src/main/java/com/acme/cart/CartBadge.kt` | T1 |"));
    approveThroughHistory(p77);
    const W77 = "bug:BUG-77";
    writeFileSync(join(r.root, OTHER), "// BUG-77 badge change\n");
    writeFileSync(join(r.root, MAIN), "// BUG-77 totals change\n");
    const s77 = writeTaskState(r.root, W77, "T2", "in-progress", { platform: "android" } as any, p77, { mode: "start" });
    const { writeCheckpoint } = await import("./task-state.ts");
    writeCheckpoint(r.root, W77, "T2", s77.runId, "plan", { expectedFiles: [OTHER, MAIN], steps: [{ id: "s1", description: "change", files: [OTHER, MAIN], basis: [] }] } as any, p77);
    const cp = writeCheckpoint(r.root, W77, "T2", s77.runId, "step", { stepId: "s1" } as any, p77);
    writeTaskState(r.root, W77, "T2", "failed", { platform: "android", blockers: ["out of scope"] } as any, p77);
    const c77 = preview({ root: r.root, work: W77, transition: "close" } as any);
    const closed77 = apply({ root: r.root, work: W77, transition: "close", expect: c77.token, by: "dana", reason: "pre-existing behaviour, separate ticket" } as any);
    check("22-B0 the closed bug's claim set names its files", closed77.outcome === "ABANDONED" && cp.status === "written" && (c77.claims?.files ?? []).includes(OTHER), show(closed77) + JSON.stringify(cp).slice(0, 200));
    check("22-B1 a closed bug is never a readiness work candidate", !detectWork(r.root, prScope(r.root) as any).includes(W77));
    // Unstaged only.
    let cw = closedWork(r.root, "head");
    check("22-B2 unstaged closed-bug changes are reported, not blocking the PR", cw.blockers.length === 0 && cw.warnings.some((w) => w.code === "CLOSED_WORK_UNCOMMITTED"), JSON.stringify(cw).slice(0, 500));
    // Staged → the commit boundary blocks.
    git(r.root, "add", OTHER);
    cw = closedWork(r.root, "index");
    check("22-B3 staged closed-bug changes outside approved scope block the commit (CLOSED_WORK_STAGED, KNOWN_REMAINING)", cw.blockers.some((b) => b.code === "CLOSED_WORK_STAGED" && (b.paths as string[]).includes(OTHER)), JSON.stringify(cw.blockers));
    const staged = readinessCheck({ root: r.root, contract: "1", boundary: "staged" });
    check("22-B4 readiness --boundary staged: ready_for_commit false", staged.ready_for_commit === false && staged.boundary === "staged");
    // Committed → the PR boundary blocks.
    git(r.root, "commit", "-qm", "oops, BUG-77's badge change");
    cw = closedWork(r.root, "head");
    check("22-B5 committed closed-bug changes block the pull request (CLOSED_WORK_IN_PR)", cw.blockers.some((b) => b.code === "CLOSED_WORK_IN_PR" && (b.paths as string[]).includes(OTHER)));
    check("22-B6 known remaining changes are never attestable", preview({ root: r.root, work: W77, transition: "attest", file: OTHER, boundary: "head" } as any).outcome === "NOT_ATTESTABLE");
    // Reverted → clean.
    writeFileSync(join(r.root, OTHER), "// v0\n");
    git(r.root, "add", OTHER);
    git(r.root, "commit", "-qm", "revert BUG-77's badge change");
    cw = closedWork(r.root, "head");
    check("22-B7 a reverted file is REMOVED and does not block", !cw.blockers.some((b) => ((b.paths as string[]) ?? []).includes(OTHER)), JSON.stringify(cw.blockers));
    // Shared file: CheckoutTotals.kt holds BUG-77's checkpointed content → KNOWN_REMAINING.
    git(r.root, "add", MAIN);
    git(r.root, "commit", "-qm", "totals");
    cw = closedWork(r.root, "head");
    const knownMain = cw.bugs[0]?.files.find((f) => f.path === MAIN);
    check("22-B8 content byte-for-byte as the closed bug recorded it is KNOWN_REMAINING", knownMain?.class === "KNOWN_REMAINING", JSON.stringify(knownMain));
    // Mixed: BUG-43's own change on top — whether BUG-77's change remains is ambiguous.
    writeFileSync(join(r.root, MAIN), "// BUG-77 totals change\nfun total() = discountedSubtotal() // BUG-43\n");
    git(r.root, "commit", "-qam", "BUG-43 fix on the shared file");
    cw = closedWork(r.root, "head");
    const amb = cw.bugs[0]?.files.find((f) => f.path === MAIN);
    check("22-B9 a shared file with both bugs' changes is AMBIGUOUS — never auto-cleared", amb?.class === "AMBIGUOUS" && amb.attestable === true && cw.blockers.some((b) => b.code === "CLOSED_WORK_IN_PR" && (b.paths as string[]).includes(MAIN)), JSON.stringify(amb));
    const pa = preview({ root: r.root, work: W77, transition: "attest", file: MAIN, boundary: "head" } as any);
    check("22-B10 the attestation preview shows the exact diff and the active work", pa.ok === true && /BUG-77 totals change/.test(pa.diff) && pa.active === "bug:BUG-43", show(pa));
    const at = apply({ root: r.root, work: W77, transition: "attest", file: MAIN, boundary: "head", expect: pa.token, by: "dana", reason: "BUG-77's line was moved to BUG-43's fix intentionally" } as any);
    cw = closedWork(r.root, "head");
    check("22-B11 an attested file is RELEASED for exactly this content", at.outcome === "ATTESTED" && cw.bugs[0]?.files.find((f) => f.path === MAIN)?.class === "RELEASED", show(at));
    writeFileSync(join(r.root, MAIN), "// BUG-77 totals change\nfun total() = discountedSubtotal() // BUG-43 v2\n");
    git(r.root, "commit", "-qam", "edit again");
    cw = closedWork(r.root, "head");
    check("22-B12 any later edit invalidates the attestation", cw.bugs[0]?.files.find((f) => f.path === MAIN)?.class === "AMBIGUOUS");
    // An attestation is never possible outside an active bug's approved scope.
    check("22-B13 a file outside every approved scope is KNOWN_REMAINING, not attestable", preview({ root: r.root, work: W77, transition: "attest", file: OTHER, boundary: "head" } as any).outcome !== "PREVIEW");
    // Transfer needs the receiving plan to state the incorporated work.
    const tr = preview({ root: r.root, work: W77, transition: "transfer", to: "bug:BUG-43", files: [MAIN] } as any);
    check("22-T1 a transfer without explicit coverage in the receiving plan is refused (COVERAGE_MISSING)", tr.outcome === "COVERAGE_MISSING", show(tr));
    check("22-T2 a bug cannot transfer to itself", preview({ root: r.root, work: W77, transition: "transfer", to: "bug:BUG-77", files: [MAIN] } as any).outcome === "TARGET_INVALID");
    const withInc = planText(r).replace("- **Risks:** stacked coupons [inference]; covered by the regression test.", `- **Risks:** stacked coupons [inference]; covered by the regression test.\n- **Incorporated from bug:BUG-77:** the totals rounding — files: \`${MAIN}\` — tasks: T2`);
    writeFileSync(r.plan, withInc);
    check("22-T3 the incorporation needs a fresh approval of the receiving plan", preview({ root: r.root, work: W77, transition: "transfer", to: "bug:BUG-43", files: [MAIN] } as any).outcome === "TARGET_NOT_APPROVED");
    approveNow(r);
    const tp = preview({ root: r.root, work: W77, transition: "transfer", to: "bug:BUG-43", files: [MAIN] } as any);
    check("22-T4 with explicit coverage approved, the transfer previews", tp.ok === true && tp.coverage_tasks?.includes("T2"), show(tp));
    const ta = apply({ root: r.root, work: W77, transition: "transfer", to: "bug:BUG-43", files: [MAIN], expect: tp.token, by: "dana", reason: "BUG-43 carries it" } as any);
    cw = closedWork(r.root, "head");
    const trf = cw.bugs[0]?.files.find((f) => f.path === MAIN);
    check("22-T5 a recorded transfer without the receiving bug's tasks, verification and review is NOT valid coverage", ta.outcome === "TRANSFERRED" && trf?.class !== "TRANSFERRED", JSON.stringify(trf));
    // The receiving approval changing after a transfer invalidates it (and a preview against it is stale).
    writeFileSync(r.plan, planText(r).replace("tax rounding.", "tax rounding, currency."));
    approveNow(r);
    check("22-T6 a transfer bound to a replaced receiving approval no longer applies", closedWork(r.root, "head").bugs[0]?.files.find((f) => f.path === MAIN)?.class !== "TRANSFERRED");
    const d77 = readDisposition(r.root, "BUG-77");
    const tev = d77.events?.find((e: any) => e.type === "transferred") as any;
    const tvr = transferValid(r.root, "BUG-77", tev, (d77 as any).closed?.fp ?? null) as any;
    check("22-T6b …precisely because the receiving approval changed", tvr.ok === false && /approval or fix cycle changed/.test(tvr.reason), JSON.stringify(tvr));
    const again = apply({ root: r.root, work: W77, transition: "transfer", to: "bug:BUG-43", files: [MAIN], expect: tp.token, by: "dana", reason: "x" } as any);
    check("22-T7 re-applying the old transfer decision adds no new transfer (already recorded)", again.outcome === "ALREADY_APPLIED" && readDisposition(r.root, "BUG-77").events?.filter((e: any) => e.type === "transferred").length === 1, show(again));
    // Unknown ownership: an unreadable store never becomes an empty, safe claim set.
    writeFileSync(join(r.root, "docs/tasks/bugs/BUG-77.task-state.json"), "{ not json");
    cw = closedWork(r.root, "head");
    check("22-U1 an unreadable ownership record is CLOSED_WORK_OWNERSHIP_UNKNOWN — never treated as safe", cw.blockers.some((b) => b.code === "CLOSED_WORK_OWNERSHIP_UNKNOWN") && cw.bugs[0]?.claims === "unknown", JSON.stringify(cw.blockers).slice(0, 500));
    check("22-U2 under unknown ownership, a file outside approved scope is never attestable", !cw.bugs[0]?.files.find((f) => f.path === OTHER)?.attestable);
  }

  /* ── 11. concurrency: the lock and the token ── */
  {
    const r = repo();
    const held = acquire(r.root, "bug", "BUG-43", "test holder");
    const pv = PV(r, "close");
    const busy = AP(r, "close", (pv as any).token);
    check("22-L1 a transition while another helper holds the bug's lock is LOCK_BUSY, nothing written", busy.outcome === "LOCK_BUSY" && !existsSync(join(r.root, "docs/bugs/BUG-43/bug-disposition.json")), show(busy));
    const ap = cli("work-approval.ts", ["approve", r.plan, "--by", "dana", "--fingerprint", approvalFingerprint(readFileSync(r.plan)) as string]);
    check("22-L2 a plan approval while the lock is held is refused (LOCK_BUSY)", ap.code === "LOCK_BUSY", JSON.stringify(ap).slice(0, 300));
    if ("token" in held) release(held);
    // Two concurrent closes of one bug: exactly one wins.
    const pv2 = PV(r, "close");
    const args = ["--no-warnings", join(HERE, "bug-transition.ts"), "apply", "close", W, "--root", r.root, "--expect", pv2.token, "--by", "dana", "--reason", "race"];
    const runs = await Promise.all([0, 1].map(() => new Promise<string>((res) => {
      const c = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "ignore"] });
      let out = "";
      c.stdout.on("data", (d) => (out += d));
      c.on("close", () => res(out));
    })));
    const outcomes = runs.map((o) => { try { return JSON.parse(o).outcome; } catch { return o; } }).sort();
    const events = readDisposition(r.root, "BUG-43").events?.filter((e: any) => e.type === "closed").length;
    check("22-L3 two concurrent applies of one decision: one closes, the other is a no-op — one event", events === 1 && outcomes.includes("CANCELLED") && outcomes.filter((o) => o === "CANCELLED").length === 1, JSON.stringify(outcomes));
    // Task start racing a close: never ends closed with a task in progress.
    const q = repo();
    approveCycle({ root: q.root, work: W, by: "dana" });
    const pq = PV(q, "close");
    const race = await Promise.all([
      new Promise<string>((res) => { const c = spawn(process.execPath, ["--no-warnings", join(HERE, "bug-transition.ts"), "apply", "close", W, "--root", q.root, "--expect", pq.token, "--by", "dana", "--reason", "race"], { stdio: ["ignore", "pipe", "ignore"] }); let o = ""; c.stdout.on("data", (d) => (o += d)); c.on("close", () => res(o)); }),
      new Promise<string>((res) => { const c = spawn(process.execPath, ["--no-warnings", join(HERE, "task-state.ts"), "write", "--root", q.root, "--feature", W, "--task", "T1", "--state", "in-progress", "--mode", "start", "--breakdown", q.plan, "--payload", '{"platform":"android"}', "--qa-repo", QA], { stdio: ["ignore", "pipe", "ignore"] }); let o = ""; c.stdout.on("data", (d) => (o += d)); c.on("close", () => res(o)); }),
    ]);
    const closedNow = readDisposition(q.root, "BUG-43").state === "closed";
    const runningNow = readTaskState(q.root, W, q.plan).tasks.T1?.state === "in-progress";
    check("22-L4 a task start racing a close never leaves a closed bug with a task in progress", !(closedNow && runningNow), JSON.stringify([closedNow, runningNow, race.map((x) => x.slice(0, 80))]));
  }

  /* ── 12a. a legitimate transfer, end to end, through every production gate ── */
  {
    const DATA = join(TMP, "plugin-data");
    mkdirSync(DATA, { recursive: true });
    const INC = `- **Incorporated from bug:BUG-77:** the cart badge shows the discounted count — files: \`${OTHER}\` — tasks: T2`;
    const RECV = PLAN.replace("- **Risks:** stacked coupons [inference]; covered by the regression test.", `- **Risks:** stacked coupons [inference]; covered by the regression test.\n${INC}`)
      .replace(`| T2 | Compute the total from the discounted subtotal | android | \`${MAIN}\` | T1 |`, `| T2 | Compute the total from the discounted subtotal | android | \`${MAIN}\`, \`${OTHER}\` | T1 |`);
    const W77 = "bug:BUG-77";
    const reviewFile = (root: string, work: string) => {
      const ctx = reviewContext({ root, work });
      if (!ctx.ok) throw new Error(`review context: ${JSON.stringify(ctx)}`);
      const f = join(TMP, `rv-${++n}.json`);
      writeFileSync(f, JSON.stringify({ binding: ctx.binding, reviewed_by: "code-reviewer (android)", generated_at: "2026-12-03T10:00:00Z", findings: [], checks: [
        { id: "root-cause", status: "pass", note: "addressed" }, { id: "reproduction-path", status: "pass", note: "regression test" },
        { id: "plan-conformance", status: "pass", note: "in scope, incl. the incorporated badge" }, { id: "regression-risk", status: "pass", note: "checkout and badge" }] }));
      const w = writeReviewRecord({ root, work, review: f });
      if (!w.ok) throw new Error(`review: ${JSON.stringify(w)}`);
    };
    const prePrFor = (root: string, work: string) => {
      const dir = join(TMP, `pp-${++n}`);
      mkdirSync(dir);
      writeFileSync(join(dir, "regression-checklist.md"), "# Pre-PR checklist — BUG-43\n\n## What changed\nCheckout total and the incorporated cart badge.\n\n## 🔴 Must test\n- [ ] Checkout total and cart badge\n\n---\nLocal only. Do not commit or include in the PR.\n");
      writeFileSync(join(dir, "regression-checklist.pdf"), "%PDF-1.4\n1 0 obj << /Type /Pages /Count 1 >> endobj\n2 0 obj << /Type /Page >> endobj\n%%EOF\n");
      const pp = recordPrePr({ root, work, data: DATA, checklist: join(dir, "regression-checklist.md"), pdf: join(dir, "regression-checklist.pdf") });
      if (!pp.ok) throw new Error(`pre-pr: ${JSON.stringify(pp)}`);
    };
    /** BUG-77 implemented a badge change and was abandoned; BUG-43 incorporates it explicitly and is fully validated. */
    function transferReady(o: { stopBefore?: "verification" } = {}) {
      const r = repo({ plan: RECV });
      const pe = persistEvidence({ root: r.root, ref: "BUG-43", qaRepo: QA });
      if (pe.ok === false) throw new Error(`persist: ${JSON.stringify(pe)}`);
      const p77 = join(r.root, "docs/bugs/BUG-77/bug-work-plan.md");
      mkdirSync(dirname(p77), { recursive: true });
      // BUG-77's plan touched only the badge (its T2 row names only that file).
      writeFileSync(p77, PLAN.replace(/BUG-43/g, "BUG-77").replace(`| T2 | Compute the total from the discounted subtotal | android | \`${MAIN}\` | T1 |`, `| T2 | Show the discounted count on the badge | android | \`${OTHER}\` | T1 |`));
      approveThroughHistory(p77);
      writeFileSync(join(r.root, OTHER), "// BUG-77: badge shows the discounted count\n");
      const s77 = writeTaskState(r.root, W77, "T2", "in-progress", { platform: "android" } as any, p77, { mode: "start" });
      writeCheckpoint(r.root, W77, "T2", s77.runId, "plan", { expectedFiles: [OTHER], steps: [{ id: "s1", description: "badge", files: [OTHER], basis: [] }] } as any, p77);
      writeCheckpoint(r.root, W77, "T2", s77.runId, "step", { stepId: "s1" } as any, p77);
      writeTaskState(r.root, W77, "T2", "failed", { platform: "android", blockers: ["belongs to BUG-43's fix"] } as any, p77);
      const c = preview({ root: r.root, work: W77, transition: "close" } as any);
      const cl = apply({ root: r.root, work: W77, transition: "close", expect: c.token, by: "dana", reason: "BUG-43 carries this change" } as any);
      if (cl.outcome !== "ABANDONED") throw new Error(`close: ${JSON.stringify(cl)}`);
      const tp = preview({ root: r.root, work: W77, transition: "transfer", to: "bug:BUG-43", files: [OTHER] } as any);
      const ta = apply({ root: r.root, work: W77, transition: "transfer", to: "bug:BUG-43", files: [OTHER], expect: tp.token, by: "dana", reason: "the badge change is BUG-43's incorporated work" } as any);
      if (ta.outcome !== "TRANSFERRED") throw new Error(`transfer: ${JSON.stringify(ta)}`);
      const ca = approveCycle({ root: r.root, work: W, by: "dana" });
      if (!ca.ok) throw new Error(`cycle: ${JSON.stringify(ca)}`);
      writeFileSync(join(r.root, TEST), "@Test fun couponIsApplied() {}\n");
      complete(r, "T1", TEST, ["The test fails on the current code for the documented reproduction"]);
      writeFileSync(join(r.root, MAIN), "fun total() = discountedSubtotal()\n");
      const t2s = writeTaskState(r.root, W, "T2", "in-progress", { platform: "android" } as any, r.plan, { mode: "start" });
      const t2 = writeTaskState(r.root, W, "T2", "complete", {
        platform: "android", filesChanged: [MAIN, OTHER], standardIds: [], validation: [{ command: CMD, result: "pass" }],
        acceptanceCriteria: [REPRO, "T1's test passes"].map((x) => ({ criterion: x, met: true })), developerTesting: { ...DT, regression: { command: CMD, failedBefore: true, passesAfter: true } }, deviations: [], blockers: [],
      } as any, r.plan);
      if (t2s.status !== "written" || t2.status !== "written") throw new Error(`T2: ${JSON.stringify([t2s, t2])}`);
      if (o.stopBefore === "verification") return r;
      verifyWith(r, null);
      reviewFile(r.root, W);
      prePrFor(r.root, W);
      return r;
    }
    const r = transferReady();
    const v = checkVerification({ root: r.root, work: W });
    check("T+1 the receiving verification includes the incorporated behaviour as its own item, passed", v.status === "passed" && (v.items ?? []).some((it: any) => it.kind === "incorporated" && it.sources.includes("bug:BUG-77")), JSON.stringify(v.items?.map((x: any) => x.kind)));
    git(r.root, "add", "-A");
    const staged = readinessCheck({ root: r.root, contract: "1", boundary: "staged", data: DATA } as any);
    const stagedOther = staged.closed_work?.[0]?.files?.find((f: any) => f.path === OTHER);
    check("T+2 commit boundary: the transferred file is TRANSFERRED, ready_for_commit, no closed-work blocker", staged.ready_for_commit === true && stagedOther?.class === "TRANSFERRED" && !staged.blockers.length, JSON.stringify([staged.blockers, stagedOther]));
    git(r.root, "commit", "-qm", "BUG-43 fix with the incorporated badge change");
    const pr = readinessCheck({ root: r.root, contract: "1", data: DATA, work: W } as any);
    const prOther = pr.closed_work?.[0]?.files?.find((f: any) => f.path === OTHER);
    check("T+3 pull-request boundary: TRANSFERRED, no closed-work blocker, and the PR is ready", prOther?.class === "TRANSFERRED" && !pr.blockers.some((b: any) => /^CLOSED_WORK/.test(b.code)) && pr.ready_for_pr === true, JSON.stringify([pr.blockers, prOther]));
    check("T+4 the closed bug is not a work candidate; BUG-43 is detected alone", JSON.stringify(readinessCheck({ root: r.root, contract: "1", data: DATA } as any).work?.id) === JSON.stringify(W));

    // Each binding, broken on its own, ends the transfer's validity.
    const tv = (root: string) => {
      const d = readDisposition(root, "BUG-77") as any;
      const e = d.events.find((x: any) => x.type === "transferred");
      return transferValid(root, "BUG-77", e, d.closed?.fp ?? null) as any;
    };
    const cls = (root: string) => closedWork(root, "head").bugs.find((b) => b.bug === W77)?.files.find((f) => f.path === OTHER)?.class;
    check("T-0 the fully validated transfer verifies", tv(r.root).ok === true);
    {
      const a = transferReady();
      writeFileSync(a.plan, planText(a).replace("tax rounding.", "tax rounding, currency."));
      approveNow(a);
      check("T-1 the receiving approval changed → invalid (approval or fix cycle changed)", /approval or fix cycle changed/.test(tv(a.root).reason ?? "") && cls(a.root) !== "TRANSFERRED", JSON.stringify(tv(a.root)));
    }
    {
      const b = transferReady();
      writeTaskState(b.root, W, "T2", "in-progress", { platform: "android" } as any, b.plan, { mode: "start" });
      check("T-2 a coverage task no longer complete → invalid", /not complete: T2/.test(tv(b.root).reason ?? "") && cls(b.root) !== "TRANSFERRED", JSON.stringify(tv(b.root)));
    }
    {
      const c = transferReady();
      writeFileSync(join(c.root, OTHER), "// BUG-77: badge shows the discounted count, edited later\n");
      check("T-3 the code changed after verification → invalid (verification stale)", /verification is stale/.test(tv(c.root).reason ?? "") && cls(c.root) !== "TRANSFERRED", JSON.stringify(tv(c.root)));
    }
    {
      const d = transferReady();
      rmSync(join(d.root, "docs/bugs/BUG-43/review-c1.md"));
      check("T-4 no current review → invalid", /review is missing/.test(tv(d.root).reason ?? "") && cls(d.root) !== "TRANSFERRED", JSON.stringify(tv(d.root)));
    }
    {
      const e = transferReady({ stopBefore: "verification" });
      check("T-5 without the receiving verification → invalid", /verification is missing/.test(tv(e.root).reason ?? ""), JSON.stringify(tv(e.root)));
    }
    {
      const f = transferReady();
      const pc = PV(f, "close");
      AP(f, "close", pc.token);
      check("T-6 the receiving bug closed → invalid", /BUG_CLOSED/.test(tv(f.root).reason ?? "") && cls(f.root) !== "TRANSFERRED", JSON.stringify(tv(f.root)));
    }
    {
      const g = transferReady();
      const ra = preview({ root: g.root, work: W77, transition: "reactivate" } as any);
      apply({ root: g.root, work: W77, transition: "reactivate", expect: ra.token, by: "dana", reason: "back" } as any);
      const rc = preview({ root: g.root, work: W77, transition: "close" } as any);
      apply({ root: g.root, work: W77, transition: "close", expect: rc.token, by: "dana", reason: "closed again" } as any);
      check("T-7 the source bug reactivated and closed again → the earlier closure's transfer no longer applies", /earlier closure/.test(tv(g.root).reason ?? "") && cls(g.root) !== "TRANSFERRED", JSON.stringify(tv(g.root)));
    }
  }

  /* ── 12b. QA-state enforcement on the direct task-state path (no QA Plugin at run time) ── */
  {
    const { cpSync } = await import("fs");
    /** A plan whose identity and evidence are exactly what intake reads for `it`. */
    const planFrom = (it: Record<string, any>, key: string) => {
      const fx = it.identity;
      return PLAN.replace(/BUG-43/g, key)
        .replace(`qa_bug_id: ${key}`, `qa_bug_id: ${fx.qa_bug_id ?? "null"}`)
        .replace("external_ref: PAY-1182", `external_ref: ${fx.external_ref ?? "null"}`)
        .replace("origin: qa-standalone", `origin: ${fx.origin}`)
        .replace("found_in_build: and-201", `found_in_build: ${fx.found_in_build ?? "null"}`)
        .replace("surfaces: [android]", `surfaces: [${(fx.surfaces ?? []).join(", ")}]`)
        .replace("related_feature: checkout-coupons", `related_feature: ${fx.related_feature ?? "null"}`)
        .replace(/^bug_evidence_fingerprint: .*$/m, `bug_evidence_fingerprint: ${it.bug_evidence_fingerprint}`);
    };
    const start = (root: string, key: string, plan: string, extra: string[]) =>
      cli("task-state.ts", ["write", "--root", root, "--feature", `bug:${key}`, "--task", "T1", "--state", "in-progress", "--mode", "start", "--breakdown", plan, "--payload", '{"platform":"android"}', ...extra]);
    const qaRepo = (key: string, it: Record<string, any>) => {
      const r = repo({ plan: planFrom(it, key).replace(/docs\/bugs\/BUG-43/g, `docs/bugs/${key}`) });
      // repo() wrote BUG-43's path; move the plan under its own key.
      const own = join(r.root, `docs/bugs/${key}/bug-work-plan.md`);
      mkdirSync(dirname(own), { recursive: true });
      writeFileSync(own, planFrom(it, key));
      approveThroughHistory(own);
      approveCycle({ root: r.root, work: `bug:${key}`, by: "dana" });
      return { root: r.root, plan: own };
    };
    // Valid required QA state (assigned): allowed.
    const ok = start(repo().root, "BUG-43", "", []);
    const r43 = repo();
    approveCycle({ root: r43.root, work: W, by: "dana" });
    const allowed = start(r43.root, "BUG-43", r43.plan, ["--qa-repo", QA]);
    check("QA-1 a QA bug with valid QA state (assigned): a direct task start is allowed", allowed.status === "written", JSON.stringify(allowed).slice(0, 300));
    check("QA-1b (a start without the bug's breakdown is refused by task-state itself, as before)", ok.status !== "written");
    // Denied: QA's verified state says Dev must not start (fix delivered, awaiting re-test).
    const it46 = lookupQaBug(QA, "BUG-46");
    const r46 = qaRepo("BUG-46", it46);
    const denied = start(r46.root, "BUG-46", r46.plan, ["--qa-repo", QA]);
    check("QA-2 QA's verified denial (fix_delivered) refuses a direct task start (BUG_QA_DENIED) — as the gate always did", denied.status === "refused" && denied.reason === "BUG_QA_DENIED", JSON.stringify(denied).slice(0, 300));
    // Reopened with no cycle answering it.
    const it44 = lookupQaBug(QA, "BUG-44");
    const r44 = qaRepo("BUG-44", it44);
    const reop = start(r44.root, "BUG-44", r44.plan, ["--qa-repo", QA]);
    check("QA-3 a verified QA reopen no cycle answers refuses the old cycle's task (BUG_REOPENED)", reop.status === "refused" && reop.reason === "BUG_REOPENED", JSON.stringify(reop).slice(0, 300));
    // Required QA state unreadable: the QA ledger was tampered with → never trusted.
    const broken = join(TMP, "qa-broken");
    cpSync(QA, broken, { recursive: true });
    writeFileSync(join(broken, "qa-ledger/scopes/bug/BUG-46.jsonl"), readFileSync(join(broken, "qa-ledger/scopes/bug/BUG-46.jsonl"), "utf-8").replace(/"fix_delivered"/g, '"assigned"'));
    const tampered = start(r46.root, "BUG-46", r46.plan, ["--qa-repo", broken]);
    check("QA-4 a tampered QA ledger is never read as permission (refused)", tampered.status === "refused", JSON.stringify(tampered).slice(0, 300));
    // QA state unavailable (the QA bug's state file missing): partial context — the existing contract.
    const partial = join(TMP, "qa-partial");
    cpSync(QA, partial, { recursive: true });
    rmSync(join(partial, "bugs/BUG-43/bug.md"));
    const r43p = repo();
    approveCycle({ root: r43p.root, work: W, by: "dana" });
    const g = bugGate({ root: r43p.root, work: W, task: "T1", qaRepo: partial });
    const part = start(r43p.root, "BUG-43", r43p.plan, ["--qa-repo", partial]);
    check("QA-5 unavailable QA state with verified evidence is partial context: allowed with a warning, exactly as the contract and 0.9.4's gate", g.ok === true && g.context_level === "partial" && part.status === "written", JSON.stringify([g.context_level, part.status]));
    // No QA at all: a dev-testing bug — no QA repository, no QA Plugin needed.
    const rep = join(TMP, "dev-report.json");
    writeFileSync(rep, JSON.stringify({ title: "Badge count is stale", steps: ["Apply SAVE10", "Open the cart"], expected: "Badge shows 1", actual: "Badge shows 0", expected_basis: "stated", expected_source: "Expected result", source_text: "Expected: Badge shows 1" }));
    const itDev = normalizeBug({ ...JSON.parse(readFileSync(rep, "utf-8")), origin: "dev-testing" }, { source: "report-file", path: rep });
    const keyDev = itDev.identity.bug_key as string;
    const rd = qaRepo(keyDev, itDev);
    const devStart = start(rd.root, keyDev, rd.plan, ["--report", rep]);
    check("QA-6 a dev-testing bug needs no QA state and no QA Plugin: a direct task start is allowed", devStart.status === "written", JSON.stringify(devStart).slice(0, 300));
    const noSource = start(rd.root, keyDev, rd.plan, []);
    check("QA-7 …but evidence is still required: no snapshot and no source is refused (BUG_EVIDENCE_SOURCE_REQUIRED), never assumed", noSource.status === "refused" && noSource.reason === "BUG_EVIDENCE_SOURCE_REQUIRED", JSON.stringify(noSource).slice(0, 300));
  }

  /* ── 12c. same-cycle correction approval is task-specific, never a cycle-wide bypass ── */
  {
    const r = repo();
    approveCycle({ root: r.root, work: W, by: "dana" });
    check("COR-1 a correction approval is refused while the cycle is not complete (the cycle approval covers it)", approveCycle({ root: r.root, work: W, by: "dana", task: "T2" }).code === "CORRECTION_NOT_NEEDED");
    implemented(r);
    check("COR-2 a correction must name a task of the current cycle", approveCycle({ root: r.root, work: W, by: "dana", task: "C2-T1" }).code === "TASK_NOT_CURRENT");
    check("COR-3 a correction needs a plain human identity", approveCycle({ root: r.root, work: W, by: "null", task: "T2" }).code === "APPROVER_INVALID");
    const ok = approveCycle({ root: r.root, work: W, by: "dana", task: "T2" });
    check("COR-4 a correction of T2 is approved, bound to the plan, cycle, branch and scope", ok.ok === true && JSON.parse(readFileSync(join(r.root, "docs/tasks/bugs/BUG-43.cycle-approval.json"), "utf-8")).correction_of?.task === "T2");
    const other = cli("task-state.ts", ["write", "--root", r.root, "--feature", W, "--task", "T1", "--state", "in-progress", "--mode", "start", "--breakdown", r.plan, "--payload", '{"platform":"android"}', "--qa-repo", QA]);
    check("COR-5 it never authorises another completed task (CORRECTION_TASK_ONLY)", other.status === "refused" && other.reason === "CORRECTION_TASK_ONLY", JSON.stringify(other).slice(0, 300));
    writeTaskState(r.root, W, "T1", "in-progress", { platform: "android" } as any, r.plan, { mode: "start" });
    check("COR-6 even if another task is started around the gate, no edit is allowed (CORRECTION_TASK_ONLY)", checkEdit({ file: join(r.root, MAIN) }).outcome === "CORRECTION_TASK_ONLY");
    writeTaskState(r.root, W, "T1", "failed", { platform: "android", blockers: ["x"] } as any, r.plan);
    // 0.9.9 dependency integrity: T1 was just left `failed` (around the gate), so T2 — which depends on T1 — is
    // refused until T1 is complete again; then the corrected task starts.
    const t2early = cli("task-state.ts", ["write", "--root", r.root, "--feature", W, "--task", "T2", "--state", "in-progress", "--mode", "start", "--breakdown", r.plan, "--payload", '{"platform":"android"}', "--qa-repo", QA]);
    check("COR-7 with its dependency T1 failed, the corrected task is refused (DEPENDENCIES_NOT_PROVEN)", t2early.status === "refused" && t2early.reason === "DEPENDENCIES_NOT_PROVEN", JSON.stringify(t2early).slice(0, 300));
    complete(r, "T1", TEST, ["The test fails on the current code for the documented reproduction"]);
    const t2 = cli("task-state.ts", ["write", "--root", r.root, "--feature", W, "--task", "T2", "--state", "in-progress", "--mode", "start", "--breakdown", r.plan, "--payload", '{"platform":"android"}', "--qa-repo", QA]);
    check("COR-7 the corrected task starts", t2.status === "written", JSON.stringify(t2).slice(0, 300));
    check("COR-8 a correction cannot widen its scope for another task", expandScope({ root: r.root, work: W, file: OTHER, task: "T1", reason: "x", by: "dana" }).code === "CORRECTION_TASK_ONLY");
    writeFileSync(r.plan, planText(r).replace("tax rounding.", "tax rounding, currency."));
    check("COR-9 a plan change ends it (PLAN_APPROVAL_STALE)", cycleStatus({ root: r.root, work: W }).outcome === "PLAN_APPROVAL_STALE");
    const c = repo();
    approveCycle({ root: c.root, work: W, by: "dana" });
    implemented(c);
    AP(c, "close", PV(c, "close").token);
    check("COR-10 a correction never reactivates closed work", approveCycle({ root: c.root, work: W, by: "dana", task: "T2" }).code === "BUG_CLOSED");
  }

  /* ── 12d. lifecycle-record interruption, deletion and rollback ── */
  {
    // Before either write: a preview writes nothing.
    const a = repo();
    PV(a, "close");
    check("LR-1 a preview writes nothing (no record, no marker)", readDisposition(a.root, "BUG-43").status === "none" && !planText(a).includes(MARKER_FIELD));
    // A marker without a record (not produced by the plugin's own order — the record is written first): fails closed, with the route.
    const b = repo();
    writeFileSync(b.plan, planText(b).replace("date: 2026-10-06", `date: 2026-10-06\n${MARKER_FIELD}: sha256:${"a".repeat(64)}`));
    const mb = readDisposition(b.root, "BUG-43") as any;
    check("LR-2 a marker without its record is MISSING (fail closed) and names the recovery", mb.status === "missing" && /Restore it/.test(mb.reason) && bugGate({ root: b.root, work: W, task: "T1", qaRepo: QA }).outcome === "BUG_DISPOSITION_MISSING");
    // Restore interrupted after its record event, before the plan write: the same decision completes it.
    const c = repo();
    implemented(c);
    writeFileSync(c.plan, planText(c).replace("the discounted subtotal is computed but never read.", "edited"));
    const pv = PV(c, "restore-approved");
    const { withEvent } = await import("./bug-disposition.ts");
    const edited = readFileSync(c.plan);
    mkdirSync(dirname(join(c.root, pv.preserved)), { recursive: true });
    writeFileSync(join(c.root, pv.preserved), edited);
    const ev = withEvent("BUG-43", null, { type: "approved-restored", state: { recorded_approval: pv.recorded, replaced_body_fingerprint: "x" }, params: { source: pv.source, commit: null, preserved: pv.preserved }, token: pv.token, by: "dana", reason: "interrupted" }) as any;
    writeFileSync(join(c.root, "docs/bugs/BUG-43/bug-disposition.json"), ev.bytes);
    const done = AP(c, "restore-approved", pv.token);
    check("LR-3 a restore interrupted after its commit point is completed by the same decision", done.outcome === "APPROVED_RESTORED" && done.completed_after_interruption === true && verifyApproval(readFileSync(c.plan)).status === "approved", show(done));
    // A staged record deleted from the working tree.
    const d = repo();
    AP(d, "close", PV(d, "close").token);
    git(d.root, "add", "docs/bugs/BUG-43/bug-disposition.json");
    unlinkSync(join(d.root, "docs/bugs/BUG-43/bug-disposition.json"));
    writeFileSync(d.plan, planText(d).replace(/^lifecycle_record: .*\n/m, ""));
    check("LR-4 a staged record deleted (marker removed too) is still MISSING — the index establishes it", (readDisposition(d.root, "BUG-43") as any).status === "missing");
    // An earlier valid prefix put back in place of a longer committed chain (silent reactivation).
    const e = repo();
    AP(e, "close", PV(e, "close").token);
    AP(e, "reactivate", PV(e, "reactivate").token);
    const prefix = readFileSync(join(e.root, "docs/bugs/BUG-43/bug-disposition.json"));
    AP(e, "close", PV(e, "close").token, { reason: "closed again" });
    git(e.root, "add", "-A");
    git(e.root, "commit", "-qm", "closed again");
    writeFileSync(join(e.root, "docs/bugs/BUG-43/bug-disposition.json"), prefix);
    const re = readDisposition(e.root, "BUG-43") as any;
    check("LR-5 a committed chain rolled back to an earlier valid prefix is invalid (closed work never silently reactivates)", re.status === "invalid" && /does not extend the record in HEAD/.test(re.reason), JSON.stringify(re.reason));
    git(e.root, "checkout", "-q", "--", "docs/bugs/BUG-43/bug-disposition.json");
    check("LR-6 restoring the committed record restores the closure", readDisposition(e.root, "BUG-43").state === "closed");
    // A closed bug's current record must travel with the commit.
    const g = repo();
    AP(g, "close", PV(g, "close").token);
    const sg = readinessCheck({ root: g.root, contract: "1", boundary: "staged" } as any);
    check("LR-8 commit boundary: a closed bug's record that is not staged blocks the commit (CLOSED_WORK_RECORD_NOT_COMMITTED)", sg.ready_for_commit === false && sg.blockers.some((x: any) => x.code === "CLOSED_WORK_RECORD_NOT_COMMITTED"), JSON.stringify(sg.blockers));
    git(g.root, "add", "-A");
    check("LR-9 …and staging it clears that blocker", !readinessCheck({ root: g.root, contract: "1", boundary: "staged" } as any).blockers.some((x: any) => x.code === "CLOSED_WORK_RECORD_NOT_COMMITTED"));
    // Documented limitation: a chain never committed or staged can be rolled back undetected.
    const f = repo();
    AP(f, "close", PV(f, "close").token);
    AP(f, "reactivate", PV(f, "reactivate").token);
    const p2 = readFileSync(join(f.root, "docs/bugs/BUG-43/bug-disposition.json"));
    AP(f, "close", PV(f, "close").token, { reason: "closed again" });
    writeFileSync(join(f.root, "docs/bugs/BUG-43/bug-disposition.json"), p2);
    check("LR-7 (documented limitation) an uncommitted, unstaged chain rolled back to a valid prefix is not detectable", readDisposition(f.root, "BUG-43").state === "reactivated");
  }

  /* ── 12e. lifecycle writes never leave the repository (symlinked directories) ── */
  {
    const { symlinkSync } = await import("fs");
    const r = repo();
    const outside = join(TMP, `outside-${++n}`);
    mkdirSync(outside);
    rmSync(join(r.root, "docs/bugs/BUG-43/approvals"), { recursive: true, force: true });
    symlinkSync(outside, join(r.root, "docs/bugs/BUG-43/approvals"));
    writeFileSync(r.plan, planText(r).replace("tax rounding.", "tax rounding, currency."));
    const a = approveNow(r);
    check("SEC-1 a symlinked approvals directory is refused — nothing is written outside the repository", a.ok === false && a.code === "SNAPSHOT_UNSAFE" && readdirSync(outside).length === 0, show(a));
    const b = repo();
    const out2 = join(TMP, `outside-${++n}`);
    mkdirSync(out2);
    symlinkSync(out2, join(b.root, "docs/bugs/BUG-43/unapproved"));
    implemented(b);
    writeFileSync(b.plan, planText(b).replace("the discounted subtotal is computed but never read.", "edited"));
    const pv = PV(b, "restore-approved");
    const rs = AP(b, "restore-approved", pv.token);
    check("SEC-2 a symlinked unapproved/ directory is refused — the plan is not restored and nothing leaves the repository", rs.outcome === "PRESERVE_FAILED" && readdirSync(out2).length === 0 && verifyApproval(readFileSync(b.plan)).status !== "approved", show(rs));
  }

  /* ── 12f. DEV-23: validation evidence on the bug path (shared with Feature Flow; validation-evidence.test.ts) ── */
  {
    const ignoreBuild = (r: Repo) => {
      writeFileSync(join(r.root, ".gitignore"), "build/\n");
      git(r.root, "add", ".gitignore");
      git(r.root, "commit", "-qm", "ignore build output");
    };
    const store = (r: Repo) => readFileSync(join(r.root, "docs/tasks/bugs/BUG-43.task-state.json"), "utf-8");
    const startCli = (r: Repo, task: string) => cli("task-state.ts", ["write", "--root", r.root, "--feature", W, "--task", task, "--state", "in-progress", "--mode", "start", "--breakdown", r.plan, "--payload", '{"platform":"android"}', "--qa-repo", QA]);
    const cpCli = (r: Repo, task: string, run: string, payload: Record<string, unknown>) =>
      cli("task-state.ts", ["checkpoint", "--root", r.root, "--feature", W, "--task", task, "--run", run, "--kind", "validation", "--breakdown", r.plan, "--payload", JSON.stringify({ command: CMD, result: "pass", exitCode: 0, ...payload })]);
    const log = (r: Repo, text = "BUILD SUCCESSFUL\n") => {
      mkdirSync(join(r.root, "build"), { recursive: true });
      writeFileSync(join(r.root, "build/test.log"), text);
    };

    // A bug task through the direct, gated CLI path.
    const r = repo();
    ignoreBuild(r);
    approveCycle({ root: r.root, work: W, by: "dana" });
    const s1 = startCli(r, "T1");
    writeFileSync(join(r.root, TEST), "@Test fun couponIsApplied() {}\n");
    const before = store(r);
    const free = cpCli(r, "T1", s1.runId, { evidence: "BUILD SUCCESSFUL in 4s, 12 tests passed" });
    check("EV-1 bug work: free-text evidence is refused at the checkpoint through the gated CLI, naming the field", s1.status === "written" && free.status === "refused" && free.reason === "invalid-checkpoint" && free.field === "evidence" && free.problem === "EVIDENCE_MISSING", JSON.stringify(free).slice(0, 300));
    check("EV-2 …and the bug's task-state store is unchanged", store(r) === before);
    const retry = cpCli(r, "T1", s1.runId, { summary: "BUILD SUCCESSFUL in 4s, 12 tests passed" });
    log(r);
    const withLog = cpCli(r, "T1", s1.runId, { evidence: "build/test.log" });
    check("EV-3 the immediate retry (summary) and an ignored report log are both accepted", retry.status === "written" && withLog.status === "written", JSON.stringify([retry.summary, withLog.summary]));
    const t1 = readTaskState(r.root, W, r.plan).tasks["T1"].execution?.validations.at(-1);
    check("EV-4 the bug record binds the log's content hash", t1?.evidence?.path === "build/test.log" && /^sha256:[0-9a-f]{64}$/.test(String(t1?.evidence?.hash)));
    const payload = {
      platform: "android", filesChanged: [TEST], standardIds: [], validation: [{ command: CMD, result: "pass" }],
      acceptanceCriteria: [{ criterion: "The test fails on the current code for the documented reproduction", met: true }],
      developerTesting: { ...DT, regression: { command: CMD, failedBefore: true, passesAfter: true } }, deviations: [], blockers: [],
    };
    writeFileSync(join(r.root, "build/test.log"), "overwritten\n");
    const stale = writeTaskState(r.root, W, "T1", "complete", payload as any, r.plan);
    check("EV-5 a bug completion citing a validation whose log changed is refused with the exact reason", stale.status === "refused" && /changed after it was recorded/.test(stale.summary), stale.summary);
    log(r);
    check("EV-6 …and accepted once the log is the recorded bytes again", writeTaskState(r.root, W, "T1", "complete", payload as any, r.plan).status === "written");

    // Developer replan (DEV-21): the cycle-2 run applies the same rule.
    const d = repo();
    ignoreBuild(d);
    implemented(d);
    verifyWith(d, "replan");
    AP(d, "replan", PV(d, "replan", { trigger: "verification" }).token, { trigger: "verification" });
    writeFileSync(d.plan, fill(planText(d), 2, C2_ROWS));
    approveNow(d);
    approveCycle({ root: d.root, work: W, by: "dana" });
    const s2 = startCli(d, "C2-T1");
    log(d);
    check("EV-7 developer-replan cycle: free text refused, a log accepted", s2.status === "written" && cpCli(d, "C2-T1", s2.runId, { evidence: "ok" }).problem === "EVIDENCE_MISSING" && cpCli(d, "C2-T1", s2.runId, { evidence: "build/test.log" }).status === "written", JSON.stringify(s2).slice(0, 300));

    // Same-cycle correction (DEV-21): the corrected task's run applies the same rule.
    const c = repo();
    ignoreBuild(c);
    approveCycle({ root: c.root, work: W, by: "dana" });
    implemented(c);
    approveCycle({ root: c.root, work: W, by: "dana", task: "T2" });
    const s3 = startCli(c, "T2");
    log(c);
    check("EV-8 same-cycle correction: free text refused, a log accepted", s3.status === "written" && cpCli(c, "T2", s3.runId, { evidence: "fixed" }).problem === "EVIDENCE_MISSING" && cpCli(c, "T2", s3.runId, { evidence: "build/test.log" }).status === "written", JSON.stringify(s3).slice(0, 300));

    // Closed and reactivated bugs: the lifecycle stops the checkpoint before evidence is looked at.
    const k = repo();
    approveCycle({ root: k.root, work: W, by: "dana" });
    implemented(k);
    AP(k, "close", PV(k, "close").token);
    const kc = cpCli(k, "T2", "T2-attempt-1", { evidence: "anything" });
    check("EV-9 a closed bug records no checkpoint, whatever its evidence (BUG_CLOSED)", kc.status === "refused" && kc.reason === "BUG_CLOSED", JSON.stringify(kc).slice(0, 300));
    AP(k, "reactivate", PV(k, "reactivate").token);
    const kr = cpCli(k, "T2", "T2-attempt-1", { evidence: "anything" });
    check("EV-10 a reactivated bug without its new cycle records no checkpoint (BUG_REPLAN_REQUIRED)", kr.status === "refused" && kr.reason === "BUG_REPLAN_REQUIRED", JSON.stringify(kr).slice(0, 300));
  }

  /* ── 12. contracts and commands state the lifecycle ── */
  {
    const contract = read("docs/bug-work-plan-contract.md");
    check("C1 the contract documents developer cycles, the lifecycle record and approved-history integrity", /developer cycle/i.test(contract) && /bug-disposition\.json/.test(contract) && /approved-history integrity/i.test(contract));
    const cmd = read("commands/analyze-bug.md");
    // 0.9.7 R1: the presented fingerprint now binds the one combined decision call (plan + cycle).
    check("C2 /analyze-bug approves with the presented fingerprint", /work-approval\.ts" verify "<absolute plan path>"/.test(cmd) && /edit-approval\.ts" approve bug:<bug_key> [^\n]*--plan-fingerprint "<approval_fingerprint>"/.test(cmd));
    check("C3 /analyze-bug handles every new lifecycle outcome", ["BUG_REPLAN_REQUIRED", "BUG_CLOSED", "SUPERSEDED_TERMINAL", "APPROVED_CONTENT_CHANGED", "REPLAN_ACTIVE_RUN", "BUG_DISPOSITION_INVALID", "BUG_DISPOSITION_MISSING"].every((o) => cmd.includes(o)));
    check("C4 lifecycle decisions never come from a generic continue", /never a generic|never "Continue"|not a decision/i.test(cmd));
    const guardian = read("docs/guardian-integration.md");
    check("C5 the Guardian contract lists the staged-boundary check and the mandatory fingerprint", /--boundary staged/.test(guardian) && /--fingerprint/.test(guardian));
    check("C6 the suite is registered", read("scripts/check.ts").includes('"bug-lifecycle"'));
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nall bug-lifecycle checks passed" : `\n${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
