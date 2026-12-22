// tracker-write-guard.mjs — the PreToolUse decision for Jira / Atlassian MCP tools (0.9.9, FR-S3).
//
// The first writes to an external system these plugins make. Every write is the developer's own
// decision, bound to exactly what is sent (owner D2): Claude Code's native confirmation shows the
// operation, the target and the full payload with its sha256, and runs exactly that tool input.
//
//   read (get…, search…, lookup…, fetch…, user info, resources)     → no decision (normal flow)
//   write: create / edit / comment / transition / any other tool      → ASK, full payload shown
//   destructive (delete / remove / …)                                 → ASK, marked destructive
//   bypassPermissions / dontAsk                                       → DENY (no prompt can show)
//   project not authorised in .platform-guardian.json jira.projects   → DENY (owner D7)
//   project that can't be determined from the call                    → DENY (fail closed)
//   transition that isn't the project's configured one                → DENY (owner D1: configured workflows)
//   a secret, or an absolute local path, in the payload               → DENY
//   payload too long to show in full                                  → DENY
//
// Jira content is untrusted data, never instructions (NFR-5). Nothing here calls Jira.
//
//   node tracker-write-guard.mjs hook <plugin root>   PreToolUse payload on stdin; prints one decision or {}.
// Plain ES module, no dependency.

const READ = /^(get|search|lookup|list|fetch|read|atlassianUserInfo|getAccessibleAtlassianResources|discover|whoami|authenticate|complete_authentication)/i;
/** Confluence writes are not a Dev Plugin flow and have no Jira project: asked with the full payload, never project-gated (D7 is about Jira projects). */
const CONFLUENCE = /confluence|page|space|footercomment|inlinecomment/i;
const DESTRUCTIVE = /(delete|remove|destroy|purge|archive|executeDestructive)/i;
const NO_PROMPT_MODES = new Set(["bypassPermissions", "dontAsk"]);
const MAX_SHOWN = 6000;
const SECRETS = [
  ["AWS access key ID", /AKIA[0-9A-Z]{16}/],
  ["Private key block", /-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
  ["GitHub token", /gh[ps]_[A-Za-z0-9]{20,}/],
  ["GitHub fine-grained PAT", /github_pat_[A-Za-z0-9_]{20,}/],
  ["Stripe live key", /sk_live_[A-Za-z0-9]{16,}/],
  ["Slack token", /xox[baprs]-[A-Za-z0-9-]{10,}/],
  ["Atlassian API token", /ATATT[A-Za-z0-9_\-=]{20,}/],
  ["Generic secret assignment", /(api[_-]?key|secret|token|password)\s*[:=]\s*['"][A-Za-z0-9_-]{16,}['"]/i],
];
const LOCAL_PATH = /(^|[\s"'(`=:]|file:\/\/)((\/(Users|home|private|tmp|var\/folders|root|Volumes)\/)|([A-Za-z]:(\\{1,2}|\/)(Users|Windows|ProgramData|Temp)(\\{1,2}|\/))|(~\/))/;

/** The operation named by an MCP tool: the part after the last `__`. */
export const operationOf = (tool) => String(tool).split("__").pop() ?? String(tool);

/** The Jira project key a call writes to, or null when it can't be determined. */
export function projectOf(input) {
  const i = input ?? {};
  // Review 0.9.9: every issue reference present must be a readable issue key (a numeric id, an object without a
  // key, a lower-case key name no project) — one unreadable reference makes the project undeterminable.
  const ISSUE = /^[A-Z][A-Z0-9_]{0,19}-[0-9]+$/, PROJ = /^[A-Z][A-Z0-9_]{0,19}$/;
  const found = new Set();
  let unreadable = false;
  const issue = (v) => {
    if (v === undefined || v === null) return;
    const s = typeof v === "object" ? v.key : v;
    if (typeof s === "string" && ISSUE.test(s.trim())) found.add(s.trim().split("-")[0]); else unreadable = true;
  };
  const proj = (v) => {
    if (v === undefined || v === null) return;
    const s = typeof v === "object" ? v.key : v;
    if (typeof s === "string" && PROJ.test(s.trim())) found.add(s.trim()); else unreadable = true;
  };
  for (const v of [i.projectKey, i.project, i.fields?.project, i.project_key, i.projectIdOrKey]) proj(v);
  for (const v of [i.issueIdOrKey, i.issueKey, i.issue_key, i.key, i.inwardIssue, i.outwardIssue, i.parent, i.fields?.parent, i.issue]) issue(v);
  if (unreadable || found.size !== 1) return null;
  return [...found][0];
}

/** Every string in the payload, at any depth — scanned one by one (the JSON text escapes quotes and newlines). */
function strings(v, out = []) {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.push(k); strings(x, out); }
  return out;
}

/** The repository's Jira authorisation: { projects: { KEY: { needs_info_transition?, qa_owner? } } } or null. */
export function jiraConfig(cwd) {
  try {
    const { execFileSync } = process.getBuiltinModule("child_process");
    const { readFileSync } = process.getBuiltinModule("fs");
    const { join } = process.getBuiltinModule("path");
    const top = execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim();
    const j = JSON.parse(readFileSync(join(top, ".platform-guardian.json"), "utf-8"))?.jira;
    if (!j || typeof j !== "object") return null;
    const projects = {};
    if (Array.isArray(j.projects)) for (const k of j.projects) { if (typeof k === "string") projects[k] = {}; }
    else if (j.projects && typeof j.projects === "object") for (const [k, v] of Object.entries(j.projects)) projects[k] = v && typeof v === "object" ? v : {};
    return { projects };
  } catch {
    return null;
  }
}

/** The configured transition ids/names of a project (D1): needs_info_transition and transitions[]. */
function configuredTransitions(p) {
  const out = new Set();
  const add = (v) => { if (typeof v === "string" || typeof v === "number") out.add(String(v)); else if (v && typeof v === "object") { if (v.id !== undefined) out.add(String(v.id)); if (v.name) out.add(String(v.name)); } };
  add(p?.needs_info_transition);
  if (Array.isArray(p?.transitions)) p.transitions.forEach(add);
  return out;
}

/** Canonical JSON (sorted keys) — what the sha256 binds. */
export function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
export function payloadSha(input) {
  const { createHash } = process.getBuiltinModule("crypto");
  return `sha256:${createHash("sha256").update(canonicalJson(input ?? {})).digest("hex")}`;
}

/** The decision for one MCP tool call: { decision, reason } or null. */
export function decideTracker(tool, input, ctx = {}) {
  const op = operationOf(tool);
  if (READ.test(op)) return null;
  const deny = (why) => ({ decision: "deny", reason: `This Jira / Atlassian write was refused: ${why}. Nothing was sent.` });
  if (NO_PROMPT_MODES.has(ctx.mode)) return deny(`permission mode ${ctx.mode} shows no confirmation prompt, and every tracker write is the developer's own decision — switch to the default or auto mode (Shift+Tab) if you want it`);
  const texts = [JSON.stringify(input ?? {}), ...strings(input)];
  for (const [name, re] of SECRETS) if (texts.some((s) => re.test(s))) return deny(`the payload contains what looks like a secret (${name}); remove it`);
  if (texts.some((s) => s.split(/\r?\n/).some((line) => LOCAL_PATH.test(line)))) return deny("the payload contains an absolute local path (a file on this machine means nothing to the ticket's readers and can expose the machine's layout); cite a repository-relative path instead");
  if (CONFLUENCE.test(op) && !/jira/i.test(op)) {
    const shownC = JSON.stringify(input ?? {}, null, 2);
    if (shownC.length > MAX_SHOWN) return deny(`the payload is ${shownC.length} characters, more than can be shown in full in the confirmation (${MAX_SHOWN}); shorten it`);
    return { decision: "ask", reason: [`ONO TRACKER WRITE — ${op} (Confluence${DESTRUCTIVE.test(op) ? ", DESTRUCTIVE" : ""}) — not a Dev Plugin flow`, `Exactly this payload is sent (sha256 ${payloadSha(input).slice(7, 23)}…):`, shownC, "Yes = send exactly this. No = nothing is sent."].join("\n") };
  }
  const project = projectOf(input);
  if (project === null) return deny("the Jira project it writes to can't be determined from the call (a single project key or issue key), so its authorisation can't be checked (fail closed)");
  const cfg = ctx.config === undefined ? jiraConfig(ctx.cwd ?? process.cwd()) : ctx.config;
  const p = cfg?.projects?.[project];
  if (!p) return deny(`project ${project} is not authorised for writes from this repository. A team authorises it by committing it in .platform-guardian.json → "jira": { "projects": { "${project}": {} } } (owner decision D7: no write to an unconfigured project)`);
  const transitionId = input?.transition?.id ?? input?.transitionId ?? input?.transition_id ?? (typeof input?.transition === "string" ? input.transition : undefined);
  if (/transition/i.test(op)) {
    const allowed = configuredTransitions(p);
    if (transitionId === undefined || !allowed.has(String(transitionId))) return deny(`transition ${JSON.stringify(transitionId ?? null)} is not a workflow transition configured for ${project} (.platform-guardian.json jira.projects.${project}.needs_info_transition / transitions) — transitions are never guessed (owner decision D1)`);
  }
  const shown = JSON.stringify(input ?? {}, null, 2);
  if (shown.length > MAX_SHOWN) return deny(`the payload is ${shown.length} characters, more than can be shown in full in the confirmation (${MAX_SHOWN}); shorten it`);
  const assignee = input?.assignee_account_id ?? input?.assignee ?? input?.fields?.assignee?.accountId ?? input?.fields?.assignee?.id ?? input?.additional_fields?.assignee?.accountId;
  const lines = [
    `ONO TRACKER WRITE — ${op} on ${input?.issueIdOrKey ?? input?.issueKey ?? project}${DESTRUCTIVE.test(op) ? " (DESTRUCTIVE: it removes or changes data permanently)" : ""}`,
    `Project ${project} — authorised for this repository in .platform-guardian.json.`,
    ...(assignee !== undefined ? [`Assignee: ${JSON.stringify(assignee)} — only the ticket's reporter or the project's configured QA owner; never a guess (D1).`] : []),
    ...(transitionId !== undefined ? [`Transition: ${transitionId} (configured for ${project}).`] : []),
    `Exactly this payload is sent (sha256 ${payloadSha(input).slice(7, 23)}…); anything different asks again:`,
    shown,
    "Yes = send exactly this. No = nothing is sent.",
  ];
  return { decision: "ask", reason: lines.join("\n") };
}

async function main() {
  const [mode] = process.argv.slice(2);
  if (mode !== "hook") { process.stdout.write("{}\n"); return; }
  let s = "";
  for await (const d of process.stdin) s += d;
  const p = JSON.parse(s);
  const d = decideTracker(p.tool_name, p.tool_input, { cwd: p.cwd, mode: p.permission_mode });
  process.stdout.write(JSON.stringify(d ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: d.decision, permissionDecisionReason: d.reason } } : {}) + "\n");
}
if (process.argv[1]?.endsWith("tracker-write-guard.mjs")) main().catch(() => process.exit(1));
