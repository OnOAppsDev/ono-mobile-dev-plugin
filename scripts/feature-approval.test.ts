/**
 * feature-approval.test.ts
 *
 * Pins the Feature Flow approval foundation (0.9.6, DEV-16 B1; docs/feature-approval-contract.md):
 * the four feature kinds, the material content fingerprint with transitive upstream binding
 * (B0 §2), the verification order with legacy_unbound / partial / APPROVAL_INCOMPLETE (§6), the
 * approved_cycle grid for feature kinds and the unchanged bug results, byte-faithful key insertion,
 * compare-before-write, the plan set's conditional rollback, the feature lock at the CLI, and that
 * the feature path imports no bug module.
 *
 *   node --no-warnings scripts/feature-approval.test.ts
 */

import { spawn, spawnSync, execFileSync } from "child_process";
import { closeSync, copyFileSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync, rmSync } from "fs";
import { createHash } from "crypto";
import { join, dirname } from "path";
import { pathToFileURL } from "url";
import * as A from "./feature-approval.ts";
import { FEATURE_KINDS_CLI, approvalFingerprint, verifyApproval, rewriteFrontmatterValues as rewriteBug } from "./work-approval.ts";
import { migratePlanningDoc, fingerprintBody } from "./migrate-planning-doc.ts";
import { featureRepo, faText, tmpRoot, readText, put, git, FA, DD, TB, PLAN, FEATURE } from "./feature-fixture.ts";
import { featureLockKey } from "./lifecycle-lock.ts";
import { aliasesOf } from "./bug-fixture.ts";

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

const TMP = tmpRoot("feature-approval-");
let n = 0;
const DRAFTS = { fa: "proposed", dd: "draft", tb: "draft", plan: "draft" };
const fresh = (o: Record<string, unknown> = DRAFTS) => featureRepo(TMP, `r${++n}`, o as any);
const P = (root: string, rel: string) => join(root, rel);
const PRIMARY: Record<string, string> = { "feature-analysis": FA, dd: DD, "feature-plan": TB };
const verify = (root: string, kind: A.FeatureApprovalKind) => A.verifyFeatureApproval(root, kind, P(root, PRIMARY[kind]));
const fpOf = (root: string, kind: A.FeatureApprovalKind) => verify(root, kind).approval_fingerprint as string;
const approve = (root: string, kind: A.FeatureApprovalKind, by = "dana", extra: Partial<A.ApproveOptions> = {}) =>
  A.approveFeature(root, kind, P(root, PRIMARY[kind]), { by, fingerprint: fpOf(root, kind), ...extra });
function approveChain(root: string, by = "dana"): boolean {
  return (["feature-analysis", "dd", "feature-plan"] as A.FeatureApprovalKind[]).every((k) => approve(root, k, by).ok === true);
}
/** Set a frontmatter line `key: value` (replacing it, or inserting it after `status:`). */
function setField(root: string, rel: string, key: string, value: string | null): void {
  const t = readText(root, rel);
  const eol = t.includes("\r\n") ? "\r\n" : "\n";
  const re = new RegExp(`^${key}:[^\\r\\n]*`, "m");
  const line = value === null ? "" : `${key}: ${value}`;
  let out: string;
  if (re.test(t)) out = value === null ? t.replace(new RegExp(`^${key}:[^\\r\\n]*\\r?\\n`, "m"), "") : t.replace(re, line);
  else out = t.replace(/^(status:[^\r\n]*)/m, `$1${eol}${line}`);
  writeFileSync(P(root, rel), out);
}
const statusOf = (root: string) => ({ fa: verify(root, "feature-analysis").status, dd: verify(root, "dd").status, plan: verify(root, "feature-plan").status });
function withEdit(root: string, rel: string, edit: () => void, fn: () => void): void {
  const before = readFileSync(P(root, rel));
  edit();
  try {
    fn();
  } finally {
    writeFileSync(P(root, rel), before);
  }
}

try {
  /* ── 1. Approval chain, idempotence, re-approval ── */
  {
    const r = fresh();
    const s0 = statusOf(r.root);
    check("A1 drafts verify as draft (FA proposed, DD and the set draft)", s0.fa === "draft" && s0.dd === "draft" && s0.plan === "draft", JSON.stringify(s0));
    check("A2 FA → DD → plan set approve in order and each verifies approved", approveChain(r.root) && JSON.stringify(statusOf(r.root)) === JSON.stringify({ fa: "approved", dd: "approved", plan: "approved" }));
    const before = readText(r.root, TB);
    const again = approve(r.root, "feature-plan");
    check("A3 the same approver approving the same content is an idempotent no-op", again.ok === true && again.changed === false && readText(r.root, TB) === before);
    const other = approve(r.root, "feature-plan", "erez");
    check("A4 another approver re-approves: both documents rewritten, the set approved by them", other.ok === true && other.changed === true && other.written.length === 2 && verify(r.root, "feature-plan").members["task-breakdown"].recorded.approved_by === "erez" && verify(r.root, "feature-plan").members["dev-plan"].recorded.approved_by === "erez");
    const faBefore = verify(r.root, "feature-analysis").approval_fingerprint;
    check("A5 re-approving the analysis by another approver (identical content) leaves DD and the set approved — no cascade", approve(r.root, "feature-analysis", "erez").ok === true && verify(r.root, "feature-analysis").approval_fingerprint === faBefore && statusOf(r.root).dd === "approved" && statusOf(r.root).plan === "approved");
    const fm = readText(r.root, FA).split("\n");
    const at = fm.findIndex((l) => l.startsWith("status:"));
    check("A6 missing approval keys are inserted right after status:, in order", fm[at] === "status: approved" && fm[at + 1] === "approved_by: erez" && /^approved_fingerprint: sha256:[0-9a-f]{64}$/.test(fm[at + 2]));
    check("A7 approval writes no approved_cycle for a feature", !/^approved_cycle:/m.test(readText(r.root, FA)));
  }

  /* ── 2. Must make the approval stale (B0 §2.4) ── */
  {
    const r = fresh();
    approveChain(r.root);
    const stale = (s: string) => s === "approval_stale";
    const notApproved = (s: string) => s !== "approved";
    const FA_FIELDS = ["source_link", "source_fingerprint", "design_reference_status", "design_reference_type", "design_reference", "figma_link", "design_reference_fingerprint", "platform", "device_type", "surface", "capability"];
    const bad: string[] = [];
    for (const f of FA_FIELDS) {
      withEdit(r.root, FA, () => setField(r.root, FA, f, "changed-value"), () => {
        const s = statusOf(r.root);
        if (!(stale(s.fa) && stale(s.dd) && stale(s.plan))) bad.push(`${f}:${JSON.stringify(s)}`);
      });
    }
    check("S1 each bound Feature Analysis field, changed alone, stales the analysis and — transitively — the Design and the plan set", bad.length === 0, bad.join("; "));
    withEdit(r.root, FA, () => setField(r.root, FA, "feature", "other-feature"), () => {
      const s = statusOf(r.root);
      check("S2 the analysis's feature changed: the analysis is stale; the Design and set are never approved (their upstream is another feature)", stale(s.fa) && s.dd === "invalid" && notApproved(s.plan), JSON.stringify(s));
    });
    const DD_FIELDS = ["source_fingerprint", "design_reference_status", "design_reference_type", "design_reference", "figma_link", "platform", "device_type"];
    bad.length = 0;
    for (const f of DD_FIELDS) {
      withEdit(r.root, DD, () => setField(r.root, DD, f, "changed-value"), () => {
        const s = statusOf(r.root);
        if (!(s.fa === "approved" && stale(s.dd) && stale(s.plan))) bad.push(`${f}:${JSON.stringify(s)}`);
      });
    }
    check("S3 each bound Design field, changed alone, stales the Design and the plan set (the analysis stays approved)", bad.length === 0, bad.join("; "));
    copyFileSync(P(r.root, FA), P(r.root, "docs/login/fa-copy.md"));
    withEdit(r.root, DD, () => setField(r.root, DD, "feature_analysis_link", "docs/login/fa-copy.md"), () => {
      const s = statusOf(r.root);
      check("S4 the Design's feature_analysis_link re-pointed (even at identical content) stales it", stale(s.dd) && stale(s.plan), JSON.stringify(s));
    });
    const MEMBER_FIELDS: Array<[string, string[]]> = [
      [PLAN, ["design_reference_status", "design_reference_type", "design_reference", "figma_link", "platform", "device_type"]],
      [TB, ["source_fingerprint", "feature_analysis_link", "design_reference_status", "design_reference_type", "design_reference", "figma_link", "platform", "device_type"]],
    ];
    bad.length = 0;
    for (const [rel, fields] of MEMBER_FIELDS) {
      for (const f of fields) {
        withEdit(r.root, rel, () => setField(r.root, rel, f, f === "feature_analysis_link" ? "docs/login/fa-copy.md" : "changed-value"), () => {
          const s = statusOf(r.root);
          if (!(s.dd === "approved" && stale(s.plan))) bad.push(`${rel}#${f}:${JSON.stringify(s)}`);
        });
      }
    }
    check("S5 each bound Dev Plan and Task Breakdown field, changed alone, stales the plan set", bad.length === 0, bad.join("; "));
    copyFileSync(P(r.root, PLAN), P(r.root, "docs/login/plan-copy.md"));
    withEdit(r.root, TB, () => setField(r.root, TB, "dev_plan_link", "docs/login/plan-copy.md"), () => {
      check("S6 the breakdown's dev_plan_link pointing at another plan stales the set", stale(statusOf(r.root).plan));
    });
    withEdit(r.root, PLAN, () => setField(r.root, PLAN, "dd_link", "docs/login/other-DD.md"), () => {
      const v = verify(r.root, "feature-plan");
      check("S7 a plan whose dd_link differs from the breakdown's: the set is invalid (SET_LINK_MISMATCH)", v.status === "invalid" && v.reasons[0].code === "SET_LINK_MISMATCH");
    });
    bad.length = 0;
    for (const rel of [FA, DD, PLAN, TB]) {
      withEdit(r.root, rel, () => writeFileSync(P(r.root, rel), readText(r.root, rel) + "x"), () => {
        const s = statusOf(r.root);
        const expect = rel === FA ? stale(s.fa) && stale(s.dd) && stale(s.plan) : rel === DD ? stale(s.dd) && stale(s.plan) : stale(s.plan);
        if (!expect) bad.push(`${rel}:${JSON.stringify(s)}`);
      });
    }
    check("S8 one body byte stales the document and everything downstream of it", bad.length === 0, bad.join("; "));
  }

  /* ── 3. Leading bytes (fenced frontmatter) ── */
  {
    const fenced = (t: string) => `# Login — Feature Analysis\n\n\`\`\`yaml\n${t.split("---\n")[1]}\`\`\`\n${t.split("---\n").slice(2).join("---\n")}`;
    const r = fresh({ ...DRAFTS, faRaw: fenced(faText("proposed")) });
    const before = readFileSync(P(r.root, FA));
    const a = approve(r.root, "feature-analysis");
    const after = readFileSync(P(r.root, FA));
    check("L1 a fenced-frontmatter analysis approves; the text above it and the body are byte-identical", a.ok === true && after.toString().startsWith("# Login — Feature Analysis\n\n```yaml\n") && after.toString().endsWith(before.toString().split("```\n").slice(1).join("```\n")));
    withEdit(r.root, FA, () => writeFileSync(P(r.root, FA), readText(r.root, FA).replace("# Login — Feature Analysis", "# Login — Feature Analysis (v2)")), () => {
      check("L2 a change to the text above the frontmatter stales the approval", verify(r.root, "feature-analysis").status === "approval_stale");
    });
  }

  /* ── 4. Must not make the approval stale ── */
  {
    const r = fresh({ ...DRAFTS });
    setField(r.root, FA, "dd_link", null);
    setField(r.root, TB, "qa_handoff_link", null);
    approveChain(r.root);
    const ok = () => JSON.stringify(statusOf(r.root)) === JSON.stringify({ fa: "approved", dd: "approved", plan: "approved" });
    const EXCLUDED: Array<[string, string, string]> = [
      [FA, "dd_link", DD], [FA, "author", "someone-else"], [FA, "date", "2027-01-01"], [FA, "doc_schema_version", "2"],
      [FA, "repo_knowledge_status", "available"], [FA, "repo_knowledge_fingerprint", "abc123"], [FA, "repo_knowledge_reused", "conventions"],
      [DD, "detail_level", "full"], [DD, "dd_generation", "staged"], [DD, "dd_complexity_band", "high"], [DD, "author", "x"], [DD, "date", "2027-01-01"], [DD, "repo_knowledge_status", "available"],
      [PLAN, "author", "x"], [PLAN, "date", "2027-01-01"], [TB, "qa_handoff_link", "docs/qa/login-qa-handoff.md"], [TB, "date", "2027-01-01"],
    ];
    const bad: string[] = [];
    for (const [rel, f, v] of EXCLUDED) withEdit(r.root, rel, () => setField(r.root, rel, f, v), () => { if (!ok()) bad.push(`${rel}#${f}:${JSON.stringify(statusOf(r.root))}`); });
    check("N1 each excluded field, changed alone (including filling the analysis's dd_link and the breakdown's qa_handoff_link), leaves every approval valid", bad.length === 0, bad.join("; "));
    const m = migratePlanningDoc(P(r.root, DD), { kind: "dd" });
    check("N2 a migration of a current-schema document is a no-op and the approval stays valid", m.changed === false && ok(), m.summary);
  }

  /* ── 5. Cross-kind and identity ── */
  {
    const r = fresh();
    approveChain(r.root);
    check("K1 the analysis verified as a plan set is invalid (KIND_MISMATCH), never approved", A.verifyFeatureApproval(r.root, "feature-plan", P(r.root, FA)).status === "invalid");
    check("K2 the analysis verified as a Design is invalid", A.verifyFeatureApproval(r.root, "dd", P(r.root, FA)).reasons[0].code === "KIND_MISMATCH");
    withEdit(r.root, TB, () => setField(r.root, TB, "dev_plan_link", FA), () => {
      check("K3 a breakdown whose dev_plan_link names the analysis: the set is invalid (a document approved as one kind never verifies as another)", verify(r.root, "feature-plan").status === "invalid");
    });
    const fps = new Set([fpOf(r.root, "feature-analysis"), fpOf(r.root, "dd"), fpOf(r.root, "feature-plan")]);
    check("K4 each kind's algorithm id is in its payload, so fingerprints never collide across kinds", fps.size === 3);
    const c = A.contentFingerprint(r.root, "dd", P(r.root, DD)) as A.Content;
    const s = A.contentFingerprint(r.root, "feature-plan", P(r.root, TB)) as A.Content;
    check("K5 the single-document payload's key set is exactly {algorithm, body, fields, leading, upstream}", JSON.stringify(Object.keys(c.payload).sort()) === JSON.stringify(["algorithm", "body", "fields", "leading", "upstream"]));
    check("K6 the set payload's key set is exactly {algorithm, members, upstream}, members {dev-plan, task-breakdown} each {body, fields, leading}", JSON.stringify(Object.keys(s.payload).sort()) === JSON.stringify(["algorithm", "members", "upstream"]) && JSON.stringify(Object.keys((s.payload as any).members).sort()) === JSON.stringify(["dev-plan", "task-breakdown"]) && JSON.stringify(Object.keys((s.payload as any).members["dev-plan"]).sort()) === JSON.stringify(["body", "fields", "leading"]));
    const NOT_IN_PAYLOAD = ["snapshot", "path", "status", "approved_by", "approved_fingerprint", "approved_cycle", "author", "date", "doc_schema_version"];
    check("K7 the payload names no snapshot, storage, status or approval field (forward-compatible with DEV-32)", [...Object.keys(c.payload), ...Object.keys((c.payload as any).fields)].every((k) => !NOT_IN_PAYLOAD.includes(k)));
    check("K8 the Design's payload carries the analysis's content fingerprint as upstream", (c.payload as any).upstream === fpOf(r.root, "feature-analysis") && c.upstream?.path === FA);
    check("K9 the work-approval CLI's feature kinds are exactly feature-approval's", JSON.stringify([...FEATURE_KINDS_CLI].sort()) === JSON.stringify([...A.FEATURE_KIND_NAMES].sort()));
  }

  /* ── 6. Verification order: legacy, incomplete, the approved_cycle grid ── */
  {
    const r = fresh({ fa: "approved", dd: "approved", tb: "approved", plan: "approved", legacy: true });
    const s = statusOf(r.root);
    check("V1 documents approved by hand before 0.9.6 (no binding keys) are legacy_unbound — never approved", s.fa === "legacy_unbound" && s.dd === "legacy_unbound" && s.plan === "legacy_unbound", JSON.stringify(s));
    withEdit(r.root, FA, () => { setField(r.root, FA, "approved_by", "null"); setField(r.root, FA, "approved_fingerprint", "null"); }, () => {
      const v = verify(r.root, "feature-analysis");
      check("V2 status approved with null approval keys (hand-flipped) is invalid APPROVAL_INCOMPLETE, never legacy", v.status === "invalid" && v.reasons.every((x: any) => x.code === "APPROVAL_INCOMPLETE"));
    });
    withEdit(r.root, FA, () => setField(r.root, FA, "approved_by", "dana"), () => {
      check("V3 one binding key present is the bound contract: approved_fingerprint missing → invalid", verify(r.root, "feature-analysis").reasons[0].code === "APPROVAL_INCOMPLETE");
    });
    withEdit(r.root, FA, () => { setField(r.root, FA, "approved_by", "dana"); setField(r.root, FA, "approved_fingerprint", "sha256:abc"); }, () => {
      check("V4 a malformed approved_fingerprint is invalid", verify(r.root, "feature-analysis").reasons[0].code === "APPROVAL_FINGERPRINT_MALFORMED");
    });
    withEdit(r.root, FA, () => { setField(r.root, FA, "approved_by", "n/a"); setField(r.root, FA, "approved_fingerprint", fpOf(r.root, "feature-analysis")); }, () => {
      check("V5 a placeholder approver is invalid", verify(r.root, "feature-analysis").reasons[0].code === "APPROVER_INVALID");
    });
    withEdit(r.root, TB, () => setField(r.root, TB, "status", "draft"), () => {
      check("V6 a legacy plan with a draft breakdown is draft", verify(r.root, "feature-plan").status === "draft");
    });

    const g = fresh();
    approveChain(g.root);
    const CELLS: Array<[string, string | null, boolean]> = [["absent", null, true], ["null", "null", true], ['""', '""', false], ["0", "0", false], ["1", "1", false], ['"1"', '"1"', false], ["[1]", "[1]", false], ["{a: 1}", "{a: 1}", false]];
    const bad: string[] = [];
    for (const [kind, rel] of [["feature-analysis", FA], ["dd", DD], ["feature-plan", TB]] as Array<[A.FeatureApprovalKind, string]>) {
      for (const [name, value, valid] of CELLS) {
        withEdit(g.root, rel, () => { if (value !== null) setField(g.root, rel, "approved_cycle", value); }, () => {
          const v = verify(g.root, kind);
          const good = valid ? v.status === "approved" : v.status === "invalid" && v.reasons.some((x: any) => x.code === "APPROVAL_CYCLE_UNEXPECTED");
          if (!good) bad.push(`${kind} ${name}: ${v.status}`);
        });
      }
    }
    check("V7 approved_cycle grid, feature kinds: absent or null is valid; \"\", 0, 1, \"1\", [1] and an object are invalid APPROVAL_CYCLE_UNEXPECTED", bad.length === 0, bad.join("; "));

    // The bug grid: exactly the 0.9.5 results (derived from a pristine 2d0f309 archive, pinned here).
    const c1 = readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle1.md"));
    const ap = rewriteBug(c1, { status: "approved", approved_by: "dana", approved_fingerprint: approvalFingerprint(c1) as string, approved_cycle: "1" });
    const base = (ap as any).buf.toString("utf-8");
    const BUG: Array<[string, string, string, string]> = [["absent", "", "invalid", "PLAN_INVALID"], ["null", "approved_cycle: null", "invalid", "APPROVAL_CYCLE_MISSING"], ['""', 'approved_cycle: ""', "invalid", "PLAN_INVALID"], ["0", "approved_cycle: 0", "invalid", "PLAN_INVALID"], ["1", "approved_cycle: 1", "approved", ""], ['"1"', 'approved_cycle: "1"', "invalid", "PLAN_INVALID"], ["[1]", "approved_cycle: [1]", "invalid", "PLAN_INVALID"], ["{a: 1}", "approved_cycle: {a: 1}", "invalid", "PLAN_INVALID"]];
    const bugBad = BUG.filter(([, line, status, codes]) => {
      const v = verifyApproval(Buffer.from(base.replace(/^approved_cycle: .*\n/m, line ? `${line}\n` : "")));
      return v.status !== status || (v.reasons ?? []).map((x: any) => x.code).join(",") !== codes;
    });
    check("V8 approved_cycle grid, bug kind: every cell equals the 0.9.5 result (the cycle rule is never applied to features, nor relaxed for bugs)", bugBad.length === 0, bugBad.map((b) => b[0]).join(", "));
  }

  /* ── 7. Approve refusals ── */
  {
    const r = fresh();
    const fp = fpOf(r.root, "feature-analysis");
    const try_ = (o: Partial<A.ApproveOptions>, kind: A.FeatureApprovalKind = "feature-analysis") => A.approveFeature(r.root, kind, P(r.root, PRIMARY[kind]), { by: "dana", fingerprint: fp, ...o });
    const unchanged = (f: () => any, code: string) => { const before = readText(r.root, FA); const x = f(); return x.ok === false && x.code === code && readText(r.root, FA) === before; };
    check("R1 no --fingerprint: FINGERPRINT_REQUIRED, nothing written", unchanged(() => try_({ fingerprint: undefined }), "FINGERPRINT_REQUIRED"));
    check("R2 a malformed --fingerprint: FINGERPRINT_INVALID", unchanged(() => try_({ fingerprint: "abc" }), "FINGERPRINT_INVALID"));
    check("R3 another content's fingerprint: FINGERPRINT_MISMATCH", unchanged(() => try_({ fingerprint: `sha256:${"1".repeat(64)}` }), "FINGERPRINT_MISMATCH"));
    writeFileSync(P(r.root, FA), readText(r.root, FA) + "\nAn edit after the preview.\n");
    check("R4 content changed between preview and approve: FINGERPRINT_MISMATCH, nothing approved", unchanged(() => try_({}), "FINGERPRINT_MISMATCH"));
    git(r.root, "checkout", "--", FA);
    check("R5 no approver: APPROVER_REQUIRED", unchanged(() => try_({ by: "" }), "APPROVER_REQUIRED"));
    check("R6 a placeholder, a colon or surrounding spaces: APPROVER_INVALID", ["n/a", "a:b", " dana", "TBD"].every((by) => unchanged(() => try_({ by }), "APPROVER_INVALID")));
    const ddBefore = readText(r.root, DD);
    const up = A.approveFeature(r.root, "dd", P(r.root, DD), { by: "dana", fingerprint: fpOf(r.root, "dd") });
    check("R7 the Design while its analysis is not approved: UPSTREAM_NOT_APPROVED, nothing written", up.code === "UPSTREAM_NOT_APPROVED" && up.upstream.status === "draft" && readText(r.root, DD) === ddBefore);
    const lg = fresh({ ...DRAFTS, fa: "approved", legacy: true });
    const upl = A.approveFeature(lg.root, "dd", P(lg.root, DD), { by: "dana", fingerprint: fpOf(lg.root, "dd") });
    check("R8 the Design over a legacy-approved analysis: UPSTREAM_NOT_APPROVED naming reconfirmation", upl.code === "UPSTREAM_NOT_APPROVED" && /reconfirm/.test(upl.error));
    withEdit(r.root, FA, () => setField(r.root, FA, "doc_schema_version", "2"), () => {
      check("R9 a document not at the current doc_schema_version: SCHEMA_NOT_CURRENT (migrate first)", A.approveFeature(r.root, "feature-analysis", P(r.root, FA), { by: "dana", fingerprint: fpOf(r.root, "feature-analysis") }).code === "SCHEMA_NOT_CURRENT");
    });
    // B4b (2026-12-16): the kind is available; a planning document is never a QA handoff (feature-qa-handoff.test.ts covers the kind).
    check("R10 feature-qa-handoff: a Feature Analysis is not a QA handoff (KIND_MISMATCH, verify and approve)", A.verifyFeatureApproval(r.root, "feature-qa-handoff", P(r.root, FA)).reasons[0].code === "KIND_MISMATCH" && A.approveFeature(r.root, "feature-qa-handoff", P(r.root, FA), { by: "dana", fingerprint: fp }).code === "KIND_MISMATCH");
    check("R11 an unknown kind is refused", A.approveFeature(r.root, "nope" as any, P(r.root, FA), { by: "dana", fingerprint: fp }).code === "UNKNOWN_KIND");
    check("R12 the lock's feature no longer matching the document: FEATURE_CHANGED", unchanged(() => try_({ feature: "other" }), "FEATURE_CHANGED"));
    withEdit(r.root, DD, () => setField(r.root, DD, "feature_analysis_link", "docs/login/missing.md"), () => {
      const v = verify(r.root, "dd");
      check("R13 a Design whose analysis does not exist is invalid UPSTREAM_MISSING, never approved", v.status === "invalid" && v.reasons[0].code === "UPSTREAM_MISSING");
    });
    put(r.root, "docs/other/fa.md", readText(r.root, FA).replace(/^feature: .*$/m, "feature: other"));
    withEdit(r.root, DD, () => setField(r.root, DD, "feature_analysis_link", "docs/other/fa.md"), () => {
      check("R14 a Design whose analysis is for another feature is invalid UPSTREAM_FEATURE_MISMATCH", verify(r.root, "dd").reasons[0].code === "UPSTREAM_FEATURE_MISMATCH");
    });
    withEdit(r.root, DD, () => setField(r.root, DD, "feature_analysis_link", "../../etc/passwd"), () => {
      check("R15 an upstream link leaving the repository is never followed (UPSTREAM_MISSING)", verify(r.root, "dd").reasons[0].code === "UPSTREAM_MISSING");
    });
    // R16: an upstream that EXISTS outside the repository and is a valid, approved-looking analysis of
    // this very feature — the only thing wrong with it is where it is. It must be refused for exactly
    // that reason, and nothing may be written anywhere.
    const outsideDir = join(TMP, `outside-${n}`);
    mkdirSync(outsideDir, { recursive: true });
    const outsideFa = join(outsideDir, "fa.md");
    writeFileSync(outsideFa, readText(r.root, FA));
    const relEscape = `../${outsideDir.split("/").slice(-1)[0]}/fa.md`;
    for (const [label, link] of [["relative ../ escape", relEscape], ["absolute path", outsideFa]] as Array<[string, string]>) {
      setField(r.root, DD, "feature_analysis_link", link);
      const ddBytes = readFileSync(P(r.root, DD));
      const outsideBytes = readFileSync(outsideFa);
      const v = verify(r.root, "dd");
      const ap = A.approveFeature(r.root, "dd", P(r.root, DD), { by: "dana", fingerprint: v.approval_fingerprint ?? `sha256:${"0".repeat(64)}` });
      check(`R16 ${label}: an upstream analysis outside the repository is invalid UPSTREAM_MISSING (its upstream reason DOCUMENT_UNREADABLE), never followed`, v.status === "invalid" && v.approval_fingerprint === null && v.reasons[0].code === "UPSTREAM_MISSING" && v.reasons[0].upstream?.[0]?.code === "DOCUMENT_UNREADABLE", JSON.stringify(v.reasons));
      check(`R16 ${label}: approve is refused for that reason and writes nothing — the Design and the outside file byte-identical, no approval keys`, ap.ok === false && ap.code === "UPSTREAM_MISSING" && readFileSync(P(r.root, DD)).equals(ddBytes) && readFileSync(outsideFa).equals(outsideBytes) && !/^approved_(by|fingerprint):/m.test(ddBytes.toString()), JSON.stringify(ap).slice(0, 200));
    }
    git(r.root, "checkout", "--", DD);
    check("R16 the repository is unchanged afterwards (no stray or temp file)", git(r.root, "status", "--porcelain", "--untracked-files=all") === "?? docs/other/fa.md");
  }

  /* ── 8. Partial sets, rollback, compare-before-write ── */
  {
    const r = fresh();
    approve(r.root, "feature-analysis");
    approve(r.root, "dd");
    const fp = fpOf(r.root, "feature-plan");
    let threw = false;
    try {
      A.approveFeature(r.root, "feature-plan", P(r.root, TB), { by: "dana", fingerprint: fp, beforeWrite: (role) => { if (role === "task-breakdown") throw new Error("killed between the two documents"); } });
    } catch {
      threw = true;
    }
    const v = verify(r.root, "feature-plan");
    check("P1 interrupted between the Dev Plan and the breakdown: the set is partial — never approved", threw && v.status === "partial" && v.members["dev-plan"].state === "bound" && v.members["task-breakdown"].state === "draft", JSON.stringify(v.members));
    const done = A.approveFeature(r.root, "feature-plan", P(r.root, TB), { by: "dana", fingerprint: fp });
    check("P2 approve again with the same --fingerprint completes it (only the breakdown written)", done.ok === true && JSON.stringify(done.written) === JSON.stringify([TB]) && verify(r.root, "feature-plan").status === "approved");
    setField(r.root, TB, "approved_by", "erez");
    check("P3 both bound to the current content but by two approvers: partial", verify(r.root, "feature-plan").status === "partial");
    const other = A.approveFeature(r.root, "feature-plan", P(r.root, TB), { by: "dana", fingerprint: fp });
    check("P4 re-approval by one approver repairs it", other.ok === true && verify(r.root, "feature-plan").status === "approved");

    const q = fresh();
    approve(q.root, "feature-analysis");
    approve(q.root, "dd");
    const planBefore = readText(q.root, PLAN);
    const rb = A.approveFeature(q.root, "feature-plan", P(q.root, TB), { by: "dana", fingerprint: fpOf(q.root, "feature-plan"), beforeWrite: (role, abs) => { if (role === "task-breakdown") writeFileSync(abs, readFileSync(abs, "utf-8") + "\nsomeone else's edit\n"); } });
    check("P5 the breakdown changed by someone else before its write: CONTENT_CHANGED, the Dev Plan this run wrote is restored, the other change kept", rb.ok === false && rb.code === "CONTENT_CHANGED" && rb.rollback?.[0]?.outcome === "RESTORED" && readText(q.root, PLAN) === planBefore && readText(q.root, TB).includes("someone else's edit"), JSON.stringify(rb));
    check("P6 after the restore the set is not approved", verify(q.root, "feature-plan").status !== "approved");

    const c = fresh();
    approve(c.root, "feature-analysis");
    approve(c.root, "dd");
    const conflict = A.approveFeature(c.root, "feature-plan", P(c.root, TB), { by: "dana", fingerprint: fpOf(c.root, "feature-plan"), beforeWrite: (role, abs) => {
      if (role !== "task-breakdown") return;
      writeFileSync(abs, readFileSync(abs, "utf-8") + "\nedit A\n");
      writeFileSync(P(c.root, PLAN), readText(c.root, PLAN) + "\nedit B to the plan after it was written\n");
    } });
    check("P7 the Dev Plan changed by someone else after this run wrote it: ROLLBACK_CONFLICT_PRESERVED — never a blind rollback; their change is kept", conflict.code === "ROLLBACK_CONFLICT_PRESERVED" && conflict.rollback?.[0]?.outcome === "ROLLBACK_CONFLICT_PRESERVED" && readText(c.root, PLAN).includes("edit B"), JSON.stringify(conflict));
    check("P8 …and the set does not verify as approved", verify(c.root, "feature-plan").status !== "approved");

    const s = fresh();
    const single = A.approveFeature(s.root, "feature-analysis", P(s.root, FA), { by: "dana", fingerprint: fpOf(s.root, "feature-analysis"), beforeWrite: (_r, abs) => writeFileSync(abs, readFileSync(abs, "utf-8") + "\nconcurrent\n") });
    check("P9 a single document changed between the check and the write: CONTENT_CHANGED, the other change kept, not approved", single.code === "CONTENT_CHANGED" && readText(s.root, FA).includes("concurrent") && verify(s.root, "feature-analysis").status !== "approved");
    check("P10 no temp file is left behind", readdirSync(join(s.root, "docs/login")).every((f) => !f.endsWith(".tmp")));
  }

  /* ── 9. Byte preservation: CRLF, comments, approved_cycle null ── */
  {
    const r = fresh();
    for (const rel of [FA, DD, PLAN, TB]) writeFileSync(P(r.root, rel), readText(r.root, rel).replace(/\r?\n/g, "\r\n").replace(/^status: (\S+)/m, "status: $1 # set by a human"));
    setField(r.root, DD, "approved_cycle", "null");
    // DD's source_fingerprint is of the LF analysis; recompute so the chain is consistent for CRLF.
    setField(r.root, DD, "source_fingerprint", fingerprintBody(readFileSync(P(r.root, FA))) as string);
    const bodies = Object.fromEntries([FA, DD, PLAN, TB].map((rel) => [rel, readText(r.root, rel).split(/\r\n---\r\n/)[1]]));
    const crs = Object.fromEntries([FA, DD, PLAN, TB].map((rel) => [rel, (readText(r.root, rel).match(/\r\n/g) ?? []).length]));
    check("B1 the CRLF chain approves", approveChain(r.root));
    // 2026-12-14, 0.9.6 B3a §8 (owner-authorised): a downstream approval also writes approved_upstream — one more inserted line on the DD and the plan set; the analysis (no upstream) is unchanged.
    const inserted: Record<string, number> = { [FA]: 2, [DD]: 3, [PLAN]: 3, [TB]: 3 };
    const bad = [FA, DD, PLAN, TB].filter((rel) => {
      const t = readText(r.root, rel);
      return t.split(/\r\n---\r\n/)[1] !== bodies[rel] || (t.match(/\r\n/g) ?? []).length !== crs[rel] + inserted[rel] || /[^\r]\n/.test(t);
    });
    check("B2 bodies byte-identical; every line, inserted ones included, keeps CRLF", bad.length === 0, bad.join(", "));
    check("B3 a comment on status: is kept", /^status: approved # set by a human\r$/m.test(readText(r.root, FA)));
    check("B4 an approved_cycle key present is set to null, never removed or given a value", /^approved_cycle: null\r$/m.test(readText(r.root, DD)) && verify(r.root, "dd").status === "approved");
  }

  /* ── 10. CLI: routing, the feature lock, no Git ── */
  {
    const r = fresh();
    const cli = (...a: string[]) => JSON.parse(spawnSync(process.execPath, ["--no-warnings", join(HERE, "work-approval.ts"), ...a], { encoding: "utf-8", cwd: r.root }).stdout);
    const v = cli("verify", FA, "--kind", "feature-analysis");
    check("C1 work-approval.ts verify --kind feature-analysis routes to the feature contract (root from git)", v.status === "draft" && v.kind === "feature-analysis" && /^sha256:/.test(v.approval_fingerprint));
    const a = cli("approve", FA, "--kind", "feature-analysis", "--by", "dana", "--fingerprint", v.approval_fingerprint);
    check("C2 approve through the CLI, under the feature lock; the lock is released afterwards", a.ok === true && a.status === "approved" && spawnSync(process.execPath, ["--no-warnings", join(HERE, "lifecycle-lock.ts"), "status", `feature:${FEATURE}`, "--root", r.root], { encoding: "utf-8" }).stdout.includes('"UNLOCKED"'));
    const bug = JSON.parse(spawnSync(process.execPath, ["--no-warnings", join(HERE, "work-approval.ts"), "verify", join(HERE, "fixtures/bug-work-plans/bwp-cycle1.md")], { encoding: "utf-8" }).stdout);
    check("C3 the bug path of the same CLI is unchanged (no --kind → bug-work-plan)", bug.kind === "bug-work-plan" && bug.status === "draft" && bug.approval_fingerprint === "sha256:f159f53582bbdc9247af3d1540c1e2fc026395b7698c5c8a82a80c87e2d3e282");

    // A live holder of the feature's lock in another process: LOCK_BUSY, nothing written.
    const MODULE_URL = pathToFileURL(join(HERE, "lifecycle-lock.ts")).href;
    const code = `import(${JSON.stringify(MODULE_URL)}).then((m) => { const h = m.acquire(${JSON.stringify(r.root)}, "feature", m.featureLockKey(${JSON.stringify(FEATURE)}), "test holder"); process.stdout.write(("token" in h) ? "held\\n" : "busy\\n"); setInterval(() => {}, 1000); });`;
    const holder = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
    await new Promise<void>((res) => holder.stdout.once("data", () => res()));
    const ddBefore = readText(r.root, DD);
    const busy = cli("approve", DD, "--kind", "dd", "--by", "dana", "--fingerprint", cli("verify", DD, "--kind", "dd").approval_fingerprint);
    check("C4 another process holds the feature's lock: LOCK_BUSY with the recovery route, the Design untouched", busy.code === "LOCK_BUSY" && /recover feature:login/.test(busy.lock?.route?.recover ?? "") && readText(r.root, DD) === ddBefore, JSON.stringify(busy).slice(0, 300));
    await new Promise<void>((done) => { holder.once("exit", () => done()); holder.kill("SIGKILL"); });
    rmSync(join(execFileSync("git", ["-C", r.root, "rev-parse", "--git-common-dir"], { encoding: "utf-8", cwd: r.root }).trim().replace(/^\.git$/, join(r.root, ".git")), "ono-locks"), { recursive: true, force: true });

    const plain = join(TMP, "no-git");
    mkdirSync(join(plain, "docs/login"), { recursive: true });
    for (const rel of [FA, DD]) copyFileSync(P(r.root, rel), join(plain, rel));
    const nogit = (...a: string[]) => JSON.parse(spawnSync(process.execPath, ["--no-warnings", join(HERE, "work-approval.ts"), ...a], { encoding: "utf-8", cwd: plain }).stdout);
    check("C5 outside Git without --root: ROOT_UNRESOLVED", nogit("verify", FA, "--kind", "feature-analysis").code === "ROOT_UNRESOLVED");
    const fpN = nogit("verify", DD, "--kind", "dd", "--root", plain).approval_fingerprint;
    const before = readFileSync(join(plain, DD), "utf-8");
    const u = nogit("approve", DD, "--kind", "dd", "--root", plain, "--by", "dana", "--fingerprint", fpN);
    check("C6 outside Git with --root: verify works, approve is LOCK_UNAVAILABLE (Feature Flow needs Git) and writes nothing", typeof fpN === "string" && u.code === "LOCK_UNAVAILABLE" && readFileSync(join(plain, DD), "utf-8") === before);
  }

  /* ── 10b. Another spelling of the repository (Windows 8.3 short name, a case variant) ── */
  {
    const r = fresh();
    const aliases = aliasesOf(r.root);
    for (const al of aliases) {
      const viaAlias = A.verifyFeatureApproval(al.path, "feature-analysis", join(al.path, FA));
      check(`AL-${al.kind} the same document through an alias of the repository has the same fingerprint`, viaAlias.approval_fingerprint === fpOf(r.root, "feature-analysis") && viaAlias.path === FA, JSON.stringify(viaAlias).slice(0, 200));
      const out = JSON.parse(spawnSync(process.execPath, ["--no-warnings", join(HERE, "work-approval.ts"), "approve", join(al.path, FA), "--kind", "feature-analysis", "--by", "dana", "--fingerprint", viaAlias.approval_fingerprint], { encoding: "utf-8" }).stdout);
      check(`AL-${al.kind} approving through the alias approves the one document, under the one feature lock`, out.ok === true && verify(r.root, "feature-analysis").status === "approved" && readdirSync(join(r.root, ".git/ono-locks")).filter((f) => f.startsWith("feature-")).length === 0, JSON.stringify(out).slice(0, 200));
      git(r.root, "checkout", "--", FA);
    }
    console.log(`INFO  repository aliases exercised on this platform: ${aliases.map((a) => a.kind).join(", ") || "none"}`);
  }

  /* ── 11. The feature path imports no bug module; registration ── */
  {
    const seen = new Set<string>();
    const walk = (f: string) => {
      if (seen.has(f)) return;
      seen.add(f);
      for (const m of readFileSync(join(HERE, f), "utf-8").matchAll(/^import [^;]*? from "\.\/([^"]+)";/gms)) walk(m[1]);
    };
    walk("feature-approval.ts");
    const bugMods = [...seen].filter((f) => /^(bug-|work-approval|analyze-bug|qa-handoff-gate|edit-approval)/.test(f));
    check("I1 feature-approval.ts's import closure contains no bug module (it stays off the bug modules' path, and they off its)", bugMods.length === 0, bugMods.join(", "));
    check("I2 the suite is registered in check.ts and in the Windows bug-lifecycle job", readFileSync(join(REPO_ROOT, "scripts/check.ts"), "utf-8").includes('"feature-approval"') && /for s in [^\n]*\bfeature-approval\b/.test(readFileSync(join(REPO_ROOT, ".github/workflows/check.yml"), "utf-8")));
    check("I3 the lock key used by the CLI is the hashed key", featureLockKey(FEATURE) !== null && featureLockKey(FEATURE) !== FEATURE);
  }

  /* ── 12. Windows: a held document (sharing violation) — retried, then fail closed ── */
  if (process.platform === "win32") {
    // The holder is what an indexer or antivirus scanner does: the file open for reading, shared for
    // reading only — others may read it (so the approval can verify it) but not write, delete or
    // replace it (so the rename over it is refused until the holder lets go). "held" is printed only
    // after the open succeeded; a failed open says why and exits non-zero (a .NET exception does not
    // stop the next PowerShell statement on its own). The hold is then PROVEN before it is relied on:
    // opening the document for writing must be refused — otherwise the case fails, never passes vacuously.
    const hold = (abs: string, ms: number) => {
      const c = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", `try { $f = [IO.File]::Open('${abs.replace(/'/g, "''")}', 'Open', 'Read', 'Read'); Write-Output held } catch { Write-Output ('hold-failed: ' + $_.Exception.Message); exit 3 }; Start-Sleep -Milliseconds ${ms}; $f.Close()`], { stdio: ["ignore", "pipe", "pipe"] });
      let err = "";
      c.stderr.on("data", (d) => (err += d));
      const first = new Promise<string>((res) => { c.stdout.once("data", (d) => res(String(d).trim())); c.once("exit", (code) => res(`exited ${code}: ${err.trim()}`)); });
      return { c, first, err: () => err };
    };
    const writeRefused = (abs: string): string => {
      try {
        closeSync(openSync(abs, "r+"));
        return "opened for writing — the hold is not in effect";
      } catch (e) {
        return (e as NodeJS.ErrnoException).code ?? "error";
      }
    };
    const exited = (c: ReturnType<typeof spawn>) => new Promise<void>((done) => (c.exitCode !== null ? done() : c.once("exit", () => done())));

    const r = fresh();
    const abs = P(r.root, FA);
    const fp1 = fpOf(r.root, "feature-analysis");
    const h1 = hold(abs, 400);
    const said1 = await h1.first;
    const probe1 = writeRefused(abs);
    check("W0 Windows: the holder really holds the document — it reports held and a write-open from another process is refused", said1 === "held" && ["EBUSY", "EPERM", "EACCES"].includes(probe1), `holder: ${said1}; probe: ${probe1}`);
    const a = A.approveFeature(r.root, "feature-analysis", abs, { by: "dana", fingerprint: fp1 });
    await exited(h1.c);
    check("W1 Windows: the document held open briefly by another process — the replace is retried and succeeds", a.ok === true && verify(r.root, "feature-analysis").status === "approved", JSON.stringify(a));

    const s = fresh();
    const abs2 = P(s.root, FA);
    const before = readFileSync(abs2, "utf-8");
    const fp2 = fpOf(s.root, "feature-analysis");
    const h2 = hold(abs2, 8000);
    const said2 = await h2.first;
    const probe2 = writeRefused(abs2);
    const b = A.approveFeature(s.root, "feature-analysis", abs2, { by: "dana", fingerprint: fp2 });
    h2.c.kill();
    await exited(h2.c);
    check("W2 Windows: held for longer than the bounded retry — WRITE_FAILED, the document as it was, no temp file left", said2 === "held" && ["EBUSY", "EPERM", "EACCES"].includes(probe2) && b.ok === false && b.code === "WRITE_FAILED" && readFileSync(abs2, "utf-8") === before && readdirSync(join(s.root, "docs/login")).every((f) => !f.endsWith(".tmp")), `holder: ${said2}; probe: ${probe2}; result: ${JSON.stringify(b)}`);
  }

  /* ── E. Line endings (0.9.6 amendment): CRLF and LF are one content; nothing else is ── */
  {
    const crlf = (t: string) => t.replace(/\r?\n/g, "\r\n");
    const lf = (t: string) => t.replace(/\r\n/g, "\n");
    const DOCS = [FA, DD, PLAN, TB];
    const convert = (root: string, to: (t: string) => string, rels = DOCS) => { for (const rel of rels) writeFileSync(P(root, rel), to(readText(root, rel))); };
    const allCrlf = (root: string, rels = DOCS) => rels.every((rel) => { const t = readText(root, rel); return t.includes("\r\n") && !/[^\r]\n/.test(t); });
    const allLf = (root: string, rels = DOCS) => rels.every((rel) => !readText(root, rel).includes("\r"));
    const fps = (root: string) => ({ fa: fpOf(root, "feature-analysis"), dd: fpOf(root, "dd"), plan: fpOf(root, "feature-plan") });
    const ALL = JSON.stringify({ fa: "approved", dd: "approved", plan: "approved" });

    // E1 The rule itself: CRLF → LF, and nothing else.
    const C = (s: string) => A.canonicalLineEndings(Buffer.from(s, "latin1")).toString("latin1");
    check("E1 canonicalLineEndings: every CRLF becomes LF; a lone CR, trailing spaces, tabs and blank lines are kept", C("a\r\nb  \r\n\r\n\tc\rd\n") === "a\nb  \n\n\tc\rd\n" && C("x\r\r\ny") === "x\r\ny");

    // E2 LF and CRLF representations of every kind give the same fingerprint.
    const r = fresh();
    const lfFp = fps(r.root);
    convert(r.root, crlf);
    const crFp = fps(r.root);
    check("E2 LF and CRLF documents give identical Feature approval fingerprints, for every kind (analysis, Design, plan set)", allCrlf(r.root) && JSON.stringify(lfFp) === JSON.stringify(crFp) && lfFp.fa !== undefined && lfFp.dd !== lfFp.fa, JSON.stringify([lfFp, crFp]));
    const k5 = A.contentFingerprint(r.root, "dd", P(r.root, DD));
    check("E2 the payload is unchanged in shape: still {algorithm, body, fields, leading, upstream}, algorithm work-approval/dd/v1", k5.ok === true && JSON.stringify(Object.keys((k5 as any).payload).sort()) === JSON.stringify(["algorithm", "body", "fields", "leading", "upstream"]) && (k5 as any).payload.algorithm === "work-approval/dd/v1");

    // E3–L5 Approved as CRLF (a Windows checkout), verified as LF (macOS / Linux / the committed blob).
    const w = fresh();
    convert(w.root, crlf);
    const ok = approveChain(w.root, "dana");
    check("E3 approving the whole chain on CRLF documents succeeds, and the approval write keeps CRLF (only the approval keys changed)", ok && allCrlf(w.root) && JSON.stringify(statusOf(w.root)) === ALL, JSON.stringify(statusOf(w.root)));
    const approvedCrlf = fps(w.root);
    convert(w.root, lf);
    const st = statusOf(w.root);
    check("E3 a Feature Analysis approved with CRLF stays approved as LF", allLf(w.root) && st.fa === "approved", JSON.stringify(st));
    check("E4 a Detailed Design approved with CRLF stays approved as LF", st.dd === "approved", JSON.stringify(st));
    check("E5 the jointly approved Dev Plan and Task Breakdown stay approved as LF (both members bound, not partial)", st.plan === "approved" && verify(w.root, "feature-plan").reasons.length === 0, JSON.stringify(verify(w.root, "feature-plan")));
    check("E5 the complete chain keeps its fingerprints across the conversion (no downstream approval moves)", JSON.stringify(fps(w.root)) === JSON.stringify(approvedCrlf));
    convert(w.root, crlf);
    check("E5 …and back to CRLF: still approved, every kind", JSON.stringify(statusOf(w.root)) === ALL);

    // E6 Mixed platforms: each approval made on a different representation; verified on both.
    const m = fresh();
    check("E6 mixed: the analysis approved as LF", approve(m.root, "feature-analysis", "dana").ok === true);
    convert(m.root, crlf, [FA, DD]);
    check("E6 mixed: the Design approved on CRLF while its analysis, approved as LF, is now CRLF", approve(m.root, "dd", "lee").ok === true);
    convert(m.root, crlf, [PLAN]);
    check("E6 mixed: the plan set approved with the Dev Plan CRLF and the Task Breakdown LF", approve(m.root, "feature-plan", "kim").ok === true && JSON.stringify(statusOf(m.root)) === ALL);
    convert(m.root, lf);
    const mixLf = statusOf(m.root);
    convert(m.root, crlf);
    const mixCr = statusOf(m.root);
    check("E6 mixed: the chain verifies approved all-LF and all-CRLF alike", JSON.stringify(mixLf) === ALL && JSON.stringify(mixCr) === ALL, JSON.stringify([mixLf, mixCr]));
    const pr = fresh();
    const shownLf = A.approvalRequest(pr.root, "feature-analysis", P(pr.root, FA));
    convert(pr.root, crlf);
    const shownCr = A.approvalRequest(pr.root, "feature-analysis", P(pr.root, FA));
    check("E6 mixed: the approval request built on CRLF presents the LF fingerprint, in the same literal command", shownLf !== null && shownCr !== null && shownCr.approval_fingerprint === shownLf.approval_fingerprint && shownCr.command === shownLf.command && (shownCr.command ?? "").includes(shownLf.approval_fingerprint), JSON.stringify([shownLf?.approval_fingerprint, shownCr?.approval_fingerprint]));

    // E7–L9 Real changes still invalidate — on a CRLF chain.
    withEdit(w.root, FA, () => writeFileSync(P(w.root, FA), readText(w.root, FA).replace("one-time code.", "one-time code!")), () => {
      const s = statusOf(w.root);
      check("E7 a real content change (one body byte) in the CRLF analysis still makes it stale, and every approval below it", s.fa === "approval_stale" && s.dd === "approval_stale" && s.plan === "approval_stale", JSON.stringify(s));
    });
    withEdit(w.root, DD, () => setField(w.root, DD, "device_type", "tv"), () => {
      const s = statusOf(w.root);
      check("E8 a bound-field change (device_type) in the CRLF Design still makes it stale, and the plan set; the analysis stays approved", s.fa === "approved" && s.dd === "approval_stale" && s.plan === "approval_stale", JSON.stringify(s));
    });
    withEdit(w.root, PLAN, () => writeFileSync(P(w.root, PLAN), readText(w.root, PLAN).replace("Login.", "Login, revised.")), () => {
      const s = statusOf(w.root);
      check("E9 a material change to one member of the CRLF plan set makes the set stale; nothing upstream moves", s.fa === "approved" && s.dd === "approved" && s.plan === "approval_stale", JSON.stringify(s));
    });
    check("E7–L9 restored: approved again", JSON.stringify(statusOf(w.root)) === ALL);

    // E10 No other equivalence: whitespace and Unicode still count.
    const base = fpOf(w.root, "feature-analysis");
    const variants: Array<[string, (t: string) => string]> = [
      ["a trailing space on a body line", (t) => t.replace("one-time code.", "one-time code. ")],
      ["an added blank line", (t) => t.replace("## Feature Request", "\r\n## Feature Request")],
      ["a removed final line ending", (t) => t.replace(/\r\n$/, "")],
      ["a lone CR (old Mac line ending) in place of a CRLF", (t) => t.replace("one-time code.\r\n", "one-time code.\r")],
      ["a tab in place of spaces", (t) => t.replace("Sign in with", "Sign in\twith")],
      ["the decomposed (NFD) form of a character", (t) => t.replace("Sign in", "Sign in café")],
    ];
    const nfc = fresh();
    convert(nfc.root, crlf);
    writeFileSync(P(nfc.root, FA), readText(nfc.root, FA).replace("Sign in", "Sign in café"));
    const nfcFp = fpOf(nfc.root, "feature-analysis");
    for (const [name, edit] of variants) {
      withEdit(w.root, FA, () => writeFileSync(P(w.root, FA), edit(readText(w.root, FA))), () => {
        const v = verify(w.root, "feature-analysis");
        const differs = name.startsWith("the decomposed") ? v.approval_fingerprint !== nfcFp && v.approval_fingerprint !== base : v.approval_fingerprint !== base;
        check(`E10 not ignored: ${name} changes the fingerprint and the approval is stale`, differs && v.status === "approval_stale", JSON.stringify([v.status, v.approval_fingerprint]));
      });
    }

    // E11 Integrity, the approval write and compare-before-write are unchanged.
    const i = fresh();
    convert(i.root, crlf, [FA]);
    const fp = fpOf(i.root, "feature-analysis");
    const lfOnly = fresh();
    check("E11 the fingerprint shown for the LF copy approves the CRLF copy (one content)", fp === fpOf(lfOnly.root, "feature-analysis"));
    const beforeBytes = readFileSync(P(i.root, FA));
    const wrong = A.approveFeature(i.root, "feature-analysis", P(i.root, FA), { by: "dana", fingerprint: `sha256:${"0".repeat(64)}` });
    check("E11 a fingerprint that is not the content's is still refused (FINGERPRINT_MISMATCH), nothing written", wrong.ok === false && wrong.code === "FINGERPRINT_MISMATCH" && readFileSync(P(i.root, FA)).equals(beforeBytes));
    const good = A.approveFeature(i.root, "feature-analysis", P(i.root, FA), { by: "dana", fingerprint: fp });
    const after = readFileSync(P(i.root, FA));
    const bodyOf = (b: Buffer) => b.subarray(b.indexOf("\r\n---\r\n") + 7);
    check("E11 the approval write is byte-faithful on CRLF: the body is byte-identical (CRLF kept), the new keys use CRLF", good.ok === true && bodyOf(after).equals(bodyOf(beforeBytes)) && after.toString("latin1").includes(`\r\napproved_by: dana\r\napproved_fingerprint: ${fp}\r\n`), JSON.stringify(good));
    const raced = fresh();
    convert(raced.root, crlf, [FA]);
    const rfp = fpOf(raced.root, "feature-analysis");
    const racedRes = A.approveFeature(raced.root, "feature-analysis", P(raced.root, FA), { by: "dana", fingerprint: rfp, beforeWrite: (_role, abs) => writeFileSync(abs, lf(readFileSync(abs, "utf-8"))) });
    check("E11 compare-before-write still compares raw bytes: a CRLF→LF rewrite between the check and the write is a conflict, not the same content — nothing approved", racedRes.ok === false && verify(raced.root, "feature-analysis").status !== "approved" && allLf(raced.root, [FA]), JSON.stringify(racedRes));
    setField(i.root, FA, "approved_fingerprint", `sha256:${"g".repeat(64)}`);
    check("E11 a malformed recorded fingerprint is still invalid on CRLF (record integrity unchanged)", verify(i.root, "feature-analysis").status === "invalid");

    // E12 The bug contract is untouched: its fingerprint stays byte-exact (pinned literals: approval-literals.test.ts).
    const bug = readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle1.md"), "utf-8");
    check("E12 the Bug Work Plan fingerprint still distinguishes CRLF from LF (released 0.9.5 contract, unchanged)", approvalFingerprint(Buffer.from(lf(bug))) === "sha256:f159f53582bbdc9247af3d1540c1e2fc026395b7698c5c8a82a80c87e2d3e282" && approvalFingerprint(Buffer.from(crlf(bug))) === "sha256:42f67d933bc023364c3ad16cce6a0df55c50c326e0d43d997050beedd387c6d1");
    check("E12 the SHARED-013 body fingerprint (fingerprintBody) is still byte-exact — it is not the approval fingerprint and was not changed", fingerprintBody(Buffer.from(faText())) !== fingerprintBody(Buffer.from(crlf(faText()))));

    // E13 Fenced-YAML frontmatter: the text ABOVE the block (`leading`) follows the same rule.
    const fenced = (eol: string) => `# Login analysis${eol}${eol}Intro line.${eol}${eol}\`\`\`yaml${eol}${lf(faText("proposed")).split("\n").slice(1, lf(faText("proposed")).split("\n").indexOf("---", 1)).join(eol)}${eol}\`\`\`${eol}${eol}## Feature Request${eol}${eol}Sign in.${eol}`;
    const fr = fresh();
    writeFileSync(P(fr.root, FA), fenced("\n"));
    const fLf = A.contentFingerprint(fr.root, "feature-analysis", P(fr.root, FA));
    writeFileSync(P(fr.root, FA), fenced("\r\n"));
    const fCr = A.contentFingerprint(fr.root, "feature-analysis", P(fr.root, FA));
    writeFileSync(P(fr.root, FA), fenced("\r\n").replace("Intro line.", "Intro line!"));
    const fCh = A.contentFingerprint(fr.root, "feature-analysis", P(fr.root, FA));
    check("E13 fenced frontmatter: the text above the block in CRLF gives the LF fingerprint; a changed byte there does not", fLf.ok && fCr.ok && fCh.ok && (fLf as any).fingerprint === (fCr as any).fingerprint && (fCh as any).fingerprint !== (fLf as any).fingerprint && (fCr as any).payload.leading !== `sha256:${createHash("sha256").update(Buffer.from("")).digest("hex")}`, JSON.stringify([fLf.ok, (fLf as any).reasons, fCr.ok, fCh.ok]));
  }

  /* ── G. A real Git round trip: core.autocrlf=true checkouts and LF checkouts ── */
  {
    const gitc = (root: string, ...a: string[]) => execFileSync("git", ["-C", root, ...a], { encoding: "utf-8" }).trim();
    const DOCS = [FA, DD, PLAN, TB];
    const allCrlf = (root: string) => DOCS.every((rel) => { const t = readText(root, rel); return t.includes("\r\n") && !/[^\r]\n/.test(t); });
    const allLf = (root: string) => DOCS.every((rel) => !readText(root, rel).includes("\r"));
    const ALL = JSON.stringify({ fa: "approved", dd: "approved", plan: "approved" });

    // G1 Approved on macOS/Linux (LF), committed, cloned with autocrlf=true (a Windows checkout).
    const mac = fresh();
    check("G1 setup: the chain approved as LF and committed", approveChain(mac.root, "dana") && JSON.stringify(statusOf(mac.root)) === ALL);
    gitc(mac.root, "add", "-A");
    gitc(mac.root, "commit", "-qm", "approved on LF");
    const win = join(TMP, "g-win");
    execFileSync("git", ["-c", "core.autocrlf=true", "clone", "-q", "-b", "feature/login", mac.root, win]);
    gitc(win, "config", "core.autocrlf", "true");
    const winRoot = realpathSync(win);
    check("G1 the autocrlf checkout really is CRLF (Git converted every planning document)", allCrlf(winRoot));
    check("G1 every approval made on LF verifies approved in the autocrlf (CRLF) checkout", JSON.stringify(statusOf(winRoot)) === ALL, JSON.stringify(statusOf(winRoot)));

    // G2 Approved on Windows (CRLF working tree), committed (Git stores LF), cloned without conversion.
    const w2 = join(TMP, "g-win2");
    const draft = fresh();
    execFileSync("git", ["-c", "core.autocrlf=true", "clone", "-q", "-b", "feature/login", draft.root, w2]);
    gitc(w2, "config", "core.autocrlf", "true");
    gitc(w2, "config", "user.email", "w@w");
    gitc(w2, "config", "user.name", "w");
    const w2Root = realpathSync(w2);
    check("G2 setup: the draft chain checked out as CRLF", allCrlf(w2Root) && JSON.stringify(statusOf(w2Root)) === JSON.stringify({ fa: "draft", dd: "draft", plan: "draft" }));
    check("G2 the whole chain approved in the CRLF checkout", approveChain(w2Root, "dana") && JSON.stringify(statusOf(w2Root)) === ALL && allCrlf(w2Root));
    gitc(w2Root, "add", "-A");
    gitc(w2Root, "commit", "-qm", "approved on CRLF");
    check("G2 Git stored the approved documents as LF (the committed blobs carry no CR)", DOCS.every((rel) => !gitc(w2Root, "show", `HEAD:${rel}`).includes("\r")));
    const lfClone = join(TMP, "g-lf");
    execFileSync("git", ["-c", "core.autocrlf=false", "clone", "-q", "-b", "feature/login", w2Root, lfClone]);
    const lfRoot = realpathSync(lfClone);
    check("G2 the LF clone really is LF", allLf(lfRoot));
    check("G2 every approval made in the CRLF checkout verifies approved in the LF clone (macOS / Linux)", JSON.stringify(statusOf(lfRoot)) === ALL, JSON.stringify(statusOf(lfRoot)));
    check("G2 …with the identical fingerprints the CRLF checkout recorded", (["feature-analysis", "dd", "feature-plan"] as A.FeatureApprovalKind[]).every((k) => fpOf(lfRoot, k) === fpOf(w2Root, k)));

    // G3 A real change made in the CRLF checkout and committed is still seen as a change in the LF clone.
    writeFileSync(P(w2Root, DD), readText(w2Root, DD).replace("accepts six digits", "accepts eight digits"));
    gitc(w2Root, "commit", "-qam", "dd changed");
    gitc(lfRoot, "pull", "-q", "--no-rebase", "origin", "feature/login");
    const s3 = statusOf(lfRoot);
    check("G3 a Design change committed from the CRLF checkout makes the Design and the plan set stale in the LF clone; the analysis stays approved", s3.fa === "approved" && s3.dd === "approval_stale" && s3.plan === "approval_stale", JSON.stringify(s3));
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nall feature-approval checks passed" : `\n${failures} feature-approval check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
