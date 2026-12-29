/**
 * bug-clarification.ts — 0.9.9 (FR-A6/A7, owner D1/D2/D7): return a bug whose expected behaviour is
 * unknown or ambiguous to QA or its owner, and record what was sent.
 *
 *   draft   read-only. The "what is missing" note, built from the bug's evidence snapshot and the plan's
 *           behaviour decision. It is shown in chat, and is the Jira comment body. It also gives the
 *           exact Jira operations, in order:
 *             1. addOrEditJiraIssueComment — the note;
 *             2. editJiraIssue          — reassignment (`assignee: {id}`), only to the ticket's own reporter (--reporter,
 *                                         read from the ticket) or the project's configured qa_owner;
 *                                         otherwise none, and the note names who should answer;
 *             3. transitionJiraIssue    — only the project's configured needs_info_transition.
 *           Each operation has its payload's sha256. Every one is asked by the tracker guard
 *           (hooks/lib/tracker-write-guard.mjs) with the full payload. Nothing is sent from here.
 *           No Jira key, or a project the repository hasn't authorised: no operations; the note is
 *           for the developer to pass on.
 *   record  after an operation succeeded: appends { op, target, payload_sha256, result } to
 *           docs/bugs/<key>/clarification.json. Only an operation of the current draft, with its exact
 *           hash, is recorded; anything else is refused (the record proves what was sent, never more).
 *   status  read-only: awaiting | answered | not-needed, and the operations recorded.
 *
 * The answer comes back as new evidence: /analyze-bug reads the ticket again, with expected_basis
 * clarified and expected_source naming the comment; persist-evidence reports NEW_EVIDENCE, and the
 * existing reconciliation refreshes the plan. There is no new state machine: "awaiting clarification"
 * is EXPECTED_UNRESOLVED.
 *
 *   node --no-warnings scripts/bug-clarification.ts draft  <bug_key> --root <TARGET_ROOT> --cloud-id <id> [--reporter <accountId>]
 *   node --no-warnings scripts/bug-clarification.ts record <bug_key> --root <TARGET_ROOT> --op comment|assign|transition --payload-sha <sha256:…> --result <id> [--reporter …] [--cloud-id …]
 *   node --no-warnings scripts/bug-clarification.ts status <bug_key> --root <TARGET_ROOT>
 *
 * Always exits 0 and prints one JSON object.
 */

import { existsSync, readFileSync, realpathSync } from "fs";
import { join } from "path";
import { readSnapshot } from "./bug-evidence.ts";
import { UNRESOLVED_BASES, isSafeKey } from "./bug-intake.ts";
import { behaviourDecision, behaviourQuestion } from "./expected-result.ts";
import { writeAtomic } from "./atomic-file.ts";
import { writeStdout } from "./write-output.ts";
// @ts-ignore — plain ES module without types
import { jiraAuthorization, payloadSha } from "../hooks/lib/tracker-write-guard.mjs";

const ACCOUNT = /^[A-Za-z0-9:_-]{6,128}$/;
const JIRA_KEY = /^[A-Z][A-Z0-9_]{0,19}-[0-9]+$/;
const oneLine = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();
export const clarificationPath = (key: string) => `docs/bugs/${key}/clarification.json`;

type Op = { op: "comment" | "assign" | "transition"; tool: string; input: Record<string, unknown>; payload_sha256: string };

export function draftClarification(o: { root: string; key: string; reporter?: string; cloudId?: string; config?: any }): Record<string, any> {
  if (!isSafeKey(o.key)) return { ok: false, code: "UNSAFE_KEY", reason: `${JSON.stringify(o.key)} is not a bug key` };
  if (!o.root || !existsSync(o.root)) return { ok: false, code: "ROOT_INVALID", reason: "--root does not exist" };
  const root = realpathSync(o.root);
  const snap = readSnapshot(root, o.key);
  if (snap.status !== "valid") return { ok: false, code: "SNAPSHOT_REQUIRED", reason: `the bug's evidence snapshot is ${snap.status} — run /analyze-bug first` };
  const ev = snap.snapshot.evidence;
  const basis = ev.expected_basis ?? "legacy";
  if (!UNRESOLVED_BASES.has(basis)) return { ok: true, outcome: "NOT_NEEDED", reason: `the expected result is ${basis} — nothing to clarify` };
  if (o.reporter !== undefined && !ACCOUNT.test(o.reporter)) return { ok: false, code: "REPORTER_INVALID", reason: "--reporter is the ticket's reporter account id, copied from the ticket" };
  const planAbs = join(root, "docs", "bugs", o.key, "bug-work-plan.md");
  const decision = existsSync(planAbs) ? behaviourDecision(readFileSync(planAbs, "utf-8").replace(/\r\n/g, "\n")) : null;
  const question = existsSync(planAbs) ? behaviourQuestion(readFileSync(planAbs, "utf-8").replace(/\r\n/g, "\n")) : "";
  const ext = snap.snapshot.identity.external_ref;
  // 0.9.10 (Tom's P0): the reviewed authorisation, as the tracker guard reads it — never the working tree.
  let cfg = o.config, untrusted: string | null = null;
  if (cfg === undefined) { const a = jiraAuthorization(root); if (a.ok) cfg = { projects: a.projects, source: a.source }; else { cfg = null; untrusted = a.reason; } }
  const project = ext && JIRA_KEY.test(ext) ? ext.split("-")[0] : null;
  const pc = project ? cfg?.projects?.[project] : undefined;
  const owner = o.reporter ?? (typeof pc?.qa_owner === "string" && ACCOUNT.test(pc.qa_owner) ? pc.qa_owner : undefined);
  const note = [
    `Expected result needed for ${ext ?? o.key}: ${oneLine(ev.title)}`,
    "",
    basis === "unknown"
      ? "The ticket describes what happens, but not what should happen, so the fix can't start: any change would be a guess."
      : `The ticket's expected result can be read more than one way${ev.expected ? ` ("${oneLine(ev.expected)}")` : ""}, so the fix can't start: any change would be a guess.`,
    `Observed: ${oneLine(ev.actual)}`,
    ...(question ? ["", `Question: ${question}`] : []),
    ...(decision ? decision.candidates.map((c) => `- ${c}`) : []),
    "",
    "Please answer with the expected behaviour in a comment. Development continues as soon as it is stated.",
    ...(owner ? [] : ["(Who should answer: the ticket's reporter or the product owner — the plugin doesn't guess an assignee.)"]),
  ].join("\n");
  const cloud = o.cloudId ? { cloudId: o.cloudId } : {};
  const ops: Op[] = [];
  const skipped: string[] = [];
  if (!ext || !JIRA_KEY.test(ext)) skipped.push("no Jira key on this bug — pass the note on yourself");
  else if (!pc) skipped.push(untrusted !== null ? `the repository's Jira authorisation can't be established from its reviewed configuration (${untrusted}) — pass the note on yourself` : `project ${project} is not authorised for writes from this repository (its reviewed .platform-guardian.json jira.projects on origin, decision D7) — pass the note on yourself`);
  else if (!/^[A-Za-z0-9][A-Za-z0-9.:/_-]{0,199}$/.test(o.cloudId ?? "")) skipped.push("no operations: --cloud-id is required — the Atlassian connector needs the site's cloudId (getAccessibleAtlassianResources, read once), and each drafted payload must be exactly what is sent");
  else {
    const add = (op: Op["op"], tool: string, input: Record<string, unknown>) => ops.push({ op, tool, input, payload_sha256: payloadSha(input) });
    // 0.9.9 final validation: the live connector's shapes — addOrEditJiraIssueComment, editJiraIssue `assignee: {id}`
    // (its `fields` is a list), transitionJiraIssue `transition: {id}`; cloudId is required by each.
    add("comment", "addOrEditJiraIssueComment", { ...cloud, issueIdOrKey: ext, commentBody: note });
    if (owner) add("assign", "editJiraIssue", { ...cloud, issueIdOrKey: ext, assignee: { id: owner } });
    else skipped.push("no reassignment: neither the ticket's reporter (--reporter) nor a configured qa_owner is known (D1: never guessed)");
    const tr = pc.needs_info_transition;
    const id = tr && typeof tr === "object" ? tr.id : tr;
    if (id !== undefined && id !== null && String(id) !== "") add("transition", "transitionJiraIssue", { ...cloud, issueIdOrKey: ext, transition: /^[0-9]+$/.test(String(id)) ? { id: String(id) } : { name: String(id) } });
    else skipped.push(`no transition: ${project} has no configured needs_info_transition (D1: never guessed)`);
  }
  return { ok: true, outcome: "DRAFTED", bug_key: o.key, expected_basis: basis, note, operations: ops, skipped, resume: `when it is answered: /analyze-bug ${ext ? `--external=${ext}` : o.key} with the ticket read again — expected_basis clarified, expected_source naming the comment` };
}

export function recordClarification(o: { root: string; key: string; op: string; payloadSha: string; result: string; reporter?: string; cloudId?: string; config?: any }): Record<string, any> {
  const d = draftClarification(o);
  if (d.ok !== true || d.outcome !== "DRAFTED") return { ok: false, code: d.code ?? "NOT_NEEDED", reason: d.reason ?? "nothing to record" };
  const op = (d.operations as Op[]).find((x) => x.op === o.op);
  if (!op) return { ok: false, code: "OPERATION_UNKNOWN", reason: `${o.op} is not an operation of the current draft (${(d.operations as Op[]).map((x) => x.op).join(", ") || "none"})` };
  if (op.payload_sha256 !== o.payloadSha) return { ok: false, code: "PAYLOAD_MISMATCH", reason: `the payload sent (${o.payloadSha}) is not the drafted one (${op.payload_sha256}) — nothing was recorded` };
  if (!/^[A-Za-z0-9:_.-]{1,64}$/.test(o.result ?? "")) return { ok: false, code: "RESULT_INVALID", reason: "--result is the id the tracker returned (comment id, issue key or transition id)" };
  const root = realpathSync(o.root);
  const rel = clarificationPath(o.key);
  const abs = join(root, rel);
  let rec: any = { schema: 1, bug_key: o.key, operations: [] };
  if (existsSync(abs)) {
    try { rec = JSON.parse(readFileSync(abs, "utf-8")); } catch { return { ok: false, code: "RECORD_INVALID", reason: `${rel} is not readable JSON` }; }
    if (rec?.schema !== 1 || rec.bug_key !== o.key || !Array.isArray(rec.operations)) return { ok: false, code: "RECORD_INVALID", reason: `${rel} is not this bug's clarification record` };
  }
  const entry = { op: op.op, tool: op.tool, target: (op.input as any).issueIdOrKey, payload_sha256: op.payload_sha256, result: o.result };
  if (rec.operations.some((e: any) => e.payload_sha256 === entry.payload_sha256 && e.op === entry.op)) return { ok: true, outcome: "UNCHANGED", path: rel, reason: "already recorded" };
  rec.operations.push(entry);
  const w: any = writeAtomic(abs, JSON.stringify(rec, null, 2) + "\n");
  if (w && w.ok === false) return { ok: false, code: "WRITE_FAILED", reason: `could not write ${rel}: ${w.message ?? w.code}` };
  return { ok: true, outcome: "RECORDED", path: rel, entry };
}

export function clarificationStatus(o: { root: string; key: string }): Record<string, any> {
  if (!isSafeKey(o.key) || !existsSync(o.root)) return { ok: false, code: "INVALID_ARGUMENT", reason: "a bug key and an existing --root are required" };
  const root = realpathSync(o.root);
  const snap = readSnapshot(root, o.key);
  const basis = snap.status === "valid" ? snap.snapshot.evidence.expected_basis ?? "legacy" : null;
  const abs = join(root, clarificationPath(o.key));
  const ops = existsSync(abs) ? (() => { try { return JSON.parse(readFileSync(abs, "utf-8")).operations ?? []; } catch { return []; } })() : [];
  const status = basis === null ? "unknown" : UNRESOLVED_BASES.has(basis) ? "awaiting" : ops.length ? "answered" : "not-needed";
  return { ok: true, status, expected_basis: basis, operations: ops };
}

function main(): void {
  const a = process.argv.slice(2);
  const flag = (n: string) => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : undefined; };
  const [cmd, key] = a;
  const root = flag("root") ?? "";
  const print = (v: unknown) => { writeStdout(JSON.stringify(v, null, 2) + "\n"); process.exit(0); };
  if (cmd === "draft") print(draftClarification({ root, key, reporter: flag("reporter"), cloudId: flag("cloud-id") }));
  if (cmd === "record") print(recordClarification({ root, key, op: flag("op") ?? "", payloadSha: flag("payload-sha") ?? "", result: flag("result") ?? "", reporter: flag("reporter"), cloudId: flag("cloud-id") }));
  if (cmd === "status") print(clarificationStatus({ root, key }));
  print({ ok: false, code: "UNKNOWN_COMMAND", reason: "draft | record | status <bug_key> --root <TARGET_ROOT>" });
}
if (process.argv[1]?.endsWith("bug-clarification.ts")) main();
