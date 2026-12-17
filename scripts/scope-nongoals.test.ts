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

import { splitDocument } from "./migrate-planning-doc.ts";
import { execFileSync, spawnSync } from "child_process";
import { createHash } from "crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { delimiter, dirname, join } from "path";
import * as EA from "./edit-approval.ts";
import { approveThroughHistory } from "./bug-fixture.ts";
import { writeTaskState, resumeTask } from "./task-state.ts";
import { validateBugWorkPlan, labelledBlock } from "./bug-work-plan.ts";
import { canonical } from "./qa-release-gate.ts";
import { checkPlan } from "./analyze-bug.ts";
import { rowCells, taskRowsText } from "./task-resume.ts";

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
    // 2026-12-16, 0.9.6 DEV-27.1: check may now also warn CRITERIA_SEMICOLON_AMBIGUOUS (this fixture's criteria use a top-level ";"); P-3 is about the non-goal warning.
    check("P-3 no non-goal warning when no non-goal path is listed for editing", !(clean.warnings ?? []).some((w: any) => w.code === "NON_GOAL_SCOPE_CONFLICT"), JSON.stringify(clean.warnings));
    check("P-4 /analyze-bug documents the warning", /NON_GOAL_SCOPE_CONFLICT/.test(readFileSync(join(REPO_ROOT, "commands/analyze-bug.md"), "utf-8")));
  }

  /* ── closed-work ownership inherits the corrected scope ─────────────── */
  {
    const src = readFileSync(join(HERE, "bug-claims.ts"), "utf-8");
    const r = repo(NESTED);
    const s = EA.deriveScope(readFileSync(r.plan), validateBugWorkPlan(readFileSync(r.plan)) as any);
    check("O-1 bug-claims derives ownership from the same deriveScope, which now excludes nested non-goal paths", /deriveScope\(buf, v\)/.test(src) && !s.scope.some((e) => e.path === VM));
  }
  /* ── DEV-47: line endings — an otherwise identical CRLF plan gives the same enforcement decisions ──
   * Before 0.9.6 the scope reader looked for "\n## Fix Design\n", which a CRLF plan (a Windows
   * core.autocrlf checkout) never contains: the non-goals read as empty and a path a non-goal names
   * entered the approvable scope. Exercised through the real cycle approval, the edit check, the hook,
   * expansions, a real Git autocrlf round trip both ways, and the 0.9.5-generated plan. */
  {
    const crlf = (t: string) => t.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
    const same = (a: any, b: any) => canonical({ s: a.scope, n: a.non_goal_paths, g: a.non_goals, i: a.ignored, t: a.tasks, u: a.unreadable }) === canonical({ s: b.scope, n: b.non_goal_paths, g: b.non_goals, i: b.ignored, t: b.tasks, u: b.unreadable });
    const derive = (t: string) => EA.deriveScope(Buffer.from(t), validateBugWorkPlan(Buffer.from(t)) as any);
    const FIX095 = readFileSync(join(HERE, "fixtures/upgrade-095/bug/docs/bugs/BUG-43/bug-work-plan.md"), "utf-8");
    for (const [name, t] of [["nested non-goal paths", NESTED], ["prose non-goals", PROSE], ["the base plan", BASE], ["the 0.9.5-generated plan", FIX095]] as const) {
      const lf = derive(t), cr = derive(crlf(t));
      check(`E-1 ${name}: the CRLF copy derives exactly the LF scope, non-goals, ignored paths and tasks`, validateBugWorkPlan(Buffer.from(crlf(t))).ok && same(lf, cr) && lf.unreadable === null, JSON.stringify([paths(lf), paths(cr), cr.non_goal_paths]));
    }
    const cr = derive(crlf(NESTED));
    check("E-2 CRLF: the nested non-goal paths are read and excluded (VM and its test out, BANNER named)", cr.non_goal_paths.includes(VM) && cr.non_goal_paths.includes(BANNER) && !paths(cr).includes(VM) && !paths(cr).includes(VM_TEST), JSON.stringify(cr.non_goal_paths));
    check("E-3 CRLF: no accidental expansion — the scope is the LF scope, entry for entry", canonical(cr.scope) === canonical(derive(NESTED).scope));

    // The enforcement path on a plan written and approved with CRLF (as a Windows checkout would).
    const w = repo(crlf(NESTED));
    check("E-4 setup: the plan on disk is CRLF", readFileSync(w.plan, "latin1").includes("\r\n") && !/[^\r]\n/.test(readFileSync(w.plan, "latin1")));
    const ap = EA.approveCycle({ root: w.root, work: W, by: "dana" }) as any;
    const lfRepo = repo(NESTED);
    const apLf = EA.approveCycle({ root: lfRepo.root, work: W, by: "dana" }) as any;
    check("E-5 the cycle approved on the CRLF plan records the LF plan's scope (the non-goal path is not approvable)", ap.ok === true && canonical(ap.scope) === canonical(apLf.scope) && !ap.scope.some((e: any) => e.path === VM), JSON.stringify(ap).slice(0, 300));
    start(w, "T2");
    start(lfRepo, "T2");
    for (const [rel, want] of [[MAIN, "allow"], [TEST, "allow"], [VM, "ask"], [BANNER, "ask"], [VM_TEST, "ask"]] as const) {
      const a = CHECK(w, rel), b = CHECK(lfRepo, rel);
      check(`E-6 edit check, ${rel.split("/").pop()}: ${want} on CRLF exactly as on LF`, a.decision === want && b.decision === want && a.outcome === b.outcome, JSON.stringify([a.decision, a.outcome, b.decision, b.outcome]));
    }
    const hv = hook(w, VM), hm = hook(w, MAIN);
    check("E-7 the hook itself, CRLF plan: asks for the non-goal file, naming the non-goal; allows the in-scope file", hv.decision === "ask" && /non-goal/.test(hv.reason) && hm.decision === "allow", JSON.stringify([hv, hm]));
    const ex = EA.expandScope({ root: w.root, work: W, file: BANNER, task: "T2", reason: "the banner shows the total", by: "dana" }) as any;
    check("E-8 CRLF: an expansion into a non-goal path is refused (NON_GOAL_CONFLICT)", ex.ok === false && ex.code === "NON_GOAL_CONFLICT", JSON.stringify(ex));

    // A real Git round trip: approved and started on LF, cloned with core.autocrlf=true (CRLF checkout).
    const clone = (src: string, autocrlf: string) => {
      const dst = join(TMP, `clone-${++n}`);
      execFileSync("git", ["-c", `core.autocrlf=${autocrlf}`, "clone", "-q", src, dst]);
      git(dst, "config", "core.autocrlf", autocrlf);
      git(dst, "config", "user.email", "t@t");
      git(dst, "config", "user.name", "t");
      return { root: realpathSync(dst), plan: join(realpathSync(dst), "docs/bugs/BUG-43/bug-work-plan.md") };
    };
    git(lfRepo.root, "add", "-A");
    git(lfRepo.root, "commit", "-qm", "cycle approved, T2 started");
    const c1 = clone(lfRepo.root, "true");
    check("E-9 setup: the autocrlf clone checked the plan out with CRLF", readFileSync(c1.plan, "latin1").includes("\r\n"));
    for (const [rel, want] of [[MAIN, "allow"], [VM, "ask"], [BANNER, "ask"]] as const) {
      const a = CHECK(c1, rel);
      check(`E-10 LF→CRLF clone, ${rel.split("/").pop()}: ${want}, the cycle approval still valid`, a.decision === want && (want === "allow" ? a.outcome === "APPROVED" : a.outcome === "OUT_OF_SCOPE"), JSON.stringify([a.decision, a.outcome, a.reason]));
    }
    check("E-11 LF→CRLF clone: the hook asks for the non-goal file and allows the in-scope one", hook(c1, VM).decision === "ask" && hook(c1, MAIN).decision === "allow");
    check("E-12 LF→CRLF clone: the cycle status is APPROVED with the recorded scope (no re-approval needed)", (EA.cycleStatus({ root: c1.root, work: W }) as any).outcome === "APPROVED");
    // The other way: approved on the CRLF checkout, committed (Git stores LF), cloned without conversion.
    const c2 = clone(lfRepo.root, "true");
    EA.revokeCycle({ root: c2.root, work: W });
    const re = EA.approveCycle({ root: c2.root, work: W, by: "dana" }) as any;
    git(c2.root, "add", "-A");
    git(c2.root, "commit", "-q", "--allow-empty", "-m", "approved on CRLF");
    const c3 = clone(c2.root, "false");
    check("E-13 setup: re-approved on the CRLF clone, then cloned with LF", re.ok === true && !readFileSync(c3.plan, "latin1").includes("\r\n"), JSON.stringify(re).slice(0, 200));
    check("E-14 CRLF→LF clone: the approval made on CRLF holds on LF, with the same decisions", CHECK(c3, MAIN).decision === "allow" && CHECK(c3, VM).decision === "ask" && hook(c3, BANNER).decision === "ask");
    check("E-15 the plan's bytes are never rewritten by any check (historical record integrity)", git(c1.root, "status", "--porcelain", "--", "docs/bugs/BUG-43/bug-work-plan.md") === "" && git(c3.root, "status", "--porcelain", "--", "docs/bugs/BUG-43/bug-work-plan.md") === "");
    // A real change on the CRLF checkout is still a change: the plan approval goes stale and edits ask.
    writeFileSync(c1.plan, readFileSync(c1.plan, "utf-8").replace("\r\n  - The checkout banner, ", "\r\n  - The checkout banner (now allowed?), "));
    check("E-16 a real edit of the plan on the CRLF checkout → PLAN_APPROVAL_STALE, every edit asks", CHECK(c1, MAIN).decision === "ask" && /PLAN_APPROVAL_STALE|INVALID_APPROVAL|PLAN_CHANGED/.test(CHECK(c1, MAIN).outcome), JSON.stringify(CHECK(c1, MAIN)));

    // Missing, malformed or ambiguous required scope data never becomes an open scope.
    const NG1 = BASE.replace("- **Non-goals:** coupon validation, cart badge, tax rounding.", `- **Non-goals:** leave \`${VM}\` alone.`);
    // DEV-47.2 (2026-12-14, owner-authorised): the scope reader uses the validator's own heading grammar
    // (plan-sections.ts). The heading variants DEV-47 reported as PLAN_UNREADABLE are now read exactly as the
    // plain heading — the non-goal is excluded and the scope is approvable; they were E-17's PLAN_UNREADABLE cases.
    const exact = derive(NG1);
    for (const [name, t] of [["a trailing space on the Fix Design heading", NG1.replace("\n## Fix Design\n", "\n## Fix Design \n")], ["closing hashes on the Fix Design heading", NG1.replace("\n## Fix Design\n", "\n## Fix Design ##\n")], ["two spaces after ##", NG1.replace("\n## Fix Design\n", "\n##  Fix Design\n")]] as const) {
      const r = repo(t);
      const s = EA.cycleScope({ root: r.root, work: W }) as any;
      const d = derive(t);
      const a = EA.approveCycle({ root: r.root, work: W, by: "dana" }) as any;
      start(r, "T2");
      check(`E-17 ${name}: valid to the validator and read by the scope reader exactly as the plain heading — the non-goal excluded`, validateBugWorkPlan(Buffer.from(t)).ok && d.unreadable === null && JSON.stringify(d.scope) === JSON.stringify(exact.scope) && JSON.stringify(d.non_goal_paths) === JSON.stringify([VM]) && s.ok !== false, JSON.stringify([s.outcome, d.unreadable]));
      check(`E-17 ${name}: approvable, and under the approval the non-goal file asks while the in-scope file is allowed`, a.ok === true && CHECK(r, VM).decision === "ask" && CHECK(r, MAIN).decision === "allow", JSON.stringify([a.code, CHECK(r, VM).outcome]));
    }
    // What the validator accepts but the scope reader still cannot read stays PLAN_UNREADABLE: a required label
    // present only inside an HTML comment (the validator reads comments; the scope never does).
    const HIDDEN = NG1.replace(`- **Non-goals:** leave \`${VM}\` alone.`, `<!--\n- **Non-goals:** leave \`${VM}\` alone.\n-->`);
    {
      const r = repo(HIDDEN);
      const s = EA.cycleScope({ root: r.root, work: W }) as any;
      const a = EA.approveCycle({ root: r.root, work: W, by: "dana" }) as any;
      check("E-17b a Non-goals label only inside a comment: valid to the validator, unreadable to the scope → PLAN_UNREADABLE; never approvable", validateBugWorkPlan(Buffer.from(HIDDEN)).ok && s.outcome === "PLAN_UNREADABLE" && a.ok === false && a.code === "PLAN_UNREADABLE", JSON.stringify([s.outcome, a.code]));
    }
    // Duplicate or contradictory sections never create a broader scope: neither occurrence is read.
    const DUP = NG1.replace("\n## Root Cause\n", "\n## Fix Design\n\n- **Non-goals:** none.\n\n## Root Cause\n");
    const dupScope = EA.deriveScope(Buffer.from(DUP), validateBugWorkPlan(Buffer.from(NG1)) as any);
    check("E-17c a duplicated Fix Design (one saying \"none.\") is invalid to the validator and unreadable to the scope — never the permissive copy", validateBugWorkPlan(Buffer.from(DUP)).ok === false && dupScope.unreadable === "the plan's Fix Design section cannot be read", JSON.stringify(dupScope.unreadable));
    // A heading inside a code fence is not a heading — to the validator and now to the scope reader. Before
    // DEV-47.2 the reader took the first "## Fix Design" line, fenced or not: a fenced copy saying "none."
    // earlier in the plan replaced the real non-goals and let the non-goal file into scope.
    const FENCED = NG1.replace("\n## Root Cause\n", "\n```md\n## Fix Design\n\n- **Non-goals:** none.\n```\n\n## Root Cause\n");
    {
      const r = repo(FENCED);
      const d = derive(FENCED);
      const a = EA.approveCycle({ root: r.root, work: W, by: "dana" }) as any;
      start(r, "T2");
      check("E-17d a fenced \"## Fix Design\" copy is not the section: the real non-goals are read, the non-goal file excluded", validateBugWorkPlan(Buffer.from(FENCED)).ok && d.unreadable === null && JSON.stringify(d.non_goal_paths) === JSON.stringify([VM]) && !d.scope.some((e: any) => e.path === VM), JSON.stringify([d.unreadable, d.non_goal_paths]));
      check("E-17d …and under its approval the hook asks for the non-goal file", a.ok === true && CHECK(r, VM).decision === "ask" && hook(r, VM).decision === "ask", JSON.stringify([a.code, CHECK(r, VM).outcome]));
    }
    // DEV-47.2: one grammar — for every heading form, the validator accepts the plan exactly when the readers find the section.
    {
      const { planSection, planCycleBlock } = await import("./plan-sections.ts");
      const forms = ["## Fix Design", "## Fix Design ", "## Fix Design ##", "##  Fix Design", "##\tFix Design", "## Fix Design\t", "## Fix Design #",
        "##Fix Design", "## fix design", "### Fix Design", " ## Fix Design", "## Fix  Design", "## Fix Design:", "# Fix Design"];
      const rows = forms.map((h) => {
        const t = NG1.replace("\n## Fix Design\n", `\n${h}\n`);
        const body = (splitDocument(Buffer.from(t)) as any).body.toString("utf-8");
        return { h, valid: validateBugWorkPlan(Buffer.from(t)).ok === true, read: planSection(body, "Fix Design") !== null, scope: derive(t).unreadable === null };
      });
      check("G-1 the validator and the section reader agree on every heading form (accepted ⇔ read)", rows.every((r) => r.valid === r.read), JSON.stringify(rows.filter((r) => r.valid !== r.read)));
      check("G-2 the accepted forms are exactly: plain, trailing whitespace, closing #s, extra spaces or a tab after ##", JSON.stringify(rows.filter((r) => r.valid).map((r) => r.h)) === JSON.stringify(forms.slice(0, 7)), JSON.stringify(rows.map((r) => [r.h, r.valid])));
      check("G-3 every form the reader cannot find leaves the scope unreadable — never an empty non-goal list", rows.every((r) => r.read || !r.scope), JSON.stringify(rows.filter((r) => !r.read && r.scope)));
      const cyc = "## Fix Cycles\n\nx\n\n### Cycle 2\n\n- **Changed non-goals:** a\n\n### Cycle 3\n\n- **Changed non-goals:** b\n\n## Repo Knowledge Reference\n";
      check("G-4 a cycle block ends at the next cycle and at the section's end", planCycleBlock(cyc, 2) === "### Cycle 2\n\n- **Changed non-goals:** a\n" && planCycleBlock(cyc, 3) === "### Cycle 3\n\n- **Changed non-goals:** b\n");
      check("G-5 a duplicated or fenced cycle heading is never read as the cycle", planCycleBlock(cyc.replace("### Cycle 3", "### Cycle 2"), 2) === null && planCycleBlock(cyc.replace("### Cycle 2\n", "```\n### Cycle 2\n```\n"), 2) === null);
      const tasksVariant = derive(NG1.replace("\n## Tasks\n", "\n## Tasks \n"));
      check("G-7 the task rows of a Tasks heading the validator accepts (trailing space) are read: the same scope as the plain heading", validateBugWorkPlan(Buffer.from(NG1.replace("\n## Tasks\n", "\n## Tasks \n"))).ok && JSON.stringify(tasksVariant.scope) === JSON.stringify(exact.scope), JSON.stringify(tasksVariant.scope.map((e: any) => e.path)));
      check("G-6 a section ends at the next level-1 or level-2 heading, never at a level-3 one, and skips fenced headings", planSection("## A\nx\n### s\ny\n```\n## B\n```\nz\n## C\n", "A") === "x\n### s\ny\n```\n## B\n```\nz");
    }
    // An approval recorded before the plan became unreadable: every edit asks (PLAN_UNREADABLE), nothing is allowed.
    const amb = repo(NG1);
    EA.approveCycle({ root: amb.root, work: W, by: "dana" });
    start(amb, "T2");
    check("E-18 setup: an approved cycle, the in-scope file allowed, the non-goal file asked", CHECK(amb, MAIN).decision === "allow" && CHECK(amb, VM).decision === "ask");
    const vBefore = validateBugWorkPlan(readFileSync(amb.plan)) as any;
    const unreadable = EA.deriveScope(Buffer.from(readFileSync(amb.plan, "utf-8").replace(`- **Non-goals:** leave \`${VM}\` alone.`, `<!--\n- **Non-goals:** leave \`${VM}\` alone.\n-->`)), vBefore);
    check("E-19 the scope reader reports a label it cannot read instead of an empty non-goal list", unreadable.unreadable === "the Fix Design's Non-goals cannot be read", JSON.stringify(unreadable.unreadable));
    const noNg = EA.deriveScope(Buffer.from(NG1.replace(`- **Non-goals:** leave \`${VM}\` alone.`, "- **Not-goals:** nothing")), validateBugWorkPlan(Buffer.from(NG1)) as any);
    check("E-20 a Non-goals label that cannot be read is reported, never an empty list", noNg.unreadable !== null && /Non-goals/.test(noNg.unreadable ?? ""), JSON.stringify(noNg.unreadable));
    const none = derive(BASE.replace("- **Non-goals:** coupon validation, cart badge, tax rounding.", "- **Non-goals:** none."));
    check("E-21 the existing contract for an empty non-goal list is kept: \"none.\" reads, excludes nothing, scope approvable", none.unreadable === null && none.non_goal_paths.length === 0 && none.scope.length > 0);
    const missingLabel = BASE.replace("- **Non-goals:** coupon validation, cart badge, tax rounding.\n", "");
    check("E-22 a plan without its Non-goals label is invalid (unchanged contract): no scope is derived from it", validateBugWorkPlan(Buffer.from(missingLabel)).ok === false);
    // Closed-work ownership: an unreadable active scope covers nothing (its files stay blocking).
    const claims = readFileSync(join(HERE, "bug-claims.ts"), "utf-8");
    check("E-23 bug-claims skips an active scope that cannot be derived (it never widens AMBIGUOUS)", /if \(s\.unreadable !== null\) continue;/.test(claims));
    const variant = NG1.replace("\n## Fix Design\n", "\n## Fix Design \n");
    const { activeScopes } = await import("./bug-claims.ts");
    const readable = repo(NG1), unreadableRepo = repo(HIDDEN), variantRepo = repo(variant);
    const rs = activeScopes(readable.root, "OTHER"), us = activeScopes(unreadableRepo.root, "OTHER"), vs = activeScopes(variantRepo.root, "OTHER");
    check("E-23b closed-work ownership: a readable active plan's scope covers its files, never its non-goal file", rs.length === 1 && rs[0].covers(MAIN) && !rs[0].covers(VM), JSON.stringify(rs.map((x: any) => x.key)));
    check("E-23b …a heading variant is read the same way (DEV-47.2)", vs.length === 1 && vs[0].covers(MAIN) && !vs[0].covers(VM), JSON.stringify(vs.map((x: any) => x.key)));
    check("E-23b …an active plan whose scope cannot be read covers nothing (its files stay KNOWN_REMAINING, never AMBIGUOUS)", us.length === 0, JSON.stringify(us.map((x: any) => x.key)));
    // A cycle approval recorded by 0.9.5 on a plan whose Fix Design heading it could not read: 0.9.5 derived —
    // and recorded — a scope with the non-goal file in it (the scope of the plan with no non-goals).
    const v095Scope = derive(NG1.replace(`- **Non-goals:** leave \`${VM}\` alone.`, "- **Non-goals:** none."));
    const withRecorded095 = (t: string) => {
      const old = repo(t);
      const donor = repo(NG1);
      EA.approveCycle({ root: donor.root, work: W, by: "dana" });
      mkdirSync(dirname(recPath(old)), { recursive: true });
      writeFileSync(recPath(old), readFileSync(recPath(donor)));
      reseal(old, (j) => { j.approved_plan_fingerprint = (validateBugWorkPlan(readFileSync(old.plan)) as any).frontmatter.approved_fingerprint; j.approved_scope = v095Scope.scope; });
      start(old, "T3");
      return old;
    };
    {
      check("E-29 setup: the recorded (0.9.5-derived) scope holds the non-goal file", v095Scope.scope.some((e) => e.path === VM));
      // The heading variant is now read: the non-goal is enforced again under the 0.9.5 approval.
      const old = withRecorded095(variant);
      const cv = CHECK(old, VM), cm = CHECK(old, MAIN), hv = hook(old, VM);
      check("E-29 heading variant under that approval: the recorded scope is no longer the derived scope — INVALID_APPROVAL, the hook asks for the non-goal file", cv.decision === "ask" && cv.outcome === "INVALID_APPROVAL" && /not the scope the approved plan derives/.test(cv.reason ?? "") && hv.decision === "ask", JSON.stringify([cv.outcome, hv]));
      check("E-29 …and for every other file until the cycle is approved again (fail-closed, never the 0.9.5 scope)", cm.decision === "ask" && cm.outcome === "INVALID_APPROVAL", JSON.stringify(cm));
      const ex = EA.expandScope({ root: old.root, work: W, file: BANNER, task: "T3", reason: "x", by: "dana" }) as any;
      check("E-29 …no expansion can be recorded under it", ex.ok === false && ex.code === "NO_VALID_APPROVAL", JSON.stringify(ex));
      const again = EA.approveCycle({ root: old.root, work: W, by: "dana" }) as any;
      const ex3 = EA.expandScope({ root: old.root, work: W, file: VM, task: "T3", reason: "x", by: "dana" }) as any;
      check("E-29 re-approved: the in-scope file is allowed, the non-goal file asks and cannot be added by an expansion", again.ok === true && CHECK(old, MAIN).decision === "allow" && CHECK(old, VM).decision === "ask" && ex3.ok === false && ex3.code === "NON_GOAL_CONFLICT", JSON.stringify([again.code, CHECK(old, VM).outcome, ex3.code]));
      // A label the scope still cannot read: every edit asks under the same recorded approval.
      const hid = withRecorded095(HIDDEN);
      const hcv = CHECK(hid, VM), hcm = CHECK(hid, MAIN), hhv = hook(hid, VM);
      check("E-29 unreadable label under that approval: the non-goal file is never allowed — PLAN_UNREADABLE, the hook asks", hcv.decision === "ask" && hcv.outcome === "PLAN_UNREADABLE" && hhv.decision === "ask", JSON.stringify([hcv.outcome, hhv]));
      check("E-29 …nor any other file (the whole scope is underivable)", hcm.decision === "ask" && hcm.outcome === "PLAN_UNREADABLE");
      const ex2 = EA.expandScope({ root: hid.root, work: W, file: BANNER, task: "T3", reason: "x", by: "dana" }) as any;
      check("E-29 …and no expansion can be recorded under it", ex2.ok === false && ex2.code === "NO_VALID_APPROVAL", JSON.stringify(ex2));
    }
    // /analyze-bug's plan check: the same verdict on LF and CRLF.
    const lfc = checkPlan({ root: repo(NESTED).root, ref: "BUG-43", qaRepo: QA } as any) as any;
    const crc = checkPlan({ root: repo(crlf(NESTED)).root, ref: "BUG-43", qaRepo: QA } as any) as any;
    // Records written by 0.9.5 (scripts/fixtures/upgrade-095): its approved plan, its code-edit approval of
    // the cycle and its task state — verified as they are, on LF and on a real autocrlf re-checkout, never rewritten.
    {
      const U = join(HERE, "fixtures/upgrade-095");
      const root = join(TMP, `u095-${++n}`);
      const files: Array<[string, string]> = [["bug/docs/bugs/BUG-43/bug-work-plan.md", "docs/bugs/BUG-43/bug-work-plan.md"], ["bug-cycle/docs/tasks/bugs/BUG-43.cycle-approval.json", "docs/tasks/bugs/BUG-43.cycle-approval.json"], ["bug-cycle/docs/tasks/bugs/BUG-43.task-state.json", "docs/tasks/bugs/BUG-43.task-state.json"]];
      for (const [from, to] of files) { mkdirSync(dirname(join(root, to)), { recursive: true }); writeFileSync(join(root, to), readFileSync(join(U, from), "utf-8").replace(/\r\n/g, "\n")); }
      for (const f of [MAIN, TEST]) { mkdirSync(join(root, dirname(f)), { recursive: true }); writeFileSync(join(root, f), "// v0\n"); }
      git(root, "init", "-q", "-b", "fix/bug-43"); git(root, "config", "user.email", "t@t"); git(root, "config", "user.name", "t");
      git(root, "add", "-A"); git(root, "commit", "-qm", "0.9.5 records");
      const u = { root: realpathSync(root), plan: join(realpathSync(root), "docs/bugs/BUG-43/bug-work-plan.md") };
      const bytes = () => files.map(([, to]) => readFileSync(join(u.root, to)).toString("base64")).join("|");
      const verdicts = () => ({ status: (EA.cycleStatus({ root: u.root, work: W }) as any).outcome, main: CHECK(u, MAIN).outcome, test: CHECK(u, TEST).outcome, hook: hook(u, MAIN).decision, outside: CHECK(u, VM).decision });
      const lf = verdicts();
      check("E-25 0.9.5 records on LF: the 0.9.5 cycle approval is valid and its scope allows the in-scope files; others ask", lf.status === "APPROVED" && lf.main === "APPROVED" && lf.test === "APPROVED" && lf.hook === "allow" && lf.outside === "ask", JSON.stringify(lf));
      git(u.root, "config", "core.autocrlf", "true");
      for (const [, to] of files) rmSync(join(u.root, to));
      git(u.root, "checkout", "--", ...files.map(([, to]) => to));
      check("E-26 setup: Git checked the 0.9.5 plan and records out with CRLF", files.every(([, to]) => readFileSync(join(u.root, to), "latin1").includes("\r\n")));
      const before = bytes();
      const cr = verdicts();
      check("E-26 0.9.5 records on CRLF: exactly the LF verdicts — the 0.9.5 approval and scope hold, no re-approval", JSON.stringify(cr) === JSON.stringify(lf), JSON.stringify([lf, cr]));
      const rs = resumeTask(u.root, W, "T1", u.plan) as any;
      check("E-28 the upstream basis 0.9.5 recorded when T1 started still holds on CRLF (plan, its sections, evidence: nothing moved)", Array.isArray(rs.upstreamChanged) && rs.upstreamChanged.length === 0, JSON.stringify([rs.status, rs.upstreamChanged]));
      check("E-27 verification never rewrites a 0.9.5 record (bytes identical after every check)", bytes() === before && git(u.root, "status", "--porcelain") === "");
    }
    check("E-24 /analyze-bug's plan check gives the same problems and warnings on CRLF as on LF", canonical(lfc.problems ?? []) === canonical(crc.problems ?? []) && canonical((lfc.warnings ?? []).map((x: any) => x.path)) === canonical((crc.warnings ?? []).map((x: any) => x.path)) && (crc.warnings ?? []).some((x: any) => x.path === VM), JSON.stringify([lfc.problems, crc.problems]));
  }

  {
    // 0.9.6 scope integrity (independent review, input C): the plan type is the validator's. A duplicate
    // `work_type: feature` frontmatter line ending in a lone CR (\r\r\n) is unparseable to the validator,
    // which accepts the plan as a bug plan; the scope's row reader must not re-type it as a feature from
    // the canonicalised text and scan the whole document, taking a decoy table's T2 row into scope.
    const FIX = readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle1.md"), "utf-8");
    const DECOY = "app/src/main/java/com/acme/decoy/Decoy.kt";
    const caseC = FIX.replace("work_type: bug\n", "work_type: bug\nwork_type: feature\r\n")
      .replace("- [inference] Only the checkout total; the cart badge reads a separate subtotal.\n",
        `- [inference] Only the checkout total; the cart badge reads a separate subtotal.\n\n| id | description | platform | files touched |\n|---|---|---|---|\n| T2 | decoy | android | \`${DECOY}\` |\n`)
      .replace(/\r?\n/g, (m) => (m === "\r\n" ? "\r\r\n" : "\r\n"));
    const vC = validateBugWorkPlan(Buffer.from(caseC)) as any;
    const dC = EA.deriveScope(Buffer.from(caseC), vC);
    check("E-30 setup: the validator accepts the crafted plan as a bug plan (the duplicate key is unparseable to it)", vC.ok === true, JSON.stringify(vC.errors));
    check("E-30 the scope never takes a row outside the plan's Tasks section: the decoy T2 file is not in scope", !paths(dC).some((x: string) => /decoy/i.test(x)) && paths(dC).includes(MAIN), JSON.stringify(paths(dC)));
    const realT2 = rowCells(caseC.replace(/\r\r\n/g, "\r\n").replace(/\r\n/g, "\n"), "T2", "bug");
    check("E-30 a validated bug plan's rows are its Tasks rows whatever its frontmatter says (the caller's type wins)", realT2 !== null && !/decoy/i.test(realT2["files touched"] ?? "") && !/decoy/i.test(taskRowsText("---\nwork_type: feature\n---\n\n## Tasks\n\n| id |\n|---|\n| T1 |\n\n## Other\n\n| id | files touched |\n|---|---|\n| T2 | `Decoy.kt` |\n", "bug")), JSON.stringify(realT2));
    const rc = repo(caseC);
    const ac = EA.approveCycle({ root: rc.root, work: W, by: "dana" }) as any;
    start(rc, "T1");
    check("E-30 under the approval of that plan the hook-facing check never allows the decoy file", ac.ok === true && CHECK(rc, DECOY).decision === "ask" && !paths(JSON.parse(readFileSync(recPath(rc), "utf-8"))).some((x: string) => /decoy/i.test(x)), JSON.stringify([ac.code, CHECK(rc, DECOY).outcome]));

    // Independent review, input B (kills D47-1): a CRLF plan whose Non-goals line ends in a lone CR, with a
    // later nested `**Non-goals:** see above`. The scope reads the plan's LF form, so the non-goal is the
    // Fix Design's own label and its file stays out of scope; reading the raw bytes would drop it.
    const inputB = FIX
      .replace(`- **Affected files / areas:** \`${MAIN}\``, `- **Affected files / areas:** \`${MAIN}\`, \`${BANNER}\``)
      .replace("- **Non-goals:** coupon validation, cart badge, tax rounding.", `- **Non-goals:** leave \`${BANNER}\` alone.`)
      .replace("- **Risks:** stacked coupons [inference]; covered by the regression test.", "- **Risks:** stacked coupons [inference]; covered by the regression test.\n  **Non-goals:** see above")
      .replace(/\r?\n/g, "\r\n").replace(/(\*\*Non-goals:\*\*[^\r]*)\r\n/, "$1\r\r\n");
    const dB = EA.deriveScope(Buffer.from(inputB), validateBugWorkPlan(Buffer.from(inputB)) as any);
    check("E-31 a Non-goals line ending in a lone CR on a CRLF plan: the non-goal is read, its file excluded from scope", dB.unreadable === null && JSON.stringify(dB.non_goal_paths) === JSON.stringify([BANNER]) && !paths(dB).includes(BANNER) && paths(dB).includes(MAIN), JSON.stringify([dB.unreadable, dB.non_goal_paths, paths(dB)]));
    // 0.9.6 B-S2-1 (independent review): HTML comments may not hide or forge scope data. The validator reads the
    // plan with its comments in place, the scope without them; where the two name different paths the scope is
    // unreadable (fail closed), so the cycle cannot be approved and no edit is allowed.
    const PAY = "app/src/main/java/com/acme/payments/PaymentGateway.kt";
    const decoyRow = FIX.replace("| id | description |", `<!-- -->| T1 | x | android | \`${PAY}\` | — | S | y |\n\n| id | description |`);
    const vRow = validateBugWorkPlan(Buffer.from(decoyRow)) as any;
    const dRow = EA.deriveScope(Buffer.from(decoyRow), vRow);
    check("E-32 a comment-prefixed decoy task row: valid to the validator, unreadable to the scope (never in scope as T1's files)", vRow.ok === true && /HTML comments/.test(dRow.unreadable ?? "") && /T1's files touched/.test(dRow.unreadable ?? ""), JSON.stringify([vRow.errors, dRow.unreadable]));
    const rRow = repo(decoyRow);
    const aRow = EA.approveCycle({ root: rRow.root, work: W, by: "dana" }) as any;
    check("E-32 …the cycle cannot be approved on it (PLAN_UNREADABLE) and the hook-facing check never allows the decoy file", aRow.ok === false && aRow.code === "PLAN_UNREADABLE" && CHECK(rRow, PAY).decision !== "allow", JSON.stringify([aRow.code, CHECK(rRow, PAY).decision]));
    // A decoy Fix Design before a commented-out real one — each scope input checked on its own.
    const realNg = FIX.replace("- **Non-goals:** coupon validation, cart badge, tax rounding.", `- **Non-goals:** leave \`${BANNER}\` alone.`);
    const decoyFd = (ng: string, aff: string) => realNg.replace("## Fix Design\n", `<!---->## Fix Design\n\n- **Root-cause fix:** x\n- **Minimal change surface:** x\n- **Affected files / areas:** ${aff}\n- **Non-goals:** ${ng}\n- **No unrelated refactoring:** x\n- **Risks:** x\n\n<!--\n## Fix Design\n`).replace("\n## Verification Strategy", "\n-->\n## Verification Strategy");
    const fdNg = decoyFd("none.", `\`${MAIN}\``);
    const dNg = EA.deriveScope(Buffer.from(fdNg), validateBugWorkPlan(Buffer.from(fdNg)) as any);
    check("E-33 a decoy Fix Design whose only difference is an empty non-goal list: unreadable (the non-goal is never dropped)", validateBugWorkPlan(Buffer.from(fdNg)).ok && /Non-goals/.test(dNg.unreadable ?? ""), JSON.stringify(dNg.unreadable));
    const fdAff = decoyFd(`leave \`${BANNER}\` alone.`, `\`${MAIN}\`, \`${PAY}\``);
    const dAff = EA.deriveScope(Buffer.from(fdAff), validateBugWorkPlan(Buffer.from(fdAff)) as any);
    check("E-33b a decoy Fix Design whose only difference is an extra affected file: unreadable (the file never enters scope)", validateBugWorkPlan(Buffer.from(fdAff)).ok && /affected files/.test(dAff.unreadable ?? ""), JSON.stringify(dAff.unreadable));
    // The template's own comments (prose, and the example cycle inside a fenced block) change nothing.
    const TPL = readFileSync(join(REPO_ROOT, "templates/bug-work-plan-template.md"), "utf-8");
    const tasksComment = /\n(<!-- Cycle 1\.[^\n]*-->)\n/.exec(TPL)![1];
    const cyclesComment = /\n(<!--\nAppend-only\.[\s\S]*?\n-->)\n/.exec(TPL)![1];
    const withTpl = FIX.replace("## Tasks\n", `## Tasks\n\n${tasksComment}\n`).replace(/## Fix Cycles\n([\s\S]*?)\n## /, (m0, body) => `## Fix Cycles\n${body}\n${cyclesComment}\n\n## `);
    const dTpl = EA.deriveScope(Buffer.from(withTpl), validateBugWorkPlan(Buffer.from(withTpl)) as any);
    const dBase = EA.deriveScope(Buffer.from(FIX), validateBugWorkPlan(Buffer.from(FIX)) as any);
    check("E-34 a plan carrying the template's comments: readable, and exactly the scope of the same plan without them", withTpl.includes("Append-only.") && withTpl.includes("<!-- Cycle 1.") && validateBugWorkPlan(Buffer.from(withTpl)).ok && dTpl.unreadable === null && JSON.stringify(dTpl.scope) === JSON.stringify(dBase.scope), JSON.stringify([dTpl.unreadable, paths(dTpl), paths(dBase)]));
  }

  check("R-1 the suite is registered", /"scope-nongoals"/.test(readFileSync(join(HERE, "check.ts"), "utf-8")));
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nALL TESTS PASSED" : `\n${failures} TEST(S) FAILED`);
process.exit(failures > 0 ? 1 : 0);
