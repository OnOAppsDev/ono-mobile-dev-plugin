/**
 * scope-nongoals.test.ts
 *
 * DEV-26.1 (0.9.5): a path a non-goal names is never in a Bug Fix Cycle's approved code-edit
 * scope — including a path named only in a nested bullet under `**Non-goals:**` or
 * `**Changed non-goals:**`. Before, edit-approval.ts read only the label's own line, so a nested
 * excluded path listed elsewhere for editing stayed in scope, and could be added by an expansion.
 *
 * Only backticked repository paths exclude anything (the existing contract); prose never does.
 * Exercised through the real cycle approval, the edit check the hook uses, the hook itself,
 * expansions (new and previously recorded), re-approval, /analyze-bug's plan check and closed-work
 * ownership.
 *
 *   node --no-warnings scripts/scope-nongoals.test.ts
 */

import { execFileSync, spawnSync } from "child_process";
import { createHash } from "crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { delimiter, dirname, join } from "path";
import * as EA from "./edit-approval.ts";
import { approveThroughHistory } from "./bug-fixture.ts";
import { writeTaskState } from "./task-state.ts";
import { validateBugWorkPlan, labelledBlock } from "./bug-work-plan.ts";
import { canonical } from "./qa-release-gate.ts";
import { checkPlan } from "./analyze-bug.ts";

const HERE = import.meta.dirname ?? __dirname;
const REPO_ROOT = dirname(HERE);
const HOOK = join(REPO_ROOT, "hooks/require-approval-before-code.sh");
const QA = join(HERE, "fixtures/qa-bugs/acme-qa");
let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}
const git = (root: string, ...a: string[]) => execFileSync("git", ["-C", root, ...a], { encoding: "utf-8" }).trim();
const W = "bug:BUG-43";
const REPRO = "The reported reproduction path no longer fails: with SAVE10 applied, checkout shows the discounted total";
const MAIN = "app/src/main/java/com/acme/checkout/CheckoutTotals.kt";
const TEST = "app/src/test/java/com/acme/checkout/CheckoutTotalsTest.kt";
const VM = "app/src/main/java/com/acme/checkout/CheckoutViewModel.kt";
const VM_TEST = "app/src/test/java/com/acme/checkout/CheckoutViewModelTest.kt";
const BANNER = "app/src/main/java/com/acme/checkout/CheckoutBanner.kt";
const CMD = "./gradlew test --tests CheckoutTotalsTest";

const BASE = readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle1.md"), "utf-8")
  .replace("| T1 | S | T1's test passes; existing totals tests pass |", `| T1 | S | ${REPRO}; T1's test passes |`)
  .replace(`- **Affected files / areas:** \`${MAIN}\``, `- **Affected files / areas:** \`${MAIN}\`, \`${VM}\``)
  .replace(/(\| T2 \|[^\n]*\n)/, `$1| T3 | Show the discounted total in the view model | android | \`${VM}\` | T2 | S | The view model exposes the discounted total |\n`);
/** Nested non-goals: one names VM (also listed for editing — a conflict), one names BANNER, one is prose. */
const NESTED = BASE.replace("- **Non-goals:** coupon validation, cart badge, tax rounding.", [
  "- **Non-goals:** anything beyond the totals computation, specifically:",
  `  - The view model's presentation (\`${VM}\`).`,
  `  - The checkout banner, \`${BANNER}\`.`,
  "  - Coupon validation and tax rounding stay exactly as they are.",
].join("\n"));
/** Prose-only nesting: nothing is a path. */
const PROSE = BASE.replace("- **Non-goals:** coupon validation, cart badge, tax rounding.", [
  "- **Non-goals:** anything beyond the totals computation, specifically:",
  "  - The view model's presentation.",
  "  - Coupon validation and tax rounding stay exactly as they are.",
].join("\n"));

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "scope-nongoals-")));
let n = 0;
interface Repo { root: string; plan: string }
function repo(plan: string): Repo {
  const root = join(TMP, `repo-${++n}`);
  const p = join(root, "docs/bugs/BUG-43/bug-work-plan.md");
  mkdirSync(dirname(p), { recursive: true });
  for (const f of [MAIN, TEST, VM, VM_TEST, BANNER]) {
    mkdirSync(join(root, dirname(f)), { recursive: true });
    writeFileSync(join(root, f), "// v0\n");
  }
  writeFileSync(p, plan);
  approveThroughHistory(p);
  git(root, "init", "-q", "-b", "fix/bug-43");
  git(root, "config", "user.email", "t@t");
  git(root, "config", "user.name", "t");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "plan");
  return { root, plan: p };
}
const start = (r: Repo, task: string) => writeTaskState(r.root, W, task, "in-progress", { platform: "android" } as any, r.plan, { mode: "start" } as any);
const CHECK = (r: Repo, rel: string) => EA.checkEdit({ file: join(r.root, rel), cwd: r.root } as any) as any;
const paths = (s: any) => (s?.scope ?? []).map((e: any) => e.path);
const recPath = (r: Repo) => join(r.root, "docs/tasks/bugs/BUG-43.cycle-approval.json");
/** Re-seal a cycle approval record exactly as edit-approval.ts seals it. */
function reseal(r: Repo, mutate: (rec: any) => void): void {
  const j = JSON.parse(readFileSync(recPath(r), "utf-8"));
  mutate(j);
  const { record_fingerprint: _f, ...rest } = j;
  j.record_fingerprint = `sha256:${createHash("sha256").update(canonical(rest)).digest("hex")}`;
  writeFileSync(recPath(r), JSON.stringify(j, null, 2) + "\n");
}
function hook(r: Repo, rel: string) {
  const p = spawnSync("bash", [HOOK.replace(/\\/g, "/")], { input: JSON.stringify({ tool_name: "Edit", tool_input: { file_path: join(r.root, rel), old_string: "a", new_string: "b" }, cwd: r.root }), encoding: "utf-8", env: { ...process.env, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`, CLAUDE_PLUGIN_ROOT: REPO_ROOT } });
  let j: any = null;
  try {
    j = p.stdout.trim() ? JSON.parse(p.stdout) : null;
  } catch {
    /* not JSON */
  }
  return { decision: j?.hookSpecificOutput?.permissionDecision ?? null, reason: j?.hookSpecificOutput?.permissionDecisionReason ?? "" };
}

try {
  check("fixture plans are valid", validateBugWorkPlan(Buffer.from(NESTED)).ok && validateBugWorkPlan(Buffer.from(PROSE)).ok);

  /* ── the derived scope ─────────────────────────────────────────────── */
  {
    const r = repo(NESTED);
    const s = EA.cycleScope({ root: r.root, work: W }) as any;
    check("S-1 a path named only in a nested non-goal is excluded from the scope", !paths(s).includes(VM) && s.non_goal_paths.includes(VM) && s.non_goal_paths.includes(BANNER), JSON.stringify(s.non_goal_paths));
    check("S-2 …and it is reported as ignored, named by a non-goal, although tasks and affected files list it", s.ignored.some((i: any) => i.path === VM && /non-goal/.test(i.why)));
    check("S-3 its conventional test file is excluded too", !paths(s).includes(VM_TEST));
    check("S-4 the rest of the scope is unchanged", paths(s).includes(MAIN) && paths(s).includes(TEST));
    // A scoped source's own conventional test, named by a nested non-goal, stays out — the source stays in.
    const testNg = repo(NESTED.replace("  - Coupon validation and tax rounding stay exactly as they are.", `  - Coupon validation and tax rounding stay exactly as they are.\n  - Its existing test, \`${TEST}\`, is not rewritten.`));
    const st = EA.cycleScope({ root: testNg.root, work: W }) as any;
    check("S-3b a scoped file's conventional test named by a nested non-goal is excluded, while the file stays in scope", paths(st).includes(MAIN) && !paths(st).includes(TEST), JSON.stringify(paths(st)));
    const prose = EA.cycleScope({ root: repo(PROSE).root, work: W }) as any;
    const base = EA.cycleScope({ root: repo(BASE).root, work: W }) as any;
    check("S-5 prose-only nested non-goals exclude nothing: the scope equals the plan's without them", canonical(prose.scope) === canonical(base.scope) && prose.non_goal_paths.length === 0, JSON.stringify(prose.non_goal_paths));
    check("S-6 the shared labelledBlock is the one edit-approval uses (no hook-heavy import)", !/from "\.\/bug-implementation\.ts"/.test(readFileSync(join(HERE, "edit-approval.ts"), "utf-8")) && labelledBlock("- **Non-goals:** a\n  - `x/y.kt`\n- **B:** c", "Non-goals") === "a\n- `x/y.kt`");
  }

  /* ── cycle 2: Changed non-goals ────────────────────────────────────── */
  {
    const c2 = NESTED.replace("fix_cycle: 1", "fix_cycle: 2").replace(
      "No additional fix cycles yet. Cycle 1 is the Tasks section above.",
      readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle2.md"), "utf-8").split("## Fix Cycles\n\n")[1].split("\n## ")[0].trimEnd().replace(/acme\/player\/PlayerSurface/g, "acme/checkout/CheckoutBanner"),
    );
    const withNested = c2.replace(/^- \*\*Changed non-goals:\*\*.*$/m, `- **Changed non-goals:** one more, specifically:\n  - Leave \`${MAIN}\` untouched this cycle.`);
    if (!validateBugWorkPlan(Buffer.from(withNested)).ok) check("cycle-2 fixture valid", false, JSON.stringify(validateBugWorkPlan(Buffer.from(withNested)).errors));
    else {
      const s = EA.deriveScope(Buffer.from(withNested), validateBugWorkPlan(Buffer.from(withNested)) as any);
      check("S-7 a path in a nested Changed non-goals bullet (cycle 2) is excluded", s.non_goal_paths.includes(MAIN) && !s.scope.some((e) => e.path === MAIN), JSON.stringify(s.non_goal_paths));
    }
  }

  /* ── approval, the edit check, the hook, expansions ─────────────────── */
  {
    const r = repo(NESTED);
    const ap = EA.approveCycle({ root: r.root, work: W, by: "dana" }) as any;
    check("A-1 the cycle approves without the excluded path — re-approval cannot restore it", ap.ok === true && !ap.scope.some((e: any) => e.path === VM));
    start(r, "T2");
    check("A-2 an in-scope edit is allowed", CHECK(r, MAIN).decision === "allow");
    const ng = CHECK(r, VM);
    check("A-3 an edit to the nested-excluded file asks, naming the non-goal", ng.decision === "ask" && ng.outcome === "OUT_OF_SCOPE" && /non-goal/.test(ng.reason), JSON.stringify([ng.decision, ng.outcome, ng.reason]));
    const h = hook(r, VM);
    check("A-4 the hook itself asks for it", h.decision === "ask" && /non-goal/.test(h.reason), JSON.stringify(h));
    check("A-4b …and still allows the in-scope file", hook(r, MAIN).decision === "allow");
    const ex = EA.expandScope({ root: r.root, work: W, file: BANNER, task: "T2", reason: "the banner shows the total", by: "dana" }) as any;
    check("A-5 an expansion into a nested-excluded path is refused (NON_GOAL_CONFLICT → /analyze-bug)", ex.ok === false && ex.code === "NON_GOAL_CONFLICT" && /analyze-bug/.test(ex.route ?? ""), JSON.stringify(ex));
    // An expansion recorded before 0.9.5 read nested non-goals (sealed as the helper seals).
    reseal(r, (j) => j.expansions.push({ path: BANNER, task: "T2", reason: "recorded before 0.9.5", approved_by: "dana" }));
    const old = CHECK(r, BANNER);
    check("A-6 an existing expansion into an excluded path no longer authorises the edit", old.decision === "ask" && old.outcome === "OUT_OF_SCOPE" && /non-goal/.test(old.reason), JSON.stringify([old.decision, old.outcome]));
    check("A-6b …while the record itself stays valid (no other approval is disturbed)", CHECK(r, MAIN).decision === "allow");
  }

  /* ── an approval given before the fix: actionable INVALID_APPROVAL, then re-approval ── */
  {
    const r = repo(NESTED);
    EA.approveCycle({ root: r.root, work: W, by: "dana" });
    start(r, "T3");
    // What 0.9.4 recorded for this plan: VM and its test were in scope.
    reseal(r, (j) => {
      j.approved_scope.push({ path: VM, kind: "file", source: "T3 files touched; Fix Design affected files" }, { path: VM_TEST, kind: "test", source: `test for ${VM}` });
      j.approved_scope.sort((a: any, b: any) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    });
    const st = EA.cycleStatus({ root: r.root, work: W }) as any;
    check("M-1 an approval whose recorded scope included a now-excluded path is INVALID_APPROVAL", st.outcome === "INVALID_APPROVAL" && st.reusable === false, JSON.stringify(st));
    check("M-2 …naming exactly the paths that left the scope and why, and the way forward", JSON.stringify(st.scope_changes?.removed) === JSON.stringify([VM, VM_TEST].sort()) && /named by a non-goal/.test(st.reason) && /Approve fix cycle 1 again/.test(st.reason) && /plan's own approval is unaffected/.test(st.reason), st.reason);
    check("M-3 every edit asks meanwhile — nothing is allowed on a stale scope", CHECK(r, MAIN).decision === "ask");
    const re = EA.approveCycle({ root: r.root, work: W, by: "dana" }) as any;
    check("M-4 approving the cycle again restores it, without the excluded path", re.ok === true && CHECK(r, MAIN).decision === "allow" && CHECK(r, VM).decision === "ask", JSON.stringify(re).slice(0, 200));
    const plain = repo(BASE);
    EA.approveCycle({ root: plain.root, work: W, by: "dana" });
    start(plain, "T3");
    check("M-5 a plan without nested non-goal paths keeps its approval valid (unaffected)", EA.cycleStatus({ root: plain.root, work: W }).outcome === "APPROVED" && CHECK(plain, VM).decision === "allow");
  }

  /* ── planning warning ───────────────────────────────────────────────── */
  {
    const r = repo(NESTED);
    const c = checkPlan({ root: r.root, ref: "BUG-43", qaRepo: QA } as any) as any;
    const w = (c.warnings ?? []).filter((x: any) => x.code === "NON_GOAL_SCOPE_CONFLICT");
    check("P-1 /analyze-bug's check warns when a non-goal path is also listed for editing", w.some((x: any) => x.path === VM && /stays out of the approved scope/.test(x.message)), JSON.stringify(c.warnings));
    check("P-2 …without blocking the plan (warnings are not problems)", !(c.problems ?? []).some((p: any) => p.code === "NON_GOAL_SCOPE_CONFLICT"));
    const clean = checkPlan({ root: repo(PROSE).root, ref: "BUG-43", qaRepo: QA } as any) as any;
    check("P-3 no warning when no non-goal path is listed for editing", (clean.warnings ?? []).length === 0, JSON.stringify(clean.warnings));
    check("P-4 /analyze-bug documents the warning", /NON_GOAL_SCOPE_CONFLICT/.test(readFileSync(join(REPO_ROOT, "commands/analyze-bug.md"), "utf-8")));
  }

  /* ── closed-work ownership inherits the corrected scope ─────────────── */
  {
    const src = readFileSync(join(HERE, "bug-claims.ts"), "utf-8");
    const r = repo(NESTED);
    const s = EA.deriveScope(readFileSync(r.plan), validateBugWorkPlan(readFileSync(r.plan)) as any);
    check("O-1 bug-claims derives ownership from the same deriveScope, which now excludes nested non-goal paths", /deriveScope\(buf, v\)/.test(src) && !s.scope.some((e) => e.path === VM));
  }
  check("R-1 the suite is registered", /"scope-nongoals"/.test(readFileSync(join(HERE, "check.ts"), "utf-8")));
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nALL TESTS PASSED" : `\n${failures} TEST(S) FAILED`);
process.exit(failures > 0 ? 1 : 0);
