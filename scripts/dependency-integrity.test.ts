/**
 * dependency-integrity.test.ts — 0.9.9 dependency integrity (Boris, 2026-12-27; discovery § 15).
 *
 *   P   the depends-on reader: every part is a task id, a valid range (expanded) or a reported problem —
 *       never silently dropped (`T38, T39–T50` was read as `T38`).
 *   G   the whole graph at planning approval: unreadable parts, ids with no row, self-dependencies and
 *       cycles refuse the Dev Plan / Task Breakdown approval (TASK_DEPENDENCY_INVALID).
 *   F   feature work, through the real task-state CLI: start, restart and complete are refused until the
 *       transitive closure is proven (walkDependencies, now wired); a hand-written human-attested
 *       completion is accepted for ordering and listed; the Feature Flow never offers such a task.
 *   L   a plan approved before 0.9.9 with an unreadable declaration: never rewritten, its approval still
 *       verifies, only the affected task is stopped, with the exact part and the route.
 *   R   Boris's range: the acceptance task waits for every task of `T39–T50`.
 *   B   bug work: the same verdict at the bug gate; the plan validator refuses unreadable parts.
 *
 *   node --no-warnings scripts/dependency-integrity.test.ts
 */

import { spawnSync } from "child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { FEATURE, TB, CODE1, CODE2, TEST1, TEST_CMD, featureRepo, put, git, tmpRoot, type FeatureRepo } from "./feature-fixture.ts";
import { contentFingerprint, verifyFeatureApproval, approveFeature } from "./feature-approval.ts";
import { rewriteFrontmatterValues } from "./approval-core.ts";
import { breakdownDependencyProblems, dependencyVerdict, parseDependsOn, readDependsOn, readTaskState, stateFilePath } from "./task-state.ts";
import { featureStatus } from "./feature-flow.ts";
import { approvePlanningSet } from "./feature-planning.ts";
import { FA } from "./feature-fixture.ts";
import { validateBugWorkPlan } from "./bug-work-plan.ts";
import { approveThroughHistory } from "./bug-fixture.ts";
import { bugTaskPrecondition } from "./bug-task-gate.ts";

const HERE = import.meta.dirname ?? __dirname;
let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}
const show = (x: unknown) => JSON.stringify(x).slice(0, 400);
const node = (script: string, args: string[]) => {
  const p = spawnSync(process.execPath, ["--no-warnings", join(HERE, script), ...args], { encoding: "utf-8" });
  try { return JSON.parse(p.stdout); } catch { return { status: "unparsed", stdout: p.stdout, stderr: p.stderr }; }
};
const TS = (r: FeatureRepo, ...args: string[]) => node("task-state.ts", [...args, "--root", r.root, "--feature", FEATURE]);
const start = (r: FeatureRepo, task: string, mode = "start") => TS(r, "write", "--task", task, "--state", "in-progress", "--mode", mode, "--breakdown", r.tb, "--payload", '{"platform":"react"}');
const DT = { framework: "jest", required: true, testsChanged: [TEST1], justification: null, runs: [{ command: TEST_CMD, result: "pass" }], notRunReason: null };
const ACC = { applicable: false, reason: "fixture: accessibility is out of this suite's scope", standardIds: [], checks: [] };
const CRIT: Record<string, string> = { T1: "useLogin submits the code and stores the session", T2: "The code screen matches the Figma frame and accepts six digits" };
const FILES: Record<string, string[]> = { T1: [CODE2, TEST1], T2: [CODE1] };
function code(r: FeatureRepo, task: string): void {
  if (task === "T1") { put(r.root, CODE2, "export function useLogin() { return 1; }\n"); put(r.root, TEST1, "test('login', () => {});\n"); }
  else if (task === "T2") put(r.root, CODE1, "export const LoginScreen = () => null;\n");
  else put(r.root, `src/login/${task}.ts`, `export const ${task} = 1;\n`);
}
const complete = (r: FeatureRepo, task: string) => TS(r, "write", "--task", task, "--state", "complete", "--breakdown", r.tb, "--payload", JSON.stringify({
  platform: "react", filesChanged: FILES[task] ?? [`src/login/${task}.ts`], standardIds: [], validation: [{ command: TEST_CMD, result: "pass" }],
  acceptanceCriteria: [{ criterion: CRIT[task] ?? `${task} works`, met: true }], developerTesting: DT, deviations: [], blockers: [], accessibility: ACC,
}));
const doTask = (r: FeatureRepo, task: string) => { const s = start(r, task); code(r, task); const c = complete(r, task); return { s, c }; };
const editStore = (r: FeatureRepo, task: string, patch: Record<string, unknown>) => {
  const p = stateFilePath(r.root, FEATURE);
  const j = JSON.parse(readFileSync(p, "utf-8"));
  Object.assign(j.tasks[task], patch);
  writeFileSync(p, JSON.stringify(j, null, 2) + "\n");
};
/** The breakdown's table with extra rows (and optionally T2's depends-on replaced). */
function withRows(r: FeatureRepo, rows: string[], t2Deps?: string): void {
  let t = readFileSync(r.tb, "utf-8");
  if (t2Deps !== undefined) t = t.replace(/^(\| T2 \|[^|]*\|[^|]*\|[^|]*\|)\s*T1\s*\|/m, `$1 ${t2Deps} |`);
  const lines = t.split("\n");
  const last = lines.map((l, i) => (/^\| T[0-9]+ \|/.test(l) ? i : -1)).filter((i) => i >= 0).pop() as number;
  lines.splice(last + 1, 0, ...rows);
  writeFileSync(r.tb, lines.join("\n"));
}
/** Approve the plan set the way 0.9.8 did — the same frontmatter fields, without 0.9.9's dependency check. */
function approveAs098(r: FeatureRepo): void {
  const c = contentFingerprint(r.root, "feature-plan", r.tb) as any;
  for (const m of c.members) {
    const values: Record<string, string> = { status: "approved", approved_by: "dana", approved_fingerprint: c.fingerprint };
    if (c.upstream) values.approved_upstream = c.upstream.fingerprint;
    const rw = rewriteFrontmatterValues(m.buf, values, { insertAfter: "status" }) as any;
    if (!rw.ok) throw new Error(rw.message);
    writeFileSync(m.abs, rw.buf);
  }
  git(r.root, "add", "-A");
  git(r.root, "commit", "-qm", "planning approved under 0.9.8");
}
const row = (id: string, deps: string) => `| ${id} | ${id} step | react | \`src/login/${id}.ts\` | ${deps} | S | ${id} works |`;

const TMP = tmpRoot("dep-integrity-");
let k = 0;
const fresh = () => featureRepo(TMP, `r${++k}`);

try {
  /* ── P. the reader ─────────────────────────────────────────────────────── */
  {
    const R = (c: string) => readDependsOn(c);
    const range = Array.from({ length: 12 }, (_, i) => `T${39 + i}`);
    check("P1 Boris's cell: `T38, T39–T50` → T38 and T39…T50 (nothing dropped)", JSON.stringify(R("T38, T39–T50").ids) === JSON.stringify(["T38", ...range]) && R("T38, T39–T50").problems.length === 0, show(R("T38, T39–T50")));
    check("P1 parseDependsOn (the existing API) returns the same expanded ids", JSON.stringify(parseDependsOn("T38, T39–T50")) === JSON.stringify(["T38", ...range]));
    for (const [cell, n] of [["T39-T50", 12], ["T39—T50", 12], ["T39 – T50", 12], ["T39 - T50", 12], ["T2–T2", 1]] as const) check(`P2 range ${JSON.stringify(cell)} expands to ${n} ids`, R(cell).ids.length === n && R(cell).problems.length === 0, show(R(cell)));
    for (const cell of ["T39..T50", "T1/T2", "T1:T2", "TBD", "T 3", "see T4", "T1 (partial)"]) {
      const d = R(cell);
      check(`P3 ${JSON.stringify(cell)} → a reported problem, never silently empty`, d.problems.length > 0, show(d));
    }
    check("P3 `T1 to T3` keeps T1 and T3 and reports `to` (T2 is never silently lost)", JSON.stringify(R("T1 to T3").ids) === '["T1","T3"]' && R("T1 to T3").problems.some((p) => p.includes('"to"')));
    check("P4 reversed range `T5-T2` → problem naming the fix", R("T5-T2").ids.length === 0 && /reversed range — write T2–T5/.test(R("T5-T2").problems[0]));
    check("P4 mixed prefixes `T1–C3` → problem", /mixes prefixes/.test(R("T1–C3").problems[0] ?? ""));
    check("P4 fix-cycle range `C1-C3` → problem; `C2-T1` stays one id", /fix-cycle/.test(R("C1-C3").problems[0] ?? "") && JSON.stringify(R("C2-T1, T3").ids) === '["C2-T1","T3"]');
    check("P4 an implausibly long range is refused, not expanded", R("T1-T9999").ids.length === 0 && /at most 500/.test(R("T1-T9999").problems[0]));
    check("P5 separators: commas, semicolons, spaces, `and`, `&`", JSON.stringify(R("T1; T2 and T3 & T4,T5").ids) === '["T1","T2","T3","T4","T5"]' && R("T1; T2 and T3 & T4,T5").problems.length === 0);
    check("P5 `—`, `-`, `none` and empty are no dependencies", ["—", "-", "none", "", "`—`"].every((c) => R(c).ids.length === 0 && R(c).problems.length === 0));
    // Review 0.9.9: what pre-0.9.9 plans wrote for "none" stays "none" (legacy approved plans keep working).
    check("P5 `–`, `N/A`, `n/a`, `None.`, `none (independent)` are no dependencies", ["–", "N/A", "n/a", "None.", "none (independent)"].every((c) => R(c).ids.length === 0 && R(c).problems.length === 0), show(["–", "N/A", "None.", "none (independent)"].map(R)));
    check("P5 …but `none, T3` is not silently none", R("none, T3").problems.length > 0 || R("none, T3").ids.includes("T3"));
    check("P6 zero-padded ranges keep their width (`T01–T03` → T01, T02, T03)", JSON.stringify(R("T01–T03").ids) === '["T01","T02","T03"]', show(R("T01–T03")));
  }

  /* ── G. the graph at planning approval ─────────────────────────────────── */
  {
    const tb = (rows: string[]) => `| id | description | platform | files touched | depends-on | size | acceptance criteria |\n|---|---|---|---|---|---|---|\n${rows.join("\n")}\n`;
    check("G1 a sound graph (with a range) has no problem", breakdownDependencyProblems(tb([row("T1", "—"), row("T2", "T1"), row("T3", "T1–T2")])).length === 0);
    const g = breakdownDependencyProblems(tb([row("T1", "T9"), row("T2", "T2"), row("T3", "T4"), row("T4", "T3"), row("T5", "TBD")]));
    check("G2 an id with no row", g.some((x) => x === "T1 depends on T9, which has no row in the breakdown"), show(g));
    check("G2 a self-dependency", g.some((x) => x === "T2 depends on itself"), show(g));
    check("G2 a cycle, with its path", g.some((x) => /dependency cycle: T3 → T4 → T3/.test(x)), show(g));
    check("G2 an unreadable part, named", g.some((x) => x.startsWith("T5:") && x.includes('"TBD"')), show(g));
    // Review 0.9.9 (P1): a duplicate row never silently replaces the first row's dependencies.
    const dup = breakdownDependencyProblems(tb([row("T1", "—"), row("T2", "—"), row("T3", "T1, T2"), row("T3", "—")]));
    check("G2 a duplicated task row is a problem (one row per task)", dup.some((x) => /T3 appears more than once/.test(x)), show(dup));

    const r = fresh();
    withRows(r, [row("T3", "T1..T2")]);
    git(r.root, "add", "-A"); git(r.root, "commit", "-qm", "edit");
    const c = contentFingerprint(r.root, "feature-plan", r.tb) as any;
    const a = approveFeature(r.root, "feature-plan", r.tb, { by: "dana", fingerprint: c.fingerprint });
    check("G3 the Dev Plan / Task Breakdown approval refuses an invalid graph (TASK_DEPENDENCY_INVALID), naming the part", a.ok === false && a.code === "TASK_DEPENDENCY_INVALID" && /T3: "T1\.\.T2"/.test(a.reason ?? a.error), show(a));
    const wa = node("work-approval.ts", ["approve", r.tb, "--kind", "feature-plan", "--by", "dana", "--fingerprint", c.fingerprint, "--root", r.root]);
    check("G3 …through the approval CLI as well", wa.ok === false && wa.code === "TASK_DEPENDENCY_INVALID", show(wa));
    const v = verifyFeatureApproval(r.root, "feature-plan", r.tb);
    check("G3 …and nothing was approved", v.status !== "approved", v.status);
  }

  /* ── G4. the one planning approval (the set): refused before any member is approved ── */
  {
    const r = featureRepo(TMP, `r${++k}`, { fa: "proposed", dd: "draft", tb: "draft", plan: "draft" });
    withRows(r, [row("T3", "T1/T2")]);
    git(r.root, "add", "-A"); git(r.root, "commit", "-qm", "edit");
    const q = featureStatus({ root: r.root, feature: FEATURE }).approval_request;
    check("G4 fixture: one planning-set approval is offered", q?.kind === "feature-planning" && /sha256:/.test(q?.approval_fingerprint ?? q?.command ?? ""), show(q));
    const fp = q?.approval_fingerprint ?? /--fingerprint (sha256:[0-9a-f]{64})/.exec(q?.command ?? "")?.[1];
    const a = approvePlanningSet(r.tb, { by: "dana", fingerprint: fp, root: r.root });
    check("G4 the planning-set approval refuses an invalid graph (TASK_DEPENDENCY_INVALID)", a.ok === false && a.code === "TASK_DEPENDENCY_INVALID", show(a));
    check("G4 …and approved nothing — not even the Feature Analysis", verifyFeatureApproval(r.root, "feature-analysis", join(r.root, FA)).status !== "approved");
  }

  /* ── F. feature gates and routing ──────────────────────────────────────── */
  {
    const r = fresh();
    const s2 = start(r, "T2");
    check("F1 starting T2 before its dependency T1 is refused (DEPENDENCIES_NOT_PROVEN), with the path", s2.status === "refused" && s2.reason === "DEPENDENCIES_NOT_PROVEN" && /T2 → T1 \(unproven\)/.test(s2.summary), show(s2));
    check("F1 …and nothing was written to the store", !readTaskState(r.root, FEATURE, r.tb).tasks.T2 || readTaskState(r.root, FEATURE, r.tb).tasks.T2.state === "unknown");
    const st = featureStatus({ root: r.root, feature: FEATURE });
    check("F2 the Feature Flow offers T1, never T2", st.stage === "implementation" && st.next_task === "T1", show(st));
    const t1 = doTask(r, "T1");
    check("F3 T1 runs and completes (no dependencies)", t1.s.status === "written" && t1.c.status === "written", show(t1));
    const s2b = start(r, "T2");
    check("F3 once T1 is proven, T2 starts", s2b.status === "written", show(s2b));
    // T1 hand-edited to not complete: completing T2 is refused (premature completion).
    editStore(r, "T1", { state: "blocked" });
    code(r, "T2");
    const c2 = complete(r, "T2");
    check("F4 completing T2 while T1 is no longer complete is refused (DEPENDENCIES_NOT_PROVEN)", c2.status === "refused" && c2.reason === "DEPENDENCIES_NOT_PROVEN", show(c2));
    const rs = start(r, "T2", "restart");
    check("F4 …and so is a new attempt (restart)", rs.status === "refused" && rs.reason === "DEPENDENCIES_NOT_PROVEN", show(rs));
    // A person's hand-written attestation: accepted for ordering, never as verification.
    editStore(r, "T1", { state: "complete", provenance: "human-attested" });
    const dv = dependencyVerdict(readTaskState(r.root, FEATURE, r.tb).tasks, "T2");
    check("F5 a human-attested completion is accepted for ordering and listed as an attestation", dv.ok === true && JSON.stringify(dv.attested) === '["T1"]', show(dv));
    const c2b = complete(r, "T2");
    check("F5 …so T2 completes", c2b.status === "written", show(c2b));
    check("F5 …while T1 is still not deterministic proof", readTaskState(r.root, FEATURE, r.tb).tasks.T1.deterministicProof === false);
    const resume = TS(r, "resume", "--task", "T2", "--breakdown", r.tb);
    check("F6 the read-only resume verdict still runs", typeof resume.status === "string", show(resume));
  }

  /* ── L. a plan approved before 0.9.9 with an unreadable declaration ────── */
  {
    const r = featureRepo(TMP, `r${++k}`, { tb: "draft", plan: "draft" });
    withRows(r, [], "TBD");
    approveAs098(r);
    const before = readFileSync(r.tb);
    check("L1 the 0.9.8 approval verifies under 0.9.9 (never invalidated, never rewritten)", verifyFeatureApproval(r.root, "feature-plan", r.tb).status === "approved");
    const t1 = doTask(r, "T1");
    check("L2 an unaffected task still runs", t1.c.status === "written", show(t1));
    const s = start(r, "T2");
    check("L3 the affected task is refused with the exact part and the route (DEPENDENCY_DECLARATION_INVALID)", s.status === "refused" && s.reason === "DEPENDENCY_DECLARATION_INVALID" && s.summary.includes('"TBD"') && /dev-feature-start/.test(s.route), show(s));
    const st = featureStatus({ root: r.root, feature: FEATURE });
    check("L4 the Feature Flow stops at dependencies-blocked with the diagnostics and /dev-feature-start", st.stage === "dependencies-blocked" && (st.dependency_problems ?? []).some((p: any) => p.reason === "unreadable") && st.next_command?.skill?.includes("dev-feature-start") && st.message.includes('"TBD"'), show(st));
    check("L5 the approved breakdown's bytes are unchanged by every read and refusal", readFileSync(r.tb).equals(before));
    check("L5 …and its approval still verifies", verifyFeatureApproval(r.root, "feature-plan", r.tb).status === "approved");
  }

  /* ── D. a duplicated row in an approved (pre-0.9.9) plan: the task is stopped, never freed ── */
  {
    const r = featureRepo(TMP, `r${++k}`, { tb: "draft", plan: "draft" });
    withRows(r, [row("T3", "T1, T2"), row("T3", "—")]);
    approveAs098(r);
    const s3 = start(r, "T3");
    check("D1 the duplicated T3 is refused (DEPENDENCY_DECLARATION_INVALID), never started on the second row's `—`", s3.status === "refused" && s3.reason === "DEPENDENCY_DECLARATION_INVALID" && /more than once/.test(s3.summary), show(s3));
    const ck = node("feature-task-gate.ts", ["check", "--root", r.root, "--feature", FEATURE, "--task", "T3", "--breakdown", r.tb]);
    check("D2 the read-only gate check carries dependency_problems", ck.allowed === false && Array.isArray(ck.dependency_problems) && ck.dependency_problems.length > 0, show(ck));
  }

  /* ── R. Boris's range ─────────────────────────────────────────────────── */
  {
    const r = featureRepo(TMP, `r${++k}`, { tb: "draft", plan: "draft" });
    withRows(r, [row("T3", "T1"), row("T4", "T1"), row("T5", "T2, T3–T4")]);
    approveAs098(r);
    for (const t of ["T1", "T2", "T3"]) { const x = doTask(r, t); if (x.c.status !== "written") throw new Error(`fixture ${t}: ${show(x)}`); }
    const s5 = start(r, "T5");
    check("R1 `T2, T3–T4`: T5 waits for T4 (inside the range) — before 0.9.9 it would have started", s5.status === "refused" && s5.reason === "DEPENDENCIES_NOT_PROVEN" && /T5 → T4/.test(s5.summary), show(s5));
    const st = featureStatus({ root: r.root, feature: FEATURE });
    check("R1 the Feature Flow offers T4, not T5", st.next_task === "T4", show(st));
    doTask(r, "T4");
    check("R2 with every task of the range complete, T5 starts", start(r, "T5").status === "written");
  }

  /* ── B. bug work ──────────────────────────────────────────────────────── */
  {
    const PLAN = readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle1.md"), "utf-8");
    const bad = PLAN.replace(/^(\| T2 \|[^|]*\|[^|]*\|[^|]*\|)\s*T1\s*\|/m, "$1 T1..T1 |");
    check("B1 the fixture's T2 depends on T1", bad !== PLAN);
    const v = validateBugWorkPlan(Buffer.from(bad));
    check("B1 the Bug Work Plan validator refuses an unreadable depends-on part (TASK_DEPENDENCY), never drops it", !v.ok && (v as any).errors.some((p: any) => p.code === "TASK_DEPENDENCY" && p.message.includes("T1..T1")), show((v as any).errors));
    const okRange = validateBugWorkPlan(Buffer.from(PLAN.replace(/^(\| T2 \|[^|]*\|[^|]*\|[^|]*\|)\s*T1\s*\|/m, "$1 T1–T1 |")));
    check("B1 …and accepts a valid range, as task state reads it", okRange.ok, show((okRange as any).errors));
    // Review 0.9.9 (P2): self-dependencies and cycles are refused at validation, never approved into a deadlock.
    const self = validateBugWorkPlan(Buffer.from(PLAN.replace(/^(\| T2 \|[^|]*\|[^|]*\|[^|]*\|)\s*T1\s*\|/m, "$1 T1–T2 |")));
    check("B1 a bug task depending on itself (through a range) is refused", !self.ok && (self as any).errors.some((p: any) => /depends on itself/.test(p.message)), show((self as any).errors));
    const cyc = validateBugWorkPlan(Buffer.from(PLAN.replace(/^(\| T1 \|[^|]*\|[^|]*\|[^|]*\|)\s*[^|]*\|/m, "$1 T2 |")));
    check("B1 a dependency cycle in a bug plan is refused (TASK_DEPENDENCY: dependency cycle)", !cyc.ok && (cyc as any).errors.some((p: any) => /dependency cycle: T1 → T2 → T1|dependency cycle: T2 → T1 → T2/.test(p.message)), show((cyc as any).errors));

    const root = realpathSync(mkdtempSync(join(tmpdir(), "dep-bug-")));
    const QA = join(HERE, "fixtures/qa-bugs/acme-qa");
    const REPRO = "The reported reproduction path no longer fails: with SAVE10 applied, checkout shows the discounted total";
    const p = join(root, "docs/bugs/BUG-43/bug-work-plan.md");
    put(root, "docs/bugs/BUG-43/bug-work-plan.md", PLAN.replace("| T1 | S | T1's test passes; existing totals tests pass |", `| T1 | S | ${REPRO}; T1's test passes |`));
    put(root, "app/src/main/java/com/acme/checkout/CheckoutTotals.kt", "fun total() = 0\n");
    put(root, "app/src/test/java/com/acme/checkout/CheckoutTotalsTest.kt", "// tests\n");
    approveThroughHistory(p);
    git(root, "init", "-q", "-b", "fix/bug-43"); git(root, "config", "user.email", "t@t"); git(root, "config", "user.name", "t"); git(root, "add", "-A"); git(root, "commit", "-qm", "fixture");
    const g2 = bugTaskPrecondition(root, "bug:BUG-43", "T2", "start", { qaRepo: QA });
    check("B2 the bug gate refuses starting T2 before T1 (DEPENDENCIES_NOT_PROVEN)", g2?.reason === "DEPENDENCIES_NOT_PROVEN" && /T2 → T1/.test(g2.summary), show(g2));
    const g1 = bugTaskPrecondition(root, "bug:BUG-43", "T1", "start", { qaRepo: QA });
    check("B2 T1 (no dependency) passes the dependency check and meets the next gate (the cycle approval)", g1?.reason === "CYCLE_APPROVAL_REQUIRED", show(g1));
    rmSync(root, { recursive: true, force: true });
  }

  check("the suite is registered", readFileSync(join(HERE, "check.ts"), "utf-8").includes('"dependency-integrity"'));
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} dependency-integrity check(s) FAILED`);
  process.exit(1);
}
console.log("\nall dependency-integrity checks passed");
