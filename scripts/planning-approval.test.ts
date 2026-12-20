/**
 * planning-approval.test.ts
 *
 * Pins the Feature Flow planning approval chain (0.9.6, DEV-16 B2): every consumer reads one verified
 * approval (the feature-docs.ts seam) and reports the same verdict for the same document; documents
 * approved by hand before 0.9.6 are legacy_unbound everywhere; the approval request's command is a
 * literal call that records exactly the shown content; the commands and documents never ask anyone to
 * edit `status`; and "yes" / "continue" is never an approval.
 *
 *   node --no-warnings scripts/planning-approval.test.ts
 */

import { spawnSync } from "child_process";
import { readFileSync, readdirSync, writeFileSync, rmSync } from "fs";
import { join, dirname } from "path";
import { featureStatus } from "./feature-flow.ts";
import { featureReviewContext } from "./feature-review.ts";
import { readinessCheck } from "./pr-readiness.ts";
import { resolveFeatureDocs } from "./feature-docs.ts";
import { verifyFeatureApproval, approvalRequest, WORK_APPROVAL_SCRIPT } from "./feature-approval.ts";
import { featureRepo, implement, tmpRoot, readText, put, git, approveWritten, ALL_APPROVED, FA, DD, TB, PLAN, FEATURE } from "./feature-fixture.ts";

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
const TMP = tmpRoot("planning-approval-");
const DATA = join(TMP, "plugin-data");
let n = 0;
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf-8");

/** What each consumer says about the analysis: approved or not. */
function verdicts(root: string): Record<string, boolean | string> {
  const flow = featureStatus({ root, feature: FEATURE, data: DATA });
  const review = featureReviewContext({ root, feature: FEATURE });
  const ready = readinessCheck({ root, contract: "1", work: `feature:${FEATURE}`, data: DATA });
  if (ready.status === "contract-required" || ready.status === "unsupported-contract" || !Array.isArray(ready.blockers)) throw new Error(`readiness did not answer: ${ready.status}`);
  const blocks = ready.blockers.filter((b: any) => b.code === "PLAN_NOT_APPROVED").map((b: any) => b.message as string);
  const r = resolveFeatureDocs(root, FEATURE) as any;
  return {
    helper: verifyFeatureApproval(root, "feature-analysis", join(root, FA)).status === "approved",
    seam: r.fa?.approved === true,
    flow: !(flow.stage === "awaiting-approval" && flow.approval_request?.kind === "feature-analysis") && flow.stage !== "approval-invalid",
    review: !(review.outcome === "FEATURE_PLAN_NOT_APPROVED" && String(review.reason).includes(FA)),
    readiness: !blocks.some((m: string) => m.startsWith(FA)),
  };
}
const agree = (v: Record<string, boolean | string>, expect: boolean) => Object.values(v).every((x) => x === expect);

try {
  /* ── 1. One verdict, every consumer ── */
  {
    const r = featureRepo(TMP, `c${++n}`);
    implement(r, "T1");
    implement(r, "T2");
    const ok = verdicts(r.root);
    check("V1 approved through the helper: the helper, the seam, feature-flow, the review context and PR readiness all say approved", agree(ok, true), JSON.stringify(ok));

    const legacy = featureRepo(TMP, `c${++n}`, { legacy: true });
    implement(legacy, "T1");
    implement(legacy, "T2");
    const lg = verdicts(legacy.root);
    check("V2 hand-approved before 0.9.6 (legacy_unbound): every consumer says not approved — none falls back to `status: approved`", agree(lg, false), JSON.stringify(lg));
    check("V2 …and the seam says why", (resolveFeatureDocs(legacy.root, FEATURE) as any).fa.approval.status === "legacy_unbound");

    // V3–V4 restore the analysis's exact original bytes (never `git checkout`, which re-applies the
    // checkout's line-ending conversion — core.autocrlf on Windows — and so is not the same bytes).
    const faBytes = readFileSync(join(r.root, FA));
    const restoreFa = () => writeFileSync(join(r.root, FA), faBytes);
    put(r.root, FA, readText(r.root, FA).replace("Sign in with email", "Sign in with a passkey"));
    const st = verdicts(r.root);
    check("V3 the approved analysis edited afterwards (approval_stale): every consumer says not approved", agree(st, false), JSON.stringify(st));
    restoreFa();

    put(r.root, FA, readText(r.root, FA).replace(/^approved_fingerprint: .*$/m, "approved_fingerprint: null"));
    const inv = verdicts(r.root);
    check("V4 approval fields hand-edited (APPROVAL_INCOMPLETE): every consumer says not approved", agree(inv, false), JSON.stringify(inv));
    restoreFa();
    check("V4 …the analysis is back to its exact approved bytes", readFileSync(join(r.root, FA)).equals(faBytes));

    const before = verdicts(r.root);
    approveWritten(r.root, { fa: "approved" }, "erez");
    const after = verdicts(r.root);
    const rs = resolveFeatureDocs(r.root, FEATURE) as any;
    check("V5 re-approving the unchanged analysis by someone else changes nothing downstream (no cascade)", agree(before, true) && agree(after, true) && rs.dd.approved && rs.tb.approved && rs.devPlan.approved);
  }

  /* ── 2. The plan set is one approval; the Dev Plan is never approved on its own ── */
  {
    const r = featureRepo(TMP, `s${++n}`, { tb: "draft", plan: "draft" });
    const v = resolveFeatureDocs(r.root, FEATURE) as any;
    check("P1 drafts: neither the breakdown nor the Dev Plan is approved; both name the set kind", !v.tb.approved && !v.devPlan.approved && v.tb.approval.kind === "feature-plan" && v.devPlan.approval.kind === "feature-plan");
    put(r.root, PLAN, readText(r.root, PLAN).replace(/^status: .*$/m, "status: approved"));
    const h = resolveFeatureDocs(r.root, FEATURE) as any;
    check("P2 a Dev Plan set to approved by hand while its breakdown is a draft is not approved (the set decides)", !h.devPlan.approved && !h.tb.approved);
  }

  /* ── 3. The approval request records exactly what it shows ── */
  {
    const r = featureRepo(TMP, `q${++n}`, { fa: "proposed", only: ["fa"] });
    // 0.9.7 R2: a first-time draft is approved with the plan; its own request (the fallback path) is asked directly.
    const q = approvalRequest(r.root, "feature-analysis", join(r.root, FA)) as any;
    check("Q1 the request's command names the approval helper by its absolute path, with `/` separators", typeof q?.command === "string" && q.command.includes(`"${WORK_APPROVAL_SCRIPT}"`) && !WORK_APPROVAL_SCRIPT.includes("\\"));
    check("Q2 the command holds no shell variable, substitution, backtick, wrapper or second command", !/\$|`|;|&&|\|\||\beval\b|\bbash -c\b|\bsh -c\b/.test(q.command));
    const run = (cmd: string) => spawnSync("bash", ["-c", cmd], { encoding: "utf-8", cwd: r.root });
    const out = run(q.command.replace("<your name>", "Dana"));
    const res = JSON.parse(out.stdout || "{}");
    check("Q3 run as given, with only the name filled in, it records the approval of exactly the shown content", res.ok === true && res.approval_fingerprint === q.approval_fingerprint && res.approved_by === "Dana" && verifyFeatureApproval(r.root, "feature-analysis", join(r.root, FA)).status === "approved", out.stdout + out.stderr);
    const r2 = featureRepo(TMP, `q${++n}`, { fa: "proposed", only: ["fa"] });
    const q2 = approvalRequest(r2.root, "feature-analysis", join(r2.root, FA)) as any;
    put(r2.root, FA, readText(r2.root, FA) + "\nAn edit after the question was asked.\n");
    const late = JSON.parse(run.call(null, q2.command.replace("<your name>", "Dana").replace(`"${join(r.root, FA).split("\\").join("/")}"`, `"${join(r2.root, FA)}"`)).stdout || "{}");
    check("Q4 the content changed after the question was asked: the shown fingerprint is refused (FINGERPRINT_MISMATCH), nothing recorded", late.code === "FINGERPRINT_MISMATCH" && verifyFeatureApproval(r2.root, "feature-analysis", join(r2.root, FA)).status === "draft", JSON.stringify(late));
    check("Q5 an approved kind has no request", approvalRequest(r.root, "feature-analysis", join(r.root, FA)) === null);
    const lg = featureRepo(TMP, `q${++n}`, { legacy: true, only: ["fa"] });
    const lq = featureStatus({ root: lg.root, feature: FEATURE, data: DATA }).approval_request;
    check("Q6 a legacy (hand-approved) analysis is asked for reconfirmation, with its own answer — content and progress kept", lq?.mode === "reconfirm" && lq.answer === "Reconfirm, as <your name>" && /Content and task progress are kept/.test(lq.question) && /not treated as approved/.test(lq.question));
    const sr = featureRepo(TMP, `q${++n}`);
    put(sr.root, DD, readText(sr.root, DD) + "\nA change to the approved Design.\n");
    const dq = approvalRequest(sr.root, "dd", join(sr.root, DD));
    const pq = approvalRequest(sr.root, "feature-plan", join(sr.root, TB));
    check("Q7 stale wording agrees in number: the Design is asked about `its … it was written from`, the plan set about `their … they were written from … both as they stand now`",
      dq?.mode === "re-approve" && /approved it: its content, a bound field or the Feature Analysis it was written from is no longer what was approved/.test(dq.question) && /Do you approve it as it stands now\?/.test(dq.question)
      && pq?.mode === "re-approve" && /approved them: their content, a bound field or the Detailed Design they were written from is no longer what was approved/.test(pq.question) && /Do you approve both as they stand now\?/.test(pq.question) && /leaves them unapproved/.test(pq.question),
      `${dq?.question}\n${pq?.question}`);
  }

  /* ── 4. The commands and documents: chat approval only; never an edit of status ── */
  {
    const handoff = read("docs/command-handoff.md");
    const sec = handoff.slice(handoff.indexOf("## Approving a feature planning document"));
    // 0.9.7 R2 (owner-approved): the approval is one native confirmation of the decision call — no chat question, no typed name.
    check("D1 command-handoff defines the approval procedure once: one native confirmation of the exact command, only the label filled in, No records nothing", sec.length > 500 && /make the decision call at once/.test(sec) && /No chat question and no typed name/.test(sec) && /\*\*No\*\* records nothing/.test(sec) && /Run `approval_request\.command` as its own Bash command, replacing only `<your name>` with that label/.test(sec) && /never the proof/.test(sec));
    check("D2 …and forbids indirection: no shell variable, wrapper, script, eval or substitution; no composed command when it is null", /shell variable, a wrapper, a script, `eval` or a substitution/.test(sec) && /If `approval_request\.command` is `null`, do not compose one/.test(sec));
    for (const cmd of ["analyze-feature", "dev-design-start", "dev-feature-start"]) {
      const t = read(`commands/${cmd}.md`);
      const bullet = t.split("\n").find((l) => l.startsWith("- `awaiting-approval` →")) ?? "";
      check(`D3 /${cmd}: awaiting-approval follows the shared procedure — the decision call exactly, only the label replaced, never through a variable; No records nothing (R2)`, bullet.includes("§ Approving a feature planning document") && bullet.includes("run `approval_request.command` exactly") && bullet.includes("never through a shell variable or wrapper") && bullet.includes("**No** records nothing") && bullet.includes("No chat question, no typed name"), bullet.slice(0, 160));
      check(`D4 /${cmd}: never tells anyone to change, set or flip \`status\``, !/change `status` to|set `status` to `approved`|flips? (that|its) status|human (reviews and )?flips/i.test(t));
    }
    const corpus = [...["commands", "skills", "agents", "templates"].flatMap((d) => walk(join(REPO_ROOT, d))), join(REPO_ROOT, "README.md")].filter((f) => f.endsWith(".md"));
    const flips = corpus.filter((f) => /flips? (its |that |the )?status to `?approved`?|change `status` to `approved`|Flip `status` to `approved`|Flip to `approved`/i.test(readFileSync(f, "utf-8")));
    check("D5 no command, skill, agent, template or README tells anyone to flip a planning document's status to approved", flips.length === 0, flips.map((f) => f.replace(REPO_ROOT + "/", "")).join(", "));
    const tpl = ["feature-analysis", "dd", "dev-plan", "task-breakdown"].map((k) => read(`templates/${k}-template.md`));
    check("D6 the four feature templates carry null approval keys, written only by the helper", tpl.every((t) => /^approved_by: null # written only by the approval helper/m.test(t) && /^approved_fingerprint: null/m.test(t) && !/^approved_cycle:/m.test(t)));
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

console.log(failures === 0 ? "\nall planning-approval checks passed" : `\n${failures} planning-approval check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
