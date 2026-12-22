/**
 * bug-handoff-content.test.ts
 *
 * 0.9.5 Batch A3 — what the Bug Flow carries into the QA handoff and the pull request:
 *
 *   DEV-25  a criterion deferred to the cycle's consolidated verification reads by its status
 *           (verified there, or not yet), never as "not met"; anything odd reads "unresolved".
 *   DEV-26  the Fix Design non-goals keep their nested items, as a nested list.
 *   DEV-27  a `;` inside an item of an inline enumeration, or inside parentheses or backticks,
 *           does not split an acceptance criterion; `<br>` and top-level `;` still do.
 *   DEV-28  the QA-side steps (bind a QA bug, /register-build) are named as QA's, in the QA team's
 *           own plugin; the developer needs neither.
 *   DEV-30  a ticket URL the report gives is validated, sealed in the evidence snapshot's
 *           provenance (outside identity and the evidence fingerprint) and linked in the QA
 *           handoff and the pull request; none is ever built from a key.
 *
 * Reported by Ekaterina on 2026-12-02 (YSV-430: verification item title fragment) and 2026-12-03
 * (YSV-430: deferred criteria "not met", nested non-goals dropped, register-build ownership).
 *
 *   node --no-warnings scripts/bug-handoff-content.test.ts
 */

import { execFileSync } from "child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { createHash } from "crypto";
import { canonical } from "./qa-release-gate.ts";
import { join, dirname } from "path";
import * as Gate from "./qa-handoff-gate.ts";
import { approveThroughHistory } from "./bug-fixture.ts";
import { writeTaskState, splitAcceptanceCriteria, bugCompletionProblem } from "./task-state.ts";
import { reviewContext, writeReviewRecord } from "./bug-review.ts";
import { generateVerification, recordVerification } from "./bug-verification.ts";
import { labelledBlock, planContext } from "./bug-implementation.ts";
import { normalizeBug, externalUrlProblem } from "./bug-intake.ts";
import { saveSnapshot, readSnapshot } from "./bug-evidence.ts";
import { describe as prDescribe } from "./pr-readiness.ts";
import { validateBugWorkPlan } from "./bug-work-plan.ts";
import { ambiguousCriteria } from "./analyze-bug.ts";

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
const git = (root: string, ...a: string[]) => execFileSync("git", ["-C", root, ...a], { encoding: "utf-8" }).trim();
const TMP = realpathSync(mkdtempSync(join(tmpdir(), "bug-handoff-content-")));
const QA = join(HERE, "fixtures/qa-bugs/acme-qa");
const MAIN = "app/src/main/java/com/acme/checkout/CheckoutTotals.kt";
const TEST = "app/src/test/java/com/acme/checkout/CheckoutTotalsTest.kt";
const CMD = "./gradlew test --tests CheckoutTotalsTest";
const REPRO = "The reported reproduction path no longer fails: with SAVE10 applied, checkout shows the discounted total";
// DEV-27: the fix task's criterion is one inline enumeration with a `;` inside item (2).
const REPRO_ENUM = `${REPRO}: (1) the total is discounted (2) Unchanged: totals without a coupon stay \`full\`; the cart badge is not touched. (3) no other file changed`;
const NON_GOALS = [
  "- **Non-goals:** anything beyond the coupon branch, specifically:",
  "  - Coupon validation.",
  "  - The cart badge and `CartBadge.kt`,",
  "    including its counter.",
  "    - not even its colour.",
  "  - Tax rounding.",
].join("\n");
const PLAN = readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle1.md"), "utf-8")
  .replace("| T1 | S | T1's test passes; existing totals tests pass |", `| T1 | S | ${REPRO_ENUM}; T1's test passes |`)
  .replace("- **Non-goals:** coupon validation, cart badge, tax rounding.", NON_GOALS);
const W = "bug:BUG-43";
const BUILD = join(TMP, "build-instructions.md");
writeFileSync(BUILD, "Install the internal build from CI.\n");
const CHECKS = ["root-cause", "reproduction-path", "plan-conformance", "regression-risk"].map((id) => ({ id, status: "pass", note: `${id} ok` }));

try {
  /* ── DEV-27: the criteria splitter ───────────────────────────────── */
  {
    const s = splitAcceptanceCriteria;
    check("C-1 the YSV-430 shape: a `;` inside an item of an inline enumeration stays in the criterion", JSON.stringify(s(REPRO_ENUM)) === JSON.stringify([REPRO_ENUM]));
    check("C-2 a top-level `;` still separates criteria (backward compatible)", JSON.stringify(s("A works; B works")) === '["A works","B works"]');
    check("C-3 `<br>` always separates, in any spelling", JSON.stringify(s("A; B<br>C<br/>D<BR />E")) === '["A","B","C","D","E"]');
    check("C-4 a `;` inside backticks does not split", JSON.stringify(s("Calls `f(a; b)` once; D")) === '["Calls `f(a; b)` once","D"]');
    check("C-4b a `;` inside backticks alone (no parentheses) does not split", JSON.stringify(s("Runs `a; b` once; D")) === '["Runs `a; b` once","D"]');
    check("C-5 a `;` inside parentheses or brackets does not split", JSON.stringify(s("Works (fast; cached) [x; y]; E")) === '["Works (fast; cached) [x; y]","E"]');
    check("C-6 a `;` after an enumeration's last item still separates", JSON.stringify(s(`${REPRO_ENUM}; T1's test passes`)) === JSON.stringify([REPRO_ENUM, "T1's test passes"]));
    check("C-7 numbered `1.` / `1)` markers protect the same way", JSON.stringify(s("1. a; still a 2. b; c")) === '["1. a; still a 2. b","c"]' && JSON.stringify(s("1) a; still a 2) b")) === '["1) a; still a 2) b"]');
    check("C-8 non-consecutive numbers are not an enumeration: the `;` separates", JSON.stringify(s("see (2) a; (5) b")) === '["see (2) a","(5) b"]');
    check("C-9 a decimal is not a marker", JSON.stringify(s("Loads in 3.5 s; F")) === '["Loads in 3.5 s","F"]');
    check("C-10 empty pieces are dropped; an empty cell has no criteria", JSON.stringify(s("A;; ;B")) === '["A","B"]' && s("").length === 0);
    // The completion rule uses the same splitter: the whole enumeration is one criterion to record.
    const row = { "acceptance criteria": `${REPRO_ENUM}; T1's test passes` };
    const whole = bugCompletionProblem({ acceptanceCriteria: [{ criterion: REPRO_ENUM, met: true }, { criterion: "T1's test passes", met: true }], developerTesting: { required: true, regression: { command: CMD, failedBefore: true, passesAfter: true }, runs: [{ command: CMD, result: "pass" }] } } as any, row);
    check("C-11 completion accepts the whole enumeration recorded as one criterion", whole === null, String(whole));
    const frag = bugCompletionProblem({ acceptanceCriteria: [{ criterion: REPRO_ENUM.split(";")[0], met: true }, { criterion: "T1's test passes", met: true }] } as any, row);
    check("C-12 …and refuses a fragment cut at the inner `;` (the old split) as rewritten", frag !== null && /missing, unmet or rewritten/.test(frag), String(frag));
    // DEV-27.1 (0.9.6): the refusal names the whole expected list, as split, so recovery never needs the plan re-read.
    check("C-13 the refusal lists every criterion of the row, numbered, exactly as the plugin splits them", frag !== null && frag.includes(`The row's criteria, as the plugin splits them (record each one verbatim): 1. "${REPRO_ENUM}"; 2. "T1's test passes".`), String(frag));
    const plain = bugCompletionProblem({ acceptanceCriteria: [{ criterion: "A works; B works", met: true }] } as any, { "acceptance criteria": "A works; B works" });
    check("C-14 a prose `;` still separates (no silent reinterpretation): the unsplit cell is refused, and the refusal shows the two criteria to record", plain !== null && /1\. "A works"; 2\. "B works"/.test(plain), String(plain));
    const deferred = bugCompletionProblem({ acceptanceCriteria: [{ criterion: "A works", met: false, status: "deferred_to_cycle_verification" }, { criterion: "B works", met: false, status: "deferred_to_cycle_verification" }] } as any, { "acceptance criteria": "A works; B works" });
    check("C-14 deferring the split criteria to cycle verification stays the existing, explicit route (never met)", deferred === null, String(deferred));
    const table = (cells: Record<string, string>) => `| id | description | platform | files touched | depends-on | size | acceptance criteria |\n|---|---|---|---|---|---|---|\n${Object.entries(cells).map(([id, c]) => `| ${id} | d | android | \`a/b/c.kt\` | — | S | ${c} |`).join("\n")}\n`;
    const amb = ambiguousCriteria(table({ T1: "A works; B works", T2: "A works<br>B works; C", T3: `${REPRO_ENUM}`, T4: "Works (fast; cached)", T5: "One criterion" }), ["T1", "T2", "T3", "T4", "T5"]);
    check("C-15 /analyze-bug's check warns about a criteria cell with a top-level `;` and no <br> (CRITERIA_SEMICOLON_AMBIGUOUS), naming how it is read", amb.length === 1 && amb[0].task === "T1" && amb[0].code === "CRITERIA_SEMICOLON_AMBIGUOUS" && JSON.stringify(amb[0].criteria) === '["A works","B works"]' && /separate criteria with <br>/.test(amb[0].message), JSON.stringify(amb));
    check("C-16 no warning for a <br>-separated cell, a `;` inside parentheses or an enumeration, or one criterion (previous formats unchanged)", !amb.some((w) => w.task !== "T1"));
  }

  /* ── DEV-26: the non-goals block ─────────────────────────────────── */
  {
    const fd = `- **Root-cause fix:** read the discounted subtotal\n${NON_GOALS}\n- **Minimal change surface:** CheckoutTotals only\n`;
    const b = labelledBlock(fd, "Non-goals") ?? "";
    check("N-1 the block keeps the lead-in and every nested line, and stops at the next item", b.startsWith("anything beyond the coupon branch, specifically:") && b.includes("- Tax rounding.") && b.includes("- not even its colour.") && !b.includes("Minimal change surface"), JSON.stringify(b));
    check("N-2 a one-line item is unchanged", labelledBlock("- **Non-goals:** coupon validation, cart badge.\n- **X:** y", "Non-goals") === "coupon validation, cart badge.");
    check("N-3 an absent label is null", labelledBlock("- **Other:** z", "Non-goals") === null);
    const lines = Gate.nonGoalLines(b);
    check("N-4 the handoff renders a nested list: lead-in, then each item, deeper ones deeper", JSON.stringify(lines) === JSON.stringify([
      "- **Out of scope (Fix Design non-goals):** anything beyond the coupon branch, specifically:",
      "  - Coupon validation.",
      "  - The cart badge and `CartBadge.kt`, including its counter.",
      "    - not even its colour.",
      "  - Tax rounding.",
    ]), JSON.stringify(lines));
    check("N-5 no non-goals → \"none\"", JSON.stringify(Gate.nonGoalLines(null)) === '["- **Out of scope (Fix Design non-goals):** none"]');
    check("N-6 the plan context the implementer is given carries the nested non-goals too", /Tax rounding/.test(String(planContext(Buffer.from(PLAN), validateBugWorkPlan(Buffer.from(PLAN)).frontmatter as any).non_goals)));
  }

  /* ── DEV-25: criterion labels ────────────────────────────────────── */
  {
    const cyc = (status: string | null, work = W, fix_cycle = 1) => ({ work: W, fix_cycle: 1, verification: status === null ? null : { status, work_id: work, fix_cycle } });
    const L = Gate.criterionLabel;
    check("D-1 met → met", L({ met: true }, cyc("passed")) === "met" && L({ met: true, status: "passed" }, cyc(null)) === "met");
    check("D-2 deferred, and this cycle's verification passed → verified there (never just \"met\")", /deferred to the cycle's consolidated verification — verified there \(cycle 1, passed\)/.test(L({ met: false, status: "deferred_to_cycle_verification" }, cyc("passed"))));
    check("D-3 deferred, verification failed / stale / missing → not verified yet, with the reason", /not verified yet \(verification failed\)/.test(L({ met: false, status: "deferred_to_cycle_verification" }, cyc("failed"))) && /not verified yet \(verification stale\)/.test(L({ met: false, status: "deferred_to_cycle_verification" }, cyc("stale"))) && /not verified yet \(verification missing\)/.test(L({ met: false, status: "deferred_to_cycle_verification" }, cyc(null))));
    check("D-4 deferred, but the passed verification is another cycle's or another bug's → not verified yet", /not verified yet/.test(L({ met: false, status: "deferred_to_cycle_verification" }, cyc("passed", W, 2))) && /not verified yet/.test(L({ met: false, status: "deferred_to_cycle_verification" }, cyc("passed", "bug:OTHER"))));
    check("D-5 genuinely unmet → not met", L({ met: false }, cyc("passed")) === "not met" && L({ met: false, status: "failed" }, cyc("passed")) === "not met");
    check("D-6 anything else is unresolved — never met", /^unresolved/.test(L({ met: "yes" }, cyc("passed"))) && /^unresolved/.test(L({ met: true, status: "deferred_to_cycle_verification" }, cyc("passed"))) && /^unresolved/.test(L({}, cyc("passed"))));
  }

  /* ── DEV-27.1 representative regression (owner decision 2026-12-16) ─────────────────────────
   * The original field plan was never obtained. This reproduces the REPORTED behaviour with a
   * representative criterion — a person-verified UI condition written as one prose sentence joined by
   * a plain ";" — not the field case itself; no exact reproduction is claimed. */
  {
    const SENTENCE = "The About screen lists the system details; the list items keep their spacing and alignment";
    const PARTS = ["The About screen lists the system details", "the list items keep their spacing and alignment"];
    const root = join(TMP, "repo-dev-27-1");
    const p = join(root, "docs/bugs/BUG-43/bug-work-plan.md");
    mkdirSync(dirname(p), { recursive: true });
    mkdirSync(join(root, dirname(TEST)), { recursive: true });
    mkdirSync(join(root, dirname(MAIN)), { recursive: true });
    writeFileSync(join(root, MAIN), "fun total() = 0\n");
    writeFileSync(join(root, TEST), "// tests\n");
    const plan = PLAN.replace("| S | The test fails on the current code for the documented reproduction |", `| S | ${SENTENCE} |`);
    writeFileSync(p, plan);
    approveThroughHistory(p);
    git(root, "init", "-q", "-b", "fix/bug");
    git(root, "config", "user.email", "t@t");
    git(root, "config", "user.name", "t");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "plan");
    const warn = ambiguousCriteria(readFileSync(p, "utf-8"), ["T1", "T2"]);
    check("R27-1 representative: /analyze-bug's check warns that T1's prose sentence is read as two criteria, before anything is implemented", warn.some((w) => w.task === "T1" && JSON.stringify(w.criteria) === JSON.stringify(PARTS)), JSON.stringify(warn));
    writeFileSync(join(root, TEST), "// tests\n@Test fun aboutScreen() {}\n");
    const dt = { framework: "junit", required: true, testsChanged: [TEST], justification: null, runs: [{ command: CMD, result: "pass" }], notRunReason: null };
    writeTaskState(root, W, "T1", "in-progress", { platform: "android" } as any, p, { mode: "start" });
    const base = { platform: "android", filesChanged: [TEST], standardIds: [], validation: [{ command: CMD, result: "pass" }], developerTesting: dt, deviations: [], blockers: [] };
    const whole = writeTaskState(root, W, "T1", "complete", { ...base, acceptanceCriteria: [{ criterion: SENTENCE, met: true }] } as any, p);
    check("R27-2 representative: the sentence recorded whole is refused (no silent reinterpretation, no completion without evidence)", whole.status !== "written", JSON.stringify(whole).slice(0, 300));
    check("R27-2 …and the refusal names both criteria exactly as split, so recovery needs no re-read of the plan", PARTS.every((c, i) => String(whole.summary ?? whole.reason ?? JSON.stringify(whole)).includes(`${i + 1}. "${c}"`)), String(whole.summary ?? "").slice(0, 400));
    const deferred = writeTaskState(root, W, "T1", "complete", { ...base, acceptanceCriteria: PARTS.map((criterion) => ({ criterion, met: false, status: "deferred_to_cycle_verification" })) } as any, p);
    check("R27-3 representative: deferring both parts to cycle verification is accepted only as explicit deferral (never met) — whether that is legitimate stays a person's judgement at /verify-fix-cycle", deferred.status === "written", JSON.stringify(deferred).slice(0, 300));
  }

  /* ── end to end: a deferred reproduction criterion, nested non-goals, the QA-side owner ── */
  {
    const root = join(TMP, "repo");
    const p = join(root, "docs/bugs/BUG-43/bug-work-plan.md");
    mkdirSync(dirname(p), { recursive: true });
    mkdirSync(join(root, dirname(MAIN)), { recursive: true });
    mkdirSync(join(root, dirname(TEST)), { recursive: true });
    writeFileSync(join(root, MAIN), "fun total() = 0\n");
    writeFileSync(join(root, TEST), "// tests\n");
    writeFileSync(p, PLAN);
    approveThroughHistory(p);
    git(root, "init", "-q", "-b", "fix/bug");
    git(root, "config", "user.email", "t@t");
    git(root, "config", "user.name", "t");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "plan");
    writeFileSync(join(root, MAIN), "fun total() = discountedSubtotal()\n");
    writeFileSync(join(root, TEST), "// tests\n@Test fun couponIsApplied() {}\n");
    const dt = { framework: "junit", required: true, testsChanged: [TEST], justification: null, runs: [{ command: CMD, result: "pass" }], notRunReason: null };
    writeTaskState(root, W, "T1", "in-progress", { platform: "android" } as any, p, { mode: "start" });
    const t1 = writeTaskState(root, W, "T1", "complete", { platform: "android", filesChanged: [TEST], standardIds: [], validation: [{ command: CMD, result: "pass" }], acceptanceCriteria: [{ criterion: "The test fails on the current code for the documented reproduction", met: true }], developerTesting: dt, deviations: [], blockers: [] } as any, p);
    writeTaskState(root, W, "T2", "in-progress", { platform: "android" } as any, p, { mode: "start" });
    const t2 = writeTaskState(root, W, "T2", "complete", { platform: "android", filesChanged: [MAIN], standardIds: [], validation: [{ command: CMD, result: "pass" }],
      acceptanceCriteria: [{ criterion: REPRO_ENUM, met: false, status: "deferred_to_cycle_verification" }, { criterion: "T1's test passes", met: true }],
      developerTesting: { ...dt, regression: { command: CMD, failedBefore: true, passesAfter: true } }, deviations: [], blockers: [] } as any, p);
    check("E-0 both tasks complete — T2 records the whole enumerated criterion (DEV-27), deferred (DEV-25)", t1.status === "written" && t2.status === "written", JSON.stringify([t1.summary, t2.summary]));
    const g = generateVerification({ root, work: W });
    const rec = recordVerification({ root, work: W, by: "dana", acceptDebt: true, results: g.items.flatMap((it: any) => it.surfaces.map((surface: string) => ({ id: it.id, surface, result: "pass" }))) });
    const ctx = reviewContext({ root, work: W });
    const rf = join(TMP, "review.json");
    writeFileSync(rf, JSON.stringify({ binding: ctx.binding, reviewed_by: "code-reviewer (android)", generated_at: "2026-10-06T12:00:00Z", findings: [], checks: CHECKS }));
    const wr = writeReviewRecord({ root, work: W, review: rf });
    const vtext = readFileSync(join(root, "docs/bugs/BUG-43/verification-c1.md"), "utf-8");
    check("E-1b DEV-27: the verification checklist keeps the enumerated criterion whole — no item starts mid-sentence", vtext.includes("the cart badge is not touched. (3) no other file changed") && !/\| *the cart badge is not touched/.test(vtext), vtext.split("\n").filter((l) => /cart badge/.test(l)).join(" / "));
    check("E-1 fixture: verified (passed) and reviewed", rec.ok === true && wr.ok === true, JSON.stringify([rec.outcome ?? rec.code, wr.outcome ?? wr.code, wr.reason, ctx.ok, ctx.reason]));
    const gen = (Gate as any).generateHandoff({ root, work: W, qaRepo: QA, date: "2026-12-03", buildInstructions: BUILD });
    const text = readFileSync(join(root, "docs/qa/bug-BUG-43-qa-handoff.md"), "utf-8");
    check("E-2 the handoff is generated", gen.ok === true, JSON.stringify(gen).slice(0, 300));
    check("E-3 DEV-25: the deferred reproduction criterion reads as verified in the passed cycle verification — not \"not met\"",
      text.includes(`reproduction path: ${REPRO_ENUM} — deferred to the cycle's consolidated verification — verified there (cycle 1, passed)`) && !/— not met/.test(text), text.split("\n").find((l) => l.includes("reproduction path")) ?? "");
    check("E-4 DEV-26: Known Limitations carries every nested non-goal as a nested list",
      text.includes("- **Out of scope (Fix Design non-goals):** anything beyond the coupon branch, specifically:\n  - Coupon validation.\n  - The cart badge and `CartBadge.kt`, including its counter.\n    - not even its colour.\n  - Tax rounding.\n"));
    check("E-5 DEV-28: the QA action is named as QA's, in the QA team's own plugin; the developer needs nothing",
      /\*\*QA action once a build exists:\*\* `\/register-build [^`]+` QA runs this with the QA team's own plugin; the developer runs nothing here and does not need that plugin/.test(text));
    const k = (Gate as any).handoffCheck({ root, work: W, qaRepo: QA });
    check("E-6 DEV-28: check names the owner (`qa_next_action_owner: qa`) and keeps `qa_next_action` unchanged", k.qa_next_action_owner === "qa" && k.qa_next_action === "/register-build <build-id> --fixes bug:BUG-43 --surfaces android", JSON.stringify([k.qa_next_action, k.qa_next_action_owner]));
  }

  /* ── DEV-28: no QA bug id ────────────────────────────────────────── */
  {
    const src = read("scripts/qa-handoff-gate.ts");
    check("O-1 the gate still never names, calls or writes the QA plugin (it only points QA at its own step)", !/ono-plugin-qa|qa-ledger\.mjs/.test(src));
    check("O-2 the R9 message without a QA id carries the ownership sentence", /status: "info", message: `\$\{qaNext\} \$\{QA_OWNS\}`/.test(src));
    const cmd = read("commands/create-dev-qa-notes.md");
    check("O-3 /create-dev-qa-notes says both QA-side steps are QA's and the developer needs no QA plugin", /Both are QA's steps/.test(cmd) && /does not need that plugin/.test(cmd) && /never registers a build/.test(cmd));
  }

  /* ── DEV-30: the external ticket URL ─────────────────────────────── */
  {
    const URL1 = "https://acme.atlassian.net/browse/PAY-1182";
    for (const [v, ok] of [[URL1, true], ["http://jira.local/browse/PAY-1", true], ["PAY-1182", false], ["ftp://x/y", false], ["javascript:alert(1)", false], ["https://user:pw@acme.atlassian.net/x", false], ["https://acme.atlassian.net/browse/PAY 1", false], [" https://a.b/c", false], [42, false]] as Array<[unknown, boolean]>) {
      check(`U-1 externalUrlProblem(${JSON.stringify(v)}) ${ok ? "accepts" : "refuses"}`, (externalUrlProblem(v) === null) === ok, String(externalUrlProblem(v)));
    }
    const base = { origin: "external", external_ref: "PAY-1182", title: "Checkout total ignores coupon", steps: ["Apply SAVE10", "Open checkout"], expected: "Discounted", actual: "Full price", expected_basis: "stated", expected_source: "Expected result", source_text: "Expected: Discounted" };
    const withUrl = normalizeBug({ ...base, external_url: URL1 }, { source: "report-file", path: "r.json" });
    const without = normalizeBug(base, { source: "report-file", path: "r.json" });
    check("U-2 a valid URL is carried by intake, outside identity and evidence", withUrl.ok === true && withUrl.external_url === URL1 && withUrl.identity.external_ref === "PAY-1182" && !JSON.stringify(withUrl.identity).includes("atlassian") && !JSON.stringify(withUrl.evidence).includes("atlassian"));
    check("U-3 …and does not change the bug key or the evidence fingerprint", withUrl.identity.bug_key === without.identity.bug_key && withUrl.bug_evidence_fingerprint === without.bug_evidence_fingerprint);
    check("U-4 without one, none is invented", without.external_url === undefined);
    const bad = normalizeBug({ ...base, external_url: "PAY-1182" });
    check("U-5 an invalid URL refuses the intake with an actionable reason (nothing persisted)", bad.ok === false && bad.code === "INVALID_EXTERNAL_URL" && /verbatim/.test(bad.reason), JSON.stringify(bad));
    check("U-6 the key itself is still refused as a URL in external_ref, as before", normalizeBug({ ...base, external_ref: URL1 }).code === "UNSAFE_IDENTITY");

    const root = join(TMP, "ext");
    mkdirSync(root);
    const src = { source_type: "json-report" as const, source_ref: "r.json", source_fingerprint: null };
    const s1 = saveSnapshot(root, withUrl, src, { plan: "none" });
    const snap = readSnapshot(root, "PAY-1182");
    check("U-7 the URL is sealed into the snapshot's provenance, and the snapshot verifies", s1.ok === true && snap.status === "valid" && snap.snapshot.provenance.external_url === URL1, JSON.stringify(snap).slice(0, 200));
    const file = join(root, "docs/bugs/PAY-1182/bug-report.json");
    const j = JSON.parse(readFileSync(file, "utf-8"));
    j.provenance.external_url = "https://evil.example/x";
    writeFileSync(file, JSON.stringify(j));
    check("U-8 an edited URL breaks the seal (never trusted)", readSnapshot(root, "PAY-1182").status === "invalid");
    // Re-sealed exactly as bug-evidence.ts seals, so only the URL rule can refuse it.
    j.provenance.external_url = "not a url";
    const { snapshot_fingerprint: _sf, ...body } = j;
    j.snapshot_fingerprint = `sha256:${createHash("sha256").update(canonical(body)).digest("hex")}`;
    writeFileSync(file, JSON.stringify(j));
    const resealed = readSnapshot(root, "PAY-1182");
    check("U-9 an invalid recorded URL is refused on read even when correctly sealed", resealed.status === "invalid" && (resealed as any).code === "PROVENANCE", JSON.stringify(resealed));

    const r2 = join(TMP, "ext2");
    mkdirSync(r2);
    saveSnapshot(r2, without, src, { plan: "none" });
    const legacy = readSnapshot(r2, "PAY-1182");
    check("U-10 a snapshot without a URL (every snapshot before 0.9.5) still verifies", legacy.status === "valid" && legacy.snapshot.provenance.external_url === undefined);

    // The pull request: linked when recorded, identifier-only otherwise.
    const prRepo = (name: string, it: Record<string, any>) => {
      const r = join(TMP, name);
      const pp = join(r, "docs/bugs/PAY-1182/bug-work-plan.md");
      mkdirSync(dirname(pp), { recursive: true });
      writeFileSync(pp, PLAN.replace(/BUG-43/g, "PAY-1182"));
      git(r, "init", "-q", "-b", "main");
      git(r, "config", "user.email", "t@t");
      git(r, "config", "user.name", "t");
      writeFileSync(join(r, "README.md"), "x\n");
      git(r, "add", "README.md");
      git(r, "commit", "-qm", "base");
      git(r, "checkout", "-qb", "fix/pay-1182");
      saveSnapshot(r, it, src, { plan: "none" });
      return r;
    };
    const spec = (d: any) => (d?.references ?? []).find((x: any) => x.kind === "spec");
    const linked = spec(prDescribe({ root: prRepo("pr-url", withUrl), work: "bug:PAY-1182" }));
    check("U-11 PR metadata links the recorded ticket URL", linked?.status === "linked" && linked.url === URL1 && /PAY-1182/.test(linked.label), JSON.stringify(linked));
    const idOnly = spec(prDescribe({ root: prRepo("pr-key", without), work: "bug:PAY-1182" }));
    check("U-12 without a URL the PR shows the key as identifier-only — no URL built from it", idOnly?.status === "identifier-only" && idOnly.url === null, JSON.stringify(idOnly));
    check("U-13 /analyze-bug documents external_url as the ticket's own link, never built from the key", /`external_url` is the ticket's own link/.test(read("commands/analyze-bug.md")) && /never build one from the key/.test(read("commands/analyze-bug.md")));
    check("U-14 the contract documents where it lives and what it never changes", /provenance\.external_url/.test(read("docs/bug-work-plan-contract.md")) && /outside `bug_evidence_fingerprint`/.test(read("docs/bug-work-plan-contract.md")));
    check("U-15 the suite is registered", /"bug-handoff-content"/.test(read("scripts/check.ts")));
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nALL TESTS PASSED" : `\n${failures} TEST(S) FAILED`);
process.exit(failures > 0 ? 1 : 0);
