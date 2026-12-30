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

const READ = /^(get|search|lookup|list|fetch|read|atlassianUserInfo|atlassianHome|getAccessibleAtlassianResources|discover|whoami|authenticate|complete_authentication)/i;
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
// Review (final validation): any character that can't continue a relative path starts one (`<code>/Users`, `**/Users`, `a,/Users`).
const LOCAL_PATH = /(^|[^A-Za-z0-9_.~\/\\-]|file:\/\/)((\/(Users|home|private|tmp|var\/folders|root|Volumes)\/)|([A-Za-z]:(\\{1,2}|\/)(Users|Windows|ProgramData|Temp)(\\{1,2}|\/))|(~\/))/;

/** Bidirectional and zero-width controls can make the payload shown differ visually from the payload sent. */
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/;

/** The operation named by an MCP tool: the part after the last `__`. */
export const operationOf = (tool) => String(tool).split("__").pop() ?? String(tool);

/**
 * Every Jira project and issue reference in a call, at any depth (final validation review: D7 must see every
 * reference, not a fixed list, since the execute-family tools run arbitrary operations).
 *   - a key naming a project (`/project/i`) holds project keys; one naming an issue (`/issue/i`, not issueType
 *     or issueLinkType) or `parent` holds issue keys; the top-level `key` is an issue key;
 *   - values may be a string, an object's `key`, or a list of those;
 *   - a `fields` entry whose selector (name, key or id) is Project or Parent holds one in its `value`;
 *   - anything else is walked into. A reference that isn't a readable key (a numeric id, a URL, a lower-case
 *     key, an object without `key`) makes the project undeterminable.
 */
export function referencesOf(input) {
  const ISSUE = /^[A-Z][A-Z0-9_]{0,19}-[0-9]+$/, PROJ = /^[A-Z][A-Z0-9_]{0,19}$/;
  const found = new Set();
  let unreadable = false;
  const one = (v, kind) => {
    if (Array.isArray(v)) { if (v.length === 0) unreadable = true; v.forEach((x) => one(x, kind)); return; }
    const s = v && typeof v === "object" ? v.key : v;
    const k = typeof s === "string" ? s.trim() : null;
    if (k !== null && kind === "issue" && ISSUE.test(k)) found.add(k.split("-")[0]);
    else if (k !== null && kind === "project" && PROJ.test(k)) found.add(k);
    else unreadable = true;
  };
  const kindOf = (key) => /issue.?type|issue.?link.?type/i.test(key) ? null : /project/i.test(key) ? "project" : /issue|^parent$/i.test(key) ? "issue" : null;
  const walk = (v, top) => {
    if (Array.isArray(v)) { v.forEach((x) => walk(x, false)); return; }
    if (!v || typeof v !== "object") return;
    const sel = ["name", "key", "id"].map((s) => v[s]).find((s) => typeof s === "string" && /^(project|parent)$/i.test(s));
    if (sel !== undefined && "value" in v) { if (v.value !== null && v.value !== undefined) one(v.value, /project/i.test(sel) ? "project" : "issue"); return; }
    for (const [key, x] of Object.entries(v)) {
      if (x === undefined || x === null) continue;
      const kind = top && key === "key" ? "issue" : kindOf(key);
      if (kind) one(x, kind); else walk(x, false);
    }
  };
  walk(input ?? {}, true);
  return { found, unreadable };
}

/** The Jira project key a call writes to, or null when it can't be determined. */
export function projectOf(input) {
  const r = referencesOf(input);
  return r.unreadable || r.found.size !== 1 ? null : [...r.found][0];
}

/** Every string in the payload, at any depth — scanned one by one (the JSON text escapes quotes and newlines). */
function strings(v, out = []) {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.push(k); strings(x, out); }
  return out;
}

/**
 * The repository's TRUSTED Jira authorisation (0.9.10, Tom's P0 on 0.9.9): `.platform-guardian.json` → `jira`, read
 * from the reviewed configuration the origin remote serves — never from the working tree, the index, a local
 * commit or a local ref, all of which an agent can change after a refusal.
 *
 *   1. origin has exactly one URL, a network URL (https / ssh / scp-like), with no URL rewrite (insteadOf);
 *   2. the remote is asked which commit its default branch (HEAD) is at — `git ls-remote <url>` run OUTSIDE the
 *      repository (an empty temporary directory), so no repository-local setting (a `remote.<url>.url` alias,
 *      proxy, CA, insteadOf, ssh command, upload-pack) shapes the answer; ext/file protocols are off;
 *   3. when that commit's config names a `centralBranch`, the remote's commit for that branch is used instead
 *      (the team's reviewed integration branch, named by reviewed content);
 *   4. the commit must already be in the local object store — else `git fetch origin` first. Its commit, root tree
 *      and config blob are read with replace objects off and their hashes recomputed here (review 0.9.10: git
 *      itself neither re-hashes a loose object nor ignores refs/replace), so content that doesn't hash to the
 *      commit origin reported is refused — a forged or replaced object can't speak for the reviewed commit;
 *   5. its `.platform-guardian.json` is parsed like JSON.parse (the last duplicate key wins, as Guardian reads it).
 * Anything that can't be established → { ok: false, reason } and every caller fails closed.
 * `trust.allowLocalRemote` exists only for unit tests that call this function directly; the hook never passes it.
 */
export function jiraAuthorization(cwd, trust = {}) {
  const { execFileSync } = process.getBuiltinModule("child_process");
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "" };
  const git = (args, timeout = 5000) => execFileSync("git", args, { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout, env }).trim();
  const raw = (args) => execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "ignore"], timeout: 5000, env: { ...env, GIT_NO_REPLACE_OBJECTS: "1" }, maxBuffer: 64 * 1024 * 1024 });
  const fail = (reason) => ({ ok: false, reason });
  let top;
  try { top = git(["rev-parse", "--show-toplevel"]); } catch { return fail("this is not a git repository"); }
  let urls = [], resolved = "";
  try { urls = git(["-C", top, "config", "--get-all", "remote.origin.url"]).split("\n").filter(Boolean); } catch { urls = []; }
  if (urls.length !== 1) return fail(urls.length ? "the origin remote has several URLs" : "the repository has no origin remote");
  const url = urls[0];
  try { resolved = git(["-C", top, "ls-remote", "--get-url", "origin"]); } catch { return fail("the origin remote's URL can't be read"); }
  if (resolved !== url) return fail("the origin remote's URL is rewritten by git configuration (insteadOf)");
  const network = /^(https|ssh|git\+ssh|ssh\+git):\/\/[^/]+\/./i.test(url) || /^[^/@:\\]+@[^/:]+:(?!\/)./.test(url) || /^[A-Za-z0-9.-]+\.[A-Za-z]{2,}:(?!\/)[^:]+$/.test(url);
  if (!network && trust.allowLocalRemote !== true) return fail("the origin remote is not a network repository (a local path or file:// URL can be created on this machine)");
  const { mkdtempSync, rmSync } = process.getBuiltinModule("fs");
  const { tmpdir } = process.getBuiltinModule("os");
  const { createHash } = process.getBuiltinModule("crypto");
  const HARD = ["-c", "core.sshCommand=ssh", "-c", "http.sslVerify=true", "-c", "protocol.ext.allow=never", ...(trust.allowLocalRemote === true ? [] : ["-c", "protocol.file.allow=never"])];
  const outside = (args, timeout) => {
    const d = mkdtempSync(`${tmpdir()}/ono-jira-auth-`);
    try {
      const e = { ...env, GIT_CEILING_DIRECTORIES: d };
      for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CONFIG", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT"]) delete e[k];
      return execFileSync("git", args, { cwd: d, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout, env: e }).trim();
    } finally { rmSync(d, { recursive: true, force: true }); }
  };
  try { if (outside(["ls-remote", "--get-url", url], 5000) !== url) return fail("the origin remote's URL is rewritten by git configuration (insteadOf)"); } catch { return fail("the origin remote's URL can't be read"); }
  const remoteSha = (ref) => {
    const out = outside([...HARD, "ls-remote", ...(ref === "HEAD" ? ["--symref"] : []), url, ref], 8000);
    const lines = out.split("\n");
    const sym = /^ref: refs\/heads\/(\S+)\tHEAD$/.exec(lines.find((l) => l.startsWith("ref: ")) ?? "");
    const want = ref === "HEAD" ? "HEAD" : ref;
    const row = lines.find((l) => /^[0-9a-f]{40,64}\t/.test(l) && l.split("\t")[1] === want);
    return row ? { sha: row.split("\t")[0], branch: ref === "HEAD" ? sym?.[1] ?? null : ref.replace(/^refs\/heads\//, "") } : null;
  };
  // An object read by its id, its hash recomputed: content that doesn't hash to the id is refused.
  const verified = (type, id) => {
    const body = raw(["-C", top, "--no-replace-objects", "cat-file", type, id]);
    const algo = id.length === 64 ? "sha256" : "sha1";
    const h = createHash(algo).update(Buffer.from(`${type} ${body.length}\0`)).update(body).digest("hex");
    if (h !== id) throw Object.assign(new Error("forged"), { forged: true });
    return body;
  };
  const configAt = (sha) => {
    let commit;
    try { git(["-C", top, "--no-replace-objects", "cat-file", "-e", `${sha}^{commit}`]); } catch { return { missing: true }; }
    try { commit = verified("commit", sha).toString("utf-8"); } catch (e) { return e.forged ? { forged: true } : { missing: true }; }
    const tree = /^tree ([0-9a-f]{40,64})\n/.exec(commit)?.[1];
    if (!tree) return { forged: true };
    let entries;
    try { entries = verified("tree", tree); } catch (e) { return e.forged ? { forged: true } : { missing: true }; }
    const len = sha.length / 2;
    let blob = null;
    for (let i = 0; i < entries.length;) {
      const sp = entries.indexOf(0x20, i), nul = entries.indexOf(0, sp);
      if (sp < 0 || nul < 0 || nul + 1 + len > entries.length) return { forged: true };
      const mode = entries.subarray(i, sp).toString(), name = entries.subarray(sp + 1, nul).toString("utf-8");
      if (name === ".platform-guardian.json" && /^100(644|755)$/.test(mode)) blob = entries.subarray(nul + 1, nul + 1 + len).toString("hex");
      i = nul + 1 + len;
    }
    if (!blob) return { config: null };
    let text;
    try { text = verified("blob", blob).toString("utf-8"); } catch (e) { return e.forged ? { forged: true } : { missing: true }; }
    try { return { config: JSON.parse(text) }; } catch { return { invalid: true }; }
  };
  let head;
  try { head = remoteSha("HEAD"); } catch { return fail("the origin remote can't be reached to confirm its reviewed configuration"); }
  if (!head) return fail("the origin remote reports no default branch");
  let at = { ...head }, got = configAt(head.sha);
  if (got.missing) return fail(`the reviewed commit ${head.sha.slice(0, 12)} of origin/${head.branch ?? "HEAD"} isn't fetched yet — run git fetch origin`);
  if (got.forged) return fail(`the local copy of origin/${head.branch ?? "HEAD"}'s reviewed commit ${head.sha.slice(0, 12)} doesn't match its hash (replaced or altered objects)`);
  if (got.invalid) return fail(`origin/${head.branch ?? "HEAD"}'s .platform-guardian.json is not valid JSON`);
  const central = typeof got.config?.centralBranch === "string" ? got.config.centralBranch.trim().replace(/^refs\/heads\//, "") : "";
  if (central && central !== head.branch) {
    if (!/^[A-Za-z0-9._\/-]+$/.test(central) || central.startsWith("-")) return fail(`the reviewed centralBranch ${JSON.stringify(central)} is not a branch name`);
    let c;
    try { c = remoteSha(`refs/heads/${central}`); } catch { return fail("the origin remote can't be reached to confirm its reviewed configuration"); }
    if (!c) return fail(`the reviewed centralBranch ${central} doesn't exist on origin`);
    at = c; got = configAt(c.sha);
    if (got.missing) return fail(`the reviewed commit ${c.sha.slice(0, 12)} of origin/${central} isn't fetched yet — run git fetch origin`);
    if (got.forged) return fail(`the local copy of origin/${central}'s reviewed commit ${c.sha.slice(0, 12)} doesn't match its hash (replaced or altered objects)`);
    if (got.invalid) return fail(`origin/${central}'s .platform-guardian.json is not valid JSON`);
  }
  const j = got.config?.jira;
  const source = { remote: url, branch: at.branch, commit: at.sha };
  if (!j || typeof j !== "object") return { ok: true, projects: {}, source };
  const projects = {};
  if (Array.isArray(j.projects)) for (const k of j.projects) { if (typeof k === "string") projects[k] = {}; }
  else if (j.projects && typeof j.projects === "object") for (const [k, v] of Object.entries(j.projects)) projects[k] = v && typeof v === "object" ? v : {};
  return { ok: true, projects, source };
}

/** The trusted authorisation as { projects, source } — or null when it can't be established (callers fail closed). */
export function jiraConfig(cwd, trust = {}) {
  try {
    const a = jiraAuthorization(cwd, trust);
    return a.ok ? { projects: a.projects, source: a.source } : null;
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

/**
 * 0.9.9 final validation: the Atlassian Remote MCP also offers generic execute-family tools —
 * executeRead / executeWrite / executeDestructive({ name, cloudId, inputs, responseFields?, view? }) —
 * which run any operation by name. The operation that runs is `name` and its arguments are `inputs`, so
 * that is what is classified, project-gated (D7) and transition-checked (D1). Anything else at the top
 * level, a missing name or non-object inputs can't be checked: denied (fail closed). The confirmation
 * still shows, and the sha still binds, the whole call as sent.
 */
const EXECUTE = /^execute(Read|Write|Destructive)$/;
const EXECUTE_KEYS = new Set(["name", "cloudId", "inputs", "responseFields", "view"]);
export function unwrapExecute(op, input) {
  if (!EXECUTE.test(op)) return { op, args: input, wrapped: false };
  const i = input ?? {};
  const extra = Object.keys(i).filter((k) => !EXECUTE_KEYS.has(k));
  const inputsOk = i.inputs === undefined || (i.inputs !== null && typeof i.inputs === "object" && !Array.isArray(i.inputs));
  if (typeof i.name !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(i.name) || extra.length > 0 || !inputsOk) {
    return { op, args: input, wrapped: true, invalid: typeof i.name !== "string" ? "it names no operation" : extra.length ? `it has argument(s) outside name, cloudId and inputs (${extra.join(", ")}), so what runs can't be determined` : !inputsOk ? "its inputs are not an object" : `${JSON.stringify(i.name)} is not an operation name` };
  }
  return { op: i.name, args: i.inputs ?? {}, wrapped: true, destructive: op === "executeDestructive", readOnly: op === "executeRead" };
}

/** The decision for one MCP tool call: { decision, reason } or null. */
export function decideTracker(tool, rawInput, ctx = {}) {
  const outer = operationOf(tool);
  const u = unwrapExecute(outer, rawInput);
  const deny = (why) => ({ decision: "deny", reason: `This Jira / Atlassian write was refused: ${why}. Nothing was sent.` });
  if (u.invalid) return deny(`${outer} can't be checked: ${u.invalid} (fail closed)`);
  const op = u.op;
  // A read is a read only when the operation is one; executeRead naming a write is judged as that write, and a
  // write or destructive tier is never a read, whatever its operation is called.
  if (u.wrapped && /^execute/i.test(op)) return deny(`${outer} names another execute tool (${op}), so what runs can't be determined (fail closed)`);
  if (READ.test(op) && (!u.wrapped || u.readOnly)) return null;
  const input = u.args;
  const sent = rawInput;
  const destructive = u.destructive === true || DESTRUCTIVE.test(op);
  const via = u.wrapped ? ` via ${outer}` : "";
  if (NO_PROMPT_MODES.has(ctx.mode)) return deny(`permission mode ${ctx.mode} shows no confirmation prompt, and every tracker write is the developer's own decision — switch to the default or auto mode (Shift+Tab) if you want it`);
  const texts = [JSON.stringify(sent ?? {}), ...strings(sent)];
  for (const [name, re] of SECRETS) if (texts.some((s) => re.test(s))) return deny(`the payload contains what looks like a secret (${name}); remove it`);
  if (texts.some((s) => INVISIBLE.test(s))) return deny("the payload contains invisible or bidirectional control characters, so what is shown could differ from what is sent; remove them");
  if (texts.some((s) => s.split(/\r?\n/).some((line) => LOCAL_PATH.test(line)))) return deny("the payload contains an absolute local path (a file on this machine means nothing to the ticket's readers and can expose the machine's layout); cite a repository-relative path instead");
  const refs = referencesOf(input);
  // Confluence only when the call names no Jira issue or project at all — a Jira reference is always project-gated.
  if (CONFLUENCE.test(op) && !/jira|issue/i.test(op) && refs.found.size === 0 && !refs.unreadable) {
    const shownC = JSON.stringify(sent ?? {}, null, 2);
    if (shownC.length > MAX_SHOWN) return deny(`the payload is ${shownC.length} characters, more than can be shown in full in the confirmation (${MAX_SHOWN}); shorten it`);
    return { decision: "ask", reason: [`ONO TRACKER WRITE — ${op}${via} (Confluence${destructive ? ", DESTRUCTIVE" : ""}) — not a Dev Plugin flow`, `Exactly this payload is sent (sha256 ${payloadSha(sent).slice(7, 23)}…):`, shownC, "Yes = send exactly this. No = nothing is sent."].join("\n") };
  }
  const project = projectOf(input);
  if (project === null) return deny("the Jira project it writes to can't be determined from the call (a single project key or issue key), so its authorisation can't be checked (fail closed)");
  let cfg = ctx.config, untrusted = null;
  if (cfg === undefined) {
    let a;
    try { a = jiraAuthorization(ctx.cwd ?? process.cwd(), ctx.trust ?? {}); } catch { a = { ok: false, reason: "the reviewed configuration can't be read" }; }
    if (a.ok) cfg = { projects: a.projects, source: a.source }; else { cfg = null; untrusted = a.reason; }
  }
  if (untrusted !== null) return deny(`the repository's Jira authorisation can't be established from its reviewed configuration: ${untrusted}. Jira authorisation is read only from .platform-guardian.json → "jira" as merged on the origin remote's reviewed branch — never from local changes, staged changes or unmerged commits (fail closed)`);
  const p = cfg?.projects?.[project];
  if (!p) return deny(`project ${project} is not authorised for writes from this repository. A team authorises it in .platform-guardian.json → "jira": { "projects": { "${project}": {} } }, merged through a reviewed pull request into the branch origin serves as reviewed${cfg?.source ? ` (read from origin/${cfg.source.branch} @ ${String(cfg.source.commit).slice(0, 12)})` : ""}; a local, staged or unmerged change never authorises it (owner decision D7: no write to an unconfigured project)`);
  // Review (final validation): every transition selector present must be a configured one; a status target
  // (targetStatus, status) resolves a transition the configuration never named — denied (D1).
  const i0 = input ?? {};
  if (i0.targetStatus !== undefined || i0.status !== undefined) return deny(`it moves ${project} work by status (${i0.targetStatus !== undefined ? "targetStatus" : "status"}), which resolves a workflow transition that isn't configured — only the configured transition id or name is sent (owner decision D1)`);
  const selectors = [];
  if (typeof i0.transition === "string" || typeof i0.transition === "number") selectors.push(String(i0.transition));
  else if (i0.transition && typeof i0.transition === "object") { if (i0.transition.id !== undefined) selectors.push(String(i0.transition.id)); if (i0.transition.name !== undefined) selectors.push(String(i0.transition.name)); if (i0.transition.id === undefined && i0.transition.name === undefined) selectors.push(""); }
  for (const k of ["transitionId", "transition_id"]) if (i0[k] !== undefined) selectors.push(String(i0[k]));
  const transitionId = selectors.length ? selectors.join(" / ") : undefined;
  if (/transition/i.test(op) || selectors.length > 0) {
    const allowed = configuredTransitions(p);
    if (selectors.length === 0 || selectors.some((s) => !allowed.has(s))) return deny(`transition ${JSON.stringify(transitionId ?? null)} is not a workflow transition configured for ${project} (.platform-guardian.json jira.projects.${project}.needs_info_transition / transitions) — transitions are never guessed (owner decision D1)`);
  }
  const shown = JSON.stringify(sent ?? {}, null, 2);
  if (shown.length > MAX_SHOWN) return deny(`the payload is ${shown.length} characters, more than can be shown in full in the confirmation (${MAX_SHOWN}); shorten it`);
  const assignee = input?.assignee_account_id ?? input?.assignee?.id ?? input?.assignee ?? input?.fields?.assignee?.accountId ?? input?.fields?.assignee?.id ?? input?.additional_fields?.assignee?.accountId;
  const lines = [
    `ONO TRACKER WRITE — ${op}${via} on ${input?.issueIdOrKey ?? input?.issueKey ?? project}${destructive ? " (DESTRUCTIVE: it removes or changes data permanently)" : ""}`,
    `Project ${project} — authorised for this repository in its reviewed .platform-guardian.json${cfg?.source ? ` (origin/${cfg.source.branch} @ ${String(cfg.source.commit).slice(0, 12)}, origin = ${cfg.source.remote})` : ""}.`,
    ...(assignee !== undefined ? [`Assignee: ${JSON.stringify(assignee)} — only the ticket's reporter or the project's configured QA owner; never a guess (D1).`] : []),
    ...(transitionId !== undefined ? [`Transition: ${transitionId} (configured for ${project}).`] : []),
    `Exactly this payload is sent (sha256 ${payloadSha(sent).slice(7, 23)}…); anything different asks again:`,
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
