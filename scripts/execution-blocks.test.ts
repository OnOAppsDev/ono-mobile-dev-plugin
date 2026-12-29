/**
 * execution-blocks.test.ts — 0.9.10 Feature Execution and Validation Optimization (Boris, 2026-12-27).
 *
 *   E   the Execution Blocks section: parsed, validated (EXECUTION_BLOCKS_INVALID), never read as task rows.
 *   A   planning approval: invalid blocks are refused before anything is approved; blocks and the size
 *       signal are presented inside the same one approval (no new approval stage).
 *   L   compatibility: a breakdown without blocks reads, fingerprints and runs exactly as before.
 *   X   block execution: deferral only in a normal/trivial block; row criteria verbatim; high defers nothing.
 *   D   dependencies: an implemented task satisfies only its own block; outside it needs `verified`.
 *   V   consolidated verification through bug-verification.ts feature:<f>/B<n>: generate, record, stale,
 *       fail routes, automated for trivial blocks only, hand edits detected.
 *   G   the Feature Flow stage and the gates: review, QA handoff and PR readiness need verified blocks.
 *   S   the edit gate: a block task edits within its block's union scope, never beyond it.
 *
 *   node --no-warnings scripts/execution-blocks.test.ts
 */

import { spawnSync } from "child_process";
import { readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { FEATURE, CODE1, CODE2, TEST1, TEST_CMD, featureRepo, put, git, tmpRoot, approveWritten, type FeatureRepo } from "./feature-fixture.ts";
import { contentFingerprint, verifyFeatureApproval, approveFeature, approvalRequest } from "./feature-approval.ts";
import { blockOrder, blockProblems, breakdownWarnings, parseExecutionBlocks, readTaskList, withoutBlocksSection } from "./execution-blocks.ts";
import { breakdownBlockProblems, parseBreakdown, readTaskState, stateFilePath } from "./task-state.ts";
import { taskRowsText } from "./task-resume.ts";
import { featureStatus } from "./feature-flow.ts";
import { featureReviewContext } from "./feature-review.ts";
import { blockVerificationPath, blocksVerification } from "./block-verification.ts";
import { readinessChecks } from "./feature-qa-handoff.ts";
import { approvePlanningSet } from "./feature-planning.ts";
import { featureEditVerdict } from "./feature-edit-gate.ts";

const HERE = import.meta.dirname ?? __dirname;
let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}
const show = (x: unknown) => JSON.stringify(x).slice(0, 500);
const node = (script: string, args: string[]) => {
  const p = spawnSync(process.execPath, ["--no-warnings", join(HERE, script), ...args], { encoding: "utf-8" });
  try { return JSON.parse(p.stdout); } catch { return { status: "unparsed", stdout: p.stdout, stderr: p.stderr }; }
};
const TS = (r: FeatureRepo, ...args: string[]) => node("task-state.ts", [...args, "--root", r.root, "--feature", FEATURE]);
const BV = (r: FeatureRepo, verb: string, block: string, ...args: string[]) => node("bug-verification.ts", [verb, `feature:${FEATURE}/${block}`, "--root", r.root, ...args]);
const start = (r: FeatureRepo, task: string, mode = "start") => TS(r, "write", "--task", task, "--state", "in-progress", "--mode", mode, "--breakdown", r.tb, "--payload", '{"platform":"react"}');
const DT = { framework: "jest", required: true, testsChanged: [TEST1], justification: null, runs: [{ command: TEST_CMD, result: "pass" }], notRunReason: null };
const ACC = { applicable: false, reason: "fixture: accessibility is out of this suite's scope", standardIds: [], checks: [] };
const CRIT: Record<string, string[]> = {
  T1: ["useLogin submits the code and stores the session"],
  T2: ["The code screen matches the Figma frame and accepts six digits"],
  T3: ["T3 works"],
  T4: ["T4 works"],
  T5: ["T5 works"],
};
const FILES: Record<string, string[]> = { T1: [CODE2, TEST1], T2: [CODE1] };
function code(r: FeatureRepo, task: string, v = 1): void {
  if (task === "T1") { put(r.root, CODE2, `export function useLogin() { return ${v}; }\n`); put(r.root, TEST1, "test('login', () => {});\n"); }
  else if (task === "T2") put(r.root, CODE1, `export const LoginScreen = () => ${v};\n`);
  else put(r.root, `src/login/${task}.ts`, `export const ${task} = ${v};\n`);
}
/** Complete a task: criteria met unless `deferred` names the ones deferred to the block (or `status` overrides). */
const complete = (r: FeatureRepo, task: string, o: { deferred?: string[]; status?: string; criteria?: string[] } = {}) => TS(r, "write", "--task", task, "--state", "complete", "--breakdown", r.tb, "--payload", JSON.stringify({
  platform: "react", filesChanged: FILES[task] ?? [`src/login/${task}.ts`], standardIds: [], validation: [{ command: TEST_CMD, result: "pass" }],
  acceptanceCriteria: (o.criteria ?? CRIT[task]).map((c) => (o.deferred ?? []).includes(c) ? { criterion: c, met: false, status: o.status ?? "deferred_to_block_verification" } : { criterion: c, met: true }),
  developerTesting: DT, deviations: [], blockers: [], accessibility: ACC,
}));
const doTask = (r: FeatureRepo, task: string, o: { deferred?: string[]; status?: string } = {}) => { const s = start(r, task); code(r, task); const c = complete(r, task, o); return { s, c }; };

const row = (id: string, deps: string, crit = `${id} works`) => `| ${id} | ${id} step | react | \`src/login/${id}.ts\` | ${deps} | S | ${crit} |`;
const BLOCKS = (rows: string[]) => `\n## Execution Blocks\n\n| block | tasks | rationale | verification scenario | risk |\n|---|---|---|---|---|\n${rows.join("\n")}\n`;
/** The fixture's breakdown (T1, T2 → T1) with extra rows and an Execution Blocks section appended. */
function withPlan(r: FeatureRepo, rows: string[], blocks: string | null): void {
  let t = readFileSync(r.tb, "utf-8");
  const lines = t.split("\n");
  const last = lines.map((l, i) => (/^\| T[0-9]+ \|/.test(l) ? i : -1)).filter((i) => i >= 0).pop() as number;
  lines.splice(last + 1, 0, ...rows);
  t = lines.join("\n");
  if (blocks !== null) t = t.replace(/\n*$/, "\n") + blocks;
  writeFileSync(r.tb, t);
}
function approve(r: FeatureRepo): Record<string, any> {
  git(r.root, "add", "-A"); git(r.root, "commit", "-qm", "plan");
  const c = contentFingerprint(r.root, "feature-plan", r.tb) as any;
  const a = approveFeature(r.root, "feature-plan", r.tb, { by: "dana", fingerprint: c.fingerprint });
  git(r.root, "add", "-A"); git(r.root, "commit", "-qm", "approved", "--allow-empty");
  return a;
}
function results(file: string, xs: unknown[]): string {
  writeFileSync(file, JSON.stringify(xs));
  return file;
}

const TMP = tmpRoot("exec-blocks-");
let k = 0;
/** B1 = T1, T2 (normal); T3 single (→ T2); B2 = T4, T5 (high, T5 → T4, T4 → T3). */
function standard(risk1 = "normal", risk2 = "high"): FeatureRepo {
  const r = featureRepo(TMP, `r${++k}`, { tb: "draft", plan: "draft" });
  withPlan(r, [row("T3", "T2"), row("T4", "T3"), row("T5", "T4")], BLOCKS([
    `| B1 | T1, T2 | login hook and screen share the session flow | sign in with a code end to end | ${risk1} |`,
    `| B2 | T4–T5 | follow-up screens | open T4 then T5 | ${risk2} |`,
  ]));
  const a = approve(r);
  if (a.ok !== true) throw new Error(`fixture approval: ${show(a)}`);
  return r;
}

try {
  /* ── E. the section ────────────────────────────────────────────────────── */
  {
    const md = (rows: string[], extra = "") => `| id | description | platform | files touched | depends-on | size | acceptance criteria |\n|---|---|---|---|---|---|---|\n| T1 | a | react | \`a.ts\` | — | S | a |\n| T2 | b | react | \`b.ts\` | T1 | S | b |\n| T3 | c | react | \`c.ts\` | T2 | S | c |\n| T4 | d | react | \`d.ts\` | — | S | d |\n${extra}${BLOCKS(rows)}`;
    const ok = md(["| B1 | T1–T2 | shared | flow | normal |", "| B2 | T4 | lone | check | trivial |"]);
    const p = parseExecutionBlocks(ok);
    check("E1 a sound section parses: blocks, tasks (ranges expanded), risks", p.present && p.blocks.length === 2 && JSON.stringify(p.blocks[0].tasks) === '["T1","T2"]' && p.blocks[1].risk === "trivial" && p.problems.length === 0, show(p));
    const rows = parseBreakdown(taskRowsText(ok));
    check("E2 block rows (B1, B2) are never read as task rows", Object.keys(rows).join(",") === "T1,T2,T3,T4", Object.keys(rows).join(","));
    check("E2 …and a sound section has no problem", blockProblems(p, rows).length === 0, show(blockProblems(p, rows)));
    const bad = md(["| B1 | T1, T9 | shared | flow | normal |", "| B1 | T1 | dup | x | medium |", "| X3 | T3 | | — | high |", "| B4 | T4.. | x | y | high |"]);
    const bp = breakdownBlockProblems(bad);
    check("E3 a task with no row", bp.some((x) => /B1 names T9, which has no row/.test(x)), show(bp));
    check("E3 a repeated block id", bp.some((x) => /B1 appears more than once/.test(x)), show(bp));
    check("E3 a task in two blocks… (same block twice is the repeat, not this)", bp.some((x) => /appears more than once/.test(x)));
    check("E3 an unknown risk", bp.some((x) => /B1: risk must be one of high, normal, trivial/.test(x)), show(bp));
    check("E3 a bad block id", bp.some((x) => /"X3" is not a block id/.test(x)), show(bp));
    check("E3 a missing rationale and scenario", bp.some((x) => /X3 states no rationale/.test(x)) && bp.some((x) => /X3 states no verification scenario/.test(x)), show(bp));
    check("E3 an unreadable tasks part is named, never dropped", bp.some((x) => /B4: "T4\.\." is not a task id/.test(x)), show(bp));
    const two = breakdownBlockProblems(md(["| B1 | T1 | a | b | normal |", "| B2 | T1, T2 | a | b | normal |"]));
    check("E4 a task in two blocks is refused", two.some((x) => /T1 is in both B1 and B2/.test(x)), show(two));
    // B1 = T1, T3; T2 (single) depends on T1 and T3 depends on T2: B1 → T2 → B1, a deadlock.
    const cyc = breakdownBlockProblems(md(["| B1 | T1, T3 | a | b | normal |"]));
    check("E5 a block waiting on a single task that waits on the block is a cycle (deadlock refused)", cyc.some((x) => /blocks wait on each other: .*B1.*T2.*B1|blocks wait on each other: T2 → B1 → T2/.test(x)), show(cyc));
    const twoSec = breakdownBlockProblems(`${ok}\n## Execution Blocks\n\n| block | tasks | rationale | verification scenario | risk |\n|---|---|---|---|---|\n| B3 | T3 | a | b | normal |\n`);
    check("E6 two Execution Blocks sections are refused", twoSec.some((x) => /2 "## Execution Blocks" sections/.test(x)), show(twoSec));
    const empty = breakdownBlockProblems(md([]));
    check("E7 an empty section is refused", empty.some((x) => /declares no block/.test(x)), show(empty));
    check("E8 readTaskList: ids, ranges and separators", JSON.stringify(readTaskList("T1, T3–T5; T7").ids) === '["T1","T3","T4","T5","T7"]');
    const order = blockOrder({ id: "B1", tasks: ["T3", "T1", "T2"], rationale: "", scenario: "", risk: "normal", raw: "" }, rows);
    check("E9 blockOrder: dependencies inside the block first", order.join(",") === "T1,T2,T3", order.join(","));
    const many = Array.from({ length: 17 }, (_, i) => `T${i + 1}`);
    const w = breakdownWarnings({ present: false, blocks: [], problems: [] }, many);
    check("E10 more than 15 tasks with more than 15 ungrouped is a review signal (BREAKDOWN_LARGE_UNGROUPED)", w.length === 1 && w[0].code === "BREAKDOWN_LARGE_UNGROUPED", show(w));
    check("E10 …and none once they are grouped", breakdownWarnings({ present: true, blocks: [{ id: "B1", tasks: many.slice(0, 10), rationale: "x", scenario: "y", risk: "normal", raw: "" }], problems: [] }, many).length === 0);
    check("E11 a commented-out example section is not a section", parseExecutionBlocks(`x\n<!--\n## Execution Blocks\n| block | tasks | rationale | verification scenario | risk |\n| B1 | T1 | a | b | normal |\n-->\n`).blocks.length === 0);
  }

  /* ── L. compatibility ──────────────────────────────────────────────────── */
  {
    const r = featureRepo(TMP, `r${++k}`);
    const text = readFileSync(r.tb, "utf-8");
    check("L1 without a section, the rows text is the breakdown byte for byte (fingerprints unchanged)", taskRowsText(text) === text && withoutBlocksSection(text) === text);
    check("L1 …and its approval still verifies", verifyFeatureApproval(r.root, "feature-plan", r.tb).status === "approved");
    const st = featureStatus({ root: r.root, feature: FEATURE });
    check("L2 the Feature Flow runs single tasks exactly as before (no blocks field, implement-task <f> T1)", st.stage === "implementation" && st.next_command?.args === `${FEATURE} T1` && st.execution_blocks === undefined, show(st));
    const s = start(r, "T1"); code(r, "T1");
    const c = complete(r, "T1", { deferred: [CRIT.T1[0]] });
    check("L3 without blocks nothing is deferred — refused exactly as before 0.9.10 (complete-without-verification)", s.status === "written" && c.status === "refused" && c.reason === "complete-without-verification", show(c));
    const cb = complete(r, "T1", { deferred: [CRIT.T1[0]], status: "deferred_to_cycle_verification" });
    check("L3 …nor with bug work's cycle deferral", cb.status === "refused" && cb.reason === "complete-without-verification", show(cb));
  }

  /* ── A. planning approval ──────────────────────────────────────────────── */
  {
    const r = featureRepo(TMP, `r${++k}`, { tb: "draft", plan: "draft" });
    withPlan(r, [], BLOCKS(["| B1 | T1, T7 | a | b | normal |"]));
    const a = approve(r);
    check("A1 the Dev Plan / Task Breakdown approval refuses invalid blocks (EXECUTION_BLOCKS_INVALID)", a.ok === false && a.code === "EXECUTION_BLOCKS_INVALID" && /T7/.test(a.reason ?? a.error ?? ""), show(a));
    check("A1 …and nothing was approved", verifyFeatureApproval(r.root, "feature-plan", r.tb).status !== "approved");

    const s = featureRepo(TMP, `r${++k}`, { fa: "proposed", dd: "draft", tb: "draft", plan: "draft" });
    withPlan(s, [], BLOCKS(["| B1 | T1, T2 | a | b | sideways |"]));
    git(s.root, "add", "-A"); git(s.root, "commit", "-qm", "edit");
    const q = featureStatus({ root: s.root, feature: FEATURE }).approval_request;
    const fp = q?.approval_fingerprint ?? /--fingerprint (sha256:[0-9a-f]{64})/.exec(q?.command ?? "")?.[1];
    const ps = approvePlanningSet(s.tb, { by: "dana", fingerprint: fp, root: s.root });
    check("A2 the one planning-set approval refuses invalid blocks before any member is approved", ps.ok === false && ps.code === "EXECUTION_BLOCKS_INVALID", show(ps));
    check("A2 …not even the Feature Analysis or the Design", verifyFeatureApproval(s.root, "feature-analysis", join(s.root, "docs/login/login-feature-analysis.md")).status !== "approved" && verifyFeatureApproval(s.root, "dd", join(s.root, "docs/login/login-DD.md")).status !== "approved");

    const g = featureRepo(TMP, `r${++k}`, { fa: "proposed", dd: "draft", tb: "draft", plan: "draft" });
    withPlan(g, [], BLOCKS(["| B1 | T1, T2 | hook and screen | sign in end to end | normal |"]));
    git(g.root, "add", "-A"); git(g.root, "commit", "-qm", "edit");
    const q2 = featureStatus({ root: g.root, feature: FEATURE }).approval_request;
    check("A3 the blocks are presented inside the same one approval (no extra stage)", q2?.kind === "feature-planning" && /Execution Blocks — B1 \(T1, T2; normal risk\)/.test(q2.question) && q2.execution_blocks?.[0]?.id === "B1", show(q2));
    const single = approvalRequest(g.root, "feature-plan", g.tb);
    check("A3 …and in the single-document request too", /Execution Blocks — B1/.test(single?.question ?? ""), show(single?.question));
  }

  /* ── X / D / V / G. execution, dependencies, verification, gates ───────── */
  {
    const r = standard();
    const st0 = featureStatus({ root: r.root, feature: FEATURE });
    check("X1 the flow offers the block's one run (implement-task <f> B1)", st0.stage === "implementation" && st0.next_command?.args === `${FEATURE} B1` && st0.next_block === "B1" && st0.execution_blocks?.length === 2, show(st0));
    const t1 = doTask(r, "T1");
    check("X2 T1 completes with its criterion met", t1.c.status === "written", show(t1));
    const s2 = start(r, "T2"); code(r, "T2");
    const bad = complete(r, "T2", { criteria: ["The code screen works"] });
    check("X3 a block task records its row's criteria verbatim (invalid-block-completion)", bad.status === "refused" && bad.reason === "invalid-block-completion" && /matches the Figma frame/.test(bad.summary), show(bad));
    const c2 = complete(r, "T2", { deferred: [CRIT.T2[0]] });
    check("X4 in a normal block, a manual criterion is deferred to the block's verification", s2.status === "written" && c2.status === "written", show(c2));
    const view = readTaskState(r.root, FEATURE, r.tb);
    check("X4 …recorded as deferred (derived status: implemented, not verified)", JSON.stringify(view.tasks.T2.deferredCriteria) === JSON.stringify(CRIT.T2), show(view.tasks.T2));

    const s3 = start(r, "T3");
    check("D1 T3 (outside B1) can't build on implemented-but-unverified T2 (DEPENDENCIES_NOT_PROVEN, unverified, route /verify-block)", s3.status === "refused" && s3.reason === "DEPENDENCIES_NOT_PROVEN" && /unverified/.test(s3.summary) && /verify-block feature:login\/B1/.test(s3.route ?? ""), show(s3));
    const st1 = featureStatus({ root: r.root, feature: FEATURE });
    check("G1 the flow stops at block-verification-required with /verify-block feature:<f>/B1", st1.stage === "block-verification-required" && st1.next_command?.display === `/verify-block feature:${FEATURE}/B1` && st1.tasks.find((t: any) => t.id === "T2")?.verified === false, show(st1));

    const g = BV(r, "generate", "B1");
    check("V1 generate: one checklist — the scenario first, then the deferred criterion", g.outcome === "VERIFICATION_GENERATED" && g.items?.[0]?.kind === "scenario" && g.items?.[1]?.title === CRIT.T2[0] && g.path === blockVerificationPath(FEATURE, "B1"), show(g));
    const au = BV(r, "automated", "B1");
    check("V2 a normal block's scenario is never verified by automation (MANUAL_VERIFICATION_REQUIRED)", au.code === "MANUAL_VERIFICATION_REQUIRED", show(au));
    const f1 = BV(r, "record", "B1", "--results", results(join(TMP, `res${k}a.json`), [{ id: "V1", surface: "react", result: "fail", route: "implementation", task: "T3" }]), "--by", "dana");
    check("V3 a failure names a task of the block (FAIL_TASK_REQUIRED for T3)", f1.code === "FAIL_TASK_REQUIRED", show(f1));
    const f2 = BV(r, "record", "B1", "--results", results(join(TMP, `res${k}b.json`), [{ id: "V1", surface: "react", result: "fail", route: "implementation", task: "T2", notes: "code screen rejects 6 digits" }]), "--by", "dana");
    check("V3 a failure routes to the named task's new attempt", f2.ok === true && f2.status === "failed" && f2.next_command?.args === `${FEATURE} T2`, show(f2));
    const s3f = start(r, "T3");
    check("D1b a failed block verification never counts as verified for ordering (T3 still refused)", s3f.status === "refused" && s3f.reason === "DEPENDENCIES_NOT_PROVEN", show(s3f));
    const p1 = BV(r, "record", "B1", "--results", results(join(TMP, `res${k}c.json`), [{ id: "V1", surface: "react", result: "pass" }, { id: "V2", surface: "react", result: "pass", evidence: "manual" }]), "--by", "dana");
    check("V4 every item passed: the block is verified", p1.ok === true && p1.status === "passed" && p1.verified === true, show(p1));
    const st2 = featureStatus({ root: r.root, feature: FEATURE });
    check("G2 the flow moves on to T3 (single task) once B1 is verified", st2.stage === "implementation" && st2.next_task === "T3" && st2.next_command?.args === `${FEATURE} T3`, show(st2));
    check("D2 …and T3 starts", start(r, "T3").status === "written");

    // A hand edit is detected; a code change in the block's files makes it stale.
    const abs = join(r.root, blockVerificationPath(FEATURE, "B1"));
    const orig = readFileSync(abs, "utf-8");
    writeFileSync(abs, orig.replace("**Overall:** passed", "**Overall:** passed!"));
    check("V5 a hand edit invalidates the artifact", BV(r, "check", "B1").status === "invalid");
    writeFileSync(abs, orig);
    put(r.root, "src/login/T3.ts", "export const T3 = 1;\n");
    check("V6 a change outside the block's files leaves it fresh", BV(r, "verify", "B1").ok === true, show(BV(r, "verify", "B1")));
    code(r, "T2", 2);
    const vs = BV(r, "verify", "B1");
    check("V6 a change to one of the block's files makes it stale (CODE_CHANGED)", vs.ok === false && vs.status === "stale" && vs.stale_reasons.includes("CODE_CHANGED"), show(vs));
    code(r, "T2", 1);
    check("V6 …restoring the content makes it fresh again (content, not time)", BV(r, "verify", "B1").ok === true);

    // High-risk block: nothing is deferred.
    complete(r, "T3");
    const s4 = start(r, "T4"); code(r, "T4");
    const h = complete(r, "T4", { deferred: ["T4 works"] });
    check("X5 a high-risk block defers nothing (deferral-not-allowed, checked early inside the task)", s4.status === "written" && h.status === "refused" && h.reason === "deferral-not-allowed" && /high-risk/.test(h.summary), show(h));
    const c4 = complete(r, "T4");
    check("D3 within B2, T5 builds on implemented T4 — same block", c4.status === "written" && start(r, "T5").status === "written", show(c4));
    code(r, "T5"); complete(r, "T5");

    // Review gate: B2 implemented, not verified.
    git(r.root, "add", "-A"); git(r.root, "commit", "-qm", "work");
    const rc = featureReviewContext({ root: r.root, feature: FEATURE });
    check("G3 the review refuses while a block is implemented but not verified (FEATURE_BLOCK_VERIFICATION_REQUIRED)", rc.ok === false && rc.outcome === "FEATURE_BLOCK_VERIFICATION_REQUIRED" && rc.next_command?.args === `feature:${FEATURE}/B2`, show(rc));
    const st3 = featureStatus({ root: r.root, feature: FEATURE });
    check("G4 the flow asks for B2's verification, never the review", st3.stage === "block-verification-required" && st3.block === "B2", show(st3));
    BV(r, "generate", "B2");
    const p2 = BV(r, "record", "B2", "--results", results(join(TMP, `res${k}d.json`), [{ id: "V1", surface: "react", result: "pass" }]), "--by", "dana");
    check("V7 a high-risk block's checklist is its scenario alone (criteria were checked in-task)", p2.status === "passed" && p2.items.length === 1, show(p2));
    const st4 = featureStatus({ root: r.root, feature: FEATURE });
    check("G5 with every block verified, the flow reaches the review", st4.stage === "review-required", show(st4));
    const ready = node("pr-readiness.ts", ["check", "--root", r.root, "--contract", "1", "--work", `feature:${FEATURE}`]);
    check("G6 PR readiness carries no block blocker once blocks are verified", !(ready.blockers ?? []).some((b: any) => b.code === "BLOCK_VERIFICATION_REQUIRED"), show(ready.blockers));
    code(r, "T4", 9);
    const ready2 = node("pr-readiness.ts", ["check", "--root", r.root, "--contract", "1", "--work", `feature:${FEATURE}`]);
    check("G6 …and blocks the PR when a block went stale", (ready2.blockers ?? []).some((b: any) => b.code === "BLOCK_VERIFICATION_REQUIRED"), show(ready2.blockers));
    const store = JSON.parse(readFileSync(stateFilePath(r.root, FEATURE), "utf-8"));
    check("V8 verification never wrote task state (each task keeps its own record and criteria)", store.tasks.T2.acceptanceCriteria[0].status === "deferred_to_block_verification");
  }

  /* ── V10. a later task changes a verified block's file (benchmark finding) ── */
  {
    // T3 (single, depends on T2 in B1) edits T2's file: B1 stays verified for ordering, and is verified again before review.
    const r = featureRepo(TMP, `r${++k}`, { tb: "draft", plan: "draft" });
    withPlan(r, [`| T3 | T3 step | react | \`${CODE1}\` | T2 | S | T3 works |`], BLOCKS(["| B1 | T1, T2 | hook and screen | sign in end to end | normal |"]));
    approve(r);
    doTask(r, "T1"); doTask(r, "T2", { deferred: [CRIT.T2[0]] });
    BV(r, "generate", "B1");
    BV(r, "record", "B1", "--results", results(join(TMP, `res${k}v.json`), [{ id: "V1", surface: "react", result: "pass" }, { id: "V2", surface: "react", result: "pass" }]), "--by", "dana");
    start(r, "T3"); put(r.root, CODE1, "export const LoginScreen = () => 3;\n");
    const c3 = complete(r, "T3");
    check("V10 a dependent single task that changes a verified block's file still completes (ordering keeps the block verified)", c3.status === "written", show(c3));
    check("V10 …the block's verification is stale (CODE_CHANGED)", BV(r, "verify", "B1").stale_reasons?.includes("CODE_CHANGED"));
    const st = featureStatus({ root: r.root, feature: FEATURE });
    check("V10 …and with every task done, the flow asks to verify it again before the review", st.stage === "block-verification-required" && st.block === "B1" && /verify it again/.test(st.message), show(st));
  }

  /* ── R. independent-review regressions (0.9.10) ─────────────────────────── */
  {
    // R1 (P1): a replan moves T2 — whose criterion was deferred — out of its block. The criterion is never dropped.
    const r = featureRepo(TMP, `r${++k}`, { tb: "draft", plan: "draft" });
    withPlan(r, [], BLOCKS(["| B1 | T1, T2 | hook and screen | sign in end to end | normal |"]));
    approve(r);
    doTask(r, "T1"); doTask(r, "T2", { deferred: [CRIT.T2[0]] });
    writeFileSync(r.tb, readFileSync(r.tb, "utf-8").replace("| B1 | T1, T2 |", "| B1 | T1 |"));
    git(r.root, "add", "-A"); git(r.root, "commit", "-qm", "replan");
    approveWritten(r.root, { tb: "approved", plan: "approved" }, "dana", { assess: "T2 leaves the block; no row changed" });
    check("R1 fixture: the replan is approved", verifyFeatureApproval(r.root, "feature-plan", r.tb).status === "approved");
    BV(r, "generate", "B1");
    BV(r, "record", "B1", "--results", results(join(TMP, `res${k}r.json`), [{ id: "V1", surface: "react", result: "pass" }]), "--by", "dana");
    const bv = blocksVerification(r.root, FEATURE, readFileSync(r.tb, "utf-8"));
    check("R1 B1 passes, but T2's deferred criterion is an orphan — not verified", bv.ok === false && bv.orphans.join() === "T2", show(bv));
    const st = featureStatus({ root: r.root, feature: FEATURE });
    check("R1 the flow never reaches the review: a new attempt of T2 checks it inside the task", st.stage === "implementation" && st.next_command?.args === `${FEATURE} T2` && st.deferred_unverified?.join() === "T2", show(st));
    const rc = featureReviewContext({ root: r.root, feature: FEATURE }) as any;
    check("R1 the review refuses (FEATURE_DEFERRED_CRITERIA_UNVERIFIED)", rc.outcome === "FEATURE_DEFERRED_CRITERIA_UNVERIFIED", show(rc));
    const pr = node("pr-readiness.ts", ["check", "--root", r.root, "--contract", "1", "--work", `feature:${FEATURE}`]);
    check("R1 PR readiness blocks it (DEFERRED_CRITERIA_UNVERIFIED)", (pr.blockers ?? []).some((b: any) => b.code === "DEFERRED_CRITERIA_UNVERIFIED"), show(pr.blockers));
    check("R1 the QA handoff refuses (DEFERRED_CRITERIA_UNVERIFIED)", (readinessChecks(r.root, FEATURE, r.tb, null) as any[]).some((x) => x.code === "DEFERRED_CRITERIA_UNVERIFIED"));
    const rs = start(r, "T2", "restart");
    code(r, "T2", 9);
    const rc2 = complete(r, "T2");
    check("R1 the new attempt (restart) completes with the criterion met in the task", rs.status === "written" && rc2.status === "written", show({ rs, rc2 }));
    check("R1 …and then the orphan is gone", blocksVerification(r.root, FEATURE, readFileSync(r.tb, "utf-8")).orphans.length === 0);
    // The whole section removed: the same protection.
    writeFileSync(r.tb, readFileSync(r.tb, "utf-8").replace(/\n## Execution Blocks[\s\S]*$/, "\n"));
    check("R1 removing the section: no blocks, and a deferral recorded earlier would still be an orphan (none left here)", blocksVerification(r.root, FEATURE, readFileSync(r.tb, "utf-8")).ok === true);
  }
  for (const [name, change] of [
    ["section removed", (t: string) => t.replace(/\n## Execution Blocks[\s\S]*$/, "\n")],
    ["block made high-risk", (t: string) => t.replace("| sign in end to end | normal |", "| sign in end to end | high |")],
  ] as Array<[string, (t: string) => string]>) {
    // R1b/R1c: the reviewer's other two replans — the deferred criterion is never dropped.
    const r = featureRepo(TMP, `r${++k}`, { tb: "draft", plan: "draft" });
    withPlan(r, [], BLOCKS(["| B1 | T1, T2 | hook and screen | sign in end to end | normal |"]));
    approve(r);
    doTask(r, "T1"); doTask(r, "T2", { deferred: [CRIT.T2[0]] });
    writeFileSync(r.tb, change(readFileSync(r.tb, "utf-8")));
    git(r.root, "add", "-A"); git(r.root, "commit", "-qm", "replan");
    approveWritten(r.root, { tb: "approved", plan: "approved" }, "dana", { assess: name });
    const bv = blocksVerification(r.root, FEATURE, readFileSync(r.tb, "utf-8"));
    const st = featureStatus({ root: r.root, feature: FEATURE });
    check(`R1 (${name}) T2's deferred criterion is an orphan: not verified, and the flow sends T2 back`, bv.ok === false && bv.orphans.join() === "T2" && st.stage !== "review-required" && st.stage !== "pre-pr-required", show({ bv, stage: st.stage, next: st.next_command }));
  }
  {
    // R2 (P2): a malformed artifact is invalid — never a crash, never a pass.
    const r = standard();
    doTask(r, "T1"); doTask(r, "T2", { deferred: [CRIT.T2[0]] });
    put(r.root, blockVerificationPath(FEATURE, "B1"), '---\ngenerated_by: bug-verification\n---\n<!-- block-verification-state\n{"schema":1,"feature":"login","block":"B1"}\n-->\n');
    const v = BV(r, "verify", "B1");
    check("R2 a malformed artifact is invalid", v.status === "invalid" && /malformed/.test(v.reason), show(v));
    check("R2 the QA handoff still blocks (BLOCK_VERIFICATION_REQUIRED)", (readinessChecks(r.root, FEATURE, r.tb, null) as any[]).some((x) => x.code === "BLOCK_VERIFICATION_REQUIRED"));
    const g = BV(r, "generate", "B1");
    check("R2 generate replaces it (recovery without a hand edit)", g.ok === true, show(g));
  }
  {
    // R3 (P2): pre_existing is refused for a block's criterion, not only for its scenario.
    const r = standard();
    doTask(r, "T1"); doTask(r, "T2", { deferred: [CRIT.T2[0]] });
    BV(r, "generate", "B1");
    const x = BV(r, "record", "B1", "--results", results(join(TMP, `res${k}p.json`), [{ id: "V1", surface: "react", result: "pass" }, { id: "V2", surface: "react", result: "pre_existing", discovery: "D1" }]), "--by", "dana");
    check("R3 a deferred criterion can't be recorded pre_existing (PRE_EXISTING_NOT_ALLOWED)", x.code === "PRE_EXISTING_NOT_ALLOWED", show(x));
  }
  {
    // R4 (P3): a commented-out heading never hides task rows.
    const md = "<!--\n## Execution Blocks\nexample\n-->\n| id | description | platform | files touched | depends-on | size | acceptance criteria |\n|---|---|---|---|---|---|---|\n| T1 | a | react | `a.ts` | — | S | a |\n";
    check("R4 a commented-out Execution Blocks heading keeps every task row", withoutBlocksSection(md) === md && taskRowsText(md).includes("| T1 |"));
  }
  {
    // R5 (P3): re-approving the plan for an unrelated change does not re-open a verified block.
    const r = standard();
    doTask(r, "T1"); doTask(r, "T2", { deferred: [CRIT.T2[0]] });
    BV(r, "generate", "B1");
    BV(r, "record", "B1", "--results", results(join(TMP, `res${k}u.json`), [{ id: "V1", surface: "react", result: "pass" }, { id: "V2", surface: "react", result: "pass" }]), "--by", "dana");
    writeFileSync(r.tb, readFileSync(r.tb, "utf-8").replace("| B2 | T4–T5 | follow-up screens |", "| B2 | T4–T5 | follow-up screens, reworded |"));
    git(r.root, "add", "-A"); git(r.root, "commit", "-qm", "reword B2");
    check("R5 while the change is unapproved, B1 is stale (PLAN_NOT_APPROVED)", BV(r, "verify", "B1").stale_reasons?.includes("PLAN_NOT_APPROVED"));
    approveWritten(r.root, { tb: "approved", plan: "approved" }, "dana", { assess: "B2 rationale reworded" });
    const v = BV(r, "verify", "B1");
    check("R5 re-approved for an unrelated change, B1 stays verified", v.status === "passed", show(v));
    writeFileSync(r.tb, readFileSync(r.tb, "utf-8").replace("| T2 | ", "| T2 | Reworded "));
    git(r.root, "add", "-A"); git(r.root, "commit", "-qm", "reword T2");
    approveWritten(r.root, { tb: "approved", plan: "approved" }, "dana", { assess: "T2 reworded" });
    check("R5 …but a change to one of B1's own rows makes it stale (PLAN_CHANGED)", BV(r, "verify", "B1").stale_reasons?.includes("PLAN_CHANGED"));
  }

  /* ── V9. a trivial block: automated evidence alone ─────────────────────── */
  {
    const r = standard("trivial", "high");
    doTask(r, "T1"); doTask(r, "T2");
    BV(r, "generate", "B1");
    const a = BV(r, "automated", "B1");
    check("V9 a trivial block with nothing deferred and passing tests is verified automatically", a.ok === true && a.outcome === "VERIFICATION_AUTOMATED" && a.status === "passed", show(a));
    const got = readFileSync(join(r.root, blockVerificationPath(FEATURE, "B1")), "utf-8");
    check("V9 …recorded by \"automated\", never read as a person's attestation", /"by": "automated"/.test(got));
    // A normal block with nothing deferred is still walked by a person: its scenario is never automated.
    const n = standard("normal", "high");
    doTask(n, "T1"); doTask(n, "T2");
    BV(n, "generate", "B1");
    const na = BV(n, "automated", "B1");
    check("V9 a normal block with nothing deferred is still never verified by automation", na.code === "MANUAL_VERIFICATION_REQUIRED" && /normal-risk/.test(na.reason), show(na));
  }

  /* ── S. the edit gate's block scope ────────────────────────────────────── */
  {
    const r = standard();
    start(r, "T1");
    const hook = (file: string) => featureEditVerdict(join(r.root, file), [r.root]) as any;
    const sib = hook(CODE1);
    check("S1 T1 (in B1) may edit T2's file — B1's union scope", sib.decision === "allow" && /B1/.test(sib.hook_note ?? ""), show(sib));
    const out = hook("src/login/T4.ts");
    check("S2 …but never another block's file without asking", out.decision === "ask", show(out));
  }

  check("the suite is registered", readFileSync(join(HERE, "check.ts"), "utf-8").includes('"execution-blocks"'));
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} execution-blocks check(s) FAILED`);
  process.exit(1);
}
console.log("\nall execution-blocks checks passed");
