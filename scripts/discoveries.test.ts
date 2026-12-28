/**
 * discoveries.test.ts — 0.9.9 Bug Discovery (FR-B1–B8; Ekaterina's YSV-430 proposal; owner D5/D6/D7).
 *
 * Jira is mocked: the duplicate search's results and the created key are given, and each payload goes
 * through the tracker guard's decision (D6).
 *
 *   B1  The YSV-430 replay: a defect found while verifying a bug.
 *       - Reproduced on the central branch, at a commit the helper verifies, so it is pre_existing.
 *       - Duplicate search: up to 3 candidates; the person picks none.
 *       - One guarded create, in the QA standard.
 *       - The key is recorded, and listed for the QA handoff and the PR.
 *   B1' Without central-branch evidence it is never pre-existing. A commit that isn't on the central
 *       branch, or another branch, is refused.
 *   R   Regression vs pre-existing: not reproduced on the central branch is a regression, fixed here,
 *       never ticketed.
 *   B3  The same flow in Feature work (docs/reviews/<feature>/discoveries.json), no scope change.
 *   I   Integrity: a different payload or a second link is refused; a duplicate pick must be a
 *       candidate; the expected result is never invented.
 *
 *   node --no-warnings scripts/discoveries.test.ts
 */

import { spawnSync } from "child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { addDiscovery, discoveryLines, draftTicket, linkTicket, listDiscoveries, recordCandidates } from "./discoveries.ts";
// @ts-ignore — plain ES module without types
import { decideTracker } from "../hooks/lib/tracker-write-guard.mjs";

let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.log(`FAIL  ${name}${detail ? `  — ${detail}` : ""}`); }
}
const TMP = realpathSync(mkdtempSync(join(tmpdir(), "discoveries-")));
let n = 0;
const CFG = { projects: { YSV: {} } };

/** A repository with a central branch `develop` and a work branch two commits ahead of it. */
function repo(): { root: string; central: string; branchOnly: string } {
  const root = join(TMP, `repo-${++n}`);
  const g = (...a: string[]) => spawnSync("git", ["-C", root, ...a], { encoding: "utf-8" }).stdout.trim();
  spawnSync("git", ["init", "-q", "-b", "develop", root]);
  g("config", "user.email", "t@t"); g("config", "user.name", "t");
  writeFileSync(join(root, ".platform-guardian.json"), JSON.stringify({ centralBranch: "develop", jira: CFG }));
  writeFileSync(join(root, "Home.kt"), "row\n"); g("add", "-A"); g("commit", "-qm", "central");
  const central = g("rev-parse", "HEAD");
  g("checkout", "-qb", "fix/ysv-430");
  writeFileSync(join(root, "Fix.kt"), "fix\n"); g("add", "-A"); g("commit", "-qm", "fix");
  return { root, central, branchOnly: g("rev-parse", "HEAD") };
}
const FINDING = (central: Record<string, unknown> | null, extra: Record<string, unknown> = {}) => ({
  title: "Home: the Continue Watching row shows the last item twice",
  steps: ["Log in as a returning user", "Open \"Home\"", "Scroll to \"Continue Watching\""],
  expected: "Each title appears once", expected_basis: "developer", expected_source: "Ekaterina QA",
  actual: "The last title appears twice", severity: "minor", surfaces: ["android"], environment: "Pixel 7, Android 14",
  evidence: ["docs/bugs/YSV-430/verification-c1.md"],
  found_during: { stage: "verification", item: "V3" },
  ...(central ? { central } : {}),
  ...extra,
});

try {
  /* ── B1 YSV-430 replay ─────────────────────────────────────────────────── */
  {
    const r = repo();
    const add = addDiscovery({ root: r.root, work: "bug:YSV-430", finding: FINDING({ branch: "develop", commit: r.central, reproduced: true, steps: ["git switch develop", "Repeat the steps above on build 1.9.0 (develop)"] }) });
    check("B1 reproduced on the central branch at a verified commit → pre_existing", add.ok === true && add.classification === "pre_existing" && add.id === "D1", JSON.stringify(add));
    check("B1 …and the next step is the duplicate search", /search Jira for duplicates/.test(add.next));
    const early = draftTicket({ root: r.root, work: "bug:YSV-430", id: "D1", config: CFG });
    check("B1 no draft before the duplicate search is recorded", early.ok === false && early.code === "DUPLICATE_SEARCH_REQUIRED");
    check("B1 at most 3 candidates are recorded", recordCandidates({ root: r.root, work: "bug:YSV-430", id: "D1", items: [1, 2, 3, 4].map((k) => ({ key: `YSV-${k}`, summary: "x", status: "Open" })) }).code === "CANDIDATES_INVALID");
    const c = recordCandidates({ root: r.root, work: "bug:YSV-430", id: "D1", items: [{ key: "YSV-201", summary: "Home row flickers", status: "Open", assignee: "Dana" }, { key: "YSV-188", summary: "Continue Watching empty after logout", status: "Done" }] });
    check("B1 the duplicate candidates are recorded (key, summary, status, assignee)", c.ok === true && c.candidates.length === 2 && c.candidates[0].assignee === "Dana");
    const dr = draftTicket({ root: r.root, work: "bug:YSV-430", id: "D1", cloudId: "c1", config: CFG });
    check("B1 the person picks none → one createJiraIssue payload in the QA standard", dr.ok === true && dr.tool === "createJiraIssue" && dr.input.projectKey === "YSV" && dr.input.summary === FINDING(null).title, JSON.stringify(dr).slice(0, 300));
    check("B1 …numbered steps, expected and actual, severity, surfaces, evidence, pre-existing on develop", /1\. Log in as a returning user\n2\. Open "Home"/.test(dr.input.description) && /\*\*Expected result\*\*\nEach title appears once/.test(dr.input.description) && /\*\*Actual result\*\*\nThe last title appears twice/.test(dr.input.description) && /\*\*Severity:\*\* minor/.test(dr.input.description) && /reproduced on the central branch develop at [0-9a-f]{12}/.test(dr.input.description));
    const ask = decideTracker("mcp__claude_ai_Atlassian_MCP__createJiraIssue", dr.input, { config: CFG });
    check("B1 one native prompt (the tracker guard) shows exactly this payload", ask?.decision === "ask" && ask.reason.includes(dr.payload_sha256.slice(7, 23)));
    check("I review: a created key in another project than the draft's is refused", linkTicket({ root: r.root, work: "bug:YSV-430", id: "D1", key: "OTHER-77", payloadSha: dr.payload_sha256, cloudId: "c1", config: CFG }).code === "KEY_PROJECT_MISMATCH");
    const linked = linkTicket({ root: r.root, work: "bug:YSV-430", id: "D1", key: "YSV-512", payloadSha: dr.payload_sha256, cloudId: "c1", config: CFG });
    check("B1 the created key is recorded with the payload it was created from", linked.ok === true && linked.ticket.kind === "created" && linked.ticket.key === "YSV-512");
    const lines = discoveryLines(r.root, "bug:YSV-430");
    check("B1 the QA handoff and PR line: key, finding, pre-existing", lines.length === 1 && lines[0].startsWith("- YSV-512 (new) — Home: the Continue Watching row shows the last item twice — pre-existing on develop"), JSON.stringify(lines));
    check("B1 the record lives with the bug, outside its plan", existsSync(join(r.root, "docs/bugs/YSV-430/discoveries.json")) && !existsSync(join(r.root, "docs/bugs/YSV-430/bug-work-plan.md")));
    // Integrity.
    check("I a second, different link is refused (one ticket per discovery)", linkTicket({ root: r.root, work: "bug:YSV-430", id: "D1", key: "YSV-201" }).code === "ALREADY_LINKED");
    check("I the same link again is unchanged (replay-safe)", linkTicket({ root: r.root, work: "bug:YSV-430", id: "D1", key: "YSV-512", payloadSha: dr.payload_sha256, cloudId: "c1", config: CFG }).outcome === "UNCHANGED");
    const again = addDiscovery({ root: r.root, work: "bug:YSV-430", finding: FINDING({ branch: "develop", commit: r.central, reproduced: true, steps: ["x"] }) });
    check("I the same finding is recorded once", again.outcome === "UNCHANGED" && again.id === "D1");
    const f = join(r.root, "docs/bugs/YSV-430/discoveries.json");
    writeFileSync(f, readFileSync(f, "utf-8").replace('"reproduced": true', '"reproduced": false'));
    check("I review: a hand-edited record is refused (sealed)", listDiscoveries({ root: r.root, work: "bug:YSV-430" }).code === "RECORD_INVALID");
  }

  /* ── B1' central-branch evidence, and R regression ────────────────────────── */
  {
    const r = repo();
    const none = addDiscovery({ root: r.root, work: "bug:YSV-430", finding: FINDING(null) });
    check("B1' no central-branch check → unclassified, never pre_existing", none.ok === true && none.classification === "unclassified");
    check("B1' …and no ticket is drafted for it", draftTicket({ root: r.root, work: "bug:YSV-430", id: none.id, config: CFG }).code === "NOT_PRE_EXISTING");
    const off = addDiscovery({ root: r.root, work: "bug:YSV-430", finding: FINDING({ branch: "develop", commit: r.branchOnly, reproduced: true, steps: ["x"] }, { title: "Other" }) });
    check("B1' a commit that is only on the work branch is refused", off.ok === false && off.code === "CENTRAL_EVIDENCE_INVALID" && /not on the central branch develop/.test(off.reason));
    const other = addDiscovery({ root: r.root, work: "bug:YSV-430", finding: FINDING({ branch: "main", commit: r.central, reproduced: true, steps: ["x"] }, { title: "Other 2" }) });
    check("B1' another branch than the central one is refused", other.ok === false && /central branch develop/.test(other.reason));
    const ghost = addDiscovery({ root: r.root, work: "bug:YSV-430", finding: FINDING({ branch: "develop", commit: "deadbeefdeadbeef", reproduced: true, steps: ["x"] }, { title: "Other 3" }) });
    check("B1' a commit that doesn't exist is refused", ghost.ok === false && /does not exist/.test(ghost.reason));
    const reg = addDiscovery({ root: r.root, work: "bug:YSV-430", finding: FINDING({ branch: "develop", commit: r.central, reproduced: false, steps: ["Tried on develop: each title appears once"] }, { title: "Regression" }) });
    check("R not reproduced on the central branch → regression: this work introduced it", reg.ok === true && reg.classification === "regression" && /record the verification item as fail/.test(reg.next));
    check("R a regression is never ticketed — it is fixed here", draftTicket({ root: r.root, work: "bug:YSV-430", id: reg.id, config: CFG }).code === "NOT_PRE_EXISTING");
  }

  /* ── I the expected result and the project ─────────────────────────────── */
  {
    const r = repo();
    const c = { branch: "develop", commit: r.central, reproduced: true, steps: ["x"] };
    check("I an expected result without a basis is refused (never invented)", addDiscovery({ root: r.root, work: "bug:YSV-430", finding: FINDING(c, { expected_basis: undefined }) }).code === "EXPECTED_BASIS_REQUIRED");
    const unk = addDiscovery({ root: r.root, work: "bug:YSV-430", finding: FINDING(c, { expected: "", expected_basis: "unknown", expected_source: null }) });
    recordCandidates({ root: r.root, work: "bug:YSV-430", id: unk.id, items: [] });
    check("I live shape: no --cloud-id → CLOUD_ID_REQUIRED (the connector requires it; the payload is drafted exactly as sent)", draftTicket({ root: r.root, work: "bug:YSV-430", id: unk.id, config: CFG }).code === "CLOUD_ID_REQUIRED");
    const d = draftTicket({ root: r.root, work: "bug:YSV-430", id: unk.id, cloudId: "c1", config: CFG });
    // The live Atlassian connector's createJiraIssue: required cloudId, projectKey, summary, issueType; unknown keys rejected.
    const LIVE_CREATE = ["assignee", "cloudId", "contentFormat", "description", "fields", "issueType", "labels", "parent", "priority", "projectKey", "sprint", "summary"];
    check("I live shape: the drafted input has the connector's required keys and none it rejects", d.ok === true && ["cloudId", "projectKey", "summary", "issueType"].every((k) => typeof d.input[k] === "string") && Object.keys(d.input).every((k) => LIVE_CREATE.includes(k)), JSON.stringify(Object.keys(d.input ?? {})));
    check("I an unknown expected result is drafted as 'needs a product decision', not filled in", d.ok === true && /\*\*Expected result\*\*\nNot stated — needs a product decision\./.test(d.input.description));
    check("I D7: no authorised project → no draft; created by hand", draftTicket({ root: r.root, work: "bug:YSV-430", id: unk.id, config: { projects: {} } }).code === "PROJECT_UNRESOLVED");
    check("I two authorised projects and a work key that names neither → not guessed", draftTicket({ root: r.root, work: "bug:YSV-430", id: unk.id, config: { projects: { AAA: {}, BBB: {} } } }).code === "PROJECT_UNRESOLVED");
    check("I a payload other than the drafted one is refused", linkTicket({ root: r.root, work: "bug:YSV-430", id: unk.id, key: "YSV-9", payloadSha: "sha256:" + "1".repeat(64), cloudId: "c1", config: CFG }).code === "PAYLOAD_MISMATCH");
    check("I picking a duplicate that isn't a candidate is refused", linkTicket({ root: r.root, work: "bug:YSV-430", id: unk.id, key: "YSV-9" }).code === "NOT_A_CANDIDATE");
    check("I a severity outside QA's standard is refused", addDiscovery({ root: r.root, work: "bug:YSV-430", finding: FINDING(c, { severity: "blocker", title: "S" }) }).code === "SEVERITY_REQUIRED");
    check("I an absolute evidence path is refused", addDiscovery({ root: r.root, work: "bug:YSV-430", finding: FINDING(c, { evidence: ["/tmp/x.png"], title: "E" }) }).code === "EVIDENCE_PATH_INVALID");
  }

  /* ── B3 Feature work ───────────────────────────────────────────────────── */
  {
    const r = repo();
    const add = addDiscovery({ root: r.root, work: "feature:watchlist", finding: FINDING({ branch: "develop", commit: r.central, reproduced: true, steps: ["x"] }, { found_during: { stage: "implementation", item: "T2" } }) });
    check("B3 a discovery during feature implementation is recorded under docs/reviews/<feature>/", add.ok === true && existsSync(join(r.root, "docs/reviews/watchlist/discoveries.json")));
    recordCandidates({ root: r.root, work: "feature:watchlist", id: add.id, items: [{ key: "YSV-201", summary: "Home row repeats", status: "Open" }] });
    const pick = linkTicket({ root: r.root, work: "feature:watchlist", id: add.id, key: "YSV-201" });
    check("B3 the person picks the existing ticket → linked, nothing created", pick.ok === true && pick.ticket.kind === "linked" && pick.ticket.payload_sha256 === null);
    check("B3 …and the task continues: no plan, scope or approval file was touched", JSON.stringify(spawnSync("git", ["-C", r.root, "status", "--porcelain"], { encoding: "utf-8" }).stdout.trim().split("\n").sort()) === JSON.stringify(["?? docs/"]));
    check("B3 the line names the existing ticket", discoveryLines(r.root, "feature:watchlist")[0].startsWith("- YSV-201 (existing)"));
    check("list is read-only and reports the record", listDiscoveries({ root: r.root, work: "feature:watchlist" }).discoveries.length === 1);
    check("a work name that isn't bug:/feature: is refused", listDiscoveries({ root: r.root, work: "../x" }).code === "WORK_INVALID");
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
console.log(failures === 0 ? "\nall discoveries checks passed" : `\n${failures} discoveries check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
