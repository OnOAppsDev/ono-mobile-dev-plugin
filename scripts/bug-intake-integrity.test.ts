/**
 * bug-intake-integrity.test.ts — 0.9.9 Bug Intake integrity (C1–C3, C7; FR-A1–A5; owner D3).
 *
 *   A1  The YAMM-1248 replay: a ticket with no Expected Result.
 *       - Intake records the expected result as `unknown`; a made-up expected result can't be recorded.
 *       - The plan shows `[unknown]` and a blocking behaviour decision.
 *       - Plan and cycle approval are refused (`EXPECTED_UNRESOLVED`), also after the Expected line is
 *         hand-edited.
 *       - QA's answer enters as new evidence (`clarified`), then one approval.
 *   A2  A stated expected result: unchanged from 0.9.8 (same fingerprint, no new problem).
 *   A3  A developer-stated expected result is recorded with the developer's name and shown in the
 *       native prompt.
 *   L1  Legacy (D3): a 0.9.8 snapshot reads as `legacy`, an approved plan continues, and a report
 *       can't claim `legacy`.
 *   C7  Tracker build strings.
 *
 *   node --no-warnings scripts/bug-intake-integrity.test.ts
 */

import { spawnSync } from "child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { evidenceFingerprint, normalizeBug } from "./bug-intake.ts";
import { buildSnapshot } from "./bug-evidence.ts";
import * as Bug from "./analyze-bug.ts";
import { approveWorkPackage, approvalFingerprint, verifyApproval } from "./work-approval.ts";
import { approveCycle } from "./edit-approval.ts";
import { clarificationStatus, draftClarification, recordClarification } from "./bug-clarification.ts";
// @ts-ignore — plain ES module without types
import { decideTracker } from "../hooks/lib/tracker-write-guard.mjs";
// @ts-ignore — plain ES module without types
import { decide } from "../hooks/lib/decision-call-guard.mjs";

const HERE = import.meta.dirname ?? __dirname;
const REPO_ROOT = dirname(HERE);
let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.log(`FAIL  ${name}${detail ? `  — ${detail}` : ""}`); }
}
const api = Bug as any;
const show = (r: any) => JSON.stringify([r?.outcome, r?.code, r?.reason, r?.problems?.map((p: any) => p.code)]);
const TMP = realpathSync(mkdtempSync(join(tmpdir(), "intake-integrity-")));
let n = 0;

/** A git repository on a fix branch (cycle approvals are bound to a branch). */
function repo(): string {
  const root = join(TMP, `repo-${++n}`);
  mkdirSync(join(root, "app/src/main"), { recursive: true });
  const g = (...a: string[]) => spawnSync("git", ["-C", root, ...a], { encoding: "utf-8" });
  g("init", "-q", "-b", "main"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
  writeFileSync(join(root, "app/src/main/Wishlist.kt"), "fun showWishlistOption(isTrailer: Boolean) = !isTrailer\n");
  g("add", "-A"); g("commit", "-qm", "init"); g("checkout", "-qb", "fix/yamm-1248");
  return root;
}
function report(o: Record<string, unknown>): string {
  const p = join(TMP, `report-${++n}.json`);
  writeFileSync(p, JSON.stringify(o));
  return p;
}
const planPath = (root: string, key: string) => join(root, "docs/bugs", key, "bug-work-plan.md");

// YAMM-1248, as Alex reported it: the scenario and the observed result, and no Expected Result.
const TICKET = "Scenario: watch trailer → 3 dots → add/remove wishlist\nACR: Option doesn't function\nBuild: 1.8.14 (24413)";
const YAMM = {
  title: "Trailer: add/remove wishlist option doesn't function",
  steps: ["Open a title and play its trailer", "Open the 3-dots menu", "Tap Add to wishlist / Remove from wishlist"],
  actual: "Option doesn't function",
  surfaces: ["android"],
  found_in_build: "1.8.14 (24413)",
  source_text: TICKET,
};

/** The analysis half, simulated: what the planner writes into the scaffold. */
function fill(text: string, openQuestions: string): string {
  let t = text;
  const add = (heading: string, content: string) => {
    const at = t.indexOf(`\n## ${heading}\n`);
    const end = at + `\n## ${heading}\n`.length;
    t = `${t.slice(0, end)}\n${content}\n${t.slice(end)}`;
  };
  add("Root Cause", "[evidence: app/src/main/Wishlist.kt] `showWishlistOption` hides nothing for trailers; the wishlist action is not wired for trailer items.");
  add("Blast Radius", "- [inference] Only the trailer context menu.");
  add("Repo Knowledge Reference", "Repository knowledge was not available (absent).");
  add("Open Questions", openQuestions);
  const labels: Record<string, string> = {
    "Root-cause fix": "wire the wishlist action for trailer items", "Minimal change surface": "one function",
    "Affected files / areas": "`app/src/main/Wishlist.kt`", "Non-goals": "the main title menu", "No unrelated refactoring": "none",
    "Risks": "none [inference]", "Reproduction path": "play a trailer, open the 3-dots menu", "Developer Testing": "unit test",
    "Regression test": "T1 adds `WishlistTest.trailer`", "Affected surfaces": "android", "QA re-test": "QA re-tests on android", "Verification debt": "none",
  };
  for (const [label, value] of Object.entries(labels)) t = t.replace(new RegExp(`^- \\*\\*${label.replace(/[/]/g, "\\/")}:\\*\\*\\s*$`, "m"), `- **${label}:** ${value}`);
  const sep = t.indexOf("|---|---|---|---|---|---|---|\n", t.indexOf("\n## Tasks\n")) + "|---|---|---|---|---|---|---|\n".length;
  t = `${t.slice(0, sep)}| T1 | Fix the trailer wishlist option | android | \`app/src/main/Wishlist.kt\` | — | S | The reported reproduction path no longer fails |\n${t.slice(sep)}`;
  return t;
}
const DECISION = "**Behaviour decision (blocking):** What should the 3-dots menu offer while a trailer plays?\n  - Make add/remove wishlist work for the trailer's title\n  - Hide the wishlist option for trailers";

try {
  /* ── A1. YAMM-1248: intake ───────────────────────────────────────────────── */
  {
    const unknown = normalizeBug({ origin: "external", external_ref: "YAMM-1248", ...YAMM, expected_basis: "unknown", expected_source: "the ticket has no Expected Result" });
    check("A1 a ticket with no expected result is accepted as evidence, unknown", unknown.ok === true && unknown.evidence.expected === "" && unknown.evidence.expected_basis === "unknown" && unknown.expected_unresolved === true, JSON.stringify(unknown).slice(0, 300));
    check("A1 …and says no approval can follow until it is answered", unknown.warnings.some((w: any) => w.code === "EXPECTED_UNRESOLVED"));
    const invented = normalizeBug({ origin: "external", external_ref: "YAMM-1248", ...YAMM, expected: "Tapping the option adds the title to the wishlist" });
    check("A1 C1: an expected result with no basis is refused (EXPECTED_BASIS_REQUIRED) — the model can't fill it in", invented.ok === false && invented.code === "EXPECTED_BASIS_REQUIRED" && invented.context_level === "insufficient");
    const claimed = normalizeBug({ origin: "external", external_ref: "YAMM-1248", ...YAMM, expected: "Tapping the option adds the title to the wishlist", expected_basis: "stated", expected_source: "ticket" });
    check("A1 C1: an invented expected result can't be claimed as stated by the ticket (EXPECTED_NOT_IN_SOURCE)", claimed.ok === false && claimed.code === "EXPECTED_NOT_IN_SOURCE", claimed.code);
    const noText = normalizeBug({ origin: "external", external_ref: "YAMM-1248", ...YAMM, source_text: undefined, expected: "x", expected_basis: "stated", expected_source: "ticket" });
    check("A1 a stated expected result of an external ticket needs the ticket's text", noText.ok === false && noText.code === "SOURCE_TEXT_REQUIRED");
    check("A1 review: a production report's stated expected result needs its source text too", normalizeBug({ origin: "production", ...YAMM, source_text: undefined, expected: "x", expected_basis: "stated", expected_source: "incident" }).code === "SOURCE_TEXT_REQUIRED");
    check("A1 review: a negated statement is not the expected result (\"user is not logged out\" ≠ \"logged out\")", normalizeBug({ origin: "external", external_ref: "YAMM-1", ...YAMM, source_text: "Expected: the user is not logged out", expected: "logged out", expected_basis: "stated", expected_source: "ticket" }).code === "EXPECTED_NOT_IN_SOURCE");
    check("A1 review: the stated words still match where they appear un-negated", normalizeBug({ origin: "external", external_ref: "YAMM-1", ...YAMM, source_text: "Expected: the user is logged out", expected: "the user is logged out", expected_basis: "stated", expected_source: "ticket" }).ok === true);
    check("A1 an unknown basis with an expected result is a contradiction", normalizeBug({ origin: "external", external_ref: "YAMM-1248", ...YAMM, expected: "x", expected_basis: "unknown" }).code === "EXPECTED_BASIS_CONFLICT");
    check("L1 a report can't claim legacy (no migration bypass)", normalizeBug({ origin: "external", external_ref: "YAMM-1248", ...YAMM, expected: "x", expected_basis: "legacy" }).code === "EXPECTED_BASIS_INVALID");
    check("A1 a developer basis needs the developer's plain name", normalizeBug({ origin: "external", external_ref: "YAMM-1248", ...YAMM, expected: "x", expected_basis: "developer" }).code === "EXPECTED_SOURCE_REQUIRED");
    check("C7 found_in_build 1.8.14 (24413) is accepted and normalised, the original kept", unknown.identity.found_in_build === "1.8.14-24413" && unknown.found_in_build_original === "1.8.14 (24413)");
    const oddBuild = normalizeBug({ origin: "external", external_ref: "YAMM-1248", ...YAMM, found_in_build: "build/../x", expected_basis: "unknown" });
    check("C7 a build string that can't be recorded is a warning (BUILD_VERSION_FORMAT), never insufficient evidence", oddBuild.ok === true && oddBuild.identity.found_in_build === null && oddBuild.warnings.some((w: any) => w.code === "BUILD_VERSION_FORMAT"));
    const amb = normalizeBug({ origin: "external", external_ref: "YAMM-1248", ...YAMM, expected: "The option should behave correctly", expected_basis: "ambiguous", expected_source: "ticket" });
    check("A1 an ambiguous expected result is kept, and unresolved", amb.ok === true && amb.expected_unresolved === true);
  }

  /* ── A1. YAMM-1248: plan, refusals, clarification, one approval ────────────── */
  {
    const root = repo();
    const rep = report({ ...YAMM, expected_basis: "unknown", expected_source: "the ticket has no Expected Result" });
    const s = api.startBug({ root, external: "YAMM-1248", report: rep });
    check("A1 analysis may start (the bug is real; only its expected behaviour is open)", s?.outcome === "BUG_PLAN_NEW", show(s));
    const sc = api.scaffoldPlan({ root, external: "YAMM-1248", report: rep, platform: "android", deviceType: "mobile", author: "a", date: "2026-12-22" });
    check("A1 scaffold writes the draft", sc?.ok === true, show(sc));
    const text = readFileSync(planPath(root, "YAMM-1248"), "utf-8");
    check("A1 C3: Observed vs Expected says [unknown], with its basis — never an invented expected", /- \*\*Expected:\*\* \[unknown\] — the ticket states no expected result \(basis: unknown/.test(text));
    writeFileSync(planPath(root, "YAMM-1248"), fill(text, "- None."));
    const c1 = api.checkPlan({ root, external: "YAMM-1248" });
    const codes = (c: any) => (c?.problems ?? []).map((p: any) => p.code);
    check("A1 C2: no behaviour decision → BEHAVIOUR_DECISION_REQUIRED", codes(c1).includes("BEHAVIOUR_DECISION_REQUIRED") && codes(c1).includes("EXPECTED_UNRESOLVED"), show(c1));
    writeFileSync(planPath(root, "YAMM-1248"), fill(text, DECISION));
    const c2 = api.checkPlan({ root, external: "YAMM-1248" });
    check("A1 with the decision and its candidates, only EXPECTED_UNRESOLVED remains", JSON.stringify(codes(c2)) === '["EXPECTED_UNRESOLVED"]', show(c2));
    const s2 = api.startBug({ root, external: "YAMM-1248" });
    check("A1 start routes to clarification, not approval (BUG_EXPECTED_UNRESOLVED, proceed clarify)", s2?.outcome === "BUG_EXPECTED_UNRESOLVED" && s2.proceed === "clarify", show(s2));
    const fp = approvalFingerprint(readFileSync(planPath(root, "YAMM-1248"))) as string;
    const wa = approveWorkPackage(planPath(root, "YAMM-1248"), { by: "Dana Dev", fingerprint: fp });
    check("A1 FR-A4: plan approval is refused (EXPECTED_UNRESOLVED), nothing approved", wa.ok === false && wa.code === "EXPECTED_UNRESOLVED" && verifyApproval(readFileSync(planPath(root, "YAMM-1248"))).status === "draft", JSON.stringify(wa).slice(0, 200));
    const ea = approveCycle({ root, work: "bug:YAMM-1248", by: "Dana Dev", planFingerprint: fp });
    check("A1 FR-A4: the plan-and-cycle decision is refused too", ea.ok === false && /EXPECTED_UNRESOLVED/.test(JSON.stringify(ea)), JSON.stringify(ea).slice(0, 300));
    // The planner rewrites the Expected line: the snapshot still says unknown, so approval is still refused.
    const edited = readFileSync(planPath(root, "YAMM-1248"), "utf-8").replace(/- \*\*Expected:\*\* \[unknown\].*$/m, "- **Expected:** Tapping the option adds the title to the wishlist [inference]");
    writeFileSync(planPath(root, "YAMM-1248"), edited);
    const wa2 = approveWorkPackage(planPath(root, "YAMM-1248"), { by: "Dana Dev", fingerprint: approvalFingerprint(Buffer.from(edited)) as string });
    check("A1 a hand-edited Expected line changes nothing: the evidence snapshot still says unknown", wa2.ok === false && wa2.code === "EXPECTED_UNRESOLVED");
    const prompt = decide(`node --no-warnings "${REPO_ROOT}/scripts/edit-approval.ts" approve bug:YAMM-1248 --root "${root}" --by "Dana Dev" --plan-fingerprint ${fp}`, REPO_ROOT, { cwd: root });
    check("A1 FR-A5: the native prompt shows the expected result as unknown", prompt?.decision === "ask" && /Expected: \[unknown\] \(basis: unknown/.test(prompt.reason), prompt?.reason);

    // FR-A6: return it to QA — one note, the exact Jira operations, each asked by the tracker guard.
    const CFG = { projects: { YAMM: { needs_info_transition: { id: "31", name: "Needs Info" } } } };
    const dr = draftClarification({ root, key: "YAMM-1248", reporter: "5f1-reporter", cloudId: "c1", config: CFG });
    check("A1 FR-A6: the clarification note says what is missing and lists the candidate behaviours", dr.ok === true && /not what should happen/.test(dr.note) && dr.note.includes("- Hide the wishlist option for trailers") && dr.note.includes("Question: What should the 3-dots menu offer while a trailer plays?"), JSON.stringify(dr).slice(0, 400));
    check("A1 FR-A6: comment, then reassignment to the ticket's reporter, then the configured transition", JSON.stringify(dr.operations.map((o: any) => o.op)) === '["comment","assign","transition"]' && dr.operations[1].input.assignee.id === "5f1-reporter" && dr.operations[2].input.transition.id === "31");
    {
      // 0.9.9 live validation (ONOSBX-1): a plan written from the template keeps its instruction comment, whose
      // example decision line comes first. The question must be the plan's own, never the template's placeholder.
      const pp = planPath(root, "YAMM-1248");
      const before = readFileSync(pp, "utf-8");
      const withComment = before.replace(DECISION, "").replace(/\n## Open Questions\n/, "\n## Open Questions\n\n<!-- When the expected behaviour is unknown, add:\n**Behaviour decision (blocking):** <the question, for QA or the owner>\n  - <candidate behaviour 1>\n  - <candidate behaviour 2>\n-->\n\n" + DECISION + "\n");
      writeFileSync(pp, withComment);
      const live = draftClarification({ root, key: "YAMM-1248", reporter: "5f1-reporter", cloudId: "c1", config: CFG });
      check("A1 live: the template's example line in its comment is never taken as the question", live.ok === true && live.note.includes("Question: What should the 3-dots menu offer while a trailer plays?") && !live.note.includes("<the question"), live.note);
      writeFileSync(pp, before);
    }
    check("A1 every operation is asked by the tracker guard with its full payload", dr.operations.every((o: any) => decideTracker(`mcp__claude_ai_Atlassian_MCP__${o.tool}`, o.input, { config: CFG })?.decision === "ask"));
    const noOwner = draftClarification({ root, key: "YAMM-1248", cloudId: "c1", config: { projects: { YAMM: {} } } });
    check("A1 D1: no reporter and no QA owner → no reassignment, no transition; nothing guessed", JSON.stringify(noOwner.operations.map((o: any) => o.op)) === '["comment"]' && noOwner.skipped.some((s: string) => /never guessed/.test(s)) && /doesn't guess an assignee/.test(noOwner.note));
    // 0.9.9 final validation: the live Atlassian connector's tool names and shapes; cloudId is required by each.
    const LIVE: Record<string, string[]> = { addOrEditJiraIssueComment: ["cloudId", "issueIdOrKey", "commentBody", "commentId", "commentVisibility", "contentFormat", "inlineFileCollection", "inlineFileId", "inlineFileName", "jsmCommentType", "responseContentFormat"], editJiraIssue: ["actionSource", "assignee", "cloudId", "contentFormat", "fields", "inlineFileCollection", "inlineFileId", "inlineFileName", "issueIdOrKey", "rankAfterIssue", "rankBeforeIssue", "rankCustomFieldId", "responseContentFormat"], transitionJiraIssue: ["actionSource", "assignToBacklog", "board", "cloudId", "fields", "historyMetadata", "issueIdOrKey", "sprint", "targetStatus", "transition", "update"] };
    check("A1 live shape: each operation is a connector tool, with cloudId and issueIdOrKey, and no key the tool rejects", dr.operations.every((o: any) => LIVE[o.tool] !== undefined && typeof o.input.cloudId === "string" && typeof o.input.issueIdOrKey === "string" && Object.keys(o.input).every((k) => LIVE[o.tool].includes(k))), JSON.stringify(dr.operations.map((o: any) => [o.tool, Object.keys(o.input)])));
    const noCloud = draftClarification({ root, key: "YAMM-1248", reporter: "5f1-reporter", config: CFG });
    check("A1 live shape: no --cloud-id → the note, but no operation (each payload must be sent exactly as drafted)", noCloud.ok === true && noCloud.operations.length === 0 && noCloud.skipped.some((s: string) => /--cloud-id is required/.test(s)) && typeof noCloud.note === "string");
    const named = draftClarification({ root, key: "YAMM-1248", cloudId: "c1", config: { projects: { YAMM: { needs_info_transition: "Needs Info" } } } });
    check("A1 a transition configured by name is drafted by name, and asked", named.operations.find((o: any) => o.op === "transition")?.input.transition.name === "Needs Info" && decideTracker("mcp__claude_ai_Atlassian_MCP__transitionJiraIssue", named.operations.find((o: any) => o.op === "transition").input, { config: { projects: { YAMM: { needs_info_transition: "Needs Info" } } } })?.decision === "ask");
    const unauth = draftClarification({ root, key: "YAMM-1248", config: { projects: {} } });
    check("A1 D7: an unauthorised project → no Jira operation at all; the note is passed on by hand", unauth.operations.length === 0 && unauth.skipped.some((s: string) => /not authorised/.test(s)));
    const wrong = recordClarification({ root, key: "YAMM-1248", reporter: "5f1-reporter", cloudId: "c1", config: CFG, op: "comment", payloadSha: "sha256:" + "0".repeat(64), result: "10023" });
    check("A1 the record refuses a payload that wasn't the drafted one", wrong.ok === false && wrong.code === "PAYLOAD_MISMATCH");
    const rec = recordClarification({ root, key: "YAMM-1248", reporter: "5f1-reporter", cloudId: "c1", config: CFG, op: "comment", payloadSha: dr.operations[0].payload_sha256, result: "10023" });
    check("A1 the sent comment is recorded with its payload hash", rec.ok === true && rec.outcome === "RECORDED" && existsSync(join(root, "docs/bugs/YAMM-1248/clarification.json")));
    check("A1 status: awaiting while unresolved", clarificationStatus({ root, key: "YAMM-1248" }).status === "awaiting");

    // QA answers on the ticket: the answer is new evidence, recorded as clarified with its source.
    const answer = report({ ...YAMM, expected: "Hide the wishlist option while a trailer plays", expected_basis: "clarified", expected_source: "YAMM-1248 comment 10023 (QA)" });
    const cmp = api.compareEvidence({ root, external: "YAMM-1248", report: answer });
    check("A1 FR-A7: the clarified answer is NEW_EVIDENCE (expected and its basis)", cmp?.outcome === "NEW_EVIDENCE" && cmp.changed.includes("expected") && cmp.changed.includes("expected_basis"), JSON.stringify(cmp));
    const s3 = api.startBug({ root, external: "YAMM-1248", report: answer });
    check("A1 …the unapproved draft is regenerated in place (no new state machine)", s3?.outcome === "BUG_PLAN_REGENERATE", show(s3));
    api.scaffoldPlan({ root, external: "YAMM-1248", report: answer, platform: "android", deviceType: "mobile", author: "a", date: "2026-12-22" });
    const t2 = readFileSync(planPath(root, "YAMM-1248"), "utf-8");
    check("A1 the plan now carries the clarified expected result and its source", t2.includes("- **Expected:** Hide the wishlist option while a trailer plays [evidence: docs/bugs/YAMM-1248/bug-report.json] (basis: clarified — YAMM-1248 comment 10023 (QA))"));
    writeFileSync(planPath(root, "YAMM-1248"), fill(t2, "- None — the behaviour decision was answered by QA (YAMM-1248 comment 10023)."));
    const c3 = api.checkPlan({ root, external: "YAMM-1248" });
    check("A1 the clarified plan passes check", c3?.ok === true, show(c3));
    const fp2 = approvalFingerprint(readFileSync(planPath(root, "YAMM-1248"))) as string;
    const p2 = decide(`node --no-warnings "${REPO_ROOT}/scripts/edit-approval.ts" approve bug:YAMM-1248 --root "${root}" --by "Dana Dev" --plan-fingerprint ${fp2}`, REPO_ROOT, { cwd: root });
    check("A1 the one plan-and-cycle prompt shows Expected … (clarified, <comment>)", p2?.decision === "ask" && p2.reason.includes("Expected: Hide the wishlist option while a trailer plays (basis: clarified — YAMM-1248 comment 10023 (QA))") && p2.reason.startsWith("ONO DECISION — Approve the plan and its fix cycle"), p2?.reason);
    const ok = approveCycle({ root, work: "bug:YAMM-1248", by: "Dana Dev", planFingerprint: fp2 });
    check("A1 …and one approval approves the plan and its cycle", ok.ok === true && verifyApproval(readFileSync(planPath(root, "YAMM-1248"))).status === "approved", JSON.stringify(ok).slice(0, 300));
    check("A1 status: answered once the expected result is clarified", clarificationStatus({ root, key: "YAMM-1248" }).status === "answered");
  }

  /* ── A1-T. the snapshot deleted or broken under an unknown-basis draft (review 0.9.9 P0) ── */
  {
    const fresh = () => {
      const root = repo();
      const rep = report({ ...YAMM, expected_basis: "unknown", expected_source: "the ticket has no Expected Result" });
      api.scaffoldPlan({ root, external: "YAMM-1248", report: rep, platform: "android", deviceType: "mobile", author: "a", date: "2026-12-22" });
      writeFileSync(planPath(root, "YAMM-1248"), fill(readFileSync(planPath(root, "YAMM-1248"), "utf-8"), DECISION));
      return root;
    };
    const snap = (root: string) => join(root, "docs/bugs/YAMM-1248/bug-report.json");
    const approve = (root: string) => approveWorkPackage(planPath(root, "YAMM-1248"), { by: "Dana Dev", fingerprint: approvalFingerprint(readFileSync(planPath(root, "YAMM-1248"))) as string });
    // Expected line rewritten (basis marker kept) and the snapshot deleted.
    let root = fresh();
    writeFileSync(planPath(root, "YAMM-1248"), readFileSync(planPath(root, "YAMM-1248"), "utf-8").replace(/- \*\*Expected:\*\* \[unknown\].*$/m, "- **Expected:** Tapping the option adds the title (basis: stated — ticket)"));
    rmSync(snap(root));
    const sDel = api.startBug({ root, external: "YAMM-1248" });
    check("A1-T snapshot deleted: a draft is never resumed from its own (edited) text", sDel?.outcome !== "BUG_PLAN_AWAITING_APPROVAL" && sDel?.evidence_source !== "legacy-plan", show(sDel));
    const a1 = approve(root);
    check("A1-T snapshot deleted under a 0.9.9 plan: approval refuses (EVIDENCE_SNAPSHOT_REQUIRED)", a1.ok === false && a1.code === "EVIDENCE_SNAPSHOT_REQUIRED", JSON.stringify(a1).slice(0, 200));
    // The snapshot replaced by an invalid one.
    root = fresh();
    writeFileSync(snap(root), "{}");
    check("A1-T an invalid snapshot under a never-approved plan: approval refuses", approve(root).ok === false);
    // …also with the plan's basis marker stripped: an invalid snapshot alone refuses (helper, fail closed).
    root = fresh();
    writeFileSync(planPath(root, "YAMM-1248"), readFileSync(planPath(root, "YAMM-1248"), "utf-8").replace(/- \*\*Expected:\*\* \[unknown\].*$/m, "- **Expected:** Tapping the option adds the title"));
    writeFileSync(snap(root), "{}");
    const inv = approve(root);
    check("A1-T an invalid snapshot and no basis marker: approval refuses (EVIDENCE_SNAPSHOT_REQUIRED)", inv.ok === false && inv.code === "EVIDENCE_SNAPSHOT_REQUIRED", JSON.stringify(inv).slice(0, 200));
    // Deep tampering — the basis marker stripped AND the snapshot deleted: not provable from local files; the prompt says so.
    root = fresh();
    writeFileSync(planPath(root, "YAMM-1248"), readFileSync(planPath(root, "YAMM-1248"), "utf-8").replace(/- \*\*Expected:\*\* \[unknown\].*$/m, "- **Expected:** Tapping the option adds the title"));
    rmSync(snap(root));
    const fp = approvalFingerprint(readFileSync(planPath(root, "YAMM-1248"))) as string;
    const pr = decide(`node --no-warnings "${REPO_ROOT}/scripts/work-approval.ts" approve "${planPath(root, "YAMM-1248")}" --by "Dana Dev" --fingerprint ${fp}`, REPO_ROOT, { cwd: root });
    // RC clarification: the decision itself is denied — never offered, so no click can approve it.
    check("A1-T marker stripped and snapshot deleted → the plan approval is denied, never asked", pr?.decision === "deny" && /evidence snapshot .* is missing or unreadable/.test(pr.reason), pr?.reason);
    const prc = decide(`node --no-warnings "${REPO_ROOT}/scripts/edit-approval.ts" approve bug:YAMM-1248 --root "${root}" --by "Dana Dev" --plan-fingerprint ${fp}`, REPO_ROOT, { cwd: root });
    check("A1-T …and so is the combined plan-and-cycle approval", prc?.decision === "deny", prc?.reason);
    writeFileSync(snap(root), "not json");
    check("A1-T …and with an unreadable snapshot", decide(`node --no-warnings "${REPO_ROOT}/scripts/work-approval.ts" approve "${planPath(root, "YAMM-1248")}" --by "Dana Dev" --fingerprint ${fp}`, REPO_ROOT, { cwd: root })?.decision === "deny");
    // RC clarification: the snapshot forged as a pre-0.9.9 one (basis removed, seal recomputed) reads as legacy → refused.
    root = fresh();
    writeFileSync(planPath(root, "YAMM-1248"), readFileSync(planPath(root, "YAMM-1248"), "utf-8").replace(/- \*\*Expected:\*\* \[unknown\].*$/m, "- **Expected:** Tapping the option adds the title"));
    const forgedIn = normalizeBug({ origin: "external", external_ref: "YAMM-1248", ...YAMM, expected: "Tapping the option adds the title", expected_basis: "stated", expected_source: "x", source_text: "Tapping the option adds the title" });
    const forged = buildSnapshot({ ...forgedIn, evidence: { ...forgedIn.evidence, expected_basis: undefined, expected_source: undefined } }, { source_type: "json-report", source_ref: "r.json", source_fingerprint: null });
    writeFileSync(snap(root), JSON.stringify(forged, null, 2) + "\n");
    const fl = approve(root);
    check("A1-T a snapshot forged as legacy (seal recomputed) never approves a draft (EXPECTED_PROVENANCE_REQUIRED)", fl.ok === false && fl.code === "EXPECTED_PROVENANCE_REQUIRED", JSON.stringify(fl).slice(0, 200));
  }

  /* ── A2. stated: unchanged from 0.9.8 ─────────────────────────────────────── */
  {
    const ev = { title: "Checkout total ignores coupon", steps: ["Apply SAVE10", "Open checkout"], expected: "Total shows the 10% discount", actual: "Total shows the full price" };
    const r = normalizeBug({ origin: "external", external_ref: "PAY-1182", ...ev, expected_basis: "stated", expected_source: "Expected result", source_text: "Expected result: Total shows the 10% discount." });
    check("A2 a stated expected result fingerprints exactly as in 0.9.8 (no re-approval)", r.ok === true && r.bug_evidence_fingerprint === evidenceFingerprint({ ...ev, surfaces: [], found_in_build: null }));
    check("A2 …with no new warning", r.warnings.length === 0 && r.expected_unresolved === false);
    const root = repo();
    const rp = report({ ...ev, expected_basis: "stated", expected_source: "Expected result", source_text: "Expected result: Total shows the 10% discount." });
    api.scaffoldPlan({ root, external: "PAY-1182", report: rp, platform: "android", deviceType: "mobile", author: "a", date: "2026-12-22" });
    writeFileSync(planPath(root, "PAY-1182"), fill(readFileSync(planPath(root, "PAY-1182"), "utf-8"), "- None."));
    const c = api.checkPlan({ root, external: "PAY-1182" });
    check("A2 the plan passes check with no extra question", c?.ok === true, show(c));
    check("A2 start offers approval as before", api.startBug({ root, external: "PAY-1182" })?.outcome === "BUG_PLAN_AWAITING_APPROVAL");
    // The plan's own [unknown] Expected line refuses too, even when the snapshot says stated.
    const keep = readFileSync(planPath(root, "PAY-1182"), "utf-8");
    writeFileSync(planPath(root, "PAY-1182"), keep.replace(/^- \*\*Expected:\*\*.*$/m, "- **Expected:** [unknown] — to be confirmed"));
    check("A2 a plan whose Expected line says [unknown] is EXPECTED_UNRESOLVED, whatever the snapshot says", (api.checkPlan({ root, external: "PAY-1182" })?.problems ?? []).some((p: any) => p.code === "EXPECTED_UNRESOLVED"));
    writeFileSync(planPath(root, "PAY-1182"), keep);
    // C2: a Root Cause that calls deliberate-looking code the defect needs the behaviour decision too.
    const deliberate = readFileSync(planPath(root, "PAY-1182"), "utf-8").replace("`showWishlistOption` hides nothing for trailers", "the coupon is intentionally applied after rounding");
    writeFileSync(planPath(root, "PAY-1182"), deliberate);
    const cd = api.checkPlan({ root, external: "PAY-1182" });
    check("A2 C2: Root Cause calling deliberate code the defect → BEHAVIOUR_DECISION_REQUIRED", (cd?.problems ?? []).some((p: any) => p.code === "BEHAVIOUR_DECISION_REQUIRED") && !(cd?.problems ?? []).some((p: any) => p.code === "EXPECTED_UNRESOLVED"), show(cd));
  }

  /* ── A3. developer-stated ─────────────────────────────────────────────────── */
  {
    const root = repo();
    const rp = report({ ...YAMM, expected: "Hide the wishlist option while a trailer plays", expected_basis: "developer", expected_source: "Dana Dev" });
    const r = normalizeBug({ origin: "external", external_ref: "YAMM-1248", ...YAMM, expected: "Hide the wishlist option while a trailer plays", expected_basis: "developer", expected_source: "Dana Dev" });
    check("A3 a developer-stated expected result is its own evidence state (fingerprint differs from stated)", r.ok === true && r.bug_evidence_fingerprint !== evidenceFingerprint({ ...r.evidence, expected_basis: "stated", surfaces: r.identity.surfaces, found_in_build: r.identity.found_in_build }));
    api.scaffoldPlan({ root, external: "YAMM-1248", report: rp, platform: "android", deviceType: "mobile", author: "a", date: "2026-12-22" });
    const t = readFileSync(planPath(root, "YAMM-1248"), "utf-8");
    check("A3 the plan records the developer by name", t.includes("(basis: developer — Dana Dev)"));
    writeFileSync(planPath(root, "YAMM-1248"), fill(t, "- None."));
    const fp = approvalFingerprint(readFileSync(planPath(root, "YAMM-1248"))) as string;
    const p = decide(`node --no-warnings "${REPO_ROOT}/scripts/work-approval.ts" approve "${planPath(root, "YAMM-1248")}" --by "Dana Dev" --fingerprint ${fp}`, REPO_ROOT, { cwd: root });
    check("A3 the native prompt shows it (basis: developer — Dana Dev)", p?.decision === "ask" && p.reason.includes("Expected: Hide the wishlist option while a trailer plays (basis: developer — Dana Dev)"), p?.reason);
  }

  /* ── L1. legacy (D3) ──────────────────────────────────────────────────────── */
  {
    const root = repo();
    const ev = { title: "Checkout total ignores coupon", steps: ["Apply SAVE10", "Open checkout"], expected: "Total shows the 10% discount", actual: "Total shows the full price" };
    const rp = report({ ...ev, expected_basis: "stated", expected_source: "Expected result", source_text: "Expected result: Total shows the 10% discount" });
    api.scaffoldPlan({ root, external: "PAY-9", report: rp, platform: "android", deviceType: "mobile", author: "a", date: "2026-12-22" });
    writeFileSync(planPath(root, "PAY-9"), fill(readFileSync(planPath(root, "PAY-9"), "utf-8"), "- None."));
    // Rewrite the snapshot exactly as 0.9.8 wrote it: no expected_basis / expected_source.
    const intake = normalizeBug({ origin: "external", external_ref: "PAY-9", ...ev, expected_basis: "stated", expected_source: "x", source_text: ev.expected });
    const old = buildSnapshot({ ...intake, evidence: { ...intake.evidence, expected_basis: undefined, expected_source: undefined } }, { source_type: "json-report", source_ref: "r.json", source_fingerprint: null });
    writeFileSync(join(root, "docs/bugs/PAY-9/bug-report.json"), JSON.stringify(old, null, 2) + "\n");
    check("L1 a 0.9.8 snapshot has no basis and still verifies", !("expected_basis" in old.evidence));
    const s = api.startBug({ root, external: "PAY-9" });
    check("L1 it reads as legacy — never stated — and the draft asks for its provenance first, not approval", s?.expected_basis === "legacy" && s.outcome === "BUG_EXPECTED_PROVENANCE_REQUIRED" && s.proceed === "reread-evidence", show(s));
    const fp = approvalFingerprint(readFileSync(planPath(root, "PAY-9"))) as string;
    const p = decide(`node --no-warnings "${REPO_ROOT}/scripts/work-approval.ts" approve "${planPath(root, "PAY-9")}" --by "Dana Dev" --fingerprint ${fp}`, REPO_ROOT, { cwd: root });
    check("L1 the prompt says legacy — provenance not recorded", p?.reason?.includes("(basis: legacy — provenance not recorded)"), p?.reason);
    api.checkPlan({ root, external: "PAY-9" }); // the command always checks before approval; check records the premises
    // RC clarification (D3): legacy evidence is never a verified fact, so a draft never becomes approved on it.
    const no = approveWorkPackage(planPath(root, "PAY-9"), { by: "Dana Dev", fingerprint: fp });
    check("L1 a legacy draft is not approved until its provenance is recorded (EXPECTED_PROVENANCE_REQUIRED)", no.ok === false && no.code === "EXPECTED_PROVENANCE_REQUIRED", JSON.stringify(no).slice(0, 200));
    const per = api.persistEvidence({ root, external: "PAY-9", report: rp });
    check("L1 the same evidence read again adds its provenance, fingerprint unchanged", per?.outcome === "PROVENANCE_ADDED" && per.bug_evidence_fingerprint === old.bug_evidence_fingerprint, JSON.stringify(per));
    const ok = approveWorkPackage(planPath(root, "PAY-9"), { by: "Dana Dev", fingerprint: fp });
    check("L1 …then the same plan (fingerprint unchanged) is approved as one decision", ok.ok === true, JSON.stringify(ok).slice(0, 200));
    check("L1 …and the approved plan stays approved", api.startBug({ root, external: "PAY-9" })?.outcome === "BUG_PLAN_APPROVED");
    const stripped = JSON.parse(readFileSync(join(root, "docs/bugs/PAY-9/bug-report.json"), "utf-8"));
    delete stripped.evidence.expected_basis; delete stripped.evidence.expected_source;
    writeFileSync(join(root, "docs/bugs/PAY-9/bug-report.json"), JSON.stringify(stripped));
    check("L1 stripping a recorded basis to look legacy breaks the seal (invalid, never legacy)", api.startBug({ root, external: "PAY-9" })?.outcome === "BUG_EVIDENCE_SNAPSHOT_INVALID");
  }

  /* ── C4 premises, C5 evidence paths, C6 legacy resume ─────────────────────── */
  {
    const ev = { title: "Trailer wishlist option", steps: ["Play a trailer", "Open the 3-dots menu"], actual: "Option doesn't function", expected: "Hide the wishlist option while a trailer plays", expected_basis: "developer", expected_source: "Dana Dev" };
    const root = repo();
    // Alex's case: the analysis relied on an uncommitted change that later vanished.
    writeFileSync(join(root, "app/src/main/Wishlist.kt"), "fun showWishlistOption(isTrailer: Boolean) = false // staged experiment\n");
    spawnSync("git", ["-C", root, "add", "-A"]);
    const rp = report(ev);
    api.scaffoldPlan({ root, external: "YAMM-2001", report: rp, platform: "android", deviceType: "mobile", author: "a", date: "2026-12-22" });
    writeFileSync(planPath(root, "YAMM-2001"), fill(readFileSync(planPath(root, "YAMM-2001"), "utf-8"), "- None."));
    const c1 = api.checkPlan({ root, external: "YAMM-2001" });
    check("C4 the first check records the plan's premises (the affected files as they are now)", c1?.ok === true && existsSync(join(root, "docs/bugs/YAMM-2001/plan-premises.json")) && c1.premises?.files >= 1, show(c1));
    spawnSync("git", ["-C", root, "reset", "-q", "--hard"]);
    const c2 = api.checkPlan({ root, external: "YAMM-2001" });
    check("C4 the premise vanished (the staged change was discarded) → PLAN_PREMISE_CHANGED at check", (c2?.problems ?? []).some((p: any) => p.code === "PLAN_PREMISE_CHANGED" && /Wishlist\.kt/.test(p.message)), show(c2));
    const wa = approveWorkPackage(planPath(root, "YAMM-2001"), { by: "Dana Dev", fingerprint: approvalFingerprint(readFileSync(planPath(root, "YAMM-2001"))) as string });
    check("C4 …and at approval: nothing is approved", wa.ok === false && wa.code === "PLAN_PREMISE_CHANGED", JSON.stringify(wa).slice(0, 200));
    // A re-analysis (the plan body changes) records fresh premises.
    writeFileSync(planPath(root, "YAMM-2001"), readFileSync(planPath(root, "YAMM-2001"), "utf-8").replace("Only the trailer context menu.", "Only the trailer context menu (re-analysed)."));
    check("C4 a re-analysed plan records fresh premises and passes", api.checkPlan({ root, external: "YAMM-2001" })?.ok === true);

    const original = readFileSync(planPath(root, "YAMM-2001"), "utf-8");
    const withRef = (ref: string) => original.replace("[evidence: app/src/main/Wishlist.kt]", `[evidence: ${ref}]`);
    for (const bad of ["/private/tmp/yamm-1248.json", "/Users/alex/Downloads/report.json", "../other/x.kt", "tmp/report.json", "C:\\Users\\alex\\r.json"]) {
      writeFileSync(planPath(root, "YAMM-2001"), withRef(bad));
      const c = api.checkPlan({ root, external: "YAMM-2001" });
      check(`C5 [evidence: ${bad}] → EVIDENCE_PATH_INVALID`, (c?.problems ?? []).some((p: any) => p.code === "EVIDENCE_PATH_INVALID"), show(c));
    }
    writeFileSync(planPath(root, "YAMM-2001"), withRef("docs/bugs/YAMM-2001/bug-report.json"));
    check("C5 the canonical snapshot is accepted", !(api.checkPlan({ root, external: "YAMM-2001" })?.problems ?? []).some((p: any) => /EVIDENCE_PATH/.test(p.code)));
    writeFileSync(planPath(root, "YAMM-2001"), withRef("app/src/main/NotYet.kt"));
    const cm = api.checkPlan({ root, external: "YAMM-2001" });
    check("C5 a repository path that doesn't exist yet is a warning, not a refusal", !(cm?.problems ?? []).some((p: any) => /EVIDENCE_PATH/.test(p.code)) && (cm?.warnings ?? []).some((w: any) => w.code === "EVIDENCE_PATH_MISSING"), show(cm));
    writeFileSync(planPath(root, "YAMM-2001"), withRef("app/src/main/Wishlist.kt"));

    // C6: a legacy plan (no snapshot, no report) resumes from the evidence it recorded.
    api.checkPlan({ root, external: "YAMM-2001" });
    const ok = approveWorkPackage(planPath(root, "YAMM-2001"), { by: "Dana Dev", fingerprint: approvalFingerprint(readFileSync(planPath(root, "YAMM-2001"))) as string });
    check("C6 setup: the plan is approved", ok.ok === true, JSON.stringify(ok).slice(0, 200));
    rmSync(join(root, "docs/bugs/YAMM-2001/bug-report.json"));
    const s = api.startBug({ root, external: "YAMM-2001" });
    check("C6 with no snapshot and no report, the plan resumes from its recorded evidence (no BUG_REPORT_REQUIRED)", s?.outcome === "BUG_PLAN_APPROVED" && s.evidence_snapshot?.status === "missing (legacy)" && s.evidence_source === "legacy-plan", show(s));
    check("C6 …declared, with the expected result read as legacy", s?.intake?.warnings?.some((w: any) => w.code === "EVIDENCE_SNAPSHOT_MISSING_LEGACY") && s.intake.evidence.expected_basis === "legacy");
    const per = api.persistEvidence({ root, external: "YAMM-2001" });
    check("C6 nothing is persisted from the plan's own evidence", per?.outcome === "UNCHANGED" && !existsSync(join(root, "docs/bugs/YAMM-2001/bug-report.json")), JSON.stringify(per));
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
console.log(failures === 0 ? "\nall bug-intake-integrity checks passed" : `\n${failures} bug-intake-integrity check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
