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
// 0.9.8 (P0-1, Guardian 0.9.4 review): detection is case-insensitive — on a case-insensitive disk
// `scripts/Work-Approval.ts` runs the real helper. Only the canonical spelling is ever ASKED (simpleCall);
// any other spelling of a decision helper is DENIED below. No new command becomes approvable.
const MENTION = new RegExp(`(${NAMES.join("|")})`, "i");
// A mention that could run or copy a decision helper: any decision verb, an interpreter or exec
// word, or a copy / link / redirect. Reading (grep, cat, git log, ls) names it harmlessly.
const DECISION_WORD = new RegExp(`(^|[^A-Za-z0-9_-])(${[...new Set(Object.values(DECISION_VERBS).flat())].join("|")})([^A-Za-z0-9_-]|$)`, "i");
const RUNS = /(^|[^A-Za-z0-9_-])(node|nodejs|tsx|ts-node|bun|deno|npx|sh|bash|zsh|dash|eval|source|exec|xargs|env|python3?|perl|ruby|cp|mv|ln|rsync|ditto|install|tee|dd)([^A-Za-z0-9_-]|$)|>|\.\s/i;
const INLINE = /(^|[\s;&|(`])(node|nodejs|tsx|ts-node|bun|deno)(\s+[^\s;&|]*)*\s+(-e|--eval|-p|--print|--input-type\b|eval\b|-)(\s|=|$)|\|\s*(node|nodejs|tsx|bun|deno|sh|bash|zsh|dash)(\s|$)|(^|[\s;&|(])(eval|source)\s|(^|[\s;&|(])(sh|bash|zsh|dash)\s+-c\b|base64\s+(-d|--decode|-D)/;
const WHAT = {
  "work-approval approve": "Approve the plan",
  "edit-approval approve": "Approve the fix cycle (code edits inside its scope)",
  "edit-approval expand": "Add one file to the approved scope",
  "bug-transition apply": "Apply a bug lifecycle decision",
  "bug-verification record": "Record the verification results (a bug's fix cycle, or a feature's Execution Block)",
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
export function words(cmd, tolerant = false, escapes = false) {
  // tolerant (routine calls only): also `;` and plain parameter expansions ($NAME, ${NAME}, $?).
  // escapes (0.9.9 RC-F1: delivery and push reading only, never a decision call): inside double quotes,
  // \$ \` \" \\ are the literal characters bash passes. A backslash-newline is still refused.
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
        if (cmd[j] === "\\") {
          if (escapes && '$`"\\'.includes(cmd[j + 1] ?? "")) { s += cmd[j + 1]; j++; continue; }
          if ('$`"\\\n'.includes(cmd[j + 1] ?? "")) return null;
          s += "\\"; continue;
        }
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

/** Case-insensitive disks by default (0.9.8 P0-1): the plugin root may differ only in case there. */
const CASE_INSENSITIVE = new Set(["darwin", "win32"]);
/** The root prefix `scriptPath` starts with — compared case-folded on a case-insensitive platform — or undefined. */
function rootBase(scriptPath, root, platform = process.platform) {
  const fold = CASE_INSENSITIVE.has(platform) ? (x) => x.toLowerCase() : (x) => x;
  return [`${slash(root)}/scripts/`, "${CLAUDE_PLUGIN_ROOT}/scripts/"].find((r) => fold(scriptPath).startsWith(fold(r)));
}

/** The plugin helper a simple command runs: { script, verb, args, cwd } or null. The file name and verb must be canonical. */
export function simpleCall(cmd, root, platform = process.platform) {
  const w = words(cmd.trim());
  if (!w || !w.length) return null;
  let k = 0, cwd = null;
  if (w[0] === "cd" && typeof w[1] === "string" && w[2]?.op === "&&") { cwd = w[1]; k = 3; }
  const rest = w.slice(k);
  if (rest.some((x) => typeof x !== "string")) return null;
  if (rest[0] !== "node" || rest[1] !== "--no-warnings" || rest.length < 4) return null;
  const scriptPath = slash(rest[2]);
  const base = rootBase(scriptPath, root, platform);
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

export function routineCall(cmd, root, platform = process.platform) {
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
  const base = rootBase(scriptPath, root, platform);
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

/**
 * RC clarification 0.9.9 (FR-A3/A4, D3): a bug plan becoming approved — `work-approval approve` of a bug plan,
 * or `edit-approval approve bug:<key> --plan-fingerprint` — needs the bug's evidence snapshot, which /analyze-bug
 * writes before any plan exists. Without a readable one the expected result's source is unknown, so the decision
 * is denied rather than offered: an unverified expected result never becomes an approved requirement because a
 * local record was deleted or broken. Applies to a plan never approved through the helper (no approvals/ copy);
 * a cycle approval, or a plan approved before, is still asked and says "NOT VERIFIED". The helpers check the
 * rest: the seal, legacy and unresolved bases.
 */
export function planApprovalWithoutEvidence(call, cwd) {
  try {
    const { readFileSync } = process.getBuiltinModule("fs");
    const { resolve, join } = process.getBuiltinModule("path");
    const { f, pos } = flagsOf(call.args);
    const base = call.cwd ?? cwd ?? process.cwd();
    let root = null, key = null;
    if (call.script === "edit-approval" && call.verb === "approve" && /^bug:/.test(pos[0] ?? "") && f["plan-fingerprint"]) { key = pos[0].slice(4); root = resolve(base, f.root ? f.root[f.root.length - 1] : "."); }
    const m = call.script === "work-approval" && call.verb === "approve" ? /^(.*?)[\\/]?docs[\\/]bugs[\\/]([^\\/]+)[\\/]bug-work-plan\.md$/.exec(pos[0] ?? "") : null;
    if (m) { key = m[2]; root = resolve(base, m[1] || "."); }
    if (!key) return null;
    const why = `The Bug Work Plan for ${key} can't be approved: its evidence snapshot (docs/bugs/${key}/bug-report.json) is missing or unreadable, so where its expected result comes from is unknown — nothing was asked or recorded. Read the bug's evidence again from its original source with its expected basis (/analyze-bug, persist-evidence), then ask again.`;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(key)) return null;
    const { existsSync, readdirSync } = process.getBuiltinModule("fs");
    const dir = join(root, "docs", "bugs", key);
    // Only a plan that exists and was never approved through the helper (no approved copy in approvals/): a plan
    // approved before keeps its approval history, and the helper's own refusals apply to it.
    if (!existsSync(join(dir, "bug-work-plan.md"))) return null;
    let approvedBefore = false;
    try { approvedBefore = readdirSync(join(dir, "approvals")).some((n) => /^[0-9a-f]{64}\.md$/.test(n)); } catch { approvedBefore = false; }
    if (approvedBefore) return null;
    let ev;
    try { ev = JSON.parse(readFileSync(join(dir, "bug-report.json"), "utf-8"))?.evidence; } catch { return why; }
    return ev && typeof ev === "object" ? null : why;
  } catch {
    return null;
  }
}

/**
 * 0.9.9 (FR-A5, C3): for a bug plan or fix-cycle decision, the expected result and where it comes from,
 * read from the bug's canonical evidence snapshot — display only; the helpers enforce EXPECTED_UNRESOLVED.
 */
export function expectedLines(call, cwd) {
  try {
    const { readFileSync } = process.getBuiltinModule("fs");
    const { resolve, join } = process.getBuiltinModule("path");
    const { f, pos } = flagsOf(call.args);
    const base = call.cwd ?? cwd ?? process.cwd();
    let root = null, key = null;
    if (call.script === "edit-approval" && call.verb === "approve" && /^bug:/.test(pos[0] ?? "")) { key = pos[0].slice(4); root = resolve(base, f.root ? f.root[f.root.length - 1] : "."); }
    const m = call.script === "work-approval" && call.verb === "approve" ? /^(.*?)[\\/]?docs[\\/]bugs[\\/]([^\\/]+)[\\/]bug-work-plan\.md$/.exec(pos[0] ?? "") : null;
    if (m) { key = m[2]; root = resolve(base, m[1] || "."); }
    if (!key || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(key)) return [];
    let ev;
    try { ev = JSON.parse(readFileSync(join(root, "docs", "bugs", key, "bug-report.json"), "utf-8"))?.evidence; } catch { return [`Expected: NOT VERIFIED — no evidence snapshot (docs/bugs/${key}/bug-report.json), so where the expected result comes from is unknown; approve only if you know the expected behaviour`]; }
    const flat = (v) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
    const basis = typeof ev?.expected_basis === "string" ? ev.expected_basis : "legacy";
    const src = ev?.expected_source ? ` — ${flat(ev.expected_source)}` : "";
    if (basis === "unknown" || basis === "ambiguous") return [`Expected: [unknown] (basis: ${basis}${src}) — this can't be approved until QA or the owner states it`];
    return [`Expected: ${flat(ev?.expected)} (basis: ${basis === "legacy" ? "legacy — provenance not recorded" : `${basis}${src}`})`];
  } catch {
    return [];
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

/**
 * 0.9.10 (Guardian 0.9.6 note): the commit message as a quoted heredoc — the form Claude Code writes —
 *   git commit [-m "<message>"]… -m "$(cat <<'DELIM'
 *   <body>
 *   DELIM
 *   )"
 * accepted only when its literal content and command boundaries are certain: a single-quoted delimiter
 * (nothing in the body is expanded), the body ends at its first line equal to the delimiter, only `)"`
 * follows it, and the body holds none of ' " ` \ $ (so no shell — bash 3.2's naive $(…) scanner included —
 * can leave the outer double-quoted word; # because bash 3.2 reads a comment inside $(…)) and balanced parentheses (so that scanner reads the same text).
 * Anything else is not the delivery form and keeps the normal confirmation.
 */
export function heredocCommit(cmd) {
  const s = String(cmd).replace(/\s+$/, "");
  const at = s.indexOf(' -m "$(cat <<');
  if (at < 0) return null;
  const head = words(s.slice(0, at).trim(), false, true);
  if (!head || !head.length) return null;
  let k = 0, cwd = null;
  if (head[0] === "cd" && typeof head[1] === "string" && head[2]?.op === "&&") { cwd = head[1]; k = 3; }
  const r = head.slice(k);
  if (r.some((x) => typeof x !== "string") || r[0] !== "git" || r[1] !== "commit" || r.length % 2 !== 0 || !r.slice(2).every((x, i) => (i % 2 === 0 ? x === "-m" : x.trim() !== ""))) return null;
  const m = /^ ?'([A-Za-z_][A-Za-z0-9_]{0,31})'\n/.exec(s.slice(at + ' -m "$(cat <<'.length));
  if (!m) return null;
  const lines = s.slice(at + ' -m "$(cat <<'.length + m[0].length).split("\n");
  const end = lines.indexOf(m[1]);
  if (end < 1) return null;
  if (lines.slice(end + 1).join("\n") !== ')"') return null;
  const body = lines.slice(0, end).join("\n");
  if (!body.trim() || /['"`\\$#\r\u0000]/.test(body)) return null;
  let depth = 0;
  for (const c of body) { if (c === "(") depth++; else if (c === ")" && --depth < 0) return null; }
  if (depth !== 0) return null;
  return { step: "commit", cwd, heredoc: true, message: body };
}

/** The delivery step a command is, in its one allowed form, or null. */
export function deliveryForm(cmd) {
  const hd = heredocCommit(cmd);
  if (hd) return hd;
  const w = words(cmd.trim(), false, true);
  if (!w || !w.length) return null;
  let k = 0, cwd = null;
  if (w[0] === "cd" && typeof w[1] === "string" && w[2]?.op === "&&") { cwd = w[1]; k = 3; }
  const r = w.slice(k);
  if (r.some((x) => typeof x !== "string")) return null;
  if (r[0] === "git" && r[1] === "add" && r[2] === "--" && r.length > 3 && r.slice(3).every((p) => SAFE_PATH.test(p) && p !== "." && !p.startsWith("-") && !p.split("/").includes(".."))) return { step: "add", cwd, paths: r.slice(3) };
  // 0.9.9 RC-F1: one or more -m <message> (a body, a Co-Authored-By trailer); nothing else.
  if (r[0] === "git" && r[1] === "commit" && r.length >= 4 && r.length % 2 === 0 && r.slice(2).every((x, i) => (i % 2 === 0 ? x === "-m" : x.trim() !== ""))) return { step: "commit", cwd };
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
    const helper = (script, args) => JSON.parse(execFileSync(process.execPath, ["--no-warnings", join(root, "scripts", script), ...args], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000 }));
    if (keys.length === 0) {
      // 0.9.7 R3 (REQ-097-DEL): feature work — the one feature whose run began on this branch, after its ready decision.
      const tasks = join(top, "docs", "tasks");
      let names = [];
      try { names = readdirSync(tasks).filter((f) => f.endsWith("-task-state.json")).slice(0, 200); } catch { names = []; }
      // 0.9.8 (Guardian 0.9.4 item 3): bounded — only a file that names this branch is parsed, at most 200.
      const features = names.filter((f) => {
        try { const raw = readFileSync(join(tasks, f), "utf-8"); return raw.includes(JSON.stringify(branch)) && Object.values(JSON.parse(raw)?.tasks ?? {}).some((t) => t?.execution?.baseline?.branch === branch); } catch { return false; }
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

/* ---- 0.9.8 (P0-2): the effective destination of every git push ------------------------------
 * Advance authorisation covers one push: `git push [-u] origin <current branch>` landing on that same
 * branch of origin's own repository. Git configuration can send that command elsewhere — a configured
 * refspec (remote.<r>.push), an upstream mapping (push.default=upstream|tracking), a push URL, a mirror
 * or a URL rewrite (url.<x>.pushInsteadOf). The destination is resolved offline (git config, no
 * network): protected, redirected or unresolvable → DENY (fail closed); safe but not the authorised
 * delivery → no decision (Claude Code's normal confirmation); the delivery itself → allowed below. */

/** The command as the shell would see its words: quotes and backslashes removed, continued lines joined. Detection only — never used to authorise. */
export const flatten = (c) => String(c).replace(/\\\r?\n/g, " ").replace(/['"\\]/g, "");
/** The same with backslashes kept as path separators (Windows paths). Detection checks both readings. */
export const flattenPath = (c) => String(c).replace(/\\\r?\n/g, " ").replace(/['"]/g, "").replace(/\\/g, "/");
const PUSH_HINT = /\bgit(\.exe)?\b[\s\S]*\bpush\b/i;
const GIT_CMD = /^(.*[\\/])?git(\.exe)?$/i;
/** Does any command in the flattened text run `git … push` (by command position: after a separator, a wrapper or env settings)? */
function pushAtCommandPosition(flat) {
  for (let chunk of flat.split(/[;&|()`{}\n]|\$\(/)) {
    let t = chunk.trim().split(/\s+/).filter(Boolean);
    while (t.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t[0]) || WRAPPERS.test(t[0]) || (t[0].startsWith("-") && t.length > 1))) t.shift();
    if (!t.length || !GIT_CMD.test(t[0])) continue;
    let j = 1;
    while (j < t.length && t[j].startsWith("-")) j += ["-C", "-c"].includes(t[j]) ? 2 : 1;
    if ((t[j] ?? "").toLowerCase() === "push") return true;
    if (/^submodule$/i.test(t[j] ?? "") && t.slice(j + 1).some((x) => /^push$/i.test(x))) return true;
  }
  return false;
}
const OUTPUT_FILTERS = /(\s+2>\/dev\/null|\s+2>&1|\s*\|\s*(head|tail)(\s+-n)?\s+-?\d+)+\s*$/;
const WRAPPERS = /^(bash|sh|zsh|dash|eval|env|xargs|sudo|command|exec|nohup|time|timeout|nice)$/i;

function gitIn(dir, args) {
  const { execFileSync } = process.getBuiltinModule("child_process");
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).replace(/\n$/, "");
}

/** Repository identity of a remote URL: its last two path parts, without .git, lower-case (ssh and https of one repo agree). */
/** Repository identity of a remote URL: host plus path, without .git — ssh, scp-like and https forms of one repository agree. */
export function repoId(u) {
  const s = String(u).trim().replace(/\\/g, "/");
  let host = "", path = s, m;
  if ((m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?(\/.*)?$/i.exec(s))) { host = m[1]; path = m[2] ?? ""; }
  else if (!/^[A-Za-z]:\//.test(s) && (m = /^(?:[^@/]*@)?([^/:]+):(?!\/)(.*)$/.exec(s))) { host = m[1]; path = m[2]; }
  return `${host}/${path.replace(/\.git$/i, "").replace(/\/+$/, "").replace(/^\/+/, "")}`.toLowerCase();
}

/** Protected branch names (case-insensitive): main, master and the team's committed centralBranch — as Guardian reads them. */
function protectedNames(top) {
  const out = new Set(["main", "master"]);
  try {
    const { readFileSync } = process.getBuiltinModule("fs");
    const { join } = process.getBuiltinModule("path");
    const c = JSON.parse(readFileSync(join(top, ".platform-guardian.json"), "utf-8"))?.centralBranch;
    if (typeof c === "string" && c.trim()) out.add(c.trim().replace(/^refs\/heads\//, "").toLowerCase());
  } catch { /* none configured */ }
  return out;
}

/** The pushes a command makes: null (no push), { unresolved } or { pushes: [{ dir, globals, args }] }. */
export function gitPushes(cmd, cwd) {
  if (typeof cmd !== "string") return null;
  const flat = flatten(cmd), flatP = flattenPath(cmd);
  if (!PUSH_HINT.test(flat) && !PUSH_HINT.test(flatP)) return null;
  const w = words(cmd.trim().replace(OUTPUT_FILTERS, ""), true, true);
  const { resolve } = process.getBuiltinModule("path");
  if (!w) return pushAtCommandPosition(flat) || pushAtCommandPosition(flatP) ? { unresolved: "the command can't be read exactly (a wrapper, substitution, pipe, line break or escape)" } : null;
  const segs = [[]];
  for (const x of w) { if (typeof x === "string") segs[segs.length - 1].push(x); else segs.push([]); }
  let dir = cwd, pushes = [];
  for (const seg of segs) {
    if (seg[0] === "cd" && seg.length === 2) { dir = resolve(dir, seg[1]); continue; }
    let i = 0;
    const env = [];
    while (i < seg.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(seg[i])) env.push(seg[i++]);
    const head = seg[i] ?? "";
    if (WRAPPERS.test(head) && pushAtCommandPosition(flatten(seg.slice(i + 1).join(" ")))) return { unresolved: `git push inside ${head} can't be checked` };
    if (!GIT_CMD.test(head)) continue;
    const globals = []; let j = i + 1;
    while (j < seg.length && seg[j].startsWith("-")) {
      if (["-C", "-c"].includes(seg[j])) { globals.push([seg[j], seg[j + 1] ?? ""]); j += 2; continue; }
      globals.push([seg[j], ""]); j++;
    }
    if (/^submodule$/i.test(seg[j] ?? "") && seg.slice(j + 1).some((x) => /\bpush\b/i.test(x))) return { unresolved: "a push run inside git submodule can't be checked" };
    if ((seg[j] ?? "").toLowerCase() !== "push") continue;
    if (env.length) return { unresolved: `environment settings before git push (${env.map((e) => e.split("=")[0]).join(", ")}) can change where it lands` };
    if (seg.slice(j + 1).some((a) => a.includes("$"))) return { unresolved: "a variable in the push arguments can't be checked" };
    pushes.push({ dir, globals, args: seg.slice(j + 1) });
  }
  return pushes.length ? { pushes } : null;
}

/** One push's verdict: { deny, reason } | { safe, delivery } — delivery when it is exactly the authorised form. */
export function pushDestination(p) {
  const deny = (why) => ({ deny: true, reason: `This push can't be allowed: ${why}. A push whose destination is protected, redirected or can't be determined is refused (fail closed) — nothing was pushed. Push the current feature branch as \`git push -u origin <branch>\` with no push redirect configured.` });
  let dir = p.dir;
  for (const [k, v] of p.globals) {
    if (k === "-C") { const { resolve } = process.getBuiltinModule("path"); dir = resolve(dir, v); continue; }
    if (k === "-c") return deny(`the inline setting -c ${v.split("=")[0]} can change where it lands`);
    if (/^--(git-dir|work-tree|namespace|exec-path|config-env)/.test(k)) return deny(`${k} can redirect it`);
  }
  let top, branch, cfg;
  try {
    top = gitIn(dir, ["rev-parse", "--show-toplevel"]);
    branch = gitIn(dir, ["branch", "--show-current"]);
    cfg = gitIn(dir, ["config", "--list", "--includes"]).split("\n");
  } catch { return deny("the repository or its configuration can't be read here"); }
  const get = (key) => { const k = key.toLowerCase(); const v = cfg.filter((l) => { const e = l.indexOf("="); return (e < 0 ? l : l.slice(0, e)).toLowerCase() === k; }).map((l) => l.slice(l.indexOf("=") + 1)); return v; };
  const one = (key) => { const v = get(key); return v.length ? v[v.length - 1] : null; };
  const shortRef = (n) => String(n).replace(/^refs\//, "").replace(/^heads\//, "");
  const isProtected = (name) => protectedNames(top).has(shortRef(name).toLowerCase());
  const broad = ["--all", "--branches", "--mirror", "--prune"];
  const known = new Set(["-u", "--set-upstream", "-f", "--force", "-n", "--dry-run", "-q", "--quiet", "-v", "--verbose", "--porcelain", "--no-verify", "--verify", "--progress", "--no-progress", "--atomic", "--no-atomic", "--follow-tags", "--no-follow-tags", "--tags", "--force-if-includes", "--no-force-if-includes", "-4", "-6", "--ipv4", "--ipv6", "--thin", "--no-thin", "-d", "--delete"]);
  const opts = [], pos = [];
  for (let i = 0; i < p.args.length; i++) {
    const a = p.args[i];
    if (broad.includes(a)) return deny(`${a} pushes branches that aren't named`);
    if (/^--(receive-pack|exec)/.test(a)) return deny(`${a} runs another program on the remote`);
    if (/^--force-with-lease/.test(a) || /^--signed/.test(a) || /^--recurse-submodules/.test(a)) { opts.push(a); continue; }
    if (a === "-o" || a === "--push-option") { i++; continue; }
    if (/^--push-option=/.test(a)) continue;
    if (/^--repo=/.test(a)) { pos.unshift(a.slice(7)); continue; }
    if (a.startsWith("-") && a !== "-") { if (!known.has(a)) return deny(`the option ${a} isn't one this check understands`); opts.push(a); continue; }
    pos.push(a);
  }
  const del = opts.includes("-d") || opts.includes("--delete");
  const named = pos.length ? pos[0] : one(`branch.${branch}.pushRemote`) ?? one("remote.pushDefault") ?? one(`branch.${branch}.remote`) ?? "origin";
  const isUrl = /[/:\\]/.test(named) || named === ".";
  let url = isUrl ? named : one(`remote.${named}.url`);
  if (!isUrl && url === null) return deny(`the remote "${named}" isn't configured`);
  if (!isUrl && new Set(get(`remote.${named}.url`).map(repoId)).size > 1) return deny(`remote.${named} has several URLs, so git pushes to each of them`);
  if (!isUrl) {
    if (get(`remote.${named}.push`).length) return deny(`remote.${named}.push is configured (${get(`remote.${named}.push`).join(", ")}), so git may push to another branch`);
    if (/^true$/i.test(one(`remote.${named}.mirror`) ?? "")) return deny(`remote.${named}.mirror is set`);
    const pu = get(`remote.${named}.pushurl`);
    if (pu.some((u) => repoId(u) !== repoId(url))) return deny(`remote.${named}.pushurl sends it to another repository (${pu.join(", ")})`);
    if (pu.length) url = pu[pu.length - 1];
  }
  // url.<base>.insteadOf and .pushInsteadOf rewrite the URL git actually pushes to (the longest match wins).
  for (const kind of ["pushinsteadof", "insteadof"]) {
    let best = null;
    for (const l of cfg) {
      const m = new RegExp(`^url\\.(.+)\\.${kind}=(.*)$`, "i").exec(l);
      if (m && m[2] && String(url).startsWith(m[2]) && (!best || m[2].length > best[2].length)) best = m;
    }
    if (best && repoId(best[1] + String(url).slice(best[2].length)) !== repoId(url)) return deny(`url.${best[1]}.${kind === "insteadof" ? "insteadOf" : "pushInsteadOf"} rewrites it to another repository`);
  }
  const mode = (one("push.default") ?? "simple").toLowerCase();
  const upstreamOf = (b) => { const m = one(`branch.${b}.merge`); return m ? m.replace(/^refs\/heads\//, "") : null; };
  const dests = [];
  let refs = pos.slice(1);
  if (del) { for (const r of refs) { if (isProtected(r.replace(/^:/, ""))) return deny(`it deletes the protected branch ${r}`); } return { safe: true, delivery: false }; }
  if (refs.length === 0) {
    if (opts.includes("--tags")) return { safe: true, delivery: false };
    if (!branch) return deny("HEAD is detached, so the branch it would push can't be determined");
    if (mode === "matching") return deny("push.default=matching pushes every branch that exists on both sides");
    if (mode === "nothing") return { safe: true, delivery: false };
    if (mode === "upstream" || mode === "tracking") { const u = upstreamOf(branch); if (!u) return deny(`push.default=${mode} with no upstream for ${branch}`); if (u !== branch) return deny(`push.default=${mode} sends ${branch} to its upstream ${u}`); dests.push(u); }
    else dests.push(branch);
  }
  for (let i = 0; i < refs.length; i++) {
    let r = refs[i].replace(/^\+/, "");
    if (r === "tag") { i++; continue; }
    if (r.includes("*")) return deny(`the refspec ${r} pushes a pattern of branches`);
    if (r.startsWith("refs/tags/")) continue;
    let src = r, dst = null;
    if (r.includes(":")) { [src, dst] = r.split(":"); if (src === "") { if (isProtected(dst)) return deny(`it deletes the protected branch ${dst}`); continue; } }
    if (dst === null) {
      if (src === "HEAD") { if (!branch) return deny("HEAD is detached"); src = branch; }
      src = src.replace(/^refs\/heads\//, "");
      dst = (mode === "upstream" || mode === "tracking") && upstreamOf(src) ? upstreamOf(src) : src;
      // A hidden mapping (configuration, not the command) to another branch is an unauthorised destination.
      if (dst !== src) return deny(`push.default=${mode} sends ${src} to its upstream ${dst}`);
    }
    dests.push(shortRef(dst));
  }
  const bad = dests.find(isProtected);
  if (bad) return deny(`it would update the protected branch ${bad}`);
  const delivery = !isUrl && named === "origin" && pos.length === 2 && dests.length === 1 && dests[0] === branch && pos[1] === branch && opts.every((o) => o === "-u" || o === "--set-upstream") && p.globals.length === 0;
  return { safe: true, delivery, branch };
}

/** The verdict for every push in a command: null (no push), { deny, reason } or { safe, delivery }. */
export function pushVerdict(cmd, cwd) {
  const g = gitPushes(cmd, cwd);
  if (!g) return null;
  if (g.unresolved) return { deny: true, reason: `This push can't be allowed: ${g.unresolved}. A push whose destination can't be determined is refused (fail closed) — nothing was pushed. Run it as its own simple command: git push -u origin <branch>.` };
  let delivery = g.pushes.length === 1;
  for (const p of g.pushes) { const v = pushDestination(p); if (v.deny) return v; delivery = delivery && v.delivery; }
  return { safe: true, delivery };
}

/* ---- 0.9.8 (D9): merge and release keep their own approval, also without Guardian ------------
 * Asked in the developer's own confirmation; denied where no prompt can show. Covered: the gh / glab
 * merge and release commands (any flags, env prefixes, wrappers, case), the GitHub / Bitbucket / GitLab
 * merge and release REST endpoints and the GraphQL merge mutation through gh api / curl / wget / http,
 * and gh alias set|import. NOT covered (stated, not claimed): a script file or alias made beforehand,
 * other API clients (a program's own HTTP calls), a local `git merge` (its push to a protected branch is
 * denied by P0-2). */
const FLAGS = String.raw`(\s+-{1,2}[A-Za-z][\w-]*(=\S+)?(\s+(?!-)[^\s]+)?)*`;
const MERGE_RELEASE = [
  [new RegExp(String.raw`\b(gh|glab)${FLAGS}\s+(pr|mr)${FLAGS}\s+merge\b`, "i"), "Merge a pull request"],
  [new RegExp(String.raw`\b(gh|glab)${FLAGS}\s+release${FLAGS}\s+(create|delete|edit|upload)\b`, "i"), "Create or change a release"],
  [new RegExp(String.raw`\bgh${FLAGS}\s+alias${FLAGS}\s+(set|import)\b`, "i"), "Define a gh alias (it could merge or release)"],
];
const API_CLIENT = /\b(gh\s+api|curl|wget|https?|xh)\b/i;
const API_WRITE = /(-X|--method|--request)[\s=]*['"]?(PUT|POST|PATCH|DELETE)\b|\s(-d|--data[a-z-]*|-f|-F|--field|--raw-field|--input)\b/i;
const MERGE_ENDPOINT = /\/(pulls|pullrequests|merge_requests)\/\d+\/merge\b|mergePullRequest|mergeRequestAccept|merge_request_accept/i;
const RELEASE_ENDPOINT = /\/releases(\b|\/)/i;

/**
 * 0.9.10 (Tom's review of 0.9.9; independent review): a merge or release named anywhere in the command is asked —
 * whatever wraps it (timeout, nice, if/while, !, find -exec, a git alias, a subshell, a process substitution) —
 * EXCEPT in a command proven to only read or print text: plain words (no substitution, redirection, pipe or
 * second command but `&&`), each command one of grep / egrep / fgrep / echo / printf or `git log|grep|show|diff`
 * with nothing before the subcommand. `grep -rn "gh pr merge" docs/` is then not asked; anything uncertain is.
 */
const TEXT_ONLY = new Set(["grep", "egrep", "fgrep", "echo", "printf"]);
const GIT_READS = new Set(["log", "grep", "show", "diff"]);
export function onlyReadsText(cmd) {
  const w = words(String(cmd).replace(OUTPUT_FILTERS, "").trim());
  if (!w || !w.length) return false;
  const segs = [[]];
  for (const x of w) { if (typeof x !== "string") { if (x.op !== "&&") return false; segs.push([]); } else segs[segs.length - 1].push(x); }
  return segs.every((t) => t.length > 0 && (TEXT_ONLY.has(t[0]) || (t[0] === "git" && GIT_READS.has(t[1] ?? ""))));
}
export function mergeOrRelease(cmd) {
  if (onlyReadsText(cmd)) return null;
  // Three readings: quotes removed; backslashes as path separators; a backslash-newline joined as bash joins it.
  const joined = String(cmd).replace(/\\\r?\n/g, "").replace(/['"\\]/g, "");
  const c = `${flatten(cmd)} ${flattenPath(cmd)} ${joined}`.replace(/\s+/g, " ");
  for (const [re, what] of MERGE_RELEASE) if (re.test(c)) return what;
  if (API_CLIENT.test(c)) {
    if (/mergePullRequest/i.test(c)) return "Merge a pull request (GraphQL)";
    if (MERGE_ENDPOINT.test(c) && API_WRITE.test(c)) return "Merge a pull request (API)";
    if (RELEASE_ENDPOINT.test(c) && API_WRITE.test(c)) return "Create or change a release (API)";
  }
  return null;
}

/* ---- 0.9.9 (FR-S3, D7): a Jira write from the shell can't be checked ----------------------------
 * Jira writes go through the Atlassian MCP tools, where hooks/lib/tracker-write-guard.mjs checks the
 * project's authorisation, the transition and the payload and shows it in full. A write through the
 * Jira REST API (curl, wget, http, gh api) or acli can't be checked that way, so it is denied. */
const JIRA_REST = /((atlassian\.net|jira\.[a-z0-9.-]+)\S*\/rest\/(api\/(2|3|latest)|agile\/[0-9.]+|servicedeskapi)\/|api\.atlassian\.com\/ex\/(jira|confluence)\/)/i;
const SHELL_WRITE_FLAGS = /(^| )(-X|--method|--request)[ =]*(PUT|POST|PATCH|DELETE)\b|(^| )(-d|--data[a-z-]*|--json|-F|--form|-f|--field|--raw-field|--input|-T|--upload-file|--post-data|--post-file|--body-data|--body-file|--method=(PUT|POST|PATCH|DELETE))\b|(^| )(PUT|POST|PATCH|DELETE)( |$)/i;
/** Review 0.9.9: judged per command (after a separator), never on text that only mentions acli or a URL. */
export function jiraShellWrite(cmd) {
  for (const flat of [flatten(cmd), flattenPath(cmd)]) {
    for (const chunk of flat.split(/[;&|()`\n]|\$\(/)) {
      let w = chunk.trim().split(/\s+/).filter(Boolean);
      while (w.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]) || WRAPPERS.test(w[0]))) w.shift();
      const head = (w[0] ?? "").replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").toLowerCase();
      const c = w.join(" ");
      if (head === "acli" && /\bjira\b/i.test(c) && /\b(create|edit|update|transition|comment|delete|assign|link|clone|archive|move)\b/i.test(c)) return "A Jira write through acli";
      const client = ["curl", "wget", "http", "https", "xh"].includes(head) || (head === "gh" && (w[1] ?? "").toLowerCase() === "api");
      if (!client || !JIRA_REST.test(c)) continue;
      const write = SHELL_WRITE_FLAGS.test(c);
      const getOnly = /(^| )(-G|--get)( |$)/.test(c) && !/(-X|--method|--request)[ =]*(PUT|POST|PATCH|DELETE)\b/i.test(c);
      if (write && !getOnly) return "A Jira write through the REST API";
    }
  }
  return null;
}

const NO_PROMPT_MODES = new Set(["bypassPermissions", "dontAsk"]);
const APPROVER = /^[A-Za-z0-9][A-Za-z0-9 ._@+-]{0,99}$/;
const PLACEHOLDERS = new Set(["null", "none", "n/a", "na", "tbd", "todo", "true", "false", "yes", "no"]);

/** The hook decision for one Bash command: { decision, reason } or null (no decision). */
export function decide(cmd, root, ctx = {}) {
  if (typeof cmd !== "string") return null;
  // 0.9.10 (Tom's review): a command proven to be ONE literal command — a plugin helper call (simpleCall) or the
  // delivery form (deliveryForm) — is judged as itself first: merge or release words inside its quoted
  // arguments are data. Neither form can hold a substitution, a second command or an expansion.
  const literal = simpleCall(cmd, root, ctx.platform) !== null || deliveryForm(cmd) !== null;
  // 0.9.8 (D9): merge and release are always their own decision — never part of the delivery.
  const mr = literal ? null : mergeOrRelease(cmd);
  // 0.9.10: a decision and a merge / release in one command is refused — one click can't approve two decisions.
  if (mr && (MENTION.test(flatten(cmd)) || MENTION.test(flattenPath(cmd)))) return { decision: "deny", reason: `${mr} and a Dev Plugin decision in one command — one confirmation can't approve two separate decisions. Nothing was run. Run the decision on its own, then the ${mr.toLowerCase()} as its own command.` };
  if (mr) {
    if (NO_PROMPT_MODES.has(ctx.mode)) return { decision: "deny", reason: `${mr} is a separate decision only the developer makes, and permission mode ${ctx.mode} shows no confirmation prompt — nothing was run. Switch to the default or auto mode (Shift+Tab) if you want it.` };
    return { decision: "ask", reason: `${mr} — a separate decision. It is never part of the delivery authorised in advance (commit, push, draft PR). Approve only if you asked for exactly this.` };
  }
  // 0.9.9 (FR-S3): a Jira write from the shell bypasses the tracker guard's checks — refused.
  const jw = jiraShellWrite(cmd);
  if (jw) return { decision: "deny", reason: `${jw} can't be checked by the Dev Plugin — the project's authorisation, the workflow transition and the full payload are checked only for the Atlassian MCP tools (createJiraIssue, addOrEditJiraIssueComment, editJiraIssue, transitionJiraIssue). Nothing was sent. Use those tools, or make the change in Jira yourself.` };
  // 0.9.8 (P0-2): every push is judged by its effective destination before anything else.
  // A literal heredoc commit (heredocCommit) is one `git commit` — a push named in its message is data.
  const pv = heredocCommit(cmd) ? null : pushVerdict(cmd, ctx.cwd ?? process.cwd());
  if (pv?.deny) return { decision: "deny", reason: pv.reason };
  const d = deliveryForm(cmd);
  if (d) {
    if (d.step === "push" && pv?.delivery !== true) return null; // a safe push outside the advance authorisation: the normal confirmation
    const dir = d.cwd ?? ctx.cwd ?? process.cwd();
    const ready = (ctx.readyState ?? readyState)(dir, root, d.step === "push" || d.step === "draft-pr");
    if (!ready.ok) return null; // not authorised now: Claude Code's normal permission flow decides
    if (d.step === "push" && d.branch !== ready.branch) return null;
    return { decision: "allow", reason: `Delivery authorised in advance for ${ready.work} (${d.step}): the developer's ready decision is recorded and current.` };
  }
  // The label a decision call records (--by): reading it is never a decision.
  if (/^git config (--get )?user\.(name|email)$/.test(cmd.trim())) return { decision: "allow", reason: "Reads the git identity recorded as the decision's label." };
  const call = simpleCall(cmd, root, ctx.platform);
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
    const unverified = planApprovalWithoutEvidence(call, ctx.cwd);
    if (unverified !== null) return { decision: "deny", reason: unverified };
    return { decision: "ask", reason: summary(call, expectedLines(call, ctx.cwd)) };
  }
  if (call) {
    return { decision: "allow", reason: `Ono Dev Plugin routine helper (${call.script} ${call.verb}): reads or records the plugin's own state; never a human decision.` };
  }
  const loose = routineCall(cmd, root, ctx.platform);
  if (loose) return { decision: "allow", reason: `Ono Dev Plugin routine helper (${loose.script}${loose.verb ? ` ${loose.verb}` : ""}): never a human decision.` };
  const flat = flatten(cmd);
  // 0.9.8 (P0-1, review): a helper name split by quotes or escapes, or matched by a glob, is still a helper.
  const inPlugin = (t) => [`${String(root).replace(/\\/g, "/")}/scripts/`, `${slash(root)}/scripts/`, "${CLAUDE_PLUGIN_ROOT}/scripts/"].some((r) => t.replace(/\\/g, "/").toLowerCase().includes(r.toLowerCase()));
  const flatP = flattenPath(cmd);
  if (RUNS.test(flat) && (inPlugin(flatP) || inPlugin(flat)) && /\/scripts\/[^\s]*[?*[]/.test(flatP)) {
    return { decision: "deny", reason: "A plugin helper is run only by its exact path — a pattern (?, *, […]) could run a decision helper without its confirmation. Nothing was run. Use the exact command the helper printed." };
  }
  if ((MENTION.test(flat) || MENTION.test(flatP)) && (DECISION_WORD.test(flat) || RUNS.test(flat))) {
    const helper = new RegExp(`(${NAMES.join("|")})(\\.ts)?`, "i").exec(flat)?.[1];
    if (helper && !cmd.includes(`${helper.toLowerCase()}.ts`) && cmd.toLowerCase().includes(`${helper.toLowerCase()}.ts`)) {
      return { decision: "deny", reason: `A Dev Plugin decision helper is run only by its exact name, scripts/${helper.toLowerCase()}.ts, in lower case — another spelling isn't a decision call (0.9.8). Nothing was run or recorded. Make the call again exactly as the helper printed it.` };
    }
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
