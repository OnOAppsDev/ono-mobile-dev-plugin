/**
 * bug-decision-calls.test.ts
 *
 * DEV-44 (0.9.6): every Bug Flow decision-helper call in a command, skill or agent is one simple,
 * directly readable command — `node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/<helper>.ts" <verb> …`
 * — never built through a shell variable, wrapper, `eval` or substitution, so the Platform Guardian can
 * show the developer exactly which decision, by whom, on what (docs/command-handoff.md § Bug Flow
 * decision calls). This pins the wording, not the model's behaviour; the Guardian's fail-safe prompt
 * stays the enforcement.
 *
 *   node --no-warnings scripts/bug-decision-calls.test.ts
 */

import { implementTaskText } from "./implement-task-text.ts";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, dirname, relative } from "path";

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
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
// 0.9.10 (D10): /implement-task as a bug run reads it — §1a inlined from docs/implement-task/bug-work.md.
const read = (rel: string): string => (rel === "commands/implement-task.md" ? implementTaskText() : readFileSync(join(REPO_ROOT, rel), "utf-8"));

/** The Bug Flow's human-decision helpers and the verb that records the decision. */
const DECISIONS: Array<[string, string]> = [
  ["work-approval", "approve"],
  ["edit-approval", "approve"],
  ["edit-approval", "expand"],
  ["bug-transition", "apply"],
  ["bug-verification", "record"],
  ["qa-handoff-gate", "approve"],
];
export const RULE = "**Decision calls** (`docs/command-handoff.md` § *Bug Flow decision calls*): run each decision call below exactly as written, as its own Bash command — the script named by `${CLAUDE_PLUGIN_ROOT}` (or the absolute path it stands for), never through a shell variable, wrapper, script, `eval` or substitution, and never joined to another decision.";

/** The canonical form: an optional `cd "<dir>" &&`, then the helper by ${CLAUDE_PLUGIN_ROOT}, its verb, and arguments with no `$`, backtick, `;`, `&&`, `||` or `eval`. */
export function canonicalCall(line: string, helper: string, verb: string): boolean {
  const m = new RegExp(String.raw`^(?:cd "[^"$\x60]+" && )?node --no-warnings "\$\{CLAUDE_PLUGIN_ROOT\}/scripts/${helper}\.ts" ${verb}(?: +(.*))?$`).exec(line.trim());
  if (!m) return false;
  const args = m[1] ?? "";
  return !/[$\x60;]|&&|\|\||\beval\b|\b(?:ba)?sh -c\b/.test(args);
}
/** A plugin script reached through a shell variable other than ${CLAUDE_PLUGIN_ROOT} — the field case (finding A). */
const VAR_PATH = /"\$(?!\{CLAUDE_PLUGIN_ROOT\}|CLAUDE_PLUGIN_ROOT\b)\{?[A-Za-z_][A-Za-z0-9_]*\}?\/[^"]*\.ts"/;
const VAR_ASSIGN = /\b[A-Za-z_][A-Za-z0-9_]*=["']?\$\{?CLAUDE_PLUGIN_ROOT\}?/;

function main(): void {
// The pattern itself, on the field case and its variants (never vacuous).
{
  const ok = 'node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/work-approval.ts" approve "<absolute plan path>" --by "<approver>" --fingerprint "<approval_fingerprint>"';
  check("pattern: the commands' own form is canonical", canonicalCall(ok, "work-approval", "approve") && canonicalCall(`cd "<TARGET_ROOT>" && ${ok}`, "work-approval", "approve"));
  const field = 'P=".../0.9.5/scripts"; node --no-warnings "$P/work-approval.ts" approve "<plan>" --by "dana" --fingerprint "sha256:x"';
  const bad = [
    field,
    'node --no-warnings "$P/work-approval.ts" approve "<plan>" --by "dana"',
    'node --no-warnings "${SCRIPTS}/work-approval.ts" approve "<plan>" --by "dana"',
    'eval node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/work-approval.ts" approve "<plan>"',
    'bash -c \'node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/work-approval.ts" approve "<plan>"\'',
    'node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/work-approval.ts" approve "$(cat plan)" --by "dana"',
    'node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/work-approval.ts" approve "<plan>" --by "dana"; node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/edit-approval.ts" approve bug:B1',
    'node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/work-approval.ts" approve "<plan>" --by "$NAME"',
  ];
  check("pattern: the field case (finding A) and every indirection are rejected", bad.every((b) => !canonicalCall(b, "work-approval", "approve")), bad.filter((b) => canonicalCall(b, "work-approval", "approve")).join(" | "));
  check("pattern: the field case's variable path is detected", VAR_PATH.test(field) && VAR_ASSIGN.test('P="${CLAUDE_PLUGIN_ROOT}/scripts"') && !VAR_PATH.test(ok));
}

// 0.9.10 (D10): docs/implement-task/ holds instructions a command loads at run time (the bug-work part of /implement-task), so it is scanned like a command.
const corpus = ["commands", "skills", "agents", "docs/implement-task"].flatMap((d) => walk(join(REPO_ROOT, d))).filter((f) => f.endsWith(".md"));
const found = new Map<string, number>();
const offenders: string[] = [];
const varOffenders: string[] = [];
const files = new Set<string>();
for (const f of corpus) {
  const rel = relative(REPO_ROOT, f).split("\\").join("/");
  readFileSync(f, "utf-8").split(/\r?\n/).forEach((line, i) => {
    if (VAR_PATH.test(line) || VAR_ASSIGN.test(line)) varOffenders.push(`${rel}:${i + 1}`);
    if (!/\bnode\b/.test(line)) return;
    for (const [helper, verb] of DECISIONS) {
      if (!new RegExp(String.raw`${helper}\.ts"? +${verb}\b`).test(line)) continue;
      found.set(`${helper} ${verb}`, (found.get(`${helper} ${verb}`) ?? 0) + 1);
      files.add(rel);
      if (!canonicalCall(line, helper, verb)) offenders.push(`${rel}:${i + 1}`);
    }
  });
}
// 0.9.7 R1: the Bug Work Plan's approval is made inside the one decision call `edit-approval.ts approve … --plan-fingerprint`
// (it approves through work-approval's approveWorkPackage), so no bug command calls `work-approval.ts approve` itself any more.
check("E1 every Bug Flow decision helper has its call in a command (the test is not vacuous)", DECISIONS.every(([h, v]) => (h === "work-approval" && v === "approve") || (found.get(`${h} ${v}`) ?? 0) >= 1), JSON.stringify([...found]));
check("E1 R1 the plan's approval is the combined decision call in /analyze-bug", /scripts\/edit-approval\.ts" approve bug:<bug_key> [^\n]*--plan-fingerprint "<approval_fingerprint>"/.test(readFileSync(join(REPO_ROOT, "commands", "analyze-bug.md"), "utf-8")));
check("E1 every decision-helper call in commands, skills and agents is one canonical command", offenders.length === 0, offenders.join(", "));
check("E2 no command, skill or agent reaches a plugin script through a shell variable or assigns ${CLAUDE_PLUGIN_ROOT} to one", varOffenders.length === 0, varOffenders.join(", "));
for (const rel of [...files].sort()) check(`E3 ${rel}: carries the decision-call rule, verbatim`, read(rel).includes(RULE));
check("E3 the commands with decision calls are the ones covered (0.9.10: /verify-block records through the same helper)", JSON.stringify([...files].sort()) === JSON.stringify(["commands/analyze-bug.md", "commands/create-dev-qa-notes.md", "commands/verify-block.md", "commands/verify-fix-cycle.md", "docs/implement-task/bug-work.md"]), JSON.stringify([...files]));
const doc = read("docs/command-handoff.md");
const sec = doc.slice(doc.indexOf("## Bug Flow decision calls"), doc.indexOf("## Feature open questions"));
check("E4 command-handoff defines the rule once: the helpers, one simple command, no indirection, Guardian not taught more shell", sec.length > 400 && DECISIONS.every(([h]) => sec.includes(`${h}.ts`)) && /one simple command/.test(sec) && /shell variable/.test(sec) && /isn't taught more shell/.test(sec));

if (failures > 0) {
  console.log(`\n${failures} bug-decision-calls check(s) FAILED`);
  process.exit(1);
}
console.log("\nall bug-decision-calls checks passed");
}

// Run only as a suite: qa-handoff-gate.test.ts imports RULE from here.
const invokedDirectly = process.argv[1] !== undefined && /bug-decision-calls\.test\.ts$/.test(process.argv[1]);
if (invokedDirectly) main();
