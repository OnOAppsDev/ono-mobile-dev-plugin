/**
 * bug-implementation.test.ts
 *
 * Pins Bug Development Flow Step 5: `/implement-task bug:<bug_key> <task>` executes a task
 * from an approved Bug Work Plan on the existing implementation engine — the same command,
 * task-row machinery, task-state store, checkpoints, resume, developer-testing lifecycle and
 * platform lanes the feature flow uses. scripts/bug-implementation.ts is the bug gate; the
 * feature path is pinned unchanged section by section.
 *
 *   node --no-warnings scripts/bug-implementation.test.ts
 */

import { implementTaskText } from "./implement-task-text.ts";
import { execFileSync, spawnSync } from "child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "fs";
import { createHash } from "crypto";
import { tmpdir } from "os";
import { join, dirname } from "path";
import * as Impl from "./bug-implementation.ts";
import { lookupQaBug, evidenceFingerprint } from "./bug-intake.ts";
import { approveWorkPackage, approvalFingerprint } from "./work-approval.ts";
import { approveThroughHistory } from "./bug-fixture.ts";
import { abandonTask, fingerprintRow, parseBreakdown, readTaskState, resumeTask, stateFilePath, walkDependencies, writeCheckpoint, writeTaskState } from "./task-state.ts";
import { currentBasis, resolveDocs, isStoreArtifact } from "./task-resume.ts";
import { splitDocument } from "./migrate-planning-doc.ts";
import { COMMAND_STEP } from "./node-preflight.mjs";
import { DEPENDENCY_STEP } from "./pre-pr.ts";

const HERE = import.meta.dirname ?? __dirname;
const REPO_ROOT = dirname(HERE);
const QA = join(HERE, "fixtures/qa-bugs/acme-qa");
const PLAN_FIXTURE = readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle1.md"), "utf-8");

let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}
// 0.9.10 (D10): /implement-task as a bug run reads it — §1a inlined from docs/implement-task/bug-work.md.
const read = (rel: string): string => (rel === "commands/implement-task.md" ? implementTaskText() : readFileSync(join(REPO_ROOT, rel), "utf-8"));
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
// Node.js preflight: every command that runs a plugin script now opens with the one canonical
// preflight paragraph (scripts/node-preflight.mjs COMMAND_STEP). Pins are taken without it, so they
// still prove every other byte of the command is unchanged.
// 0.9.5 (DEV-24): the Pre-PR dependency notice is a verbatim shared step like the preflight, held to its text by pre-pr.test.ts; stripped the same way, so these pins still prove nothing else moved.
const withoutPreflight = (b: string | Buffer) => b.toString().replace(`${COMMAND_STEP}\n\n`, "").replace(`${DEPENDENCY_STEP}\n\n`, "");
const api = Impl as any;
const show = (r: any) => JSON.stringify([r?.outcome ?? r?.status, r?.reason ?? r?.summary, r?.route]);
const W = "bug:BUG-43";
const REPRO = "The reported reproduction path no longer fails: with SAVE10 applied, checkout shows the discounted total";

/** The fixture plan, with T2 made the fix task (its first criterion is the reproduction path). */
const PLAN = PLAN_FIXTURE.replace("| T1 | S | T1's test passes; existing totals tests pass |", `| T1 | S | ${REPRO}; T1's test passes |`);

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "bug-impl-")));
let n = 0;
function git(root: string, ...args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf-8" }).trim();
}
/** A committed repository with an approved (or not) Bug Work Plan and the source it names. */
function repo(plan: string = PLAN, approve = true, key = "BUG-43"): { root: string; plan: string } {
  const root = join(TMP, `repo-${++n}`);
  const p = join(root, `docs/bugs/${key}/bug-work-plan.md`);
  mkdirSync(dirname(p), { recursive: true });
  mkdirSync(join(root, "app/src/main/java/com/acme/checkout"), { recursive: true });
  mkdirSync(join(root, "app/src/test/java/com/acme/checkout"), { recursive: true });
  writeFileSync(join(root, "app/src/main/java/com/acme/checkout/CheckoutTotals.kt"), "fun total() = 0\n");
  writeFileSync(join(root, "app/src/test/java/com/acme/checkout/CheckoutTotalsTest.kt"), "// tests\n");
  writeFileSync(p, plan);
  if (approve) approveThroughHistory(p);
  git(root, "init", "-q", "-b", "fix/bug-43");
  git(root, "config", "user.email", "t@t");
  git(root, "config", "user.name", "t");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "fixture");
  return { root, plan: p };
}
/** A plan for another QA bug, its identity and evidence taken from current intake. */
function planFor(id: string, qa = QA): string {
  const it = lookupQaBug(qa, id);
  const fx = it.identity;
  return PLAN.replace("bug_key: BUG-43", `bug_key: ${id}`)
    .replace("qa_bug_id: BUG-43", `qa_bug_id: ${id}`)
    .replace("external_ref: PAY-1182", `external_ref: ${fx.external_ref ?? "null"}`)
    .replace("found_in_build: and-201", `found_in_build: ${fx.found_in_build ?? "null"}`)
    .replace("surfaces: [android]", `surfaces: [${fx.surfaces.join(", ")}]`)
    .replace("related_feature: checkout-coupons", `related_feature: ${fx.related_feature ?? "null"}`)
    .replace(/^bug_evidence_fingerprint: .*$/m, `bug_evidence_fingerprint: ${it.bug_evidence_fingerprint}`);
}
function repoFor(id: string, plan: string): { root: string; plan: string } {
  return repo(plan.replace(/BUG-43/g, id), true, id);
}
const G = (req: Record<string, unknown>) => api.bugGate?.(req);
const tasksSection = (text: string) => text.slice(text.indexOf("\n## Tasks\n"), text.indexOf("\n## Fix Cycles\n"));

const DT_OK = (cmd: string) => ({ framework: "junit", required: true, testsChanged: ["app/src/test/java/com/acme/checkout/CheckoutTotalsTest.kt"], justification: null, runs: [{ command: cmd, result: "pass" }], notRunReason: null });
function completion(extra: Record<string, unknown> = {}, criteria: string[] = [REPRO, "T1's test passes"]) {
  const cmd = "./gradlew test --tests CheckoutTotalsTest";
  return {
    platform: "android",
    filesChanged: ["app/src/main/java/com/acme/checkout/CheckoutTotals.kt"],
    standardIds: [],
    validation: [{ command: cmd, result: "pass" }],
    acceptanceCriteria: criteria.map((c) => ({ criterion: c, met: true })),
    developerTesting: { ...DT_OK(cmd), regression: { command: cmd, failedBefore: true, passesAfter: true } },
    deviations: [],
    blockers: [],
    ...extra,
  };
}

try {
  const qaBefore = (() => {
    const out: string[] = [];
    const walk = (d: string) => readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(join(d, e.name)) : out.push(`${join(d, e.name)}:${sha(readFileSync(join(d, e.name)))}`)));
    walk(QA);
    return out.sort().join("\n");
  })();

  /* ── 2, 8, 13, 25, 26. the gate on a current approved plan ─────────────── */
  {
    const { root, plan } = repo();
    const g = G({ root, work: W, task: "T2", qaRepo: QA });
    check("8 a current, approved Bug Work Plan is accepted", g?.ok === true && g.outcome === "BUG_READY", show(g));
    check("2 bug:<key> resolves docs/bugs/<key>/bug-work-plan.md as the sole planning document", g?.plan_path === "docs/bugs/BUG-43/bug-work-plan.md" && g.plan_abs === plan && g.work_id === W);
    check("2 no feature analysis, DD, dev plan or feature breakdown is needed", !("dd" in (g ?? {})) && g?.breakdown_path === plan);
    const text = readFileSync(plan, "utf-8");
    const viaTaskState = parseBreakdown(tasksSection(text));
    const line = text.split("\n").find((l) => l.startsWith("| T2 |")) as string;
    check("13 the task row is parsed by task-state's parseBreakdown", g?.task?.id === "T2" && g.task.fingerprint === viaTaskState.T2.fingerprint);
    check("15 the row fingerprint is the existing fingerprintRow", g?.task?.fingerprint === fingerprintRow(line));
    check("14 dependencies come from the row", JSON.stringify(g?.task?.depends_on) === '["T1"]');
    check("10 acceptance criteria are the plan row's, verbatim", JSON.stringify(g?.task?.acceptance_criteria) === JSON.stringify([REPRO, "T1's test passes"]), JSON.stringify(g?.task?.acceptance_criteria));
    check("routing comes from the plan: platform and device type", g?.platform === "android" && g.device_type === "mobile");
    check("25 the Fix Design non-goals reach the implementation context", g?.context?.non_goals === "coupon validation, cart badge, tax rounding.");
    check("25 …and Root Cause, Fix Design and Verification Strategy", /discounted subtotal is computed but never read/.test(g?.context?.root_cause ?? "") && /Minimal change surface/.test(g?.context?.fix_design ?? "") && /Regression test/.test(g?.context?.verification_strategy ?? ""));
    check("26 the reproduction evidence and observed vs expected reach it", /apply coupon SAVE10/i.test(g?.context?.reproduction ?? "") && /Total shows the full price/.test(g?.context?.observed_vs_expected ?? ""));
    check("26 …with the bug identity, surfaces, capability and Project Knowledge reference",
      g?.context?.bug?.bug_key === "BUG-43" && JSON.stringify(g.context.bug.surfaces) === '["android"]' && "capability" in g.context.bug && typeof g.context.repo_knowledge_reference === "string" && g.context.repo_knowledge_reference.length > 0);
    check("27 the bug developer-testing expectations are stated", Array.isArray(g?.expectations) && g.expectations.some((e: string) => /reproduction path/.test(e)) && g.expectations.some((e: string) => /regression test.*fail.*before.*pass/i.test(e)) && g.expectations.some((e: string) => /VERIFY-4/.test(e)));
    check("the bug task-state file is reported", g?.state_path === "docs/tasks/bugs/BUG-43.task-state.json");
    check("the gate reads only — nothing is written", !existsSync(join(root, "docs/tasks")) && git(root, "status", "--porcelain") === "");
  }

  /* ── 3–7. plan and approval gates ─────────────────────────────────────── */
  {
    const empty = join(TMP, "empty");
    mkdirSync(empty, { recursive: true });
    const u = G({ root: empty, work: "bug:BUG-99", task: "T1", qaRepo: QA });
    check("3 an unknown bug (no plan) is blocked and routed to /analyze-bug", u?.ok === false && u.outcome === "BUG_PLAN_MISSING" && /\/analyze-bug/.test(u.route ?? ""), show(u));
    check("3 an unsafe bug key is refused before any read", G({ root: empty, work: "bug:../etc", task: "T1" })?.outcome === "BUG_WORK_ID_INVALID");
    check("1 a work id without bug: is not bug work (never inferred from naming)", G({ root: empty, work: "BUG-43", task: "T1" })?.outcome === "BUG_WORK_ID_INVALID");

    const inv = repo(PLAN.replace("## Root Cause\n", "## Cause\n"), false);
    const i = G({ root: inv.root, work: W, task: "T1", qaRepo: QA });
    check("4 an invalid Bug Work Plan is blocked", i?.outcome === "BUG_PLAN_INVALID" && i.ok === false && /\/analyze-bug/.test(i.route ?? ""), show(i));
    const draft = repo(PLAN, false);
    const d = G({ root: draft.root, work: W, task: "T1", qaRepo: QA });
    check("5 a draft Bug Work Plan is blocked — approval first", d?.outcome === "BUG_PLAN_NOT_APPROVED" && d.route === `/analyze-bug qa=BUG-43,external=PAY-1182 --qa-repo=${QA}`, show(d));
    const st = repo();
    writeFileSync(st.plan, readFileSync(st.plan, "utf-8").replace("the discounted subtotal is computed but never read.", "the coupon is dropped."));
    const s = G({ root: st.root, work: W, task: "T1", qaRepo: QA });
    check("6 a stale approval (plan edited after approval) is blocked, never re-approved", s?.outcome === "BUG_APPROVAL_STALE" && /\/analyze-bug/.test(s.route ?? "") && /status: approved/.test(readFileSync(st.plan, "utf-8")), show(s));
    const cyc = repo();
    writeFileSync(cyc.plan, readFileSync(cyc.plan, "utf-8").replace("approved_cycle: 1\n", "approved_cycle: 2\n"));
    const c = G({ root: cyc.root, work: W, task: "T1", qaRepo: QA });
    check("7 approved_cycle != fix_cycle is blocked", c?.outcome === "BUG_APPROVAL_STALE" && c.reasons.some((r: any) => r.code === "APPROVAL_CYCLE_MISMATCH"), show(c));
    const ok = repo();
    check("8 the evidence source is required to re-read intake — never guessed", G({ root: ok.root, work: W, task: "T1" })?.outcome === "BUG_EVIDENCE_SOURCE_REQUIRED");
  }

  /* ── 9–12. evidence freshness through bug intake ──────────────────────── */
  {
    const drift = repo(PLAN.replace(/^bug_evidence_fingerprint: .*$/m, `bug_evidence_fingerprint: sha256:${"a".repeat(64)}`));
    const g = G({ root: drift.root, work: W, task: "T1", qaRepo: QA });
    check("9 a material change in the bug evidence blocks as stale", g?.outcome === "BUG_EVIDENCE_STALE" && JSON.stringify(g.drift) === '["bug_evidence_fingerprint"]' && /\/analyze-bug/.test(g.route ?? ""), show(g));
    const ext = repo(PLAN.replace("external_ref: PAY-1182", "external_ref: PAY-9").replace("bug_key: BUG-43", "bug_key: BUG-43"));
    check("9 an identity change (external ref) blocks as stale", G({ root: ext.root, work: W, task: "T1", qaRepo: QA })?.outcome === "BUG_EVIDENCE_STALE");

    for (const [id, status] of [["BUG-41", "needs_qa_verification"], ["BUG-46", "awaiting_qa_retest"], ["BUG-45", "closed"]] as const) {
      const r = repoFor(id, planFor(id));
      const d = G({ root: r.root, work: `bug:${id}`, task: "T1", qaRepo: QA });
      check(`10 a verified QA denial after approval (${status}) blocks`, d?.outcome === "BUG_QA_DENIED" && d.ok === false && d.intake_status === status, show(d));
    }
    const ro = repoFor("BUG-44", planFor("BUG-44"));
    const reo = G({ root: ro.root, work: "bug:BUG-44", task: "T1", qaRepo: QA });
    check("12 a reopened bug routes back to /analyze-bug — no cycle is created here", reo?.outcome === "BUG_REOPENED" && reo.route === `/analyze-bug qa=BUG-44 --qa-repo=${QA}` && reo.reopened?.failed_fix_build === "atv-202", show(reo));
    check("34 …and the plan is untouched (no Cycle 2)", !/### Cycle 2/.test(readFileSync(ro.plan, "utf-8")));

    // 11 — full → partial: the view disappears; the evidence is identical, found_in_build is merely unknown now.
    const qaPartial = join(TMP, "qa-partial");
    cpSync(QA, qaPartial, { recursive: true });
    rmSync(join(qaPartial, "bugs/BUG-43/bug.md"));
    const full = repo();
    const p = G({ root: full.root, work: W, task: "T1", qaRepo: qaPartial });
    check("11 full → partial context with the same evidence does not block", p?.ok === true && p.outcome === "BUG_READY" && p.context_level === "partial", show(p));
    check("11 …and says so", p?.warnings?.some((w: any) => w.code === "QA_STATE_UNAVAILABLE") && p.warnings.some((w: any) => w.code === "FOUND_IN_BUILD_UNVERIFIED"));
    // partial → full: a plan approved with found_in_build unknown, read now with QA's view.
    const it = lookupQaBug(QA, "BUG-43");
    const partialFp = evidenceFingerprint({ ...it.evidence, surfaces: it.identity.surfaces, found_in_build: null });
    const pf = repo(PLAN.replace("found_in_build: and-201", "found_in_build: null").replace(/^bug_evidence_fingerprint: .*$/m, `bug_evidence_fingerprint: ${partialFp}`));
    const f = G({ root: pf.root, work: W, task: "T1", qaRepo: QA });
    check("11 partial → full context with the same evidence does not block", f?.ok === true && f.outcome === "BUG_READY" && f.context_level === "full", show(f));
    check("11 a found_in_build that contradicts the plan is a material change", G({ root: repo(PLAN.replace("found_in_build: and-201", "found_in_build: and-999")).root, work: W, task: "T1", qaRepo: QA })?.outcome === "BUG_EVIDENCE_STALE");
  }

  /* ── 13–24. task-state, resume, basis ─────────────────────────────────── */
  {
    const { root, plan } = repo(PLAN.replace("## Open Questions\n\n- None.", "## Open Questions\n\n| id | question |\n|---|---|\n| T9 | not a task |"));
    const r0 = readTaskState(root, W, plan);
    check("13 only the Tasks section's rows are tasks (a T-id table elsewhere is not)", JSON.stringify(Object.keys(r0.tasks).sort()) === '["T1","T2"]', JSON.stringify(Object.keys(r0.tasks)));
    check("14 a dependency on an unproven task is reported by the existing walk", walkDependencies(r0.tasks, "T2").length > 0);

    // 16 — no feature id can ever name the bug state file.
    const bugPath = stateFilePath(root, W);
    check("16 bug state lives at docs/tasks/bugs/<key>.task-state.json", bugPath === join(root, "docs/tasks/bugs/BUG-43.task-state.json"));
    for (const f of ["bug-BUG-43", "bugs/BUG-43", "bugs/BUG-43.task-state", "BUG-43", "bug_BUG-43", "bugs/BUG-43.task-state.json"]) {
      check(`16 feature "${f}" cannot collide with bug state`, stateFilePath(root, f) !== bugPath && stateFilePath(root, f).endsWith("-task-state.json"));
    }
    check("1 a feature id keeps its path exactly", stateFilePath(root, "checkout") === join(root, "docs/tasks/checkout-task-state.json"));
    check("16 the bug store is the plugin's own artifact", isStoreArtifact("docs/tasks/bugs/BUG-43.task-state.json") && isStoreArtifact("docs/tasks/checkout-task-state.json") && !isStoreArtifact("docs/tasks/bugs/x.md"));

    const head = git(root, "rev-parse", "HEAD");
    const start = writeTaskState(root, W, "T1", "in-progress", { platform: "android", head } as any, plan, { mode: "start" });
    check("17 a bug task starts a run through the existing writer", start.status === "written" && start.runId === "T1-attempt-1", JSON.stringify(start));
    const file = JSON.parse(readFileSync(bugPath, "utf-8"));
    const featureRoot = repo();
    writeTaskState(featureRoot.root, "checkout", "T1", "in-progress", { platform: "android" } as any, featureRoot.plan, { mode: "start" });
    const featureFile = JSON.parse(readFileSync(stateFilePath(featureRoot.root, "checkout"), "utf-8"));
    check("17 the bug store uses the existing schema (same top-level shape and version)", JSON.stringify(Object.keys(file).sort()) === JSON.stringify(Object.keys(featureFile).sort()) && file.taskStateSchemaVersion === featureFile.taskStateSchemaVersion && file.feature === W, JSON.stringify(Object.keys(file)));
    check("17 …and the existing execution record", typeof file.tasks.T1.execution?.baseline?.head === "string" && file.tasks.T1.execution.runId === "T1-attempt-1");
    check("16 the feature store did not move", existsSync(join(featureRoot.root, "docs/tasks/checkout-task-state.json")));

    // 21–22 — checkpoints cite Bug Work Plan sections.
    const docs = resolveDocs(root, plan);
    const basis = currentBasis(docs, "T1", parseBreakdown(tasksSection(readFileSync(plan, "utf-8"))).T1.fingerprint);
    check("22 currentBasis cites Bug Work Plan sections", ["plan", "plan#root-cause", "plan#fix-design", "plan#verification-strategy", "plan#tasks", "evidence", "row"].every((k) => typeof basis[k] === "string"), Object.keys(basis).join(","));
    check("22 the evidence basis is the plan's bug_evidence_fingerprint", basis.evidence === "sha256:95d68ae65a0758e098e12de059aec106752c1c4e0e21502486395fefce9633b6");
    const cp = (kind: string, payload: unknown) => writeCheckpoint(root, W, "T1", "T1-attempt-1", kind, payload, plan);
    const planCp = cp("plan", { expectedFiles: ["app/src/test/java/com/acme/checkout/CheckoutTotalsTest.kt"], steps: [
      { id: "s1", description: "regression test from the root cause", files: ["app/src/test/java/com/acme/checkout/CheckoutTotalsTest.kt"], basis: ["plan#root-cause", "row"] },
      { id: "s2", description: "assertions from the fix design", files: ["app/src/test/java/com/acme/checkout/CheckoutTotalsTest.kt"], basis: ["plan#fix-design"] },
    ] });
    check("21 a plan checkpoint citing plan sections is accepted", planCp.status === "written", JSON.stringify(planCp));
    writeFileSync(join(root, "app/src/test/java/com/acme/checkout/CheckoutTotalsTest.kt"), "// tests\n@Test fun couponIsApplied() {}\n");
    check("21 step checkpoints are accepted", cp("step", { stepId: "s1" }).status === "written" && cp("step", { stepId: "s2" }).status === "written");
    check("21 a validation citing a plan section is accepted", cp("validation", { command: "./gradlew test", result: "fail", kind: "developer-test", covers: ["app/src/test/java/com/acme/checkout/CheckoutTotalsTest.kt"], basis: ["plan#verification-strategy"] }).status === "written");
    check("21 an unknown basis reference is refused", cp("validation", { command: "x", result: "pass", basis: ["dd#root-cause"] }).status === "refused");

    // 18 — resume of the same run.
    const v1 = resumeTask(root, W, "T1", plan);
    check("18 resume works for bug work", v1.status === "resume" && v1.runId === "T1-attempt-1" && v1.checkpoints.valid.length === 2, JSON.stringify([v1.status, v1.summary]));
    check("18 the bug chain is named, not a feature chain", /Bug Work Plan/.test(v1.upstream.summary) && v1.upstream.earliestStale === null);

    // 24 — an unrelated frontmatter change invalidates nothing.
    const original = readFileSync(plan, "utf-8");
    writeFileSync(plan, original.replace("author: android architect", "author: dana").replace("date: 2026-10-06", "date: 2026-10-07"));
    const v2 = resumeTask(root, W, "T1", plan);
    check("24 an unrelated frontmatter change does not invalidate implementation", v2.status === "resume" && v2.checkpoints.invalidated.length === 0 && v2.validations.rerun.length === 0 && v2.upstreamChanged.length === 0, JSON.stringify([v2.status, v2.checkpoints.invalidated, v2.upstreamChanged]));
    // 23 — a Root Cause change invalidates only the work built on it.
    writeFileSync(plan, original.replace("the discounted subtotal is computed but never read.", "the coupon is dropped by the mapper."));
    const v3 = resumeTask(root, W, "T1", plan);
    check("23 a Root Cause change invalidates the work whose basis cites it", v3.checkpoints.invalidated.some((c) => c.stepId === "s1") && v3.checkpoints.valid.includes("s2"), JSON.stringify(v3.checkpoints));
    check("23 …and leaves work on other sections carried", v3.validations.rerun.length === 0 && v3.validations.carried.length === 1, JSON.stringify(v3.validations));
    check("23 …and names the plan as the upstream that moved", v3.upstreamChanged.includes("plan"));
    writeFileSync(plan, original);

    // DEV-47 — a real Git line-ending re-checkout of the plan (core.autocrlf, both ways) moves nothing the
    // run recorded; a real change on the CRLF checkout still invalidates exactly the work built on it.
    const planRel = plan.slice(root.length + 1).split("\\").join("/");
    const committed = git(root, "show", `HEAD:${planRel}`) + "\n" === original || git(root, "show", `HEAD:${planRel}`) === original;
    const reCheckout = (autocrlf: "true" | "false") => {
      git(root, "config", "core.autocrlf", autocrlf);
      rmSync(plan);
      git(root, "checkout", "--", planRel);
    };
    reCheckout("true");
    const crlfText = readFileSync(plan, "latin1");
    const crlfUtf8 = readFileSync(plan, "utf-8");
    check("EOL-R0 setup: the plan is committed as written, and Git checked it out with CRLF", committed && crlfText.includes("\r\n") && !/[^\r]\n/.test(crlfText) && readFileSync(plan, "utf-8").replace(/\r\n/g, "\n") === original);
    const e1 = resumeTask(root, W, "T1", plan);
    check("EOL-R1 LF→CRLF checkout: the run resumes; no checkpoint invalidated, no validation rerun, no upstream moved", e1.status === "resume" && e1.checkpoints.invalidated.length === 0 && e1.checkpoints.valid.length === 2 && e1.validations.rerun.length === 0 && e1.upstreamChanged.length === 0, JSON.stringify([e1.status, e1.checkpoints, e1.validations.rerun, e1.upstreamChanged]));
    writeFileSync(plan, readFileSync(plan, "utf-8").replace("the discounted subtotal is computed but never read.", "the coupon is dropped by the mapper."));
    const e2 = resumeTask(root, W, "T1", plan);
    check("EOL-R2 a real Root Cause change on the CRLF checkout invalidates the step built on it, carries the rest, names the plan", e2.checkpoints.invalidated.some((c) => c.stepId === "s1") && e2.checkpoints.valid.includes("s2") && e2.upstreamChanged.includes("plan"), JSON.stringify([e2.checkpoints, e2.upstreamChanged]));
    writeFileSync(plan, crlfUtf8.replace("- **Non-goals:**", "- **Non-goals:** the mapper;"));
    const e3 = resumeTask(root, W, "T1", plan);
    check("EOL-R3 a real Fix Design change on CRLF invalidates the step citing plan#fix-design", e3.checkpoints.invalidated.some((c) => c.stepId === "s2") && e3.upstreamChanged.includes("plan"), JSON.stringify(e3.checkpoints));
    reCheckout("false");
    const e4 = resumeTask(root, W, "T1", plan);
    check("EOL-R4 back to LF (CRLF→LF re-checkout): the plan is its original bytes and the run resumes unchanged", readFileSync(plan, "utf-8") === original && e4.status === "resume" && e4.checkpoints.invalidated.length === 0 && e4.upstreamChanged.length === 0, JSON.stringify([e4.status, e4.upstreamChanged]));
    git(root, "config", "core.autocrlf", "false");

    // 19–20 — restart and abandon.
    const rs = writeTaskState(root, W, "T1", "in-progress", { platform: "android" } as any, plan, { mode: "restart" });
    check("19 restart works for bug work", rs.status === "written" && rs.runId === "T1-attempt-2", JSON.stringify(rs));
    const ab = abandonTask(root, W, "T1", "T1-attempt-2", "wrong approach", plan);
    check("20 abandon works for bug work", (ab as any).status === "written" && readTaskState(root, W, plan).tasks.T1.state === "failed", JSON.stringify(ab));
  }

  /* ── 27–28. developer testing and acceptance criteria for bug completion ─ */
  {
    const { root, plan } = repo();
    const head = git(root, "rev-parse", "HEAD");
    const go = (task: string) => writeTaskState(root, W, task, "in-progress", { platform: "android", head } as any, plan, { mode: "start" });
    const done = (task: string, payload: any) => writeTaskState(root, W, task, "complete", payload, plan);
    go("T2");
    const noDt = completion();
    delete (noDt as any).developerTesting;
    check("27 completing a bug task without developer testing is refused", done("T2", noDt).reason === "complete-without-developer-testing");
    const notRequired = completion({ developerTesting: { ...DT_OK("./gradlew test --tests CheckoutTotalsTest"), required: false, justification: "trivial" } });
    const r1 = done("T2", notRequired);
    check("27 the fix task cannot declare developer tests not required", r1.status === "refused" && r1.reason === "invalid-bug-completion", JSON.stringify(r1));
    const notRequiredWithRegression = completion({ developerTesting: { ...DT_OK("./gradlew test --tests CheckoutTotalsTest"), required: false, justification: "trivial", regression: { command: "./gradlew test --tests CheckoutTotalsTest", failedBefore: true, passesAfter: true } } });
    const r1b = done("T2", notRequiredWithRegression);
    check("27 the fix task cannot declare developer tests not required, even with a regression record", r1b.status === "refused" && r1b.reason === "invalid-bug-completion" && /required/.test(r1b.summary), JSON.stringify(r1b));
    const noReg = completion({ developerTesting: DT_OK("./gradlew test --tests CheckoutTotalsTest") });
    const r2 = done("T2", noReg);
    check("28 the fix task needs a regression test that failed before and passes after, or VERIFY-4 debt", r2.status === "refused" && r2.reason === "invalid-bug-completion" && /regression/i.test(r2.summary), JSON.stringify(r2));
    const half = completion({ developerTesting: { ...DT_OK("./gradlew test --tests CheckoutTotalsTest"), regression: { command: "./gradlew test --tests CheckoutTotalsTest", failedBefore: false, passesAfter: true } } });
    check("28 a regression test that never failed before the fix is not a regression test", done("T2", half).reason === "invalid-bug-completion");
    const unrun = completion({ developerTesting: { ...DT_OK("./gradlew test --tests CheckoutTotalsTest"), regression: { command: "./gradlew other", failedBefore: true, passesAfter: true } } });
    check("28 the regression test must be among the runs that actually passed", done("T2", unrun).reason === "invalid-bug-completion");
    const debtOnly = completion({ developerTesting: { ...DT_OK("./gradlew test --tests CheckoutTotalsTest"), regression: { notFeasibleReason: "vendor SDK callback, no test seam" } } });
    check("28 not feasible without VERIFY-4 developer debt is refused", done("T2", debtOnly).reason === "invalid-bug-completion");
    const rewritten = completion({}, ["Checkout shows a total", "T1's test passes"]);
    check("10 the acceptance criteria may not be weakened or rewritten", done("T2", rewritten).reason === "invalid-bug-completion");
    const ok = done("T2", completion());
    check("28 a regression test that failed before and passes after completes the fix task", ok.status === "written" && ok.state === "complete", JSON.stringify(ok));
    go("T1");
    const t1 = writeTaskState(root, W, "T1", "complete", {
      platform: "android", filesChanged: [], standardIds: [], validation: [{ command: "./gradlew test", result: "pass" }],
      acceptanceCriteria: [{ criterion: "The test fails on the current code for the documented reproduction", met: true }],
      developerTesting: { framework: "junit", required: true, testsChanged: ["x.kt"], justification: null, runs: [{ command: "./gradlew test", result: "pass" }], notRunReason: null },
      deviations: [], blockers: [],
    } as any, plan);
    check("28 a non-fix bug task follows the existing developer-testing rules only", t1.status === "written", JSON.stringify(t1));
    const debtRoot = repo();
    writeTaskState(debtRoot.root, W, "T2", "in-progress", { platform: "android" } as any, debtRoot.plan, { mode: "start" });
    const withDebt = writeTaskState(debtRoot.root, W, "T2", "complete", completion({
      developerTesting: { ...DT_OK("./gradlew test --tests CheckoutTotalsTest"), regression: { notFeasibleReason: "vendor SDK callback, no test seam" } },
      verificationDebt: [{ domain: "developer-testing", ruleId: "VERIFY-4", requiredVerification: "regression test for the SDK callback", whyNotAutomatable: "no test seam", owner: "developer", status: "pending" }],
    }) as any, debtRoot.plan);
    check("28 not feasible with VERIFY-4 developer debt completes", withDebt.status === "written", JSON.stringify(withDebt));

    // 12 — completion: the next action once every cycle-1 task is complete.
    const st = api.bugWorkStatus?.({ root, work: W });
    // Bug Flow P1 changed this on purpose: a complete cycle is verified once, as a whole, before its review.
    check("12 when every cycle-1 task is complete, the next action is the cycle's verification", st?.all_complete === true && st.next_action === "/verify-fix-cycle bug:BUG-43", JSON.stringify(st));
    const st2 = api.bugWorkStatus?.({ root: debtRoot.root, work: W });
    check("12 …and not before", st2?.all_complete === false && JSON.stringify(st2.remaining) === '["T1"]' && st2.next_action === null, JSON.stringify(st2));
  }

  /* ── 34. cycle 2 is out of scope ─────────────────────────────────────── */
  {
    const { root } = repo();
    // Step 8: cycle tasks exist; on a cycle-1 plan a C2 task belongs to a cycle that does not exist yet.
    check("34 a C2-T1 task on a cycle-1 plan is a future cycle", G({ root, work: W, task: "C2-T1", qaRepo: QA })?.outcome === "BUG_TASK_FUTURE_CYCLE");
    check("34 a task with no row is blocked", G({ root, work: W, task: "T9", qaRepo: QA })?.outcome === "BUG_TASK_UNKNOWN");
    const c2 = readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle2.md"), "utf-8");
    const r = repo(c2.replace(/BUG-44/g, "BUG-43"), false);
    check("34 a cycle-2 plan passes the same approval gate (unapproved here)", G({ root: r.root, work: W, task: "C2-T1", qaRepo: QA })?.outcome === "BUG_PLAN_NOT_APPROVED");
  }

  /* ── the command, the lane, and everything that must not move ──────────── */
  const cmd = read("commands/implement-task.md");
  {
    const FEATURE_SECTIONS: Record<string, string> = {
      "2. Resolve one authoritative repository root (via the helper)": "5f4c303483f78d592a5fba83548573aa5d1486af452f0fb396813e6c320503f6",
      "3. Locate the Task Breakdown for the feature": "475698ed8b848323a984e8f65166e1ed5bb5953206a67d41aa7f3c9d4363b90c",
      "4. Resolve the upstream documents from frontmatter (no filename guessing)": "7b28c0d5151c75303c28a6fe1de766d3dd8267800daa6f02b3bdee36b0e2e739",
      // 2026-12-14, 0.9.6 DEV-16 B3a (owner-authorised) — re-pinned on purpose: the four `status: approved` bullets are replaced by the deterministic gate (feature-task-gate.ts check: planning approved and current through the flow, the task's questions) and one paragraph on the helper's own refusals; every other bullet of §5 is unchanged. feature-task-gate.test.ts and feature-questions.test.ts K13 pin the behaviour; no Bug Flow step moved.
      "5. Approval & readiness gates": "bebab753e7728f5507f3c3ad4bbc0b50b427cec410939923d8739649c03887c6",
      "5a. Consistency preflight (runs on every invocation)": "e520bfadafec8286b28557ead91f78ab5d852773ea87cc8cf9ff9de4c7d4ece7",
      "5b. Accessibility applicability (decide once, from the confirmed context)": "dc940ea9472aafb271c37e2bde34a3f0d289c5d353b79767ac32a439e9f0bee0",
      // 2026-12-27, 0.9.9 dependency integrity — re-pinned on purpose (owner-approved): §6 gains one paragraph saying task-state.ts now enforces the dependency walk (DEPENDENCIES_NOT_PROVEN / DEPENDENCY_DECLARATION_INVALID); nothing else in the section moved.
      "6. Task state and dependency completeness (read the store, then decide)": "65fb125bad846f27bb1a4db67ea3705ff3140fabaac418f3e5bdef2ed8603996",
      "6a. Feature-wide impact report (always printed, blocks only what it must)": "db635a018cc1252cbeda06cc0a77ddb6016401e4b5715c8f9969ea30f4eed26d",
      // 2026-12-19, 0.9.7 R3 — re-pinned on purpose (owner-authorised multi-platform integration): one added bullet refuses a row whose platform is not the lead or listed in the analysis's `## Platforms in scope`; routing itself is unchanged.
      "7. Platform routing (read from the task row; never re-detect)": "7a37e7bc6b986ea738f728858ae1883a2a8e4f48c5f791a1351fe174f837515f",
      // 2026-12-07, 0.9.5 DEV-23 — re-pinned on purpose: one added paragraph says a validation checkpoint's `evidence` is an existing file, never a description, with `summary` for text and the immediate retry; nothing else in §7a moved.
      "7a. Record `in-progress` before handing off": "026286d63924b20aa00f3872fbd21b18c0a13d51bb04cd6b344c40db218322b4",
      // 2026-12-19, 0.9.7 R2 — re-pinned on purpose: the feature implementer's resolved inputs also carry the tool discipline of § Autonomous Feature Flow (no needless prompts); nothing else changed.
      // 2026-12-19, 0.9.7 R4 — re-pinned on purpose (owner-authorised final validation): the tool discipline in the implementer's inputs also names Write/Edit for changes and forbids an interpreter heredoc (python3 - <<EOF), after a live run raised two inline-code prompts; nothing else changed.
      "8. Pass explicit resolved context to the selected agent + skill": "8775ab5d236a8894b1f6af3243eb76b1cfeaed1491176d5860eb92256735329d",
      // 2026-12-29, 0.9.10 Execution Blocks — re-pinned on purpose (owner-authorised 0.9.10): §9 also allows a block run's tasks, one at a time, each within its own scope (§1b); execution-blocks.test.ts pins the behaviour.
      "9. Scope: exactly one task": "d13ea3e17b64544af21e32154fd23560d1c2c2ab48f4e43bb7aa7ceaf39839a8",
      // 0.8.0 Feature Flow continuity: §10 ends with the feature next step from feature-flow.ts — re-pinned on purpose.
      // 2026-12-07, 0.9.5 DEV-23 — re-pinned on purpose: one sentence on evidence-related reruns and legacy warnings, and one line saying the accessibility check's free-text `evidence` is a different, unchanged field.
      // 2026-12-07, 0.9.5 DEV-29 — re-pinned on purpose: one added paragraph on accessibility.noMechanicalCheck (inspect the repository's tooling first; the declaration never replaces a check that exists; never a stand-in check); without it §10 is the previous pin byte for byte.
      // 2026-12-19, 0.9.7 R2 — re-pinned on purpose (owner-approved): the feature "Next step" runs the next command without asking inside the approved plan, with one line per step and an 8-line summary; feature-flow.test.ts pins it.
      // 2026-12-29, 0.9.10 Execution Blocks — re-pinned on purpose (owner-authorised 0.9.10): one parenthesis says a normal or trivial block's task may defer a manual criterion to the block's verification (§1b); task-state refuses anything else. Without it §10 is the previous pin byte for byte.
      "10. Completion handling (report; do not mutate status)": "77d707474b50ed47c45c324fc3863699850f8fb2e48b73dbb5564d4c2b44f194",
      "Responsibility boundary": "acd92a7f289e84c437f4ba73a9eb2f63f0410779652b8974da4c69e114ec284f",
    };
    const sections = new Map(cmd.split("\n## ").slice(1).map((p) => [p.split("\n")[0], p]));
    for (const [h, hash] of Object.entries(FEATURE_SECTIONS)) check(`1 /implement-task feature section "${h.slice(0, 40)}…" is byte-identical`, sections.has(h) && sha(sections.get(h) as string) === hash);
    const s1 = sections.get("1. Resolve the task identity from `$ARGUMENTS`") ?? "";
    check("1 the feature argument form is still the default", s1.includes("Parse `$ARGUMENTS` as `[feature] [task-id]` (e.g. `biometric-login T3`).") && /no `bug:` prefix.*feature work, exactly as before/i.test(s1));
    check("1 bug work is only ever the explicit bug: prefix", /`bug:<bug_key>`/.test(s1) && /never inferred/i.test(s1));
    const bug = sections.get("1a. Bug work (`bug:<bug_key>`)") ?? "";
    check("2 the bug section resolves the Bug Work Plan as the sole planning document", bug.includes("docs/bugs/<bug_key>/bug-work-plan.md") && /sole planning document/.test(bug));
    check("3 the bug section runs the gate before anything else", bug.includes('scripts/bug-implementation.ts" gate bug:<bug_key> <task-id>') && /BUG_READY/.test(bug));
    for (const o of ["BUG_PLAN_MISSING", "BUG_PLAN_INVALID", "BUG_PLAN_NOT_APPROVED", "BUG_APPROVAL_STALE", "BUG_EVIDENCE_STALE", "BUG_QA_DENIED", "BUG_REOPENED", "BUG_TASK_NOT_CURRENT", "BUG_TASK_FUTURE_CYCLE", "BUG_TASK_UNSUPPORTED"]) {
      check(`bug section handles ${o}`, bug.includes(`\`${o}\``));
    }
    check("6 the bug section never re-approves", /never re-?approve/i.test(bug) && /\/analyze-bug/.test(bug));
    check("17 the bug section reuses task-state with the bug work id and the plan as the breakdown", bug.includes('--feature "bug:<bug_key>"') && bug.includes("--breakdown") && /every `<feature>` is `bug:<bug_key>`/.test(bug));
    check("29 the bug section reuses feature-implementer and platform-implementation — no bug agent or lane", bug.includes("`feature-implementer`") && bug.includes("`platform-implementation`") && !readdirSync(join(REPO_ROOT, "agents")).some((f) => /(^|-)bug(-|\.|$)/.test(f)) && !readdirSync(join(REPO_ROOT, "skills")).some((f) => /(^|-)bug(-|$)/.test(f)));
    check("25 the bug section passes non-goals as hard scope limits", /non-goals/i.test(bug) && /hard scope/i.test(bug) && /no unrelated refactoring/i.test(bug));
    check("12 the bug section names the next action after the cycle", bug.includes("/review-code --bug <bug_key>") && bug.includes('scripts/bug-implementation.ts" status'));
    // 0.9.7 R1: the one commit is made at ready, after the developer's ready decision (create-dev-qa-notes § Deliver).
    check("14A the bug section never commits — the commit waits for the developer's ready decision", /never creates? a git commit/i.test(bug) && /after the developer's ready decision/i.test(bug));
    check("argument-hint documents the bug form", /^argument-hint: .*bug:<bug_key>/m.test(cmd));
    const lane = read("skills/platform-implementation/SKILL.md");
    const bugLane = lane.slice(lane.indexOf("## Bug work"));
    check("11 the shared implementation methodology carries the minimum bug guidance", lane.includes("## Bug work") && /root cause/i.test(bugLane) && /non-goals/i.test(bugLane) && /regression test/i.test(bugLane) && /reproduction path/i.test(bugLane));
    for (const l of ["rn-feature-implementation", "ios-feature-implementation", "android-feature-implementation", "react-feature-implementation"]) {
      check(`29 the ${l} lane has no bug copy`, !/bug-work-plan|Bug Work Plan/.test(read(`skills/${l}/SKILL.md`)));
    }

    const PINNED: Record<string, string> = {
      // 0.7.6: the branch hook fails closed without jq, covers NotebookEdit and no longer blocks files outside the project repository — on purpose; re-pinned.
      "hooks/block-main-branch-changes.json": "5be63f8a2207df6847c54ee1422c98fbe113a26290696d927c7da4d5a67ed92f",
      // 0.7.6: the branch hook fails closed without jq, covers NotebookEdit and no longer blocks files outside the project repository — on purpose; re-pinned.
      // 2026-11-22, 0.8.0 integration remediation — re-pinned on purpose. hooks: A1 — the payload is read through hooks/lib/hook-json.sh (jq, else Node.js, else fail closed). Decisions unchanged.
      // 2026-11-25, 0.9.2 — re-pinned on purpose: one Git-Bash-only block converts native Windows paths (C:\…, C:/…) before the path checks, and blocks drive-relative and UNC paths on main/master; without the block the hook is the 0.9.1 hook byte for byte (hook-checkout.test.ts § 4).
      // 2026-11-26, 0.9.3 — re-pinned on purpose (DEV-08): one marked block compares folders by identity (-ef, physical and as-written resolution), so a case alias, an 8.3 name or <link>/.. of the repository is blocked on main; without the block the hook is the 0.9.2 hook byte for byte (hook-checkout.test.ts § 4).
      "hooks/block-main-branch-changes.sh": "d23d898dc6b304093202712f4893b817a32b686a10a4abf32fb5ace7de8d7d01",
      // 0.7.6: protect-secrets fails closed without jq or on an unreadable call, and scans NotebookEdit — on purpose; re-pinned.
      "hooks/protect-secrets.json": "b4b4350722c03853c22a91f53d0b25d6bc0898b8d9e51ec821a73e62242d003c",
      "hooks/require-approval-before-code.json": "37f5f2e5dbe97ccac0f432a7b3eacc6f8595b0d2a60ade3674df0f6ec69db043",
      // hooks/require-approval-before-code.sh: Bug Flow UX P0.3 changed it on purpose (one approval per Bug Fix Cycle); pinned by edit-approval.test.ts and hooks.test.ts.
      // 0.7.6: protect-secrets fails closed without jq or on an unreadable call, and scans NotebookEdit — on purpose; re-pinned.
      // 2026-11-22, 0.8.0 integration remediation — re-pinned on purpose. hooks: A1 — the payload is read through hooks/lib/hook-json.sh (jq, else Node.js, else fail closed); grep failure blocks. Decisions unchanged.
      // 2026-11-26, 0.9.3 — re-pinned on purpose (DEV-12): the env-file check compares the file name and the credential key without regard to case and accepts `export` and spaces around `=`; every pattern and exemption is unchanged (hooks.test.ts § 6).
      // 2026-11-29, 0.9.4 — re-pinned on purpose (DEV-12 correction): an env file is one by its own name (.env, .env.*, *.env, .envrc, in its Windows spellings), not by ".env" elsewhere in its path; a value that is exactly a configuration reference (process.env.X, import.meta.env.X, BuildConfig.X, Config.X, ${X}) is not a credential; every pattern and placeholder rule is unchanged (hooks.test.ts § 7).
      "hooks/scan-for-secrets.sh": "e15e889c6dc8ef2f183f31348bb7f6514bff232e8ba20060c7e58798d21faf56",
      // Step 6 extended /review-code with --bug; bug-review.test.ts pins its original body verbatim.
      // Step 7 extended /create-dev-qa-notes with bug:<key>; qa-handoff-gate.test.ts pins its feature body verbatim.
      // 2026-12-16, 0.9.6 DEV-16 B4b — re-pinned on purpose: the status comment says ready-for-qa comes only from the handoff approval; sections unchanged.
      // 2026-12-22, 0.9.9 — re-pinned on purpose (FR-B7, owner-approved scope): Known Limitations' guidance also lists other bugs found during this work (discoveries.ts); every other line is unchanged (discoveries.test.ts).
      "templates/qa-handoff-template.md": "57dfa06a02681e497e0997b36120ef55977e2bd05fd379f7a7f98310a7da8e16",
      // RN AI coding guidelines (#52) changed the code-comment constraint on purpose; re-pinned.
      "agents/feature-implementer.md": "052fec8ac10f83b1b78a94eca52a0260be977fcd4c92c629db91fd66d7b49991",
      // 0.8.0 Feature Flow continuity: the feature planning commands end with the Continue step (feature-flow.test.ts pins it) — re-pinned on purpose.
      // Re-pinned for 0.9.6 DEV-16 B2 (2026-12-09): the feature planning commands ask for approval in the chat and record it through the helper, on purpose; planning-approval.test.ts (D3/D4) pins the new steps.
      // Re-pinned for 0.9.6 DEV-41 B2q (2026-12-13), owner-authorised: the three feature planning commands record open questions, read their stage's answers (analyze-feature 6a, dev-design-start 1/2c/5, dev-feature-start 1/3a) and handle questions-blocking, pointing to docs/command-handoff.md § Feature open questions; no Bug Flow step changed. feature-questions.test.ts (K1–K12) pins the new steps.
      // Re-pinned for 0.9.7 R2 (2026-12-19), owner-approved Feature Flow: one planning decision (native confirmation, no typed name) and the next planning step without asking; no Bug Flow step changed. feature-flow.test.ts and planning-approval.test.ts pin the new steps.
      // Re-pinned for 0.9.7 R3 (2026-12-19), owner-authorised: multi-platform features (the lead platform plus `## Platforms in scope`, one architect run per lane, sensitive files, the Security-sensitive marker) and consolidated questions; no Bug Flow step changed. feature-review.test.ts and the R3 prose checks pin them.
      // Re-pinned for 0.9.7 R4 (2026-12-20), owner-authorised final validation: the Feature Flow tool discipline also forbids inline code (node -e, python -c), after a live run raised one inline-code prompt; no Bug Flow step changed.
      "commands/analyze-feature.md": "e7bd329f6e75f0ab8b207be6c6ee43a9b2d436cbc57bc69d9f79c10e538646f7",
      // Re-pinned for 0.9.7 R4 (2026-12-20), owner-authorised final validation: the Feature Flow tool discipline also forbids inline code (node -e, python -c), after a live run raised one inline-code prompt; no Bug Flow step changed.
      "commands/dev-design-start.md": "e072daeeaffd8e9c6ee5cf04222a5a5922d461c88ffb66c79cef6f03bf5f7c4d",
      // Re-pinned for 0.9.7 R4 (2026-12-20), owner-authorised final validation: the Feature Flow tool discipline also forbids inline code (node -e, python -c), after a live run raised one inline-code prompt; no Bug Flow step changed.
      // Re-pinned for 0.9.10 (2026-12-29), owner-authorised Execution Blocks: step 5 sizes tasks by cohesion and groups them into Execution Blocks; the approval step names B1 and the EXECUTION_BLOCKS_INVALID / BREAKDOWN_LARGE_UNGROUPED outcomes; no Bug Flow step changed. execution-blocks.test.ts pins them.
      "commands/dev-feature-start.md": "7f058d812ca5f875ad2b2f31d107b67b378628166c5bccab8b830bfb6a669a01",
      // Re-pinned for 0.9.6 DEV-41 with DEV-16 B4b (2026-12-16), owner condition: /prepare-mobile-release step 5 now runs the release open-questions gate (feature-release-gate.ts); nothing else moved. feature-qa-handoff.test.ts (B4b-39) pins the step.
      "commands/prepare-mobile-release.md": "d8ea0619f3a100992d8c55cc058ad235ccc5ddb0b7ba0b0c7f5c981592a2bddd",
    };
    for (const [f, h] of Object.entries(PINNED)) check(`14A/32/33 ${f} is unchanged`, sha(withoutPreflight(readFileSync(join(REPO_ROOT, f)))) === h);
    const src = read("scripts/bug-implementation.ts").replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    check("30 no QA repository writes", !/qa-ledger\.mjs|ono-plugin-qa/.test(src) && !/\b(writeFileSync|appendFile|mkdirSync|rmSync|renameSync|unlinkSync)\b/.test(src));
    check("31 no Inspector or Project Knowledge access", !/project-inspector|\.ono\b|read-repo-knowledge/.test(src));
    check("the gate runs no process and reads no clock", !/child_process|new Date|Date\.now|Math\.random|randomUUID/.test(src));
    check("32 no review artifact is produced", !/review-c\d|docs\/bugs\/[^"]*review/.test(src));
    check("the suite is registered with the check harness", read("scripts/check.ts").includes('"bug-implementation"'));
    const contract = read("docs/task-state-contract.md");
    check("the task-state contract documents bug work", /bug:<bug_key>/.test(contract) && contract.includes("docs/tasks/bugs/<bug_key>.task-state.json") && /plan#/.test(contract) && /invalid-bug-completion/.test(contract));
  }
  check("30 the QA fixture repository is untouched", (() => {
    const out: string[] = [];
    const walk = (d: string) => readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(join(d, e.name)) : out.push(`${join(d, e.name)}:${sha(readFileSync(join(d, e.name)))}`)));
    walk(QA);
    return out.sort().join("\n");
  })() === qaBefore);

  /* ── CLI ─────────────────────────────────────────────────────────────── */
  {
    const run = (args: string[]) => {
      const p = spawnSync(process.execPath, ["--no-warnings", join(HERE, "bug-implementation.ts"), ...args], { encoding: "utf-8" });
      try {
        return { code: p.status, json: JSON.parse(p.stdout) };
      } catch {
        return { code: p.status, json: null, raw: p.stdout + p.stderr };
      }
    };
    const { root } = repo();
    const g = run(["gate", W, "T1", "--root", root, "--qa-repo", QA]);
    check("CLI gate prints one JSON object, exit 0", g.code === 0 && g.json?.outcome === "BUG_READY", JSON.stringify(g.json?.outcome ?? g.raw));
    const s = run(["status", W, "--root", root]);
    check("CLI status reports the cycle", s.code === 0 && s.json?.all_complete === false);
    const tsCli = spawnSync(process.execPath, ["--no-warnings", join(HERE, "task-state.ts"), "read", "--root", root, "--feature", "bug:../x"], { encoding: "utf-8" });
    check("CLI task-state refuses an unsafe bug work id", JSON.parse(tsCli.stdout).status === "invalid");
    check("CLI an unknown command is refused, exit 0", run(["frobnicate"]).code === 0 && run(["frobnicate"]).json?.ok === false);
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nall bug-implementation checks passed" : `\n${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
