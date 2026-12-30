/**
 * edit-approval.test.ts
 *
 * Pins Bug Flow UX P0.3: one code-edit approval per Bug Fix Cycle. A developer approves the
 * current fix cycle once; from then on, require-approval-before-code lets a code edit through
 * without asking only when scripts/edit-approval.ts says so — the edit is bug work, the
 * approval is bound to this bug, this fix cycle, this approved plan and this branch, a task of
 * the cycle is in progress, and the file is inside the scope derived from the plan. Anything
 * else asks, exactly as before. Feature work, the branch and secret hooks, and commits are
 * unchanged.
 *
 *   node --no-warnings scripts/edit-approval.test.ts
 */

import { implementTaskText } from "./implement-task-text.ts";
import { execFileSync, spawnSync } from "child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from "fs";
import { createHash } from "crypto";
import { tmpdir } from "os";
import { join, dirname, delimiter, isAbsolute } from "path";
import * as EA from "./edit-approval.ts";
import { approveWorkPackage, approvalFingerprint } from "./work-approval.ts";
import { approveThroughHistory, aliasesOf } from "./bug-fixture.ts";
import { writeTaskState, abandonTask } from "./task-state.ts";
import { isStoreArtifact } from "./task-resume.ts";
import { preflight, REQUIRED } from "./node-preflight.mjs";
import { validateBugWorkPlan } from "./bug-work-plan.ts";
import { canonical } from "./qa-release-gate.ts";

const HERE = import.meta.dirname ?? __dirname;
const REPO_ROOT = dirname(HERE);
const HOOK = join(REPO_ROOT, "hooks/require-approval-before-code.sh");
const MAIN_HOOK = join(REPO_ROOT, "hooks/block-main-branch-changes.sh");
const SECRETS_HOOK = join(REPO_ROOT, "hooks/scan-for-secrets.sh");
const api = EA as any;

let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}
// 0.9.10 (D10): /implement-task as a bug run reads it — §1a inlined from docs/implement-task/bug-work.md.
const read = (rel: string): string => (rel === "commands/implement-task.md" ? implementTaskText() : readFileSync(join(REPO_ROOT, rel), "utf-8"));
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const git = (root: string, ...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf-8" }).trim();

const W = "bug:BUG-43";
const REPRO = "The reported reproduction path no longer fails: with SAVE10 applied, checkout shows the discounted total";
const MAIN = "app/src/main/java/com/acme/checkout/CheckoutTotals.kt";
const TEST = "app/src/test/java/com/acme/checkout/CheckoutTotalsTest.kt";
const VM = "app/src/main/java/com/acme/checkout/CheckoutViewModel.kt";
const VM_TEST = "app/src/test/java/com/acme/checkout/CheckoutViewModelTest.kt";
const OUTSIDE = "app/src/main/java/com/acme/checkout/CheckoutScreen.kt";
const NON_GOAL = "app/src/main/java/com/acme/coupon/CouponValidator.kt";
const BANNER = "app/src/main/java/com/acme/checkout/CheckoutBanner.kt";
const CMD = "./gradlew test --tests CheckoutTotalsTest";

/** The cycle-1 plan: three tasks, the affected files named in Fix Design, one non-goal naming a path. */
const PLAN1 = (() => {
  let p = readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle1.md"), "utf-8")
    .replace("| T1 | S | T1's test passes; existing totals tests pass |", `| T1 | S | ${REPRO}; T1's test passes |`)
    .replace(`- **Affected files / areas:** \`${MAIN}\``, `- **Affected files / areas:** \`${MAIN}\`, \`${VM}\``)
    .replace("- **Non-goals:** coupon validation, cart badge, tax rounding.", `- **Non-goals:** coupon validation (\`${NON_GOAL}\`), cart badge, tax rounding.`);
  return p.replace(/(\| T2 \|[^\n]*\n)/, `$1| T3 | Show the discounted total in the view model | android | \`${VM}\` | T2 | S | The view model exposes the discounted total |\n`);
})();
/** The same plan after a failed QA re-test appended fix cycle 2. */
const PLAN2 = PLAN1.replace("fix_cycle: 1", "fix_cycle: 2").replace(
  "No additional fix cycles yet. Cycle 1 is the Tasks section above.",
  readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle2.md"), "utf-8").split("## Fix Cycles\n\n")[1].split("\n## ")[0].trimEnd().replace(/acme\/player\/PlayerSurface/g, "acme/checkout/CheckoutBanner"),
);

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "edit-approval-")));
let n = 0;
interface Repo { root: string; plan: string }
function repo(o: { plan?: string; branch?: string } = {}): Repo {
  const root = join(TMP, `repo-${++n}`);
  const plan = join(root, "docs/bugs/BUG-43/bug-work-plan.md");
  mkdirSync(dirname(plan), { recursive: true });
  for (const f of [MAIN, TEST, VM, OUTSIDE]) {
    mkdirSync(join(root, dirname(f)), { recursive: true });
    writeFileSync(join(root, f), "// v0\n");
  }
  writeFileSync(plan, o.plan ?? PLAN1);
  approveThroughHistory(plan);
  git(root, "init", "-q", "-b", o.branch ?? "fix/bug-43");
  git(root, "config", "user.email", "t@t");
  git(root, "config", "user.name", "t");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "plan");
  return { root, plan };
}
const DT = { framework: "junit", required: true, testsChanged: [TEST], justification: null, runs: [{ command: CMD, result: "pass" }], notRunReason: null };
function start(r: Repo, task: string, mode = "start"): string {
  const w = writeTaskState(r.root, W, task, "in-progress", { platform: "android" } as any, r.plan, { mode } as any);
  if (w.status !== "written") throw new Error(`start ${task}: ${JSON.stringify(w)}`);
  return w.runId as string;
}
function complete(r: Repo, task: string, files: string[], criteria: string[], regression = false) {
  const w = writeTaskState(r.root, W, task, "complete", {
    platform: "android", filesChanged: files, standardIds: [], validation: [{ command: CMD, result: "pass" }],
    acceptanceCriteria: criteria.map((criterion) => ({ criterion, met: true })),
    developerTesting: regression ? { ...DT, regression: { command: CMD, failedBefore: true, passesAfter: true } } : DT, deviations: [], blockers: [],
  } as any, r.plan);
  if (w.status !== "written") throw new Error(`complete ${task}: ${JSON.stringify(w)}`);
}
const APPROVE = (r: Repo, by = "dana") => api.approveCycle?.({ root: r.root, work: W, by });
const CHECK = (r: Repo, rel: string) => api.checkEdit?.({ file: join(r.root, rel), cwd: r.root });
const EXPAND = (r: Repo, rel: string, extra: Record<string, unknown> = {}) => api.expandScope?.({ root: r.root, work: W, file: rel, task: "T2", reason: "the total is formatted here", by: "dana", ...extra });
const STATUS = (r: Repo) => api.cycleStatus?.({ root: r.root, work: W });
const show = (x: any) => JSON.stringify([x?.decision, x?.outcome, x?.code, x?.reason]);
const allowed = (x: any) => x?.decision === "allow" && x.outcome === "APPROVED";
const asked = (x: any, outcome?: string) => x?.decision === "ask" && (outcome === undefined || x.outcome === outcome);

// The hook runs whichever `node` is first on PATH, exactly as Claude Code runs it. Put the Node.js
// running this suite first, so a different `node` on the developer's PATH (an unsupported one, say)
// cannot change what these tests prove. The unsupported-Node.js cases pass their own PATH.
// 0.9.5 (Windows CI): PATH is joined with the platform's delimiter — a native Windows PATH (";"),
// which Git Bash converts on start-up, as hook-checkout.test.ts passes it — and the hook is named with
// forward slashes, as Claude Code's `${CLAUDE_PLUGIN_ROOT}/hooks/…` command names it: with
// backslashes only, the hook cannot find its own directory (and so its library) under Git Bash.
const RUNNER_PATH = `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`;
function hook(script: string, payload: unknown, env: Record<string, string> = {}) {
  const p = spawnSync("bash", [script.replace(/\\/g, "/")], { input: JSON.stringify(payload), encoding: "utf-8", env: { ...process.env, PATH: RUNNER_PATH, CLAUDE_PLUGIN_ROOT: REPO_ROOT, ...env } });
  let json: any = null;
  try {
    json = p.stdout.trim() ? JSON.parse(p.stdout) : null;
  } catch {
    /* not JSON */
  }
  return { code: p.status, stdout: p.stdout, stderr: p.stderr, decision: json?.hookSpecificOutput?.permissionDecision ?? null, reason: json?.hookSpecificOutput?.permissionDecisionReason ?? "" };
}
const edit = (r: Repo, rel: string, tool = "Edit") => ({ tool_name: tool, tool_input: { file_path: join(r.root, rel), old_string: "a", new_string: "b" }, cwd: r.root });
const ORIGINAL_ASK = (file: string) => `Code file change to ${file} requires explicit approval before writing (org policy: require-approval-before-code).`;

try {
  check("fixture plans are valid", validateBugWorkPlan(Buffer.from(PLAN1)).ok && validateBugWorkPlan(Buffer.from(PLAN2)).ok);

  /* ── the scope, derived from the plan ─────────────────────────────────── */
  {
    const r = repo();
    const s = api.cycleScope?.({ root: r.root, work: W });
    const paths = (s?.scope ?? []).map((e: any) => e.path);
    check("scope: the current cycle's tasks", JSON.stringify(s?.tasks) === '["T1","T2","T3"]' && s.fix_cycle === 1, JSON.stringify(s));
    check("scope: every task's files touched", [TEST, MAIN, VM].every((p) => paths.includes(p)), JSON.stringify(paths));
    check("scope: Fix Design's affected files", (s?.scope ?? []).some((e: any) => e.path === VM && /fix-design|affected/i.test(e.source)));
    check("scope: the platform's test file for a scoped source file", paths.includes(VM_TEST) && (s.scope.find((e: any) => e.path === VM_TEST)?.kind === "test"));
    check("scope: nothing else", !paths.includes(OUTSIDE) && !paths.includes(NON_GOAL));
    check("scope: non-goals are reported, and a path a non-goal names is never in scope", JSON.stringify(s?.non_goal_paths) === JSON.stringify([NON_GOAL]));
    check("scope is deterministic", JSON.stringify(api.cycleScope({ root: r.root, work: W })) === JSON.stringify(s));
    const broad = repo({ plan: PLAN1.replace(`- **Affected files / areas:** \`${MAIN}\`, \`${VM}\``, `- **Affected files / areas:** \`${MAIN}\`, \`app/\`, \`.\`, \`/\`, \`app/src/main/java/com/acme/checkout/\``) });
    const bs = api.cycleScope?.({ root: broad.root, work: W });
    const bp = (bs?.scope ?? []).map((e: any) => e.path);
    check("24 scope never includes the repository root or a top-level directory", !bp.includes("app/") && !bp.includes(".") && !bp.includes("/") && (bs?.ignored ?? []).length === 3, JSON.stringify(bs?.ignored));
    const ngPlan = repo({ plan: PLAN1.replace(`- **Affected files / areas:** \`${MAIN}\`, \`${VM}\``, `- **Affected files / areas:** \`${MAIN}\`, \`${VM}\`, \`${NON_GOAL}\``) });
    const ngs = api.cycleScope?.({ root: ngPlan.root, work: W });
    check("24 a path a non-goal names stays out of scope even when Fix Design lists it", !(ngs?.scope ?? []).some((e: any) => e.path === NON_GOAL) && (ngs?.ignored ?? []).some((i: any) => i.path === NON_GOAL && /non-goal/.test(i.why)), JSON.stringify(ngs?.ignored));
    check("scope: an explicit, specific directory from Fix Design is kept as a directory", (bs?.scope ?? []).some((e: any) => e.path === "app/src/main/java/com/acme/checkout/" && e.kind === "dir"));
  }

  /* ── 0.7.6. the first bug in a repository ─────────────────────────────── */
  {
    // A repository's first Bug Fix Cycle is approved before any task state exists, so
    // docs/tasks/bugs/ is not there yet. The approval used to fail with WRITE_FAILED/ENOENT.
    const r = repo();
    const dir = join(r.root, "docs/tasks/bugs");
    check("first bug: docs/tasks/bugs/ does not exist yet", !existsSync(dir));
    const a = APPROVE(r);
    check("first bug: the cycle approval succeeds", a?.ok === true && a.outcome === "CYCLE_APPROVED", JSON.stringify(a));
    const rec = join(r.root, "docs/tasks/bugs/BUG-43.cycle-approval.json");
    check("first bug: the record is written", existsSync(rec) && JSON.parse(readFileSync(rec, "utf-8")).status === "active");
    check("first bug: the write stayed atomic — no temp file left behind", readdirSync(dir).every((f) => !f.endsWith(".tmp")), readdirSync(dir).join(","));
    start(r, "T1");
    check("first bug: the approval then works as any other", allowed(CHECK(r, TEST)), show(CHECK(r, TEST)));
    const onMain = repo({ branch: "main" });
    const m = APPROVE(onMain);
    check("first bug: the directory fix does not bypass BRANCH_PROTECTED", m?.ok === false && m.code === "BRANCH_PROTECTED" && !existsSync(join(onMain.root, "docs/tasks/bugs")), JSON.stringify(m));
  }

  /* ── 0.7.6. a bug task's refused completion names what is missing ─────── */
  {
    const r = repo();
    start(r, "T1");
    const w = writeTaskState(r.root, W, "T1", "complete", {
      platform: "android", filesChanged: [TEST], standardIds: [], validation: [{ command: CMD, result: "pass" }],
      acceptanceCriteria: [{ criterion: REPRO, met: true }, { criterion: "T1's test passes", met: true }],
      developerTesting: { ...DT, regression: { command: CMD, failedBefore: true, passesAfter: true } }, deviations: [], blockers: [],
      accessibility: { applicable: true, reason: null, standardIds: ["A11Y-ROLES-1"], checks: [] },
    } as any, r.plan);
    check("bug a11y: applicable with no checks is still refused", w.status === "refused" && w.reason === "complete-without-verification", `${w.status}/${w.reason}`);
    check("bug a11y: the refusal names the empty accessibility.checks", /accessibility\.checks is empty/.test(w.summary ?? ""), w.summary);
  }

  /* ── 1–6. one approval for the whole cycle ────────────────────────────── */
  const base = repo();
  {
    check("1 bug work without a cycle approval still asks", asked(CHECK(base, MAIN), "NO_ACTIVE_APPROVAL"), show(CHECK(base, MAIN)));
    start(base, "T1");
    check("1 …even with a task in progress", asked(CHECK(base, TEST), "NO_ACTIVE_APPROVAL"));
    const a = APPROVE(base);
    check("approve records the cycle approval", a?.ok === true && a.outcome === "CYCLE_APPROVED" && a.record_path === "docs/tasks/bugs/BUG-43.cycle-approval.json", JSON.stringify(a));
    const rec = JSON.parse(readFileSync(join(base.root, "docs/tasks/bugs/BUG-43.cycle-approval.json"), "utf-8"));
    check("the record is bound to the bug, the cycle, the approved plan, the branch and the scope", rec.work_id === W && rec.fix_cycle === 1 && rec.approved_by === "dana" && /^sha256:/.test(rec.approved_plan_fingerprint) && rec.branch === "fix/bug-43" && rec.status === "active" && Array.isArray(rec.approved_scope) && rec.approved_scope.length > 0, JSON.stringify(rec));
    check("the record carries no timestamp", !/\d{4}-\d{2}-\d{2}T/.test(JSON.stringify(rec)) && !("approved_at" in rec));
    check("2 the approval allows an in-scope edit", allowed(CHECK(base, TEST)), show(CHECK(base, TEST)));
    check("3 a second in-scope edit does not ask again", allowed(CHECK(base, TEST)) && allowed(CHECK(base, MAIN)));
    complete(base, "T1", [TEST], ["The test fails on the current code for the documented reproduction"]);
    start(base, "T2");
    check("4 an edit during T2 is allowed by the same Cycle 1 approval", allowed(CHECK(base, MAIN)));
    complete(base, "T2", [MAIN], [REPRO, "T1's test passes"], true);
    start(base, "T3");
    check("5 an edit during T3 is allowed by the same approval", allowed(CHECK(base, VM)) && allowed(CHECK(base, VM_TEST)));
    check("6 no per-task re-approval: the record was written once", JSON.parse(readFileSync(join(base.root, "docs/tasks/bugs/BUG-43.cycle-approval.json"), "utf-8")).approved_plan_fingerprint === rec.approved_plan_fingerprint && STATUS(base)?.outcome === "APPROVED");
    check("non-code files are not the helper's business", CHECK(base, "README.md")?.decision === "ask" || CHECK(base, "README.md")?.outcome === "NOT_CODE");

    /* ── 7–9. scope enforcement and expansion ──────────────────────────── */
    check("7 an out-of-scope file asks, and says it is out of scope", asked(CHECK(base, OUTSIDE), "OUT_OF_SCOPE") && /out of (the approved )?scope/i.test(CHECK(base, OUTSIDE).reason));
    check("7 a file in another repository asks", asked(api.checkEdit?.({ file: join(TMP, "elsewhere/x.kt"), cwd: base.root })));
    const e = EXPAND(base, OUTSIDE);
    check("8 an approved expansion is recorded", e?.ok === true && e.outcome === "SCOPE_EXPANDED", JSON.stringify(e));
    check("8 …and allows that file afterwards", allowed(CHECK(base, OUTSIDE)));
    check("8 …and only that file", asked(CHECK(base, "app/src/main/java/com/acme/checkout/CheckoutRepository.kt"), "OUT_OF_SCOPE"));
    const exp = JSON.parse(readFileSync(join(base.root, "docs/tasks/bugs/BUG-43.cycle-approval.json"), "utf-8")).expansions;
    check("8 the expansion records the file, the task, the reason and who approved it", exp.length === 1 && exp[0].path === OUTSIDE && exp[0].task === "T2" && exp[0].reason && exp[0].approved_by === "dana");
    const ng = EXPAND(base, NON_GOAL);
    check("9 a file a non-goal names is never silently expanded — it routes back to /analyze-bug", ng?.ok === false && ng.code === "NON_GOAL_CONFLICT" && /analyze-bug/.test(ng.route ?? ""), JSON.stringify(ng));
    check("9 a declared contradiction routes back too", EXPAND(base, "app/src/main/java/com/acme/checkout/CheckoutFormat.kt", { contradictsNonGoal: true })?.code === "NON_GOAL_CONFLICT");
    check("9 …and the file stays out of scope", asked(CHECK(base, NON_GOAL), "OUT_OF_SCOPE"));
    check("an expansion needs an explicit approver", EXPAND(base, "app/src/main/java/com/acme/checkout/A.kt", { by: "" })?.ok === false);
    check("an expansion names a task of the current cycle", EXPAND(base, "app/src/main/java/com/acme/checkout/A.kt", { task: "C9-T1" })?.ok === false);
    check("the plan is never rewritten by an expansion", readFileSync(base.plan, "utf-8") === (() => { const r2 = repo(); return readFileSync(r2.plan, "utf-8"); })());

    /* ── 16. completion consumes it ────────────────────────────────────── */
    complete(base, "T3", [VM], ["The view model exposes the discounted total"]);
    check("16 a completed cycle invalidates the approval", asked(CHECK(base, VM), "CYCLE_COMPLETE"), show(CHECK(base, VM)));
    check("16 status reports it consumed", STATUS(base)?.outcome === "CYCLE_COMPLETE" && STATUS(base).active === false);
    check("16 a completed cycle cannot be approved again", APPROVE(base)?.ok === false);
  }

  /* ── 10–15. automatic invalidation ────────────────────────────────────── */
  {
    const r = repo();
    start(r, "T1");
    APPROVE(r);
    writeFileSync(r.plan, readFileSync(r.plan, "utf-8").replace("cart badge, tax rounding", "cart badge, tax rounding, analytics"));
    check("11 a stale plan approval invalidates the edit approval", asked(CHECK(r, TEST), "PLAN_APPROVAL_STALE"), show(CHECK(r, TEST)));
    approveWorkPackage(r.plan, { by: "dana", fingerprint: approvalFingerprint(readFileSync(r.plan)) as string });
    check("10 a changed (even re-approved) Bug Work Plan invalidates it", asked(CHECK(r, TEST), "PLAN_CHANGED"), show(CHECK(r, TEST)));
    check("18 resume after a changed plan requires a new approval", STATUS(r)?.active === false && APPROVE(r)?.ok === true && allowed(CHECK(r, TEST)));
  }
  {
    const r = repo();
    start(r, "T1");
    APPROVE(r);
    writeFileSync(r.plan, PLAN2);
    approveWorkPackage(r.plan, { by: "dana", fingerprint: approvalFingerprint(readFileSync(r.plan)) as string });
    check("12 a fix_cycle change invalidates the approval", asked(CHECK(r, TEST), "CYCLE_CHANGED"), show(CHECK(r, TEST)));
    check("13 a Cycle 1 approval cannot authorize Cycle 2", asked(CHECK(r, BANNER)) && STATUS(r)?.active === false);
    const recPath = join(r.root, "docs/tasks/bugs/BUG-43.cycle-approval.json");
    const forged = JSON.parse(readFileSync(recPath, "utf-8"));
    forged.fix_cycle = 2;
    writeFileSync(recPath, JSON.stringify(forged));
    check("13 a record edited to claim Cycle 2 is invalid", asked(CHECK(r, BANNER)) && ["INVALID_APPROVAL", "PLAN_CHANGED"].includes(CHECK(r, BANNER).outcome), show(CHECK(r, BANNER)));
  }
  {
    const r = repo();
    start(r, "T1");
    APPROVE(r);
    git(r.root, "checkout", "-q", "-b", "other");
    check("14 a different branch invalidates the approval", asked(CHECK(r, TEST), "WRONG_BRANCH"), show(CHECK(r, TEST)));
    git(r.root, "checkout", "-q", "fix/bug-43");
    check("14 …and it holds again on its own branch", allowed(CHECK(r, TEST)));
    const run = start(r, "T1", "restart");
    check("17 resume with the same valid state reuses the approval (a new run, no new approval)", typeof run === "string" && allowed(CHECK(r, TEST)));
    const ab = abandonTask(r.root, W, "T1", run, "developer stopped", r.plan);
    check("15 abandoned work invalidates the approval", ab.status === "written" && asked(CHECK(r, TEST), "WORK_NOT_IN_PROGRESS"), show(CHECK(r, TEST)));
    start(r, "T1", "start");
    check("15 …until bug work is in progress again", allowed(CHECK(r, TEST)));
    const rv = api.revokeCycle?.({ root: r.root, work: W });
    check("an approval can be revoked", rv?.ok === true && asked(CHECK(r, TEST), "NO_ACTIVE_APPROVAL"));
  }
  {
    const r = repo({ branch: "main" });
    start(r, "T1");
    const a = APPROVE(r);
    check("20 a cycle is never approved on main/master", a?.ok === false && a.code === "BRANCH_PROTECTED", JSON.stringify(a));
    check("20 the main-branch hook still blocks every write, approved or not", hook(MAIN_HOOK, edit(r, TEST), { CLAUDE_PROJECT_DIR: r.root }).code === 2);
  }
  {
    const r = repo();
    start(r, "T1");
    APPROVE(r);
    const recPath = join(r.root, "docs/tasks/bugs/BUG-43.cycle-approval.json");
    const rec = JSON.parse(readFileSync(recPath, "utf-8"));
    writeFileSync(recPath, JSON.stringify({ ...rec, approved_scope: [...rec.approved_scope, { path: OUTSIDE, kind: "file", source: "hand-edit" }] }));
    check("24 a hand-widened scope invalidates the record", asked(CHECK(r, OUTSIDE), "INVALID_APPROVAL"), show(CHECK(r, OUTSIDE)));
    // Resealed by hand, so only the derived-scope comparison can catch it.
    const widened = { ...rec, approved_scope: [...rec.approved_scope, { path: OUTSIDE, kind: "file", source: "hand-edit" }] };
    delete widened.record_fingerprint;
    writeFileSync(recPath, JSON.stringify({ ...widened, record_fingerprint: `sha256:${sha(canonical(widened))}` }));
    check("24 a resealed, hand-widened scope still differs from what the plan derives", asked(CHECK(r, OUTSIDE), "INVALID_APPROVAL"), show(CHECK(r, OUTSIDE)));
    // Not resealed: a hand-added expansion — only the seal can catch it.
    writeFileSync(recPath, JSON.stringify({ ...rec, expansions: [{ path: OUTSIDE, task: "T1", reason: "x", approved_by: "dana" }] }));
    check("24 a hand-added expansion invalidates the record", asked(CHECK(r, OUTSIDE), "INVALID_APPROVAL") && asked(CHECK(r, TEST), "INVALID_APPROVAL"), show(CHECK(r, OUTSIDE)));
    writeFileSync(recPath, "{ not json");
    check("an unreadable record asks", asked(CHECK(r, TEST), "INVALID_APPROVAL"));
  }

  /* ── 19, 25. the hook ─────────────────────────────────────────────────── */
  {
    const r = repo();
    start(r, "T1");
    const before = hook(HOOK, edit(r, TEST));
    check("1 hook: bug work without approval asks", before.code === 0 && before.decision === "ask");
    APPROVE(r);
    const h = hook(HOOK, edit(r, TEST));
    check("2 hook: an approved in-scope edit is allowed", h.code === 0 && h.decision === "allow", h.stdout + h.stderr);
    check("2 hook: Write and MultiEdit too", hook(HOOK, edit(r, MAIN, "Write")).decision === "allow" && hook(HOOK, edit(r, MAIN, "MultiEdit")).decision === "allow");
    const out = hook(HOOK, edit(r, OUTSIDE));
    check("7 hook: an out-of-scope edit asks and explains why", out.decision === "ask" && /out of (the approved )?scope/i.test(out.reason) && /bug:BUG-43/.test(out.reason), out.reason);
    check("hook: a relative path resolves against the session's cwd", hook(HOOK, { tool_name: "Edit", tool_input: { file_path: TEST }, cwd: r.root }).decision === "allow");
    check("25 hook: no helper, no allow — it fails closed", hook(HOOK, edit(r, TEST), { CLAUDE_PLUGIN_ROOT: join(TMP, "no-plugin") }).decision === "ask");

    /* ── Node.js preflight: an unsupported Node.js on Claude Code's PATH ─────── */
    // A stand-in `node` that behaves like Node 20: every .ts script fails to load, and the
    // preflight reports what scripts/node-preflight.mjs itself decides for v20.19.5.
    const fakeNode = (name: string, preflightOut: string, preflightExit: number) => {
      const bin = join(TMP, name);
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "preflight.out"), preflightOut);
      writeFileSync(join(bin, "node"), [
        "#!/bin/bash",
        'for a in "$@"; do case "$a" in *node-preflight.mjs) cat "$(dirname "$0")/preflight.out"; exit ' + preflightExit + ";; esac; done",
        `echo 'TypeError [ERR_UNKNOWN_FILE_EXTENSION]: Unknown file extension ".ts"' >&2`,
        "exit 1",
        "",
      ].join("\n"), { mode: 0o755 });
      return { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` };
    };
    const OLD = "/opt/node-20/bin/node";
    const node20 = fakeNode("node-20", JSON.stringify(preflight("20.19.5", OLD)) + "\n", 1);
    const n20 = hook(HOOK, edit(r, TEST), node20);
    check("Node: on an unsupported Node.js an approved in-scope edit asks — never allows", n20.code === 0 && n20.decision === "ask", n20.stdout + n20.stderr);
    check("Node: Write and MultiEdit ask too", hook(HOOK, edit(r, MAIN, "Write"), node20).decision === "ask" && hook(HOOK, edit(r, MAIN, "MultiEdit"), node20).decision === "ask");
    check("Node: the ask keeps the original reason and says why it repeats", n20.reason.startsWith(ORIGINAL_ASK(join(r.root, TEST))) && /Bug Fix Cycle approvals cannot be checked/.test(n20.reason) && /every code edit/.test(n20.reason), n20.reason);
    check("Node: the ask names the Node.js found, where it is, and what is required", n20.reason.includes("v20.19.5") && n20.reason.includes(OLD) && n20.reason.includes(REQUIRED), n20.reason);
    check("Node: an out-of-scope edit on an unsupported Node.js still asks", hook(HOOK, edit(r, OUTSIDE), node20).decision === "ask");
    const crashed = hook(HOOK, edit(r, TEST), fakeNode("node-crash", "Segmentation fault\n", 139));
    check("Node: a preflight that fails unexpectedly keeps the safe fallback — the plain ask", crashed.decision === "ask" && crashed.reason === ORIGINAL_ASK(join(r.root, TEST)), crashed.reason);
    const contradicts = hook(HOOK, edit(r, TEST), fakeNode("node-odd", JSON.stringify(preflight("24.0.0", OLD)) + "\n", 0));
    check("Node: a preflight that reports a supported Node.js adds nothing — the plain ask", contradicts.decision === "ask" && contradicts.reason === ORIGINAL_ASK(join(r.root, TEST)), contradicts.reason);
    check("Node: with a supported Node.js back on PATH the approved edit is allowed again", hook(HOOK, edit(r, TEST)).decision === "allow");
    check("hook: the cycle approval record itself is never written through Write/Edit", hook(HOOK, edit(r, "docs/tasks/bugs/BUG-43.cycle-approval.json", "Write")).decision === "ask");
    check("hook: other non-code files still pass through untouched", hook(HOOK, edit(r, "docs/notes.md")).stdout.trim() === "");
    const src = read("hooks/require-approval-before-code.sh");
    check("25 hook: the decision comes from the helper's output, not from shell logic", /scripts\/edit-approval\.ts" check/.test(src) && !/bug-work-plan|task-state|fix_cycle|approved_scope/.test(src));
    // 2026-11-22, 0.8.0 integration remediation (A1): decisions are written by hook_decision (hooks/lib/hook-json.sh)
    // instead of jq — still exactly one allow, and only on the helper's exact "allow".
    check("25 hook: it allows only on the helper's exact allow decision", /\[ "\$decision" = "allow" \]/.test(src) && (src.match(/hook_decision allow/g) ?? []).length === 1 && !/permissionDecision[\\"]*: *[\\"]*allow/.test(src));

    /* ── 19. feature work: unchanged ─────────────────────────────────── */
    const f = join(TMP, `feature-${++n}`);
    mkdirSync(join(f, "docs/tasks"), { recursive: true });
    mkdirSync(join(f, "src"), { recursive: true });
    git(f, "init", "-q", "-b", "feat/checkout");
    writeFileSync(join(f, "docs/tasks/checkout-task-state.json"), JSON.stringify({ schemaVersion: 1, feature: "checkout", tasks: { T1: { state: "in-progress" } } }));
    const fh = hook(HOOK, { tool_name: "Edit", tool_input: { file_path: join(f, "src/app.ts") }, cwd: f });
    // 0.8.0: the ask keeps its original reason and appends the guidance naming the Ono command (re-pinned on purpose; the decision is unchanged).
    check("19 feature work: every code edit still asks, with the original reason", fh.code === 0 && fh.decision === "ask" && fh.reason.startsWith(ORIGINAL_ASK(join(f, "src/app.ts"))), fh.reason);
    check("19 feature work: the ask names the in-progress feature task and its command", /Feature task in progress: checkout T1 \(\/ono-mobile-dev-plugin:implement-task\)/.test(fh.reason), fh.reason);
    check("19 feature work on an unsupported Node.js still asks", hook(HOOK, { tool_name: "Edit", tool_input: { file_path: join(f, "src/app.ts") }, cwd: f }, node20).decision === "ask");
    check("19 feature work: the helper never allows it", asked(api.checkEdit?.({ file: join(f, "src/app.ts"), cwd: f })));
    // A feature task in progress beside an approved bug cycle: the relaxation applies to bug work only.
    writeFileSync(join(r.root, "docs/tasks/checkout-task-state.json"), JSON.stringify({ schemaVersion: 1, feature: "checkout", tasks: { T4: { state: "in-progress" } } }));
    check("19 a feature task in progress turns the relaxation off", asked(CHECK(r, TEST), "FEATURE_WORK_ACTIVE"), show(CHECK(r, TEST)));
    rmSync(join(r.root, "docs/tasks/checkout-task-state.json"));
    check("…and back on once it is not", allowed(CHECK(r, TEST)));

    /* ── 21–23. secrets, commits, pushes ─────────────────────────────── */
    const secret = ["AKIA", "ABCDEFGHIJKLMNOP"].join("");
    const sh = hook(SECRETS_HOOK, { tool_name: "Write", tool_input: { file_path: join(r.root, TEST), content: `val k = "${secret}"` }, cwd: r.root });
    check("21 secret protection still blocks an approved in-scope write", sh.code === 2, sh.stderr);
    for (const cmd of ["git commit -m fix", "git push origin fix/bug-43"]) {
      const b = hook(HOOK, { tool_name: "Bash", tool_input: { command: cmd }, cwd: r.root });
      check(`22/23 the approval hook grants nothing for \`${cmd}\``, b.code === 0 && b.stdout.trim() === "");
    }
    const helper = read("scripts/edit-approval.ts").replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    check("22/23 the helper never commits, pushes or merges", !/["'](commit|push|merge)["']/.test(helper));
    check("22 commits stay a human act", /never creates a git commit/i.test(read("commands/implement-task.md")) && /does not (grant|permit)[^.]*commit/i.test(read("commands/implement-task.md")));
  }

  /* ── 26–29. boundaries ────────────────────────────────────────────────── */
  {
    check("the record is a store artifact, never part of the reviewed code", isStoreArtifact("docs/tasks/bugs/BUG-43.cycle-approval.json") && !isStoreArtifact("docs/tasks/bugs/BUG-43.cycle-approval.json.bak"));
    const PINS: Record<string, string> = {
      "hooks/require-approval-before-code.json": "37f5f2e5dbe97ccac0f432a7b3eacc6f8595b0d2a60ade3674df0f6ec69db043",
      // 0.7.6: the branch hook fails closed without jq, covers NotebookEdit and no longer blocks files outside the project repository — on purpose; re-pinned.
      "hooks/block-main-branch-changes.json": "5be63f8a2207df6847c54ee1422c98fbe113a26290696d927c7da4d5a67ed92f",
      // 0.7.6: the branch hook fails closed without jq, covers NotebookEdit and no longer blocks files outside the project repository — on purpose; re-pinned.
      // 2026-11-22, 0.8.0 integration remediation — re-pinned on purpose. hooks: A1 — the payload is read through hooks/lib/hook-json.sh (jq, else Node.js, else fail closed). Decisions unchanged.
      // 2026-11-25, 0.9.2 — re-pinned on purpose: one Git-Bash-only block converts native Windows paths (C:\…, C:/…) before the path checks, and blocks drive-relative and UNC paths on main/master; without the block the hook is the 0.9.1 hook byte for byte (hook-checkout.test.ts § 4).
      // 2026-11-26, 0.9.3 — re-pinned on purpose (DEV-08): one marked block compares folders by identity (-ef, physical and as-written resolution), so a case alias, an 8.3 name or <link>/.. of the repository is blocked on main; without the block the hook is the 0.9.2 hook byte for byte (hook-checkout.test.ts § 4).
      "hooks/block-main-branch-changes.sh": "d23d898dc6b304093202712f4893b817a32b686a10a4abf32fb5ace7de8d7d01",
      // 0.7.6: protect-secrets fails closed without jq or on an unreadable call, and scans NotebookEdit — on purpose; re-pinned.
      "hooks/protect-secrets.json": "b4b4350722c03853c22a91f53d0b25d6bc0898b8d9e51ec821a73e62242d003c",
      // 0.7.6: protect-secrets fails closed without jq or on an unreadable call, and scans NotebookEdit — on purpose; re-pinned.
      // 2026-11-22, 0.8.0 integration remediation — re-pinned on purpose. hooks: A1 — the payload is read through hooks/lib/hook-json.sh (jq, else Node.js, else fail closed); grep failure blocks. Decisions unchanged.
      // 2026-11-26, 0.9.3 — re-pinned on purpose (DEV-12): the env-file check compares the file name and the credential key without regard to case and accepts `export` and spaces around `=`; every pattern and exemption is unchanged (hooks.test.ts § 6).
      // 2026-11-29, 0.9.4 — re-pinned on purpose (DEV-12 correction): an env file is one by its own name (.env, .env.*, *.env, .envrc, in its Windows spellings), not by ".env" elsewhere in its path; a value that is exactly a configuration reference (process.env.X, import.meta.env.X, BuildConfig.X, Config.X, ${X}) is not a credential; every pattern and placeholder rule is unchanged (hooks.test.ts § 7).
      "hooks/scan-for-secrets.sh": "e15e889c6dc8ef2f183f31348bb7f6514bff232e8ba20060c7e58798d21faf56",
      "agents/feature-implementer.md": "052fec8ac10f83b1b78a94eca52a0260be977fcd4c92c629db91fd66d7b49991",
    };
    for (const [f, h] of Object.entries(PINS)) check(`20/21 ${f} is byte-identical`, sha(readFileSync(join(REPO_ROOT, f))) === h);
    const it = read("commands/implement-task.md");
    const featurePart = it.slice(it.indexOf("\n## 2. "));
    check("29 /implement-task's feature sections never mention the cycle approval", !/edit-approval|cycle approval/i.test(featurePart));
    const bug = it.slice(it.indexOf("## 1a. Bug work")).split("\n## 2. ")[0];
    // 0.9.7 R1: once per cycle, as one native confirmation of the decision call (no chat question, no typed name).
    check("UX: /implement-task approves once per cycle — one decision call, one native confirmation", /scripts\/edit-approval\.ts" approve bug:<bug_key> --root "<TARGET_ROOT>" --by "<user\.name> <user\.email>"/.test(bug) && /the developer's one confirmation/.test(bug) && !/Implement Fix Cycle <n>\?/.test(bug));
    check("UX: no re-approval between tasks of an approved cycle", /without asking again/i.test(bug));
    check("UX: an out-of-scope file stops before the edit, with file, why, task and non-goal", /scripts\/edit-approval\.ts" expand/.test(bug) && ["requested file", "why", "task", "non-goal"].every((w) => bug.toLowerCase().includes(w)));
    const ab = read("commands/analyze-bug.md");
    check("UX: /analyze-bug's one decision is the plan and its cycle together", /scripts\/edit-approval\.ts" approve bug:<bug_key> [^\n]*--plan-fingerprint/.test(ab) && /the planned scope \(files\)/.test(ab) && !/Implement Fix Cycle <n>\?/.test(ab));
    check("the suite is registered", read("scripts/check.ts").includes('"edit-approval"'));
  }

  /* ── 0.8.0: Tier A coverage, list synchronisation, workflow guidance ───── */
  {
    const hookText = read("hooks/require-approval-before-code.sh");
    const m = /\n  (\*\.ts\|[^)]*)\)\n/.exec(hookText);
    const hookExts = m ? m[1].split("|").map((x) => x.replace(/^\*/, "")) : [];
    check("sync: the hook's code-file pattern equals CODE_EXTENSIONS, in order", JSON.stringify(hookExts) === JSON.stringify(EA.CODE_EXTENSIONS), JSON.stringify(hookExts));
    check("sync: no extension is listed twice", new Set(EA.CODE_EXTENSIONS).size === EA.CODE_EXTENSIONS.length);
    // 0.9.3 (DEV-09): the hook and the helper classify every spelling the same way — executed, not compared as text.
    // 2026-11-29, 0.9.4 — expectation changed on purpose (DEV-17): nameForms also returns each of the four
    // spellings with the APFS case folds to ASCII applied (ſ→s, Kelvin sign→k, ß/ẞ→ss), so it now has eight.
    check("sync: nameForms gives the name, the part before a colon, both without trailing dots and spaces, and each of those with the APFS folds",
      JSON.stringify(EA.nameForms("C:\\repo\\src\\a.ts. ::$DATA")) === JSON.stringify(["a.ts. ::$DATA", "a.ts. ", "a.ts. ::$DATA", "a.ts", "a.ts. ::$DATA", "a.ts. ", "a.ts. ::$DATA", "a.ts"]) &&
      JSON.stringify(EA.nameForms("/r/src/X.TS")) === JSON.stringify(Array(8).fill("X.TS")) &&
      JSON.stringify(EA.nameForms("/r/src/x.t\u017f").slice(4)) === JSON.stringify(Array(4).fill("x.ts")) &&
      JSON.stringify(EA.nameForms("/r/M.\u212At").slice(4)) === JSON.stringify(Array(4).fill("M.kt")) &&
      JSON.stringify(EA.nameForms("/r/b.c\u00df").slice(4)) === JSON.stringify(Array(4).fill("b.css")) &&
      JSON.stringify(EA.nameForms("/r/b.C\u1E9E").slice(4)) === JSON.stringify(Array(4).fill("b.Css")));
    const corpus = [
      ...EA.CODE_EXTENSIONS.flatMap((e) => [`src/f${e}`, `src/F${e.toUpperCase()}`, `src/f${e}.`, `src/f${e} `, `src/f${e}::$DATA`, `src/f${e.toUpperCase()}:s`]),
      "README.md", "README.MD", ".env", ".ENV", "config.json", "a.tsx.bak", "a.ts.orig", "Podfile", "notes.md:x.ts", "x:y.ts", "a.TS.md", "docs/a.MDX",
    ];
    const differ = corpus.filter((f) => {
      const h = hook(HOOK, { tool_name: "Write", tool_input: { file_path: `/nowhere-093/${f}`, content: "x" } });
      const hookCode = h.code === 0 && h.decision === "ask";
      return hookCode !== EA.isCode(f);
    });
    check(`sync: the hook and isCode agree on all ${corpus.length} names (case, trailing dots/spaces, stream syntax, non-code)`, differ.length === 0, differ.join(", "));
    // 0.9.4 (DEV-17): the letters case-insensitive APFS folds to ASCII. Every code extension written
    // with them is code for both, under C, C.UTF-8 and en_US.UTF-8 alike (0.9.3's hook folded the
    // Kelvin sign only under a UTF-8 locale, and the helper always did). Look-alikes that no
    // filesystem folds (fullwidth, Cyrillic, dotless i, and İ, which a UTF-8 bash would lower-case to i) stay non-code; NFC and NFD agree.
    const folded = EA.CODE_EXTENSIONS.flatMap((e) => [
      ...(e.includes("s") ? [e.replace(/s/g, "\u017F")] : []),
      ...(e.includes("k") ? [e.replace(/k/g, "\u212A")] : []),
      ...(e.includes("ss") ? [e.replace("ss", "\u00DF"), e.replace("ss", "\u1E9E").toUpperCase()] : []),
    ]).map((e) => `src/f${e}`);
    const lookalikes = ["src/x.\uFF54\uFF53", "src/x.t\u0455", "src/x.t\u0131", "src/app.sw\u0130ft", "src/r\u00E9sum\u00E9.md", "src/re\u0301sume\u0301.md", "docs/\u017Fpec.md"];
    const unicodeCorpus = [...folded, "src/caf\u00E9.ts", "src/cafe\u0301.ts", ...lookalikes];
    check(`DEV-17: the corpus covers the APFS folds (${folded.length} folded code names)`, folded.length >= 20 && folded.every((f) => EA.isCode(f)) && lookalikes.every((f) => !EA.isCode(f)));
    for (const locale of ["C", "C.UTF-8", "en_US.UTF-8"]) {
      const diff = unicodeCorpus.filter((f) => {
        const h = hook(HOOK, { tool_name: "Write", tool_input: { file_path: `/nowhere-094/${f}`, content: "x" } }, { LC_ALL: locale, LANG: locale });
        return (h.code === 0 && h.decision === "ask") !== EA.isCode(f);
      });
      check(`DEV-17: under LC_ALL=${locale} the hook and isCode agree on all ${unicodeCorpus.length} Unicode names`, diff.length === 0, diff.join(", "));
    }
    check("DEV-09: an upper-case code file outside any repository reaches the helper as code (not NOT_CODE) and still asks",
      EA.checkEdit({ file: "/nowhere-093/src/X.TS" }).outcome !== "NOT_CODE" && EA.checkEdit({ file: "/nowhere-093/src/X.TS" }).decision === "ask");
    const TIER_A = [".c", ".cc", ".cxx", ".hpp", ".hh", ".mjs", ".cjs", ".mts", ".cts", ".gradle", ".groovy", ".css", ".scss", ".sass", ".less"];
    check("Tier A: every Tier A extension is a code extension", TIER_A.every((e) => EA.CODE_EXTENSIONS.includes(e)));
    const plain = join(TMP, "tier-a");
    mkdirSync(plain, { recursive: true });
    git(plain, "init", "-q", "-b", "feature/x");
    for (const ext of TIER_A) {
      const h = hook(HOOK, { tool_name: "Write", tool_input: { file_path: join(plain, `src/file${ext}`), content: "x" }, cwd: plain });
      check(`Tier A: a ${ext} write asks`, h.code === 0 && h.decision === "ask", JSON.stringify(h));
    }
    for (const f of ["README.md", "config.json", "build.yaml", "docs/notes.txt", "Podfile", ".env.example"]) {
      const h = hook(HOOK, { tool_name: "Write", tool_input: { file_path: join(plain, f), content: "x" }, cwd: plain });
      check(`Tier B and docs are unchanged: ${f} passes through`, h.code === 0 && h.stdout === "", JSON.stringify(h));
    }
    const none = hook(HOOK, { tool_name: "Write", tool_input: { file_path: join(plain, "src/a.ts"), content: "x" }, cwd: plain });
    check("guidance: with no Ono work, the ask names the entry commands", none.decision === "ask" && /No Ono workflow is active/.test(none.reason) &&
      ["/ono-mobile-dev-plugin:analyze-bug", "/ono-mobile-dev-plugin:analyze-feature", "/ono-mobile-dev-plugin:implement-task"].every((c) => none.reason.includes(c)), none.reason);
    check("guidance: the ask keeps the original reason first", none.reason.startsWith(ORIGINAL_ASK(join(plain, "src/a.ts"))));
    check("guidance: the helper never turns guidance into an allow", api.checkEdit({ file: join(plain, "src/a.ts"), cwd: plain }).decision === "ask");
    check("guidance: bug work in progress without a cycle approval names implement-task bug:", /Bug work is in progress \(bug:BUG-9\)/.test(EA.workflowGuidance([], ["bug:BUG-9"])));
    const src = read("scripts/edit-approval.ts");
    check("guidance: the helper does no intent routing (no prompt or keyword matching)", !/prompt|intent|keyword/i.test(src.slice(src.indexOf("export function workflowGuidance"), src.indexOf("/** In-progress feature tasks"))));
  }

  /* ── 0.9.5 (PR #70 Windows CI): another spelling of the repository root ──── */
  // The same directory may be named two ways — a Windows 8.3 short name against git's long name, or
  // another letter case on a case-insensitive volume. A legitimate alias of the root must not refuse
  // an approved edit; reconciling it must never authorise a file the approval does not cover.
  {
    const r = repo();
    start(r, "T1");
    APPROVE(r);
    const aliases = aliasesOf(r.root);
    console.log(`INFO  alias: ${aliases.length ? aliases.map((a) => `${a.kind} ${a.path}`).join(" · ") : `none on this platform/volume (${process.platform}) — the alias cases below did not run`}`);
    if (process.platform === "win32") check("AL-0 on Windows a genuine alias of the repository root exists (its long name or 8.3 short name)", aliases.some((a) => a.kind.startsWith("Windows")), JSON.stringify(aliases));
    for (const { kind, path: alias } of aliases) {
      const at = (rel: string) => api.checkEdit({ file: join(alias, rel), cwd: alias });
      check(`AL-1 (${kind}) an approved in-scope edit named through the alias is allowed`, allowed(at(TEST)), show(at(TEST)));
      const viaHook = hook(HOOK, { tool_name: "Edit", tool_input: { file_path: join(alias, TEST), old_string: "a", new_string: "b" }, cwd: alias });
      check(`AL-1b (${kind}) …and the hook itself allows it`, viaHook.decision === "allow", JSON.stringify(viaHook));
      check(`AL-2 (${kind}) an out-of-scope file named through the alias still asks (OUT_OF_SCOPE)`, asked(at(OUTSIDE), "OUT_OF_SCOPE"), show(at(OUTSIDE)));
      check(`AL-3 (${kind}) a non-goal file named through the alias is never allowed`, at(NON_GOAL).decision === "ask", show(at(NON_GOAL)));
      check(`AL-4 (${kind}) a new file outside the repository, reached from the alias with .., is never allowed`, api.checkEdit({ file: join(alias, "..", `elsewhere-${n}`, TEST), cwd: alias }).decision === "ask");
      const upper = TEST.replace(/[a-z]/, (c) => c.toUpperCase());
      check(`AL-5 (${kind}) only the root's spelling is reconciled: another spelling below the root is not re-spelled into scope`, at(upper).decision === "ask", show(at(upper)));
    }
    // An in-scope file that is a link to a file outside the repository: outside, through any spelling.
    const r2 = repo();
    start(r2, "T1");
    APPROVE(r2);
    const outsideDir = join(TMP, `outside-${n}`);
    mkdirSync(outsideDir, { recursive: true });
    const target = join(outsideDir, "CheckoutTotalsTest.kt");
    writeFileSync(target, "// outside\n");
    let linked = false;
    try {
      rmSync(join(r2.root, TEST));
      symlinkSync(target, join(r2.root, TEST), "file");
      linked = true;
    } catch (e) {
      console.log(`INFO  AL-6 a file symlink cannot be created here (${(e as Error).message}) — the link cases did not run`);
    }
    if (linked) {
      const outsideAsk = (x: any) => asked(x, "NO_ACTIVE_APPROVAL") && /outside its repository/.test(x.reason);
      check("AL-6 an in-scope name that links outside the repository asks — the file is outside", outsideAsk(CHECK(r2, TEST)), show(CHECK(r2, TEST)));
      for (const { kind, path: alias } of aliasesOf(r2.root)) {
        const x = api.checkEdit({ file: join(alias, TEST), cwd: alias });
        check(`AL-6b (${kind}) …and through the alias too: the alias never moves a linked file inside`, outsideAsk(x), show(x));
      }
    }
  }

  /* ── 0.9.5 (PR #70 Windows CI): conventional test files, through the real hook ── */
  // Scope paths are repository-relative with "/" on every platform. The derived test paths are built
  // with path.posix, so on Windows they match too — and the derivation itself is unchanged: exactly
  // the platform's conventional names, minus anything a non-goal names (exact or nested directory).
  {
    const TS = "web/src/checkout/total.ts";
    const SWIFT = "CheckoutKit/Totals/Totals.swift";
    const VM_ANDROID = "app/src/androidTest/java/com/acme/checkout/CheckoutViewModelTest.kt";
    const intended = [VM_TEST, VM_ANDROID, "app/src/androidTest/java/com/acme/checkout/CheckoutTotalsTest.kt", "web/src/checkout/total.test.ts", "web/src/checkout/total.spec.ts", "CheckoutKitTests/TotalsTests.swift"];
    const excluded = ["web/src/checkout/__tests__/total.test.ts", "CheckoutKitTests/Totals/TotalsTests.swift"];
    const plan = PLAN1
      .replace(`- **Affected files / areas:** \`${MAIN}\`, \`${VM}\``, `- **Affected files / areas:** \`${MAIN}\`, \`${VM}\`, \`${TS}\`, \`${SWIFT}\``)
      .replace(`coupon validation (\`${NON_GOAL}\`)`, `coupon validation (\`${NON_GOAL}\`), web test helpers (\`web/src/checkout/__tests__/\`), the nested Swift suite (\`${excluded[1]}\`)`);
    const r = repo({ plan });
    const s = api.cycleScope?.({ root: r.root, work: W });
    const paths: string[] = (s?.scope ?? []).map((e: any) => e.path);
    check("CT-1 every scope path is repository-relative with \"/\" — never \"\\\"", paths.length > 0 && paths.every((p) => !p.includes("\\") && !isAbsolute(p)), JSON.stringify(paths));
    check("CT-2 the conventional test files of every scoped source are in scope, as tests", intended.every((t) => s.scope.find((e: any) => e.path === t)?.kind === "test"), JSON.stringify(paths));
    check("CT-3 the derivation is not broadened: exactly the intended test files were added", JSON.stringify(s.scope.filter((e: any) => e.kind === "test").map((e: any) => e.path).sort()) === JSON.stringify([...intended].sort()), JSON.stringify(s.scope.filter((e: any) => e.kind === "test")));
    check("CT-4 a test path a non-goal names (exact, or under a non-goal directory) is never derived", excluded.every((t) => !paths.includes(t)), JSON.stringify(paths));
    start(r, "T1");
    APPROVE(r);
    for (const t of intended) {
      const h = hook(HOOK, edit(r, t));
      check(`CT-5 hook: the conventional test file ${t} is allowed`, h.decision === "allow", JSON.stringify(h));
    }
    const asks: [string, string][] = [
      ["web/src/checkout/__tests__/total.test.ts", "a conventional test under a non-goal directory"],
      ["CheckoutKitTests/Totals/TotalsTests.swift", "a conventional test a non-goal names exactly"],
      ["app/src/test/java/com/acme/checkout/CheckoutScreenTest.kt", "the test of an out-of-scope source"],
      ["app/src/test/java/com/acme/coupon/CouponValidatorTest.kt", "the test of a non-goal source"],
      ["app/src/test/java/com/acme/checkout/CheckoutViewModelTests.kt", "a name that is not the convention"],
      ["app/src/test/java/com/acme/CheckoutViewModelTest.kt", "the conventional name in another directory"],
      ["web/src/checkout/total.e2e.ts", "another suffix"],
    ];
    for (const [t, why] of asks) {
      const h = hook(HOOK, edit(r, t));
      check(`CT-6 hook: ${why} still asks (${t})`, h.decision === "ask", JSON.stringify([h.decision, h.reason.slice(0, 120)]));
    }
    const e = EXPAND(r, OUTSIDE);
    check("CT-7 a recorded expansion covers exactly its file", e?.ok === true && hook(HOOK, edit(r, OUTSIDE)).decision === "allow", JSON.stringify(e));
    check("CT-7 …never the expanded file's conventional test", hook(HOOK, edit(r, "app/src/test/java/com/acme/checkout/CheckoutScreenTest.kt")).decision === "ask");
    check("CT-8 a conventional test file outside the repository is never allowed", api.checkEdit({ file: join(TMP, `elsewhere-ct-${n}`, VM_TEST), cwd: r.root }).decision === "ask");
  }

  // 0.9.7 R1 (PF): the plan and its fix cycle approved as one decision, with --plan-fingerprint.
  {
    const draft = (o: { branch?: string } = {}) => {
      const r = repo(o);
      writeFileSync(r.plan, PLAN1); // back to the unapproved draft, as /analyze-bug presents it
      return r;
    };
    const RECORD = (r: Repo) => join(r.root, "docs/tasks/bugs/BUG-43.cycle-approval.json");
    const planStatus = (r: Repo) => /^status: (\S+)/m.exec(readFileSync(r.plan, "utf-8"))?.[1];
    const fp = (r: Repo) => approvalFingerprint(readFileSync(r.plan)) as string;
    const BOTH = (r: Repo, f: string, extra: Record<string, unknown> = {}) => api.approveCycle?.({ root: r.root, work: W, by: "dana", planFingerprint: f, ...extra });

    let r = draft();
    check("PF-0 the fixture plan starts as a draft", planStatus(r) === "draft", String(planStatus(r)));
    const ok = BOTH(r, fp(r));
    check("PF-1 one call approves the plan and its cycle", ok?.ok === true && ok.outcome === "CYCLE_APPROVED" && ok.plan_approval?.approval_fingerprint === fp(r) && planStatus(r) === "approved" && existsSync(RECORD(r)), JSON.stringify(ok));
    start(r, "T1");
    check("PF-1 …and an in-scope edit is then allowed without asking", hook(HOOK, edit(r, MAIN)).decision === "allow");
    check("PF-1 …an out-of-scope edit still asks", hook(HOOK, edit(r, OUTSIDE)).decision === "ask");

    r = draft();
    const wrong = BOTH(r, "sha256:" + "0".repeat(64));
    check("PF-2 a fingerprint of other content approves neither", wrong?.ok === false && wrong.code === "FINGERPRINT_MISMATCH" && planStatus(r) === "draft" && !existsSync(RECORD(r)), JSON.stringify(wrong));

    r = draft();
    const shown = fp(r);
    writeFileSync(r.plan, readFileSync(r.plan, "utf-8").replace("cart badge", "cart badge, receipts"));
    const moved = BOTH(r, shown);
    check("PF-3 content changed after it was shown approves neither", moved?.ok === false && moved.code === "FINGERPRINT_MISMATCH" && planStatus(r) === "draft" && !existsSync(RECORD(r)), JSON.stringify(moved));

    r = draft({ branch: "main" });
    const onMain = BOTH(r, fp(r));
    check("PF-4 on a protected branch neither is approved (cycle preconditions first)", onMain?.ok === false && onMain.code === "BRANCH_PROTECTED" && planStatus(r) === "draft" && !existsSync(RECORD(r)), JSON.stringify(onMain));

    r = draft();
    const corr = BOTH(r, fp(r), { task: "T1" });
    check("PF-5 a same-cycle correction is never combined with the plan", corr?.ok === false && corr.code === "CORRECTION_NOT_COMBINED" && planStatus(r) === "draft", JSON.stringify(corr));

    r = draft();
    const noName = api.approveCycle?.({ root: r.root, work: W, by: "", planFingerprint: fp(r) });
    check("PF-6 an empty label approves neither", noName?.ok === false && planStatus(r) === "draft" && !existsSync(RECORD(r)), JSON.stringify(noName));

    r = draft();
    const cli = spawnSync(process.execPath, ["--no-warnings", join(HERE, "edit-approval.ts"), "approve", W, "--root", r.root, "--by", "dana", "--plan-fingerprint", fp(r)], { encoding: "utf-8" });
    const out = JSON.parse(cli.stdout || "{}");
    check("PF-7 the CLI takes --plan-fingerprint under the bug's lock", out.ok === true && out.outcome === "CYCLE_APPROVED" && planStatus(r) === "approved", cli.stdout.slice(0, 300));
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nall edit-approval checks passed" : `\n${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
