/**
 * feature-edit-gate.test.ts — 0.9.6, DEV-16 B3b: the code-edit hook's feature branch (B0 §5.3 rows
 * 1–15, §5.4 execution.planning.breakdown). Every case goes through the real hook script
 * (hooks/require-approval-before-code.sh → scripts/edit-approval.ts check → feature-edit-gate.ts),
 * with task state written by the real task-state.ts CLI (and its B3a gate) unless the case is about a
 * hand-damaged record. Decisions: deny for an identified run whose planning is not approved and current
 * or whose recorded breakdown fails validation; ask otherwise. 0.9.7 R2: an edit inside the in-progress
 * task's approved scope (its files touched and their conventional tests), under approved and current
 * planning, is allow; outside it, ask (a scope expansion).
 */

import { spawnSync, execFileSync } from "child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync, copyFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { FEATURE, FA, DD, TB, PLAN, CODE1, CODE2, featureRepo, git, put, readText, tmpRoot, approveWritten, ALL_APPROVED, type FeatureRepo } from "./feature-fixture.ts";
import { contentFingerprint } from "./feature-approval.ts";
import { taskScope } from "./feature-edit-gate.ts";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = join(REPO_ROOT, "hooks/require-approval-before-code.sh");
const WIN = process.platform === "win32";
let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  — ${detail.slice(0, 400)}` : ""}`);
  }
}
function hook(payload: unknown, env: Record<string, string> = {}) {
  const p = spawnSync("bash", [HOOK.replace(/\\/g, "/")], { input: JSON.stringify(payload), encoding: "utf-8", env: { ...process.env, CLAUDE_PLUGIN_ROOT: REPO_ROOT, ...env } });
  let json: any = null;
  try {
    json = p.stdout.trim() ? JSON.parse(p.stdout) : null;
  } catch {
    /* not JSON */
  }
  return { code: p.status, decision: json?.hookSpecificOutput?.permissionDecision ?? null, reason: String(json?.hookSpecificOutput?.permissionDecisionReason ?? ""), stdout: p.stdout };
}
const edit = (r: FeatureRepo, rel: string, tool = "Edit") => hook({ tool_name: tool, tool_input: { file_path: join(r.root, rel), old_string: "a", new_string: "b", content: "x" }, cwd: r.root });
function node(script: string, args: string[], cwd = REPO_ROOT): any {
  const p = spawnSync(process.execPath, ["--no-warnings", join(cwd, "scripts", script), ...args], { encoding: "utf-8" });
  try {
    return JSON.parse(p.stdout);
  } catch {
    return { status: "unparsed", stdout: p.stdout, stderr: p.stderr };
  }
}
const start = (r: FeatureRepo, task = "T1", mode = "start") => node("task-state.ts", ["write", "--root", r.root, "--feature", FEATURE, "--task", task, "--state", "in-progress", "--mode", mode, "--breakdown", r.tb, "--payload", '{"platform":"react"}']);
const STATE = (r: FeatureRepo) => join(r.root, "docs/tasks", `${FEATURE}-task-state.json`);
const state = (r: FeatureRepo) => JSON.parse(readFileSync(STATE(r), "utf-8"));
const setPlanning = (r: FeatureRepo, value: unknown, task = "T1") => {
  const s = state(r);
  if (value === undefined) delete s.tasks[task].execution.planning;
  else s.tasks[task].execution.planning = value;
  writeFileSync(STATE(r), JSON.stringify(s, null, 2));
};
const setField = (r: FeatureRepo, rel: string, key: string, value: string) => put(r.root, rel, readText(r.root, rel).replace(new RegExp(`^${key}: .*$`, "m"), `${key}: ${value}`));
const fp = (r: FeatureRepo, kind: any, rel: string) => (contentFingerprint(r.root, kind, join(r.root, rel)) as any).fingerprint as string;
const show = (h: any) => `${h.decision}: ${h.reason}`;

const TMP = tmpRoot("feature-edit-gate-");
let n = 0;
const repo = (o: Parameters<typeof featureRepo>[2] = {}) => featureRepo(TMP, `r${++n}`, o);
/** An approved chain with T1 started through the CLI (the B3a gate records the breakdown). */
const running = (o: Parameters<typeof featureRepo>[2] = {}) => {
  const r = repo(o);
  const w = start(r);
  if (w.status !== "written") throw new Error(`fixture: start refused ${JSON.stringify(w).slice(0, 300)}`);
  return r;
};

try {
  /* ── 1. valid authorization (row 1): in scope allow (0.9.7 R2), out of scope ask ── */
  {
    const r = running();
    check("F1 the authorising write records execution.planning.breakdown: repository-relative, /-separated, the real path", state(r).tasks.T1.execution.planning?.breakdown === TB, JSON.stringify(state(r).tasks.T1.execution.planning));
    const h = edit(r, CODE2);
    check("F1 approved and current, in-scope edit: allow (0.9.7 R2 — the planning approval covers the task's scope)", h.decision === "allow" && /planning approved and current/.test(h.reason) && h.reason.includes(`${CODE2} is in T1's approved scope`), show(h));
    const tst = edit(r, CODE2.replace(/\.ts$/, ".test.ts"));
    check("F1 R2 a conventional test of an in-scope file is in scope: allow", tst.decision === "allow", show(tst));
    const far = edit(r, "src/other/Thing.ts");
    check("F1 R2 an unrelated code file: ask, a scope expansion", far.decision === "ask" && /scope expansion/.test(far.reason), show(far));
    const o = edit(r, CODE1);
    check("F1 an out-of-scope edit (another task's file): ask, naming that it is not in T1's files", o.decision === "ask" && /is NOT in T1's files touched/.test(o.reason), show(o));
    check("F1 Write and MultiEdit decide the same", edit(r, CODE2, "Write").decision === "allow" && edit(r, CODE2, "MultiEdit").decision === "allow");
    check("F1 a planning-document edit is not seen by the hook (no decision)", edit(r, DD).decision === null && edit(r, TB).decision === null);
  }
  {
    const r = running();
    for (const rel of [FA, DD, TB, PLAN]) put(r.root, rel, readText(r.root, rel).replace(/\r?\n/g, "\r\n"));
    const h = edit(r, CODE2);
    check("F2 an LF/CRLF-only conversion of every planning document changes nothing: allow (in scope)", h.decision === "allow" && /planning approved and current/.test(h.reason), show(h));
  }

  /* ── 2. invalid or stale planning (rows 2, 4): deny ── */
  {
    const r = running();
    put(r.root, DD, readText(r.root, DD).replace(/^approved_fingerprint: .*\n/m, "").replace(/^approved_by: .*\n/m, "").replace(/^approved_upstream: .*\n/m, ""));
    const h = edit(r, CODE2);
    check("F3 missing approval (the Design's binding removed, status-only): deny FEATURE_PLAN_NOT_APPROVED, naming the document", h.decision === "deny" && h.reason.includes("[FEATURE_PLAN_NOT_APPROVED]") && h.reason.includes(DD), show(h));
    check("F3 the refusal names the recovery and never suggests editing approval metadata", /Recovery: .*implement-task login T1/.test(h.reason) && /abandon/.test(h.reason) && /never edited by hand/.test(h.reason), show(h));
  }
  {
    const r = running();
    setField(r, DD, "approved_fingerprint", "sha256:nothex");
    const h = edit(r, CODE2);
    check("F4 an invalid approval fingerprint: deny", h.decision === "deny" && h.reason.includes(DD), show(h));
  }
  {
    const r = running();
    setField(r, FA, "surface", "checkout");
    const h = edit(r, CODE2);
    check("F5 a material upstream change (the analysis, not re-approved): deny", h.decision === "deny" && h.reason.includes(FA), show(h));
    // Re-approve the analysis only: the Design and plan now need assessments and re-approval.
    node("work-approval.ts", ["approve", join(r.root, FA), "--kind", "feature-analysis", "--by", "dana", "--fingerprint", fp(r, "feature-analysis", FA)]);
    const h2 = edit(r, CODE2);
    check("F6 the analysis re-approved but the Design's consistency assessment and re-approval missing: deny (the Design)", h2.decision === "deny" && h2.reason.includes(DD), show(h2));
    approveWritten(r.root, ALL_APPROVED, "dana", { assess: "The surface field changes no screen, flow or task." });
    const h3 = edit(r, CODE2);
    check("F7 valid recovery: the chain assessed and re-approved by the person — in scope again (allow)", h3.decision === "allow" && /planning approved and current/.test(h3.reason), show(h3));
  }
  {
    const r = running();
    put(r.root, PLAN, readText(r.root, PLAN).replace("Login.", "Login, with SSO."));
    const h = edit(r, CODE2);
    check("F8 a material plan-set change (the Dev Plan edited): deny", h.decision === "deny" && /not approved and current/.test(h.reason), show(h));
  }
  {
    const r = running();
    put(r.root, DD, readText(r.root, DD).replace("six digits.", "eight digits."));
    const h = edit(r, CODE2);
    check("F9 a Design body change: deny (the Design is stale; the breakdown must be regenerated after it)", h.decision === "deny", show(h));
  }

  /* ── 3. task state ── */
  {
    const r = repo();
    const h = edit(r, CODE2);
    check("F10 no active task: the existing ask (no Ono workflow active)", h.decision === "ask" && /No Ono workflow is active/.test(h.reason), show(h));
    mkdirSync(dirname(STATE(r)), { recursive: true });
    writeFileSync(STATE(r), "{ not json");
    const u = edit(r, CODE2);
    check("F11 an unreadable task-state file: ask (row 12), saying so — never allow", u.decision === "ask" && /cannot be read/.test(u.reason), show(u));
  }
  {
    const r = running();
    const s = state(r);
    delete s.tasks.T1.execution;
    writeFileSync(STATE(r), JSON.stringify(s));
    const h = edit(r, CODE2);
    check("F12 a record without an execution block (written before ENG-003): legacy, ask", h.decision === "ask" && /Feature task in progress: login T1/.test(h.reason), show(h));
  }
  {
    const r = running();
    setPlanning(r, undefined);
    put(r.root, DD, readText(r.root, DD).replace("six digits.", "eight digits.")); // stale, but the run is legacy
    const h = edit(r, CODE2);
    check("F13 historical run without the field (row 10): not identified — ask, saying enforcement starts at the next authorising write", h.decision === "ask" && /next authorising write/.test(h.reason), show(h));
  }
  {
    const r = running();
    setPlanning(r, undefined);
    const w = start(r, "T1", "resume");
    check("F13 …the run's next authorising write (resume, through the CLI) records the field", w.status === "written" && state(r).tasks.T1.execution.planning?.breakdown === TB, JSON.stringify(w).slice(0, 300));
    put(r.root, DD, readText(r.root, DD).replace("six digits.", "eight digits."));
    check("F13 …and from then on the hook enforces it: deny", edit(r, CODE2).decision === "deny");
  }

  /* ── 4. the recorded breakdown: malformed (row 11) and missing / wrong (row 9) ── */
  {
    const r = running();
    const malformed: Array<[string, unknown]> = [
      ["an absolute POSIX path", join(r.root, TB).replace(/\\/g, "/")],
      ["an absolute Windows path", "C:\\repo\\docs\\login\\login-task-breakdown.md"],
      ["an absolute Windows path with forward slashes", "C:/repo/docs/login/login-task-breakdown.md"],
      ["backslash separators", TB.replace(/\//g, "\\")],
      ["a traversal segment", "docs/login/../login/login-task-breakdown.md"],
      ["an escape above the repository", "../outside/login-task-breakdown.md"],
      ["a ./ segment", "./docs/login/login-task-breakdown.md"],
      ["a number", 42],
      ["an empty string", ""],
      ["null", null],
    ];
    for (const [what, value] of malformed) {
      setPlanning(r, { breakdown: value });
      const h = edit(r, CODE2);
      check(`F14 malformed recorded breakdown (${what}): deny FEATURE_EXECUTION_INVALID`, h.decision === "deny" && h.reason.includes("[FEATURE_EXECUTION_INVALID]"), show(h));
    }
    setPlanning(r, {});
    check("F14 planning present without its breakdown key: deny FEATURE_EXECUTION_INVALID (malformed is never treated as absent)", edit(r, CODE2).reason.includes("[FEATURE_EXECUTION_INVALID]"));
    setPlanning(r, "docs/login/login-task-breakdown.md");
    check("F14 planning that is not an object: deny FEATURE_EXECUTION_INVALID", edit(r, CODE2).reason.includes("[FEATURE_EXECUTION_INVALID]"));
  }
  {
    const r = running();
    setPlanning(r, { breakdown: PLAN });
    const h = edit(r, CODE2);
    check("F15 incorrect identity (the Dev Plan recorded): deny FEATURE_PLAN_MISSING", h.decision === "deny" && h.reason.includes("[FEATURE_PLAN_MISSING]") && /not a task breakdown/.test(h.reason), show(h));
    setPlanning(r, { breakdown: "docs/login/nope-task-breakdown.md" });
    check("F15 a recorded path that does not exist: deny FEATURE_PLAN_MISSING", /\[FEATURE_PLAN_MISSING\].*no longer exists/.test(edit(r, CODE2).reason));
  }
  {
    const r = running();
    renameSync(join(r.root, TB), join(r.root, "docs/login/moved-task-breakdown.md"));
    const h = edit(r, CODE2);
    check("F16 the breakdown moved after the run started: deny FEATURE_PLAN_MISSING (never re-resolved silently)", h.decision === "deny" && h.reason.includes("[FEATURE_PLAN_MISSING]") && /no longer exists/.test(h.reason), show(h));
  }
  {
    const r = running();
    copyFileSync(join(r.root, TB), join(r.root, "docs/login/copy-task-breakdown.md"));
    setPlanning(r, { breakdown: "docs/login/copy-task-breakdown.md" });
    const h = edit(r, CODE2);
    check("F17 a different breakdown document (a copy) recorded: deny FEATURE_PLAN_MISSING — not the feature's breakdown", h.decision === "deny" && h.reason.includes("[FEATURE_PLAN_MISSING]"), show(h));
  }
  {
    // A copy where feature resolution does not look (a skipped build directory): resolution stays unambiguous,
    // so only the identity check stands between the copy and authorization.
    const r = running();
    put(r.root, "build/login-task-breakdown.md", readText(r.root, TB));
    setPlanning(r, { breakdown: "build/login-task-breakdown.md" });
    const h = edit(r, CODE2);
    check("F17 a same-feature breakdown copy outside resolution's scan (build/): deny FEATURE_PLAN_MISSING — identity, not name", h.decision === "deny" && h.reason.includes("[FEATURE_PLAN_MISSING]") && /is not the Task Breakdown feature "login" resolves to/.test(h.reason), show(h));
  }
  {
    // Another feature's breakdown in the same repository.
    const r = running();
    put(r.root, "docs/other/other-task-breakdown.md", readText(r.root, TB).replace(/^feature: login$/m, "feature: other"));
    setPlanning(r, { breakdown: "docs/other/other-task-breakdown.md" });
    const h = edit(r, CODE2);
    check("F18 another feature's breakdown recorded: deny", h.decision === "deny" && h.reason.includes("[FEATURE_PLAN_MISSING]") && /names feature "other"/.test(h.reason), show(h));
  }
  if (!WIN) {
    const r = running();
    // An alias inside the repository to the SAME approved breakdown: the same file, so it is the breakdown.
    symlinkSync(join(r.root, TB), join(r.root, "docs/alias-task-breakdown.md"));
    setPlanning(r, { breakdown: "docs/alias-task-breakdown.md" });
    check("F19 an alias to the same approved breakdown is the same file: allow, in scope (identity by real path)", edit(r, CODE2).decision === "allow");
    // An alias that leaves the repository: never authorised by its spelling.
    const outside = join(TMP, `outside-${n}`);
    mkdirSync(outside, { recursive: true });
    copyFileSync(join(r.root, TB), join(outside, "login-task-breakdown.md"));
    symlinkSync(join(outside, "login-task-breakdown.md"), join(r.root, "docs/escape-task-breakdown.md"));
    setPlanning(r, { breakdown: "docs/escape-task-breakdown.md" });
    const h = edit(r, CODE2);
    check("F19 a symbolic link escaping the repository: deny FEATURE_EXECUTION_INVALID", h.decision === "deny" && h.reason.includes("[FEATURE_EXECUTION_INVALID]") && /resolves outside the repository/.test(h.reason), show(h));
    // The run started through a directory alias: the recorded value is still the canonical real path.
    const r2 = repo();
    const alias = join(TMP, `alias-${n}`);
    symlinkSync(r2.root, alias);
    const w = node("task-state.ts", ["write", "--root", alias, "--feature", FEATURE, "--task", "T1", "--state", "in-progress", "--mode", "start", "--breakdown", join(alias, TB), "--payload", '{"platform":"react"}']);
    check("F19 a run started through a directory alias records the canonical repository-relative path", w.status === "written" && state(r2).tasks.T1.execution.planning?.breakdown === TB, JSON.stringify(state(r2).tasks.T1.execution?.planning ?? w).slice(0, 300));
    // Unreadable required data.
    const r3 = running();
    chmodSync(join(r3.root, TB), 0o000);
    const u = edit(r3, CODE2);
    chmodSync(join(r3.root, TB), 0o644);
    check("F20 an unreadable breakdown: deny (fail closed), never a routine ask", u.decision === "deny" && /cannot be read|not a readable/.test(u.reason), show(u));
  }
  {
    // Case: on a case-insensitive volume another letter case reaches the same file (identity, not spelling).
    const r = running();
    const upper = TB.replace("login-task", "Login-task");
    const ci = existsSync(join(r.root, upper));
    setPlanning(r, { breakdown: upper });
    const h = edit(r, CODE2);
    check(`F21 another letter case (${ci ? "case-insensitive volume: the same file → allow, in scope" : "case-sensitive volume: another name → deny"})`, ci ? h.decision === "allow" : h.decision === "deny", show(h));
  }

  /* ── 5. not identified (rows 5, 6, 7) and bug work (row 8) ── */
  {
    const r = running();
    git(r.root, "checkout", "-qb", "other-branch");
    put(r.root, DD, readText(r.root, DD).replace("six digits.", "eight digits."));
    const h = edit(r, CODE2);
    check("F22 the run began on another branch: not identified — ask, naming it", h.decision === "ask" && /not on this branch|No run of it began on branch other-branch/.test(h.reason), show(h));
    git(r.root, "checkout", "-q", "--detach");
    check("F22 detached HEAD: not identified — ask", edit(r, CODE2).decision === "ask");
  }
  {
    const r = running();
    const other = JSON.stringify({ schemaVersion: 1, feature: "checkout", tasks: { T1: { state: "in-progress" } } });
    writeFileSync(join(r.root, "docs/tasks/checkout-task-state.json"), other);
    put(r.root, DD, readText(r.root, DD).replace("six digits.", "eight digits."));
    const h = edit(r, CODE2);
    check("F23 several features in progress: not identified — ask, listing them", h.decision === "ask" && /Several features/.test(h.reason) && /checkout T1/.test(h.reason), show(h));
  }
  {
    const r = running();
    mkdirSync(join(r.root, "docs/tasks/bugs"), { recursive: true });
    writeFileSync(join(r.root, "docs/tasks/bugs/BUG-1.task-state.json"), JSON.stringify({ schemaVersion: 1, feature: "bug:BUG-1", tasks: { T1: { state: "in-progress" } } }));
    put(r.root, DD, readText(r.root, DD).replace("six digits.", "eight digits."));
    const h = edit(r, CODE2);
    check("F24 bug work also in progress: unchanged bug behaviour (ask), no feature deny (row 8)", h.decision === "ask", show(h));
  }

  /* ── 6. recovery and boundaries ── */
  {
    const r = running();
    put(r.root, DD, readText(r.root, DD).replace("six digits.", "eight digits."));
    check("F25 stale planning: deny…", edit(r, CODE2).decision === "deny");
    const runId = state(r).tasks.T1.runId;
    const ab = node("task-state.ts", ["abandon", "--root", r.root, "--feature", FEATURE, "--task", "T1", "--run", runId, "--breakdown", r.tb, "--reason", "planning changed"]);
    check("F25 …safe stopping needs no approval: abandon succeeds while planning is stale", ab.status === "written", JSON.stringify(ab).slice(0, 300));
    const after = edit(r, CODE2);
    check("F25 …and afterwards the task is no longer in progress (failed): the existing ask, nothing denied", state(r).tasks.T1.state === "failed" && after.decision === "ask" && /No Ono workflow is active/.test(after.reason), show(after));
  }
  {
    // 0.9.7 R4 (mutation check): end to end, an approved breakdown whose T1 row reads differently with
    // its HTML comments removed is never allowed on — even for the visible in-scope file — it asks.
    const r = running();
    put(r.root, TB, readText(r.root, TB).replace(`| \`${CODE2}\` |`, `| \`${CODE2}\` <!-- \`src/secret/c.ts\` --> |`));
    node("work-approval.ts", ["approve", join(r.root, TB), "--kind", "feature-plan", "--by", "dana", "--fingerprint", fp(r, "feature-plan", TB)]);
    const h = edit(r, CODE2);
    check("R4-S6 an approved row with an HTML-comment disagreement: ask, never allow (the scope is not trusted)", h.decision === "ask" && /read differently/.test(h.reason), show(h));
  }
  {
    // 0.9.7 R2: the task scope's boundaries (taskScope, the reading the hook allows on).
    const row = (cell: string) => `| id | description | platform | files touched | depends-on | size | acceptance criteria |\n|---|---|---|---|---|---|---|\n| T1 | x | react | ${cell} | — | S | y |\n`;
    const a = taskScope(row("`src/a/b.ts`"), "T1");
    check("R2-S1 a file and its conventional tests", a.ambiguous === null && a.allowed.includes("src/a/b.ts") && a.allowed.includes("src/a/b.test.ts") && a.allowed.includes("src/a/__tests__/b.test.ts"), JSON.stringify(a));
    const hid = taskScope(row("`src/a/b.ts` <!-- `src/secret/c.ts` -->"), "T1");
    check("R2-S2 a path only inside an HTML comment: the scope is ambiguous (the hook asks)", hid.ambiguous !== null, JSON.stringify(hid));
    const up = taskScope(row("`../outside.ts`, `/etc/x.ts`"), "T1");
    check("R2-S3 a path escaping the repository or absolute is never in scope", up.allowed.length === 0, JSON.stringify(up));
    const dir = taskScope(row("`src/`, `src/a/feature/`"), "T1");
    check("R2-S4 a directory shallower than three segments is too broad; a deep one is in scope", !dir.allowed.includes("src/") && dir.allowed.includes("src/a/feature/"), JSON.stringify(dir));
    check("R2-S5 another task's row is not this task's scope", taskScope(row("`src/a/b.ts`"), "T2").allowed.length === 0);
  }
  {
    // D-q4: the hook never reads the questions file — an open blocking question or a broken file changes nothing.
    const r = running();
    const q = join(r.root, "docs/login/login-questions.md");
    put(r.root, "docs/login/login-questions.md", "this is not a questions file at all {{{");
    const h = edit(r, CODE2);
    check("F26 D-q4: an unreadable questions file does not change the hook's verdict (allow, in scope)", h.decision === "allow" && /planning approved and current/.test(h.reason), show(h));
    rmSync(q, { force: true });
    mkdirSync(q, { recursive: true }); // a directory where the file would be: any read of it would throw
    check("F26 D-q4: …nor does a questions path that cannot be read at all", edit(r, CODE2).decision === "allow");
    const src = readFileSync(join(REPO_ROOT, "scripts/feature-edit-gate.ts"), "utf-8") + readFileSync(join(REPO_ROOT, "scripts/feature-planning.ts"), "utf-8");
    check("F26 D-q4: the hook's feature branch and the planning decision call no question gate", !/questionsGate|questionsPath|approvalQuestionsGate|feature-questions/.test(src));
  }
  {
    // Historical approval compatibility: pre-amendment bound records (no approved_upstream), current.
    const r = repo();
    for (const rel of [DD, TB, PLAN]) put(r.root, rel, readText(r.root, rel).replace(/^approved_upstream: .*\n/m, ""));
    git(r.root, "add", "-A");
    git(r.root, "commit", "-qm", "pre-amendment records");
    start(r);
    check("F27 current pre-amendment approvals (no approved_upstream): allow, in scope — never invalidated", edit(r, CODE2).decision === "allow");
    const legacy = repo({ legacy: true });
    writeFileSync(join(legacy.root, "x"), "");
    const w = start(legacy);
    check("F27 legacy (status-only) planning: the CLI gate refuses the start, so no run is identified", w.status === "refused", JSON.stringify(w).slice(0, 200));
  }
  {
    // The helper cannot run: ask, never allow and never deny.
    const r = running();
    put(r.root, DD, readText(r.root, DD).replace("six digits.", "eight digits."));
    const broken = join(TMP, `broken-root-${n}`);
    mkdirSync(join(broken, "hooks"), { recursive: true });
    const h = hook({ tool_name: "Edit", tool_input: { file_path: join(r.root, CODE2) }, cwd: r.root }, { CLAUDE_PLUGIN_ROOT: broken });
    check("F28 helper missing or failing: ask (fail-safe), never allow, never a silent pass", h.decision === "ask", show(h));
  }
  {
    // A code file outside the repository: unchanged (the existing ask).
    const r = running();
    const outside = join(TMP, `outside-code-${n}.ts`);
    writeFileSync(outside, "export {};\n");
    const h = hook({ tool_name: "Edit", tool_input: { file_path: outside }, cwd: r.root });
    check("F29 a code file outside the repository: the existing ask", h.decision === "ask", show(h));
  }

  /* ── 7. 0.9.5 compatibility of the new field (B0 §5.4) ── */
  {
    let base: string | null = null;
    try {
      execFileSync("git", ["-C", REPO_ROOT, "cat-file", "-e", "2d0f3097ab41641aa6d54b5175e4da346768da7a^{commit}"], { stdio: "ignore" });
      base = join(TMP, "baseline-095");
      const files = execFileSync("git", ["-C", REPO_ROOT, "ls-tree", "-r", "--name-only", "2d0f3097ab41641aa6d54b5175e4da346768da7a", "scripts"], { encoding: "utf-8" }).split("\n").filter(Boolean);
      for (const f of files) {
        mkdirSync(dirname(join(base, f)), { recursive: true });
        writeFileSync(join(base, f), execFileSync("git", ["-C", REPO_ROOT, "show", `2d0f3097ab41641aa6d54b5175e4da346768da7a:${f}`], { maxBuffer: 32 * 1024 * 1024 }));
      }
    } catch {
      base = null;
    }
    check("F30 the 0.9.5 release (2d0f309) is in the history", base !== null);
    if (base !== null) {
      const r = running();
      const strip = (o: any) => JSON.stringify(o, (k, v) => (k === "planning" ? undefined : v));
      const read095 = () => node("task-state.ts", ["read", "--root", r.root, "--feature", FEATURE, "--breakdown", r.tb], base!);
      const resume095 = () => node("task-state.ts", ["resume", "--root", r.root, "--feature", FEATURE, "--task", "T1", "--breakdown", r.tb], base!);
      const withField = [read095(), resume095()];
      setPlanning(r, undefined);
      const without = [read095(), resume095()];
      check("F30 0.9.5 task-state.ts read gives the same verdict with and without execution.planning (no schema bump)", strip(withField[0]) === strip(without[0]) && withField[0].status !== "unparsed", `${strip(withField[0]).slice(0, 200)} | ${strip(without[0]).slice(0, 200)}`);
      check("F30 0.9.5 task-state.ts resume gives the same verdict with and without it", strip(withField[1]) === strip(without[1]) && withField[1].status !== "unparsed", `${strip(withField[1]).slice(0, 200)} | ${strip(without[1]).slice(0, 200)}`);
    }
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
console.log(failures === 0 ? "\nall feature-edit-gate checks passed" : `\n${failures} feature-edit-gate check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
