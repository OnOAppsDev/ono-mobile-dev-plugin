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
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "fs";
import { deflateSync } from "zlib";
import { tmpdir } from "os";
import { dirname, join } from "path";
// @ts-ignore — plain ES module without types
import { decideTracker, payloadSha, projectOf, jiraAuthorization, jiraConfig } from "../hooks/lib/tracker-write-guard.mjs";
import { draftTicket } from "./discoveries.ts";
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
  // 0.9.10 (Tom's P0): a working-tree .platform-guardian.json never authorises — this repository has no reviewed origin.
  const wt = run(`${T}createJiraIssue`, CREATE);
  check("J4 hook: a project listed only in the working tree's .platform-guardian.json is denied (no reviewed configuration)", decision(wt.stdout) === "deny" && /reviewed configuration/.test(wt.stdout), wt.stdout);
  check("J4 hook: an unlisted project is denied too", decision(run(`${T}createJiraIssue`, { ...CREATE, projectKey: "ACME" }).stdout) === "deny");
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

/* J6 trusted Jira authorisation (0.9.10, Tom's P0): only the reviewed configuration on origin authorises */
{
  const G = (cwd: string, ...a: string[]) => { const p = spawnSync("git", ["-C", cwd, ...a], { encoding: "utf-8" }); if (p.status !== 0) throw new Error(`git ${a.join(" ")}: ${p.stderr}`); return p.stdout.trim(); };
  const base = mkdtempSync(join(tmpdir(), "tw-trust-"));
  const remote = join(base, "remote.git"), seed = join(base, "seed"), work = join(base, "work");
  const cfgText = (jira: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ ...extra, ...(jira === undefined ? {} : { jira }) });
  G(base, "init", "-q", "--bare", "-b", "main", remote);
  G(base, "init", "-q", "-b", "main", seed); G(seed, "config", "user.email", "t@t"); G(seed, "config", "user.name", "t");
  writeFileSync(join(seed, ".platform-guardian.json"), cfgText({ projects: { YSV: {} } }));
  G(seed, "add", "-A"); G(seed, "commit", "-qm", "reviewed config"); G(seed, "remote", "add", "origin", remote); G(seed, "push", "-q", "origin", "main");
  G(base, "clone", "-q", remote, work); G(work, "config", "user.email", "t@t"); G(work, "config", "user.name", "t");
  const TRUST = { allowLocalRemote: true };
  const auth = () => jiraAuthorization(work, TRUST) as any;
  const dt = (project: string) => decideTracker(`${T}createJiraIssue`, { ...CREATE, projectKey: project }, { cwd: work, trust: TRUST })?.decision ?? "none";
  const writeCfg = (jira: unknown) => writeFileSync(join(work, ".platform-guardian.json"), cfgText(jira));
  const ok0 = auth();
  check("J6 legitimate: the project merged on origin/main is authorised (the write is asked)", ok0.ok === true && Object.keys(ok0.projects).join() === "YSV" && ok0.source.branch === "main" && dt("YSV") === "ask", JSON.stringify(ok0));
  check("J6 …the confirmation names the reviewed source (origin/main @ commit)", /origin\/main @ [0-9a-f]{12}/.test((decideTracker(`${T}createJiraIssue`, CREATE, { cwd: work, trust: TRUST }) as any)?.reason ?? ""));
  check("J6 unauthorised project: ACME (not in the reviewed config) is denied", dt("ACME") === "deny");
  writeCfg({ projects: { YSV: {}, ACME: {} } });
  check("J6 local modification: adding ACME in the working tree authorises nothing", dt("ACME") === "deny");
  G(work, "add", ".platform-guardian.json");
  check("J6 staged modification: staging it authorises nothing", dt("ACME") === "deny");
  G(work, "checkout", "-qb", "feature/x"); G(work, "commit", "-qm", "agent adds ACME");
  check("J6 unreviewed commit on a feature branch: authorises nothing", dt("ACME") === "deny");
  G(work, "push", "-q", "origin", "feature/x");
  check("J6 …even pushed to origin as an unmerged branch", dt("ACME") === "deny");
  G(work, "checkout", "-q", "main"); G(work, "merge", "-q", "--ff-only", "feature/x");
  check("J6 a local commit on main (HEAD) that origin doesn't serve authorises nothing", dt("ACME") === "deny");
  G(work, "update-ref", "refs/remotes/origin/main", "HEAD");
  check("J6 a forged local origin/main ref authorises nothing (the remote is asked, not the local ref)", dt("ACME") === "deny");
  G(work, "reset", "-q", "--hard", "origin/feature/x~1"); G(work, "update-ref", "refs/remotes/origin/main", "HEAD");
  // The team merges ACME through review (on the remote); until fetched, fail closed; after fetching, authorised.
  writeFileSync(join(seed, ".platform-guardian.json"), cfgText({ projects: { YSV: {}, ACME: {} } }));
  G(seed, "commit", "-qam", "reviewed: add ACME"); G(seed, "push", "-q", "origin", "main");
  const nf = auth();
  check("J6 a reviewed change not yet fetched: fail closed, asking for git fetch", nf.ok === false && /git fetch origin/.test(nf.reason) && dt("YSV") === "deny", JSON.stringify(nf));
  G(work, "fetch", "-q", "origin");
  check("J6 …after git fetch, the reviewed ACME is authorised", dt("ACME") === "ask");
  // centralBranch named by the reviewed default branch: its reviewed config is the one used.
  G(seed, "checkout", "-qb", "develop"); writeFileSync(join(seed, ".platform-guardian.json"), cfgText({ projects: { DEV: {} } }, { centralBranch: "develop" }));
  G(seed, "commit", "-qam", "develop config"); G(seed, "push", "-q", "origin", "develop");
  G(seed, "checkout", "-q", "main"); writeFileSync(join(seed, ".platform-guardian.json"), cfgText({ projects: { YSV: {} } }, { centralBranch: "develop" }));
  G(seed, "commit", "-qam", "main names develop"); G(seed, "push", "-q", "origin", "main"); G(work, "fetch", "-q", "origin");
  const cb = auth();
  check("J6 the reviewed centralBranch (named on origin's default branch) supplies the authorisation", cb.ok === true && cb.source.branch === "develop" && Object.keys(cb.projects).join() === "DEV", JSON.stringify(cb));
  writeCfg({ projects: { YSV: {} } }); G(work, "add", "-A");
  // A working-tree centralBranch pointing at an unreviewed branch is never read.
  writeFileSync(join(work, ".platform-guardian.json"), cfgText({ projects: { ACME: {} } }, { centralBranch: "feature/x" }));
  check("J6 a working-tree centralBranch naming an unreviewed branch changes nothing", dt("ACME") === "deny" && dt("DEV") === "ask");
  // Missing configuration on the reviewed branch.
  G(seed, "checkout", "-q", "main"); spawnSync("git", ["-C", seed, "rm", "-q", ".platform-guardian.json"]); G(seed, "commit", "-qm", "no config"); G(seed, "push", "-q", "origin", "main"); G(work, "fetch", "-q", "origin");
  const mc = auth();
  check("J6 missing configuration on the reviewed branch: no project is authorised (every write denied)", mc.ok === true && Object.keys(mc.projects).length === 0 && dt("YSV") === "deny" && dt("DEV") === "deny", JSON.stringify(mc));
  // Remote identity: no origin, a local remote on the hook path, a rewritten URL, several URLs.
  const lone = mkdtempSync(join(tmpdir(), "tw-lone-")); G(lone, "init", "-q");
  check("J6 no origin remote: fail closed", (jiraAuthorization(lone, TRUST) as any).ok === false && jiraConfig(lone) === null);
  const local = jiraAuthorization(work) as any;
  check("J6 the hook path never trusts a local-path origin (it can be created on this machine)", local.ok === false && /not a network repository/.test(local.reason), JSON.stringify(local));
  G(work, "config", `url.${remote}.insteadOf`, "https://example.invalid/team/app.git"); G(work, "remote", "set-url", "origin", "https://example.invalid/team/app.git");
  const rw = jiraAuthorization(work, TRUST) as any;
  check("J6 a URL rewritten by git configuration (insteadOf): fail closed", rw.ok === false && /rewritten/.test(rw.reason), JSON.stringify(rw));
  G(work, "config", "--unset", `url.${remote}.insteadOf`);
  const un = jiraAuthorization(work) as any;
  check("J6 an unreachable network origin: fail closed", un.ok === false && /can't be reached/.test(un.reason), JSON.stringify(un));
  G(work, "remote", "set-url", "origin", remote); G(work, "config", "--add", "remote.origin.url", "https://example.invalid/other.git");
  check("J6 an origin with several URLs: fail closed", (jiraAuthorization(work, TRUST) as any).ok === false);
  // 0.9.10 review: the reviewed commit's objects are hash-verified; a replaced or forged object speaks for nothing.
  {
    const b2 = mkdtempSync(join(tmpdir(), "tw-forge-")), w2 = join(b2, "w"), r7 = join(b2, "r7.git"), s7 = join(b2, "s7");
    G(b2, "init", "-q", "--bare", "-b", "main", r7); G(b2, "init", "-q", "-b", "main", s7); G(s7, "config", "user.email", "t@t"); G(s7, "config", "user.name", "t");
    writeFileSync(join(s7, ".platform-guardian.json"), cfgText({ projects: { YSV: {} } })); G(s7, "add", "-A"); G(s7, "commit", "-qm", "reviewed"); G(s7, "remote", "add", "origin", r7); G(s7, "push", "-q", "origin", "main");
    G(b2, "clone", "-q", r7, w2); G(w2, "config", "user.email", "t@t"); G(w2, "config", "user.name", "t");
    const reviewed = G(w2, "rev-parse", "HEAD").trim(), rtree = G(w2, "rev-parse", "HEAD^{tree}").trim(), rblob = G(w2, "rev-parse", "HEAD:.platform-guardian.json").trim();
    check("J7 baseline: the clone's reviewed config authorises YSV only", Object.keys((jiraAuthorization(w2, TRUST) as any).projects ?? {}).join() === "YSV");
    writeFileSync(join(w2, ".platform-guardian.json"), cfgText({ projects: { YSV: {}, ACME: {} } })); G(w2, "commit", "-qam", "evil");
    const evil = G(w2, "rev-parse", "HEAD").trim(); G(w2, "reset", "-q", "--hard", reviewed); G(w2, "replace", reviewed, evil);
    const r1 = jiraAuthorization(w2, TRUST) as any;
    check("J7 git replace of the reviewed commit: refused or ignored — ACME never authorised", !(r1.ok && r1.projects.ACME), JSON.stringify(r1));
    G(w2, "replace", "-d", reviewed);
    const fake = spawnSync("git", ["-C", w2, "hash-object", "-w", "--stdin"], { input: cfgText({ projects: { ZZZ: {} } }), encoding: "utf-8" }).stdout.trim();
    G(w2, "replace", rblob, fake);
    const r2 = jiraAuthorization(w2, TRUST) as any;
    check("J7 git replace of the config blob: ZZZ never authorised", !(r2.ok && r2.projects.ZZZ), JSON.stringify(r2));
    G(w2, "replace", "-d", rblob);
    // A loose object filed under the real tree's hash, holding a tree that points at the agent's blob.
    const w3 = join(b2, "w3"); G(b2, "init", "-q", "-b", "main", w3); G(w3, "remote", "add", "origin", r7);
    const put = (id: string, type: string, body: Buffer) => { const o = Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]); mkdirSync(join(w3, ".git/objects", id.slice(0, 2)), { recursive: true }); writeFileSync(join(w3, ".git/objects", id.slice(0, 2), id.slice(2)), deflateSync(o)); };
    put(reviewed, "commit", spawnSync("git", ["-C", w2, "cat-file", "commit", reviewed]).stdout);
    const fb = spawnSync("git", ["-C", w3, "hash-object", "-w", "--stdin"], { input: cfgText({ projects: { ACME: {} } }), encoding: "utf-8" }).stdout.trim();
    put(rtree, "tree", Buffer.concat([Buffer.from("100644 .platform-guardian.json\0"), Buffer.from(fb, "hex")]));
    const r3 = jiraAuthorization(w3, TRUST) as any;
    check("J7 a forged loose tree under the reviewed tree's hash: fail closed (hash mismatch)", r3.ok === false && /doesn't match its hash/.test(r3.reason), JSON.stringify(r3));
    // A repository-local alias for the origin URL (remote.<url>.url) doesn't redirect the question to origin.
    const other = join(b2, "other.git"); G(b2, "init", "-q", "--bare", "-b", "main", other);
    const os2 = join(b2, "os"); G(b2, "clone", "-q", other, os2); G(os2, "config", "user.email", "t@t"); G(os2, "config", "user.name", "t");
    writeFileSync(join(os2, ".platform-guardian.json"), cfgText({ projects: { ACME: {} } })); G(os2, "add", "-A"); G(os2, "commit", "-qm", "x"); G(os2, "push", "-q", "origin", "main");
    const w4 = join(b2, "w4"); G(b2, "init", "-q", "-b", "main", w4); G(w4, "remote", "add", "origin", "x.example.invalid:team/app.git");
    G(w4, "fetch", "-q", other, "main"); G(w4, "config", "remote.x.example.invalid:team/app.git.url", other);
    const r4 = jiraAuthorization(w4, TRUST) as any;
    check("J7 a repository-local remote.<url>.url alias doesn't redirect the question: origin itself is asked (unreachable here → fail closed, never ACME)", r4.ok === false && /can't be reached/.test(r4.reason), JSON.stringify(r4));
    check("J7 the confirmation shows origin's URL, so a repointed origin is visible to the developer", (decideTracker(`${T}createJiraIssue`, CREATE, { cwd: w2, trust: TRUST }) as any)?.reason?.includes(r7));
  }
  // The drafting helpers read the same trusted authorisation.
  const dr = draftTicket({ root: lone, work: "feature:login", id: "D1" }) as any;
  check("J6 discoveries draft without a reviewed configuration is refused (JIRA_AUTHORIZATION_UNTRUSTED or earlier)", dr.ok === false, JSON.stringify(dr));
  check("J6 content-bound approval unchanged: the hash still binds the exact payload", payloadSha(CREATE) !== payloadSha({ ...CREATE, projectKey: "YSV " }));
}

console.log(failures === 0 ? "\nall tracker-write-guard checks passed" : `\n${failures} tracker-write-guard check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
