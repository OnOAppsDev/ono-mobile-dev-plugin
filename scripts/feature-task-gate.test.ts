/**
 * feature-task-gate.test.ts
 *
 * Pins DEV-16 B3a and DEV-41's task-level question gate: `task-state.ts` refuses to start, restart,
 * resume or complete a feature task unless the feature's planning is approved and current (as
 * feature-flow.ts decides it, content-bound through feature-approval.ts) and the task's question gate
 * passes (feature-questions.ts at `task:<id>`, sign-off strictness). Every feature write runs under the
 * feature lock; stopping and recording are never refused for approval or question reasons. Exercised
 * through the real CLIs, in real Git repositories — no hook is involved (the CLI boundary, B0 §5.5).
 *
 *   node --no-warnings scripts/feature-task-gate.test.ts
 */

import { spawnSync } from "child_process";
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync, unlinkSync } from "fs";
import { join, dirname } from "path";
import { FEATURE, FA, DD, TB, PLAN, CODE1, CODE2, TEST1, TEST_CMD, featureRepo, git, put, tmpRoot, readText, type FeatureRepo } from "./feature-fixture.ts";
import { contentFingerprint, approveFeature } from "./feature-approval.ts";
import { stateFilePath } from "./task-state.ts";
import { withFeatureLock } from "./lifecycle-lock.ts";
import { PLANNING_COMPLETE } from "./feature-task-gate.ts";

const HERE = import.meta.dirname ?? __dirname;
const REPO_ROOT = dirname(HERE);
let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}
const node = (script: string, args: string[]) => {
  const p = spawnSync(process.execPath, ["--no-warnings", join(HERE, script), ...args], { encoding: "utf-8" });
  try {
    return JSON.parse(p.stdout);
  } catch {
    return { status: "unparsed", stdout: p.stdout, stderr: p.stderr };
  }
};
const TS = (r: FeatureRepo, ...args: string[]) => node("task-state.ts", [...args, "--root", r.root, "--feature", FEATURE]);
const start = (r: FeatureRepo, task: string, mode = "start", bd = r.tb) => TS(r, "write", "--task", task, "--state", "in-progress", "--mode", mode, "--breakdown", bd, "--payload", '{"platform":"react"}');
const DT = { framework: "jest", required: true, testsChanged: [TEST1], justification: null, runs: [{ command: TEST_CMD, result: "pass" }], notRunReason: null };
const ACC = { applicable: false, reason: "fixture: accessibility is out of this suite's scope", standardIds: [], checks: [] };
function completePayload(task: string): string {
  const files = task === "T1" ? [CODE2, TEST1] : [CODE1];
  const crit = task === "T1" ? "useLogin submits the code and stores the session" : "The code screen matches the Figma frame and accepts six digits";
  return JSON.stringify({ platform: "react", filesChanged: files, standardIds: [], validation: [{ command: TEST_CMD, result: "pass" }], acceptanceCriteria: [{ criterion: crit, met: true }], developerTesting: DT, deviations: [], blockers: [], accessibility: ACC });
}
function code(r: FeatureRepo, task: string): void {
  if (task === "T1") {
    put(r.root, CODE2, "export function useLogin() { return 1; }\n");
    put(r.root, TEST1, "test('login', () => {});\n");
  } else put(r.root, CODE1, "export const LoginScreen = () => null;\n");
}
const complete = (r: FeatureRepo, task: string) => TS(r, "write", "--task", task, "--state", "complete", "--breakdown", r.tb, "--payload", completePayload(task));
const stop = (r: FeatureRepo, task: string, state: "failed" | "blocked") => TS(r, "write", "--task", task, "--state", state, "--breakdown", r.tb, "--payload", JSON.stringify({ platform: "react", blockers: [{ description: "fixture blocker" }] }));
const Q = (r: FeatureRepo, ...args: string[]) => node("feature-questions.ts", [...args, "--root", r.root, "--feature", FEATURE]);
const stateBytes = (r: FeatureRepo) => (existsSync(stateFilePath(r.root, FEATURE)) ? readFileSync(stateFilePath(r.root, FEATURE), "utf-8") : null);
const approve = (r: FeatureRepo, kind: "feature-analysis" | "dd" | "feature-plan", rel: string) => {
  const c = contentFingerprint(r.root, kind, join(r.root, rel));
  return c.ok ? approveFeature(r.root, kind, join(r.root, rel), { by: "dana", fingerprint: c.fingerprint }) : { ok: false, reasons: c.reasons };
};
const refusedWith = (x: any, reason: string) => x?.status === "refused" && x.reason === reason;
const show = (x: any) => JSON.stringify([x?.status, x?.reason, x?.flow_stage, String(x?.summary ?? "").slice(0, 220)]);

const TMP = tmpRoot("feature-task-gate-");
let n = 0;
const repo = (o: Parameters<typeof featureRepo>[2] = {}) => featureRepo(TMP, `r${++n}`, o);

try {
  /* ── A. approval and stale chain ─────────────────────────────────────── */
  {
    const r = repo();
    const s = start(r, "T1");
    check("A1 task start with the planning approved and current is written", s.status === "written" && s.runId === "T1-attempt-1", show(s));
    code(r, "T1");
    const c = complete(r, "T1");
    check("A1 …and completes", c.status === "written" && c.state === "complete", show(c));
  }
  {
    const r = repo({ fa: "draft" });
    const s = start(r, "T1");
    check("A2 task start without the required approvals is refused — PLANNING_NOT_APPROVED, the flow's stage and route, nothing written", refusedWith(s, "PLANNING_NOT_APPROVED") && s.flow_stage === "awaiting-approval" && stateBytes(r) === null && typeof s.route === "string", show(s));
  }
  {
    const r = repo({ legacy: true });
    const s = start(r, "T1");
    check("A3 a legacy (status-only) approval never authorises: refused, routed to reconfirmation", refusedWith(s, "PLANNING_NOT_APPROVED") && s.approval_request?.mode === "reconfirm", show(s));
  }
  {
    const r = repo({ only: ["tb"] });
    const s = start(r, "T1");
    check("A4 a breakdown with no planning chain at all is refused", s.status === "refused" && stateBytes(r) === null, show(s));
  }
  {
    // Resume after a material planning change: the Dev Plan's body moves — the plan set's approval is stale.
    const r = repo();
    start(r, "T1");
    put(r.root, PLAN, readText(r.root, PLAN).replace("Login.\n", "Login, now with a rate limit.\n"));
    const s = start(r, "T1", "resume");
    check("A5 resume after a Dev Plan change is refused: the plan set awaits approval again", refusedWith(s, "PLANNING_NOT_APPROVED") && s.flow_stage === "awaiting-approval" && s.approval_request?.kind === "feature-plan", show(s));
    const c = complete(r, "T1");
    check("A6 completion with the stale plan-set approval is refused", refusedWith(c, "PLANNING_NOT_APPROVED"), show(c));
    const a = approve(r, "feature-plan", TB);
    const s2 = start(r, "T1", "resume");
    check("A7 after the human re-approves the plan set, resume proceeds", a.ok === true && s2.status === "written", show(s2));
  }
  {
    // A Detailed Design change: the breakdown was generated from the old Design — regenerate first (B2 order).
    const r = repo();
    put(r.root, DD, readText(r.root, DD).replace("- AC1: the code screen accepts six digits.", "- AC1: the code screen accepts eight digits."));
    const s = start(r, "T1");
    check("A8 a Detailed Design change: refused at the Design's own approval first", refusedWith(s, "PLANNING_NOT_APPROVED") && s.flow_stage === "awaiting-approval" && s.approval_request?.kind === "dd", show(s));
    const a = approve(r, "dd", DD);
    const s2 = start(r, "T1");
    check("A8 …re-approved, the breakdown built from the old Design is regenerated first (upstream-stale, /dev-feature-start) — never re-approved as it is", a.ok === true && refusedWith(s2, "PLANNING_NOT_APPROVED") && s2.flow_stage === "upstream-stale" && /dev-feature-start/.test(JSON.stringify(s2.next_command ?? s2.route)), show(s2));
  }
  {
    // An Analysis change: the Design waits for regeneration or approval before anything below it.
    const r = repo();
    put(r.root, FA, readText(r.root, FA).replace("Sign in with email and a one-time code.", "Sign in with email, a one-time code or a passkey."));
    const s = start(r, "T1");
    check("A9 a Feature Analysis change: refused at the analysis's own approval, before anything downstream", refusedWith(s, "PLANNING_NOT_APPROVED") && s.flow_stage === "awaiting-approval" && s.approval_request?.kind === "feature-analysis", show(s));
  }
  {
    // A Task Breakdown change (a task row reworded).
    const r = repo();
    put(r.root, TB, readText(r.root, TB).replace("useLogin submits the code and stores the session", "useLogin submits the code, stores the session and retries once"));
    const s = start(r, "T1");
    check("A10 a Task Breakdown change: refused, the plan set awaits approval", refusedWith(s, "PLANNING_NOT_APPROVED") && s.approval_request?.kind === "feature-plan", show(s));
  }
  {
    // LF → CRLF only (a real core.autocrlf checkout of every planning document): no false refusal.
    const r = repo();
    git(r.root, "config", "core.autocrlf", "true");
    for (const f of [FA, DD, TB, PLAN]) unlinkSync(join(r.root, f));
    git(r.root, "checkout", "--", ".");
    const crlf = [FA, DD, TB, PLAN].every((f) => readFileSync(join(r.root, f), "latin1").includes("\r\n"));
    const s = start(r, "T1");
    check("A11 a line-ending-only conversion (real autocrlf checkout) is not a planning change: start proceeds", crlf && s.status === "written", show(s));
  }
  {
    // The run's breakdown must be the feature's own approved breakdown.
    const r = repo();
    const other = repo();
    const a = start(r, "T1", "start", join(r.root, DD));
    const b = start(r, "T1", "start", other.tb);
    put(r.root, "docs/login/copy-task-breakdown.md", readText(r.root, TB));
    const c = start(r, "T1", "start", join(r.root, "docs/login/copy-task-breakdown.md"));
    check("A12 --breakdown naming the Design is refused (FEATURE_PLAN_MISMATCH)", refusedWith(a, "FEATURE_PLAN_MISMATCH"), show(a));
    check("A12 --breakdown outside the repository is refused", refusedWith(b, "FEATURE_PLAN_MISMATCH"), show(b));
    check("A12 an unapproved copy of the breakdown is never the approved one (refused: the feature's breakdown is now ambiguous)", c.status === "refused" && ["FEATURE_PLAN_MISMATCH", "AMBIGUOUS"].includes(c.reason), show(c));
    check("A12 nothing was written by any of them", stateBytes(r) === null);
    // The same breakdown named through a symbolic link to the repository is the same file.
    const r2 = repo();
    const link = join(TMP, `link-${n}`);
    symlinkSync(r2.root, link, "dir");
    const viaLink = start(r2, "T1", "start", join(link, TB));
    check("A13 the breakdown named through a symbolic link to the repository is accepted (compared by real path)", viaLink.status === "written", show(viaLink));
  }

  /* ── B. questions and affected work ───────────────────────────────────── */
  const add = (r: FeatureRepo, stage: string, extra: string[] = []) => Q(r, "add", "--question", `Gate question for ${stage}?`, "--group", "product", "--needed-before", stage, "--source", "implementation walkthrough", "--by", "claude", ...extra);
  const hashOf = (r: FeatureRepo, id: string) => (Q(r, "list").questions ?? []).find((q: any) => q.id === id)?.question_hash;
  {
    const r = repo();
    add(r, "implementation");
    const s1 = start(r, "T1"), s2 = start(r, "T2");
    check("B1 an open implementation-stage question blocks every task (QUESTIONS_BLOCKING_TASK)", refusedWith(s1, "QUESTIONS_BLOCKING_TASK") && refusedWith(s2, "QUESTIONS_BLOCKING_TASK") && s1.questions_gate?.blocking?.includes("Q1"), show(s1));
    check("B1 …nothing was written", stateBytes(r) === null);
  }
  {
    const r = repo();
    add(r, "task:T2");
    const s1 = start(r, "T1");
    const s2 = start(r, "T2");
    check("B2 a task:T2 question leaves T1 eligible", s1.status === "written", show(s1));
    check("B2 …and stops T2", refusedWith(s2, "QUESTIONS_BLOCKING_TASK") && s2.questions_gate.stage === "task:T2", show(s2));
  }
  {
    // A blocker discovered during an active task: recorded through the helper, the task stopped, progress kept.
    const r = repo();
    start(r, "T1");
    TS(r, "checkpoint", "--task", "T1", "--run", "T1-attempt-1", "--kind", "plan", "--breakdown", r.tb, "--payload", JSON.stringify({ steps: [{ id: "s1", description: "hook", files: [CODE2] }] }));
    const before = stateBytes(r);
    const q = add(r, "task:T1");
    const resumeNow = start(r, "T1", "resume");
    code(r, "T1");
    const completeNow = complete(r, "T1");
    const blocked = stop(r, "T1", "blocked");
    const after = JSON.parse(stateBytes(r) ?? "{}");
    check("B3 a blocker found mid-task is recorded through the helper", q.ok === true && q.id === "Q1", JSON.stringify(q));
    check("B3 …resume of the task is refused while it blocks", refusedWith(resumeNow, "QUESTIONS_BLOCKING_TASK"), show(resumeNow));
    check("B3 …completion is refused while it blocks (task completion with a blocker)", refusedWith(completeNow, "QUESTIONS_BLOCKING_TASK"), show(completeNow));
    check("B3 …recording blocked is never refused, and the run's checkpoints are kept", blocked.status === "written" && before !== null && JSON.stringify(after.tasks?.T1?.execution?.checkpoints ?? after.tasks?.T1?.checkpoints ?? null) !== "null", show(blocked));
  }
  {
    // Mandatory questions: a risk acceptance is refused, so the task stays blocked.
    const r = repo();
    add(r, "implementation", ["--mandatory"]);
    const acc = Q(r, "accept", "--id", "Q1", "--by", "dana", "--reason", "ship it", "--assumption", "it is fine", "--expect", hashOf(r, "Q1"));
    const s = start(r, "T1");
    check("B4 a mandatory question cannot be accepted as a risk (QUESTION_NOT_ACCEPTABLE)", acc.ok === false && acc.code === "QUESTION_NOT_ACCEPTABLE", JSON.stringify(acc));
    check("B4 …and the task stays blocked", refusedWith(s, "QUESTIONS_BLOCKING_TASK"), show(s));
  }
  {
    // An accepted risk lets the task start; a changed question does not inherit the acceptance.
    const r = repo();
    add(r, "implementation");
    const acc = Q(r, "accept", "--id", "Q1", "--by", "dana", "--reason", "decide in QA", "--assumption", "default copy is fine", "--expect", hashOf(r, "Q1"));
    const s = start(r, "T1");
    check("B5 a person's accepted risk satisfies the question's own task gate", acc.ok === true && s.status === "written", show(s));
    const qp = join(r.root, `docs/${FEATURE}-open-questions.md`);
    writeFileSync(qp, readFileSync(qp, "utf-8").replace("- needed_before: implementation", "- needed_before: design, implementation"));
    const s2 = start(r, "T1", "resume");
    check("B5 the question changed after acceptance: the task is refused again (stale acceptance or integrity)", refusedWith(s2, "QUESTIONS_BLOCKING_TASK") && (s2.questions_gate.reasons ?? []).some((x: any) => ["QUESTION_ACCEPTANCE_STALE", "QUESTIONS_INVALID"].includes(x.code)), show(s2));
  }
  {
    // An answer that changes the plan must be in it (sign-off strictness); a changed answer stales the binding.
    const r = repo();
    add(r, "implementation");
    const ans = Q(r, "answer", "--id", "Q1", "--by", "dana", "--via", "stakeholder", "--impact", "plan", "--answer", "Use a six-digit code.", "--expect", hashOf(r, "Q1"));
    const s = start(r, "T1");
    check("B6 an answer with impact on the plan, not yet incorporated: refused (QUESTION_NOT_INCORPORATED)", ans.ok === true && refusedWith(s, "QUESTIONS_BLOCKING_TASK") && s.questions_gate.reasons.some((x: any) => x.code === "QUESTION_NOT_INCORPORATED"), show(s));
    const token = s.questions_gate.reasons.find((x: any) => x.code === "QUESTION_NOT_INCORPORATED")?.token ?? "";
    put(r.root, TB, readText(r.root, TB) + `\n${token}\n`);
    const s2 = start(r, "T1");
    check("B6 incorporated: the plan set now needs approval again (content-bound)", refusedWith(s2, "PLANNING_NOT_APPROVED"), show(s2));
    approve(r, "feature-plan", TB);
    const s3 = start(r, "T1");
    check("B6 re-approved with the answer in it: the task starts", s3.status === "written", show(s3));
    Q(r, "reopen", "--id", "Q1", "--by", "dana", "--reason", "legal changed it", "--expect", hashOf(r, "Q1"));
    Q(r, "answer", "--id", "Q1", "--by", "dana", "--via", "stakeholder", "--impact", "plan", "--answer", "Use an eight-digit code.", "--expect", hashOf(r, "Q1"));
    const s4 = start(r, "T1", "resume");
    check("B7 the answer changed: the plan's token binds the old answer — refused (QUESTION_BINDING_STALE)", refusedWith(s4, "QUESTIONS_BLOCKING_TASK") && s4.questions_gate.reasons.some((x: any) => x.code === "QUESTION_BINDING_STALE"), show(s4));
  }
  {
    const r = repo();
    put(r.root, `docs/${FEATURE}-open-questions.md`, "# Open questions\n\n- Is offline mode in scope?\n");
    const s = start(r, "T1");
    check("B8 an unmanaged questions file refuses a task start (import first)", refusedWith(s, "QUESTIONS_BLOCKING_TASK") && s.questions_gate.reasons.some((x: any) => x.code === "QUESTIONS_UNMANAGED"), show(s));
    const r2 = repo();
    add(r2, "release");
    const qp = join(r2.root, `docs/${FEATURE}-open-questions.md`);
    writeFileSync(qp, readFileSync(qp, "utf-8") + "\n- an unfiled note someone appended\n");
    const s2 = start(r2, "T1");
    check("B8 unfiled items refuse a task start (classify first)", refusedWith(s2, "QUESTIONS_BLOCKING_TASK") && s2.questions_gate.reasons.some((x: any) => x.code === "QUESTIONS_UNFILED"), show(s2));
    const r3 = repo();
    add(r3, "release");
    git(r3.root, "add", "-A");
    git(r3.root, "commit", "-qm", "questions");
    unlinkSync(join(r3.root, `docs/${FEATURE}-open-questions.md`));
    const s3 = start(r3, "T1");
    check("B8 a tracked questions file deleted from the working tree refuses (QUESTIONS_MISSING) — deleting never clears questions", refusedWith(s3, "QUESTIONS_BLOCKING_TASK") && s3.questions_gate.reasons.some((x: any) => x.code === "QUESTIONS_MISSING"), show(s3));
    const r4 = repo();
    add(r4, "release");
    const qp4 = join(r4.root, `docs/${FEATURE}-open-questions.md`);
    writeFileSync(qp4, readFileSync(qp4, "utf-8").replace("- status: open", "- status: withdrawn"));
    const s4 = start(r4, "T1");
    check("B8 a hand-edited question record refuses (QUESTIONS_INVALID)", refusedWith(s4, "QUESTIONS_BLOCKING_TASK") && s4.questions_gate.reasons.some((x: any) => x.code === "QUESTIONS_INVALID"), show(s4));
    const r5 = repo();
    add(r5, "release");
    check("B9 a question needed only before release does not block a task", start(r5, "T1").status === "written");
  }

  /* ── C. stopping, recording and recovery ──────────────────────────────── */
  {
    const r = repo();
    start(r, "T1");
    put(r.root, DD, readText(r.root, DD).replace("six digits", "eight digits"));
    add(r, "implementation");
    const cp = TS(r, "checkpoint", "--task", "T1", "--run", "T1-attempt-1", "--kind", "plan", "--breakdown", r.tb, "--payload", JSON.stringify({ steps: [{ id: "s1", description: "hook", files: [CODE2] }] }));
    const f = stop(r, "T1", "failed");
    const ab = TS(r, "abandon", "--task", "T1", "--run", "T1-attempt-1", "--reason", "re-planning", "--breakdown", r.tb);
    check("C1 with a stale chain and a blocking question, a checkpoint is still recorded", cp.status === "written", show(cp));
    check("C1 …failed is still recorded", f.status === "written", show(f));
    check("C1 …and recovery (abandon) is never refused for approval or question reasons", ab.status !== "refused" || !["PLANNING_NOT_APPROVED", "QUESTIONS_BLOCKING_TASK"].includes(ab.reason), show(ab));
  }

  /* ── D. the lock ──────────────────────────────────────────────────────── */
  {
    const r = repo();
    const held = withFeatureLock(r.root, FEATURE, "test holder", () => ({ s: start(r, "T1"), b: stop(r, "T1", "blocked") })) as any;
    check("D1 another process holding the feature lock: start is refused LOCK_BUSY, nothing written", refusedWith(held.s, "LOCK_BUSY") && stateBytes(r) === null, show(held.s));
    check("D1 …stopping writes take the same lock (no lost update), refused only as LOCK_BUSY", refusedWith(held.b, "LOCK_BUSY"), show(held.b));
    const after = start(r, "T1");
    check("D1 the lock is released afterwards: start proceeds", after.status === "written", show(after));
  }

  /* ── E. read-only verdicts and the gate's boundaries ──────────────────── */
  {
    const r = repo();
    start(r, "T1");
    add(r, "implementation");
    const rs = TS(r, "resume", "--task", "T1", "--breakdown", r.tb);
    check("E1 the read-only resume verdict carries the gate's verdict (informational, never authorising)", rs.implementation_gate?.allowed === false && rs.implementation_gate?.reason === "QUESTIONS_BLOCKING_TASK", JSON.stringify(rs.implementation_gate));
    const before = stateBytes(r);
    const g = node("feature-task-gate.ts", ["check", "--root", r.root, "--feature", FEATURE, "--task", "T1", "--breakdown", r.tb]);
    const g2 = node("feature-task-gate.ts", ["check", "--root", r.root, "--feature", FEATURE, "--task", "T2", "--breakdown", r.tb]);
    check("E2 feature-task-gate.ts check gives the task's verdict read-only (the same reasons task-state applies), writing nothing", g.allowed === false && g.reason === "QUESTIONS_BLOCKING_TASK" && g.questions_gate?.blocking?.includes("Q1") && g2.allowed === false && stateBytes(r) === before, JSON.stringify([g.allowed, g.reason]));
    const q = Q(r, "gate", "--stage", "task:T1");
    check("E2 feature-questions.ts gate points a task boundary to that check (never a partial verdict)", q.ok === false && q.code === "STAGE_TASK", JSON.stringify(q));
  }
  {
    check("E3 the planning-complete stages are exactly the flow's post-approval stages", JSON.stringify([...PLANNING_COMPLETE].sort()) === JSON.stringify(["block-verification-required", "dependencies-blocked", "implementation", "pre-pr-required", "ready-for-pr", "review-blocking", "review-required"]));
    const src = readFileSync(join(HERE, "feature-task-gate.ts"), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    check("E4 the gate never reads a document's status field, and never writes", !/\.status\s*===\s*"approved"|fm\.status|writeFileSync|writeAtomic/.test(src));
    const hook = readFileSync(join(REPO_ROOT, "hooks/require-approval-before-code.sh"), "utf-8");
    check("E5 D-q4: the code-edit hook still never reads questions", !/open-questions|feature-questions/.test(hook));
    const bugGate = readFileSync(join(HERE, "task-state.ts"), "utf-8");
    check("E6 bug work still routes to bug-task-gate.ts, feature work to feature-task-gate.ts", /if \(!isBugWork\(feature\)\) \{[\s\S]{0,200}feature-task-gate\.ts[\s\S]{0,300}bug-task-gate\.ts/.test(bugGate) && /feature-task-gate\.ts/.test(bugGate));
  }
  {
    const contract = readFileSync(join(REPO_ROOT, "docs/task-state-contract.md"), "utf-8");
    check("R1 the contract documents the feature task gate", /feature-task-gate\.ts/.test(contract) && /PLANNING_NOT_APPROVED/.test(contract) && /QUESTIONS_BLOCKING_TASK/.test(contract));
    check("R2 the suite is registered", readFileSync(join(HERE, "check.ts"), "utf-8").includes('"feature-task-gate"'));
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nall feature-task-gate checks passed" : `\n${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
