/**
 * feature-flow.test.ts
 *
 * Pins Feature Flow continuity (0.8.0): scripts/feature-docs.ts resolves a feature's planning
 * documents deterministically (links first, then a bounded scan; AMBIGUOUS rather than a
 * guess), and scripts/feature-flow.ts says where the feature stands and what comes next —
 * a human approval (file and `status:` line) or the next command, offered under the
 * docs/command-handoff.md Continue rule. Nothing is written; approvals are never changed.
 * 0.9.7 R2: first-time drafts are approved together, once (feature-planning.ts approvePlanningSet).
 *
 *   node --no-warnings scripts/feature-flow.test.ts
 */

import { spawnSync } from "child_process";
import { readFileSync, rmSync, writeFileSync, mkdirSync, unlinkSync } from "fs";
import { join, dirname } from "path";
import { featureStatus } from "./feature-flow.ts";
import { resolveFeatureDocs, detectKind } from "./feature-docs.ts";
import { readFrontmatter } from "./task-resume.ts";
import { PLUGIN_NAME } from "./next-command.ts";
import { FA, DD, TB, PLAN, FEATURE, featureRepo, implement, git, put, faText, legacyFa, tmpRoot, approveWritten, ALL_APPROVED } from "./feature-fixture.ts";
import { migratePlanningDoc } from "./migrate-planning-doc.ts";
import { approvalRequest } from "./feature-approval.ts";
import { approvePlanningSet } from "./feature-planning.ts";

/** An absolute path in the approval command: POSIX `/…` or a Windows drive `D:/…`; never a quote, `$`, `%` or a backtick. */
const ABS_PATH = String.raw`(?:\/|[A-Za-z]:\/)[^"$%${"`"}]+`;
/** The approval command for the login analysis: one literal call — only <your name> left to fill. */
const LITERAL_COMMAND = new RegExp(String.raw`^node --no-warnings "${ABS_PATH}\/scripts\/work-approval\.ts" approve "${ABS_PATH}\/docs\/login\/login-feature-analysis\.md" --kind feature-analysis --by "<your name>" --fingerprint sha256:[0-9a-f]{64}$`);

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
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf-8");
const TMP = tmpRoot("feature-flow-");
const DATA = join(TMP, "plugin-data");
mkdirSync(DATA);
const st = (root: string, extra: Record<string, unknown> = {}) => featureStatus({ root, feature: FEATURE, data: DATA, ...extra });
const show = (x: any) => JSON.stringify({ stage: x.stage, outcome: x.outcome, next: x.next_command?.display, waiting: x.waiting_on, reason: x.reason });
const lineOf = (root: string, rel: string) => readFileSync(join(root, rel), "utf-8").split("\n").findIndex((l) => l.startsWith("status:")) + 1;

try {
  // 1. Kind detection follows the templates' own keys.
  {
    const kinds = [faText(), "---\nfeature: x\nfeature_analysis_link: a\ndetail_level: standard\nstatus: draft\n---\n", "---\nfeature: x\nfeature_analysis_link: a\ndd_link: b\ndev_plan_link: c\nstatus: draft\n---\n", "---\nfeature: x\ndd_link: b\nauthor: y\nstatus: draft\n---\n", "---\nfeature: x\ntask_breakdown_link: t\ngenerated_by: create-dev-qa-notes\n---\n", "---\nbug_key: B-1\nfeature: x\n---\n"]
      .map((t) => detectKind(readFrontmatter(Buffer.from(t))));
    // 0.8.0 audit B1: a Dev-Plan-shaped document is `fa-or-plan` — the keys alone cannot tell it from a legacy analysis; context decides.
    check("kinds: FA, DD and Task Breakdown are told apart; the overlapping FA/Dev-Plan shape is fa-or-plan; a QA handoff and a Bug Work Plan are not planning docs", JSON.stringify(kinds) === JSON.stringify(["feature-analysis", "dd", "task-breakdown", "fa-or-plan", null, null]), JSON.stringify(kinds));
    // B1 regression: the repository's own FA fixtures. Before the fix every one of these was classified "dev-plan".
    const shapes = Object.fromEntries(["fa-v0", "fa-v1", "fa-v1-nofigma", "fa-v2", "fa-v3-stamped", "dd-v1-stamped", "dd-v2-stamped"].map((f) => [f, detectKind(readFrontmatter(readFileSync(join(HERE, "fixtures/planning-docs", `${f}.md`))))]));
    check("B1: no FA fixture is classified a Dev Plan", Object.entries(shapes).filter(([f]) => f.startsWith("fa-")).every(([, k]) => k === "feature-analysis" || k === "fa-or-plan"), JSON.stringify(shapes));
    check("B1: a current-schema FA without the optional ENG-003 fields is a Feature Analysis", shapes["fa-v3-stamped"] === "feature-analysis");
    check("B1: legacy DDs stay DDs", shapes["dd-v1-stamped"] === "dd" && shapes["dd-v2-stamped"] === "dd");
  }

  // The literal-command pattern itself: a Windows drive path is absolute; nothing else loosens.
  {
    const DOCP = "docs/login/login-feature-analysis.md";
    const cmdFor = (script: string, doc: string) => `node --no-warnings "${script}" approve "${doc}" --kind feature-analysis --by "<your name>" --fingerprint sha256:${"a".repeat(64)}`;
    check("literal-command pattern: accepts a POSIX and a Windows drive absolute path", LITERAL_COMMAND.test(cmdFor("/opt/p/scripts/work-approval.ts", `/tmp/r/${DOCP}`)) && LITERAL_COMMAND.test(cmdFor("D:/a/p/scripts/work-approval.ts", `C:/Users/r/AppData/Local/Temp/x/${DOCP}`)));
    const refused = [
      cmdFor("$PLUGIN/scripts/work-approval.ts", `/tmp/r/${DOCP}`),
      cmdFor("${CLAUDE_PLUGIN_ROOT}/scripts/work-approval.ts", `/tmp/r/${DOCP}`),
      cmdFor("%PLUGIN%/scripts/work-approval.ts", `C:/r/${DOCP}`),
      cmdFor("D:/a/p/scripts/work-approval.ts", `C:/r/$(pwd)/${DOCP}`),
      cmdFor("/opt/p/scripts/work-approval.ts", "`pwd`/" + DOCP),
      cmdFor("scripts/work-approval.ts", `/tmp/r/${DOCP}`),
      cmdFor("D:scripts/work-approval.ts", `/tmp/r/${DOCP}`),
      `cmd /c ${cmdFor("D:/a/p/scripts/work-approval.ts", `C:/r/${DOCP}`)}`,
      `bash -c '${cmdFor("/opt/p/scripts/work-approval.ts", `/tmp/r/${DOCP}`)}'`,
    ].filter((c) => LITERAL_COMMAND.test(c));
    check("literal-command pattern: still refuses a shell variable, a cmd variable, a substitution, a relative or drive-relative path, a wrapper", refused.length === 0, JSON.stringify(refused));
  }

  // 2. Stage by stage — each waits on the human approval, never sets it.
  {
    const r = featureRepo(TMP, "s1", { fa: "proposed", only: ["fa"] });
    const a = st(r.root);
    // 0.9.7 R2: a first-time draft does not stop the flow — it is approved with the plan, as one decision.
    check("FA proposed (R2): the flow writes the Design next; the Analysis is approved with the plan", a.stage === "design-missing" && a.planning_approval === "deferred" && a.next_command?.skill === `${PLUGIN_NAME}:dev-design-start` && a.waiting_on === null, show(a));
    // The single-document request is unchanged (still used whenever the set is not clean): asked directly.
    const q = approvalRequest(r.root, "feature-analysis", join(r.root, FA))!;
    check("FA proposed: the single-document approval request names the document and the one answer that approves", q?.kind === "feature-analysis" && q.mode === "approve" && q.question.includes(FA) && q.question.includes("Approve, as <your name>") && /including "yes", "ok" or "continue"/.test(q.question) && q.answer === "Approve, as <your name>", JSON.stringify(q));
    check("FA proposed: the approval command is one literal call — absolute script and document paths, the kind and the shown fingerprint; only <your name> to fill", LITERAL_COMMAND.test(q?.command ?? "") && q.command!.endsWith(q.approval_fingerprint), q?.command ?? "");

    const b = featureRepo(TMP, "s2", { only: ["fa"] });
    const bs = st(b.root);
    check("FA approved, no DD: offers /dev-design-start <feature>", bs.stage === "design-missing" && bs.next_command?.skill === `${PLUGIN_NAME}:dev-design-start` && bs.next_command.args === FEATURE, show(bs));

    const c = featureRepo(TMP, "s3", { dd: "draft", only: ["fa", "dd"] });
    const cs = st(c.root);
    check("DD draft (R2): the flow breaks it into tasks next; the Design is approved with the plan", cs.stage === "breakdown-missing" && cs.planning_approval === "deferred" && cs.next_command?.skill.endsWith(":dev-feature-start"), show(cs));

    const d = featureRepo(TMP, "s4", { only: ["fa", "dd"] });
    const ds = st(d.root);
    check("DD approved, no breakdown: offers /dev-feature-start <feature>", ds.stage === "breakdown-missing" && ds.next_command?.skill === `${PLUGIN_NAME}:dev-feature-start`, show(ds));

    const e = featureRepo(TMP, "s5", { tb: "draft", plan: "draft" });
    const es = st(e.root);
    check("Breakdown and Dev Plan draft: waits on both, by file and line", es.stage === "awaiting-approval" && es.waiting_on?.map((w: any) => w.document).join(",") === `${TB},${PLAN}`, show(es));
    check("Breakdown draft: after approval, the first task", es.after_approval?.args === `${FEATURE} T1`);
  }

  // 2b. 0.9.7 R2: the one planning approval — offered once the set is complete, bound to its content.
  {
    const r = featureRepo(TMP, "set1", { fa: "proposed", dd: "draft", tb: "draft", plan: "draft" });
    const a = st(r.root);
    const q = a.approval_request;
    check("R2 set: all drafts → one approval for the whole planning set", a.stage === "awaiting-approval" && a.planning_approval === "set" && q?.kind === "feature-planning" && [FA, DD, TB, PLAN].every((p) => q.documents.some((d: any) => d.path === p)), show(a));
    check("R2 set: one literal decision call on the Task Breakdown, bound to the plan set's fingerprint", new RegExp(String.raw`^node --no-warnings "${ABS_PATH}\/scripts\/work-approval\.ts" approve "${ABS_PATH}\/docs\/login\/login-task-breakdown\.md" --kind feature-planning --by "<your name>" --fingerprint sha256:[0-9a-f]{64}$`).test(q?.command ?? ""), q?.command);
    check("R2 set: after approval, the first task", a.after_approval?.args === `${FEATURE} T1`);
    const tbAbs = join(r.root, TB);
    const wrong = approvePlanningSet(tbAbs, { by: "Dev One dev@example.com", fingerprint: "sha256:" + "0".repeat(64) });
    check("R2 set: a fingerprint that is not the presented content approves nothing", wrong.ok === false && wrong.code === "FINGERPRINT_MISMATCH" && st(r.root).stage === "awaiting-approval", JSON.stringify(wrong));
    // The content changes after it was presented: the Design (upstream of the plan) is edited.
    put(r.root, DD, readFileSync(join(r.root, DD), "utf-8") + "\nA late change.\n");
    const late = approvePlanningSet(tbAbs, { by: "Dev One dev@example.com", fingerprint: q.approval_fingerprint });
    check("R2 set: a change to an upstream document after presentation approves nothing", late.ok === false && ["FINGERPRINT_MISMATCH", "PLANNING_SET_UNAVAILABLE"].includes(late.code) && (resolveFeatureDocs(r.root, FEATURE) as any).fa.approved === false, JSON.stringify(late));
    const r2 = featureRepo(TMP, "set2", { fa: "proposed", dd: "draft", tb: "draft", plan: "draft" });
    const q2 = st(r2.root).approval_request;
    const noName = approvePlanningSet(join(r2.root, TB), { by: "", fingerprint: q2.approval_fingerprint });
    check("R2 set: an empty label approves nothing", noName.ok === false && (resolveFeatureDocs(r2.root, FEATURE) as any).fa.approved === false, JSON.stringify(noName));
    const ok = approvePlanningSet(join(r2.root, TB), { by: "Dev One dev@example.com", fingerprint: q2.approval_fingerprint });
    const after = st(r2.root);
    check("R2 set: one Yes approves the Analysis, the Design and the plan set, each bound to its content", ok.ok === true && ok.outcome === "PLANNING_APPROVED" && ok.approved.length === 3 && after.stage === "implementation" && after.next_command?.display === `/implement-task ${FEATURE} T1`, JSON.stringify(ok) + show(after));
    const again = approvePlanningSet(join(r2.root, TB), { by: "Dev One dev@example.com", fingerprint: q2.approval_fingerprint });
    check("R2 set: replaying the decision changes nothing (the set is no longer waiting)", again.ok === false && again.code === "PLANNING_SET_UNAVAILABLE", JSON.stringify(again));
    const r3 = featureRepo(TMP, "set3", { tb: "draft", plan: "draft" });
    const s3 = st(r3.root);
    check("R2 set: only the plan set waiting (Analysis and Design approved before) keeps the 0.9.6 single request", s3.stage === "awaiting-approval" && s3.approval_request?.kind === "feature-plan" && s3.planning_approval === undefined, show(s3));
  }

  // 3. Implementation, task by task, and the resume.
  {
    const r = featureRepo(TMP, "impl");
    const a = st(r.root);
    check("all approved: offers the first task", a.stage === "implementation" && a.next_command?.display === `/implement-task ${FEATURE} T1`, show(a));
    implement(r, "T1", "in-progress");
    const b = st(r.root);
    check("an interrupted task is offered again (resume)", b.next_command?.display === `/implement-task ${FEATURE} T1` && /resume T1/.test(b.message), show(b));
    const cli = (root: string) => spawnSync(process.execPath, ["--no-warnings", join(HERE, "feature-flow.ts"), "status", "--root", root, "--feature", FEATURE, "--data", DATA], { encoding: "utf-8" });
    const first = cli(r.root);
    const second = cli(r.root);
    check("resume: a new session (a new process) gets the same answer — the documents and task state are the state", first.status === 0 && first.stdout === second.stdout && JSON.parse(first.stdout).next_command.display === `/implement-task ${FEATURE} T1`);
    implement(r, "T1");
    const c = st(r.root);
    check("T1 complete: offers T2 (its dependency is complete)", c.next_command?.display === `/implement-task ${FEATURE} T2`, show(c));
    implement(r, "T2");
    const d = st(r.root);
    check("every task complete: offers the internal review", d.stage === "review-required" && d.next_command?.skill === `${PLUGIN_NAME}:review-code` && d.next_command.args === `--feature ${FEATURE}`, show(d));
  }

  // 4. Upstream change re-enters at the earliest stale stage; approval stays human.
  {
    const r = featureRepo(TMP, "stale");
    // The approved analysis's body edited in place (its approval keys kept): the approval is now stale.
    put(r.root, FA, readFileSync(join(r.root, FA), "utf-8").replace("Sign in with email and a one-time code.", "Sign in with a passkey instead."));
    const s = st(r.root);
    // 0.9.6: the analysis itself changed after its approval — the earliest step is its re-approval.
    check("FA body changed after its approval: the analysis is re-approved first (re-approve, approval_stale)", s.stage === "awaiting-approval" && s.approval_request?.kind === "feature-analysis" && s.approval_request.mode === "re-approve" && s.waiting_on?.[0]?.approval_status === "approval_stale", show(s));
    approveWritten(r.root, { fa: "approved" });
    const s2 = st(r.root);
    check("FA body changed after the DD, analysis re-approved: regenerate the DD first", s2.stage === "upstream-stale" && s2.next_command?.display === `/dev-design-start ${FEATURE}`, show(s2));

    // The approved Design changed: it is re-approved as the changed document, then the breakdown
    // written from the old Design is REGENERATED before the plan set's approval is asked for again —
    // a fresh approval of the unchanged plans would not reconcile them with the changed Design.
    const d = featureRepo(TMP, "stale-dd");
    put(d.root, DD, readFileSync(join(d.root, DD), "utf-8") + "\nA material change to the approved Design.\n");
    const d1 = st(d.root);
    check("DD body changed after its approval: the Design itself is re-approved first", d1.stage === "awaiting-approval" && d1.approval_request?.kind === "dd" && d1.approval_request.mode === "re-approve", show(d1));
    approveWritten(d.root, { dd: "approved" });
    const d2 = st(d.root);
    check("…Design re-approved: the breakdown written from the old Design is regenerated (/dev-feature-start) before any plan-set approval is asked", d2.stage === "upstream-stale" && d2.stale === "task-breakdown" && d2.next_command?.display === `/dev-feature-start ${FEATURE}` && d2.approval_request === undefined, show(d2));
  }

  // 5. Deterministic resolution: links win; duplicates are AMBIGUOUS; broken links say so.
  {
    const r = featureRepo(TMP, "amb", { only: ["fa"] });
    put(r.root, "docs/old/login-feature-analysis-2026-10.md", faText());
    const a = st(r.root);
    check("two Feature Analyses for one feature and nothing linking: AMBIGUOUS, never a guess", a.ok === false && a.outcome === "AMBIGUOUS" && a.candidates?.length === 2 && a.next_command === null, show(a));
    const anchored = st(r.root, { doc: FA });
    check("--doc names the one meant", anchored.ok === true && anchored.stage === "design-missing", show(anchored));

    const l = featureRepo(TMP, "links");
    put(l.root, "docs/old/login-feature-analysis-2026-10.md", faText());
    const ls = resolveFeatureDocs(l.root, FEATURE) as any;
    check("links win over the scan: a versioned copy does not make a linked chain ambiguous", ls.ok === true && ls.fa.rel === FA && ls.resolved_by["feature-analysis"] === "link" && ls.resolved_by["task-breakdown"] === "scan");

    const b = featureRepo(TMP, "broken");
    put(b.root, TB, readFileSync(join(b.root, TB), "utf-8").replace(`dd_link: ${DD}`, "dd_link: docs/login/missing-DD.md"));
    const bs = st(b.root);
    check("a link to a missing document is LINK_BROKEN", bs.outcome === "LINK_BROKEN", show(bs));
    check("an invalid feature name is refused", (featureStatus({ root: b.root, feature: "../etc" }) as any).outcome === "FEATURE_ID_INVALID");
  }

  // 5b. B1 — legacy and current Feature Analyses resolve through links and through discovery.
  for (const fx of ["fa-v0", "fa-v1", "fa-v1-nofigma", "fa-v2", "fa-v3-stamped"]) {
    const r = featureRepo(TMP, `legacy-${fx}`, { faRaw: legacyFa(fx) });
    const d = resolveFeatureDocs(r.root, FEATURE) as any;
    check(`B1 ${fx}: the Task Breakdown's link resolves the analysis (no LINK_BROKEN)`, d.ok === true && d.fa?.rel === FA && d.fa.kind === "feature-analysis" && d.resolved_by["feature-analysis"] === "link" && d.devPlan?.rel === PLAN, JSON.stringify([d.outcome, d.reason]));
    const s1 = st(r.root);
    const current = fx === "fa-v3-stamped";
    // 0.9.6: a hand-approved legacy analysis is legacy_unbound — reconfirmed (after migration, when its schema is older), never treated as approved.
    check(`B1 ${fx}: ${current ? "a current-schema analysis approved through the helper proceeds to implementation" : "a hand-approved older analysis waits for reconfirmation, migration first — never treated as approved"}`, current ? s1.stage === "implementation" && s1.next_command?.display === `/implement-task ${FEATURE} T1` : s1.stage === "awaiting-approval" && s1.approval_request?.mode === "reconfirm" && s1.approval_request.migrate_first?.[0]?.path === FA && s1.approval_request.command === null && s1.waiting_on?.[0]?.approval_status === "legacy_unbound", show(s1));
    const alone = featureRepo(TMP, `legacy-alone-${fx}`, { faRaw: legacyFa(fx), only: ["fa"] });
    const s2 = st(alone.root);
    check(`B1 ${fx}: discovered without a breakdown — resolved as the analysis, never "analysis missing"`, current ? s2.stage === "design-missing" : s2.stage === "awaiting-approval" && s2.approval_request?.kind === "feature-analysis", show(s2));
  }
  {
    // The full route for a legacy analysis: migrate (frontmatter only), reconfirm, approve the chain — then implementation.
    // fa-v2: its migration (2 → 3) adds only the excluded repo_knowledge_* fields, so the Design written from it
    // still matches. (Migrating fa-v1 adds design-reference fields, and the chain then correctly asks for the
    // Design to be regenerated — in real use /dev-design-start migrates the analysis before writing the Design.)
    const r = featureRepo(TMP, "legacy-route", { faRaw: legacyFa("fa-v2") });
    const m = migratePlanningDoc(join(r.root, FA), { kind: "feature-analysis" });
    const after = st(r.root);
    check("B1 fa-v2 migrated: still not approved — migration never approves; now the plain reconfirmation, with a command", m.status === "migrated" && after.stage === "awaiting-approval" && after.approval_request?.mode === "reconfirm" && !after.approval_request.migrate_first && typeof after.approval_request.command === "string", show(after));
    approveWritten(r.root, ALL_APPROVED);
    const done = st(r.root);
    check("B1 fa-v2 migrated and reconfirmed, chain approved: the flow proceeds to implementation", done.stage === "implementation" && done.next_command?.display === `/implement-task ${FEATURE} T1`, show(done));
  }
  {
    const r = featureRepo(TMP, "legacy-review", { faRaw: legacyFa("fa-v2") });
    migratePlanningDoc(join(r.root, FA), { kind: "feature-analysis" });
    approveWritten(r.root, ALL_APPROVED); // 0.9.6: migrated and reconfirmed, as the flow asks
    implement(r, "T1");
    implement(r, "T2");
    const { featureReviewContext } = await import("./feature-review.ts");
    const c = featureReviewContext({ root: r.root, feature: FEATURE });
    check("B1: a feature with a legacy analysis reaches its internal review", c.outcome === "FEATURE_REVIEW_READY", JSON.stringify([c.outcome, c.reason]));
    const two = featureRepo(TMP, "legacy-two", { faRaw: legacyFa("fa-v1"), only: ["fa"] });
    put(two.root, "docs/old/login-plan.md", legacyFa("fa-v2"));
    const a2 = st(two.root);
    check("B1: two overlapping-shape documents and no breakdown → AMBIGUOUS, never a guess", a2.outcome === "AMBIGUOUS" && a2.candidates?.length === 2, show(a2));
  }

  // 5c. M1 — several Task Breakdowns (Preserve / Version), resolved only by valid review evidence.
  {
    const TB_V2 = "docs/login/login-task-breakdown-v2.md";
    const TB_OLD = "docs/login/login-task-breakdown-2026-10-01.md";
    const one = featureRepo(TMP, "m1-one");
    check("M1: one breakdown resolves by scan", (resolveFeatureDocs(one.root, FEATURE) as any).resolved_by?.["task-breakdown"] === "scan");

    const pres = featureRepo(TMP, "m1-preserve");
    put(pres.root, TB_V2, readFileSync(join(pres.root, TB), "utf-8"));
    const pa = resolveFeatureDocs(pres.root, FEATURE) as any;
    check("M1: Preserve leaves two breakdowns and no review → genuinely AMBIGUOUS", pa.ok === false && pa.outcome === "AMBIGUOUS" && pa.candidates?.length === 2, JSON.stringify(pa));
    check("M1: an explicit --doc selects one", (resolveFeatureDocs(pres.root, FEATURE, TB) as any).tb?.rel === TB);

    const ver = featureRepo(TMP, "m1-version");
    put(ver.root, TB_OLD, readFileSync(join(ver.root, TB), "utf-8"));
    check("M1: Version leaves two breakdowns and no review → AMBIGUOUS", (resolveFeatureDocs(ver.root, FEATURE) as any).outcome === "AMBIGUOUS");

    // Review evidence bound to one breakdown selects it — for review, Pre-PR and readiness alike.
    const rv = featureRepo(TMP, "m1-reviewed");
    implement(rv, "T1");
    implement(rv, "T2");
    const FR = await import("./feature-review.ts");
    const { reviewInput, figmaEvidence } = await import("./feature-fixture.ts");
    const c = FR.featureReviewContext({ root: rv.root, feature: FEATURE });
    const rp = join(TMP, "m1-review.json");
    writeFileSync(rp, JSON.stringify(reviewInput(c.binding)));
    const w = FR.writeFeatureReview({ root: rv.root, feature: FEATURE, review: rp, designEvidence: figmaEvidence(TMP) });
    check("M1 setup: the review is recorded against the breakdown", w.ok === true, JSON.stringify(w));
    put(rv.root, TB_OLD, readFileSync(join(rv.root, TB), "utf-8").replace("| T2 | Login screen |", "| T2 | Old login screen |"));
    const rr = resolveFeatureDocs(rv.root, FEATURE) as any;
    check("M1: valid review evidence selects the reviewed breakdown", rr.ok === true && rr.tb.rel === TB && rr.resolved_by["task-breakdown"] === "review-record" && rr.warnings.some((x: string) => x.includes("internal review")), JSON.stringify([rr.outcome, rr.reason]));
    check("M1: the review verifies fresh with no --doc", FR.verifyFeatureReview({ root: rv.root, feature: FEATURE }).status === "fresh");
    const { prePrGate } = await import("./pre-pr.ts");
    check("M1: /pre-pr resolves the same breakdown with no --doc", prePrGate({ root: rv.root, work: `feature:${FEATURE}`, data: DATA }, { python: () => "python3", browser: () => "/bin/true" }).outcome === "PRE_PR_READY");
    const { readinessCheck } = await import("./pr-readiness.ts");
    check("M1: readiness resolves it too (no FEATURE_DOCS_UNRESOLVED)", !readinessCheck({ root: rv.root, contract: "1", data: DATA }).blockers.some((b: any) => b.code === "FEATURE_DOCS_UNRESOLVED"));

    // Stale evidence never selects: the reviewed breakdown's body changed.
    put(rv.root, TB, readFileSync(join(rv.root, TB), "utf-8").replace("| T1 | Login hook |", "| T1 | Login hook v2 |"));
    const stale = resolveFeatureDocs(rv.root, FEATURE) as any;
    check("M1: stale review evidence does not select a breakdown — AMBIGUOUS, saying why", stale.outcome === "AMBIGUOUS" && /changed since the review/.test(stale.reason), JSON.stringify(stale));
    // The selected breakdown disappears while two others remain.
    put(rv.root, TB_V2, readFileSync(join(rv.root, TB_OLD), "utf-8"));
    unlinkSync(join(rv.root, TB));
    const gone = resolveFeatureDocs(rv.root, FEATURE) as any;
    check("M1: a reviewed breakdown that disappeared selects nothing — AMBIGUOUS, saying why", gone.outcome === "AMBIGUOUS" && /no longer exists/.test(gone.reason), JSON.stringify(gone));
  }

  // 6. Read-only.
  {
    const r = featureRepo(TMP, "ro", { fa: "proposed" });
    implement(r, "T1", "in-progress");
    const before = git(r.root, "status", "--porcelain", "--untracked-files=all");
    const bytes = [FA, DD, TB, PLAN].map((p) => readFileSync(join(r.root, p), "utf-8"));
    st(r.root);
    check("read-only: nothing in the repository changed", git(r.root, "status", "--porcelain", "--untracked-files=all") === before && [FA, DD, TB, PLAN].every((p, i) => readFileSync(join(r.root, p), "utf-8") === bytes[i]));
    for (const f of ["scripts/feature-flow.ts", "scripts/feature-docs.ts"]) {
      const src = read(f).replace(/\/\*\*[\s\S]*?\*\//g, "");
      check(`read-only: ${f} writes no file`, !/writeFileSync|renameSync|appendFileSync|unlinkSync|mkdirSync/.test(src));
      check(`read-only: ${f} never sets an approval`, !/status:\s*approved["'`]?\s*[,)]/.test(src) && !/["']approved["']\s*\)/.test(src));
    }
  }

  // 7. The commands offer the next step from the helper and never approve.
  {
    for (const c of ["commands/analyze-feature.md", "commands/dev-design-start.md", "commands/dev-feature-start.md"]) {
      const t = read(c);
      check(`${c}: ends by asking feature-flow.ts what comes next`, /scripts\/feature-flow\.ts" status/.test(t));
      // 0.9.7 R2: inside the Feature Flow the next step runs without asking (§ Autonomous Feature Flow); the approval stays a decision call.
      check(`${c}: runs the next step without asking (R2 § Autonomous Feature Flow), never a "Continue?" offer`, /at once, without asking/.test(t) && /Autonomous Feature Flow/.test(t) && !/ending `Continue\?`/.test(t));
      check(`${c}: the approval is the decision call in Claude Code's own permission prompt, with no typed name`, /make the decision call at once/.test(t) && /No chat question, no typed name/.test(t) && /\*\*No\*\* records nothing/.test(t));
      check(`${c}: continuing is never an approval`, /never (an )?approv/i.test(t));
    }
    const it = read("commands/implement-task.md");
    const feature = it.slice(it.indexOf("\n## 10. "));
    check("implement-task §10: the feature path runs the next step from feature-flow.ts without asking (R2)", /scripts\/feature-flow\.ts" status/.test(feature) && /Continue without asking/.test(feature) && !/Continue\?`/.test(feature));
    const handoff = read("docs/command-handoff.md");
    check("command-handoff: feature-flow.ts is a next-command helper", /feature-flow\.ts status/.test(handoff));
    // 0.9.7 R2: the thin entry point, adaptive depth and review triage — prose contracts.
    const ono = read("commands/ono.md");
    check("R2 /ono is thin: it reads the existing status helpers and runs the named command, deciding nothing", /bug-implementation\.ts" status bug:<bug_key>/.test(ono) && /feature-flow\.ts" status/.test(ono) && /decides nothing itself/.test(ono) && /Never compose a command the helper didn't name/.test(ono) && !/approve|--by/.test(ono.replace(/approval/g, "")));
    const dd = read("skills/dev-design-start/SKILL.md");
    check("R2 the DD's depth is the planner's judgement from signals, never asked", /Adaptive depth/.test(dd) && /never a question to the developer/.test(dd) && !/Ask the developer two things/.test(dd));
    const pr = read("skills/platform-review/SKILL.md");
    check("R2 review triage: verify at the line, route patch/bad_plan/intent_gap/defer, at most 2 fix rounds", /## 9\. Triage before filing/.test(pr) && /`patch`/.test(pr) && /`bad_plan`/.test(pr) && /`intent_gap`/.test(pr) && /`defer`/.test(pr) && /at most 2 rounds/.test(pr));
    check("R2 command-handoff: the Autonomous Feature Flow names exactly two material decisions", /## Autonomous Feature Flow/.test(handoff) && /\*\*the planning\*\*/.test(handoff) && /\*\*ready\*\*/.test(handoff));
    // 0.9.7 R3: multi-platform integration, consolidated questions, feature delivery — prose contracts.
    const af = read("commands/analyze-feature.md"), dds = read("commands/dev-design-start.md"), dfs = read("commands/dev-feature-start.md");
    check("R3 multi-platform: platform stays exactly one (the lead); others in `## Platforms in scope`, confirmed in the same answer", /\*\*lead platform\*\*/.test(af) && /`## Platforms in scope`/.test(af) && /in that one answer/.test(af) && /exactly \*\*exactly one\*\* platform|resolve to \*\*exactly one\*\* platform/.test(af));
    check("R3 multi-platform: one architect run per platform lane; Comprehensive; sensitive files; Security-sensitive marker", /once per platform/.test(dds) && /exactly that platform's planning lane/.test(dds) && /always `Comprehensive`/.test(dds) && /Security-sensitive: yes/.test(dds) && /Security-sensitive: yes/.test(dfs) && /never as a directory/.test(dfs));
    check("R3 /implement-task refuses a row whose platform is not in the feature's scope", /A row's platform must be in the feature's scope/.test(read("commands/implement-task.md")));
    check("R3 consolidated questions: gathered once, asked in one message, grouped, with recommended defaults", /Consolidated questions/.test(handoff) && /\*\*one message\*\* lists every blocking question/.test(handoff) && /recommended default/.test(handoff));
    const qa = read("commands/create-dev-qa-notes.md");
    check("R3 feature delivery: the ready decision is one native confirmation, then one commit, push and a draft PR — never merge or release", /## 11\. Deliver \(feature\)/.test(qa) && /the developer's Yes is the ready decision/.test(qa) && /git commit -m "feat\(<feature>\)/.test(qa) && /gh pr create --draft/.test(qa) && /never merges and never releases/.test(qa));
    check("the suite is registered", read("scripts/check.ts").includes('"feature-flow"'));
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nall feature-flow checks passed" : `\n${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
