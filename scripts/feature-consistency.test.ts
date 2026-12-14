/**
 * feature-consistency.test.ts
 *
 * Pins DEV-16 B3a document consistency (docs/feature-approval-contract.md § Document consistency):
 * after a material upstream change, a downstream planning document (Detailed Design, Dev Plan / Task
 * Breakdown) is approved again only once it carries a consistency assessment for exactly the current
 * upstream version — `<!-- ono:consistency <kind> sha256:… -->` with a rationale — and every downstream
 * approval records the upstream version it was made against (`approved_upstream`). Exercised through the
 * real CLIs (work-approval.ts, feature-flow.ts, task-state.ts) in real Git repositories.
 *
 *   node --no-warnings scripts/feature-consistency.test.ts
 */

import { spawnSync } from "child_process";
import { readFileSync, rmSync, writeFileSync, unlinkSync } from "fs";
import { join, dirname } from "path";
import { FEATURE, FA, DD, TB, PLAN, featureRepo, ddText, faText, git, put, tmpRoot, readText, type FeatureRepo } from "./feature-fixture.ts";
import { approveFeature, consistencyMarkers, contentFingerprint, verifyFeatureApproval, type FeatureApprovalKind } from "./feature-approval.ts";
import { withFeatureLock } from "./lifecycle-lock.ts";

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
const node = (script: string, args: string[]) => {
  const p = spawnSync(process.execPath, ["--no-warnings", join(HERE, script), ...args], { encoding: "utf-8" });
  try {
    return JSON.parse(p.stdout);
  } catch {
    return { status: "unparsed", stdout: p.stdout, stderr: p.stderr };
  }
};
const KIND_OF: Record<string, FeatureApprovalKind> = { [FA]: "feature-analysis", [DD]: "dd", [TB]: "feature-plan" };
const fp = (r: FeatureRepo, rel: string) => (contentFingerprint(r.root, KIND_OF[rel], join(r.root, rel)) as any).fingerprint as string;
const verify = (r: FeatureRepo, rel: string) => node("work-approval.ts", ["verify", join(r.root, rel), "--kind", KIND_OF[rel]]);
const approveCli = (r: FeatureRepo, rel: string, f = fp(r, rel)) => node("work-approval.ts", ["approve", join(r.root, rel), "--kind", KIND_OF[rel], "--by", "dana", "--fingerprint", f]);
const consistency = (r: FeatureRepo, rel: string) => node("work-approval.ts", ["consistency", join(r.root, rel), "--kind", KIND_OF[rel]]);
const flow = (r: FeatureRepo) => node("feature-flow.ts", ["status", "--root", r.root, "--feature", FEATURE, "--doc", r.tb]);
const start = (r: FeatureRepo, task = "T1") => node("task-state.ts", ["write", "--root", r.root, "--feature", FEATURE, "--task", task, "--state", "in-progress", "--mode", "start", "--breakdown", r.tb, "--payload", '{"platform":"react"}']);
const field = (r: FeatureRepo, rel: string, key: string) => new RegExp(`^${key}: (.*)$`, "m").exec(readText(r.root, rel))?.[1] ?? null;
const setField = (r: FeatureRepo, rel: string, key: string, value: string) => put(r.root, rel, readText(r.root, rel).replace(new RegExp(`^${key}: .*$`, "m"), `${key}: ${value}`));
const RATIONALE = "The Design does not depend on the surface field; the screens, data flow and acceptance mapping are unchanged.";
/** Append an assessment to a document's body: the marker the helper returns, then the label line. */
function assess(r: FeatureRepo, rel: string, marker: string, outcome = "unchanged", rationale = RATIONALE): void {
  put(r.root, rel, `${readText(r.root, rel).replace(/\n*$/, "\n")}\n${marker}\n**Consistency assessment (${outcome}):** ${rationale}\n`);
}
/** A material Feature Analysis change that does not touch its body: a bound field. Re-approved by the person. */
function changeFaField(r: FeatureRepo, value: string): void {
  setField(r, FA, "surface", value);
  const a = approveCli(r, FA);
  if (a.ok !== true) throw new Error(`fixture: FA re-approval ${JSON.stringify(a)}`);
}
const commit = (r: FeatureRepo, m: string) => { git(r.root, "add", "-A"); git(r.root, "commit", "-qm", m); };
const show = (x: any) => JSON.stringify([x?.ok ?? x?.status, x?.code ?? x?.reason ?? x?.stage, String(x?.error ?? x?.summary ?? x?.message ?? "").slice(0, 200)]);

const TMP = tmpRoot("feature-consistency-");
let n = 0;
const repo = (o: Parameters<typeof featureRepo>[2] = {}) => featureRepo(TMP, `r${++n}`, o);

try {
  /* ── 1. initial approval: approved_upstream recorded, no assessment needed ── */
  {
    const r = repo();
    check("C1 initial approvals record approved_upstream: the Design binds the analysis's version, both plan members the Design's", field(r, DD, "approved_upstream") === fp(r, FA) && field(r, TB, "approved_upstream") === fp(r, DD) && field(r, PLAN, "approved_upstream") === fp(r, DD));
    check("C1 the Feature Analysis has no upstream, so no approved_upstream", field(r, FA, "approved_upstream") === null);
    const c = consistency(r, DD);
    check("C1 no assessment is required for an approval that is current", c.ok === true && c.required === false && c.basis === "current", show(c));
    const d = repo({ dd: "draft" });
    const c2 = consistency(d, DD);
    const a = approveCli(d, DD);
    check("C1 an initial approval (no earlier approval anywhere) needs no assessment", c2.required === false && c2.basis === "initial" && a.ok === true, show(a));
    check("C1 tasks start on the approved chain", start(r).status === "written");
  }

  /* ── 2. material change, no revision needed: assess, record the rationale, re-approve ── */
  {
    const r = repo();
    const ddBefore = readText(r.root, DD);
    changeFaField(r, "checkout");
    const c = consistency(r, DD);
    check("C2 a bound-field change of the analysis is a material upstream change: an assessment is required", c.required === true && c.ok === false && c.basis === "upstream-changed" && c.reasons[0].code === "CONSISTENCY_ASSESSMENT_REQUIRED", show(c));
    const refused = approveCli(r, DD);
    check("C2 re-approval before the assessment is refused, nothing written", refused.ok === false && refused.code === "CONSISTENCY_ASSESSMENT_REQUIRED" && readText(r.root, DD) === ddBefore, show(refused));
    const f = flow(r);
    check("C2 the flow stops at consistency-assessment-required, with the marker to write and no approval question", f.stage === "consistency-assessment-required" && f.consistency?.marker === c.marker && f.approval_request === undefined && /its correctness is the approver's judgement/.test(f.message), show(f));
    const s = start(r);
    check("C2 a task start is refused while the assessment is missing", s.status === "refused" && s.reason === "PLANNING_NOT_APPROVED" && s.flow_stage === "consistency-assessment-required", show(s));
    assess(r, DD, c.marker);
    const f2 = flow(r);
    check("C2 with the assessment recorded the approval question shows the rationale and says what the plugin checked", f2.stage === "awaiting-approval" && f2.approval_request.question.includes(RATIONALE) && /checked only that this assessment exists and names the current Feature Analysis/.test(f2.approval_request.question) && /whether it is right is your judgement/.test(f2.approval_request.question), show(f2));
    const a = approveCli(r, DD);
    check("C2 the person re-approves the Design with its assessment; approved_upstream moves to the current analysis", a.ok === true && field(r, DD, "approved_upstream") === fp(r, FA), show(a));
    // The Design's approval fingerprint moved, so the plan set's upstream moved too: it is assessed in turn.
    const cp = consistency(r, TB);
    check("C3 the change reaches the plan set: its upstream Design version changed, so it needs its own assessment", cp.required === true && cp.ok === false && cp.reasons[0].code === "CONSISTENCY_ASSESSMENT_REQUIRED", show(cp));
    assess(r, PLAN, cp.marker, "unchanged", "The tasks implement the same Design sections; only the analysis's surface field changed.");
    const ap = approveCli(r, TB);
    const s2 = start(r);
    check("C3 assessed in either plan member and re-approved: the plan set binds the current Design, and tasks start", ap.ok === true && field(r, TB, "approved_upstream") === fp(r, DD) && s2.status === "written", show(s2));
  }

  /* ── 3. material change requiring revision: regenerate first, then the revised document is assessed ── */
  {
    const r = repo();
    const newFa = readText(r.root, FA).replace("Sign in with email and a one-time code.", "Sign in with email, a one-time code or a passkey.");
    put(r.root, FA, newFa);
    approveCli(r, FA);
    const f = flow(r);
    check("C4 regenerate-first is preserved: an analysis body change sends the Design back to /dev-design-start before any assessment", f.stage === "upstream-stale" && f.stale === "dd", show(f));
    // /dev-design-start regenerates it: a draft with fresh approval keys (the committed version holds the earlier approval).
    put(r.root, DD, ddText(newFa, "draft", "## 25. Acceptance Criteria Mapping\n\n- AC1: the code screen accepts six digits.\n- AC2: a passkey signs in without a code.\n"));
    const c = consistency(r, DD);
    check("C4 the regenerated Design is a revision of an approved one (evidence: the committed record) — its assessment is required", c.required === true && c.basis === "upstream-changed" && c.reasons[0].code === "CONSISTENCY_ASSESSMENT_REQUIRED", show(c));
    assess(r, DD, c.marker, "revised", "Added AC2 for passkey sign-in, following the analysis's new passkey requirement.");
    const v = verify(r, DD);
    const a = approveCli(r, DD);
    check("C4 the revised Design with its revised-assessment is approved by the person", v.status === "draft" && a.ok === true, show(a));
  }

  /* ── 4. missing, empty, stale, mismatched and malformed assessments ── */
  {
    const r = repo();
    changeFaField(r, "checkout");
    const marker = consistency(r, DD).marker as string;
    put(r.root, DD, `${readText(r.root, DD)}\n${marker}\n`);
    check("C5 a marker with no rationale line: CONSISTENCY_RATIONALE_MISSING", approveCli(r, DD).code === "CONSISTENCY_RATIONALE_MISSING");
    put(r.root, DD, readText(r.root, DD).replace(`${marker}\n`, `${marker}\n**Consistency assessment (unchanged):** fine\n`));
    check("C5 a rationale under three words: CONSISTENCY_RATIONALE_MISSING", approveCli(r, DD).code === "CONSISTENCY_RATIONALE_MISSING");
    put(r.root, DD, readText(r.root, DD).replace("**Consistency assessment (unchanged):** fine", "**Consistency assessment (unchanged):**"));
    check("C5 an empty rationale: CONSISTENCY_RATIONALE_MISSING", approveCli(r, DD).code === "CONSISTENCY_RATIONALE_MISSING");
  }
  {
    // Multiple upstream changes before re-approval: an assessment of the intermediate version is stale.
    const r = repo();
    changeFaField(r, "checkout");
    const first = consistency(r, DD).marker as string;
    assess(r, DD, first);
    changeFaField(r, "checkout-v2");
    const c = consistency(r, DD);
    check("C6 two analysis changes before re-approval: the assessment of the first is stale (CONSISTENCY_ASSESSMENT_STALE)", c.ok === false && c.reasons[0].code === "CONSISTENCY_ASSESSMENT_STALE" && c.marker !== first, show(c));
    assess(r, DD, c.marker, "unchanged", "Neither surface value affects the Design's screens or data flow.");
    check("C6 assessed against the current version (the earlier marker kept as history): approved", approveCli(r, DD).ok === true);
  }
  {
    const r = repo();
    changeFaField(r, "checkout");
    const marker = consistency(r, DD).marker as string;
    assess(r, DD, marker.replace(/sha256:[0-9a-f]{64}/, `sha256:${"0".repeat(64)}`));
    check("C7 incorrect upstream binding (another analysis version): stale, refused", approveCli(r, DD).code === "CONSISTENCY_ASSESSMENT_STALE");
    const r2 = repo();
    changeFaField(r2, "checkout");
    const m2 = consistency(r2, DD).marker as string;
    assess(r2, DD, m2.replace("ono:consistency feature-analysis", "ono:consistency dd"));
    check("C7 a marker naming the wrong upstream kind: CONSISTENCY_ASSESSMENT_MISMATCH", approveCli(r2, DD).code === "CONSISTENCY_ASSESSMENT_MISMATCH");
    const r3 = repo();
    changeFaField(r3, "checkout");
    const m3 = consistency(r3, DD).marker as string;
    assess(r3, FA, m3);
    approveCli(r3, FA);
    check("C8 incorrect downstream binding: the Design's assessment written into the analysis does not count for the Design", approveCli(r3, DD).code === "CONSISTENCY_ASSESSMENT_REQUIRED");
    const r4 = repo();
    changeFaField(r4, "checkout");
    const m4 = consistency(r4, DD).marker as string;
    assess(r4, DD, m4);
    approveCli(r4, DD);
    assess(r4, TB, m4);
    check("C8 the Design's assessment copied into the plan set does not assess the plan set's upstream (mismatch)", approveCli(r4, TB).code === "CONSISTENCY_ASSESSMENT_MISMATCH");
    const r5 = repo();
    changeFaField(r5, "checkout");
    put(r5.root, DD, `${readText(r5.root, DD)}\n<!-- ono:consistency feature-analysis sha256:abc -->\n**Consistency assessment (unchanged):** ${RATIONALE}\n`);
    check("C9 a malformed marker: CONSISTENCY_MARKER_MALFORMED", approveCli(r5, DD).code === "CONSISTENCY_MARKER_MALFORMED");
    const r6 = repo();
    changeFaField(r6, "checkout");
    const m6 = consistency(r6, DD).marker as string;
    assess(r6, DD, m6.replace(/([0-9a-f])( -->)$/, (_x, h, e) => `${h === "0" ? "1" : "0"}${e}`));
    check("C9 a tampered marker hash (one digit): no longer the current version, refused", approveCli(r6, DD).ok === false);
  }

  /* ── 5. tampered approval metadata ── */
  {
    const r = repo();
    setField(r, DD, "approved_upstream", `sha256:${"a".repeat(64)}`);
    const v = verify(r, DD);
    check("C10 approved_upstream edited on a current approval: invalid (APPROVAL_UPSTREAM_MISMATCH), never approved", v.status === "invalid" && v.reasons.some((x: any) => x.code === "APPROVAL_UPSTREAM_MISMATCH"), show(v));
    check("C10 …and no task starts on it", start(r).status === "refused");
    setField(r, DD, "approved_upstream", "sha256:xyz");
    check("C10 a malformed approved_upstream: invalid (APPROVAL_UPSTREAM_MALFORMED)", verify(r, DD).reasons?.some((x: any) => x.code === "APPROVAL_UPSTREAM_MALFORMED"));
    const r2 = repo();
    put(r2.root, FA, readText(r2.root, FA).replace(/^(approved_fingerprint: .*)$/m, `$1\napproved_upstream: sha256:${"b".repeat(64)}`));
    check("C10 approved_upstream on the analysis (no upstream): invalid (APPROVAL_UPSTREAM_UNEXPECTED)", verify(r2, FA).reasons?.some((x: any) => x.code === "APPROVAL_UPSTREAM_UNEXPECTED"));
    // A stale Design whose working-tree approved_upstream is forged to the current analysis to skip the assessment.
    const r3 = repo();
    changeFaField(r3, "checkout");
    setField(r3, DD, "approved_upstream", fp(r3, FA));
    const c = consistency(r3, DD);
    check("C11 approved_upstream forged on a stale Design (the committed record says otherwise): untrusted — the assessment is still required", c.required === true && c.basis === "upstream-unknown" && approveCli(r3, DD).code === "CONSISTENCY_ASSESSMENT_REQUIRED", show(c));
  }

  /* ── 6. downstream change after assessment; locking and compare-before-write ── */
  {
    const r = repo();
    changeFaField(r, "checkout");
    const marker = consistency(r, DD).marker as string;
    assess(r, DD, marker);
    const shown = fp(r, DD);
    put(r.root, DD, readText(r.root, DD).replace("- AC1: the code screen accepts six digits.", "- AC1: the code screen accepts six digits and pastes."));
    check("C12 the Design changed after the assessment was shown: the shown fingerprint no longer approves it", approveCli(r, DD, shown).code === "FINGERPRINT_MISMATCH");
    check("C12 the assessment still names the current analysis, so the current Design (with it) is approvable", approveCli(r, DD).ok === true);
    put(r.root, DD, readText(r.root, DD).replace("and pastes", "and pastes a code"));
    const c = consistency(r, DD);
    check("C12 a later downstream-only revision (analysis unchanged since approval) needs no new assessment", c.required === false && c.basis === "upstream-unchanged" && approveCli(r, DD).ok === true, show(c));
  }
  {
    const r = repo();
    changeFaField(r, "checkout");
    assess(r, DD, consistency(r, DD).marker);
    const held = withFeatureLock(r.root, FEATURE, "test holder", () => approveCli(r, DD)) as any;
    check("C13 approving while another session holds the feature lock: LOCK_BUSY, nothing written", held.ok === false && held.code === "LOCK_BUSY" && verify(r, DD).status !== "approved", show(held));
    const before = readText(r.root, DD);
    const res = approveFeature(r.root, "dd", join(r.root, DD), { by: "dana", fingerprint: fp(r, DD), beforeWrite: (_role, abs) => writeFileSync(abs, `${before}\nA concurrent edit.\n`) });
    check("C13 a concurrent change before the write: refused (CONTENT_CHANGED), the other change kept byte for byte", res.ok === false && res.code === "CONTENT_CHANGED" && readText(r.root, DD) === `${before}\nA concurrent edit.\n`, show(res));
  }

  /* ── 7. line endings, legacy and pre-amendment records ── */
  {
    const r = repo();
    git(r.root, "config", "core.autocrlf", "true");
    for (const f of [FA, DD, TB, PLAN]) unlinkSync(join(r.root, f));
    git(r.root, "checkout", "--", ".");
    const c = consistency(r, DD), cp = consistency(r, TB);
    check("C14 a line-ending-only conversion (real autocrlf checkout) is not a material change: no assessment, tasks start", c.required === false && cp.required === false && start(r).status === "written", show([c.basis, cp.basis]));
    const r2 = repo();
    changeFaField(r2, "checkout");
    assess(r2, DD, consistency(r2, DD).marker);
    put(r2.root, DD, readText(r2.root, DD).replace(/\n/g, "\r\n"));
    check("C14 an assessment in a CRLF document is read exactly as in LF", approveCli(r2, DD).ok === true);
    const f14 = flow(r2);
    check("C14 …and the breakdown built from the LF Design is not regenerated for a CRLF Design whose only change is the assessment", f14.stage === "consistency-assessment-required" && f14.consistency?.upstream?.kind === "dd", show(f14));
  }
  {
    const r = repo({ legacy: true });
    const ok = [FA, DD, TB].map((rel) => approveCli(r, rel));
    check("C15 legacy (status-only) documents are reconfirmed without an assessment: no content-bound relationship existed to assess", ok.every((a) => a.ok === true), show(ok.find((a) => a.ok !== true)));
    check("C15 …and the reconfirmation records approved_upstream from then on", field(r, DD, "approved_upstream") === fp(r, FA));
  }
  {
    // A content-bound approval from before this amendment (no approved_upstream): current → approved as it is.
    const r = repo();
    for (const rel of [DD, TB, PLAN]) put(r.root, rel, readText(r.root, rel).replace(/^approved_upstream: .*\n/m, ""));
    commit(r, "pre-amendment records");
    check("C16 a pre-amendment approval that is current stays approved — never rewritten or invalidated", verify(r, DD).status === "approved" && verify(r, TB).status === "approved" && start(r).status === "written");
    changeFaField(r, "checkout");
    const c = consistency(r, DD);
    check("C16 once it is stale, its upstream relationship is unknown — an explicit assessment is required (no history invented)", c.required === true && c.basis === "upstream-unknown" && c.prior_upstream === null, show(c));
  }

  /* ── 7b. regenerate-first sets aside only the assessment itself ── */
  {
    const r = repo();
    changeFaField(r, "checkout");
    assess(r, DD, consistency(r, DD).marker);
    approveCli(r, DD);
    const f = flow(r);
    check("C19 an added assessment alone does not make the breakdown regenerate (the plan set is assessed instead)", f.stage === "consistency-assessment-required" && f.consistency?.upstream?.kind === "dd", show(f));
    const r2 = repo();
    changeFaField(r2, "checkout");
    assess(r2, DD, consistency(r2, DD).marker);
    put(r2.root, DD, readText(r2.root, DD).replace("- AC1: the code screen accepts six digits.", "- AC1: the code screen accepts eight digits."));
    approveCli(r2, DD);
    const f2 = flow(r2);
    check("C19 an assessment together with a substantive Design change: the breakdown is regenerated first (regenerate-first preserved)", f2.stage === "upstream-stale" && f2.stale === "task-breakdown", show(f2));
  }

  /* ── 8. the task gate and the question gates still apply ── */
  {
    const r = repo();
    changeFaField(r, "checkout");
    assess(r, DD, consistency(r, DD).marker);
    approveCli(r, DD);
    assess(r, PLAN, consistency(r, TB).marker, "unchanged", "Tasks are unaffected by the surface field.");
    approveCli(r, TB);
    node("feature-questions.ts", ["add", "--root", r.root, "--feature", FEATURE, "--question", "Lock after five wrong codes?", "--group", "product", "--needed-before", "implementation", "--source", "review", "--by", "claude"]);
    const s = start(r);
    check("C17 after legitimate reconciliation the implementation question gate still applies", s.status === "refused" && s.reason === "QUESTIONS_BLOCKING_TASK", show(s));
  }

  /* ── 9. contract, read-only CLI, registration ── */
  {
    const r = repo();
    changeFaField(r, "checkout");
    const before = readText(r.root, DD);
    const c = consistency(r, DD);
    check("C18 `work-approval.ts consistency` is read-only and returns the exact marker", readText(r.root, DD) === before && /^<!-- ono:consistency feature-analysis sha256:[0-9a-f]{64} -->$/.test(c.marker));
    const parsed = consistencyMarkers(Buffer.from(`---\nfeature: x\n---\n\n${c.marker}\n\n**Consistency assessment (revised):** Added the passkey flow to the Design.\n`), "x");
    check("C18 the marker parser reads the outcome and rationale (a blank line between them allowed)", parsed.markers[0]?.outcome === "revised" && parsed.markers[0].rationale === "Added the passkey flow to the Design." && parsed.malformed === 0, JSON.stringify(parsed));
    const contract = readFileSync(join(REPO_ROOT, "docs/feature-approval-contract.md"), "utf-8");
    check("R1 the contract documents approved_upstream and the consistency marker", /approved_upstream/.test(contract) && /ono:consistency/.test(contract) && /CONSISTENCY_ASSESSMENT_REQUIRED/.test(contract));
    check("R2 the suite is registered", readFileSync(join(HERE, "check.ts"), "utf-8").includes('"feature-consistency"'));
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nall feature-consistency checks passed" : `\n${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
