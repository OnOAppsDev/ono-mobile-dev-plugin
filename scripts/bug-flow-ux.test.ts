/**
 * bug-flow-ux.test.ts
 *
 * Pins the Bug Flow UX fixes P0.1 and P0.2 from the real-world review:
 *
 *   P0.1  One deterministic representation of "the next command" — { skill, args, display },
 *         the skill always namespaced with the plugin's own name (.claude-plugin/plugin.json).
 *         The bug helpers return it as data; the commands chain to it only on an explicit yes,
 *         through the Skill tool with the exact skill and args, and fall back to the display
 *         form. Nothing instructs an unqualified invocation.
 *   P0.2  Bug implementation and bug analysis run in the existing subagents
 *         (feature-implementer, feature-architect); the main conversation orchestrates only,
 *         under an explicit output policy. Permission prompts from the require-approval hook
 *         are a separate matter (P0.3) and are left byte-identical.
 *
 *   node --no-warnings scripts/bug-flow-ux.test.ts
 */

import { implementTaskText } from "./implement-task-text.ts";
import { execFileSync } from "child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "fs";
import { createHash } from "crypto";
import { tmpdir } from "os";
import { join, dirname } from "path";
import * as NC from "./next-command.ts";
import { startBug } from "./analyze-bug.ts";
import { bugGate, bugWorkStatus } from "./bug-implementation.ts";
import { reviewContext, writeReviewRecord } from "./bug-review.ts";
import { handoffCheck } from "./qa-handoff-gate.ts";
import { approveWorkPackage, approvalFingerprint } from "./work-approval.ts";
import { approveThroughHistory } from "./bug-fixture.ts";
import { writeTaskState } from "./task-state.ts";
import { generateVerification, recordVerification } from "./bug-verification.ts";
import { COMMAND_STEP } from "./node-preflight.mjs";
import { DEPENDENCY_STEP } from "./pre-pr.ts";

const HERE = import.meta.dirname ?? __dirname;
const REPO_ROOT = dirname(HERE);
const QA = join(HERE, "fixtures/qa-bugs/acme-qa");
const PLUGIN = JSON.parse(readFileSync(join(REPO_ROOT, ".claude-plugin/plugin.json"), "utf-8")).name as string;
const api = NC as any;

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
// Node.js preflight: every command that runs a plugin script now opens with the one canonical
// preflight paragraph (scripts/node-preflight.mjs COMMAND_STEP). Pins are taken without it, so they
// still prove every other byte of the command is unchanged.
// 0.9.5 (DEV-24): the Pre-PR dependency notice is a verbatim shared step like the preflight, held to its text by pre-pr.test.ts; stripped the same way, so these pins still prove nothing else moved.
const withoutPreflight = (b: string | Buffer) => b.toString().replace(`${COMMAND_STEP}\n\n`, "").replace(`${DEPENDENCY_STEP}\n\n`, "");
const git = (root: string, ...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf-8" }).trim();
const NCMD = (skill: string, args: string, display: string) => JSON.stringify({ skill, args, display });
const W = "bug:BUG-43";
const REPRO = "The reported reproduction path no longer fails: with SAVE10 applied, checkout shows the discounted total";
const PLAN = readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle1.md"), "utf-8").replace("| T1 | S | T1's test passes; existing totals tests pass |", `| T1 | S | ${REPRO}; T1's test passes |`);
const MAIN = "app/src/main/java/com/acme/checkout/CheckoutTotals.kt";
const TEST = "app/src/test/java/com/acme/checkout/CheckoutTotalsTest.kt";
const CMD = "./gradlew test --tests CheckoutTotalsTest";

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "bug-ux-")));
let n = 0;
function repo(tasks: "none" | "t1" | "both" = "none"): { root: string; plan: string } {
  const root = join(TMP, `repo-${++n}`);
  const plan = join(root, "docs/bugs/BUG-43/bug-work-plan.md");
  mkdirSync(dirname(plan), { recursive: true });
  for (const f of [MAIN, TEST]) {
    mkdirSync(join(root, dirname(f)), { recursive: true });
    writeFileSync(join(root, f), "// v0\n");
  }
  writeFileSync(plan, PLAN);
  approveThroughHistory(plan);
  git(root, "init", "-q", "-b", "fix/bug-43");
  git(root, "config", "user.email", "t@t");
  git(root, "config", "user.name", "t");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "plan");
  const dt = { framework: "junit", required: true, testsChanged: [TEST], justification: null, runs: [{ command: CMD, result: "pass" }], notRunReason: null };
  if (tasks !== "none") {
    writeTaskState(root, W, "T1", "in-progress", { platform: "android" } as any, plan, { mode: "start" });
    writeTaskState(root, W, "T1", "complete", { platform: "android", filesChanged: [TEST], standardIds: [], validation: [{ command: CMD, result: "pass" }], acceptanceCriteria: [{ criterion: "The test fails on the current code for the documented reproduction", met: true }], developerTesting: dt, deviations: [], blockers: [] } as any, plan);
  }
  if (tasks === "both") {
    writeFileSync(join(root, MAIN), "// fixed\n");
    writeTaskState(root, W, "T2", "in-progress", { platform: "android" } as any, plan, { mode: "start" });
    writeTaskState(root, W, "T2", "complete", { platform: "android", filesChanged: [MAIN], standardIds: [], validation: [{ command: CMD, result: "pass" }], acceptanceCriteria: [{ criterion: REPRO, met: true }, { criterion: "T1's test passes", met: true }], developerTesting: { ...dt, regression: { command: CMD, failedBefore: true, passesAfter: true } }, deviations: [], blockers: [] } as any, plan);
  }
  return { root, plan };
}

/** The Bug Flow's own text: /analyze-bug whole, and the bug sections of the shared commands. */
function bugSections(): Record<string, string> {
  const from = (rel: string, heading: string) => read(rel).slice(read(rel).indexOf(heading));
  return {
    "commands/analyze-bug.md": read("commands/analyze-bug.md"),
    "commands/implement-task.md": from("commands/implement-task.md", "## 1a. Bug work").split("\n## 2. ")[0],
    "commands/review-code.md": from("commands/review-code.md", "## Bug review"),
    "commands/create-dev-qa-notes.md": from("commands/create-dev-qa-notes.md", "## Bug handoff"),
  };
}

try {
  /* ── the one representation of a next command ─────────────────────────── */
  {
    check("the plugin name is read from .claude-plugin/plugin.json", api.PLUGIN_NAME === PLUGIN && PLUGIN === "ono-mobile-dev-plugin");
    const c = api.nextCommand?.("implement-task", "bug:YET-1052 T1");
    check("2 the implementation command is the namespaced plugin skill", c?.skill === `${PLUGIN}:implement-task`, JSON.stringify(c));
    check("3 arguments are preserved exactly", c?.args === "bug:YET-1052 T1");
    check("6 the copyable fallback is the slash command with the same arguments", c?.display === "/implement-task bug:YET-1052 T1");
    check("3 an argument with spaces and flags is kept verbatim", api.nextCommand?.("analyze-bug", "qa=BUG-44 --qa-repo=/a b/qa").args === "qa=BUG-44 --qa-repo=/a b/qa");
    let threw = false;
    try {
      api.nextCommand?.("implement-tasks", "x");
    } catch {
      threw = true;
    }
    check("a command the plugin does not ship is refused, never emitted", threw);
    check("7 the implementation agent is the namespaced existing feature-implementer", api.subagentType?.("feature-implementer") === `${PLUGIN}:feature-implementer`);
    check("11 the planning agent is the namespaced existing feature-architect", api.subagentType?.("feature-architect") === `${PLUGIN}:feature-architect`);
    let threwAgent = false;
    try {
      api.subagentType?.("bug-implementer");
    } catch {
      threwAgent = true;
    }
    check("8 an agent the plugin does not ship is refused", threwAgent);
  }

  /* ── 1–3. the helpers return next_command as data ─────────────────────── */
  {
    const fresh = repo("none");
    const s = startBug({ root: fresh.root, ref: "BUG-43", qaRepo: QA });
    check("1 /analyze-bug on an approved plan returns a qualified next command", JSON.stringify(s.next_command) === NCMD(`${PLUGIN}:implement-task`, "bug:BUG-43 T1", "/implement-task bug:BUG-43 T1"), JSON.stringify(s.next_command));
    check("1 the legacy display string still agrees", s.next_action === "/implement-task bug:BUG-43 T1");
    const half = repo("t1");
    const s2 = startBug({ root: half.root, ref: "BUG-43", qaRepo: QA });
    check("1 the next command names the first unfinished task", s2.next_command?.args === "bug:BUG-43 T2");
    const done = repo("both");
    const s3 = startBug({ root: done.root, ref: "BUG-43", qaRepo: QA });
    // Bug Flow P1 changed this on purpose: a complete cycle is verified once before its review.
    check("1 with every task done, the next command is the cycle's verification", JSON.stringify(s3.next_command) === NCMD(`${PLUGIN}:verify-fix-cycle`, "bug:BUG-43", "/verify-fix-cycle bug:BUG-43"), JSON.stringify(s3.next_command));
    const draft = (() => {
      const r = repo("none");
      writeFileSync(r.plan, readFileSync(r.plan, "utf-8").replace("status: approved", "status: draft"));
      return startBug({ root: r.root, ref: "BUG-43", qaRepo: QA });
    })();
    check("5 a plan awaiting approval offers no next command — approval comes first", draft.outcome === "BUG_PLAN_AWAITING_APPROVAL" && draft.next_command === undefined);
    const emptyRoot = join(TMP, `empty-${++n}`);
    mkdirSync(emptyRoot, { recursive: true });
    const created = startBug({ root: emptyRoot, ref: "BUG-43", qaRepo: QA });
    check("11 BUG_PLAN_NEW names the existing feature-architect as the planning subagent", created.outcome === "BUG_PLAN_NEW" && created.planner?.subagent_type === `${PLUGIN}:feature-architect`, JSON.stringify(created.planner));

    const st = bugWorkStatus({ root: half.root, work: W });
    check("2 status names the next task as a qualified command", JSON.stringify(st.next_command) === NCMD(`${PLUGIN}:implement-task`, "bug:BUG-43 T2", "/implement-task bug:BUG-43 T2"), JSON.stringify(st.next_command));
    const stDone = bugWorkStatus({ root: done.root, work: W });
    check("2 a complete cycle hands on to its verification", JSON.stringify(stDone.next_command) === NCMD(`${PLUGIN}:verify-fix-cycle`, "bug:BUG-43", "/verify-fix-cycle bug:BUG-43") && stDone.next_action === "/verify-fix-cycle bug:BUG-43");
    const noReview = repo("both");
    const kn = handoffCheck({ root: noReview.root, work: W, qaRepo: QA });
    check("2 a handoff blocked on a missing verification points at it first", JSON.stringify(kn.next_command) === NCMD(`${PLUGIN}:verify-fix-cycle`, "bug:BUG-43", "/verify-fix-cycle bug:BUG-43"), JSON.stringify(kn.next_command));
    const gv = generateVerification({ root: done.root, work: W });
    recordVerification({ root: done.root, work: W, by: "dana", results: gv.items.flatMap((it: any) => it.surfaces.map((surface: string) => ({ id: it.id, surface, result: "pass" }))) });
    const stVerified = bugWorkStatus({ root: done.root, work: W });
    check("2 a verified cycle hands on to the review", JSON.stringify(stVerified.next_command) === NCMD(`${PLUGIN}:review-code`, "--bug BUG-43", "/review-code --bug BUG-43") && stVerified.next_action === "/review-code --bug BUG-43");
    const knr = handoffCheck({ root: done.root, work: W, qaRepo: QA });
    check("2 a handoff blocked on a missing review points at the bug review", JSON.stringify(knr.next_command) === NCMD(`${PLUGIN}:review-code`, "--bug BUG-43", "/review-code --bug BUG-43"), JSON.stringify(knr.next_command));

    const g = bugGate({ root: fresh.root, work: W, task: "T1", qaRepo: QA });
    check("7 the gate delegates implementation to the existing feature-implementer subagent", g.ok === true && g.delegate?.subagent_type === `${PLUGIN}:feature-implementer`, JSON.stringify(g.delegate));

    const ctx = reviewContext({ root: done.root, work: W });
    const f = join(TMP, "review.json");
    writeFileSync(f, JSON.stringify({ binding: ctx.binding, reviewed_by: "code-reviewer (android)", generated_at: "2026-10-12T09:00:00Z", findings: [], checks: [
      { id: "root-cause", status: "pass", note: "ok" }, { id: "reproduction-path", status: "pass", note: "ok" }, { id: "plan-conformance", status: "pass", note: "ok" }, { id: "regression-risk", status: "pass", note: "ok" },
    ] }));
    const w = writeReviewRecord({ root: done.root, work: W, review: f });
    // 0.8.0: a recorded review hands on to the Pre-PR regression checklist, whose record then offers the QA handoff (pre-pr.test.ts).
    check("2 a recorded review hands on to the Pre-PR checklist", w.ok === true && JSON.stringify(w.next_command) === NCMD(`${PLUGIN}:pre-pr`, "bug:BUG-43", "/pre-pr bug:BUG-43"), JSON.stringify(w.next_command));
    const noState = reviewContext({ root: fresh.root, work: W });
    check("2 a review with nothing implemented points at the cycle's first task", noState.outcome === "BUG_TASK_STATE_MISSING" && noState.next_command?.skill === `${PLUGIN}:implement-task` && noState.next_command.args === "bug:BUG-43 T1");

    const k = handoffCheck({ root: half.root, work: W, qaRepo: QA });
    check("2 a handoff blocked on an unfinished task points at that task", k.ok === false && JSON.stringify(k.next_command) === NCMD(`${PLUGIN}:implement-task`, "bug:BUG-43 T2", "/implement-task bug:BUG-43 T2"), JSON.stringify(k.next_command));
    const kr = handoffCheck({ root: done.root, work: W, qaRepo: QA });
    check("2 a handoff with a fresh review and no block offers no command (the same command continues)", kr.ok === true && kr.next_command === undefined);
  }

  /* ── 4. lint: nothing instructs an unqualified invocation ─────────────── */
  {
    const commands = readdirSync(join(REPO_ROOT, "commands")).map((f) => f.replace(/\.md$/, ""));
    const agents = readdirSync(join(REPO_ROOT, "agents")).map((f) => f.replace(/\.md$/, ""));
    const docs: Array<[string, string]> = [
      ...readdirSync(join(REPO_ROOT, "commands")).map((f) => [`commands/${f}`, read(`commands/${f}`)] as [string, string]),
      ...readdirSync(join(REPO_ROOT, "agents")).map((f) => [`agents/${f}`, read(`agents/${f}`)] as [string, string]),
      ...readdirSync(join(REPO_ROOT, "skills")).map((d) => [`skills/${d}/SKILL.md`, read(`skills/${d}/SKILL.md`)] as [string, string]),
    ];
    const sentences = (text: string) => text.split(/(?<=[.!?])\s+|\n/);
    const bare = (sentence: string, names: string[]) => [...sentence.matchAll(/`\/?([a-z][a-z-]*)[^`]*`/g)].filter((m) => names.includes(m[1]) && !m[0].includes(":")).map((m) => m[0]);
    // Anywhere in the plugin: a sentence that drives the Skill or Agent tool never names a bare command or agent.
    const bad: string[] = [];
    for (const [file, text] of docs) {
      for (const sentence of sentences(text)) {
        if (/\b(Skill|Agent) tool\b/.test(sentence)) for (const t of bare(sentence, [...commands, ...agents])) bad.push(`${file}: ${t}`);
      }
    }
    check("4 no command, agent or skill tells the Skill or Agent tool to use an unqualified name", bad.length === 0, bad.join(" | "));
    // In the Bug Flow's own sections, a sentence that invokes or chains to a command never names it bare —
    // a command is continued only through next_command.skill.
    const bugBad: string[] = [];
    for (const [file, text] of Object.entries(bugSections())) {
      for (const sentence of sentences(text)) {
        if (/\b(invok|chain)\w*/i.test(sentence)) for (const t of bare(sentence, commands)) bugBad.push(`${file}: ${t} in "${sentence.trim().slice(0, 90)}"`);
      }
    }
    check("4 the Bug Flow's sections never invoke a command or agent by an unqualified name", bugBad.length === 0, bugBad.join(" | "));
    const sources = readdirSync(HERE).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "next-command.ts");
    const literal = sources.filter((f) => /\bskill:\s*[`"']/.test(read(`scripts/${f}`)) || /subagent_type:\s*[`"']/.test(read(`scripts/${f}`)));
    check("4 every next command and subagent type is built by next-command.ts — no hand-written skill strings", literal.length === 0, literal.join(", "));
    check("4 the plugin name appears in no helper as a literal", sources.filter((f) => read(`scripts/${f}`).includes(`"${PLUGIN}:`) || read(`scripts/${f}`).includes(`\`${PLUGIN}:`)).length === 0);
  }

  /* ── 5–6. the continue protocol, in every bug hand-off ───────────────── */
  const sections = bugSections();
  {
    for (const [file, text] of Object.entries(sections)) {
      // 0.9.7 R1 (owner-approved): inside authorised bug work the next step runs without asking (§ Autonomous Bug Flow).
      check(`5 ${file}: inside authorised bug work, chaining runs without asking`, /§ Autonomous Bug Flow/.test(text) && /(without asking|at once)/i.test(text), file);
      check(`2/3 ${file}: chaining invokes the Skill tool with next_command.skill and next_command.args, verbatim`, /Skill tool with `skill` set to `next_command\.skill` and `args` set to `next_command\.args`, verbatim/.test(text));
      check(`6 ${file}: the fallback is next_command.display, and nothing is guessed`, /show `next_command\.display`/.test(text) && /never (guess|improvise)/i.test(text));
      check(`5 ${file}: the next command re-runs its own preconditions; chaining never replaces an approval`, /re-runs every one of its own (gates|preconditions)/i.test(text) && /never (skips|replaces) (a|an) (human )?approval/i.test(text));
    }
    const ab = sections["commands/analyze-bug.md"];
    // P0.3 changed this on purpose: the offer after plan approval is now the fix cycle's one
    // implementation approval, "Implement Fix Cycle <n>?" (pinned by edit-approval.test.ts).
    // 0.9.7 R1: the plan and its cycle are one decision (one native confirmation); continuing follows only its success.
    check("5 /analyze-bug continues only after the decision succeeds", /Only after `CYCLE_APPROVED`/.test(ab) && ab.indexOf("--plan-fingerprint") < ab.indexOf("## 10. Continue without asking"));
    check("the decision is short: at most 12 lines, the cycle and its scope, ending with the delivery", /Present the decision in at most 12 lines/.test(ab) && /the planned scope \(files\) and non-goals/.test(ab) && /Delivery when ready: one commit, push of `<branch>`, draft PR to `<base>`/.test(ab));
  }

  /* ── 7–10. subagent execution and the output policy ───────────────────── */
  {
    const bug = sections["commands/implement-task.md"];
    check("7 bug implementation runs as a subagent through the Agent tool, with delegate.subagent_type", /Agent tool/.test(bug) && /`delegate\.subagent_type`/.test(bug) && /never (implement|write code) in (this|the main) conversation/i.test(bug));
    check("8 no bug implementation agent exists", !readdirSync(join(REPO_ROOT, "agents")).some((f) => /(^|-)bug(-|\.|$)/.test(f)));
    check("7 the subagent returns the §10 structured completion report", /returns? (only )?the structured completion report/i.test(bug));
    check("9 the output policy names what may be shown during execution", /### Output policy \(bug work\)/.test(bug) && ["✓ Preconditions passed", "▸ Implementing", "▸ Running developer tests", "✓ Tests passed"].every((l) => bug.includes(l)));
    check("9 the output policy forbids narration, helper output and code", /Do not narrate/.test(bug) && /file reads/.test(bug) && /helper (JSON|output)/i.test(bug) && /never paste code unless the developer asks/i.test(bug) && /reasoning/i.test(bug));
    check("10 the concise final report remains", ["tasks completed", "files changed", "automated tests run", "passed or failed", "developer debt and blockers", "next action"].every((x) => bug.toLowerCase().includes(x)));
    check("permission prompts are distinguished from narration — the hook is not this command's output", /require-approval-before-code/.test(bug) && /permission (prompt|dialog)s?/i.test(bug) && /(not this command'?s output|not output of this command|Claude Code shows them)/i.test(bug));
    const ab = sections["commands/analyze-bug.md"];
    check("11 /analyze-bug runs the root-cause and planning work in the planning subagent", /Agent tool/.test(ab) && /`planner\.subagent_type`/.test(ab) && /never (analy[sz]e|plan) in (this|the main) conversation/i.test(ab));
    check("11 /analyze-bug's main conversation shows progress and the finished plan summary", /### Output policy/.test(ab) && /plan summary/i.test(ab));
  }

  /* ── 12–15. gates and feature behaviour unchanged ─────────────────────── */
  {
    const ab = read("commands/analyze-bug.md");
    // 0.9.7 R1: both human decisions remain — each one native confirmation of a content-bound decision call.
    check("12 the human plan approval remains (one native confirmation)", /scripts\/edit-approval\.ts" approve bug:<bug_key> [^\n]*--plan-fingerprint "<approval_fingerprint>"/.test(ab) && /That confirmation is the authorisation/.test(ab) && /Never write `status` or any `approved_\*` field yourself/.test(ab));
    const qa = read("commands/create-dev-qa-notes.md");
    check("12 the QA handoff approval remains (the ready decision)", qa.includes('scripts/qa-handoff-gate.ts" approve bug:<bug_key>') && /the developer's Yes is the ready decision/i.test(qa));
    check("13 no command commits before the ready decision", /never creates a git commit/i.test(read("commands/implement-task.md")) && /never creates a git commit/i.test(read("commands/review-code.md")) && qa.indexOf("git commit -m") > qa.indexOf("the developer's Yes is the ready decision"));
    const HOOKS: Record<string, string> = {
      "hooks/require-approval-before-code.json": "37f5f2e5dbe97ccac0f432a7b3eacc6f8595b0d2a60ade3674df0f6ec69db043",
      // hooks/require-approval-before-code.sh: P0.3 changed it on purpose (one approval per Bug Fix Cycle); pinned by edit-approval.test.ts and hooks.test.ts.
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
    };
    for (const [f, h] of Object.entries(HOOKS)) check(`14 ${f} is byte-identical`, sha(readFileSync(join(REPO_ROOT, f))) === h);
    const FEATURE: Record<string, string> = {
      "agents/feature-implementer.md": "052fec8ac10f83b1b78a94eca52a0260be977fcd4c92c629db91fd66d7b49991",
      "agents/feature-architect.md": "c715811b78c1804368766551cf42f46beec568d78a91397a4ea5f57d96bca582",
      // 0.8.0 Feature Flow continuity: the feature planning commands end with the Continue step (feature-flow.test.ts pins it) — re-pinned on purpose.
      // Re-pinned for 0.9.6 DEV-16 B2 (2026-12-09): the feature planning commands ask for approval in the chat and record it through the helper, on purpose; planning-approval.test.ts (D3/D4) pins the new steps.
      // Re-pinned for 0.9.6 DEV-41 B2q (2026-12-13), owner-authorised: the three feature planning commands record open questions, read their stage's answers (analyze-feature 6a, dev-design-start 1/2c/5, dev-feature-start 1/3a) and handle questions-blocking, pointing to docs/command-handoff.md § Feature open questions; no Bug Flow step changed. feature-questions.test.ts (K1–K12) pins the new steps.
      // Re-pinned for 0.9.7 R2 (2026-12-19), owner-approved Feature Flow: first-time drafts are approved together as one planning decision (a native confirmation, no typed name), and the next planning step runs without asking; no Bug Flow step changed. feature-flow.test.ts (R2 set, § 7) pins the new steps.
      // Re-pinned for 0.9.7 R3 (2026-12-19), owner-authorised: multi-platform features (the lead platform plus `## Platforms in scope`, one architect run per lane, sensitive files, the Security-sensitive marker) and consolidated questions; no Bug Flow step changed. feature-review.test.ts and the R3 prose checks pin them.
      // Re-pinned for 0.9.7 R4 (2026-12-20), owner-authorised final validation: the Feature Flow tool discipline also forbids inline code (node -e, python -c), after a live run raised one inline-code prompt; no Bug Flow step changed.
      "commands/analyze-feature.md": "e7bd329f6e75f0ab8b207be6c6ee43a9b2d436cbc57bc69d9f79c10e538646f7",
      // Re-pinned for 0.9.7 R4 (2026-12-20), owner-authorised final validation: the Feature Flow tool discipline also forbids inline code (node -e, python -c), after a live run raised one inline-code prompt; no Bug Flow step changed.
      "commands/dev-design-start.md": "e072daeeaffd8e9c6ee5cf04222a5a5922d461c88ffb66c79cef6f03bf5f7c4d",
      // Re-pinned for 0.9.7 R4 (2026-12-20), owner-authorised final validation: the Feature Flow tool discipline also forbids inline code (node -e, python -c), after a live run raised one inline-code prompt; no Bug Flow step changed.
      // Re-pinned for 0.9.10 (2026-12-29), owner-authorised Execution Blocks: step 5 sizes tasks by cohesion and groups Execution Blocks; no Bug Flow step changed. execution-blocks.test.ts pins them.
      "commands/dev-feature-start.md": "7f058d812ca5f875ad2b2f31d107b67b378628166c5bccab8b830bfb6a669a01",
    };
    for (const [f, h] of Object.entries(FEATURE)) check(`15 ${f} is unchanged`, sha(withoutPreflight(readFileSync(join(REPO_ROOT, f)))) === h);
    const it = read("commands/implement-task.md");
    const featurePart = it.slice(it.indexOf("\n## 2. "));
    // 0.8.0: the feature path chains too — only through feature-flow.ts, in its own "Next step (feature work)" paragraph.
    const featureNext = /\n\*\*Next step \(feature work\)\.\*\*[\s\S]*?\n(?=\n## |\n\*\*[A-Z])/.exec(featurePart)?.[0] ?? "";
    check("15 /implement-task's feature sections carry no bug output policy or chaining", featureNext !== "" && /feature-flow\.ts" status/.test(featureNext) && !/next_command|Output policy/.test(featurePart.replace(featureNext, "")));
    check("the suite is registered", read("scripts/check.ts").includes('"bug-flow-ux"'));
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nall bug-flow-ux checks passed" : `\n${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
