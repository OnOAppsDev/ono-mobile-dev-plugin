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
import { decide, DECISION_VERBS, readyState } from "../hooks/lib/decision-call-guard.mjs";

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
  const dec = (cmd: string, rs: () => unknown) => decide(cmd, R, { cwd: "/t", readyState: rs })?.decision ?? "none";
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

console.log(failures === 0 ? "\nAll decision-call-guard checks passed." : `\n${failures} decision-call-guard check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
