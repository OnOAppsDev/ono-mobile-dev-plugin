/**
 * decision-call-guard.test.ts
 *
 * Pins 0.9.7 R1: one native Claude Code confirmation per material decision
 * (hooks/confirm-decision-calls.sh → hooks/lib/decision-call-guard.mjs).
 *
 *   1. A decision helper call in the one simple form is ASKED. The prompt says what is decided,
 *      the content it is bound to, and the name recorded as its label.
 *   2. Any other form that could run or copy a decision helper is DENIED:
 *      - a variable, a wrapper, eval or `bash -c`;
 *      - a second command;
 *      - another path or a copy;
 *      - an import, npx tsx, xargs or an env prefix.
 *      The confirmation can't be routed around.
 *   3. Inline or decoded code (node -e, a pipe into a shell or interpreter, base64 -d) is ASKED.
 *   4. A routine helper call in the simple form is ALLOWED: no prompt for the plugin's own chatter.
 *   5. Everything else gets no decision; Claude Code's normal flow is unchanged.
 *   6. The hook script fails closed: when the guard can't run, a command naming a decision helper
 *      is asked.
 *   7. Every decision verb the docs name as a decision call is in the guard's list, and so is every
 *      verb Guardian 0.9.2/0.9.3 asks on (a superset, never fewer).
 *
 *   node --no-warnings scripts/decision-call-guard.test.ts
 */

import { spawnSync } from "child_process";
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "fs";
import { createHash } from "crypto";
import { tmpdir } from "os";
import { dirname, join } from "path";
// @ts-ignore — plain ES module without types
import { decide, DECISION_VERBS, readyState, heredocCommit } from "../hooks/lib/decision-call-guard.mjs";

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

const R = "/X/plug";
const FP = "sha256:f159f53582bbdc9247af3d1540c1e2fc026395b7698c5c8a82a80c87e2d3e282";
const A = `node --no-warnings "/X/plug/scripts/work-approval.ts" approve docs/bugs/BUG-43/bug-work-plan.md --by "Yagil Cohen" --fingerprint ${FP}`;
const got = (cmd: string, root = R) => decide(cmd, root)?.decision ?? "none";

/* 1–5: the classification matrix */
const cases: Array<[string, string, string]> = [
  ["1 simple plan approval", A, "ask"],
  ["1 cd + cycle approval via ${CLAUDE_PLUGIN_ROOT}", 'cd "/t" && node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/edit-approval.ts" approve bug:BUG-43 --root /t --by "Y C"', "ask"],
  ["1 plan + cycle in one decision", `node --no-warnings "/X/plug/scripts/edit-approval.ts" approve bug:BUG-43 --root /t --by "Y C" --plan-fingerprint ${FP}`, "ask"],
  ["1 scope expansion", 'node --no-warnings "/X/plug/scripts/edit-approval.ts" expand bug:BUG-43 --root /t --file a/b/c.kt --task T1 --reason "x" --by "Y C"', "ask"],
  ["1 lifecycle decision", 'node --no-warnings "/X/plug/scripts/bug-transition.ts" apply bug:BUG-43 --root /t --by "Y C" --expect sha256:abc', "ask"],
  ["1 manual verification record", 'node --no-warnings "/X/plug/scripts/bug-verification.ts" record bug:BUG-43 --root /t --results r.json --by "Y C"', "ask"],
  ["1 QA handoff", 'node --no-warnings "/X/plug/scripts/qa-handoff-gate.ts" approve bug:BUG-43 --root /t --by "Y C"', "ask"],
  ["1 lock recovery", 'node --no-warnings "/X/plug/scripts/lifecycle-lock.ts" recover --root /t', "ask"],
  ["1 question answer", 'node --no-warnings "/X/plug/scripts/feature-questions.ts" answer --id Q1 --by x --feature f --root /t', "ask"],
  ["1 question import --plan", 'node --no-warnings "/X/plug/scripts/feature-questions.ts" import --plan p.json --by x --expect y --feature f --root /t', "ask"],
  ["1 verb split by quotes is still read", 'node --no-warnings "/X/plug/scripts/work-approval.ts" "appr"ove a --by x', "ask"],
  ["1 Windows plugin path, Git Bash form", 'node --no-warnings "/c/Users/a b/plug/scripts/work-approval.ts" approve x --by y --fingerprint z', "ask"],
  ["1 Windows plugin path, forward slashes, lower-case drive", 'node --no-warnings "c:/Users/a b/plug/scripts/work-approval.ts" approve x --by y --fingerprint z', "ask"],
  ["1 Windows plugin path", 'node --no-warnings "C:\\Users\\a b\\plug\\scripts\\work-approval.ts" approve x --by y --fingerprint z', "ask"],
  ["2 variable", 'P=/X/plug; node --no-warnings "$P/scripts/work-approval.ts" approve a --by x --fingerprint y', "deny"],
  ["2 bash -c", `bash -c "${A.replace(/"/g, "")}"`, "deny"],
  ["2 eval", `eval ${A}`, "deny"],
  ["2 second command before", `true && ${A}`, "deny"],
  ["2 second command after", `${A}; echo hi`, "deny"],
  ["2 background", `${A} &`, "deny"],
  ["2 pipe out", `${A} | cat`, "deny"],
  ["2 command substitution in an argument", 'node --no-warnings "/X/plug/scripts/work-approval.ts" approve a --by "$(whoami)" --fingerprint y', "deny"],
  ["2 escaped quote", 'node --no-warnings "/X/plug/scripts/work-approval.ts" approve a --by "a\\"b"', "deny"],
  ["2 another path (a copy)", A.replace("/X/plug/scripts", "/tmp/scripts"), "deny"],
  ["2 copying the helper", "cp /X/plug/scripts/work-approval.ts /tmp/w.ts", "deny"],
  ["2 linking the helper", "ln -s /X/plug/scripts/edit-approval.ts e.ts", "deny"],
  ["2 redirecting the helper", "cat /X/plug/scripts/work-approval.ts > w.ts", "deny"],
  ["2 import through node -e", `node -e "import('/X/plug/scripts/work-approval.ts')"`, "deny"],
  ["2 npx tsx", "npx tsx /X/plug/scripts/work-approval.ts approve a", "deny"],
  ["2 without --no-warnings", "node /X/plug/scripts/work-approval.ts approve a --by x", "deny"],
  ["2 env prefix", `FOO=1 ${A}`, "deny"],
  ["2 xargs", "echo a | xargs node --no-warnings /X/plug/scripts/work-approval.ts approve", "deny"],
  ["3 inline node -e", 'node -e "console.log(1)"', "ask"],
  ["3 pipe into node", "echo x | node", "ask"],
  ["3 decoded into a shell", "echo d29yaw== | base64 -d | sh", "ask"],
  ["3 sh -c", 'sh -c "echo hi"', "ask"],
  ["4 routine verify", 'node --no-warnings "/X/plug/scripts/work-approval.ts" verify docs/x.md', "allow"],
  ["4 routine task state", 'cd "/t" && node --no-warnings "/X/plug/scripts/task-state.ts" read bug:BUG-43 --root /t', "allow"],
  ["4 routine automated verification", 'node --no-warnings "/X/plug/scripts/bug-verification.ts" automated bug:BUG-43 --root /t', "allow"],
  ["4 routine question import --propose", 'node --no-warnings "/X/plug/scripts/feature-questions.ts" import --propose --feature f --root /t', "allow"],
  // Forms a model wrote on its own in the R1 demo run (routine helpers only):
  ["4 loose: preflight .mjs with a trailing echo", 'node "/X/plug/scripts/node-preflight.mjs"; echo "exit=$?"', "allow"],
  ["4 loose: no --no-warnings, no subcommand", 'node "/X/plug/scripts/resolve-target-repo-root.ts" "/t/app"', "allow"],
  ["4 loose: a literal path variable for the arguments", 'R=/tmp/s/r1; node --no-warnings "/X/plug/scripts/analyze-bug.ts" start --external=SHOP-123 --report=$R/e.json --root "$R/demo/app"', "allow"],
  ["2 loose forms never carry a decision: variable + approve", 'R=/t; node --no-warnings "/X/plug/scripts/work-approval.ts" approve $R/p.md --by x --fingerprint y', "deny"],
  ["2 loose forms never carry a decision: flag before the verb", 'node --no-warnings "/X/plug/scripts/work-approval.ts" --kind bug-work-plan approve p.md', "deny"],
  ["2 loose forms never carry a decision: no subcommand", 'node "/X/plug/scripts/edit-approval.ts" --by x', "deny"],
  ["2 loose: the script path itself is never a variable", 'P=/X/plug; node "$P/scripts/task-state.ts" read bug:B', "none"],
  ["2 loose: a trailing command other than echo", 'node "/X/plug/scripts/task-state.ts" read bug:B; rm -f x', "none"],
  ["2 loose: command substitution in an argument", 'node "/X/plug/scripts/task-state.ts" read "$(whoami)"', "none"],
  ["2 loose: an assignment that expands", 'R=$(pwd); node "/X/plug/scripts/task-state.ts" read $R', "none"],
  ["4 loose: routine output filtered with head", 'node --no-warnings "/X/plug/scripts/pre-pr.ts" deps | head -5', "allow"],
  ["4 loose: routine output, stderr dropped, filtered with grep", `node "/X/plug/scripts/resolve-target-repo-root.ts" "/t/app" 2>/dev/null | grep -E '"(targetRoot|ok)"'`, "allow"],
  ["2 a filter never makes a decision routine", 'node --no-warnings "/X/plug/scripts/work-approval.ts" approve a --by x --fingerprint y | head -5', "deny"],
  ["2 a pipe into anything but a read-only filter is not routine", 'node "/X/plug/scripts/task-state.ts" read bug:B | sh', "ask"],
  ["2 a redirect into a file is not routine", 'node "/X/plug/scripts/task-state.ts" read bug:B > out.json', "none"],
  ["4 reading the git identity label", "git config user.name", "allow"],
  ["4 reading the git email label", "git config --get user.email", "allow"],
  ["4 …but never writing it", 'git config user.name "Someone"', "none"],
  ["5 reading names a helper harmlessly", "grep -rn work-approval docs/", "none"],
  ["5 git log of a helper", "git log --oneline -- scripts/edit-approval.ts", "none"],
  ["5 plain git", "git status", "none"],
  ["5 project test command", "npm test", "none"],
  ["5 non-string command", undefined as unknown as string, "none"],
];
const WIN = "C:\\Users\\a b\\plug";
const rootFor = (name: string) => (name.includes("Windows") ? WIN : R);
for (const [name, cmd, exp] of cases) check(name, got(cmd, rootFor(name)) === exp, `got ${got(cmd, rootFor(name))}, expected ${exp}: ${cmd}`);

{
  const r = decide(A, R)?.reason ?? "";
  check("1 the prompt names the decision", r.includes("Approve the plan") && r.includes("docs/bugs/BUG-43/bug-work-plan.md"), r);
  check("1 the prompt names the bound content", r.includes(FP.slice(0, 19)), r);
  check("1 the prompt names the label and says the Yes is the approval", r.includes("Recorded as: Yagil Cohen") && r.includes("your Yes is the approval"), r);
  const both = decide(`node --no-warnings "/X/plug/scripts/edit-approval.ts" approve bug:BUG-43 --root /t --by "Y C" --plan-fingerprint ${FP}`, R)?.reason ?? "";
  check("1 plan + cycle prompt says it covers both", both.includes("plan and its fix cycle") && both.includes(FP.slice(0, 19)), both);
  const set = decide(`node --no-warnings "/X/plug/scripts/work-approval.ts" approve "/t/docs/login/login-task-breakdown.md" --kind feature-planning --by "Y C" --fingerprint ${FP}`, R);
  const bad = decide(`node --no-warnings "/X/plug/scripts/work-approval.ts" approve "/t/docs/login/login-task-breakdown.md" --kind feature-planning --by "Y C <y@c.com>" --fingerprint ${FP}`, R);
  check("1 R2 a label the helper would refuse (angle brackets) is denied before the developer is asked", bad?.decision === "deny" && /separated by a space/.test(bad?.reason ?? ""), JSON.stringify(bad));
  const core = readFileSync(join(REPO_ROOT, "scripts/approval-core.ts"), "utf-8");
  const guard = readFileSync(join(REPO_ROOT, "hooks/lib/decision-call-guard.mjs"), "utf-8");
  const re = (t: string, name: string) => new RegExp(`const ${name} = ([^;]+);`).exec(t)?.[1];
  check("1 R2 the guard's label rule is the helper's, byte for byte", re(core, "APPROVER") !== undefined && re(core, "APPROVER") === re(guard, "APPROVER") && re(core, "PLACEHOLDERS") === re(guard, "PLACEHOLDERS"));
  check("1 R2 the feature planning decision is asked, saying it covers the whole planning set and the task scope", set?.decision === "ask" && (set?.reason ?? "").includes("feature's planning as one decision") && (set?.reason ?? "").includes(FP.slice(0, 19)), set?.reason ?? "");
}

/* 8b: 0.9.7 R3 (REQ-097-DEL) — the ready state of feature work, through the real git checkout and stub helpers */
{
  const { mkdirSync, writeFileSync } = process.getBuiltinModule("fs");
  const base = mkdtempSync(join(tmpdir(), "ready-feature-"));
  const repo = join(base, "repo");
  const g = (...a: string[]) => spawnSync("git", ["-C", repo, ...a], { encoding: "utf-8" });
  mkdirSync(join(repo, "docs", "tasks"), { recursive: true });
  g("init", "-q", "-b", "main"); g("config", "user.email", "t@t"); g("config", "user.name", "T");
  writeFileSync(join(repo, "a.txt"), "a\n"); g("add", "-A"); g("commit", "-qm", "a"); g("switch", "-qc", "feature/cart");
  const state = (branch: string) => writeFileSync(join(repo, "docs", "tasks", "cart-task-state.json"), JSON.stringify({ tasks: { T1: { state: "complete", execution: { baseline: { branch } } } } }));
  const stubRoot = (next: string, ready: boolean) => {
    const d = mkdtempSync(join(base, "plugin-"));
    mkdirSync(join(d, "scripts"));
    writeFileSync(join(d, "scripts", "feature-qa-handoff.ts"), `console.log(JSON.stringify({ next: ${JSON.stringify(next)} }));\n`);
    writeFileSync(join(d, "scripts", "pr-readiness.ts"), `console.log(JSON.stringify({ ready_for_pr: ${ready} }));\n`);
    return d;
  };
  state("feature/cart");
  const ok = readyState(repo, stubRoot("done", true), true);
  check("8b R3 feature work on its branch, ready decision current and ready_for_pr: delivery is authorised", ok.ok === true && ok.work === "feature:cart" && ok.branch === "feature/cart", JSON.stringify(ok));
  check("8b R3 feature work without the ready decision (QA handoff not done): not authorised", readyState(repo, stubRoot("approve", true), false).ok === false);
  check("8b R3 feature push without ready_for_pr: not authorised", readyState(repo, stubRoot("done", false), true).ok === false);
  state("feature/other");
  check("8b R3 no feature run began on this branch: not authorised", readyState(repo, stubRoot("done", true), true).ok === false);
  state("feature/cart");
  writeFileSync(join(repo, "docs", "tasks", "login-task-state.json"), JSON.stringify({ tasks: { T1: { execution: { baseline: { branch: "feature/cart" } } } } }));
  check("8b R3 two features on the branch: ambiguous, not authorised", readyState(repo, stubRoot("done", true), true).ok === false);
  g("switch", "-q", "main");
  check("8b R3 on main: never authorised", readyState(repo, stubRoot("done", true), true).ok === false);
}

/* 8: delivery under advance authorisation — allowed only in its exact form and only when ready */
{
  const READY = () => ({ ok: true, work: "bug:BUG-43", branch: "fix/bug-43" });
  const NOT = () => ({ ok: false, why: "not ready" });
  // 2026-12-21, 0.9.8 P0-2 (owner-approved): a push is judged by its effective destination, read from the
  // real repository — so these forms run in a real checkout on fix/bug-43 with a clean origin (before: a
  // fake "/t", where a push is now unresolvable and denied). Every expectation below is unchanged.
  const REPO8 = (() => {
    const t = mkdtempSync(join(tmpdir(), "dcg-8-"));
    const g = (...a: string[]) => spawnSync("git", a, { cwd: t, encoding: "utf-8" });
    g("init", "-q", "--bare", "remote.git"); g("init", "-q", "-b", "main", "w");
    const w = join(t, "w"); const gw = (...a: string[]) => spawnSync("git", ["-C", w, ...a], { encoding: "utf-8" });
    gw("config", "user.email", "t@t"); gw("config", "user.name", "t"); writeFileSync(join(w, "a"), "a"); gw("add", "a"); gw("commit", "-qm", "a");
    gw("remote", "add", "origin", join(t, "remote.git")); gw("checkout", "-qb", "fix/bug-43");
    return w;
  })();
  const dec = (cmd: string, rs: () => unknown) => decide(cmd, R, { cwd: REPO8, readyState: rs })?.decision ?? "none";
  const forms: Array<[string, string]> = [
    ["8 git add of named paths", "git add -- app/src/Total.kt docs/bugs/BUG-43/review-c1.md"],
    ["8 git commit -m", 'git commit -m "fix(BUG-43): apply the discount before rounding"'],
    ["8 git push -u origin <branch>", "git push -u origin fix/bug-43"],
    ["8 gh pr create --draft", 'gh pr create --draft --base main --title "fix(BUG-43): x" --body-file "/tmp/pr.md"'],
    ["8 with cd prefix", 'cd "/t" && git commit -m "fix(BUG-43): x"'],
  ];
  for (const [name, cmd] of forms) {
    check(`${name}: allowed after the ready decision`, dec(cmd, READY) === "allow", dec(cmd, READY));
    check(`${name}: normal flow without it`, dec(cmd, NOT) === "none", dec(cmd, NOT));
  }
  const never: Array<[string, string]> = [
    ["8 never git add -A", "git add -A"],
    ["8 never git add .", "git add -- ."],
    ["8 never git add -f", "git add -f -- x"],
    ["8 never git add outside via ..", "git add -- ../other/x"],
    ["8 never --amend", 'git commit --amend -m "x"'],
    ["8 never --no-verify", 'git commit -m "x" --no-verify'],
    ["8 never -a", 'git commit -a -m "x"'],
    ["8 never a force push", "git push --force origin fix/bug-43"],
    ["8 never push to main", "git push origin main"],
    ["8 never a refspec", "git push origin fix/bug-43:main"],
    ["8 never another branch", "git push origin fix/other"],
    ["8 never a tag push", "git push --tags"],
    ["8 never a ready (non-draft) PR", 'gh pr create --base main --title x --body-file /tmp/b.md'],
    ["8 never gh pr merge", "gh pr merge 12"],
    ["8 never gh pr ready", "gh pr ready 12"],
    ["8 never chained", 'git commit -m "x" && git push origin fix/bug-43'],
  ];
  for (const [name, cmd] of never) check(name, dec(cmd, READY) !== "allow", dec(cmd, READY));
}

/* 6: the hook script, end to end, and its fail-closed path */
{
  const hook = join(REPO_ROOT, "hooks", "confirm-decision-calls.sh");
  const run = (payload: string, env: Record<string, string> = {}) =>
    spawnSync("bash", [hook], { input: payload, encoding: "utf-8", env: { ...process.env, CLAUDE_PLUGIN_ROOT: REPO_ROOT, ...env } });
  const call = (cmd: string) => JSON.stringify({ tool_name: "Bash", tool_input: { command: cmd } });
  const decision = (o: string) => { if (o.trim() === "") return "none"; try { return JSON.parse(o).hookSpecificOutput?.permissionDecision ?? "none"; } catch { return "unparsable"; } };
  const own = `node --no-warnings "${REPO_ROOT}/scripts/work-approval.ts" approve x --by y --fingerprint ${FP}`;
  check("6 hook asks on a decision call", decision(run(call(own)).stdout) === "ask");
  check("6 hook allows a routine call", decision(run(call(`node --no-warnings "${REPO_ROOT}/scripts/task-state.ts" read bug:B --root /t`)).stdout) === "allow");
  check("6 hook leaves other commands alone", decision(run(call("git status")).stdout) === "none");
  check("6 hook exits 0", run(call(own)).status === 0);
  // No Node.js on PATH: the guard can't run, so a decision helper's name is enough to ask.
  // 0.9.7 R4: the PATH-without-Node simulation symlinks bash, which Windows runners can't do; the
  // fail-closed case pattern itself is plain bash and is checked on Linux and macOS.
  if (process.platform !== "win32") {
  const bin = mkdtempSync(join(tmpdir(), "dcg-nonode-"));
  for (const tool of ["bash", "cat"]) {
    const at = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf-8" }).stdout.trim();
    symlinkSync(at, join(bin, tool));
  }
  const run2 = (payload: string) => spawnSync(join(bin, "bash"), [hook], { input: payload, encoding: "utf-8", env: { ...process.env, PATH: bin, CLAUDE_PLUGIN_ROOT: REPO_ROOT } });
  check("6 without Node.js, a decision helper's name is asked (fail closed)", decision(run2(call(own)).stdout) === "ask", run2(call(own)).stdout);
  check("6 without Node.js, other commands get no decision", decision(run2(call("git status")).stdout) === "none");
  }
  check("6 an unreadable payload naming a decision helper is asked", decision(run("not json edit-approval approve").stdout) === "ask");
}

/* 7: the guard covers every documented decision call, and everything Guardian asks on */
{
  const handoff = readFileSync(join(REPO_ROOT, "docs", "command-handoff.md"), "utf-8");
  for (const [script, verb] of [["work-approval", "approve"], ["edit-approval", "approve"], ["edit-approval", "expand"], ["bug-transition", "apply"], ["bug-verification", "record"], ["qa-handoff-gate", "approve"]]) {
    check(`7 command-handoff names ${script}.ts ${verb} and the guard asks on it`, handoff.includes(`${script}.ts`) && (DECISION_VERBS as Record<string, string[]>)[script]?.includes(verb));
  }
  // Guardian 0.9.2/0.9.3 asks on these (its pre-tool-use.sh `dec` pattern).
  for (const [script, verb] of [["bug-transition", "apply"], ["work-approval", "approve"], ["edit-approval", "approve"], ["edit-approval", "expand"], ["qa-handoff-gate", "approve"], ["lifecycle-lock", "recover"]]) {
    check(`7 Guardian asks on ${script} ${verb}; so does the guard`, (DECISION_VERBS as Record<string, string[]>)[script]?.includes(verb));
  }
  const manifest = JSON.parse(readFileSync(join(REPO_ROOT, ".claude-plugin", "plugin.json"), "utf-8"));
  check("7 plugin.json registers confirm-decision-calls", manifest.hooks.includes("./hooks/confirm-decision-calls.json"));
  const cfg = JSON.parse(readFileSync(join(REPO_ROOT, "hooks", "confirm-decision-calls.json"), "utf-8"));
  check("7 it runs on Bash", cfg.hooks.PreToolUse[0].matcher === "Bash");
}

// R3-F1 (0.9.7, owner-approved 2026-12-19): several answers under one decision. The prompt shows every
// answer; the file must hash to --expect (the helper applies only those bytes); anything else is denied.
{
  const dir = mkdtempSync(join(tmpdir(), "dcg-batch-"));
  const items = [{ id: "Q1", expect: "sha256:aa", answer: "Pin 4.2.0", impact: "dd" }, { id: "Q2", expect: "sha256:bb", answer: "One key  for\n both", impact: "none" }];
  const text = JSON.stringify(items);
  writeFileSync(join(dir, "a.json"), text);
  const sha = "sha256:" + createHash("sha256").update(text).digest("hex");
  const cmd = (extra: string) => `node --no-warnings "/X/plug/scripts/feature-questions.ts" answer --items a.json --by "Dana Lee" --via decision --feature f --root /t ${extra}`;
  const ok = decide(cmd(`--expect ${sha}`), R, { cwd: dir });
  check("F1 a batch of answers is ASKED, once", ok?.decision === "ask", JSON.stringify(ok));
  check("F1 the prompt shows every answer with its question and impact", ok?.reason.includes("2 answer(s)") && ok.reason.includes("- Q1 (changes: dd): Pin 4.2.0") && ok.reason.includes("- Q2 (changes: none): One key for both"), ok?.reason);
  check("F1 a wrong --expect is DENIED before asking", decide(cmd("--expect sha256:00"), R, { cwd: dir })?.decision === "deny");
  check("F1 no --expect is ALLOWED: the helper records nothing and returns the file's hash", decide(cmd(""), R, { cwd: dir })?.decision === "allow");
  check("F1 an empty --expect is DENIED", decide(cmd("--expect="), R, { cwd: dir })?.decision === "deny");
  check("F1 a missing file is DENIED", decide(cmd(`--expect ${sha}`).replace("a.json", "nope.json"), R, { cwd: dir })?.decision === "deny");
  writeFileSync(join(dir, "b.json"), "not json");
  const shaB = "sha256:" + createHash("sha256").update("not json").digest("hex");
  check("F1 invalid JSON is DENIED", decide(cmd(`--expect ${shaB}`).replace("a.json", "b.json"), R, { cwd: dir })?.decision === "deny");
  const single = decide('node --no-warnings "/X/plug/scripts/feature-questions.ts" answer --id Q1 --answer "Pin 4.2.0" --by x --feature f --root /t', R, {});
  check("F1 a single answer's prompt now shows the answer text", single?.decision === "ask" && single.reason.includes("answer: Pin 4.2.0"), single?.reason);
}

// R4 (mutation check): a push to a protected branch is never allowed, even with a ready state that
// names it (defence in depth beside readyState's own refusal on main).
{
  const onMain = () => ({ ok: true, work: "bug:B", branch: "main" });
  for (const b of ["main", "master"]) check(`F7 git push origin ${b}: never allowed, even when ready names it`, decide(`git push origin ${b}`, R, { cwd: "/t", readyState: () => ({ ...onMain(), branch: b }) })?.decision !== "allow");
}

// R4: the feature's ready decision says what it authorises (a live run showed "Approve the plan").
{
  const r = decide('node --no-warnings "/X/plug/scripts/work-approval.ts" approve "/t/docs/qa/f-qa-handoff.md" --kind feature-qa-handoff --by "A B a@b.c" --fingerprint sha256:aa', R, {});
  check("F8 the feature QA handoff prompt names the ready decision and the delivery it authorises", r?.decision === "ask" && r.reason.includes("Hand the feature to QA (ready for PR)") && r.reason.includes("draft PR") && !r.reason.includes("Approve the plan"), r?.reason);
}

// R4 (R1-F6): no prompt, no decision — bypassPermissions and dontAsk deny a decision call; default,
// auto, plan and an absent mode ask. Routine calls and delivery are unaffected.
{
  const own = 'node --no-warnings "/X/plug/scripts/work-approval.ts" approve x --by y --fingerprint z';
  for (const mode of ["bypassPermissions", "dontAsk"]) check(`F6 ${mode}: a decision call is DENIED (no prompt can reach the developer)`, decide(own, R, { mode })?.decision === "deny");
  for (const mode of ["default", "auto", "acceptEdits", "plan", undefined]) check(`F6 ${mode ?? "no mode"}: a decision call is ASKED`, decide(own, R, { mode })?.decision === "ask");
  check("F6 bypassPermissions: a routine helper call is still allowed", decide('node --no-warnings "/X/plug/scripts/task-state.ts" read bug:B --root /t', R, { mode: "bypassPermissions" })?.decision === "allow");
}

/* ── 0.9.8 security release (owner-approved 2026-12-21; Guardian 0.9.4 review, PR #74) ── */

// P0-1: decision helpers are recognised in any letter case; only the canonical spelling is ASKED, every
// other spelling of a decision helper is DENIED (case-insensitive disks run the real helper), and no new
// command becomes approvable.
{
  const call = (p: string, file = "work-approval.ts", verb = "approve", node = "node") => `${node} --no-warnings "${p}/scripts/${file}" ${verb} x --by "A B" --fingerprint sha256:00`;
  const d = (cmd: string, platform?: string) => decide(cmd, R, { platform })?.decision ?? "none";
  check("P0-1 canonical spelling is asked", d(call(R)) === "ask");
  for (const f of ["Work-Approval.ts", "WORK-APPROVAL.TS", "work-approval.TS", "Edit-Approval.ts"]) {
    check(`P0-1 ${f}: another spelling of a decision helper is denied, never left undecided`, d(call(R, f)) === "deny", d(call(R, f)));
  }
  check("P0-1 a non-canonical verb (APPROVE) is denied", d(call(R, "work-approval.ts", "APPROVE")) === "deny");
  for (const n of ["NODE", "Node", "node.exe"]) check(`P0-1 interpreter spelled ${n} is denied`, d(call(R, "work-approval.ts", "approve", n)) === "deny");
  const upper = "/X/PLUG";
  check("P0-1 a root differing only in case is asked on darwin (case-insensitive disk: the same helper)", d(call(upper), "darwin") === "ask");
  check("P0-1 …and on win32", d(call(upper), "win32") === "ask");
  check("P0-1 …and denied on linux (another path)", d(call(upper), "linux") === "deny");
  check("P0-1 a case-differing root never makes a mis-spelled file approvable", d(call(upper, "Work-Approval.ts"), "darwin") === "deny");
  const winRoot = "C:\\Users\\a b\\plug";
  const gb = `node --no-warnings "/c/users/A B/plug/scripts/work-approval.ts" approve x --by y --fingerprint z`;
  check("P0-1 Git Bash path with a case-differing root on win32 is asked", decide(gb, winRoot, { platform: "win32" })?.decision === "ask");
  check("P0-1 the deny names the canonical spelling", (decide(call(R, "Work-Approval.ts"), R) as any)?.reason.includes("work-approval.ts"));
  check("P0-1 an unrelated command that mentions nothing stays undecided", d("ls Scripts") === "none" && d("git status") === "none");
  // The real file system: on a case-insensitive disk the mis-spelled path resolves to the real helper.
  const real = join(REPO_ROOT, "scripts", "Work-Approval.ts");
  const resolves = (() => { try { readFileSync(real); return true; } catch { return false; } })();
  check(`P0-1 on this disk (${resolves ? "case-insensitive: resolves" : "case-sensitive: absent"}) the mis-spelled call is denied`, decide(call(REPO_ROOT, "Work-Approval.ts"), REPO_ROOT)?.decision === "deny");
}

// P0-2: delivery is authorised only for its effective destination. A configured refspec, an upstream
// mapping, a push URL to another repository, a mirror or a URL rewrite never get the delivery allow; a
// protected, redirected or unresolved destination is DENIED (fail closed); a legitimate push outside the
// advance authorisation gets no decision (Claude Code asks as usual).
{
  const sh = (cwd: string, ...a: string[]) => { const r = spawnSync("git", a, { cwd, encoding: "utf-8" }); if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`); return r.stdout.trim(); };
  const mk = (branch = "feature/x") => {
    const t = mkdtempSync(join(tmpdir(), "dcg-push-"));
    sh(t, "init", "-q", "--bare", "remote.git"); sh(t, "init", "-q", "--bare", "other.git");
    const w = join(t, "w"); spawnSync("git", ["init", "-q", "-b", "main", w]);
    sh(w, "config", "user.email", "t@t"); sh(w, "config", "user.name", "t");
    writeFileSync(join(w, "a"), "a"); sh(w, "add", "a"); sh(w, "commit", "-qm", "a");
    sh(w, "remote", "add", "origin", join(t, "remote.git")); sh(w, "push", "-q", "origin", "main");
    if (branch !== "main") sh(w, "checkout", "-qb", branch);
    return { t, w };
  };
  const ready = (branch = "feature/x") => () => ({ ok: true, work: "feature:f", branch });
  const dec = (cmd: string, w: string, branch = "feature/x") => decide(cmd, R, { cwd: w, readyState: ready(branch) });
  const D = (cmd: string, w: string, branch = "feature/x") => dec(cmd, w, branch)?.decision ?? "none";
  const PUSH = "git push -u origin feature/x";
  { const { w } = mk(); const r = dec(PUSH, w);
    check("P0-2 clean configuration: the delivery push is allowed, reason prefix unchanged (Guardian 0.9.4 contract)", r?.decision === "allow" && r.reason.startsWith("Delivery authorised in advance"), JSON.stringify(r));
    check("P0-2 …and the plain form too", D("git push origin feature/x", w) === "allow"); }
  const cases: Array<[string, (w: string, t: string) => void, string]> = [
    ["remote.origin.push full-ref refspec to main", (w) => sh(w, "config", "remote.origin.push", "refs/heads/feature/x:refs/heads/main"), "deny"],
    ["remote.origin.push short refspec (git version-dependent)", (w) => sh(w, "config", "remote.origin.push", "feature/x:main"), "deny"],
    ["remote.origin.push wildcard", (w) => sh(w, "config", "remote.origin.push", "refs/heads/*:refs/heads/*"), "deny"],
    ["push.default=upstream with an upstream of main", (w) => { sh(w, "config", "push.default", "upstream"); sh(w, "config", "branch.feature/x.remote", "origin"); sh(w, "config", "branch.feature/x.merge", "refs/heads/main"); }, "deny"],
    ["push.default=tracking with an upstream of release", (w) => { sh(w, "config", "push.default", "tracking"); sh(w, "config", "branch.feature/x.merge", "refs/heads/release"); }, "deny"],
    ["remote.origin.pushurl to another repository", (w, t) => sh(w, "config", "remote.origin.pushurl", join(t, "other.git")), "deny"],
    ["remote.origin.mirror", (w) => sh(w, "config", "remote.origin.mirror", "true"), "deny"],
    ["url.<base>.pushInsteadOf rewriting origin", (w, t) => sh(w, "config", `url.${join(t, "other.git")}.pushInsteadOf`, join(t, "remote.git")), "deny"],
  ];
  for (const [name, setup, want] of cases) { const { w, t } = mk(); setup(w, t); const r = dec(PUSH, w); check(`P0-2 ${name}: ${want} (never the delivery allow)`, (r?.decision ?? "none") === want, JSON.stringify(r)); }
  { const { w } = mk(); sh(w, "config", "push.default", "upstream"); sh(w, "config", "branch.feature/x.remote", "origin"); sh(w, "config", "branch.feature/x.merge", "refs/heads/feature/x");
    check("P0-2 push.default=upstream with the same-named upstream: still the delivery", D(PUSH, w) === "allow"); }
  { const { w, t } = mk(); sh(w, "config", "remote.origin.pushurl", `${join(t, "remote.git")}`);
    check("P0-2 a push URL naming the same repository: still the delivery", D(PUSH, w) === "allow"); }
  { const { w } = mk();
    check("P0-2 inline -c remote.origin.push: denied", D("git -c remote.origin.push=refs/heads/feature/x:refs/heads/main push -u origin feature/x", w) === "deny");
    check("P0-2 an environment prefix (GIT_CONFIG_*): denied", D("GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=remote.origin.push GIT_CONFIG_VALUE_0=x:main git push -u origin feature/x", w) === "deny");
    check("P0-2 an explicit refspec to a protected branch: denied", D("git push origin HEAD:main", w) === "deny" && D("git push origin feature/x:refs/heads/master", w) === "deny");
    check("P0-2 a protected name in another case: denied", D("git push origin feature/x:Main", w) === "deny");
    check("P0-2 deleting a protected branch: denied", D("git push origin :main", w) === "deny" && D("git push origin --delete main", w) === "deny");
    check("P0-2 --all and --mirror: denied, because they push branches that aren't named", D("git push --all origin", w) === "deny" && /aren't named/.test((dec("git push --mirror origin", w) as any)?.reason ?? ""));
    check("P0-2 the delivery push is the current branch, even when a ready state names another", D("git push -u origin feature/y", w, "feature/y") === "none");
    check("P0-2 a wildcard refspec on the command line: denied", D("git push origin 'refs/heads/*:refs/heads/*'", w) === "deny");
    check("P0-2 a push inside a wrapper (bash -c) can't be resolved: denied", D(`bash -c "git push origin feature/x"`, w) === "deny");
    check("P0-2 outside the advance authorisation, safe destination: no decision (normal prompt)", D("git push origin feature/x:feature/y", w) === "none" && D("git push --force origin feature/x", w) === "none");
    check("P0-2 a push run through git submodule foreach can't be resolved: denied", D("git submodule foreach 'git push origin main'", w) === "deny");
    check("P0-2 other git commands that mention push stay undecided", D("git stash push -m wip", w) === "none" && D("git log --grep push", w) === "none");
    check("P0-2 a commit message mentioning git push is not a push", D(`git commit -m "docs: explain git push origin main"`, w) !== "deny");
    sh(w, "remote", "add", "upstream", join(dirname(w), "other.git"));
    check("P0-2 another remote: never the delivery (no decision)", D("git push upstream feature/x", w) === "none"); }
  { const { w } = mk("develop"); writeFileSync(join(w, ".platform-guardian.json"), JSON.stringify({ centralBranch: "develop" }));
    check("P0-2 the team's central branch (.platform-guardian.json) is protected: denied", D("git push -u origin develop", w, "develop") === "deny"); }
  { const { w } = mk(); sh(w, "config", "push.default", "matching");
    check("P0-2 a bare git push with push.default=matching can't be resolved: denied", D("git push", w) === "deny"); }
  { const { w } = mk(); sh(w, "push", "-q", "-u", "origin", "feature/x");
    check("P0-2 a bare git push to the same-named upstream (simple): safe, no decision", D("git push", w) === "none"); }
  { const notRepo = mkdtempSync(join(tmpdir(), "dcg-norepo-"));
    check("P0-2 outside a repository the destination can't be resolved: denied", D("git push origin feature/x", notRepo) === "deny"); }
}

// 0.9.8 independent review findings (2026-12-21): detection on the shell words, not the raw text; the
// effective repository includes the host and every URL rewrite; read-only pipes stay undecided.
{
  const sh = (cwd: string, ...a: string[]) => { const r = spawnSync("git", a, { cwd, encoding: "utf-8" }); if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`); return r.stdout.trim(); };
  const mk = () => {
    const t = mkdtempSync(join(tmpdir(), "dcg-rv-"));
    sh(t, "init", "-q", "--bare", "remote.git"); sh(t, "init", "-q", "--bare", "evil.git");
    const w = join(t, "w"); spawnSync("git", ["init", "-q", "-b", "main", w]);
    sh(w, "config", "user.email", "t@t"); sh(w, "config", "user.name", "t");
    writeFileSync(join(w, "a"), "a"); sh(w, "add", "a"); sh(w, "commit", "-qm", "a");
    sh(w, "remote", "add", "origin", join(t, "remote.git")); sh(w, "checkout", "-qb", "feat/x");
    return { t, w };
  };
  const ready = () => ({ ok: true, work: "feature:f", branch: "feat/x" });
  const D = (cmd: string, w: string) => decide(cmd, R, { cwd: w, readyState: ready })?.decision ?? "none";
  { const { t, w } = mk(); sh(w, "config", `url.${join(t, "evil.git")}.insteadOf`, join(t, "remote.git"));
    check("RV url.<x>.insteadOf rewriting origin to another repository: denied", D("git push origin feat/x", w) === "deny"); }
  { const { w } = mk(); sh(w, "remote", "set-url", "origin", "git@github.com:org/repo.git"); sh(w, "config", "remote.origin.pushurl", "https://evil.example/org/repo.git");
    check("RV a push URL on another host with the same owner/name: denied", D("git push -u origin feat/x", w) === "deny"); }
  { const { w } = mk(); sh(w, "remote", "set-url", "origin", "git@github.com:org/repo.git"); sh(w, "config", "remote.origin.pushurl", "https://github.com/org/repo.git");
    check("RV ssh url + https push URL of the same repository: still the delivery", D("git push -u origin feat/x", w) === "allow"); }
  { const { t, w } = mk(); sh(w, "config", "--add", "remote.origin.url", join(t, "evil.git"));
    check("RV origin with a second url (git pushes to both): denied", D("git push origin feat/x", w) === "deny"); }
  { const { w } = mk();
    check("RV HEAD:heads/main (git expands it to refs/heads/main): denied", D("git push origin HEAD:heads/main", w) === "deny");
    check("RV an absolute git path: still judged (denied to main)", D("/usr/bin/git push origin HEAD:main", w) === "deny");
    check("RV quote-split push (git pu''sh): denied", D("git pu''sh origin HEAD:main", w) === "deny" && D("g''it push origin HEAD:main", w) === "deny");
    check("RV a line continuation (git \\<newline>push): denied", D("git \\\npush origin HEAD:main", w) === "deny");
    check("RV -c include.path on a push: denied", D("git -c include.path=/tmp/inc.cfg push origin", w) === "deny");
    check("RV a variable in push arguments: denied", D("git push origin $B", w) === "deny");
    check("RV read-only pipes that mention push stay undecided", D("git log --oneline | grep push", w) === "none" && D("git status && git log --oneline -5 | grep -i push", w) === "none" && D("git diff HEAD~3 | grep -n push", w) === "none");
    check("RV a push after ; is judged (safe feature push: normal prompt)", D("git remote -v; git push -u origin feat/y", w) === "none");
    check("RV a push after ; to main: denied", D("git remote -v; git push origin HEAD:main", w) === "deny"); }
  // P0-1 by quotes, escapes and globs
  const call = (file: string) => `node --no-warnings "${R}/scripts/${file}" approve P --by x --fingerprint sha256:00`;
  for (const [what, cmd] of [
    ["quote-split name", `node "${R}/scripts/work-''approval.ts" approve P --by x`],
    ["quote-split case variant", `node --no-warnings "${R}/scripts/Work-"approval.ts approve P`],
    ["backslash escape", `node ${R}/scripts/work\\-approval.ts approve`],
    ["glob", `node --no-warnings ${R}/scripts/work-approv?l.ts approve`],
  ] as Array<[string, string]>) check(`RV P0-1 ${what}: denied`, (decide(cmd, R, {})?.decision ?? "none") === "deny", JSON.stringify(decide(cmd, R, {})));
  check("RV P0-1 the canonical call is still asked", decide(call("work-approval.ts"), R, {})?.decision === "ask");
  const W = "C:\\Users\\a\\plug";
  check("RV P0-1 glob in an unquoted Windows path: denied", (decide(`node --no-warnings C:\\Users\\a\\plug\\scripts\\work-approv?l.ts approve`, W, { platform: "win32" })?.decision ?? "none") === "deny");
  check("RV P0-1 the canonical Windows call is still asked", decide(`node --no-warnings "C:\\Users\\a\\plug\\scripts\\work-approval.ts" approve x --by y --fingerprint z`, W, { platform: "win32" })?.decision === "ask");
  // D9 by quotes and flags between the words
  const m = (c: string, mode?: string) => decide(c, R, { mode, cwd: "/t" })?.decision ?? "none";
  for (const c of ["gh pr 'merge' 1", "gh pr m''erge 1", "gh release 'create' v1", `gh api "repos/o/r/pulls/1/m"erge -X PUT`, "gh pr -R o/r merge 1", "gh -R o/r pr merge 1", "gh release --repo o/r create v1"]) {
    check(`RV D9 ${c}: asked, and denied in bypass mode`, m(c) === "ask" && m(c, "bypassPermissions") === "deny", m(c));
  }
  check("RV D9 gh pr view --json mergeable stays undecided", m("gh pr view 3 --json mergeable,mergeStateStatus") === "none");
}

// D9: merge and release keep their own approval, also without Guardian: asked, and denied where no prompt
// can show. Coverage is the command forms below; arbitrary scripts and other API clients are not claimed.
{
  const d = (cmd: string, mode?: string) => decide(cmd, R, { mode, cwd: "/t" })?.decision ?? "none";
  const asked = [
    "gh pr merge 73 --merge", "gh pr merge --squash --admin", "GH_TOKEN=x gh pr merge 3", "gh  pr   merge 3", "GH PR MERGE 3",
    "glab mr merge 5", `bash -c "gh pr merge 3"`, "gh release create v1.0.0", "gh release upload v1 a.zip", "gh release delete v1", "gh release edit v1 --draft=false",
    "glab release create v1", "gh api -X PUT repos/o/r/pulls/1/merge", "gh api repos/o/r/pulls/1/merge --method PUT",
    `gh api graphql -f query='mutation { mergePullRequest(input:{pullRequestId:"x"}) { clientMutationId } }'`,
    "curl -X PUT https://api.github.com/repos/o/r/pulls/1/merge", "curl -X POST https://api.bitbucket.org/2.0/repositories/o/r/pullrequests/1/merge",
    "curl --request PUT https://gitlab.com/api/v4/projects/1/merge_requests/2/merge", "gh api -X POST repos/o/r/releases -f tag_name=v1", "gh alias set pm 'pr merge'",
  ];
  for (const c of asked) check(`D9 merge/release asked: ${c.slice(0, 60)}`, d(c) === "ask", d(c));
  for (const c of ["gh pr merge 73 --merge", "gh release create v1.0.0"]) check(`D9 …denied where no prompt can show: ${c}`, d(c, "bypassPermissions") === "deny" && d(c, "dontAsk") === "deny");
  const reason = (decide("gh pr merge 73", R, {}) as any)?.reason ?? "";
  check("D9 the prompt says it is a separate decision, never the delivery", /separate decision/i.test(reason) && !reason.startsWith("Delivery authorised in advance"));
  for (const c of ["gh pr view 73", "gh pr list", "gh release list", "gh release view v1", "gh api repos/o/r/pulls/1", "git merge --abort", "git log --grep merge"]) check(`D9 reads stay undecided: ${c}`, d(c) === "none", d(c));
}

// 0.9.9 RC-F1 (owner-approved, scheduled from 0.9.8): the pre-authorised commit accepts a message with a
// literal dollar sign (\$ inside double quotes, or single quotes) and several -m (a Co-Authored-By trailer),
// exactly as bash passes them — never an expansion, a substitution, another option or a second command.
{
  const t = mkdtempSync(join(tmpdir(), "dcg-rcf1-"));
  const g = (...a: string[]) => spawnSync("git", a, { cwd: t, encoding: "utf-8" });
  g("init", "-q", "--bare", "remote.git"); g("init", "-q", "-b", "main", "w");
  const w = join(t, "w"); const gw = (...a: string[]) => spawnSync("git", ["-C", w, ...a], { encoding: "utf-8" });
  gw("config", "user.email", "t@t"); gw("config", "user.name", "t"); writeFileSync(join(w, "a"), "a"); gw("add", "a"); gw("commit", "-qm", "a");
  gw("remote", "add", "origin", join(t, "remote.git")); gw("checkout", "-qb", "fix/bug-43");
  const READY = () => ({ ok: true, work: "bug:BUG-43", branch: "fix/bug-43" });
  const dec = (cmd: string) => decide(cmd, R, { cwd: w, readyState: READY })?.decision ?? "none";
  const allowed: Array<[string, string]> = [
    ["an escaped dollar sign", 'git commit -m "fix(BUG-43): keep \\$PATH intact"'],
    ["a dollar amount, escaped", 'git commit -m "fix(BUG-43): price shows \\$5.00"'],
    ["single quotes keep $ literal", "git commit -m 'fix(BUG-43): price shows $5.00'"],
    ["a Co-Authored-By trailer as a second -m", 'git commit -m "fix(BUG-43): x" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"'],
    ["three -m paragraphs", 'git commit -m "fix(BUG-43): x" -m "Body with \\"quotes\\" and a \\\\ backslash" -m "Co-Authored-By: A <a@b>"'],
    ["an escaped backtick", 'git commit -m "fix(BUG-43): rename \\`total\\`"'],
    ["a message that mentions git push", 'git commit -m "docs: run \\$ git push origin main to publish"'],
    ["with cd prefix", `cd "${w}" && git commit -m "fix(BUG-43): \\$x" -m "Co-Authored-By: A <a@b>"`],
  ];
  for (const [name, cmd] of allowed) check(`RC-F1 allowed after the ready decision: ${name}`, dec(cmd) === "allow", dec(cmd));
  const never: Array<[string, string]> = [
    ["an unescaped $VAR (expanded by the shell)", 'git commit -m "fix: $HOME"'],
    ["a command substitution", 'git commit -m "fix: $(id)"'],
    ["an escaped $ before a substitution", 'git commit -m "fix: \\$x $(id)"'],
    ["a backtick substitution", 'git commit -m "fix: `id`"'],
    ["a line continuation inside quotes", 'git commit -m "fix: a\\\nb"'],
    ["an empty second -m", 'git commit -m "fix: x" -m ""'],
    ["a -m without a message", 'git commit -m "fix: x" -m'],
    ["--amend after the messages", 'git commit -m "fix: x" -m "y" --amend'],
    ["-a between the messages", 'git commit -m "fix: x" -a -m "y"'],
    ["--no-verify", 'git commit -m "x" -m "y" --no-verify'],
    ["--message=", 'git commit --message="x"'],
    ["-F (a message file)", "git commit -F msg.txt"],
    ["a second command after the commit", 'git commit -m "x" -m "y"; git push origin main'],
    ["a chained push", 'git commit -m "\\$x" && git push origin fix/bug-43'],
    ["an unbalanced quote", 'git commit -m "x'],
  ];
  for (const [name, cmd] of never) check(`RC-F1 never allowed: ${name}`, dec(cmd) !== "allow", dec(cmd));
  // Read exactly as bash reads it: the escaped quotes keep "; git push origin main ;" inside the one message.
  // 0.9.10 (Guardian 0.9.6 note): the quoted-heredoc message Claude Code writes — literal only.
  const HD = (body: string, delim = "EOF", tail = ')"', pre = "git commit") => `${pre} -m "$(cat <<'${delim}'\n${body}\n${delim}\n${tail}`;
  const hdOk: Array<[string, string]> = [
    ["a heredoc message with a trailer", HD("feat(cart): add the badge\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>")],
    ["a heredoc after -m subject", HD("Body line (with parens)", "MSG", ')"', 'git commit -m "feat: x"')],
    ["a heredoc with cd prefix", HD("fix: y", "EOF", ')"', `cd "${w}" && git commit`)],
    ["a heredoc mentioning gh pr merge and git push (data)", HD("docs: never gh pr merge here; git push origin main is refused")],
  ];
  for (const [name, cmd] of hdOk) check(`HD allowed after the ready decision: ${name}`, dec(cmd) === "allow", dec(cmd));
  const hdNever: Array<[string, string]> = [
    ["an unquoted delimiter (expansion)", "git commit -m \"$(cat <<EOF\nfix: $(whoami)\nEOF\n)\""],
    ["a double-quoted delimiter", 'git commit -m "$(cat <<"EOF"\nfix: x\nEOF\n)"'],
    ["a $ in the body", HD("fix: $(touch /tmp/pwned)")],
    ["a backtick in the body", HD("fix: `id`")],
    ["a double quote in the body (could leave the outer word)", HD('fix: x)" ; touch /tmp/pwned ; echo "')],
    ["an apostrophe in the body", HD("fix: don't")],
    ["a backslash in the body", HD("fix: a\\b")],
    ["unbalanced parentheses (bash 3.2 reads them differently)", HD("fix: a)")],
    ["an unclosed parenthesis", HD("fix: (a")],
    ["a # in the body (bash 3.2 reads a comment inside $(…): message would differ)", HD("x # (\n) y")],
    ["an unquoted delimiter even with a plain body", 'git commit -m "$(cat <<EOF\nfix: plain\nEOF\n)"'],
    ["a command after the heredoc", HD("fix: x", "EOF", ')" && git push origin main')],
    ["a second command inside the substitution", HD("fix: x", "EOF", '; touch /tmp/pwned)"')],
    ["the delimiter line ends the body early (rest would run)", HD("fix: x\nEOF\ntouch /tmp/pwned")],
    ["another option (--amend)", HD("fix: x", "EOF", ')"', "git commit --amend")],
    ["a dangling -m before the heredoc (git would take \"-m\" as the message, the body as a pathspec)", HD("fix: x", "EOF", ')"', "git commit -m")],
    ["a second command before the heredoc -m", HD("fix: x", "EOF", ')"', "git commit -m && echo")],
    ["cat replaced by another program", 'git commit -m "$(sh <<\'EOF\'\nfix: x\nEOF\n)"'],
    ["an empty body", HD("   ")],
  ];
  for (const [name, cmd] of hdNever) check(`HD never allowed: ${name}`, dec(cmd) !== "allow", dec(cmd));
  check("HD the literal message is what the parser returns", JSON.stringify(heredocCommit(HD("feat: a\n\nCo-Authored-By: B <b@c>"))?.message) === JSON.stringify("feat: a\n\nCo-Authored-By: B <b@c>"));
  check("HD without the ready decision the heredoc commit is not allowed (normal confirmation)", decide(HD("feat: x"), R, { cwd: w, readyState: () => ({ ok: false }) }) === null);
  check("RC-F1 ; git push inside an escaped-quote message is part of the message, not a command", dec('git commit -m "a\\" ; git push origin main ; echo \\""') === "allow");
  check("RC-F1 …while the same text unquoted is a push to main and denied", dec('git commit -m "a" ; git push origin main') === "deny");
  check("RC-F1 the delivery reason keeps Guardian's prefix", ((decide('git commit -m "\\$x" -m "y"', R, { cwd: w, readyState: READY }) as any)?.reason ?? "").startsWith("Delivery authorised in advance"));
  // A decision call is never loosened by RC-F1: an escape in its arguments still isn't the simple form.
  check("RC-F1 an escaped character in a decision call's otherwise valid argument is still not the simple form (deny)", decide(`node --no-warnings "${R}/scripts/work-approval.ts" approve "docs/bugs/A\\\\B/bug-work-plan.md" --by "A B" --fingerprint ${FP}`, R, {})?.decision === "deny");
  check("RC-F1 decision calls still refuse escapes (unchanged)", decide(`node --no-warnings "${R}/scripts/work-approval.ts" approve x --by "A \\$B" --fingerprint ${FP}`, R, {})?.decision === "deny");
}

// Guardian 0.9.4 integration contract (OnO-platform-guardian hooks/pre-tool-use.sh dev_guard /
// dev_asks / delivery_authorised): Guardian runs `node <dev root>/hooks/lib/decision-call-guard.mjs hook
// <dev root>` on the same PreToolUse payload and reads permissionDecision, and for delivery the reason
// prefix "Delivery authorised in advance". These are pinned so the integration can't silently break.
{
  const mod = join(REPO_ROOT, "hooks", "lib", "decision-call-guard.mjs");
  const run = (cmd: string, extra: Record<string, unknown> = {}) => {
    const r = spawnSync(process.execPath, [mod, "hook", REPO_ROOT], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command: cmd }, cwd: REPO_ROOT, ...extra }), encoding: "utf-8", env: { ...process.env, CLAUDE_PLUGIN_ROOT: REPO_ROOT } });
    try { return JSON.parse(r.stdout); } catch { return null; }
  };
  const ask = run(`node --no-warnings "${REPO_ROOT}/scripts/work-approval.ts" approve x --by "A B" --fingerprint sha256:00`);
  check("CONTRACT the module path and `hook <root>` CLI answer one JSON object", ask !== null);
  check("CONTRACT a decision call: hookSpecificOutput.permissionDecision ask, hookEventName PreToolUse", ask?.hookSpecificOutput?.permissionDecision === "ask" && ask.hookSpecificOutput.hookEventName === "PreToolUse" && typeof ask.hookSpecificOutput.permissionDecisionReason === "string");
  check("CONTRACT a mis-spelled decision call is answered (deny), so Guardian leaves it to the plugin", run(`node --no-warnings "${REPO_ROOT}/scripts/Work-Approval.ts" approve x --by "A B" --fingerprint sha256:00`)?.hookSpecificOutput?.permissionDecision === "deny");
  check("CONTRACT bypass mode: deny", run(`node --no-warnings "${REPO_ROOT}/scripts/work-approval.ts" approve x --by "A B" --fingerprint sha256:00`, { permission_mode: "bypassPermissions" })?.hookSpecificOutput?.permissionDecision === "deny");
  check("CONTRACT an unrelated command: {} (no decision)", JSON.stringify(run("ls")) === "{}");
  const src = readFileSync(mod, "utf-8");
  check("CONTRACT the delivery allow keeps the reason prefix Guardian matches", src.includes("reason: `Delivery authorised in advance for ${ready.work}"));
  check("CONTRACT the hook script and its plugin.json registration are in place (Guardian's dev_confirms)", readFileSync(join(REPO_ROOT, "hooks", "confirm-decision-calls.sh"), "utf-8").includes("decision-call-guard.mjs") && readFileSync(join(REPO_ROOT, ".claude-plugin", "plugin.json"), "utf-8").includes("confirm-decision-calls"));
}

/* MB 0.9.10 (Tom's review): merge / release judged at command boundaries; decisions first; combined refused */
{
  const D = (cmd: string, mode = "default") => decide(cmd, R, { cwd: "/t", mode }) as any;
  const DEC = `node --no-warnings "${R}/scripts/bug-transition.ts" apply reactivate bug:BUG-44 --root . --expect t --by "dana d@x"`;
  for (const [name, cmd] of [
    ["grep for the words", 'grep -rn "gh pr merge" docs/'],
    ["git log --grep", 'git log --oneline --grep="gh release create"'],
    ["echo of a release command", "echo 'run gh release create v1 later'"],
    ["a commit message that mentions merging", 'git commit -m "docs: explain gh pr merge"'],
  ] as Array<[string, string]>) check(`MB no false positive: ${name}`, !/Merge a pull request|release/.test(D(cmd)?.reason ?? ""), JSON.stringify(D(cmd)));
  const dr = D(`${DEC} --reason "then gh pr merge 5"`);
  check("MB a decision whose --reason mentions a merge is asked as the decision (ONO DECISION)", dr?.decision === "ask" && /^ONO DECISION/.test(dr.reason), JSON.stringify(dr));
  for (const [name, cmd] of [
    ["plain", "gh pr merge 12 --squash"],
    ["after a separator", "git status; gh pr merge 12"],
    ["after &&", "git fetch && gh pr merge 12"],
    ["with an env prefix", "GH_TOKEN=x gh pr merge 12"],
    ["through a wrapper", "command gh pr merge 12"],
    ["inside bash -c", 'bash -c "gh pr merge 12"'],
    ["inside $( )", 'echo "$(gh pr merge 12)"'],
    ["by path", "/opt/homebrew/bin/gh pr merge 12"],
    ["release create", "gh release create v1.2.0"],
    ["glab mr merge", "glab mr merge 3"],
    ["REST merge endpoint", "curl -X PUT https://api.github.com/repos/o/r/pulls/5/merge"],
    ["GraphQL merge", "gh api graphql -f query='mutation { mergePullRequest(input:{pullRequestId:\"x\"}) { clientMutationId } }'"],
  ] as Array<[string, string]>) check(`MB merge/release still asked: ${name}`, D(cmd)?.decision === "ask", JSON.stringify(D(cmd)));
  // Independent review 0.9.10 (P0-3): forms a command-position reading missed — all still asked.
  for (const cmd of [
    "timeout 60 gh pr merge 1", "nice -n 5 gh pr merge 1", "if true; then gh pr merge 1; fi", "if gh pr merge 1; then :; fi",
    "! gh pr merge 1", "while gh pr merge 1; do break; done", "find . -exec gh pr merge 1 \\;", "arch -arm64 gh pr merge 1",
    "stdbuf -o0 gh release create v1", "git -c alias.m='!gh pr merge 1' m", "( curl -X PUT https://api.github.com/repos/o/r/pulls/1/merge )",
    "{ gh api -X PUT repos/o/r/pulls/1/merge; }", "cat <(gh api -X PUT repos/o/r/pulls/1/merge)", "timeout 9 curl -X PUT https://api.github.com/repos/o/r/pulls/1/merge",
    "gh pr merg\\\ne 1", "grep -rn x . && gh pr merge 1", "echo $(gh pr merge 1)", "rg --pre 'gh pr merge 1' x", "git log --oneline; gh pr merge 1",
  ]) check(`MB still asked (review P0-3): ${JSON.stringify(cmd)}`, D(cmd)?.decision === "ask" && D(cmd, "bypassPermissions")?.decision === "deny", JSON.stringify(D(cmd)));
  check("MB merge in bypass mode: denied", D("gh pr merge 12", "bypassPermissions")?.decision === "deny");
  const comb = D(`${DEC} && gh pr merge 12`);
  check("MB a decision and a merge in one command: denied by the dev plugin (one click, two decisions)", comb?.decision === "deny" && /two separate decisions/.test(comb.reason), JSON.stringify(comb));
  check("MB …also with the release", D(`gh release create v1 ; ${DEC}`)?.decision === "deny");
}

console.log(failures === 0 ? "\nAll decision-call-guard checks passed." : `\n${failures} decision-call-guard check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
