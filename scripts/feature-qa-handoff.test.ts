/**
 * feature-qa-handoff.test.ts
 *
 * Pins the feature QA handoff approval (0.9.6, DEV-16 B4b; docs/feature-approval-contract.md
 * § Feature QA handoff): ready-for-qa only through one approval, after an approved chain, a fresh
 * review without Blocking findings, every task complete, one acknowledgement per Major finding, the
 * questions gate at qa-handoff and the QA contract sections — bound to the handoff, the plan set and
 * the evidence, so any change makes it stale. Also the DEV-41 readiness blocker (QUESTIONS_BLOCKING).
 *
 *   node --no-warnings scripts/feature-qa-handoff.test.ts
 */

import { readFileSync, writeFileSync, mkdirSync, rmSync } from "fs";
import { spawnSync } from "child_process";
import { join, dirname } from "path";
import { pathToFileURL } from "url";
import * as H from "./feature-qa-handoff.ts";
import * as A from "./feature-approval.ts";
import * as FR from "./feature-review.ts";
import * as Q from "./feature-questions.ts";
import * as RG from "./feature-release-gate.ts";
import { readinessCheck } from "./pr-readiness.ts";
import { withFeatureLock } from "./lifecycle-lock.ts";
import { approveWritten } from "./feature-fixture.ts";
import { FEATURE, FIGMA, CODE1, CODE2, PLAN, TB, DD, featureRepo, implement, git, put, reviewInput, tmpRoot, figmaEvidence, readText, type FeatureRepo } from "./feature-fixture.ts";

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
const show = (x: any) => JSON.stringify([x?.outcome ?? x?.status, x?.code, x?.error ?? x?.reason, x?.reasons ?? x?.blockers]).slice(0, 900);
const TMP = tmpRoot("feature-qa-handoff-");
const HANDOFF = `docs/qa/${FEATURE}-qa-handoff.md`;
const MAJOR = { severity: "major", platform: "react", path: CODE1, line: 3, rule: "FEATURE-CHECK-ACCEPTANCE", description: "six digits not enforced", remediation: "validate length" };
const BLOCKING = { severity: "blocking", platform: "react", path: CODE2, line: 1, rule: "FEATURE-CHECK-ACCEPTANCE", description: "the session is never stored", remediation: "persist it" };

let k = 0;
function record(root: string, findings: unknown[] = []) {
  const c = FR.featureReviewContext({ root, feature: FEATURE });
  const p = join(TMP, `review-${++k}.json`);
  writeFileSync(p, JSON.stringify(reviewInput(c.binding, { findings, checks: findings.length ? { "acceptance-criteria": "concern" } : {} })));
  const w = FR.writeFeatureReview({ root, feature: FEATURE, review: p, designEvidence: figmaEvidence(TMP) });
  if (!w.ok) throw new Error(`fixture: review not recorded: ${JSON.stringify(w)}`);
  return w;
}

export function handoffText(o: { status?: string; platform?: string; device_type?: string; date?: string; omit?: string; extra?: string; fm?: string } = {}): string {
  const sections = H.QA_SECTIONS.filter((s) => s !== o.omit).map((s) => `## ${s}\n\n${s === "How to Test" ? "1. Open the app.\n2. Enter the six-digit code." : "None"}\n`);
  return `---\nfeature: ${FEATURE}\nplatform: ${o.platform ?? "react"}\ndevice_type: ${o.device_type ?? "mobile"}\ndd_link: ${DD}\ntask_breakdown_link: ${TB}\nstatus: ${o.status ?? "draft"}\ngenerated_by: create-dev-qa-notes\ndate: ${o.date ?? "2026-12-16"}\n${o.fm ?? ""}---\n\n# QA Handoff\n\n${sections.join("\n")}${o.extra ?? ""}`;
}

/** A feature implemented and reviewed, with a draft handoff written. */
function ready(name: string, o: { findings?: unknown[]; tasks?: Array<"T1" | "T2">; handoff?: Parameters<typeof handoffText>[0] | null } = {}): FeatureRepo & { abs: string } {
  const r = featureRepo(TMP, name);
  for (const t of o.tasks ?? ["T1", "T2"]) implement(r, t);
  record(r.root, o.findings ?? []);
  if (o.handoff !== null) put(r.root, HANDOFF, handoffText(o.handoff ?? {}));
  return { ...r, abs: join(r.root, HANDOFF) };
}
const chk = (root: string) => H.handoffCheck({ root, feature: FEATURE });
const ver = (root: string) => H.verifyHandoff({ root, feature: FEATURE });
const fpOf = (r: { root: string; abs: string }) => A.verifyFeatureApproval(r.root, "feature-qa-handoff", r.abs).approval_fingerprint as string;
const approve = (r: { root: string; abs: string }, o: { by?: string; fingerprint?: string; ackMajors?: string[] } = {}) =>
  withFeatureLock(r.root, FEATURE, "test approve", () => A.approveFeature(r.root, "feature-qa-handoff", r.abs, { by: o.by ?? "dana", fingerprint: o.fingerprint ?? fpOf(r), feature: FEATURE, ackMajors: o.ackMajors ?? [] })) as Record<string, any>;
const codesOf = (x: any) => (x?.blockers ?? x?.reasons ?? []).map((b: any) => b.code);
const field = (root: string, key: string) => new RegExp(`^${key}: (.*)$`, "m").exec(readText(root, HANDOFF))?.[1] ?? null;
const setText = (root: string, rel: string, from: RegExp, to: string) => put(root, rel, readText(root, rel).replace(from, to));
const qHash = (root: string, id: string) => {
  const p = Q.parseQuestions(root, FEATURE);
  const q = p.state === "managed" ? p.questions.find((x) => x.id === id) : undefined;
  return q ? Q.questionHash(q) : "";
};
const qAdd = (root: string, needed: string) => Q.addQuestion({ root, feature: FEATURE, by: "Boris", question: "Is the code valid for five minutes?", group: "product", needed_before: needed, source: "spec 4.2" } as any);

try {
  // 1. The happy path: check → approval_request → approve → ready-for-qa.
  {
    const r = ready("happy");
    const c = chk(r.root);
    check("B4b-1 check: every precondition met, no handoff approval yet → next approve, with the approval request", c.next === "approve" && c.blockers.length === 0 && c.approval_request?.kind === "feature-qa-handoff" && c.approval_request.mode === "approve", show(c));
    check("B4b-1 the approval command is the helper's literal command, with no Major to acknowledge", /work-approval\.ts" approve ".*login-qa-handoff\.md" --kind feature-qa-handoff --by "<your name>" --fingerprint sha256:[0-9a-f]{64}$/.test(c.approval_request?.command ?? ""), c.approval_request?.command);
    check("B4b-1 QA owns the next action, and the plugin says so", c.qa_next_action_owner === "qa" && c.qa_next_action === `/check-qa-coverage ${FEATURE} ${HANDOFF}` && /never registers builds/.test(c.qa_owns));
    check("B4b-1 a draft verifies as draft, never ready-for-qa", ver(r.root).status === "draft");
    const a = approve(r);
    check("B4b-1 approve: ready-for-qa, written once", a.ok === true && a.changed === true && a.status === "approved", show(a));
    check("B4b-1 the approval writes status, approver, fingerprint, upstream and the (empty) acknowledgements", field(r.root, "status") === "ready-for-qa" && field(r.root, "approved_by") === "dana" && /^sha256:/.test(field(r.root, "approved_fingerprint") ?? "") && /^sha256:/.test(field(r.root, "approved_upstream") ?? "") && field(r.root, "acknowledged_majors") === "[]");
    check("B4b-1 verify: ready-for-qa; check: done", ver(r.root).status === "ready-for-qa" && chk(r.root).next === "done");
    check("B4b-1 approving again by the same person changes nothing", approve(r).changed === false);
    // Excluded fields: date and generated_by-independent noise do not stale it.
    setText(r.root, HANDOFF, /^date: .*$/m, "date: 2026-12-17");
    check("B4b-2 an excluded field (date) changes nothing: still ready-for-qa", ver(r.root).status === "ready-for-qa", show(ver(r.root)));
    setText(r.root, HANDOFF, /^device_type: .*$/m, "device_type: tv");
    check("B4b-3 a bound field (device_type) changes → approval_stale", ver(r.root).status === "approval_stale", show(ver(r.root)));
    setText(r.root, HANDOFF, /^device_type: .*$/m, "device_type: mobile");
    check("B4b-3 restored → ready-for-qa again (content-bound, no timestamp)", ver(r.root).status === "ready-for-qa");
    setText(r.root, HANDOFF, /2\. Enter the six-digit code\./, "2. Enter any code.");
    check("B4b-3 a body change → approval_stale", ver(r.root).status === "approval_stale");
  }

  // 2. Major findings: one acknowledgement each, none missing, none extra.
  {
    const r = ready("majors", { findings: [MAJOR] });
    const c = chk(r.root);
    const id = c.majors?.[0]?.id;
    check("B4b-4 check lists the Major with a stable id, and the command acknowledges it", /^M-[0-9a-f]{12}$/.test(id ?? "") && c.approval_request?.command?.endsWith(` --ack-major ${id}`), show(c));
    check("B4b-4 the approval question names the Major and what approving acknowledges", c.approval_request?.question.includes(id) && /acknowledges, one by one/.test(c.approval_request?.question), c.approval_request?.question);
    const before = readText(r.root, HANDOFF);
    const none = approve(r, { ackMajors: [] });
    check("B4b-5 approve without acknowledging the Major: MAJOR_ACK_REQUIRED, nothing written", none.code === "MAJOR_ACK_REQUIRED" && readText(r.root, HANDOFF) === before, show(none));
    const extra = approve(r, { ackMajors: [id, "M-000000000000"] });
    check("B4b-5 approve with an extra acknowledgement: INVALID_ACK, nothing written", extra.code === "INVALID_ACK" && readText(r.root, HANDOFF) === before, show(extra));
    const ok = approve(r, { ackMajors: [id, id] });
    check("B4b-5 approve acknowledging exactly the Major (a repeat counts once): ready-for-qa, acknowledged", ok.ok === true && field(r.root, "acknowledged_majors") === `[${id}]`, show(ok));
    check("B4b-5 verify: ready-for-qa", ver(r.root).status === "ready-for-qa");
    setText(r.root, HANDOFF, /^acknowledged_majors: .*$/m, "acknowledged_majors: []");
    check("B4b-6 acknowledged_majors edited by hand → invalid HANDOFF_ACK_MISMATCH, never ready-for-qa", ver(r.root).status === "invalid" && codesOf(ver(r.root)).includes("HANDOFF_ACK_MISMATCH"), show(ver(r.root)));
  }

  // 3. Preconditions, each refused on its own.
  {
    const b = ready("blocking", { findings: [BLOCKING] });
    const before = readText(b.root, HANDOFF);
    const a = approve(b);
    check("B4b-7 a Blocking finding: BLOCKING_FINDINGS, nothing written", a.code === "BLOCKING_FINDINGS" && readText(b.root, HANDOFF) === before, show(a));
    check("B4b-7 check: blocked, routed to /fix-review-comments", chk(b.root).next === "blocked" && chk(b.root).next_command?.display?.startsWith("/fix-review-comments"), show(chk(b.root)));

    const t = ready("incomplete", { tasks: ["T1"] });
    const at = approve(t);
    check("B4b-8 a task not complete: TASKS_INCOMPLETE naming it, nothing written", at.code === "TASKS_INCOMPLETE" && /T2/.test(at.error), show(at));
    check("B4b-8 check routes to /implement-task for the first unproven task", chk(t.root).next_command?.display === `/implement-task ${FEATURE} T2`, show(chk(t.root)));

    const s = ready("stale-review");
    put(s.root, CODE1, "export const LoginScreen = () => 'changed';\n");
    const as = approve(s);
    check("B4b-9 the review is stale (code changed): REVIEW_STALE, nothing written", as.code === "REVIEW_STALE", show(as));

    const m = ready("no-sections", { handoff: { omit: "Edge Cases" } });
    const am = approve(m);
    check("B4b-10 a QA contract section missing: HANDOFF_SECTIONS_MISSING naming it", am.code === "HANDOFF_SECTIONS_MISSING" && /Edge Cases/.test(am.error), show(am));

    const i = ready("identity", { handoff: { platform: "ios" } });
    const ai = approve(i);
    check("B4b-11 the handoff's platform is not the breakdown's: HANDOFF_IDENTITY_MISMATCH", ai.code === "HANDOFF_IDENTITY_MISMATCH", show(ai));

    const p = ready("plan-draft");
    setText(p.root, PLAN, /^## Overview\n\nLogin\.\n/m, "## Overview\n\nLogin, changed.\n");
    const ap = approve(p);
    check("B4b-12 the plan set is no longer approved (changed): refused, nothing written", ap.ok === false && ["UPSTREAM_NOT_APPROVED", "PLAN_NOT_APPROVED", "REVIEW_STALE"].includes(ap.code), show(ap));
    check("B4b-12 check: PLAN_NOT_APPROVED among the blockers", codesOf(chk(p.root)).includes("PLAN_NOT_APPROVED"), show(chk(p.root)));
  }

  // 4. Evidence binding: any evidence change after approval stales it.
  {
    const r = ready("evidence");
    check("B4b-13 approved", approve(r).ok === true);
    setText(r.root, PLAN, /^## Overview\n\nLogin\.\n/m, "## Overview\n\nLogin, changed.\n");
    check("B4b-13 the plan set changes after approval → approval_stale (its content fingerprint is bound)", ver(r.root).status === "approval_stale", show(ver(r.root)));
    setText(r.root, PLAN, /Login, changed\./, "Login.");
    check("B4b-13 restored → ready-for-qa", ver(r.root).status === "ready-for-qa", show(ver(r.root)));
    record(r.root, [{ severity: "minor", platform: "react", path: CODE1, line: 2, rule: "FEATURE-CHECK-ACCEPTANCE", description: "label", remediation: "rename" }]);
    check("B4b-14 the review is recorded again with other findings → approval_stale", ver(r.root).status === "approval_stale", show(ver(r.root)));
    const r2 = ready("evidence-tasks");
    check("B4b-15 approved", approve(r2).ok === true);
    implement(r2, "T2");
    check("B4b-15 the task state changes after approval → approval_stale", ver(r2.root).status === "approval_stale", show(ver(r2.root)));
    const r3 = ready("evidence-code");
    check("B4b-16 approved", approve(r3).ok === true);
    put(r3.root, CODE1, "export const LoginScreen = () => 'later';\n");
    record(r3.root);
    check("B4b-16 the code is changed and reviewed again (same findings) → approval_stale (reviewed scope is bound)", ver(r3.root).status === "approval_stale", show(ver(r3.root)));
  }

  // 5. Hand-flipped status, legacy handoffs.
  {
    const r = ready("hand-flip", { handoff: { status: "ready-for-qa" } });
    const v = ver(r.root);
    check("B4b-17 ready-for-qa set by hand (no approval keys) → legacy_unbound, never ready-for-qa", v.status === "legacy_unbound" && v.ok === false, show(v));
    const c = chk(r.root);
    check("B4b-17 check offers reconfirmation (mode reconfirm), not done", c.next === "approve" && c.approval_request?.mode === "reconfirm", show(c));
    const f = ready("fake-keys", { handoff: { status: "ready-for-qa", fm: `approved_by: dana\napproved_fingerprint: sha256:${"0".repeat(64)}\n` } });
    const vf = ver(f.root);
    check("B4b-18 ready-for-qa with forged approval keys → approval_stale, never ready-for-qa", vf.status === "approval_stale", show(vf));
    const g = ready("forged-by", { handoff: { status: "ready-for-qa", fm: "approved_by: dana\n" } });
    check("B4b-18 ready-for-qa with an approver but no fingerprint → invalid APPROVAL_INCOMPLETE", ver(g.root).status === "invalid" && codesOf(ver(g.root)).includes("APPROVAL_INCOMPLETE"), show(ver(g.root)));
  }

  // 6. Questions (DEV-41): the gate at qa-handoff, accepted risks bound and listed; the readiness blocker.
  {
    const r = ready("questions");
    qAdd(r.root, "qa-handoff");
    git(r.root, "add", "-A");
    check("B4b-19 recording a question never makes the review stale (the questions file is not bound to it)", FR.verifyFeatureReview({ root: r.root, feature: FEATURE }).status === "fresh", show(FR.verifyFeatureReview({ root: r.root, feature: FEATURE })));
    const a = approve(r);
    check("B4b-19 an open question needed before qa-handoff: QUESTIONS_BLOCKING, nothing approved", a.code === "QUESTIONS_BLOCKING", show(a));
    check("B4b-19 check: blocked by H6", chk(r.root).blockers.some((b: any) => b.id === "H6" && b.code === "QUESTIONS_BLOCKING"), show(chk(r.root)));
    const rd = readinessCheck({ root: r.root, contract: "1", work: `feature:${FEATURE}` });
    check("B4b-20 PR readiness: QUESTIONS_BLOCKING blocker for the open question", (rd.blockers ?? []).some((b: any) => b.code === "QUESTIONS_BLOCKING" && b.reasons?.some((x: any) => x.id === "Q1")), show(rd));
    const acc = Q.acceptQuestion({ root: r.root, feature: FEATURE, by: "Dana", id: "Q1", reason: "the backend default is five minutes", assumption: "the code expires after five minutes", expect: qHash(r.root, "Q1") } as any);
    check("B4b-21 fixture: the risk accepted", acc.ok !== false, show(acc));
    const au = approve(r);
    check("B4b-21 an accepted risk not named in the handoff: ACCEPTED_QUESTIONS_NOT_LISTED", au.code === "ACCEPTED_QUESTIONS_NOT_LISTED", show(au));
    put(r.root, HANDOFF, handoffText({ extra: "\nAccepted risk Q1: the code expires after five minutes.\n" }));
    const c = chk(r.root);
    check("B4b-21 named → approvable; the question says QA is told of it", c.next === "approve" && /Q1 \(accepted by Dana/.test(c.approval_request?.question ?? "") && c.accepted_questions?.[0]?.binding?.startsWith("Q1@sha256:"), show(c));
    check("B4b-21 approved", approve(r).ok === true, show(approve(r)));
    const rd2 = readinessCheck({ root: r.root, contract: "1", work: `feature:${FEATURE}` });
    check("B4b-22 PR readiness: an accepted, current risk does not block", !(rd2.blockers ?? []).some((b: any) => b.code === "QUESTIONS_BLOCKING"), show(rd2));
    // Reopen (the acceptance no longer holds) — the evidence moves, so the approval is stale.
    Q.reopenQuestion({ root: r.root, feature: FEATURE, by: "Dana", id: "Q1", reason: "the backend changed", expect: qHash(r.root, "Q1") } as any);
    check("B4b-22 the accepted risk reopened → approval_stale (accepted_questions bound)", ver(r.root).status === "approval_stale", show(ver(r.root)));
    const rel = ready("release-q");
    qAdd(rel.root, "release");
    const rd3 = readinessCheck({ root: rel.root, contract: "1", work: `feature:${FEATURE}` });
    check("B4b-23 a question needed only before release: readiness warning QUESTIONS_BEFORE_RELEASE, not a blocker", !(rd3.blockers ?? []).some((b: any) => b.code === "QUESTIONS_BLOCKING") && (rd3.warnings ?? []).some((w: any) => w.code === "QUESTIONS_BEFORE_RELEASE"), show(rd3));
    check("B4b-23 and the handoff approval is not stopped by it", approve(rel).ok === true);
    const um = ready("unmanaged-q");
    put(um.root, Q.questionsPath(FEATURE), "# Open questions\n\n- is the code six digits?\n");
    check("B4b-24 an unmanaged questions file: the handoff approval is refused (QUESTIONS_UNMANAGED)", approve(um).code === "QUESTIONS_UNMANAGED", show(approve(um)));
    const rd4 = readinessCheck({ root: um.root, contract: "1", work: `feature:${FEATURE}` });
    check("B4b-24 PR readiness blocks on it too (QUESTIONS_BLOCKING with QUESTIONS_UNMANAGED)", (rd4.blockers ?? []).some((b: any) => b.code === "QUESTIONS_BLOCKING" && b.reasons?.some((x: any) => x.code === "QUESTIONS_UNMANAGED")), show(rd4));
  }

  // 7. The CLI: the approval under the feature lock; the QA Plugin is never needed.
  {
    const r = ready("cli", { findings: [MAJOR] });
    const c = chk(r.root);
    const cmd = (c.approval_request.command as string).replace("<your name>", "dana");
    const argv = [...cmd.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
    const held = withFeatureLock(r.root, FEATURE, "test holder", () => spawnSync(argv[0], argv.slice(1), { encoding: "utf-8" }));
    const busy = JSON.parse((held as any).stdout);
    check("B4b-25 CLI approve while the feature lock is held: refused (LOCK_BUSY), nothing written", busy.ok === false && /LOCK_BUSY/.test(JSON.stringify(busy)) && field(r.root, "status") === "draft", (held as any).stdout?.slice(0, 400));
    const home = join(TMP, "empty-home");
    mkdirSync(home, { recursive: true });
    const run = spawnSync(argv[0], argv.slice(1), { encoding: "utf-8", env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_ROOT: "", CLAUDE_PLUGIN_DATA: "" } });
    const out = JSON.parse(run.stdout);
    check("B4b-25 CLI approve with the literal command (one --ack-major per Major) and no QA Plugin anywhere: ready-for-qa", out.ok === true && field(r.root, "status") === "ready-for-qa", run.stdout.slice(0, 400));
    const v = spawnSync(process.execPath, ["--no-warnings", join(HERE, "feature-qa-handoff.ts"), "verify", "--root", r.root, "--feature", FEATURE], { encoding: "utf-8", env: { ...process.env, HOME: home, USERPROFILE: home } });
    check("B4b-26 CLI verify (no QA Plugin): ready-for-qa", JSON.parse(v.stdout).status === "ready-for-qa", v.stdout.slice(0, 300));
    const direct = spawnSync(process.execPath, ["--no-warnings", join(HERE, "feature-approval.ts"), "verify", r.abs, "--kind", "feature-qa-handoff"], { encoding: "utf-8" });
    check("B4b-26 feature-approval.ts run directly loads the handoff's helper: approved", JSON.parse(direct.stdout).status === "approved", direct.stdout.slice(0, 300));
    const bare = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", `import { verifyFeatureApproval } from ${JSON.stringify(pathToFileURL(join(HERE, "feature-approval.ts")).href)}; console.log(JSON.stringify(verifyFeatureApproval(${JSON.stringify(r.root)}, "feature-qa-handoff", ${JSON.stringify(r.abs)})));`], { encoding: "utf-8" });
    const b = JSON.parse(bare.stdout || "{}");
    check("B4b-27 without its helper loaded the kind never verifies (KIND_HOOKS_UNAVAILABLE) — fail closed", b.status === "invalid" && b.reasons?.[0]?.code === "KIND_HOOKS_UNAVAILABLE", bare.stdout.slice(0, 300) + bare.stderr.slice(0, 300));
  }

  // 8. Independence from the bug handoff; QA contract; docs.
  {
    const src = readFileSync(join(HERE, "feature-qa-handoff.ts"), "utf-8");
    check("B4b-28 the feature handoff never calls the bug gate (qa-handoff-gate.ts) or any bug module", !/from "\.\/(qa-handoff-gate|bug-[a-z-]+|work-approval)\.ts"/.test(src));
    const r = ready("bug-file");
    put(r.root, "docs/qa/bug-B1-qa-handoff.md", "---\nwork_type: bug\nbug_key: B1\nstatus: draft\n---\n");
    const before = readText(r.root, "docs/qa/bug-B1-qa-handoff.md");
    approve(r);
    check("B4b-28 a bug handoff beside it is untouched", readText(r.root, "docs/qa/bug-B1-qa-handoff.md") === before);
    const bugAsFeature = A.verifyFeatureApproval(r.root, "feature-qa-handoff", join(r.root, "docs/qa/bug-B1-qa-handoff.md"));
    check("B4b-28 a bug handoff is never a feature QA handoff (KIND_MISMATCH)", bugAsFeature.status === "invalid" && bugAsFeature.reasons[0].code === "KIND_MISMATCH", show(bugAsFeature));
    // The QA Plugin's reader (0.7.0, read-only re-check 2026-12-16): it identifies a dev handoff by `# QA Handoff`
    // and reads these eight sections as a fixed contract. An approved handoff must still carry them.
    const QA_PLUGIN_070 = ["Feature Summary", "How to Test", "Test Accounts & Environment", "Edge Cases", "Known Limitations", "Screens & Flows Touched", "i18n/RTL Check", "Accessibility Check"];
    const approvedText = readText(r.root, HANDOFF);
    const heads = new Set([...approvedText.matchAll(/^## (.+)$/gm)].map((m) => m[1].replace(/\s*\/\s*/g, "/")));
    check("B4b-29 an approved handoff keeps the QA Plugin 0.7.0 contract: frontmatter, then # QA Handoff, then its eight sections", field(r.root, "status") === "ready-for-qa" && /^---\n[\s\S]*?\n---\n\n# QA Handoff\n/.test(approvedText) && QA_PLUGIN_070.every((s) => heads.has(s)), [...heads].join("|"));
    const tpl = readFileSync(join(REPO_ROOT, "templates/qa-handoff-template.md"), "utf-8");
    const tplHeads = [...tpl.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    check("B4b-30 the template's sections are exactly the ones the approval requires, in order", JSON.stringify(tplHeads) === JSON.stringify([...H.QA_SECTIONS]), JSON.stringify(tplHeads));
    check("B4b-30 the template no longer tells a human to flip the status", !/flips? it to `ready-for-qa`/.test(tpl) && /feature-qa-handoff/.test(tpl));
    const cmdDoc = readFileSync(join(REPO_ROOT, "commands/create-dev-qa-notes.md"), "utf-8");
    check("B4b-31 /create-dev-qa-notes: readiness through feature-qa-handoff.ts check, approval only through the helper's command", cmdDoc.includes("scripts/feature-qa-handoff.ts\" check") && cmdDoc.includes("approval_request") && !/flip it to `ready-for-qa` after reviewing/.test(cmdDoc));
    const std = readFileSync(join(REPO_ROOT, "standards/shared/qa-handoff.md"), "utf-8");
    check("B4b-31 QA-FILE-1 says ready-for-qa comes only from the approval", /only through (its|the) approval/.test(std) && !/for a human to flip/.test(std));
  }

  // 8. The release boundary (owner condition on B4b, 2026-12-16): release-blocking questions are enforced at
  //    /prepare-mobile-release by feature-release-gate.ts, not merely warned about.
  {
    const gate = (root: string, fs: string[] = [FEATURE]) => RG.releaseQuestionsGate(root, fs) as Record<string, any>;
    const none = ready("rel-none");
    check("B4b-32 no questions file: the release gate passes", gate(none.root).status === "pass", show(gate(none.root)));
    const rel = ready("rel-open");
    qAdd(rel.root, "release");
    const g1 = gate(rel.root);
    check("B4b-32 an open question needed before release: no_go, QUESTIONS_BLOCKING for Q1 (enforced, not a warning)", g1.status === "no_go" && g1.blockers.some((b: any) => b.code === "QUESTIONS_BLOCKING" && b.id === "Q1" && b.feature === FEATURE), show(g1));
    Q.acceptQuestion({ root: rel.root, feature: FEATURE, by: "Dana", id: "Q1", reason: "ops confirmed the default", assumption: "five minutes", expect: qHash(rel.root, "Q1") } as any);
    check("B4b-33 the risk accepted by a human (scope covers release): the gate passes", gate(rel.root).status === "pass", show(gate(rel.root)));
    Q.reopenQuestion({ root: rel.root, feature: FEATURE, by: "Dana", id: "Q1", reason: "ops changed it", expect: qHash(rel.root, "Q1") } as any);
    check("B4b-33 reopened: no_go again", gate(rel.root).status === "no_go", show(gate(rel.root)));
    const early = ready("rel-early");
    qAdd(early.root, "design");
    check("B4b-34 an open question needed before an earlier boundary also blocks the release", gate(early.root).blockers.some((b: any) => b.code === "QUESTIONS_BLOCKING"), show(gate(early.root)));
    const um = ready("rel-unmanaged");
    put(um.root, Q.questionsPath(FEATURE), "# Open questions\n\n- who signs off?\n");
    check("B4b-35 an unmanaged questions file blocks the release (QUESTIONS_UNMANAGED)", gate(um.root).blockers.some((b: any) => b.code === "QUESTIONS_UNMANAGED"), show(gate(um.root)));
    check("B4b-36 a feature whose planning documents cannot be resolved blocks (fail closed)", gate(none.root, ["no-such-feature"]).blockers.some((b: any) => b.code === "FEATURE_DOCS_UNRESOLVED"), show(gate(none.root, ["no-such-feature"])));
    check("B4b-36 no feature given: RELEASE_FEATURES_REQUIRED", gate(none.root, []).status === "no_go" && gate(none.root, [])["blockers"][0].code === "RELEASE_FEATURES_REQUIRED");
    const cli = spawnSync(process.execPath, ["--no-warnings", join(HERE, "feature-release-gate.ts"), "--root", rel.root, "--feature", FEATURE], { encoding: "utf-8", env: { ...process.env, HOME: TMP } });
    const out = JSON.parse(cli.stdout || "{}");
    check("B4b-37 CLI: exit 0, one JSON object, no_go for the reopened question; nothing written", cli.status === 0 && out.status === "no_go" && out.stage === "release", (cli.stdout || cli.stderr).slice(0, 400));
    const rd = readinessCheck({ root: rel.root, contract: "1", work: `feature:${FEATURE}` });
    check("B4b-38 PR readiness still only warns (the PR is not the release) and names the release gate", (rd.warnings ?? []).some((w: any) => w.code === "QUESTIONS_BEFORE_RELEASE" && /feature-release-gate/.test(w.message)), show(rd));
    const relCmd = readFileSync(join(REPO_ROOT, "commands/prepare-mobile-release.md"), "utf-8");
    check("B4b-39 /prepare-mobile-release runs the release questions gate for every feature, and no_go is a blocking no-go", relCmd.includes("scripts/feature-release-gate.ts\" --root") && /`no_go` → a blocking no-go/.test(relCmd));
    // 0.9.6 F1 (independent review): an acceptance covers only the stages it names — accepting a question
    // needed before design and release, scoped to design, never clears the release.
    const sc = ready("rel-scope");
    qAdd(sc.root, "design,release");
    const accD = Q.acceptQuestion({ root: sc.root, feature: FEATURE, by: "Dana", id: "Q1", reason: "design can proceed", assumption: "five minutes", scope: "design", expect: qHash(sc.root, "Q1") } as any);
    check("R96-F1 accepted with --scope design: the design boundary passes", accD.ok === true && Q.questionsGate(sc.root, FEATURE, "design", { signOff: true }).ok === true, show(accD));
    const gs = gate(sc.root);
    check("R96-F1 …but the release gate is no_go (release is not in the acceptance's scope)", gs.status === "no_go" && gs.blockers.some((b: any) => b.code === "QUESTIONS_BLOCKING" && b.id === "Q1" && /does not cover release/.test(b.message)), show(gs));
    const scAll = ready("rel-scope-all");
    qAdd(scAll.root, "design,release");
    Q.acceptQuestion({ root: scAll.root, feature: FEATURE, by: "Dana", id: "Q1", reason: "accepted for both", assumption: "five minutes", scope: "design,release", expect: qHash(scAll.root, "Q1") } as any);
    check("R96-F1 accepted with --scope design,release: the release gate passes", gate(scAll.root).status === "pass", show(gate(scAll.root)));

    // 0.9.6 F2: a routine write never discards unfiled items (their block and their text); import still works.
    const uf = ready("rel-unfiled");
    qAdd(uf.root, "release");
    const qp = Q.questionsPath(FEATURE);
    const NOTE = "TODO ask legal whether store screenshots need sign-off before release";
    put(uf.root, qp, readText(uf.root, qp).replace(/\n*$/, "\n") + "\n" + NOTE + "\n");
    const w2 = Q.addQuestion({ root: uf.root, feature: FEATURE, by: "Boris", question: "Another question?", group: "product", needed_before: "release", source: "spec" } as any);
    check("R96-F2 a write while an unfiled item exists is refused (QUESTIONS_UNFILED) and the text is kept", w2.ok === false && w2.code === "QUESTIONS_UNFILED" && readText(uf.root, qp).includes(NOTE), show(w2));
    check("R96-F2 …and the release gate still blocks on it", gate(uf.root).blockers.some((b: any) => b.code === "QUESTIONS_UNFILED"), show(gate(uf.root)));
    const prop = Q.importProposal(uf.root, FEATURE) as any;
    check("R96-F2 the remedy route (import --propose) still lists the item", prop.ok === true && prop.items.some((it: any) => it.text === NOTE), show(prop));

    // 0.9.6 F5: an answer counts as incorporated only in a document whose approval verifies.
    const tk = featureRepo(TMP, "rel-token");
    Q.addQuestion({ root: tk.root, feature: FEATURE, by: "Boris", question: "Code validity window?", group: "product", needed_before: "design", source: "spec" } as any);
    const ans = Q.answerQuestion({ root: tk.root, feature: FEATURE, by: "Dana", id: "Q1", answer: "Ten minutes.", via: "stakeholder", impact: "dd", expect: qHash(tk.root, "Q1") } as any) as any;
    put(tk.root, DD, readText(tk.root, DD).replace(/\n*$/, "\n") + `\n- Code valid 10 min. ${ans.token}\n`);
    const gt = gate(tk.root);
    check("R96-F5 a token added to the DD after its approval does not count: no_go (QUESTION_NOT_INCORPORATED)", ans.ok === true && gt.status === "no_go" && gt.blockers.some((b: any) => b.code === "QUESTION_NOT_INCORPORATED"), show(gt));
    approveWritten(tk.root, { dd: "approved", tb: "approved", plan: "approved" }, "dana", { assess: "the answer is recorded; nothing else changes" });
    const gt2 = gate(tk.root);
    check("R96-F5 the DD (and the plan) re-approved with the token: the release gate passes", gt2.status === "pass", show(gt2));
    // 0.9.6 F4: committing the deletion of the questions file never clears its questions.
    const del = ready("rel-deleted");
    qAdd(del.root, "release");
    git(del.root, "add", "-A"); git(del.root, "commit", "-qm", "questions");
    git(del.root, "rm", "-q", Q.questionsPath(FEATURE)); git(del.root, "commit", "-qm", "drop questions");
    const gd = gate(del.root);
    check("R96-F4 a committed deletion of the questions file: the release gate is no_go (QUESTIONS_MISSING), never \"no questions\"", gd.status === "no_go" && gd.blockers.some((b: any) => b.code === "QUESTIONS_MISSING"), show(gd));
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} feature-qa-handoff check(s) FAILED`);
  process.exit(1);
}
console.log("\nall feature-qa-handoff checks passed");
