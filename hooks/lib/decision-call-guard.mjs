// decision-call-guard.mjs — the PreToolUse(Bash) decision for the plugin's own helpers (0.9.7 R1).
//
// One native Claude Code confirmation per material decision: a decision helper call (a plan
// approval, a fix-cycle approval, a scope expansion, a lifecycle decision, a verification record,
// a QA handoff, a lock recovery, a feature question decision) is ASKED, with what it decides in
// the prompt. The model can't answer that prompt; the developer's Yes is the authorisation, and
// the helper itself still binds the record to the exact content (its --fingerprint / --expect and
// its own staleness rules). Nobody types a name: --by is filled from the repository's git identity
// by the command, and is a label, never the proof.
//
// A decision helper runs only as one simple command:
//   [cd "<dir>" &&] node --no-warnings "<plugin root>/scripts/<helper>.ts" <verb> <args…>
// Any other text that names a decision helper (a variable, a wrapper, eval, bash -c, a pipe, a
// copy, an import, a second command) is DENIED, so the confirmation can't be routed around.
// Inline code (node -e / --eval / -p / stdin, tsx/bun/deno eval) is ASKED: it could do anything.
// A routine helper call in the simple form (status, verify, scope, task state…) is ALLOWED, so the
// plugin's own chatter raises no prompt (RT-1). Everything else gets no decision: Claude Code's
// normal permission flow, unchanged.
//
//   node decision-call-guard.mjs hook <plugin root>   PreToolUse payload on stdin; prints one
//                                                     hook decision object, or {} for none.
// Plain ES module, no dependency, so it runs on any Node.js that starts.

export const DECISION_VERBS = {
  "work-approval": ["approve"],
  "edit-approval": ["approve", "expand"],
  "bug-transition": ["apply"],
  "bug-verification": ["record"],
  "qa-handoff-gate": ["approve"],
  "lifecycle-lock": ["recover"],
  "feature-questions": ["answer", "accept", "withdraw", "reopen", "clear-mandatory", "import"],
};
const NAMES = Object.keys(DECISION_VERBS);
const MENTION = new RegExp(`(${NAMES.join("|")})`);
// A mention that could run or copy a decision helper: any decision verb, an interpreter or exec
// word, or a copy / link / redirect. Reading (grep, cat, git log, ls) names it harmlessly.
const DECISION_WORD = new RegExp(`(^|[^A-Za-z0-9_-])(${[...new Set(Object.values(DECISION_VERBS).flat())].join("|")})([^A-Za-z0-9_-]|$)`);
const RUNS = /(^|[^A-Za-z0-9_-])(node|nodejs|tsx|ts-node|bun|deno|npx|sh|bash|zsh|dash|eval|source|exec|xargs|env|python3?|perl|ruby|cp|mv|ln|rsync|ditto|install|tee|dd)([^A-Za-z0-9_-]|$)|>|\.\s/;
const INLINE = /(^|[\s;&|(`])(node|nodejs|tsx|ts-node|bun|deno)(\s+[^\s;&|]*)*\s+(-e|--eval|-p|--print|--input-type\b|eval\b|-)(\s|=|$)|\|\s*(node|nodejs|tsx|bun|deno|sh|bash|zsh|dash)(\s|$)|(^|[\s;&|(])(eval|source)\s|(^|[\s;&|(])(sh|bash|zsh|dash)\s+-c\b|base64\s+(-d|--decode|-D)/;
const WHAT = {
  "work-approval approve": "Approve the plan",
  "edit-approval approve": "Approve the fix cycle (code edits inside its scope)",
  "edit-approval expand": "Add one file to the approved scope",
  "bug-transition apply": "Apply a bug lifecycle decision",
  "bug-verification record": "Record the fix cycle's verification results",
  "qa-handoff-gate approve": "Hand the bug fix to QA (ready for PR)",
  "lifecycle-lock recover": "Recover a stuck lifecycle lock",
  "feature-questions answer": "Record the answer(s) to the feature's open questions",
};

/**
 * A path in one comparable form: forward slashes, and on Windows the drive as `C:/` (0.9.7 R4: Git
 * Bash writes `/c/Users/…`, and a drive letter's case is not significant).
 */
const slash = (x) => x.replace(/\\/g, "/").replace(/^\/([A-Za-z])\//, "$1:/").replace(/^([a-z]):\//, (_, d) => `${d.toUpperCase()}:/`);

/** Shell words of a command, or null when it holds anything but plain words, quotes and one `&&`. */
export function words(cmd, tolerant = false) {
  // tolerant (routine calls only): also `;` and plain parameter expansions ($NAME, ${NAME}, $?).
  const EXP = /^\$(\?|[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\})/;
  const out = [];
  let cur = null, i = 0;
  const push = () => { if (cur !== null) out.push(cur); cur = null; };
  while (i < cmd.length) {
    const c = cmd[i];
    if (c === " " || c === "\t") { push(); i++; continue; }
    if (c === "&" && cmd[i + 1] === "&") { push(); out.push({ op: "&&" }); i += 2; continue; }
    if (c === "'") {
      const j = cmd.indexOf("'", i + 1);
      if (j < 0) return null;
      cur = (cur ?? "") + cmd.slice(i + 1, j); i = j + 1; continue;
    }
    if (c === '"') {
      let j = i + 1, s = "";
      for (; j < cmd.length && cmd[j] !== '"'; j++) {
        if (cmd[j] === "`") return null;
        // bash keeps a backslash literal inside double quotes unless it escapes $ ` " \\ or a newline
        // (Windows paths); an escaping backslash is refused.
        if (cmd[j] === "\\") { if ('$`"\\\n'.includes(cmd[j + 1] ?? "")) return null; s += "\\"; continue; }
        if (cmd[j] === "$") {
          if (cmd.startsWith("${CLAUDE_PLUGIN_ROOT}", j)) { s += "${CLAUDE_PLUGIN_ROOT}"; j += 20; continue; }
          const m = tolerant ? EXP.exec(cmd.slice(j)) : null;
          if (m) { s += m[0]; j += m[0].length - 1; continue; }
          return null;
        }
        s += cmd[j];
      }
      if (j >= cmd.length) return null;
      cur = (cur ?? "") + s; i = j + 1; continue;
    }
    if (tolerant && c === ";") { push(); out.push({ op: ";" }); i++; continue; }
    if (tolerant && c === "$") { const m = EXP.exec(cmd.slice(i)); if (m) { cur = (cur ?? "") + m[0]; i += m[0].length; continue; } }
    if (/[;|&<>()`$\\\n\r{}*?\[\]~!#]/.test(c)) return null;
    cur = (cur ?? "") + c; i++;
  }
  push();
  return out;
}

/** The plugin helper a simple command runs: { script, verb, args, cwd } or null. */
export function simpleCall(cmd, root) {
  const w = words(cmd.trim());
  if (!w || !w.length) return null;
  let k = 0, cwd = null;
  if (w[0] === "cd" && typeof w[1] === "string" && w[2]?.op === "&&") { cwd = w[1]; k = 3; }
  const rest = w.slice(k);
  if (rest.some((x) => typeof x !== "string")) return null;
  if (rest[0] !== "node" || rest[1] !== "--no-warnings" || rest.length < 4) return null;
  const scriptPath = slash(rest[2]);
  const roots = [`${slash(root)}/scripts/`, "${CLAUDE_PLUGIN_ROOT}/scripts/"];
  const base = roots.find((r) => scriptPath.startsWith(r));
  if (!base) return null;
  const file = scriptPath.slice(base.length);
  if (!/^[a-z0-9-]+\.ts$/.test(file)) return null;
  const verb = rest[3];
  if (!/^[a-z][a-z-]*$/.test(verb)) return null;
  return { script: file.slice(0, -3), verb, args: rest.slice(4), cwd };
}

/**
 * A routine helper call in a looser form a model writes on its own: `node` with or without
 * --no-warnings, a .ts or .mjs plugin script, no subcommand (e.g. node-preflight.mjs), leading literal
 * assignments (`R=/path;`), parameter expansions in the ARGUMENTS only, and a trailing `; echo …`.
 * The script path is always literal and this plugin's own. Never used for a decision call.
 */
/** Read-only output filters a model appends to a routine call: 2>/dev/null, 2>&1, | head/tail -N, | grep [-EinvcF] <pattern>. */
const FILTERS = /(\s+2>\/dev\/null|\s+2>&1|\s*\|\s*(head|tail)(\s+-n)?\s+-?\d+|\s*\|\s*grep(\s+-[EinvcFwo]+)*\s+('[^'\n]*'|"[^"$`\\\n]*"|[A-Za-z0-9_.:-]+))+\s*$/;

export function routineCall(cmd, root) {
  const bare = cmd.trim().replace(FILTERS, "");
  let w = words(bare, true);
  if (!w || !w.length) return null;
  while (typeof w[0] === "string" && /^[A-Za-z_][A-Za-z0-9_]*=[^$]*$/.test(w[0]) && w[1]?.op === ";") w = w.slice(2);
  const semi = w.findIndex((x) => x?.op === ";");
  if (semi >= 0) {
    const tail = w.slice(semi + 1);
    if (tail[0] !== "echo" || tail.some((x) => typeof x !== "string")) return null;
    w = w.slice(0, semi);
  }
  let k = 0, cwd = null;
  if (w[0] === "cd" && typeof w[1] === "string" && w[2]?.op === "&&") { cwd = w[1]; k = 3; }
  const rest = w.slice(k);
  if (rest.some((x) => typeof x !== "string") || rest[0] !== "node") return null;
  const at = rest[1] === "--no-warnings" ? 2 : 1;
  const scriptPath = slash(rest[at] ?? "");
  if (scriptPath.replace("${CLAUDE_PLUGIN_ROOT}", "").includes("$")) return null;
  const base = [`${slash(root)}/scripts/`, "${CLAUDE_PLUGIN_ROOT}/scripts/"].find((r) => scriptPath.startsWith(r));
  if (!base) return null;
  const file = scriptPath.slice(base.length);
  const m = /^([a-z0-9-]+)\.(ts|mjs)$/.exec(file);
  if (!m) return null;
  const next = rest[at + 1];
  const verb = next !== undefined && /^[a-z][a-z-]*$/.test(next) ? next : "";
  const args = rest.slice(at + (verb ? 2 : 1));
  const decisions = DECISION_VERBS[m[1]];
  if (decisions && (verb === "" || decisions.includes(verb) || args.some((a) => decisions.includes(a)))) return null;
  return { script: m[1], verb, args, cwd };
}

function flagsOf(args) {
  const f = {}; const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) { (f[a.slice(2, eq)] ??= []).push(a.slice(eq + 1)); continue; }
      const v = args[i + 1];
      if (v !== undefined && !v.startsWith("--")) { (f[a.slice(2)] ??= []).push(v); i++; } else (f[a.slice(2)] ??= []).push("");
    } else pos.push(a);
  }
  return { f, pos };
}

/**
 * 0.9.7 R3-F1: a batch of question answers (feature-questions answer --items <file>). The developer
 * sees every answer it records: the file is read here, and its sha256 must equal --expect — the helper
 * refuses any other bytes, so what is shown is what is applied. Unreadable, invalid, too long or a
 * hash mismatch → deny (fail closed).
 */
export function answersBatch(call, cwd) {
  try {
    const { readFileSync } = process.getBuiltinModule("fs");
    const { resolve } = process.getBuiltinModule("path");
    const { createHash } = process.getBuiltinModule("crypto");
    const { f } = flagsOf(call.args);
    const rel = f.items[f.items.length - 1];
    const buf = readFileSync(resolve(call.cwd ?? cwd ?? process.cwd(), rel));
    const sha = `sha256:${createHash("sha256").update(buf).digest("hex")}`;
    const expect = f.expect ? f.expect[f.expect.length - 1] : "";
    if (expect !== sha) return { ok: false, why: `The answers file ${rel} is not the one named by --expect (its sha256 is ${sha})` };
    const items = JSON.parse(buf.toString("utf-8"));
    if (!Array.isArray(items) || items.length === 0 || items.length > 30) return { ok: false, why: `The answers file ${rel} must hold 1–30 answers` };
    const flat = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
    const lines = items.map((x) => `- ${flat(x?.id)} (changes: ${flat(Array.isArray(x?.impact) ? x.impact.join(",") : x?.impact) || "?"}): ${flat(x?.answer)}`);
    return { ok: true, lines: [`${items.length} answer(s), each bound to its question as shown:`, ...lines] };
  } catch {
    return { ok: false, why: "The answers file could not be read as JSON" };
  }
}

function summary(call, extra = []) {
  const { f, pos } = flagsOf(call.args);
  const one = (k) => (f[k] ? f[k][f[k].length - 1] : "");
  const lines = [];
  const both = call.script === "edit-approval" && call.verb === "approve" && f["plan-fingerprint"];
  const planning = call.script === "work-approval" && call.verb === "approve" && one("kind") === "feature-planning";
  // 0.9.7 R4: the feature's ready decision names what it authorises (R3 delivery), as the bug's does.
  const featureReady = call.script === "work-approval" && call.verb === "approve" && one("kind") === "feature-qa-handoff";
  const what = both
    ? "Approve the plan and its fix cycle: code edits inside the plan's scope, then tests, review, and at ready one commit, a push and a draft PR"
    : featureReady
      ? "Hand the feature to QA (ready for PR): then one commit, a push of the feature branch and a draft PR"
      : planning
      ? "Approve the feature's planning as one decision (Feature Analysis, Detailed Design, Dev Plan and Task Breakdown): implementing every task, with code edits inside each task's files, then tests and review"
      : WHAT[`${call.script} ${call.verb}`] ?? `Record a decision (${call.script} ${call.verb})`;
  const kind = planning || featureReady ? "" : one("kind");
  lines.push(`ONO DECISION — ${what}${kind ? ` (${kind})` : ""}${pos[0] ? ` for ${pos[0]}` : ""}`);
  const fp = one("plan-fingerprint") || one("fingerprint") || one("expect");
  if (fp) lines.push(`Bound to exactly the content shown to you (${fp.slice(0, 19)}…): if it changes, nothing is recorded.`);
  for (const [k, label] of [["file", "file"], ["task", "task"], ["reason", "reason"], ["id", "question"], ["ack-major", "Major findings accepted"]]) {
    if (f[k]) lines.push(`${label}: ${f[k].join(", ")}`);
  }
  if (call.script === "feature-questions" && call.verb === "answer" && f.answer) lines.push(`answer: ${one("answer")}`);
  lines.push(...extra);
  lines.push(`Recorded as: ${one("by") || "(no name given)"} — a label for the record; your Yes is the approval.`);
  lines.push("Yes = approve exactly this. No = nothing is recorded and the work stops here.");
  return lines.join("\n");
}

/* ---- delivery under advance authorisation (commit, push, draft PR) ---------------------------- */

const PROTECTED = new Set(["main", "master"]);
const SAFE_PATH = /^[A-Za-z0-9_./@+,=:-][A-Za-z0-9_./@+,=: -]*$/;

/** The delivery step a command is, in its one allowed form, or null. */
export function deliveryForm(cmd) {
  const w = words(cmd.trim());
  if (!w || !w.length) return null;
  let k = 0, cwd = null;
  if (w[0] === "cd" && typeof w[1] === "string" && w[2]?.op === "&&") { cwd = w[1]; k = 3; }
  const r = w.slice(k);
  if (r.some((x) => typeof x !== "string")) return null;
  if (r[0] === "git" && r[1] === "add" && r[2] === "--" && r.length > 3 && r.slice(3).every((p) => SAFE_PATH.test(p) && p !== "." && !p.startsWith("-") && !p.split("/").includes(".."))) return { step: "add", cwd, paths: r.slice(3) };
  if (r[0] === "git" && r[1] === "commit" && r[2] === "-m" && r.length === 4 && r[3].trim() !== "") return { step: "commit", cwd };
  if (r[0] === "git" && r[1] === "push" && ((r[2] === "-u" && r[3] === "origin" && r.length === 5) || (r[2] === "origin" && r.length === 4))) {
    const branch = r[r.length - 1];
    if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.includes(":") || PROTECTED.has(branch)) return null;
    return { step: "push", cwd, branch };
  }
  if (r[0] === "gh" && r[1] === "pr" && r[2] === "create") {
    const rest = r.slice(3);
    if (!rest.includes("--draft")) return null;
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (a === "--draft") continue;
      if (["--base", "--title", "--body-file", "--head"].includes(a) && rest[i + 1] !== undefined) { i++; continue; }
      return null;
    }
    return { step: "draft-pr", cwd };
  }
  return null;
}

/**
 * Is the ready decision current for the work on this branch? The bug whose cycle approval is bound
 * to the current branch; its QA handoff `ready-for-qa` and current (qa-handoff-gate.ts check →
 * `done`); for the push and the draft PR also `ready_for_pr` (pr-readiness.ts). Any doubt → false.
 */
export function readyState(dir, root, needReadiness) {
  try {
    const { execFileSync } = process.getBuiltinModule("child_process");
    const { readdirSync, readFileSync } = process.getBuiltinModule("fs");
    const { join } = process.getBuiltinModule("path");
    const git = (...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const top = git("rev-parse", "--show-toplevel");
    const branch = git("branch", "--show-current");
    if (!branch || PROTECTED.has(branch)) return { ok: false, why: "not on a fix branch" };
    const store = join(top, "docs", "tasks", "bugs");
    let entries = [];
    try { entries = readdirSync(store); } catch { entries = []; }
    const keys = entries.filter((f) => f.endsWith(".cycle-approval.json")).map((f) => {
      try { const r = JSON.parse(readFileSync(join(store, f), "utf-8")); return r.branch === branch ? r.bug_key : null; } catch { return null; }
    }).filter(Boolean);
    const helper = (script, args) => JSON.parse(execFileSync(process.execPath, ["--no-warnings", join(root, "scripts", script), ...args], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 45000 }));
    if (keys.length === 0) {
      // 0.9.7 R3 (REQ-097-DEL): feature work — the one feature whose run began on this branch, after its ready decision.
      const tasks = join(top, "docs", "tasks");
      let names = [];
      try { names = readdirSync(tasks).filter((f) => f.endsWith("-task-state.json")); } catch { names = []; }
      const features = names.filter((f) => {
        try { return Object.values(JSON.parse(readFileSync(join(tasks, f), "utf-8"))?.tasks ?? {}).some((t) => t?.execution?.baseline?.branch === branch); } catch { return false; }
      }).map((f) => f.slice(0, -"-task-state.json".length));
      if (features.length !== 1) return { ok: false, why: "no single bug or feature is authorised on this branch" };
      const work = `feature:${features[0]}`;
      if (helper("feature-qa-handoff.ts", ["check", "--root", top, "--feature", features[0]]).next !== "done") return { ok: false, why: "the ready decision (the feature QA handoff) is not recorded and current" };
      if (needReadiness && helper("pr-readiness.ts", ["check", "--root", top, "--contract", "1", "--work", work]).ready_for_pr !== true) return { ok: false, why: "pr-readiness is not ready_for_pr" };
      return { ok: true, work, branch };
    }
    if (keys.length !== 1) return { ok: false, why: "no single bug is authorised on this branch" };
    const work = `bug:${keys[0]}`;
    if (helper("qa-handoff-gate.ts", ["check", work, "--root", top]).next !== "done") return { ok: false, why: "the ready decision (QA handoff) is not recorded and current" };
    if (needReadiness && helper("pr-readiness.ts", ["check", "--root", top, "--contract", "1", "--work", work]).ready_for_pr !== true) return { ok: false, why: "pr-readiness is not ready_for_pr" };
    return { ok: true, work, branch };
  } catch {
    return { ok: false, why: "the ready state could not be read" };
  }
}

const NO_PROMPT_MODES = new Set(["bypassPermissions", "dontAsk"]);
const APPROVER = /^[A-Za-z0-9][A-Za-z0-9 ._@+-]{0,99}$/;
const PLACEHOLDERS = new Set(["null", "none", "n/a", "na", "tbd", "todo", "true", "false", "yes", "no"]);

/** The hook decision for one Bash command: { decision, reason } or null (no decision). */
export function decide(cmd, root, ctx = {}) {
  if (typeof cmd !== "string") return null;
  const d = deliveryForm(cmd);
  if (d) {
    const dir = d.cwd ?? ctx.cwd ?? process.cwd();
    const ready = (ctx.readyState ?? readyState)(dir, root, d.step === "push" || d.step === "draft-pr");
    if (!ready.ok) return null; // not authorised now: Claude Code's normal permission flow decides
    if (d.step === "push" && d.branch !== ready.branch) return null;
    return { decision: "allow", reason: `Delivery authorised in advance for ${ready.work} (${d.step}): the developer's ready decision is recorded and current.` };
  }
  // The label a decision call records (--by): reading it is never a decision.
  if (/^git config (--get )?user\.(name|email)$/.test(cmd.trim())) return { decision: "allow", reason: "Reads the git identity recorded as the decision's label." };
  const call = simpleCall(cmd, root);
  const isDecision = (c) => DECISION_VERBS[c.script]?.includes(c.verb) && !(c.verb === "import" && !c.args.some((a) => a === "--plan" || a.startsWith("--plan=")));
  if (call && isDecision(call)) {
    // 0.9.7 R4 (R1-F6): in a mode where Claude Code shows no permission prompt, an "ask" can't reach the
    // developer — a decision is denied, never recorded without a click (as Guardian does).
    if (NO_PROMPT_MODES.has(ctx.mode)) return { decision: "deny", reason: `This is a decision only the developer makes, and permission mode ${ctx.mode} shows no confirmation prompt — nothing was recorded. Switch to the default or auto mode (Shift+Tab) and run it again.` };
    // 0.9.7 R2: a label the helper will refuse is refused here, before the developer is asked — a Yes
    // on it would record nothing. The same rule as approval-core.ts plainIdentityProblem (pinned equal).
    const by = flagsOf(call.args).f.by;
    if (by && by.length && (!APPROVER.test(by[by.length - 1]) || PLACEHOLDERS.has(by[by.length - 1].toLowerCase()))) {
      return { decision: "deny", reason: `The decision's label --by ${JSON.stringify(by[by.length - 1])} is not one the helper accepts (letters, digits, spaces, . _ @ + -; no < >). Use the git identity as "<user.name> <user.email>" separated by a space, and make the call again — nothing was asked or recorded.` };
    }
    if (call.script === "feature-questions" && call.verb === "answer" && flagsOf(call.args).f.items && !flagsOf(call.args).f.expect) {
      // Without --expect the helper writes nothing (EXPECT_REQUIRED) and returns the file's sha256: a read, no decision.
      return { decision: "allow", reason: "Reads the answers file's hash (feature-questions answer --items without --expect records nothing)." };
    }
    if (call.script === "feature-questions" && call.verb === "answer" && flagsOf(call.args).f.items) {
      const b = answersBatch(call, ctx.cwd);
      if (!b.ok) return { decision: "deny", reason: `${b.why} — nothing was asked or recorded. Write the answers file again (a JSON array of { id, expect, answer, impact }), pass --expect with its sha256, and make the call again.` };
      return { decision: "ask", reason: summary(call, b.lines) };
    }
    return { decision: "ask", reason: summary(call) };
  }
  if (call) {
    return { decision: "allow", reason: `Ono Dev Plugin routine helper (${call.script} ${call.verb}): reads or records the plugin's own state; never a human decision.` };
  }
  const loose = routineCall(cmd, root);
  if (loose) return { decision: "allow", reason: `Ono Dev Plugin routine helper (${loose.script}${loose.verb ? ` ${loose.verb}` : ""}): never a human decision.` };
  if (MENTION.test(cmd) && (DECISION_WORD.test(cmd) || RUNS.test(cmd))) {
    return { decision: "deny", reason: "A Dev Plugin decision helper may run only as one simple command — node --no-warnings \"<plugin>/scripts/<helper>.ts\" <verb> … (optionally after cd \"<dir>\" &&) — so the developer's confirmation shows exactly what is decided. Not through a variable, wrapper, eval, pipe, copy, import or a second command. Run it as that one command." };
  }
  if (INLINE.test(cmd)) {
    return { decision: "ask", reason: "Inline or decoded code (node -e, eval, sh -c, a pipe into a shell or interpreter) can't be checked by the Dev Plugin; confirm only if you expect it." };
  }
  return null;
}

async function main() {
  const [mode, root] = process.argv.slice(2);
  if (mode !== "hook" || !root) { process.stdout.write("{}\n"); return; }
  let s = "";
  for await (const d of process.stdin) s += d;
  const p = JSON.parse(s);
  if (p.tool_name !== "Bash") { process.stdout.write("{}\n"); return; }
  const d = decide(p.tool_input?.command, root.replace(/[\\/]+$/, ""), { cwd: p.cwd, mode: p.permission_mode });
  process.stdout.write(JSON.stringify(d ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: d.decision, permissionDecisionReason: d.reason } } : {}) + "\n");
}
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("decision-call-guard.mjs")) main().catch(() => process.exit(1));
