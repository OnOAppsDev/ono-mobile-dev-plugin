/**
 * accessibility-declaration.test.ts
 *
 * DEV-29 (0.9.5): an applicable accessibility block may complete with no mechanical check only
 * through an explicit `noMechanicalCheck: { reason }` — a specific reason, no check recorded, no
 * failed validation, and a pending, QA-owned accessibility debt entry for every cited rule.
 * Reported 2026-12-02 (YSV-430 / DEV-8775bf06): the helper demanded a Tier 1/2 check where the
 * repository had none, contradicting /implement-task and VERIFY-3, and the implementer recorded a
 * stand-in `git diff --quiet` as accessibility evidence to get through.
 *
 * The helper cannot prove that no tool exists; it makes the statement explicit and hands every
 * cited rule to QA. Every existing rule stands: cited IDs, failing checks block, Tier 3 is never a
 * check, manual-only rules never take Tier 1/2 evidence.
 *
 *   node --no-warnings scripts/accessibility-declaration.test.ts
 */

import { execFileSync } from "child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { MANUAL_ONLY_RULE_IDS, readTaskState, writeTaskState } from "./task-state.ts";
import { featureRepo, FEATURE, TEST1, TEST_CMD, CODE2, put } from "./feature-fixture.ts";
import * as Gate from "./qa-handoff-gate.ts";
import { approveThroughHistory } from "./bug-fixture.ts";
import { reviewContext, writeReviewRecord } from "./bug-review.ts";
import { generateVerification, recordVerification } from "./bug-verification.ts";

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
const flat = (s: string) => s.replace(/\s+/g, " ");
const TMP = realpathSync(mkdtempSync(join(tmpdir(), "a11y-declaration-")));

const IDS = ["REACT-TV-FOCUS-2", "REACT-TV-FOCUS-3"];
const REASON = "Inspected package.json, .eslintrc and the test setup: no eslint-plugin-jsx-a11y, no axe or Lighthouse audit, and the Jest tests do not render focus; nothing reaches TV focus visibility.";
const debt = (ruleId: string, o: Record<string, unknown> = {}) => ({ domain: "accessibility", ruleId, requiredVerification: `Verify ${ruleId} on a TV with the remote`, whyNotAutomatable: "focus visibility at 10 feet is a visual judgement on a device", owner: "qa", status: "pending", ...o });
const block = (o: Record<string, unknown> = {}) => ({ applicable: true, reason: null, deviceType: "tv", standardIds: IDS, checks: [], noMechanicalCheck: { reason: REASON }, ...o });

/* ── Feature Flow completion ──────────────────────────────────────── */
let fN = 0;
function featureComplete(accessibility: unknown, verificationDebt: unknown[] = IDS.map((i) => debt(i)), extra: Record<string, unknown> = {}) {
  const r = featureRepo(TMP, `f${++fN}`);
  writeTaskState(r.root, FEATURE, "T1", "in-progress", { platform: "react" } as any, r.tb, { mode: "start" } as any);
  put(r.root, CODE2, "export function useLogin() { return 2; }\n");
  const w = writeTaskState(r.root, FEATURE, "T1", "complete", {
    platform: "react", filesChanged: [CODE2, TEST1], standardIds: [], validation: [{ command: TEST_CMD, result: "pass" }],
    acceptanceCriteria: [{ criterion: "useLogin submits the code and stores the session", met: true }],
    developerTesting: { framework: "jest", required: true, testsChanged: [TEST1], justification: null, runs: [{ command: TEST_CMD, result: "pass" }], notRunReason: null },
    deviations: [], blockers: [], accessibility, verificationDebt, ...extra,
  } as any, r.tb);
  return { r, w };
}

try {
  {
    const ok = featureComplete(block());
    check("F-1 applicable, no check, a specific reason and QA debt for every cited rule → complete is written", ok.w.status === "written", ok.w.summary);
    const rec = readTaskState(ok.r.root, FEATURE, ok.r.tb).tasks["T1"];
    check("F-1b …the declaration is kept on the record, the debt is QA's, and it is still proof only of the code (debt pending)", rec.accessibility?.noMechanicalCheck?.reason === REASON && rec.qaVerificationDebt.length === 2 && rec.qaVerificationDebt.every((d) => d.status === "pending"));
    const none = featureComplete(block({ noMechanicalCheck: undefined }));
    check("F-2 no check and no declaration is still refused, pointing at the honest route and against stand-ins", none.w.status === "refused" && none.w.reason === "complete-without-verification" && /noMechanicalCheck/.test(none.w.summary) && /stand-in/.test(none.w.summary), none.w.summary);
    for (const [id, reason] of [["F-3a", ""], ["F-3b", "   "], ["F-3c", "n/a"], ["F-3d", "none"], ["F-3e", "no tool"], ["F-3f", "TBD"], ["F-3g", "nothing to run"]]) {
      const w = featureComplete(block({ noMechanicalCheck: { reason } })).w;
      check(`${id} reason ${JSON.stringify(reason)} is refused as not a reason`, w.status === "refused" && w.reason === "invalid-accessibility" && /not a placeholder/.test(w.summary), w.summary);
    }
    for (const [id, v] of [["F-3h", null], ["F-3i", "no tooling"], ["F-3j", {}]] as Array<[string, unknown]>) {
      const w = featureComplete(block({ noMechanicalCheck: v })).w;
      check(`${id} a malformed declaration ${JSON.stringify(v)} is refused`, w.status === "refused", w.summary);
    }
    const noIds = featureComplete(block({ standardIds: [] }), []);
    check("F-4 cited standard IDs are still required", noIds.w.status === "refused" && /no standard ID is cited/.test(noIds.w.summary), noIds.w.summary);
    const partial = featureComplete(block(), [debt(IDS[0])]);
    check("F-5 debt for only some cited rules is refused, naming the uncovered one", partial.w.status === "refused" && partial.w.summary.includes(IDS[1]) && !partial.w.summary.includes(`none for: ${IDS[0]}`), partial.w.summary);
    const dev = featureComplete(block(), IDS.map((i) => debt(i, { owner: "developer" })));
    check("F-6 debt owned by the developer does not count", dev.w.status === "refused" && /QA-owned/.test(dev.w.summary), dev.w.summary);
    const status = featureComplete(block(), IDS.map((i) => debt(i, { status: "done" })));
    check("F-7 debt marked anything but pending is refused (the plugin never records a discharge)", status.w.status === "refused" && status.w.reason === "invalid-accessibility", status.w.summary);
    const domain = featureComplete(block(), IDS.map((i) => debt(i, { domain: "performance" })));
    check("F-8 debt in another domain does not cover an accessibility rule", domain.w.status === "refused" && /none for/.test(domain.w.summary), domain.w.summary);
    const contra = featureComplete(block({ checks: [{ ruleId: IDS[0], tier: 1, result: "pass" }] }));
    check("F-9 the declaration with a recorded check is contradictory and refused", contra.w.status === "refused" && /contradicts the recorded checks/.test(contra.w.summary), contra.w.summary);
    const failed = featureComplete(block({ checks: [{ ruleId: IDS[0], tier: 1, result: "fail" }] }));
    check("F-10 the declaration cannot hide a failing check", failed.w.status === "refused", failed.w.summary);
    const failedVal = featureComplete(block(), undefined, { validation: [{ command: "npx eslint src", result: "fail" }, { command: TEST_CMD, result: "pass" }] });
    check("F-11 the declaration cannot accompany a failed validation", failedVal.w.status === "refused" && /failed validation/.test(failedVal.w.summary), failedVal.w.summary);
    const t3 = featureComplete(block({ noMechanicalCheck: undefined, checks: [{ ruleId: IDS[1], tier: 3, result: "pass" }] }));
    check("F-12 a Tier 3 entry written as a check is still refused", t3.w.status === "refused" && /Tier 3/.test(t3.w.summary), t3.w.summary);
    const na = featureComplete({ applicable: false, reason: "a TV task with no accessibility-relevant surface", deviceType: "tv", standardIds: [], checks: [], noMechanicalCheck: { reason: REASON } }, []);
    check("F-13 the declaration on a non-applicable block is refused", na.w.status === "refused" && /only to an applicable/.test(na.w.summary), na.w.summary);
    const withCheck = featureComplete(block({ noMechanicalCheck: undefined, checks: [{ ruleId: IDS[0], tier: 1, result: "pass", evidence: "eslint-plugin-jsx-a11y" }] }), [debt(IDS[1])]);
    check("F-14 the existing route is unchanged: a real check passes without any declaration", withCheck.w.status === "written", withCheck.w.summary);
    const failing = featureComplete(block({ noMechanicalCheck: undefined, checks: [{ ruleId: IDS[0], tier: 1, result: "fail" }] }));
    check("F-15 …and a failing check still blocks", failing.w.status === "refused" && /failed/.test(failing.w.summary));
  }

  /* ── manual-only rules ─────────────────────────────────────────────── */
  {
    check("MO-1 the manual-only list is A11Y-SR-1 and REACT-TV-UI-7 (its own statement requires the platform screen reader)", JSON.stringify(MANUAL_ONLY_RULE_IDS) === '["A11Y-SR-1","REACT-TV-UI-7"]');
    check("MO-2 REACT-TV-FOCUS-3 is not listed — its standard places it at the Diff stage, reachable by review", !(MANUAL_ONLY_RULE_IDS as readonly string[]).includes("REACT-TV-FOCUS-3") && /`REACT-TV-FOCUS-\*`[^|]*\| \*\*Diff\*\*/.test(read("standards/react/react-smart-tv.md")));
    const ui7 = featureComplete(block({ noMechanicalCheck: undefined, standardIds: ["REACT-TV-UI-7"], checks: [{ ruleId: "REACT-TV-UI-7", tier: 1, result: "pass" }] }), [debt("REACT-TV-UI-7")]);
    check("MO-3 a Tier 1 check recorded against REACT-TV-UI-7 is refused (VERIFY-2)", ui7.w.status === "refused" && /VERIFY-2/.test(ui7.w.summary), ui7.w.summary);
  }

  /* ── Bug Flow: completion and the QA handoff ───────────────────────── */
  {
    const QA = join(HERE, "fixtures/qa-bugs/acme-qa");
    const MAIN = "app/src/main/java/com/acme/checkout/CheckoutTotals.kt";
    const TEST = "app/src/test/java/com/acme/checkout/CheckoutTotalsTest.kt";
    const CMD = "./gradlew test --tests CheckoutTotalsTest";
    const REPRO = "The reported reproduction path no longer fails: with SAVE10 applied, checkout shows the discounted total";
    const PLAN = readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle1.md"), "utf-8").replace("| T1 | S | T1's test passes; existing totals tests pass |", `| T1 | S | ${REPRO}; T1's test passes |`);
    const W = "bug:BUG-43";
    const BIDS = ["A11Y-ROLES-1", "AND-UI-A11Y-7"];
    const BREASON = "Inspected the Gradle lint configuration and the androidTest suite: Lint's accessibility checks are disabled in this module and no Espresso accessibility checks exist.";
    const root = join(TMP, "bug");
    const p = join(root, "docs/bugs/BUG-43/bug-work-plan.md");
    mkdirSync(dirname(p), { recursive: true });
    for (const f of [MAIN, TEST]) {
      mkdirSync(join(root, dirname(f)), { recursive: true });
      writeFileSync(join(root, f), "// v0\n");
    }
    writeFileSync(p, PLAN);
    approveThroughHistory(p);
    const git = (...a: string[]) => execFileSync("git", ["-C", root, ...a], { encoding: "utf-8" });
    git("init", "-q", "-b", "fix/bug");
    git("config", "user.email", "t@t");
    git("config", "user.name", "t");
    git("add", "-A");
    git("commit", "-qm", "plan");
    writeFileSync(join(root, MAIN), "fun total() = discountedSubtotal()\n");
    writeFileSync(join(root, TEST), "@Test fun couponIsApplied() {}\n");
    const dt = { framework: "junit", required: true, testsChanged: [TEST], justification: null, runs: [{ command: CMD, result: "pass" }], notRunReason: null };
    const a11y = { applicable: true, reason: null, deviceType: "mobile", standardIds: BIDS, checks: [], noMechanicalCheck: { reason: BREASON } };
    writeTaskState(root, W, "T1", "in-progress", { platform: "android" } as any, p, { mode: "start" });
    const t1 = writeTaskState(root, W, "T1", "complete", { platform: "android", filesChanged: [TEST], standardIds: [], validation: [{ command: CMD, result: "pass" }], acceptanceCriteria: [{ criterion: "The test fails on the current code for the documented reproduction", met: true }], developerTesting: dt, deviations: [], blockers: [] } as any, p);
    writeTaskState(root, W, "T2", "in-progress", { platform: "android" } as any, p, { mode: "start" });
    const base = { platform: "android", filesChanged: [MAIN], standardIds: [], validation: [{ command: CMD, result: "pass" }], acceptanceCriteria: [{ criterion: REPRO, met: true }, { criterion: "T1's test passes", met: true }], developerTesting: { ...dt, regression: { command: CMD, failedBefore: true, passesAfter: true } }, deviations: [], blockers: [], accessibility: a11y };
    const under = writeTaskState(root, W, "T2", "complete", { ...base, verificationDebt: [debt(BIDS[0])] } as any, p);
    check("B-1 Bug Flow: incomplete per-rule coverage is refused at completion, naming the rule", under.status === "refused" && under.summary.includes(BIDS[1]), under.summary);
    const t2 = writeTaskState(root, W, "T2", "complete", { ...base, verificationDebt: BIDS.map((i) => debt(i)) } as any, p);
    check("B-2 Bug Flow: full QA-owned coverage completes the fix task", t1.status === "written" && t2.status === "written", t2.summary);
    const g = generateVerification({ root, work: W });
    recordVerification({ root, work: W, by: "dana", acceptDebt: true, results: g.items.flatMap((it: any) => it.surfaces.map((surface: string) => ({ id: it.id, surface, result: "pass" }))) });
    const ctx = reviewContext({ root, work: W });
    const rf = join(TMP, "review.json");
    writeFileSync(rf, JSON.stringify({ binding: ctx.binding, reviewed_by: "code-reviewer (android)", generated_at: "2026-10-06T12:00:00Z", findings: [], checks: ["root-cause", "reproduction-path", "plan-conformance", "regression-risk"].map((id) => ({ id, status: "pass", note: "ok" })) }));
    writeReviewRecord({ root, work: W, review: rf });
    const gen = (Gate as any).generateHandoff({ root, work: W, qaRepo: QA, date: "2026-12-07", buildInstructions: (() => { const b = join(TMP, "build.md"); writeFileSync(b, "Install from CI.\n"); return b; })() });
    const text = gen.ok ? readFileSync(join(root, "docs/qa/bug-BUG-43-qa-handoff.md"), "utf-8") : "";
    const pending = text.slice(text.indexOf("## Pending Verification (owed to QA)"));
    check("H-1 the QA handoff lists every owed rule as QA's pending verification", gen.ok === true && BIDS.every((i) => pending.includes(`| accessibility | ${i} |`)), JSON.stringify(gen).slice(0, 200));
    check("H-2 …and says no mechanical check was available, with the reason verbatim and the cited rules", pending.includes("No mechanical accessibility check was available") && pending.includes(`\`T2\` (\`${BIDS[0]}\`, \`${BIDS[1]}\`): ${BREASON}`), pending.slice(0, 600));
    check("H-3 …and never as a pass", !/accessibility[^\n]*\bpass(ed)?\b/i.test(pending.split("No mechanical")[0].replace(/\| Domain[^\n]*\n/, "")));
  }

  /* ── aligned instructions ──────────────────────────────────────────── */
  {
    const impl = flat(read("commands/implement-task.md"));
    check("D-1 /implement-task: inspect the repository's tooling first; the declaration never replaces a check that exists", /First inspect what the repository actually has/.test(impl) && /never replaces a check that exists/.test(impl));
    check("D-2 /implement-task: never an unrelated or stand-in check; the helper cannot prove absence", /Never record an unrelated or stand-in check/.test(impl) && /cannot — prove that no tool exists/.test(impl));
    check("D-3 the verification standard states the same rule", /When no mechanical check exists/.test(read("standards/shared/verification.md")) && /stand-in check/.test(read("standards/shared/verification.md")));
    check("D-4 the task-state contract documents the field, its conditions and the manual-only list", /noMechanicalCheck: \{ reason \}/.test(read("docs/task-state-contract.md")) && /REACT-TV-UI-7/.test(read("docs/task-state-contract.md")));
    check("D-5 the feature QA handoff carries the declaration and its reason", /accessibility\.noMechanicalCheck` \(0\.9\.5\)/.test(read("commands/create-dev-qa-notes.md")) && /never a pass/.test(read("commands/create-dev-qa-notes.md")));
    check("D-6 the suite is registered", /"accessibility-declaration"/.test(read("scripts/check.ts")));
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nALL TESTS PASSED" : `\n${failures} TEST(S) FAILED`);
process.exit(failures > 0 ? 1 : 0);
