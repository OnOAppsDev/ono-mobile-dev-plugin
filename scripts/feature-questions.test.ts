/**
 * feature-questions.test.ts
 *
 * Pins DEV-41 B2q (0.9.6): the feature open-questions file and its stage gates
 * (docs/feature-questions-contract.md; owner decisions D-q1, D-q2, D-q3a, D-q3b, D-q4):
 * the record format and its integrity (append-only chained history deciding status, answerer,
 * acceptor and mandatory), the material hashes, every lifecycle transition, the file states
 * (none / tracked-but-missing / unmanaged / unfiled / invalid), the stage ordering, incorporation
 * tokens bound through the DEV-16 document approval, and the integration with the approval helper
 * and the flow — refused there deterministically, not by instructions. Also the lock,
 * compare-before-write, CRLF files, import and the CLI.
 *
 *   node --no-warnings scripts/feature-questions.test.ts
 */

import { spawnSync, execFileSync } from "child_process";
import { createHash } from "crypto";
import { readFileSync, writeFileSync, rmSync, unlinkSync, existsSync, readdirSync } from "fs";
import { join, dirname } from "path";
import { pathToFileURL } from "url";
import * as Q from "./feature-questions.ts";
import { approveFeature, contentFingerprint, verifyFeatureApproval, approvalRequest } from "./feature-approval.ts";
import { featureStatus } from "./feature-flow.ts";
import { scanFeatureDocs } from "./feature-docs.ts";
import { withFeatureLock } from "./lifecycle-lock.ts";
import { featureRepo, faText, ddText, tmpRoot, readText, put, git, FA, DD, TB, FEATURE } from "./feature-fixture.ts";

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
const show = (x: any) => JSON.stringify(x).slice(0, 600);
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf-8");
const TMP = tmpRoot("feature-questions-");
let n = 0;
const QP = Q.questionsPath(FEATURE);
const D = "2026-12-13";
const repo = (o: Record<string, unknown> = {}) => featureRepo(TMP, `r${++n}`, o as any);
const base = (root: string) => ({ root, feature: FEATURE, date: D });
const add = (root: string, extra: Record<string, unknown> = {}) => Q.addQuestion({ ...base(root), by: "Boris", question: "Does the banner show while offline?", group: "product", needed_before: "design", source: "spec 4.2", ...extra } as any);
const hashOf = (root: string, id: string) => (Q.listQuestions(root, FEATURE) as any).questions.find((q: any) => q.id === id)?.question_hash as string;
const gate = (root: string, stage: string, approving: string | null = null, docs: Q.GateDocs = {}) => Q.questionsGate(root, FEATURE, stage, { approving, docs });
const codes = (g: { reasons: Array<{ code: string }> }) => [...new Set(g.reasons.map((r) => r.code))].sort().join(",");
const qtext = (root: string) => readText(root, QP);
const setText = (root: string, t: string) => writeFileSync(join(root, QP), t);
const fpOf = (root: string, kind: any, rel: string) => (contentFingerprint(root, kind, join(root, rel)) as any).fingerprint;
const approve = (root: string, kind: any, rel: string, by = "dana") => approveFeature(root, kind, join(root, rel), { by, fingerprint: fpOf(root, kind, rel) });

try {
  /* ── F. The file: created by add, its format, IDs and the summary ── */
  {
    const r = repo();
    check("F1 no file: the gate passes at every boundary (a feature with no questions, or a legacy one)", ["analysis", "design", "breakdown"].every((s) => { const g = gate(r.root, s, "dd"); return g.ok && g.file === "none"; }));
    const a = add(r.root);
    check("F2 add creates docs/<slug>-open-questions.md with Q1 and its question_hash", a.ok === true && a.id === "Q1" && /^sha256:[0-9a-f]{64}$/.test(a.question_hash) && existsSync(join(r.root, QP)), show(a));
    const t = qtext(r.root);
    check("F2 frontmatter: doc_kind, questions_schema 1, feature, next_id; sections Summary, Notes, Questions (Questions last)", /^---\ndoc_kind: feature-questions\nquestions_schema: 1\nfeature: login\nnext_id: 2\n---\n/.test(t) && t.indexOf("## Summary") < t.indexOf("## Notes") && t.indexOf("## Notes") < t.indexOf("## Questions"));
    check("F2 the record: fixed key lines, status open, raised by the person, a chained history", /### Q1 — Does the banner show while offline\?\n- group: product\n- needed_before: design\n- mandatory: false\n- source: spec 4.2\n- raised: 2026-12-13 by Boris\n- status: open\n- history:\n  - 2026-12-13 Boris: add — needed before design\n- history_head: sha256:[0-9a-f]{64}\n/.test(t), t.slice(t.indexOf("### Q1")));
    check("F3 the generated summary names the blocker per stage", /<!-- ono:questions-summary open=1 blocking=design:1 accepted=0 v=1 -->/.test(t) && /- Blocking before design: Q1/.test(t));
    const dup = add(r.root, { question: "does the banner SHOW while offline" });
    check("F4 a duplicate wording is added as Q2 with a DUPLICATE_CANDIDATE warning (never blocked, never merged)", dup.ok === true && dup.id === "Q2" && dup.warning?.code === "DUPLICATE_CANDIDATE" && dup.warning.id === "Q1", show(dup));
    Q.withdrawQuestion({ ...base(r.root), by: "Boris", id: "Q2", reason: "duplicate of Q1", expect: hashOf(r.root, "Q2"), blocking: true });
    const third = add(r.root, { question: "Which copy does the toast use?" });
    check("F4 IDs are never reused: after Q2 is withdrawn the next is Q3", third.id === "Q3" && /next_id: 4/.test(qtext(r.root)));
    check("F5 scanFeatureDocs never takes the questions file for a planning document", !scanFeatureDocs(r.root, FEATURE).docs.some((d) => d.rel === QP));
    const plain = qtext(r.root);
    setText(r.root, plain.replace("next_id: 4\n", "next_id: 4\nsource_link: https://example.com/spec\nfigma_link: https://www.figma.com/design/x\n"));
    check("F5 …even when its frontmatter also carries planning keys (doc_kind: feature-questions excludes it)", !scanFeatureDocs(r.root, FEATURE).docs.some((d) => d.rel === QP) && gate(r.root, "analysis", "feature-analysis").ok);
    setText(r.root, plain);
    for (const [what, extra] of [["no question", { question: "" }], ["an unknown group", { group: "marketing" }], ["an unknown stage", { needed_before: "phase-2" }], ["no source", { source: "" }], ["no identity", { by: "" }], ["a multi-line question", { question: "a\nb" }]] as const) {
      const before = qtext(r.root);
      const x = add(r.root, extra as any);
      check(`F6 add refuses ${what}, writing nothing`, x.ok === false && qtext(r.root) === before, show(x));
    }
  }

  /* ── H. Hashes (D-q1): what binds an answer, what does not ── */
  {
    const q = { id: "Q3", question: "Does the banner show while offline?", needed_before: ["design"], answer: "Hidden offline; a toast instead.", impact: ["dd"] as any, via: "stakeholder", mandatory: false };
    const h = Q.answerHash(q);
    check("H1 the answer hash covers the question, needed_before, the answer, impact and via", [
      { ...q, question: q.question + "!" }, { ...q, needed_before: ["breakdown"] }, { ...q, answer: "Shown offline." }, { ...q, impact: ["plan"] }, { ...q, via: "decision" },
    ].every((v) => Q.answerHash(v as any) !== h));
    check("H2 the answerer is not in it (D-q1): who answered is provenance, not the decision", !("answered_by" in q) && Q.answerHash({ ...q, answered_by: "Someone else" } as any) === h);
    check("H3 normalisation: CRLF, trailing spaces and surrounding blank lines do not change it; NFC/NFD are one; case and punctuation do", Q.answerHash({ ...q, answer: "\nHidden offline; a toast instead.  \r\n" }) === h && Q.answerHash({ ...q, question: "Does the banner show while offline?".normalize("NFD") }) === h && Q.answerHash({ ...q, answer: "hidden offline; a toast instead." }) !== h && Q.answerHash({ ...q, answer: "Hidden offline, a toast instead." }) !== h);
    check("H4 needed_before and impact are sets (order and repeats do not matter)", Q.answerHash({ ...q, needed_before: ["design", "design"] }) === h && Q.answerHash({ ...q, impact: ["plan", "dd"] as any }) === Q.answerHash({ ...q, impact: ["dd", "plan"] as any }));
    const qh = Q.questionHash(q);
    check("H5 the question hash covers id, question, needed_before and mandatory — not the answer", Q.questionHash({ ...q, mandatory: true }) !== qh && Q.questionHash({ ...q, id: "Q4" }) !== qh && Q.questionHash({ ...q, answer: "x" } as any) === qh);
    check("H6 the token carries the full 64-hex digest", Q.tokenFor({ id: "Q3", answer_hash: h }) === `<!-- ono:q Q3 ${h} -->` && /sha256:[0-9a-f]{64}/.test(Q.tokenFor({ id: "Q3", answer_hash: h })));
  }

  /* ── S. Stages: the order and what each question blocks ── */
  {
    const B = (s: string, b: string) => Q.blocks(s, b);
    check("S1 a question blocks its stage and every later one, never an earlier one", B("design", "design") && B("design", "breakdown") && B("design", "qa-handoff") && !B("design", "analysis") && B("analysis", "design"));
    check("S2 task:<id> blocks only that task, then qa-handoff and release — no planning approval, no other task", B("task:T3", "task:T3") && !B("task:T3", "task:T4") && !B("task:T3", "breakdown") && !B("task:T3", "implementation") && B("task:T3", "qa-handoff"));
    check("S3 implementation blocks every task; release blocks only release", B("implementation", "task:T1") && B("implementation", "qa-handoff") && !B("release", "qa-handoff") && B("release", "release"));
    check("S4 stage names: the seven boundaries and task:<id>; nothing else", ["analysis", "design", "breakdown", "implementation", "qa-handoff", "release", "task:T3", "task:C2"].every(Q.validStage) && !["phase-2", "task:", "Task:T1", "design "].some(Q.validStage));
  }

  /* ── T. Transitions (Q3): allowed, refused, bound to the question shown ── */
  {
    const r = repo();
    add(r.root);
    add(r.root, { question: "Is SMS sign-in allowed by store policy?", group: "store-policy", source: "spec 5", mandatory: true });
    const h1 = hashOf(r.root, "Q1"), h2 = hashOf(r.root, "Q2");
    const snapshot = () => qtext(r.root);
    let before = snapshot();
    for (const [what, call] of [
      ["answer without --expect", () => Q.answerQuestion({ ...base(r.root), by: "Dana", id: "Q1", answer: "a", via: "stakeholder", impact: "none" })],
      ["answer with a stale --expect (QUESTION_CHANGED)", () => Q.answerQuestion({ ...base(r.root), by: "Dana", id: "Q1", answer: "a", via: "stakeholder", impact: "none", expect: h2 })],
      ["answer without --via", () => Q.answerQuestion({ ...base(r.root), by: "Dana", id: "Q1", answer: "a", impact: "none", expect: h1 })],
      ["answer without --impact", () => Q.answerQuestion({ ...base(r.root), by: "Dana", id: "Q1", answer: "a", via: "stakeholder", expect: h1 })],
      ["answer via verified without --evidence", () => Q.answerQuestion({ ...base(r.root), by: "Dana", id: "Q1", answer: "a", via: "verified", impact: "none", expect: h1 })],
      ["answer with impact none mixed with a kind", () => Q.answerQuestion({ ...base(r.root), by: "Dana", id: "Q1", answer: "a", via: "stakeholder", impact: "none,dd", expect: h1 })],
      ["answer without a plain identity", () => Q.answerQuestion({ ...base(r.root), by: "null", id: "Q1", answer: "a", via: "stakeholder", impact: "none", expect: h1 })],
      ["accept a mandatory question (QUESTION_NOT_ACCEPTABLE, D-q3a)", () => Q.acceptQuestion({ ...base(r.root), by: "Dana", id: "Q2", reason: "r", assumption: "a", expect: h2 })],
      ["accept without an assumption", () => Q.acceptQuestion({ ...base(r.root), by: "Dana", id: "Q1", reason: "r", expect: h1 })],
      ["accept with a scope outside the question's stages", () => Q.acceptQuestion({ ...base(r.root), by: "Dana", id: "Q1", reason: "r", assumption: "a", scope: "analysis", expect: h1 })],
      ["withdraw a blocking question without --blocking", () => Q.withdrawQuestion({ ...base(r.root), by: "Dana", id: "Q1", reason: "r", expect: h1 })],
      ["reopen an open question", () => Q.reopenQuestion({ ...base(r.root), by: "Dana", id: "Q1", reason: "r", expect: h1 })],
      ["clear-mandatory on a question that is not mandatory", () => Q.clearMandatory({ ...base(r.root), by: "Dana", id: "Q1", reason: "r", expect: h1 })],
      ["a decision on an unknown question", () => Q.answerQuestion({ ...base(r.root), by: "Dana", id: "Q9", answer: "a", via: "stakeholder", impact: "none", expect: h1 })],
    ] as Array<[string, () => any]>) {
      const x = call();
      check(`T1 refused, nothing written: ${what}`, x.ok === false && snapshot() === before, show(x));
    }
    const ans = Q.answerQuestion({ ...base(r.root), by: "Dana", id: "Q1", answer: "Hidden offline; a toast instead.", via: "stakeholder", impact: "dd", expect: h1 });
    check("T2 open → answered: provenance recorded, the token returned for the document it changes", ans.ok === true && ans.token === `<!-- ono:q Q1 ${ans.answer_hash} -->` && /- answered_by: Dana\n- via: stakeholder\n- impact: dd\n/.test(qtext(r.root)), show(ans));
    before = snapshot();
    check("T3 answered → answered is refused (a changed answer is reopen, then answer)", Q.answerQuestion({ ...base(r.root), by: "Dana", id: "Q1", answer: "b", via: "stakeholder", impact: "none", expect: h1 }).ok === false && snapshot() === before);
    check("T3 answered → withdrawn is refused (reopen first)", Q.withdrawQuestion({ ...base(r.root), by: "Dana", id: "Q1", reason: "r", expect: h1, blocking: true }).ok === false);
    const ro = Q.reopenQuestion({ ...base(r.root), by: "Dana", id: "Q1", reason: "the PM changed her mind", expect: h1 });
    check("T4 answered → open (reopen): the answer fields are cleared; the history keeps them", ro.ok === true && !/- answer: /.test(qtext(r.root).slice(qtext(r.root).indexOf("### Q1"), qtext(r.root).indexOf("### Q2"))) && /Dana: answer — via stakeholder; impact dd\n  - 2026-12-13 Dana: reopen — the PM changed her mind/.test(qtext(r.root)), show(ro));
    const acc = Q.acceptQuestion({ ...base(r.root), by: "Dana", id: "Q1", reason: "the default is safe", assumption: "the banner hides offline", expect: hashOf(r.root, "Q1") });
    check("T5 open → accepted (human): acceptor, date, reason, assumption, scope and the accepted question hash recorded", acc.ok === true && /- accepted_by: Dana\n- accepted_at: 2026-12-13\n- reason: the default is safe\n- assumption: the banner hides offline\n- scope: design\n- accepted_hash: sha256:/.test(qtext(r.root)), show(acc));
    const ans2 = Q.answerQuestion({ ...base(r.root), by: "Dana", id: "Q1", answer: "Hidden offline.", via: "decision", impact: "none", expect: hashOf(r.root, "Q1") });
    check("T6 accepted → answered (a real answer arrives): acceptance fields gone, kept in the history", ans2.ok === true && !/accepted_by/.test(qtext(r.root).slice(qtext(r.root).indexOf("### Q1"), qtext(r.root).indexOf("### Q2"))) && /Dana: accept — scope design/.test(qtext(r.root)));
    const cm = Q.clearMandatory({ ...base(r.root), by: "Dana", id: "Q2", reason: "store policy confirmed not to apply to this market", expect: h2 });
    check("T7 clear-mandatory (human, bound to the question shown incl. mandatory: true) → mandatory false; the question hash changes", cm.ok === true && cm.question_hash !== h2 && /### Q2[\s\S]*- mandatory: false/.test(qtext(r.root)), show(cm));
    check("T7 …a stale --expect for clear-mandatory is refused (QUESTION_CHANGED)", Q.clearMandatory({ ...base(r.root), by: "Dana", id: "Q2", reason: "r", expect: h2 }).code !== undefined);
    const wd = Q.withdrawQuestion({ ...base(r.root), by: "Dana", id: "Q2", reason: "not applicable", expect: hashOf(r.root, "Q2"), blocking: true });
    check("T8 open → withdrawn needs --blocking while it blocks a stage (the flag the Guardian prompt matches)", wd.ok === true && /- withdrawn_reason: not applicable/.test(qtext(r.root)), show(wd));
    const asked = Q.askedQuestion({ ...base(r.root), by: "Boris", id: "Q2", to: "Legal" });
    check("T9 asked is operational: the asked line and a history line, no status change, no --expect", asked.ok === true && /### Q2[\s\S]*- asked: 2026-12-13 to Legal\n- status: withdrawn/.test(qtext(r.root)), show(asked));
  }

  /* ── I. Integrity: hand edits are seen ── */
  {
    const r = repo();
    add(r.root);
    Q.answerQuestion({ ...base(r.root), by: "Dana", id: "Q1", answer: "Hidden offline; a toast instead.", via: "stakeholder", impact: "dd", expect: hashOf(r.root, "Q1") });
    const good = qtext(r.root);
    const tamper = (what: string, edit: (t: string) => string, code: string) => {
      setText(r.root, edit(good));
      const g = gate(r.root, "design", "dd");
      check(`I1 ${what} → ${code}`, !g.ok && codes(g).includes(code), show(g.reasons));
      setText(r.root, good);
    };
    tamper("status hand-edited (answered → open, history untouched)", (t) => t.replace("- status: answered", "- status: open").replace(/- answer: .*\n- answered_by: .*\n- via: .*\n- impact: .*\n- answer_hash: .*\n/, ""), "QUESTIONS_INVALID");
    tamper("answered_by hand-edited (provenance changed in place, D-q1)", (t) => t.replace("- answered_by: Dana", "- answered_by: TheCEO"), "QUESTIONS_INVALID");
    tamper("via hand-edited (stakeholder → decision)", (t) => t.replace("- via: stakeholder", "- via: decision"), "QUESTIONS_INVALID");
    tamper("a history line rewritten", (t) => t.replace("Dana: answer — via stakeholder", "Dana: answer — via decision"), "QUESTIONS_INVALID");
    tamper("a history line's detail reworded (only the chain sees it)", (t) => t.replace("Boris: add — needed before design", "Boris: add — needed before release"), "QUESTIONS_INVALID");
    tamper("a history line removed", (t) => t.replace(/  - 2026-12-13 Dana: answer[^\n]*\n/, ""), "QUESTIONS_INVALID");
    tamper("the answer edited in place", (t) => t.replace("Hidden offline; a toast instead.", "Shown offline."), "QUESTION_BINDING_STALE");
    tamper("mandatory hand-set to true", (t) => t.replace("- mandatory: false", "- mandatory: true"), "QUESTIONS_INVALID");
    tamper("an unknown field", (t) => t.replace("- source: spec 4.2", "- source: spec 4.2\n- priority: high"), "QUESTIONS_INVALID");
    tamper("a field twice", (t) => t.replace("- source: spec 4.2", "- source: spec 4.2\n- source: spec 9"), "QUESTIONS_INVALID");
    tamper("an unknown status", (t) => t.replace("- status: answered", "- status: maybe"), "QUESTIONS_INVALID");
    tamper("an ID at or above next_id", (t) => t.replace("next_id: 2", "next_id: 1"), "QUESTIONS_INVALID");
    tamper("the same ID twice", (t) => t + t.slice(t.indexOf("### Q1")), "QUESTIONS_INVALID");
    tamper("another feature in the frontmatter", (t) => t.replace("feature: login", "feature: other"), "QUESTIONS_INVALID");
    tamper("an unknown schema", (t) => t.replace("questions_schema: 1", "questions_schema: 2"), "QUESTIONS_INVALID");
    // An accepted question whose wording changed in place: the acceptance is stale, the question blocks again.
    const a = repo();
    add(a.root);
    Q.acceptQuestion({ ...base(a.root), by: "Dana", id: "Q1", reason: "r", assumption: "hidden", expect: hashOf(a.root, "Q1") });
    check("I2 setup: an accepted risk passes the design gate", gate(a.root, "design").ok);
    setText(a.root, qtext(a.root).replace("Does the banner show while offline?", "Does the banner show while online?"));
    const st = gate(a.root, "design");
    check("I2 the question changed after its acceptance → QUESTION_ACCEPTANCE_STALE, blocking again (D-q3b)", !st.ok && codes(st) === "QUESTION_ACCEPTANCE_STALE", show(st.reasons));
    setText(a.root, qtext(a.root).replace("- mandatory: false", "- mandatory: true"));
    check("I3 an accepted question hand-made mandatory → invalid (a mandatory question is never accepted)", codes(gate(a.root, "design")).includes("QUESTIONS_INVALID"));
  }

  /* ── U. File states (D-q2): none, missing, unmanaged, unfiled, notes ── */
  {
    const r = repo();
    add(r.root);
    git(r.root, "add", "-A");
    git(r.root, "commit", "-qm", "questions");
    unlinkSync(join(r.root, QP));
    const m = gate(r.root, "design");
    check("U1 a questions file tracked at HEAD but deleted → QUESTIONS_MISSING, at every boundary (deleting it never clears its questions)", !m.ok && codes(m) === "QUESTIONS_MISSING" && !gate(r.root, "analysis", "feature-analysis").ok, show(m));
    git(r.root, "checkout", "--", QP);
    const u = repo();
    put(u.root, QP, "# Open questions\n\n| # | Question | Owner |\n|---|---|---|\n| 1 | Offline banner? | Dana |\n");
    const us = gate(u.root, "design", "dd");
    check("U2 an unmanaged file (Boris's table) → QUESTIONS_UNMANAGED at an approval, with the import route", !us.ok && codes(us) === "QUESTIONS_UNMANAGED" && /import --propose/.test(us.reasons[0].message));
    const ug = gate(u.root, "design", null);
    check("U2 …and only a warning when the flow is about to generate a document (no sign-off there)", ug.ok && ug.warnings[0]?.code === "QUESTIONS_UNMANAGED");
    const f = repo();
    add(f.root);
    const good = qtext(f.root);
    const unfiled = (what: string, edit: (t: string) => string) => {
      setText(f.root, edit(good));
      const g = gate(f.root, "analysis", "feature-analysis");
      check(`U3 unfiled: ${what} → QUESTIONS_UNFILED at an approval (with its line)`, !g.ok && codes(g) === "QUESTIONS_UNFILED" && (g.reasons[0] as any).lines?.length === 1, show(g.reasons));
      check(`U3 unfiled: ${what} → only a warning before generating`, gate(f.root, "analysis", null).ok);
      setText(f.root, good);
    };
    unfiled("text appended at the end of the file (as the Guardian 0.9.2 closer does)", (t) => t + "\nBlocker: the vendor SDK version is unknown\n");
    unfiled("a ### heading that is not a Q<n> record", (t) => t + "\n### Vendor\n");
    unfiled("a ## section that is not Summary, Notes or Questions", (t) => t.replace("## Questions", "## Blockers\n\n## Questions"));
    unfiled("text above the first section", (t) => t.replace("<!-- ono:questions-summary", "Remember the SDK\n<!-- ono:questions-summary"));
    setText(f.root, good.replace("## Notes\n\n", "## Notes\n\nThe PM is away next week.\n\n```text\n## Questions\n### Q9 — fake\n```\n"));
    const notes = gate(f.root, "analysis", "feature-analysis");
    check("U4 text under ## Notes — even a fenced '## Questions' — is never a question and never blocks", notes.ok && (Q.listQuestions(f.root, FEATURE) as any).questions.length === 1, show(notes.reasons));
    setText(f.root, good);
    const note = Q.addNote({ ...base(f.root), by: "Boris", text: "PM back on Monday" });
    check("U5 note appends to ## Notes through the helper (the human-placed region)", note.ok === true && /## Notes\n\n[\s\S]*- 2026-12-13 Boris: PM back on Monday\n\n## Questions/.test(qtext(f.root)), show(note));
    check("U5 a note may not smuggle a heading or a fence", Q.addNote({ ...base(f.root), by: "Boris", text: "## Questions" }).ok === false);
  }

  /* ── G. Gates: blocking, acceptance scope, incorporation ── */
  {
    const r = repo();
    add(r.root);
    add(r.root, { question: "Which analytics events?", group: "product", needed_before: "breakdown", source: "spec 7" });
    add(r.root, { question: "Store screenshots?", group: "release-ops", needed_before: "release", source: "spec 9" });
    add(r.root, { question: "Is the login retry count 3?", group: "team", needed_before: "task:T2", source: "walkthrough" });
    const gA = gate(r.root, "analysis", "feature-analysis"), gD = gate(r.root, "design", "dd"), gB = gate(r.root, "breakdown", "feature-plan");
    check("G1 an open design question blocks design and breakdown, never analysis; release and task:T2 questions block no planning approval", gA.ok && !gD.ok && JSON.stringify(gD.blocking) === '["Q1"]' && JSON.stringify(gB.blocking) === '["Q1","Q2"]', show([gA.blocking, gD.blocking, gB.blocking]));
    Q.acceptQuestion({ ...base(r.root), by: "Dana", id: "Q2", reason: "events can follow", assumption: "the standard events", scope: "breakdown", expect: hashOf(r.root, "Q2") });
    Q.withdrawQuestion({ ...base(r.root), by: "Dana", id: "Q1", reason: "out of scope", expect: hashOf(r.root, "Q1"), blocking: true });
    const ok = gate(r.root, "breakdown", "feature-plan");
    check("G2 withdrawn and accepted questions pass; the accepted risk is listed for the approver with its assumption", ok.ok && ok.questions.length === 1 && ok.questions[0].id === "Q2" && ok.questions[0].assumption === "the standard events" && ok.questions[0].accepted_by === "Dana", show(ok));
    add(r.root, { question: "Retry limit for the code screen?", group: "team", needed_before: "design,task:T2", source: "walkthrough" });
    const q5 = (Q.listQuestions(r.root, FEATURE) as any).questions.find((q: any) => q.question.startsWith("Retry limit"));
    Q.acceptQuestion({ ...base(r.root), by: "Dana", id: q5.id, reason: "T2 can proceed on the default", assumption: "3 retries", scope: "task:T2", expect: q5.question_hash });
    const scoped = gate(r.root, "design", "dd");
    check("G2b an acceptance scoped to task:T2 does not cover design: the design gate still blocks on it", !scoped.ok && scoped.blocking.includes(q5.id) && codes(scoped) === "QUESTIONS_BLOCKING", show(scoped.reasons));
    Q.withdrawQuestion({ ...base(r.root), by: "Dana", id: q5.id, reason: "decided in the DD", expect: hashOf(r.root, q5.id), blocking: true });
    // Incorporation.
    const t = repo({ dd: "draft", only: ["fa", "dd"] });
    add(t.root);
    const ans = Q.answerQuestion({ ...base(t.root), by: "Dana", id: "Q1", answer: "Hidden offline; a toast instead.", via: "stakeholder", impact: "dd", expect: hashOf(t.root, "Q1") });
    const ddNo = readFileSync(join(t.root, DD));
    const ddYes = Buffer.from(ddNo.toString().replace("accepts six digits.", `accepts six digits.\n- Offline: the banner is hidden; a toast instead. ${ans.token}`));
    const n1 = gate(t.root, "design", "dd", { dd: ddNo });
    check("G3 an answer with impact dd, not in the Design → QUESTION_NOT_INCORPORATED, naming the token to add", !n1.ok && codes(n1) === "QUESTION_NOT_INCORPORATED" && (n1.reasons[0] as any).token === ans.token, show(n1.reasons));
    const y = gate(t.root, "design", "dd", { dd: ddYes });
    check("G4 with the token in the Design: passes; the approver sees the answer, its author, via and token present", y.ok && y.questions[0]?.token_state === "present" && y.questions[0].answer === "Hidden offline; a toast instead." && y.questions[0].answered_by === "Dana" && y.questions[0].via === "stakeholder", show(y));
    check("G5 the analysis approval does not need a Design token (impact dd is checked from design on)", gate(t.root, "analysis", "feature-analysis", { fa: readFileSync(join(t.root, FA)) }).ok);
    check("G5 …but the plan-set approval does: a Design without the token is refused there too", !gate(t.root, "breakdown", "feature-plan", { dd: ddNo }).ok && gate(t.root, "breakdown", "feature-plan", { dd: ddYes }).ok);
    const tail = ans.answer_hash.slice(0, 40) + (ans.answer_hash.slice(40).split("").map((c: string) => (c === "0" ? "1" : "0")).join(""));
    const near = gate(t.root, "design", "dd", { dd: Buffer.from(ddNo.toString() + `\n<!-- ono:q Q1 ${tail} -->\n`) });
    check("G5b a token equal to the answer hash only in its first characters is not the answer: stale and not incorporated (all 64 hex digits compared)", !near.ok && codes(near) === "QUESTION_BINDING_STALE,QUESTION_NOT_INCORPORATED", show(near.reasons));
    // Changing the answer makes the existing token stale; a downgrade to "no impact" cannot bypass it.
    Q.reopenQuestion({ ...base(t.root), by: "Dana", id: "Q1", reason: "PM changed it", expect: hashOf(t.root, "Q1") });
    const reopened = gate(t.root, "design", "dd", { dd: ddYes });
    check("G6 the question reopened: the token in the Design binds an answer that no longer exists → QUESTION_BINDING_STALE (and it blocks again)", !reopened.ok && codes(reopened) === "QUESTIONS_BLOCKING,QUESTION_BINDING_STALE", show(reopened.reasons));
    Q.answerQuestion({ ...base(t.root), by: "Dana", id: "Q1", answer: "Hidden offline; a toast instead.", via: "stakeholder", impact: "none", expect: hashOf(t.root, "Q1") });
    const down = gate(t.root, "design", "dd", { dd: ddYes });
    check("G7 the same answer re-recorded with impact none: the old token still mismatches (impact is in the hash) — the downgrade cannot bypass the binding", !down.ok && codes(down) === "QUESTION_BINDING_STALE", show(down.reasons));
    check("G8 a token for a question that does not exist, or a malformed token, is QUESTION_BINDING_STALE", !gate(t.root, "design", "dd", { dd: Buffer.from(`x <!-- ono:q Q99 sha256:${"a".repeat(64)} -->`) }).ok && codes(gate(t.root, "design", "dd", { dd: Buffer.from("x <!-- ono:q Q1 sha256:abc -->") })).includes("QUESTION_BINDING_STALE"));
    check("G9 the incorporation token is not checked when the flow is about to generate the Design (nothing to incorporate yet)", gate(t.root, "design", null, { dd: null }).ok);
  }

  /* ── A. The approval helper refuses — deterministically, under its lock ── */
  {
    const r = repo({ fa: "proposed", only: ["fa"] });
    add(r.root, { needed_before: "analysis", question: "Is the request for both apps?", group: "product", source: "PM" });
    const refused = approve(r.root, "feature-analysis", FA);
    check("A1 approving the analysis with an open analysis question → refused (QUESTIONS_BLOCKING), nothing written", refused.ok === false && refused.code === "QUESTIONS_BLOCKING" && verifyFeatureApproval(r.root, "feature-analysis", join(r.root, FA)).status === "draft" && refused.questions_gate?.blocking?.[0] === "Q1", show(refused));
    const req = approvalRequest(r.root, "feature-analysis", join(r.root, FA));
    check("A1 …the approval request reports the gate (questions_gate.ok false)", req !== null && req.questions_gate.ok === false && req.questions_gate.reasons[0].code === "QUESTIONS_BLOCKING");
    const st = featureStatus({ root: r.root, feature: FEATURE });
    check("A2 the flow stops at questions-blocking before asking for the approval — no approval question offered", st.stage === "questions-blocking" && st.approval_request === undefined && /Open questions stop the approval of the Feature Analysis \(analysis\)/.test(st.message) && st.next_command === null, show(st));
    Q.answerQuestion({ ...base(r.root), by: "Dana", id: "Q1", answer: "Both apps.", via: "stakeholder", impact: "fa", expect: hashOf(r.root, "Q1") });
    const notIn = approve(r.root, "feature-analysis", FA);
    check("A3 answered with impact fa but the analysis not updated → refused (QUESTION_NOT_INCORPORATED)", notIn.ok === false && notIn.code === "QUESTION_NOT_INCORPORATED", show(notIn));
    const token = (Q.listQuestions(r.root, FEATURE) as any).questions[0].token;
    put(r.root, FA, readText(r.root, FA).replace("Sign in with email and a one-time code.", `Sign in with email and a one-time code, in both apps. ${token}`));
    const req2 = approvalRequest(r.root, "feature-analysis", join(r.root, FA));
    check("A4 with the token in the analysis: the request lists Q1 (answer, author, token present) and its question names the answer", req2 !== null && req2.questions_gate.ok && req2.questions.length === 1 && req2.questions[0].token_state === "present" && req2.question.includes(' Do you approve it as it stands? The Feature Analysis incorporates the answer to one open question, marked in the document by its token: Q1 (answered by Dana, via stakeholder): "Both apps." Approving covers this document with that answer in it; it does not accept a risk, clear a mandatory question or decide any other question. To approve, reply: Approve, as <your name>.'), show(req2));
    const st2 = featureStatus({ root: r.root, feature: FEATURE });
    // 0.9.7 R2: with its question resolved the first-time draft no longer stops the flow — it is approved with the plan, as one decision.
    check("A4 …the flow goes on (R2: the draft analysis is approved with the plan; design-missing, deferred)", st2.stage === "design-missing" && st2.planning_approval === "deferred", show(st2.stage));
    const ok = approve(r.root, "feature-analysis", FA);
    check("A5 the analysis approves; the questions file is not part of its fingerprint", ok.ok === true && verifyFeatureApproval(r.root, "feature-analysis", join(r.root, FA)).status === "approved", show(ok));
    Q.addNote({ ...base(r.root), by: "Boris", text: "operational" });
    add(r.root, { question: "Release notes wording?", group: "release-ops", needed_before: "release", source: "PM" });
    check("A6 operational edits and a release question change nothing approved (no cascade)", verifyFeatureApproval(r.root, "feature-analysis", join(r.root, FA)).status === "approved");
    // The flow before generating the Design.
    add(r.root, { question: "Which Figma frame is final?", group: "design", needed_before: "design", source: "designer" });
    const gen = featureStatus({ root: r.root, feature: FEATURE });
    check("A7 an open design question stops the flow before /dev-design-start (questions-blocking, no next command)", gen.stage === "questions-blocking" && gen.next_command === null && /writing the Detailed Design/.test(gen.message), show(gen));
    const qn = (Q.listQuestions(r.root, FEATURE) as any).questions.find((q: any) => q.question.startsWith("Which Figma"));
    Q.acceptQuestion({ ...base(r.root), by: "Dana", id: qn.id, reason: "the current frame is close enough", assumption: "frame 42:7", expect: qn.question_hash });
    check("A8 the risk accepted by a person: the flow continues to design-missing", featureStatus({ root: r.root, feature: FEATURE }).stage === "design-missing");
    const p = repo({ only: ["fa", "dd"] });
    check("A8b setup: analysis and Design approved, no breakdown yet → breakdown-missing", featureStatus({ root: p.root, feature: FEATURE }).stage === "breakdown-missing");
    add(p.root, { question: "Split the work by screen or by layer?", group: "team", needed_before: "breakdown", source: "lead" });
    const pb = featureStatus({ root: p.root, feature: FEATURE });
    check("A8b an open breakdown question stops the flow before /dev-feature-start", pb.stage === "questions-blocking" && pb.next_command === null && /breaking the Design into tasks/.test(pb.message), show(pb));
    // A legacy feature, with no questions file, is unchanged.
    const l = repo({ fa: "proposed", only: ["fa"] });
    const lr = approvalRequest(l.root, "feature-analysis", join(l.root, FA));
    check("A9 no questions file: the request has no questions and an ok gate; its question is the B2 wording, unchanged", lr !== null && lr.questions.length === 0 && lr.questions_gate.ok && lr.questions_gate.file === "none" && !/open questions/.test(lr.question) && featureStatus({ root: l.root, feature: FEATURE }).stage === "design-missing");
    // Unmanaged and unfiled content block the approval.
    put(l.root, QP, "Blocker: vendor SDK version unknown\n");
    check("A10 an unmanaged file → the approval is refused (QUESTIONS_UNMANAGED) and the flow says import first", approve(l.root, "feature-analysis", FA).code === "QUESTIONS_UNMANAGED" && /import --propose/.test(featureStatus({ root: l.root, feature: FEATURE }).message));
  }

  /* ── P. The approval question's wording (owner-approved principle, 13 Dec): exact ──
   * It names the answers incorporated into the documents being approved; approving never accepts a
   * risk, clears a mandatory question or decides another question; the stated answer stays last. */
  {
    const OTHERS = 'Any other reply — including "yes", "ok" or "continue" — leaves it unapproved.';
    const ddReq = (root: string) => approvalRequest(root, "dd", join(root, DD))!;
    const withTokens = (root: string, ...ids: string[]) => put(root, DD, readText(root, DD).replace("accepts six digits.", `accepts six digits.\n${ids.map((id) => `- Decision (${id}). ${(Q.listQuestions(root, FEATURE) as any).questions.find((q: any) => q.id === id).token}`).join("\n")}`));
    const none = repo({ dd: "draft", only: ["fa", "dd"] });
    check("P1 no questions: the B2 wording, exactly", ddReq(none.root).question === `The Detailed Design for "login" is ready for your review: docs/login/login-DD.md. Do you approve it as it stands? To approve, reply: Approve, as <your name>. ${OTHERS}`, ddReq(none.root).question);
    const one = repo({ dd: "draft", only: ["fa", "dd"] });
    add(one.root);
    Q.answerQuestion({ ...base(one.root), by: "Dana", id: "Q1", answer: "Hidden offline; a toast instead.", via: "stakeholder", impact: "dd", expect: hashOf(one.root, "Q1") });
    withTokens(one.root, "Q1");
    const r1 = ddReq(one.root);
    check("P2 one incorporated answer: exactly", r1.question === `The Detailed Design for "login" is ready for your review: docs/login/login-DD.md. Do you approve it as it stands? The Detailed Design incorporates the answer to one open question, marked in the document by its token: Q1 (answered by Dana, via stakeholder): "Hidden offline; a toast instead." Approving covers this document with that answer in it; it does not accept a risk, clear a mandatory question or decide any other question. To approve, reply: Approve, as <your name>. ${OTHERS}`, r1.question);
    check("P2 …the reply contract is unchanged: the same answer, the same command", r1.answer === "Approve, as <your name>" && /approve ".*login-DD\.md" --kind dd --by "<your name>" --fingerprint sha256:[0-9a-f]{64}$/.test(r1.command ?? ""));
    const many = repo({ dd: "draft", only: ["fa", "dd"] });
    add(many.root);
    add(many.root, { question: "Is SMS sign-in allowed by the store policy?", group: "store-policy", mandatory: true });
    add(many.root, { question: "Which Figma frame is final?", group: "design" });
    Q.answerQuestion({ ...base(many.root), by: "Dana", id: "Q1", answer: "Hidden offline; a toast instead.", via: "stakeholder", impact: "dd", expect: hashOf(many.root, "Q1") });
    Q.answerQuestion({ ...base(many.root), by: "Legal", id: "Q2", answer: "Allowed with explicit consent.", via: "decision", impact: "dd", expect: hashOf(many.root, "Q2") });
    Q.acceptQuestion({ ...base(many.root), by: "Dana", id: "Q3", reason: "close enough", assumption: "frame 42:7 is final", expect: hashOf(many.root, "Q3") });
    withTokens(many.root, "Q1", "Q2");
    const r3 = ddReq(many.root);
    check("P3 several incorporated answers, and an accepted risk stated as its own decision: exactly", r3.question === `The Detailed Design for "login" is ready for your review: docs/login/login-DD.md. Do you approve it as it stands? The Detailed Design incorporates the answers to two open questions, each marked in the document by its token: Q1 (answered by Dana, via stakeholder): "Hidden offline; a toast instead."; Q2 (answered by Legal, via decision): "Allowed with explicit consent." Approving covers this document with those answers in it; it does not accept a risk, clear a mandatory question or decide any other question. Separately, Q3 was not answered: Dana accepted its risk as a decision of its own, proceeding on "frame 42:7 is final". Approving does not change that decision. To approve, reply: Approve, as <your name>. ${OTHERS}`, r3.question);
    const leg = repo({ legacy: true, only: ["fa"] });
    const LEG = `The Feature Analysis for "login" (docs/login/login-feature-analysis.md) is marked approved, but that approval was given before content-bound approval (0.9.6) and records no content, so it is not treated as approved. Review it and reconfirm it as it stands?`;
    const LEG_END = `To reconfirm, reply: Reconfirm, as <your name>. Any other reply — including "yes", "ok" or "continue" — leaves it unconfirmed. Content and task progress are kept as they are.`;
    check("P4 legacy reconfirmation, no questions: the B2 wording, exactly", approvalRequest(leg.root, "feature-analysis", join(leg.root, FA))!.question === `${LEG} ${LEG_END}`);
    add(leg.root, { question: "Both apps or only the consumer app?", needed_before: "analysis" });
    Q.answerQuestion({ ...base(leg.root), by: "Dana", id: "Q1", answer: "Both apps.", via: "stakeholder", impact: "fa", expect: hashOf(leg.root, "Q1") });
    put(leg.root, FA, readText(leg.root, FA).replace("Sign in with email and a one-time code.", `Sign in with email and a one-time code, in both apps. ${(Q.listQuestions(leg.root, FEATURE) as any).questions[0].token}`));
    const r4 = approvalRequest(leg.root, "feature-analysis", join(leg.root, FA))!;
    check("P5 legacy reconfirmation with one incorporated answer: exactly, and it says Reconfirming", r4.mode === "reconfirm" && r4.answer === "Reconfirm, as <your name>" && r4.question === `${LEG} The Feature Analysis incorporates the answer to one open question, marked in the document by its token: Q1 (answered by Dana, via stakeholder): "Both apps." Reconfirming covers this document with that answer in it; it does not accept a risk, clear a mandatory question or decide any other question. ${LEG_END}`, r4.question);
    // An answer not incorporated: the request says so (the flow does not offer it; the helper refuses it).
    const notIn = repo({ dd: "draft", only: ["fa", "dd"] });
    add(notIn.root);
    Q.answerQuestion({ ...base(notIn.root), by: "Dana", id: "Q1", answer: "Hidden.", via: "stakeholder", impact: "dd", expect: hashOf(notIn.root, "Q1") });
    const r6 = ddReq(notIn.root);
    check("P6 an answer not yet in the document is never described as incorporated", r6.questions_gate.ok === false && !/incorporates/.test(r6.question) && r6.question.includes("does not yet carry the current answer to Q1 (its token is missing), so it cannot be approved until it does.") && r6.question.endsWith(OTHERS), r6.question);
    check("P7 the wording never says the approval accepts answers or risks", ![r1, r3, r4, r6].some((x) => /accepts as written|your approval accepts|approving accepts/i.test(x.question)));
  }

  /* ── K. Command guidance (B2q completion): one shared procedure, three pointers, no restated rules ── */
  {
    const handoff = read("docs/command-handoff.md");
    const sec = handoff.split("## Feature open questions")[1] ?? "";
    check("K1 command-handoff defines the question procedure once and defers the rules to the helper contract", sec.length > 1500 && handoff.split("## Feature open questions").length === 2 && sec.includes("`docs/feature-questions-contract.md`") && /the helper enforces them/.test(sec));
    check("K2 …recording: --needed-before by the earliest stage; --mandatory only on the developer's word", /`--needed-before`: the earliest stage/.test(sec) && /`--mandatory` only when the developer says/.test(sec));
    check("K3 …provenance: --by is the named person who answered, never inferred, never Claude", /`--by` is the person who gave the answer, as the developer names them in the chat — never inferred, never Claude/.test(sec));
    check("K4 …binding: the token goes into the document exactly as returned; never composed or edited", /put the token next to it exactly as returned\. Never compose, copy forward or edit a token/.test(sec));
    check("K5 …person-only decisions: accept, blocking withdraw, reopen, clear-mandatory run only on explicit instruction with --expect; never propose accepting a mandatory question", /run it only on their explicit instruction, with `--expect`/.test(sec) && /Never propose accepting a mandatory question/.test(sec) && /An accepted risk satisfies only that question's gate, never an approval/.test(sec));
    check("K6 …import: propose, the developer confirms, apply with --plan and --expect", /`import --propose`/.test(sec) && /apply only the list the developer confirms: `import --plan <file\.json> --by <developer> --expect <file_sha256>`/.test(sec));
    check("K7 …questions-blocking: message verbatim, no next step; never a hand edit, never \"yes\" as an answer", /report `message` verbatim/.test(sec) && /Never edit the questions file by hand/.test(sec) && /never treat a reply such as "yes" as an answer/.test(sec));
    const cmds: Array<[string, RegExp]> = [["analyze-feature", /6a\. \*\*Record open questions as they come up\.\*\*/], ["dev-design-start", /2c\. \*\*Read the answers for the Design\.\*\* .*with `impact` `dd`/], ["dev-feature-start", /3a\. \*\*Read the answers for planning and the breakdown\.\*\* .*with `impact` `plan`/]];
    for (const [c, step] of cmds) {
      const t = read(`commands/${c}.md`);
      check(`K8 /${c}: its question step points to the shared procedure`, step.test(t) && t.includes("§ Feature open questions"));
      check(`K9 /${c}: questions-blocking is handled — message verbatim, no next step`, /- `questions-blocking` → open questions stop the flow — `docs\/command-handoff\.md` § Feature open questions \(step 6\): report `message` verbatim and offer no next step/.test(t));
      check(`K10 /${c}: restates none of the helper's rules (no refusal codes, hashes or transitions of its own)`, !/QUESTION_NOT_ACCEPTABLE|QUESTION_ACCEPTANCE_STALE|answer_hash|history_head|clear-mandatory|withdraw --blocking/.test(t));
    }
    check("K11 /dev-design-start and /dev-feature-start stop before writing on questions-blocking", /If the stage is `questions-blocking`.*do not write the DD/.test(read("commands/dev-design-start.md")) && /If the stage is `questions-blocking`.*do not write the breakdown/.test(read("commands/dev-feature-start.md")));
    // 2026-12-14, 0.9.6 B3a (owner-authorised): /implement-task now carries its question guidance (§5's gate, §7c);
    // 2026-12-16, 0.9.6 B4b (owner-authorised): /create-dev-qa-notes now carries its question guidance (readiness through
    // feature-qa-handoff.ts check; accepted risks listed for QA) and restates no helper rule. The Guardian (B6) is still deferred.
    const qn = read("commands/create-dev-qa-notes.md");
    check("K12 B4b: /create-dev-qa-notes checks the questions through the handoff readiness check and lists accepted risks; restates no helper rule", /the open questions needed by the QA handoff/.test(qn) && /accepted question risk/.test(qn) && !/QUESTION_NOT_ACCEPTABLE|QUESTION_ACCEPTANCE_STALE|answer_hash|history_head|clear-mandatory|withdraw --blocking/.test(qn));
    const it = read("commands/implement-task.md");
    check("K13 B3a: /implement-task checks the task gate (feature-task-gate.ts check) and records a blocker found mid-task through the helper (§7c), stopping only affected work", it.includes('scripts/feature-task-gate.ts" check') && /## 7c\. A new blocker found during implementation/.test(it) && /--needed-before task:<task-id>/.test(it) && /when it is unclear which tasks do/.test(it) && /Never accept a risk, clear `mandatory` or answer on their behalf/.test(it));
  }

  /* ── W. Writes: the lock, compare-before-write, CRLF ── */
  {
    const r = repo();
    add(r.root);
    const nested = withFeatureLock(r.root, FEATURE, "test holder", () => add(r.root, { question: "Second?" }));
    check("W1 a write while this process holds the feature lock → LOCK_NESTED (one lock, never nested), nothing written", (nested as any).ok === false && (nested as any).code === "LOCK_NESTED" && !/Second\?/.test(qtext(r.root)), show(nested));
    const holder = spawnSync(process.execPath, ["--no-warnings", "-e", `
      const L = await import(${JSON.stringify(pathToFileURL(join(HERE, "lifecycle-lock.ts")).href)});
      const { spawnSync } = await import("child_process");
      const out = L.withFeatureLock(${JSON.stringify(r.root)}, "login", "other session", () => {
        return spawnSync(process.execPath, ["--no-warnings", ${JSON.stringify(join(HERE, "feature-questions.ts"))}, "add", "--feature", "login", "--root", ${JSON.stringify(r.root)}, "--by", "Lee", "--question", "Third?", "--group", "team", "--needed-before", "design", "--source", "x"], { encoding: "utf-8" }).stdout;
      });
      console.log(JSON.stringify(JSON.parse(out)));
    `], { encoding: "utf-8", input: "" });
    const busy = (() => { try { return JSON.parse(holder.stdout.trim().split("\n").pop() ?? "{}"); } catch { return { raw: holder.stdout + holder.stderr }; } })();
    check("W2 another session holding the feature lock → the write is refused (LOCK_BUSY), nothing written", busy.ok === false && busy.code === "LOCK_BUSY" && !/Third\?/.test(qtext(r.root)), show(busy));
    // CRLF: a checkout with CRLF line endings stays CRLF and verifies identically.
    setText(r.root, qtext(r.root).replace(/\n/g, "\r\n"));
    check("W3 a CRLF questions file parses as the same questions (status, hashes)", gate(r.root, "design").blocking[0] === "Q1" && hashOf(r.root, "Q1") !== undefined);
    const w = add(r.root, { question: "On CRLF?" });
    check("W3 …and a write keeps it CRLF", w.ok === true && qtext(r.root).includes("\r\n") && !/[^\r]\n/.test(qtext(r.root)), show(w));
  }

  /* ── W4. Compare-before-write: a concurrent external change is never overwritten ──
   * The seam (beforeWrite, library-only) runs under the lock after the file was read and the new bytes
   * rendered, immediately before writeAtomic compares and replaces — the window a change by a process
   * that does not take the lock (an editor, a Guardian 0.9.2 closer, a sync tool) can land in. */
  {
    const r = repo();
    add(r.root);
    const abs = join(r.root, QP);
    const tmpLeft = () => readdirSync(dirname(abs)).filter((x) => x.endsWith(".tmp"));
    // A decision while someone else's valid edit lands: their answer, written by another process.
    const theirs = readFileSync(abs, "utf-8").replace("## Notes\n", "## Notes\nedited elsewhere\n");
    const ans = Q.answerQuestion({ ...base(r.root), by: "Dana", id: "Q1", answer: "Hidden.", via: "stakeholder", impact: "none", expect: hashOf(r.root, "Q1"), beforeWrite: (p: string) => writeFileSync(p, theirs) });
    check("W4a answer while the file changes underneath → CONTENT_CHANGED; the other change is kept byte for byte; no answer written", ans.ok === false && ans.code === "CONTENT_CHANGED" && qtext(r.root) === theirs && !/status: answered/.test(qtext(r.root)) && tmpLeft().length === 0, show(ans));
    const before = qtext(r.root);
    const ad = add(r.root, { question: "Second?", beforeWrite: (p: string) => writeFileSync(p, before + "\nappended by a closer\n") });
    check("W4b add while text is appended → CONTENT_CHANGED; the appended text is kept; Q2 not written", ad.ok === false && ad.code === "CONTENT_CHANGED" && qtext(r.root) === before + "\nappended by a closer\n" && !/Second\?/.test(qtext(r.root)), show(ad));
    setText(r.root, before);
    const gone = Q.addNote({ ...base(r.root), by: "Boris", text: "n", beforeWrite: (p: string) => unlinkSync(p) });
    check("W4c note while the file is deleted → CONTENT_CHANGED; the deletion stands (nothing recreated)", gone.ok === false && gone.code === "CONTENT_CHANGED" && !existsSync(abs), show(gone));
    // Creation: the file did not exist when read, and another process creates it.
    const created = add(r.root, { question: "First on a new file?", beforeWrite: (p: string) => writeFileSync(p, "Someone else's notes\n") });
    check("W4d add creating the file while another process creates it → CONTENT_CHANGED; theirs is kept", created.ok === false && created.code === "CONTENT_CHANGED" && qtext(r.root) === "Someone else's notes\n", show(created));
    // Import: the proposal was made for the file read; a change at write time is still caught.
    const prop = Q.importProposal(r.root, FEATURE) as any;
    const imp = Q.applyImport({ ...base(r.root), by: "Dana", plan: [{ item: 1, as: "note" }], expect: prop.file_sha256, beforeWrite: (p: string) => writeFileSync(p, "Someone else's notes\nand more\n") });
    check("W4e import while the file changes → CONTENT_CHANGED; the other change is kept", imp.ok === false && imp.code === "CONTENT_CHANGED" && qtext(r.root) === "Someone else's notes\nand more\n", show(imp));
    // Control: the seam itself changes nothing — with no external change the same write succeeds.
    unlinkSync(abs);
    const ok = add(r.root, { question: "Control?", beforeWrite: () => {} });
    check("W4f control: the same write with no external change succeeds (the refusals above are the compare, not the seam)", ok.ok === true && /Control\?/.test(qtext(r.root)) && tmpLeft().length === 0, show(ok));
    const cli = read("scripts/feature-questions.ts").split("export function questionsCli")[1].split("const invokedDirectly")[0];
    check("W4g the CLI never sets the seam: no command line reaches beforeWrite", cli.length > 500 && !/beforeWrite/.test(cli));
  }

  /* ── M. Import (D-q2): unmanaged and unfiled content, classified by a person, nothing lost ── */
  {
    const r = repo();
    const original = "# Open questions\n\n| # | Question |\n|---|---|\n| 1 | Offline banner? |\n| 2 | Which events? |\n";
    put(r.root, QP, original);
    const prop = Q.importProposal(r.root, FEATURE);
    check("M1 import --propose lists every non-empty line of the unmanaged file, with the file's sha256", prop.ok === true && prop.file === "unmanaged" && prop.items.length === 5 && /^sha256:[0-9a-f]{64}$/.test(prop.file_sha256), show(prop));
    const plan = prop.items.map((it: any) => it.text.includes("Offline") ? { item: it.item, as: "question", question: "Does the banner show while offline?", group: "product", needed_before: ["design"] } : it.text.includes("events") ? { item: it.item, as: "question", question: "Which analytics events?", group: "product", needed_before: "breakdown", mandatory: true } : { item: it.item, as: "note" });
    check("M2 a plan that leaves an item unclassified is refused (nothing silently dropped)", Q.applyImport({ ...base(r.root), by: "Dana", plan: plan.slice(1), expect: prop.file_sha256 }).code === "PLAN_INCOMPLETE" && qtext(r.root) === original);
    check("M2 a stale --expect is refused (FILE_CHANGED)", Q.applyImport({ ...base(r.root), by: "Dana", plan, expect: `sha256:${"0".repeat(64)}` }).code === "FILE_CHANGED" && qtext(r.root) === original);
    const done = Q.applyImport({ ...base(r.root), by: "Dana", plan, expect: prop.file_sha256 });
    const t = qtext(r.root);
    check("M3 applied: Q1 and Q2 (mandatory) created, the original text kept verbatim under ## Notes", done.ok === true && JSON.stringify(done.created) === '["Q1","Q2"]' && t.includes(original.trimEnd()) && /### Q2 — Which analytics events\?[\s\S]*- mandatory: true/.test(t) && gate(r.root, "analysis", "feature-analysis").ok, show(done));
    setText(r.root, t + "Blocker: the SDK version\n");
    const p2 = Q.importProposal(r.root, FEATURE);
    const d2 = Q.applyImport({ ...base(r.root), by: "Dana", plan: [{ item: 1, as: "question", question: "Which SDK version?", group: "vendor", needed_before: "implementation" }], expect: p2.file_sha256 });
    check("M4 an unfiled item in a managed file is classified the same way: moved to Notes, Q3 created, nothing unfiled left", p2.items.length === 1 && d2.ok === true && JSON.stringify(d2.created) === '["Q3"]' && gate(r.root, "analysis", "feature-analysis").ok && qtext(r.root).includes("Blocker: the SDK version"), show(d2));
  }

  /* ── C. CLI and boundaries ── */
  {
    const r = repo();
    const run = (args: string[]) => {
      const p = spawnSync(process.execPath, ["--no-warnings", join(HERE, "feature-questions.ts"), ...args, "--root", r.root], { encoding: "utf-8" });
      let json: any = null;
      try { json = JSON.parse(p.stdout); } catch { /* */ }
      return { code: p.status, json, raw: p.stdout + p.stderr };
    };
    const a = run(["add", "--feature", FEATURE, "--by", "Boris", "--question", "Offline banner?", "--group", "product", "--needed-before", "design", "--source", "spec", "--date", D]);
    check("C1 CLI add prints one JSON object, exit 0", a.code === 0 && a.json?.ok === true && a.json.id === "Q1", a.raw);
    const g = run(["gate", "--feature", FEATURE, "--stage", "design", "--approving", "dd"]);
    check("C2 CLI gate reports the blocker", g.code === 0 && g.json?.ok === false && g.json.blocking[0] === "Q1", g.raw);
    check("C3 CLI an unknown command is refused, exit 0", run(["frobnicate", "--feature", FEATURE]).json?.code === "UNKNOWN_COMMAND");
    // 2026-12-14, 0.9.6 B3a (owner-authorised): a task boundary is answered by feature-task-gate.ts check (planning and
    // questions together); gate --stage implementation|task:<id> points there. QA-handoff and readiness: still B4b.
    check("C4 CLI a task boundary points to feature-task-gate.ts check; QA-handoff and readiness are not claimed", run(["gate", "--feature", FEATURE, "--stage", "implementation"]).json?.code === "STAGE_TASK" && run(["gate", "--feature", FEATURE, "--stage", "qa-handoff"]).json?.code === "STAGE_UNKNOWN");
    const src = readFileSync(join(HERE, "feature-questions.ts"), "utf-8");
    check("C5 boundary: the helper imports no bug module and never writes a planning document", !/from "\.\/(bug-|work-approval|analyze-bug)/.test(src) && !/writeAtomic\([^)]*(FA|DD|TB|dd|fa)\b/.test(src));
    check("C6 boundary: the code-edit hook is unchanged — no question parsing on Write or Edit (D-q4)", !readFileSync(join(REPO_ROOT, "scripts/edit-approval.ts"), "utf-8").includes("feature-questions") && !readFileSync(join(REPO_ROOT, "hooks/require-approval-before-code.sh"), "utf-8").includes("questions"));
    check("C7 the suite is registered", readFileSync(join(HERE, "check.ts"), "utf-8").includes('"feature-questions"'));
  }
  /* ── R3-F1 (0.9.7, owner-approved 2026-12-19): several answers under one decision ── */
  {
    const r = repo();
    add(r.root); add(r.root, { question: "Which SDK version?", group: "vendor" }); add(r.root, { question: "Debug key separate?", group: "vendor" });
    const sha = (t: string) => "sha256:" + createHash("sha256").update(t).digest("hex");
    const file = join(TMP, "answers.json");
    const write = (items: unknown) => { const t = JSON.stringify(items); writeFileSync(file, t); return sha(t); };
    const run = (args: string[]) => JSON.parse(spawnSync(process.execPath, ["--no-warnings", join(HERE, "feature-questions.ts"), "answer", "--feature", FEATURE, "--root", r.root, "--by", "Dana", "--via", "decision", "--date", D, ...args], { encoding: "utf-8" }).stdout);
    const h = (id: string) => hashOf(r.root, id);
    const before = qtext(r.root);
    const good = [{ id: "Q1", expect: h("Q1"), answer: "Yes, offline too", impact: "none" }, { id: "Q2", expect: h("Q2"), answer: "Pin 4.2.0", impact: "dd" }];
    let fp = write(good);
    check("F1-1 the batch needs --expect of the answers file", run(["--items", file]).code === "EXPECT_REQUIRED" && qtext(r.root) === before);
    check("F1-2 a file changed after it was shown is refused (ITEMS_CHANGED)", run(["--items", file, "--expect", sha("x")]).code === "ITEMS_CHANGED" && qtext(r.root) === before);
    const stale = [good[0], { ...good[1], expect: h("Q3") }];
    fp = write(stale);
    const st = run(["--items", file, "--expect", fp]);
    check("F1-3 one stale question hash refuses the whole batch and names the item; nothing written", st.code === "QUESTION_CHANGED" && st.item === "Q2" && qtext(r.root) === before, show(st));
    fp = write([good[0], good[0]]);
    check("F1-4 a question twice is refused", run(["--items", file, "--expect", fp]).code === "ITEMS_INVALID");
    fp = write([{ ...good[0], via: "stakeholder" }]);
    check("F1-5 an unknown field (a per-item via) is refused", run(["--items", file, "--expect", fp]).code === "ITEMS_INVALID");
    fp = write([{ id: "Q9", expect: h("Q1"), answer: "a", impact: "none" }]);
    check("F1-6 an unknown question refuses the batch", run(["--items", file, "--expect", fp]).code === "QUESTION_UNKNOWN" && qtext(r.root) === before);
    fp = write(good);
    check("F1-7 --items with --id is refused", run(["--items", file, "--expect", fp, "--id", "Q1"]).code === "ARGUMENT_INVALID");
    const ok = run(["--items", file, "--expect", fp]);
    const list = (Q.listQuestions(r.root, FEATURE) as any).questions;
    const q1 = list.find((q: any) => q.id === "Q1"), q2 = list.find((q: any) => q.id === "Q2"), q3 = list.find((q: any) => q.id === "Q3");
    check("F1-8 one call answers each item, each bound to its own question; the others untouched", ok.ok === true && ok.outcome === "QUESTIONS_ANSWERED" && ok.answered.length === 2 && q1.status === "answered" && q1.answer === "Yes, offline too" && q1.answered_by === "Dana" && q1.via === "decision" && q2.status === "answered" && q3.status === "open", show(ok));
    check("F1-9 a changing answer returns its own token, exactly as the single answer does", ok.answered[1].token === q2.token && !("token" in ok.answered[0]));
    check("F1-10 the history names the batch it came from (audit)", qtext(r.root).includes(`batch ${fp.slice(0, 19)}`));
    check("F1-11 a replay is refused: the questions are no longer open", run(["--items", file, "--expect", fp]).code === "TRANSITION_REFUSED");
    fp = write(Array.from({ length: Q.BATCH_MAX + 1 }, (_, i) => ({ id: `Q${i + 1}`, expect: "x", answer: "a", impact: "none" })));
    check("F1-12 more than BATCH_MAX items is refused", run(["--items", file, "--expect", fp]).code === "ITEMS_INVALID");
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nall feature-questions checks passed" : `\n${failures} feature-questions check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
