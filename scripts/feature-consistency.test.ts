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
import { chainFromDocs, resolveDocs } from "./task-resume.ts";
import { fingerprintBody } from "./migrate-planning-doc.ts";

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
/** Renew an assessment after the content changed: replace the current marker line with the one the helper gives now (a real replacement). */
function remark(r: FeatureRepo, rel: string): void {
  const m = consistency(r, rel).marker as string;
  const up = m.split(" ").slice(0, 4).join(" ");
  put(r.root, rel, readText(r.root, rel).split("\n").map((l) => (l.startsWith(up) ? m : l)).join("\n"));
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
    check("C2 with the assessment recorded the approval question shows the rationale and says what the plugin checked", f2.stage === "awaiting-approval" && f2.approval_request.question.includes(RATIONALE) && /checked only that this assessment exists, names the current Feature Analysis and was recorded against this exact Detailed Design content/.test(f2.approval_request.question) && /whether it is right is your judgement/.test(f2.approval_request.question), show(f2));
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
    // DC-8 (diagnostic since correction A masks the outcome): forged to a third value — neither the committed one nor the current
    // analysis. The comparison with the committed record reports it as untrusted, not as an ordinary upstream change.
    const r4 = repo();
    changeFaField(r4, "checkout");
    setField(r4, DD, "approved_upstream", `sha256:${"c".repeat(64)}`);
    const c4 = consistency(r4, DD);
    check("C11b approved_upstream forged to another value: reported as not recorded reliably (upstream-unknown), not as an upstream change", c4.required === true && c4.basis === "upstream-unknown" && /does not match the committed record/.test(JSON.stringify(c4.reasons)), show(c4));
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
    // Integrity correction B (2026-12-15): the assessment is bound to the content it was recorded against.
    const out = approveCli(r, DD);
    check("C12 a substantive change after the assessment makes it outdated: re-approval refused (CONSISTENCY_ASSESSMENT_OUTDATED), nothing written", out.ok !== true && out.code === "CONSISTENCY_ASSESSMENT_OUTDATED", show(out));
    remark(r, DD);
    check("C12 renewed against the current content (the marker replaced), the Design is approvable", approveCli(r, DD).ok === true);
    // Integrity correction A: a downstream-only revision keeps its exemption only when the approval is proven at HEAD.
    commit(r, "approved Design");
    put(r.root, DD, readText(r.root, DD).replace("and pastes", "and pastes a code"));
    const c = consistency(r, DD);
    check("C12 a later downstream-only revision of a committed approval needs no new assessment (proven at HEAD)", c.required === false && c.basis === "upstream-unchanged" && approveCli(r, DD).ok === true, show(c));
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
    remark(r2, DD); // the assessment renewed for the changed Design (correction B), so the Design is approvable
    approveCli(r2, DD);
    const f2 = flow(r2);
    check("C19 an assessment together with a substantive Design change: the breakdown is regenerated first (regenerate-first preserved)", f2.stage === "upstream-stale" && f2.stale === "task-breakdown", show(f2));
  }

  /* ── 7b. B3a corrective amendment (2026-12-15): the regenerate-first exception is exactly one assessment ── */
  {
    // The breakdown's own regenerate-first verdict (the SHARED-013 source comparison), from the real chain code.
    const tbVerdict = (r: FeatureRepo) => chainFromDocs(resolveDocs(r.root, r.tb)).stages.find((x: any) => x.stage === "task-breakdown")?.ownStatus;
    const R3 = "The surface field does not affect the Design.";
    const label = (outcome = "unchanged", text = R3) => `**Consistency assessment (${outcome}):** ${text}`;
    /** A Design after a material analysis change (bound field), with `tail(marker, oldFp)` appended to its body. */
    const amended = (tail: (marker: string, oldFp: string) => string, crlf = false) => {
      const r = repo();
      const oldFp = fp(r, FA);
      changeFaField(r, "checkout");
      const marker = consistency(r, DD).marker as string;
      let text = `${readText(r.root, DD).replace(/\n*$/, "\n")}\n${tail(marker, oldFp)}`;
      if (crlf) text = text.replace(/\r?\n/g, "\r\n");
      put(r.root, DD, text);
      return r;
    };
    const SCOPE = "## 26. New scope\n\n- AC2: SSO sign-in is required.\n";
    const ROW = "| T9 | SSO | react | `src/login/Sso.ts` | — | S | SSO works |\n";

    const ok1 = amended((m) => `${m}\n${label()}\n`);
    check("C19b a valid assessment-only change (exact block, current analysis): the breakdown is not regenerated", tbVerdict(ok1) === "current", String(tbVerdict(ok1)));
    const okBlank = amended((m) => `${m}\n\n${label("revised", "Revised the screens for the new surface field.")}\n`);
    check("C19b the permitted blank line between marker and label still qualifies", tbVerdict(okBlank) === "current", String(tbVerdict(okBlank)));

    const head = amended((m) => `${m}\n${label()}\n${SCOPE}`);
    check("C19c a substantive heading immediately after the label: regenerate-first (the breakdown is stale)", tbVerdict(head) === "stale", String(tbVerdict(head)));
    remark(head, DD); // renewed over the content as written (correction B: the heading is assessed content)
    check("C19c …the renewed assessment is valid for approval (approval and regeneration are separate decisions)", approveCli(head, DD).ok === true);
    check("C19c …and renewing it does not make the heading qualify for the exception", tbVerdict(head) === "stale", String(tbVerdict(head)));
    const fh = flow(head);
    check("C19c …and the flow sends the breakdown back to /dev-feature-start", fh.stage === "upstream-stale" && fh.stale === "task-breakdown", show(fh));

    const mal = amended((m) => `${m}\n${label()}\n\n<!-- ono:consistency feature-analysis sha256:0 -->\n${label("unchanged", "whatever text here now")}\n${ROW}`);
    check("C19d a task-table row after a malformed marker: regenerate-first", tbVerdict(mal) === "stale", String(tbVerdict(mal)));
    const malOnly = amended(() => `<!-- ono:consistency feature-analysis sha256:0 -->\n${label()}\n`);
    check("C19d a malformed marker alone does not qualify", tbVerdict(malOnly) === "stale", String(tbVerdict(malOnly)));
    const loose = amended((m) => `${m.replace("<!-- ", "<!--  ")}\n${label()}\n`);
    check("C19d a non-canonical marker (extra space) does not qualify", tbVerdict(loose) === "stale", String(tbVerdict(loose)));

    // Canonical two-fingerprint markers (correction B), so the stale upstream fingerprint alone decides (AM-2), not the grammar.
    const ANY_D = `sha256:${"d".repeat(64)}`;
    const stale = amended((_m, old) => `<!-- ono:consistency feature-analysis ${old} ${ANY_D} -->\n${label()}\n`);
    check("C19e a stale upstream fingerprint (the earlier analysis): regenerate-first", tbVerdict(stale) === "stale", String(tbVerdict(stale)));
    const kind = amended((m) => `${m.replace("feature-analysis", "dd")}\n${label()}\n`);
    check("C19e the wrong upstream kind (dd) with the current fingerprint: regenerate-first", tbVerdict(kind) === "stale", String(tbVerdict(kind)));
    const hist = amended((m, old) => `<!-- ono:consistency feature-analysis ${old} ${ANY_D} -->\n${label()}\n\n${m}\n${label()}\n`);
    check("C19e an earlier (stale) assessment added together with the current one: regenerate-first", tbVerdict(hist) === "stale", String(tbVerdict(hist)));

    const dup = amended((m) => `${m}\n${label()}\n\n${m}\n${label()}\n`);
    check("C19f duplicate assessment blocks for the current analysis: ambiguous, regenerate-first", tbVerdict(dup) === "stale", String(tbVerdict(dup)));
    const amb = amended((m) => `${m}\n${label()}\n\nSee ${m.slice(5, -4).trim()} above.\n`);
    check("C19f a second mention of the current marker (ambiguous): regenerate-first", tbVerdict(amb) === "stale", String(tbVerdict(amb)));

    const multi = amended((m) => `${m}\n${label()}\nThe acceptance mapping is unchanged as well.\n`);
    remark(multi, DD); // the continuation is assessed content (correction B), so the marker is renewed over it
    check("C19g a multi-line rationale is valid for approval", approveCli(multi, DD).ok === true);
    check("C19g …but does not qualify for the exception: regenerate-first", tbVerdict(multi) === "stale", String(tbVerdict(multi)));

    const short = amended((m) => `${m}\n**Consistency assessment (unchanged):** fine\n`);
    check("C19g a label whose rationale is not valid (under three words) does not qualify", tbVerdict(short) === "stale", String(tbVerdict(short)));

    const adjAfter = amended((m) => `${m}\n${label()}\n\n${SCOPE}`);
    check("C19h a substantive change after an otherwise valid assessment (blank line between): regenerate-first", tbVerdict(adjAfter) === "stale", String(tbVerdict(adjAfter)));
    const adjBefore = amended((m) => `${ROW}${m}\n${label()}\n`);
    check("C19h a task row directly before an otherwise valid assessment: regenerate-first", tbVerdict(adjBefore) === "stale", String(tbVerdict(adjBefore)));

    const crlf = amended((m) => `${m}\n${label()}\n`, true);
    check("C19i LF/CRLF: the exact block in a CRLF Design qualifies exactly as in LF", tbVerdict(crlf) === "current", String(tbVerdict(crlf)));
    const crlfHead = amended((m) => `${m}\n${label()}\n${SCOPE}`, true);
    check("C19i LF/CRLF: …and the heading-after-label case is regenerated in CRLF too", tbVerdict(crlfHead) === "stale", String(tbVerdict(crlfHead)));

    // Survivor-driven cases (AM-2, AM-4, AM-7): inputs where only the named guard decides.
    /** As if the breakdown had been regenerated from the Design as it is now (its SHARED-013 source value moved). */
    const regenerated = (r: FeatureRepo) => setField(r, TB, "source_fingerprint", fingerprintBody(Buffer.from(readText(r.root, DD))));
    let earlier = "";
    const preMention = amended((m, old) => { earlier = old; return `${m.replace("-->", "extra -->")}\n`; });
    regenerated(preMention);
    put(preMention.root, DD, `${readText(preMention.root, DD).replace(/\n*$/, "\n")}\n<!-- ono:consistency feature-analysis ${earlier} ${ANY_D} -->\n${label()}\n`);
    check("C19e a stale exact block added where the Design already mentions the current analysis's marker: regenerate-first", tbVerdict(preMention) === "stale", String(tbVerdict(preMention)));
    const dupAfter = amended((m) => `${m}\n${label()}\n`);
    regenerated(dupAfter);
    put(dupAfter.root, DD, `${readText(dupAfter.root, DD).replace(/\n*$/, "\n")}\n${consistency(dupAfter, DD).marker}\n${label()}\n`);
    check("C19f a duplicate of the assessment the breakdown was generated with, appended after it: ambiguous, regenerate-first", tbVerdict(dupAfter) === "stale", String(tbVerdict(dupAfter)));
    const rowTight = repo();
    changeFaField(rowTight, "checkout");
    put(rowTight.root, DD, `${readText(rowTight.root, DD).replace(/\n*$/, "\n")}${ROW}${consistency(rowTight, DD).marker}\n${label()}\n`);
    check("C19h a task row directly after the body and directly before an otherwise valid assessment (no blank line): regenerate-first", tbVerdict(rowTight) === "stale", String(tbVerdict(rowTight)));

    const plain = amended(() => SCOPE);
    check("C19j normal regenerate-first is unchanged: a substantive Design change with no assessment", tbVerdict(plain) === "stale", String(tbVerdict(plain)));
  }

  /* ── 7c. integrity correction A (2026-12-15): approved_upstream proven at HEAD ── */
  {
    /** The Feature Analysis changed and was re-approved; the Design's approved_upstream hand-set to the current analysis. */
    const forged = (o: { commitForgery: boolean; downstreamEdit: boolean }) => {
      const r = repo();
      changeFaField(r, "checkout");
      commit(r, "analysis re-approved");
      if (o.downstreamEdit) put(r.root, DD, readText(r.root, DD).replace("six digits.", "six digits (numeric keypad)."));
      setField(r, DD, "approved_upstream", fp(r, FA));
      if (o.commitForgery) commit(r, "forged approved_upstream");
      return r;
    };
    const f1 = forged({ commitForgery: false, downstreamEdit: false });
    const c1 = consistency(f1, DD);
    check("CA-1 an uncommitted approved_upstream forgery: untrusted, the assessment is still required", c1.required === true && c1.basis === "upstream-unknown" && approveCli(f1, DD).code === "CONSISTENCY_ASSESSMENT_REQUIRED", show(c1));
    const f2 = forged({ commitForgery: true, downstreamEdit: false });
    const c2 = consistency(f2, DD);
    check("CA-2 a committed forgery without a downstream edit: not proven at HEAD, the assessment is required", c2.required === true && c2.basis === "upstream-unknown" && /could not be proven/.test(JSON.stringify(c2.reasons)), show(c2));
    check("CA-2 …and re-approval without it is refused, nothing written", approveCli(f2, DD).code === "CONSISTENCY_ASSESSMENT_REQUIRED" && field(f2, DD, "approved_upstream") === fp(f2, FA));
    const f3 = forged({ commitForgery: true, downstreamEdit: true });
    const c3 = consistency(f3, DD);
    check("CA-3 a committed forgery with a downstream edit: the assessment is required", c3.required === true && c3.basis === "upstream-unknown", show(c3));
    check("CA-6 no forgery restores the stale approval or authorizes a task (fresh human approval still needed)", [f1, f2, f3].every((r) => verify(r, DD).status === "approval_stale" && start(r).status === "refused"));
    assess(f2, DD, c2.marker);
    check("CA-6 …after a real assessment, the person's approval succeeds", approveCli(f2, DD).ok === true);

    // A forged current upstream identity in both plan-set members (they agree), committed.
    const p = repo();
    put(p.root, DD, readText(p.root, DD).replace("six digits.", "six digits, masked."));
    assess(p, DD, consistency(p, DD).marker);
    approveCli(p, DD);
    commit(p, "Design revised and approved");
    for (const rel of [TB, PLAN]) setField(p, rel, "approved_upstream", fp(p, DD));
    commit(p, "forged plan-set approved_upstream");
    const cp = consistency(p, TB);
    check("CA-4 a forged current upstream identity in both plan-set members (committed): the plan-set assessment is required", cp.required === true && cp.basis === "upstream-unknown", show(cp));

    // Legitimate revisions.
    const d = repo();
    put(d.root, DD, readText(d.root, DD).replace("six digits.", "six digits; errors are announced."));
    const cd = consistency(d, DD);
    check("CA-5 a legitimate downstream-only revision of the committed approval: proven at HEAD, no assessment, approvable", cd.required === false && cd.basis === "upstream-unchanged" && approveCli(d, DD).ok === true, show(cd));
    const u = repo();
    changeFaField(u, "checkout");
    const cu = consistency(u, DD);
    check("CA-7 a legitimate upstream revision: upstream-changed (no proof needed), the assessment is required", cu.required === true && cu.basis === "upstream-changed", show(cu));
    // Missing evidence: the approval was never committed, then the Design was revised.
    const m = repo();
    changeFaField(m, "checkout");
    assess(m, DD, consistency(m, DD).marker);
    approveCli(m, DD); // approved in the working tree, not committed
    put(m.root, DD, readText(m.root, DD).replace("six digits.", "six digits; errors are announced."));
    const cm = consistency(m, DD);
    check("CA-8 missing evidence (approval never committed, then revised): not proven, the assessment is required — never waived", cm.required === true && cm.basis === "upstream-unknown", show(cm));
    // Missing evidence: the Design was never committed (no HEAD version at all), approved, then revised downstream-only.
    const n = repo();
    git(n.root, "rm", "-q", "--cached", DD);
    git(n.root, "commit", "-qm", "Design untracked");
    put(n.root, DD, readText(n.root, DD).replace("six digits.", "six digits; errors are announced."));
    const cn = consistency(n, DD);
    check("CA-8b missing evidence (no committed version of the Design): not proven, the assessment is required", cn.required === true && cn.basis === "upstream-unknown", show(cn));
    // Historical compatibility: a pre-amendment record that is current stays approved; the proof never runs for it.
    const h = repo();
    for (const rel of [DD, TB, PLAN]) put(h.root, rel, readText(h.root, rel).replace(/^approved_upstream: .*\n/m, ""));
    commit(h, "pre-amendment records");
    check("CA-9 a current pre-amendment approval stays approved and tasks start (historical compatibility, current authorization)", verify(h, DD).status === "approved" && start(h).status === "written");
  }

  /* ── 7d. integrity correction B (2026-12-15): the assessment is bound to the assessed content ── */
  {
    const r = repo();
    changeFaField(r, "checkout");
    const c = consistency(r, DD);
    const parts = String(c.marker).split(" ");
    check("CB-1 the marker names the current analysis (U) and the assessed Design content (D)", parts[2] === "feature-analysis" && parts[3] === fp(r, FA) && /^sha256:[0-9a-f]{64}$/.test(parts[4]) && parts[4] !== parts[3], String(c.marker));
    assess(r, DD, c.marker);
    check("CB-1 recorded with its rationale: the assessment is current and the Design approvable", consistency(r, DD).ok === true && approveCli(r, DD).ok === true);
    // Substantive content written directly under the label after the assessment is assessed content: outdated.
    const x = repo();
    changeFaField(x, "checkout");
    assess(x, DD, consistency(x, DD).marker);
    put(x.root, DD, readText(x.root, DD).replace(/\n$/, "\n## 26. New scope\n- AC2: SSO sign-in is required.\n"));
    check("CB-X content added directly under the rationale after the assessment: outdated, never excluded from D", approveCli(x, DD).code === "CONSISTENCY_ASSESSMENT_OUTDATED", show(approveCli(x, DD)));
    // Final approval coverage: the block is approved content; editing only the rationale stales the approval.
    put(r.root, DD, readText(r.root, DD).replace(RATIONALE, `${RATIONALE} Reviewed again.`));
    check("CB-F the approval fingerprint covers the assessment: a rationale-only edit makes the approval stale", verify(r, DD).status === "approval_stale");

    const e = repo();
    changeFaField(e, "checkout");
    assess(e, DD, consistency(e, DD).marker);
    put(e.root, DD, readText(e.root, DD).replace(/\r?\n/g, "\r\n"));
    check("CB-E LF/CRLF: an assessment recorded in LF stays current after a CRLF conversion", consistency(e, DD).ok === true && approveCli(e, DD).ok === true);

    const t = repo();
    changeFaField(t, "checkout");
    const mk = consistency(t, DD).marker as string;
    assess(t, DD, mk.replace(/sha256:[0-9a-f]{64} -->$/, `sha256:${"0".repeat(64)} -->`));
    check("CB-2 an incorrect downstream fingerprint: CONSISTENCY_ASSESSMENT_OUTDATED, refused", approveCli(t, DD).code === "CONSISTENCY_ASSESSMENT_OUTDATED");
    const tu = repo();
    changeFaField(tu, "checkout");
    const mu = consistency(tu, DD).marker as string;
    assess(tu, DD, mu.replace(fp(tu, FA), `sha256:${"1".repeat(64)}`));
    check("CB-3 an incorrect upstream fingerprint: stale, refused", approveCli(tu, DD).code === "CONSISTENCY_ASSESSMENT_STALE");

    const up = repo();
    changeFaField(up, "checkout");
    assess(up, DD, consistency(up, DD).marker);
    changeFaField(up, "web");
    check("CB-U an upstream change after the assessment: stale, refused", approveCli(up, DD).code === "CONSISTENCY_ASSESSMENT_STALE");
    put(up.root, DD, readText(up.root, DD).replace("six digits.", "six digits, masked."));
    check("CB-U2 both changed after the assessment: still refused (stale)", approveCli(up, DD).code === "CONSISTENCY_ASSESSMENT_STALE");
    assess(up, DD, consistency(up, DD).marker);
    check("CB-R1 a new assessment of the current versions (the old one kept as history): approvable", approveCli(up, DD).ok === true);

    const one = repo();
    changeFaField(one, "checkout");
    assess(one, DD, consistency(one, DD).marker);
    const before = consistency(one, DD).marker;
    remark(one, DD);
    check("CB-R2 replacing the current marker converges: the helper's marker is unchanged by the replacement", consistency(one, DD).marker === before && readText(one.root, DD).split(String(before)).length === 2);

    const mal = repo();
    changeFaField(mal, "checkout");
    const m3 = consistency(mal, DD).marker as string;
    assess(mal, DD, m3.split(" ").slice(0, 4).join(" ") + " -->");
    const malformedCode = (a: any) => a.ok !== true && (a.code === "CONSISTENCY_MARKER_MALFORMED" || (a.reasons ?? []).some((x: any) => x.code === "CONSISTENCY_MARKER_MALFORMED"));
    check("CB-M1 the single-fingerprint (B3a branch) marker form reads as malformed", malformedCode(approveCli(mal, DD)), show(approveCli(mal, DD)));
    const inl = repo();
    changeFaField(inl, "checkout");
    const m4 = consistency(inl, DD).marker as string;
    put(inl.root, DD, `${readText(inl.root, DD).replace(/\n*$/, "\n")}\nSee ${m4} for the review.\n**Consistency assessment (unchanged):** ${RATIONALE}\n`);
    check("CB-M1 a marker that is not alone on its line is malformed", malformedCode(approveCli(inl, DD)), show(approveCli(inl, DD)));
    const dup = repo();
    changeFaField(dup, "checkout");
    const m5 = consistency(dup, DD).marker as string;
    assess(dup, DD, m5);
    assess(dup, DD, m5);
    check("CB-M2 duplicate assessments of the current analysis: CONSISTENCY_ASSESSMENT_AMBIGUOUS, refused", approveCli(dup, DD).code === "CONSISTENCY_ASSESSMENT_AMBIGUOUS");

    // The plan set: D covers both members.
    const ps = (memberEdit: "plan" | "tb") => {
      const x = repo();
      put(x.root, DD, readText(x.root, DD).replace("six digits.", "six digits, masked."));
      assess(x, DD, consistency(x, DD).marker);
      approveCli(x, DD);
      setField(x, TB, "source_fingerprint", fingerprintBody(Buffer.from(readText(x.root, DD))));
      setField(x, PLAN, "source_fingerprint", fingerprintBody(Buffer.from(readText(x.root, DD))));
      assess(x, TB, consistency(x, TB).marker);
      const ok = consistency(x, TB).ok === true;
      if (memberEdit === "plan") put(x.root, PLAN, readText(x.root, PLAN).replace("Login.", "Login, with masking."));
      else put(x.root, TB, readText(x.root, TB).replace("stores the session", "stores the session securely"));
      return { x, ok };
    };
    const pp = ps("plan");
    check("CB-P1 a plan-set assessment is current before the edit, and an edit to the Dev Plan makes it outdated", pp.ok && approveCli(pp.x, TB).code === "CONSISTENCY_ASSESSMENT_OUTDATED", show(approveCli(pp.x, TB)));
    const pt = ps("tb");
    check("CB-P2 an edit to the Task Breakdown (outside the block) makes it outdated", pt.ok && approveCli(pt.x, TB).code === "CONSISTENCY_ASSESSMENT_OUTDATED");
    remark(pt.x, TB);
    check("CB-P3 renewed over both members, the plan set is approvable", approveCli(pt.x, TB).ok === true, show(approveCli(pt.x, TB)));

    // Concurrency: content changed between the shown request and the approval.
    const cc = repo();
    changeFaField(cc, "checkout");
    assess(cc, DD, consistency(cc, DD).marker);
    const shown = fp(cc, DD);
    put(cc.root, DD, readText(cc.root, DD).replace("six digits.", "six digits!"));
    check("CB-C a concurrent content change after the request was shown: the shown fingerprint no longer approves", approveCli(cc, DD, shown).code === "FINGERPRINT_MISMATCH");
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
    check("C18 `work-approval.ts consistency` is read-only and returns the exact marker", readText(r.root, DD) === before && /^<!-- ono:consistency feature-analysis sha256:[0-9a-f]{64} sha256:[0-9a-f]{64} -->$/.test(c.marker));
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
