/**
 * tracker-write-guard.test.ts — 0.9.9 Jira write guard (FR-S3; owner D1, D2, D6, D7).
 *
 * All Jira behaviour is tested with mocked MCP payloads; nothing calls Jira (D6).
 *
 *   J1  Every write is asked: the named Jira writes, comments, transitions, Confluence and generic
 *       writes. The prompt shows the operation, the target and the full payload with its sha256.
 *       Reads get no decision.
 *   J2  Denied:
 *       - bypass and dontAsk modes;
 *       - an unauthorised or undeterminable project;
 *       - a transition that isn't configured;
 *       - a secret or an absolute local path in the payload;
 *       - a payload too long to show in full.
 *   J3  Replay and integrity: the same payload is asked every time, never remembered; any edit
 *       changes the hash shown.
 *   J4  The hook script end to end, its fail-closed path, and its registration.
 *   J5  Jira writes from the shell (REST API, acli) are denied — they can't be checked.
 *
 *   node --no-warnings scripts/tracker-write-guard.test.ts
 */

import { spawnSync } from "child_process";
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
// @ts-ignore — plain ES module without types
import { decideTracker, payloadSha, projectOf } from "../hooks/lib/tracker-write-guard.mjs";
// @ts-ignore — plain ES module without types
import { decide } from "../hooks/lib/decision-call-guard.mjs";

const HERE = import.meta.dirname ?? __dirname;
const REPO_ROOT = dirname(HERE);
let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.log(`FAIL  ${name}${detail ? `  — ${detail}` : ""}`); }
}
// Fake credentials, assembled at run time so no secret-shaped literal sits in the source.
const FAKE_GH = ["gh", "p_", "abcdefghijklmnopqrstuvwxyz0123"].join("");
const FAKE_ATL = ["ATA", "TT3x", "FfGF0abcdefghijklmnopqrstuvwxyz"].join("");
const T = "mcp__claude_ai_Atlassian_MCP__";
const CFG = { projects: { YAMM: { needs_info_transition: { id: "31", name: "Needs Info" }, qa_owner: "5f1-qa" }, YSV: {} } };
const d = (op: string, input: unknown, ctx: Record<string, unknown> = {}) => decideTracker(`${T}${op}`, input, { config: CFG, ...ctx });
const dec = (op: string, input: unknown, ctx: Record<string, unknown> = {}) => d(op, input, ctx)?.decision ?? "none";

const CREATE = { cloudId: "c1", projectKey: "YSV", issueType: "Bug", summary: "Home: the Continue Watching row repeats the last item", description: "**Steps**\n1. Open Home\n2. Scroll to Continue Watching\n\n**Expected:** each item once\n**Actual:** the last item shows twice\n\nFound during YSV-430 on central branch develop @ 1a2b3c4." };
const COMMENT = { cloudId: "c1", issueIdOrKey: "YAMM-1248", commentBody: "The ticket states no expected result. Which should happen while a trailer plays?\n- Make add/remove wishlist work\n- Hide the option for trailers" };

/* J1 */
{
  for (const op of ["getJiraIssue", "searchJiraIssuesUsingJql", "lookupJiraAccountId", "getTransitionsForJiraIssue", "getVisibleJiraProjects", "atlassianUserInfo", "getAccessibleAtlassianResources", "fetch", "search", "getConfluencePage"]) {
    check(`J1 a read gets no decision: ${op}`, dec(op, { issueIdOrKey: "YAMM-1248" }) === "none");
  }
  const c = d("createJiraIssue", CREATE);
  check("J1 createJiraIssue is asked", c?.decision === "ask");
  check("J1 …showing the operation, the project, the full payload and its sha256", c?.reason.includes("ONO TRACKER WRITE — createJiraIssue on YSV") && c.reason.includes(JSON.stringify(CREATE, null, 2)) && c.reason.includes(payloadSha(CREATE).slice(7, 23)));
  check("J1 addCommentToJiraIssue is asked, with the comment in full", dec("addCommentToJiraIssue", COMMENT) === "ask" && d("addCommentToJiraIssue", COMMENT)!.reason.includes("Hide the option for trailers"));
  const assign = { issueIdOrKey: "YAMM-1248", fields: { assignee: { accountId: "5f1-qa" } } };
  check("J1 editJiraIssue is asked, naming the assignee", dec("editJiraIssue", assign) === "ask" && /Assignee: "5f1-qa"/.test(d("editJiraIssue", assign)!.reason));
  check("J1 the configured transition is asked", dec("transitionJiraIssue", { issueIdOrKey: "YAMM-1248", transition: { id: "31" } }) === "ask");
  for (const op of ["addWorklogToJiraIssue", "createIssueLink", "someFutureJiraWrite"]) check(`J1 any other (unknown or generic) write is asked: ${op}`, dec(op, { issueIdOrKey: "YSV-430", body: "x" }) === "ask");
  const del = d("deleteJiraIssue", { issueIdOrKey: "YSV-430" });
  check("J1 a destructive operation is asked and marked destructive", del?.decision === "ask" && /DESTRUCTIVE/.test(del.reason));
  check("J1 projectOf reads a project key or an issue key", projectOf({ projectKey: "YSV" }) === "YSV" && projectOf({ issueIdOrKey: "YAMM-1248" }) === "YAMM");
}

/* J2 */
{
  for (const mode of ["bypassPermissions", "dontAsk"]) check(`J2 ${mode}: every write is denied`, dec("createJiraIssue", CREATE, { mode }) === "deny" && dec("addCommentToJiraIssue", COMMENT, { mode }) === "deny");
  check("J2 a read is still undecided in bypass mode", dec("getJiraIssue", { issueIdOrKey: "YAMM-1248" }, { mode: "bypassPermissions" }) === "none");
  check("J2 D7: a project not authorised for this repository is denied", dec("createJiraIssue", { ...CREATE, projectKey: "ACME" }) === "deny" && /not authorised/.test(d("createJiraIssue", { ...CREATE, projectKey: "ACME" })!.reason));
  check("J2 D7: no configuration at all → denied", decideTracker(`${T}createJiraIssue`, CREATE, { config: null })?.decision === "deny");
  check("J2 a project that can't be determined is denied", dec("createJiraIssue", { ...CREATE, projectKey: undefined }) === "deny" && dec("executeWrite", { body: "x" }) === "deny");
  check("J2 two projects in one call can't be checked → denied", dec("createIssueLink", { inwardIssue: "YSV-1", outwardIssue: "ACME-2" }) === "deny");
  check("J2 a numeric issue id (project unknown) is denied", dec("addCommentToJiraIssue", { issueIdOrKey: "10023", commentBody: "x" }) === "deny");
  check("J2 D1: an unconfigured transition is denied", dec("transitionJiraIssue", { issueIdOrKey: "YAMM-1248", transition: { id: "41" } }) === "deny");
  check("J2 D1: a project with no configured transition denies every transition", dec("transitionJiraIssue", { issueIdOrKey: "YSV-430", transition: { id: "31" } }) === "deny");
  check("J2 a secret in the payload is denied", dec("addCommentToJiraIssue", { ...COMMENT, commentBody: `token: ${FAKE_GH}` }) === "deny");
  check("J2 an Atlassian API token is denied", dec("createJiraIssue", { ...CREATE, description: FAKE_ATL }) === "deny");
  for (const p of ["/Users/dana/app/log.txt", "/private/tmp/repro.json", "C:\\Users\\dana\\repro.json", "~/repro.json"]) check(`J2 an absolute local path is denied: ${p}`, dec("createJiraIssue", { ...CREATE, description: `see ${p}` }) === "deny");
  check("J2 a repository-relative path is fine", dec("createJiraIssue", { ...CREATE, description: "see docs/bugs/YSV-430/discoveries.json" }) === "ask");
  check("J2 a payload too long to show in full is denied", dec("createJiraIssue", { ...CREATE, description: "x".repeat(7000) }) === "deny");
}

/* JR independent review findings (0.9.9) */
{
  check("JR a numeric issue id next to an authorised projectKey is denied (project confusion)", dec("editJiraIssue", { issueIdOrKey: "10234", projectKey: "YSV", fields: { summary: "x" } }) === "deny");
  check("JR a lower-case issue key next to an authorised projectKey is denied", dec("editJiraIssue", { issueIdOrKey: "other-5", projectKey: "YSV" }) === "deny");
  check("JR a transition can't borrow another project's configuration", dec("transitionJiraIssue", { issueIdOrKey: "10234", projectKey: "YAMM", transition: { id: "31" } }) === "deny");
  check("JR an object-form issue reference to another project is read (two projects → denied)", dec("createIssueLink", { inwardIssue: { key: "YSV-1" }, outwardIssue: { key: "OTHER-9" } }) === "deny");
  check("JR a double-quoted secret assignment inside a string is caught", dec("addCommentToJiraIssue", { issueIdOrKey: "YSV-1", commentBody: 'api_key = "abcdefghijklmnopqrstuvwx"' }) === "deny");
  check("JR a local path at the start of a line is caught", dec("addCommentToJiraIssue", { issueIdOrKey: "YSV-1", commentBody: "Repro log:\n/Users/dana/log.txt" }) === "deny");
  check("JR a file:// URL to a local path is caught", dec("addCommentToJiraIssue", { issueIdOrKey: "YSV-1", commentBody: "see file:///Users/dana/x.png" }) === "deny");
  check("JR connecting the Atlassian MCP (authenticate) gets no decision", dec("authenticate", {}) === "none" && dec("complete_authentication", { code: "x" }) === "none");
  const conf = d("createConfluencePage", { spaceId: "123", title: "Notes", body: "x" });
  check("JR a Confluence write is asked with its payload (not a Jira project gate)", conf?.decision === "ask" && /Confluence/.test(conf.reason));
  check("JR …and denied in bypass mode", dec("createConfluencePage", { spaceId: "1" }, { mode: "bypassPermissions" }) === "deny");
}

/* J3 replay and integrity */
{
  check("J3 the same payload is asked again — never remembered", dec("createJiraIssue", CREATE) === "ask" && dec("createJiraIssue", CREATE) === "ask");
  check("J3 the hash binds the content: any edit changes it", payloadSha(CREATE) !== payloadSha({ ...CREATE, summary: `${CREATE.summary}.` }));
  check("J3 key order doesn't change the hash", payloadSha({ a: 1, b: 2 }) === payloadSha({ b: 2, a: 1 }));
}

/* J4 the hook end to end */
{
  const hook = join(REPO_ROOT, "hooks", "confirm-tracker-writes.sh");
  const t = mkdtempSync(join(tmpdir(), "tw-"));
  spawnSync("git", ["init", "-q", t]);
  writeFileSync(join(t, ".platform-guardian.json"), JSON.stringify({ centralBranch: "develop", jira: { projects: { YSV: {} } } }));
  const run = (tool: string, input: unknown, extra: Record<string, unknown> = {}) =>
    spawnSync("bash", [hook], { input: JSON.stringify({ tool_name: tool, tool_input: input, cwd: t, ...extra }), encoding: "utf-8", env: { ...process.env, CLAUDE_PLUGIN_ROOT: REPO_ROOT } });
  const decision = (o: string) => { try { return JSON.parse(o).hookSpecificOutput?.permissionDecision ?? "none"; } catch { return "unparsable"; } };
  check("J4 hook: a write to the authorised project is asked", decision(run(`${T}createJiraIssue`, CREATE).stdout) === "ask");
  check("J4 hook: the repository's .platform-guardian.json decides (ACME is not in it)", decision(run(`${T}createJiraIssue`, { ...CREATE, projectKey: "ACME" }).stdout) === "deny");
  check("J4 hook: a read is {}", run(`${T}getJiraIssue`, { issueIdOrKey: "YSV-1" }).stdout.trim() === "{}");
  check("J4 hook: bypass mode denies", decision(run(`${T}createJiraIssue`, CREATE, { permission_mode: "bypassPermissions" }).stdout) === "deny");
  if (process.platform !== "win32") {
    const bin = mkdtempSync(join(tmpdir(), "tw-nonode-"));
    for (const tool of ["bash", "cat", "tr", "sed", "grep"]) {
      const at = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf-8" }).stdout.trim();
      if (at.startsWith("/")) symlinkSync(at, join(bin, tool));
    }
    const run2 = (tool: string) => spawnSync(join(bin, "bash"), [hook], { input: JSON.stringify({ tool_name: tool, tool_input: CREATE }), encoding: "utf-8", env: { PATH: bin, CLAUDE_PLUGIN_ROOT: REPO_ROOT } });
    check("J4 without Node.js a write is denied (fail closed)", decision(run2(`${T}createJiraIssue`).stdout) === "deny", run2(`${T}createJiraIssue`).stdout);
    check("J4 …and a read still passes", run2(`${T}getJiraIssue`).stdout.trim() === "");
    const forged = spawnSync(join(bin, "bash"), [hook], { input: JSON.stringify({ tool_name: `${T}createJiraIssue`, tool_input: { ...CREATE, tool_name: "getX" } }), encoding: "utf-8", env: { PATH: bin, CLAUDE_PLUGIN_ROOT: REPO_ROOT } });
    check("J4 review: a payload naming a second tool_name is denied without Node.js (never read as a read)", decision(forged.stdout) === "deny", forged.stdout);
  }
  const reg = JSON.parse(readFileSync(join(REPO_ROOT, "hooks", "confirm-tracker-writes.json"), "utf-8"));
  const matcher = new RegExp(`^(?:${reg.hooks.PreToolUse[0].matcher})$`);
  check("J4 the matcher covers the Atlassian MCP tools", [`${T}createJiraIssue`, "mcp__atlassian__editJiraIssue", "mcp__jira__create_issue", "mcp__plugin_x_confluence__updatePage"].every((n) => matcher.test(n)) && !matcher.test("Bash") && !matcher.test("mcp__figma__get_file"));
  check("J4 plugin.json registers it", readFileSync(join(REPO_ROOT, ".claude-plugin", "plugin.json"), "utf-8").includes("./hooks/confirm-tracker-writes.json"));
}

/* J5 Jira writes from the shell */
{
  const D = (c: string, mode?: string) => decide(c, REPO_ROOT, { cwd: REPO_ROOT, mode })?.decision ?? "none";
  for (const c of [
    "curl -X POST https://acme.atlassian.net/rest/api/3/issue -d @issue.json",
    "curl -s -H 'Content-Type: application/json' --data '{\"body\":\"x\"}' https://acme.atlassian.net/rest/api/2/issue/YSV-1/comment",
    "http PUT acme.atlassian.net/rest/api/3/issue/YSV-1 fields:='{}'",
    "acli jira workitem create --project YSV --summary x",
    "acli jira workitem transition --key YSV-1 --status Done",
    "curl --json '{\"body\":1}' https://acme.atlassian.net/rest/api/3/issue/YSV-1/comment",
    "curl -T issue.json https://acme.atlassian.net/rest/api/3/issue",
    "wget --post-data='{}' https://acme.atlassian.net/rest/api/3/issue",
    "curl -X POST https://api.atlassian.com/ex/jira/abc-cloud/rest/api/3/issue -d @i.json",
    "FOO=1 /usr/bin/curl -X DELETE https://acme.atlassian.net/rest/api/3/issue/YSV-1",
  ]) check(`J5 denied: ${c.slice(0, 60)}`, D(c) === "deny", D(c));
  for (const c of [
    'git commit -m "docs: explain why acli jira workitem create is denied"',
    'grep -rn "acli jira workitem create" docs/',
    "curl -s -G https://acme.atlassian.net/rest/api/3/search -d jql=project=YSV",
  ]) check(`J5 review: a mention or a read is not denied: ${c.slice(0, 60)}`, D(c) !== "deny", D(c));
  for (const c of ["curl https://acme.atlassian.net/rest/api/3/issue/YSV-1", "acli jira workitem view YSV-1", "curl -X POST https://api.example.com/x -d 1"]) check(`J5 not a Jira write: ${c.slice(0, 60)}`, D(c) !== "deny", D(c));
}

// EX — 0.9.9 final validation: the live connector's generic execute-family tools run an operation by name.
{
  const X = (tool: string, input: unknown, ctx: Record<string, unknown> = {}) => d(tool, input, ctx);
  const XD = (tool: string, input: unknown, ctx: Record<string, unknown> = {}) => X(tool, input, ctx)?.decision ?? "none";
  check("EX1 executeRead of a read operation gets no decision (reads are never asked)", XD("executeRead", { name: "listJiraIssueTransitions", cloudId: "c1", inputs: { issueIdOrKey: "YSV-1" } }) === "none");
  check("EX1 executeRead of discover-listed reads (listJiraProjects) gets no decision", XD("executeRead", { name: "listJiraProjects", cloudId: "c1", inputs: {} }) === "none");
  const link = X("executeWrite", { name: "createIssueLink", cloudId: "c1", inputs: { inwardIssue: "YSV-1", outwardIssue: "YSV-2" } });
  check("EX2 executeWrite to an authorised project is asked, naming the operation it runs and the whole call", link?.decision === "ask" && /createIssueLink via executeWrite on YSV/.test(link.reason) && link.reason.includes('"name": "createIssueLink"'), link?.reason);
  check("EX3 D7: executeWrite to an unauthorised project is denied", XD("executeWrite", { name: "createJiraIssue", cloudId: "c1", inputs: { projectKey: "CLIENT", summary: "s", issueType: "Bug" } }) === "deny");
  check("EX4 D1: executeWrite of an unconfigured transition is denied", XD("executeWrite", { name: "transitionJiraIssue", cloudId: "c1", inputs: { issueIdOrKey: "YAMM-1", transition: { id: "99" } } }) === "deny");
  check("EX4 D1: executeWrite of the configured transition is asked", XD("executeWrite", { name: "transitionJiraIssue", cloudId: "c1", inputs: { issueIdOrKey: "YAMM-1", transition: { id: "31" } } }) === "ask");
  check("EX5 a key outside name/cloudId/inputs (an authorised key beside other inputs) is denied, not asked", XD("executeWrite", { name: "createJiraIssue", cloudId: "c1", projectKey: "YSV", inputs: { projectKey: "CLIENT" } }) === "deny");
  check("EX5 an extra key is denied even when the inputs alone would be authorised", XD("executeWrite", { name: "createIssueLink", cloudId: "c1", projectKey: "CLIENT", inputs: { inwardIssue: "YSV-1", outwardIssue: "YSV-2" } }) === "deny");
  check("EX5 non-object inputs are denied even for a Confluence operation (no project gate)", XD("executeWrite", { name: "createConfluencePage", cloudId: "c1", inputs: "x" }) === "deny" && XD("executeWrite", { name: "createConfluencePage", cloudId: "c1", inputs: ["x"] }) === "deny");
  check("EX5 no operation name, or non-object inputs → denied", XD("executeWrite", { cloudId: "c1", inputs: { issueIdOrKey: "YSV-1" } }) === "deny" && XD("executeWrite", { name: "createJiraIssue", cloudId: "c1", inputs: "x" }) === "deny" && XD("executeWrite", { name: "a b", cloudId: "c1", inputs: {} }) === "deny");
  check("EX6 executeRead naming a write is judged as that write (D7 still applies)", XD("executeRead", { name: "createJiraIssue", cloudId: "c1", inputs: { projectKey: "CLIENT" } }) === "deny" && XD("executeRead", { name: "addOrEditJiraIssueComment", cloudId: "c1", inputs: { issueIdOrKey: "YSV-1", commentBody: "x" } }) === "ask");
  const del = X("executeDestructive", { name: "deleteJiraIssue", cloudId: "c1", inputs: { issueIdOrKey: "YSV-1" } });
  check("EX7 executeDestructive is asked and marked destructive", del?.decision === "ask" && /DESTRUCTIVE/.test(del.reason));
  const mv = X("executeDestructive", { name: "bulkMoveJiraIssues", cloudId: "c1", inputs: { issueIdOrKey: "YSV-1" } });
  check("EX7 executeDestructive is marked destructive whatever the operation is called", mv?.decision === "ask" && /DESTRUCTIVE/.test(mv.reason));
  const c1 = X("executeWrite", { name: "createIssueLink", cloudId: "c1", inputs: { inwardIssue: "YSV-1", outwardIssue: "YSV-2" } })!.reason, c2 = X("executeWrite", { name: "createIssueLink", cloudId: "c2", inputs: { inwardIssue: "YSV-1", outwardIssue: "YSV-2" } })!.reason;
  check("EX10 the sha binds the whole call, the site included", /sha256 ([0-9a-f]{16})/.exec(c1)![1] !== /sha256 ([0-9a-f]{16})/.exec(c2)![1]);
  check("EX8 secrets and local paths inside inputs are still denied", XD("executeWrite", { name: "addOrEditJiraIssueComment", cloudId: "c1", inputs: { issueIdOrKey: "YSV-1", commentBody: `token: ${FAKE_GH}` } }) === "deny" && XD("executeWrite", { name: "addOrEditJiraIssueComment", cloudId: "c1", inputs: { issueIdOrKey: "YSV-1", commentBody: "/Users/dana/x" } }) === "deny");
  check("EX9 dontAsk denies executeWrite too", XD("executeWrite", { name: "createIssueLink", cloudId: "c1", inputs: { inwardIssue: "YSV-1", outwardIssue: "YSV-2" } }, { mode: "dontAsk" }) === "deny");
  const a1 = X("executeWrite", { name: "createIssueLink", cloudId: "c1", inputs: { inwardIssue: "YSV-1", outwardIssue: "YSV-2" } })!.reason, a2 = X("executeWrite", { name: "createIssueLink", cloudId: "c1", inputs: { inwardIssue: "YSV-1", outwardIssue: "YSV-3" } })!.reason;
  check("EX10 the sha binds the whole call: a changed input is a different confirmation", /sha256 ([0-9a-f]{16})/.exec(a1)![1] !== /sha256 ([0-9a-f]{16})/.exec(a2)![1]);
  const live = X("editJiraIssue", { cloudId: "c1", issueIdOrKey: "YAMM-1", assignee: { id: "5f1-qa" } });
  check("EX11 the live editJiraIssue assignee shape ({id}) is named in the confirmation", live?.decision === "ask" && /Assignee: "5f1-qa"/.test(live.reason), live?.reason);
}

// RV — final-validation independent review: each reproduced input now gets the mandatory deny (or no decision for a read).
{
  const XD = (tool: string, input: unknown) => d(tool, input)?.decision ?? "none";
  check("RV1 D1: targetStatus beside a configured transition id is denied", XD("transitionJiraIssue", { issueIdOrKey: "YAMM-1", transition: { id: "31" }, targetStatus: { name: "Done" } }) === "deny");
  check("RV1 D1: a targetStatus alone is denied", XD("transitionJiraIssue", { issueIdOrKey: "YAMM-1", targetStatus: { name: "Needs Info" } }) === "deny");
  check("RV1 D1: an unconfigured transition name beside the configured id is denied", XD("transitionJiraIssue", { issueIdOrKey: "YAMM-1", transition: { id: "31", name: "Done" } }) === "deny");
  check("RV1 D1: the configured transition name is asked", XD("transitionJiraIssue", { issueIdOrKey: "YAMM-1", transition: { name: "Needs Info" } }) === "ask");
  check("RV1 D1: a status change under any operation name is denied", XD("setIssueStatus", { issueIdOrKey: "YAMM-1", status: "Done" }) === "deny");
  check("RV2 a write or destructive tier naming a read-looking operation is never a read", XD("executeDestructive", { name: "getJiraIssue", cloudId: "c1", inputs: { issueIdOrKey: "CLIENT-1" } }) === "deny" && XD("executeWrite", { name: "readAndArchive", cloudId: "c1", inputs: { issueIdOrKey: "YSV-1" } }) === "ask");
  check("RV3 a nested execute call is denied", XD("executeWrite", { name: "executeWrite", cloudId: "c1", inputs: { name: "createJiraIssue", projectKey: "YSV", inputs: { projectKey: "CLIENT" } } }) === "deny");
  check("RV3 a nested execute call is denied even when its inner call names an authorised project", XD("executeWrite", { name: "executeWrite", cloudId: "c1", inputs: { name: "createIssueLink", inputs: { inwardIssue: "YSV-1", outwardIssue: "YSV-2" } } }) === "deny");
  check("RV5 a page-named operation carrying a Jira issue reference is project-gated", XD("executeWrite", { name: "updatePage", cloudId: "c1", inputs: { issueIdOrKey: "CLIENT-1" } }) === "deny");
  check("RV4 D7 sees every reference: an issue list in another project", XD("executeWrite", { name: "bulkEditJiraIssues", cloudId: "c1", inputs: { projectKey: "YSV", issueIdsOrKeys: ["CLIENT-5"] } }) === "deny");
  check("RV4 D7: a target project", XD("moveJiraIssues", { issueIdOrKey: "YSV-1", targetProjectKey: "CLIENT" }) === "deny");
  check("RV4 D7: a rank anchor in another project", XD("editJiraIssue", { cloudId: "c1", issueIdOrKey: "YSV-1", rankAfterIssue: "CLIENT-2" }) === "deny");
  check("RV4 D7: a project in a fields list", XD("createJiraIssue", { ...CREATE, fields: [{ name: "Project", value: { key: "CLIENT" } }] }) === "deny" && XD("createJiraIssue", { ...CREATE, fields: [{ project: { key: "CLIENT" } }] }) === "deny");
  check("RV4 a legitimate fields list (a custom field by key, an assignee) is still asked", XD("editJiraIssue", { cloudId: "c1", issueIdOrKey: "YSV-1", fields: [{ key: "customfield_10016", value: 3 }, { name: "Assignee", value: { id: "abc123" } }] }) === "ask");
  check("RV4 the issue type is not mistaken for an issue reference", XD("createJiraIssue", CREATE) === "ask");
  check("RV5 a Confluence-looking name carrying a Jira reference is project-gated", XD("executeWrite", { name: "updateIssuePage", cloudId: "c1", inputs: { issueIdOrKey: "CLIENT-1" } }) === "deny" && XD("setIssueSpace", { issueIdOrKey: "CLIENT-1" }) === "deny");
  check("RV5 a real Confluence write (no Jira reference) is still asked", XD("createConfluencePage", { cloudId: "c1", spaceId: "123", title: "t", body: "b" }) === "ask");
  for (const s of ["<code>/Users/dana/x</code>", "**/Users/dana/x", "a,/Users/dana/x", "[log](/home/dana/x)"]) check(`RV6 a local path after punctuation is denied: ${s}`, XD("addOrEditJiraIssueComment", { cloudId: "c1", issueIdOrKey: "YSV-1", commentBody: s }) === "deny");
  check("RV6 a repository-relative path is not mistaken for a local one", XD("addOrEditJiraIssueComment", { cloudId: "c1", issueIdOrKey: "YSV-1", commentBody: "see src/Users/list.ts and docs/home/x.md" }) === "ask");
  check("RV7 bidirectional or zero-width controls are denied (what is shown must be what is sent)", XD("addOrEditJiraIssueComment", { cloudId: "c1", issueIdOrKey: "YSV-1", commentBody: "ok \u202Egnp.exe" }) === "deny" && XD("addOrEditJiraIssueComment", { cloudId: "c1", issueIdOrKey: "YSV-1", commentBody: "a\u200Bb" }) === "deny");
  check("RV8 atlassianHome is a read", XD("atlassianHome", {}) === "none");
}

console.log(failures === 0 ? "\nall tracker-write-guard checks passed" : `\n${failures} tracker-write-guard check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
