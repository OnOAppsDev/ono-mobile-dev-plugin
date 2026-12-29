/**
 * discoveries.ts — 0.9.9 (FR-B1–B8, YSV-430): another bug found while doing this work.
 *
 * A developer working on a bug or a feature finds a defect that isn't the one being fixed. This helper
 * keeps the record of it, apart from the plan, so no approval moves. The record holds:
 *   - the finding;
 *   - where it reproduces;
 *   - whether it already existed before this work;
 *   - which tickets might already describe it;
 *   - the ticket it ends up in.
 *
 *   docs/bugs/<bug_key>/discoveries.json       during Bug work  (work bug:<bug_key>)
 *   docs/reviews/<feature>/discoveries.json    during Feature work (work feature:<feature>)
 *
 *   add         the finding, with the reproduction on the central branch. The classification is derived,
 *               never asserted:
 *                 - pre_existing: it reproduces on the central branch, at a commit the helper verifies
 *                   exists and is on that branch;
 *                 - regression: it doesn't reproduce there, so this work introduced it (the existing
 *                   fail routes apply);
 *                 - unclassified: no central-branch check yet — never pre_existing.
 *               The expected result follows intake's rule (0.9.9): its basis is stated, never invented.
 *   candidates  the duplicate search's result: at most 3 tickets (key, summary, status, assignee) found by
 *               a Jira search, or none. Required before a ticket is drafted. 0.9.10 (D12): stamped with
 *               `searched_at`, and the result names the candidates that are new since the person last
 *               declined the shown ones — only those are asked about.
 *   draft       the createJiraIssue payload in the QA plugin's bug-writing standard (report-bug.md:
 *               numbered steps, visible screen titles, quoted labels, expected and actual, severity,
 *               surfaces, build, evidence), and its sha256. Only for a project authorised in
 *               .platform-guardian.json (D7). Nothing is sent from here: the tracker guard asks once,
 *               with the full payload. 0.9.10 (D12): refused (DUPLICATE_SEARCH_STALE) unless the duplicate
 *               search was refreshed within the last 15 minutes, so a ticket is never created on an old search;
 *               the candidates it was drafted past are recorded as declined.
 *   link        records the ticket:
 *                 - an existing duplicate the person picked (one of the candidates); or
 *                 - the ticket created from exactly the drafted payload (--payload-sha must match).
 *               Recorded once; a second, different link is refused.
 *   list        read-only: every discovery, for the QA handoff, the PR body and pr-readiness.
 *
 * No scope change and no fix on this branch (FR-B8): the record never touches a plan, an approval or
 * a scope. A discovery that doesn't block verification lets the original work continue (FR-B3, B10).
 *
 * Always exits 0 and prints one JSON object.
 *
 *   node --no-warnings scripts/discoveries.ts add        <work> --root <R> --finding <file.json>
 *   node --no-warnings scripts/discoveries.ts candidates <work> --root <R> --id D<n> --items <file.json>
 *   node --no-warnings scripts/discoveries.ts draft      <work> --root <R> --id D<n> --cloud-id <id> [--issue-type Bug]
 *   node --no-warnings scripts/discoveries.ts link       <work> --root <R> --id D<n> --key <KEY> [--payload-sha <sha256:…> --cloud-id … [--issue-type …]]
 *   node --no-warnings scripts/discoveries.ts list       <work> --root <R>
 */

import { existsSync, readFileSync, realpathSync } from "fs";
import { execFileSync } from "child_process";
import { join } from "path";
import { expectedProvenance, isSafeKey, UNRESOLVED_BASES } from "./bug-intake.ts";
import { resolveBase } from "./pr-scope.ts";
import { writeAtomic } from "./atomic-file.ts";
import { writeStdout } from "./write-output.ts";
// @ts-ignore — plain ES module without types
import { jiraAuthorization, payloadSha } from "../hooks/lib/tracker-write-guard.mjs";

export const DISCOVERY_SCHEMA = 1;
const JIRA_KEY = /^[A-Z][A-Z0-9_]{0,19}-[0-9]+$/;
const SEVERITIES = ["critical", "major", "minor", "trivial"];
const STAGES = ["verification", "implementation", "review", "qa-handoff", "conversation"];
const one = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();

export function discoveriesPath(work: string): string | null {
  const m = /^(bug|feature):([A-Za-z0-9][A-Za-z0-9._-]{0,63})$/.exec(work);
  if (!m || m[2].includes("..")) return null;
  return m[1] === "bug" ? `docs/bugs/${m[2]}/discoveries.json` : `docs/reviews/${m[2]}/discoveries.json`;
}

type Discovery = {
  id: string;
  finding: { title: string; steps: string[]; expected: string; expected_basis: string; expected_source: string | null; actual: string; severity: string; surfaces: string[]; environment: string | null; found_in_build: string | null; evidence: string[] };
  found_during: { stage: string; item: string | null };
  central: { branch: string; commit: string; reproduced: boolean; steps: string[] } | null;
  classification: "pre_existing" | "regression" | "unclassified";
  candidates: Array<{ key: string; summary: string; status: string; assignee: string | null }> | null;
  /** 0.9.10 (D12): when the candidates were last searched (ISO 8601); absent on a 0.9.9 record, which is stale. */
  searched_at?: string | null;
  /** 0.9.10 (D12): candidate keys the person was shown and declined (recorded when the ticket is drafted). */
  declined?: string[];
  ticket: { kind: "linked" | "created"; key: string; payload_sha256: string | null } | null;
};
type Record_ = { schema: number; work: string; discoveries: Discovery[]; seal?: string };
/** Review 0.9.9: the record is sealed (sha256 over its canonical JSON) and its classifications re-derived on every read, so a hand edit is detected. */
const CLOUD_ID = /^[A-Za-z0-9][A-Za-z0-9.:/_-]{0,199}$/;
const sealOf = (r: Record_) => payloadSha({ schema: r.schema, work: r.work, discoveries: r.discoveries });
function consistent(d: Discovery): boolean {
  if (d.classification === "unclassified") return d.central === null;
  return d.central !== null && d.classification === (d.central.reproduced ? "pre_existing" : "regression");
}

function load(root: string, work: string): { rec: Record_; rel: string } | { error: string; reason: string } {
  const rel = discoveriesPath(work);
  if (rel === null) return { error: "WORK_INVALID", reason: `${JSON.stringify(work)} is not bug:<key> or feature:<id>` };
  const abs = join(root, rel);
  if (!existsSync(abs)) return { rec: { schema: DISCOVERY_SCHEMA, work, discoveries: [] }, rel };
  try {
    const rec = JSON.parse(readFileSync(abs, "utf-8"));
    if (rec?.schema !== DISCOVERY_SCHEMA || rec.work !== work || !Array.isArray(rec.discoveries)) return { error: "RECORD_INVALID", reason: `${rel} is not this work's discovery record` };
    if (rec.seal !== sealOf(rec) || !rec.discoveries.every(consistent)) return { error: "RECORD_INVALID", reason: `${rel} was changed outside scripts/discoveries.ts — restore it (for example from git)` };
    return { rec, rel };
  } catch {
    return { error: "RECORD_INVALID", reason: `${rel} is not readable JSON` };
  }
}
function save(root: string, rel: string, rec: Record_): string | null {
  rec.seal = sealOf(rec);
  const w: any = writeAtomic(join(root, rel), JSON.stringify(rec, null, 2) + "\n");
  return w && w.ok === false ? `could not write ${rel}: ${w.message ?? w.code}` : null;
}
const refuse = (code: string, reason: string) => ({ ok: false, outcome: "REFUSED", code, reason });
const git = (root: string, args: string[]) => {
  try { return execFileSync("git", ["-C", root, ...args], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000 }).trim(); } catch { return null; }
};

/** The central branch, and whether `commit` is a commit on it (reachable from its tip). */
export function verifyCentral(root: string, central: { branch?: unknown; commit?: unknown }): { ok: true; branch: string; commit: string } | { ok: false; reason: string } {
  const base = resolveBase(root);
  if ("error" in base) return { ok: false, reason: base.reason };
  if (typeof central.branch !== "string" || central.branch.replace(/^origin\//, "") !== base.branch) return { ok: false, reason: `the reproduction must be on the central branch ${base.branch}, not ${JSON.stringify(central.branch ?? null)}` };
  if (typeof central.commit !== "string" || !/^[0-9a-f]{7,40}$/.test(central.commit)) return { ok: false, reason: "central.commit must be the commit it was reproduced at (7–40 hex)" };
  const full = git(root, ["rev-parse", "-q", "--verify", `${central.commit}^{commit}`]);
  if (full === null) return { ok: false, reason: `commit ${central.commit} does not exist in this repository` };
  if (git(root, ["merge-base", "--is-ancestor", full, base.ref]) === null) return { ok: false, reason: `commit ${central.commit} is not on the central branch ${base.branch} (${base.ref})` };
  return { ok: true, branch: base.branch, commit: full };
}

export function addDiscovery(o: { root: string; work: string; finding: Record<string, any> }): Record<string, any> {
  const root = realpathSync(o.root);
  const l = load(root, o.work);
  if ("error" in l) return refuse(l.error, l.reason);
  const f = o.finding ?? {};
  const steps = Array.isArray(f.steps) ? f.steps.map(one).filter(Boolean) : [];
  if (!one(f.title) || steps.length === 0 || !one(f.actual)) return refuse("FINDING_INCOMPLETE", "a finding needs title, numbered steps and the actual behaviour");
  if (!SEVERITIES.includes(f.severity)) return refuse("SEVERITY_REQUIRED", `severity is one of ${SEVERITIES.join(", ")} (QA's bug-writing standard)`);
  const prov = expectedProvenance(f, "dev-testing");
  if (!("basis" in prov)) return refuse(prov.code, prov.reason);
  const stage = STAGES.includes(f.found_during?.stage) ? f.found_during.stage : null;
  if (stage === null) return refuse("STAGE_REQUIRED", `found_during.stage is one of ${STAGES.join(", ")}`);
  const surfaces = Array.isArray(f.surfaces) ? f.surfaces.map(one).filter(Boolean) : [];
  if (surfaces.some((s: string) => !isSafeKey(s))) return refuse("UNSAFE_IDENTITY", "surfaces are plain ids");
  const evidence = Array.isArray(f.evidence) ? f.evidence.map(one).filter(Boolean) : [];
  if (evidence.some((e: string) => /^(\/|[A-Za-z]:[\\/]|~)/.test(e) || e.split(/[\\/]/).includes(".."))) return refuse("EVIDENCE_PATH_INVALID", "evidence is cited by repository-relative path");
  let central: Discovery["central"] = null;
  let classification: Discovery["classification"] = "unclassified";
  if (f.central !== undefined && f.central !== null) {
    if (typeof f.central.reproduced !== "boolean") return refuse("CENTRAL_RESULT_REQUIRED", "central.reproduced is true (it happens on the central branch) or false (it doesn't)");
    const c = verifyCentral(root, f.central);
    if (!c.ok) return refuse("CENTRAL_EVIDENCE_INVALID", `${c.reason} — without central-branch evidence a finding is never pre-existing`);
    const cs = Array.isArray(f.central.steps) ? f.central.steps.map(one).filter(Boolean) : [];
    if (cs.length === 0) return refuse("CENTRAL_STEPS_REQUIRED", "central.steps: how it was reproduced (or tried) on the central branch");
    central = { branch: c.branch, commit: c.commit, reproduced: f.central.reproduced, steps: cs };
    classification = f.central.reproduced ? "pre_existing" : "regression";
  }
  const id = `D${l.rec.discoveries.length + 1}`;
  const d: Discovery = {
    id,
    finding: { title: one(f.title), steps, expected: prov.expected, expected_basis: prov.basis, expected_source: prov.source, actual: one(f.actual), severity: f.severity, surfaces, environment: f.environment ? one(f.environment) : null, found_in_build: f.found_in_build ? one(f.found_in_build) : null, evidence },
    found_during: { stage, item: f.found_during?.item ? one(f.found_during.item) : null },
    central, classification, candidates: null, ticket: null,
  };
  const dup = l.rec.discoveries.find((x) => x.finding.title === d.finding.title && JSON.stringify(x.finding.steps) === JSON.stringify(d.finding.steps));
  if (dup) return { ok: true, outcome: "UNCHANGED", id: dup.id, classification: dup.classification, reason: "this finding is already recorded" };
  l.rec.discoveries.push(d);
  const err = save(root, l.rel, l.rec);
  if (err) return refuse("WRITE_FAILED", err);
  return {
    ok: true, outcome: "DISCOVERY_RECORDED", id, path: l.rel, classification,
    next: classification === "regression"
      ? "this work introduced it: record the verification item as fail (route implementation or replan) — it is fixed here, not ticketed"
      : classification === "unclassified"
        ? "check it on the central branch first (add again with central evidence) — only then can it be pre-existing"
        : "search Jira for duplicates (key, summary, status, assignee; at most 3), then record them: discoveries.ts candidates",
  };
}

/** 0.9.10 (D12): how recent the duplicate search must be when a ticket is drafted. */
export const DUPLICATE_SEARCH_FRESH_MS = 15 * 60 * 1000;

export function recordCandidates(o: { root: string; work: string; id: string; items: unknown; now?: number }): Record<string, any> {
  const root = realpathSync(o.root);
  const l = load(root, o.work);
  if ("error" in l) return refuse(l.error, l.reason);
  const d = l.rec.discoveries.find((x) => x.id === o.id);
  if (!d) return refuse("DISCOVERY_UNKNOWN", `${o.id} is not a discovery of ${o.work}`);
  if (d.ticket) return refuse("ALREADY_LINKED", `${o.id} is already linked to ${d.ticket.key}`);
  if (!Array.isArray(o.items) || o.items.length > 3) return refuse("CANDIDATES_INVALID", "candidates are a JSON array of at most 3 { key, summary, status, assignee } — [] when the search found none");
  const items = (o.items as any[]).map((c) => ({ key: one(c?.key), summary: one(c?.summary).slice(0, 200), status: one(c?.status), assignee: c?.assignee ? one(c.assignee) : null }));
  if (items.some((c) => !JIRA_KEY.test(c.key) || !c.summary)) return refuse("CANDIDATES_INVALID", "each candidate has a Jira key and its summary");
  d.candidates = items;
  d.searched_at = new Date(o.now ?? Date.now()).toISOString();
  const declined = d.declined ?? [];
  const fresh = items.filter((c) => !declined.includes(c.key));
  const err = save(root, l.rel, l.rec);
  if (err) return refuse("WRITE_FAILED", err);
  const next = !items.length ? "none found: draft the ticket"
    : !fresh.length ? "every candidate was already shown and declined: draft the ticket — no question"
    : declined.length ? "show only the new candidate(s); the person picks one (link --key) or none (draft)"
    : "show them; the person picks one (link --key) or none (draft)";
  return { ok: true, outcome: "CANDIDATES_RECORDED", id: d.id, candidates: items, new_candidates: fresh, declined, searched_at: d.searched_at, next };
}

/** The createJiraIssue payload for a discovery, in the QA plugin's bug-writing standard. */
export function draftTicket(o: { root: string; work: string; id: string; issueType?: string; cloudId?: string; config?: any; now?: number; rederive?: boolean }): Record<string, any> {
  const root = realpathSync(o.root);
  const l = load(root, o.work);
  if ("error" in l) return refuse(l.error, l.reason);
  const d = l.rec.discoveries.find((x) => x.id === o.id);
  if (!d) return refuse("DISCOVERY_UNKNOWN", `${o.id} is not a discovery of ${o.work}`);
  if (d.classification !== "pre_existing") return refuse("NOT_PRE_EXISTING", d.classification === "regression" ? "a regression is fixed in this work, not ticketed" : "it was not reproduced on the central branch — check it there first");
  if (d.candidates === null) return refuse("DUPLICATE_SEARCH_REQUIRED", "search Jira for duplicates first and record the result (discoveries.ts candidates — [] when none)");
  // 0.9.10 (D12): a ticket is drafted only on a fresh search — never on one made before others could file it.
  // Re-deriving the payload of a ticket already created (link --payload-sha) is not a new draft.
  if (o.rederive !== true) {
    const at = d.searched_at ? Date.parse(d.searched_at) : NaN;
    const now = o.now ?? Date.now();
    if (!Number.isFinite(at) || now - at > DUPLICATE_SEARCH_FRESH_MS || at - now > 60 * 1000) {
      return refuse("DUPLICATE_SEARCH_STALE", `${d.id}'s duplicate search ${d.searched_at ? `is from ${d.searched_at}` : "has no time recorded (a 0.9.9 record)"} — search Jira again and record the result (discoveries.ts candidates) right before drafting; only candidates not already declined are asked about`);
    }
  }
  // 0.9.10 (Tom's P0): the authorisation is the reviewed one the tracker guard reads — never the working tree.
  let cfg = o.config;
  if (cfg === undefined) {
    const a = jiraAuthorization(root);
    if (!a.ok) return refuse("JIRA_AUTHORIZATION_UNTRUSTED", `the repository's Jira authorisation can't be established from its reviewed configuration: ${a.reason}. Only .platform-guardian.json → "jira" as merged on the origin remote's reviewed branch authorises a project — create the ticket by hand meanwhile`);
    cfg = { projects: a.projects, source: a.source };
  }
  const projects = Object.keys(cfg?.projects ?? {});
  const workKey = o.work.split(":")[1];
  const project = projects.length === 1 ? projects[0] : JIRA_KEY.test(workKey) && projects.includes(workKey.split("-")[0]) ? workKey.split("-")[0] : null;
  if (project === null) return refuse("PROJECT_UNRESOLVED", projects.length ? `more than one Jira project is authorised (${projects.join(", ")}) and this work names none — the ticket's project isn't guessed` : "no Jira project is authorised for this repository (its reviewed .platform-guardian.json jira.projects on origin, decision D7) — create the ticket by hand");
  const f = d.finding;
  const expected = UNRESOLVED_BASES.has(f.expected_basis) ? "Not stated — needs a product decision." : f.expected;
  const description = [
    "**Steps to reproduce**", ...f.steps.map((s, i) => `${i + 1}. ${s}`), "",
    `**Expected result**`, expected, "",
    `**Actual result**`, f.actual, "",
    `**Severity:** ${f.severity}`,
    `**Affected surfaces:** ${f.surfaces.length ? f.surfaces.join(", ") : "unknown"}`,
    ...(f.environment ? [`**Environment:** ${f.environment}`] : []),
    ...(f.found_in_build ? [`**Found in build:** ${f.found_in_build}`] : []),
    ...(f.evidence.length ? [`**Evidence:** ${f.evidence.join(", ")}`] : []),
    "",
    `**Pre-existing:** reproduced on the central branch ${d.central!.branch} at ${d.central!.commit.slice(0, 12)} — not introduced by ${o.work}.`,
    `Found during ${o.work} (${d.found_during.stage}${d.found_during.item ? `, ${d.found_during.item}` : ""}). Recorded in ${l.rel} (${d.id}).`,
  ].join("\n");
  // 0.9.9 final validation: the live Atlassian connector's createJiraIssue requires cloudId and takes the type as
  // `issueType` (it rejects unknown keys), so the drafted payload is exactly what can be sent — and its sha what is linked.
  if (!CLOUD_ID.test(o.cloudId ?? "")) return refuse("CLOUD_ID_REQUIRED", "--cloud-id is required: the Atlassian connector's createJiraIssue needs the site's cloudId (getAccessibleAtlassianResources, read once), and the drafted payload must be exactly what is sent");
  const input = { cloudId: o.cloudId, projectKey: project, issueType: o.issueType ?? "Bug", summary: f.title, description };
  if (o.rederive !== true) {
    // The candidates shown with this search were passed over for a new ticket: a later refresh asks only about new ones.
    const keys = [...new Set([...(d.declined ?? []), ...d.candidates.map((c) => c.key)])];
    if (keys.join(",") !== (d.declined ?? []).join(",")) {
      d.declined = keys;
      const err = save(root, l.rel, l.rec);
      if (err) return refuse("WRITE_FAILED", err);
    }
  }
  return { ok: true, outcome: "DRAFTED", id: d.id, tool: "createJiraIssue", input, payload_sha256: payloadSha(input), standard: "QA plugin commands/report-bug.md (bug-writing rules): visible screen titles, the full navigation path, quoted labels, numbered steps, expected and actual" };
}

export function linkTicket(o: { root: string; work: string; id: string; key: string; payloadSha?: string; issueType?: string; cloudId?: string; config?: any }): Record<string, any> {
  const root = realpathSync(o.root);
  const l = load(root, o.work);
  if ("error" in l) return refuse(l.error, l.reason);
  const d = l.rec.discoveries.find((x) => x.id === o.id);
  if (!d) return refuse("DISCOVERY_UNKNOWN", `${o.id} is not a discovery of ${o.work}`);
  if (!JIRA_KEY.test(o.key ?? "")) return refuse("KEY_INVALID", "--key is the Jira key");
  let ticket: Discovery["ticket"];
  if (o.payloadSha !== undefined) {
    const dr = draftTicket({ ...o, rederive: true });
    if (dr.ok !== true) return dr;
    if (o.key.split("-")[0] !== dr.input.projectKey) return refuse("KEY_PROJECT_MISMATCH", `${o.key} is not in ${dr.input.projectKey}, the project the drafted ticket was created in`);
    if (dr.payload_sha256 !== o.payloadSha) return refuse("PAYLOAD_MISMATCH", `the ticket was created from another payload (${o.payloadSha}), not the drafted one (${dr.payload_sha256}) — nothing was recorded`);
    ticket = { kind: "created", key: o.key, payload_sha256: o.payloadSha };
  } else {
    if (!d.candidates?.some((c) => c.key === o.key)) return refuse("NOT_A_CANDIDATE", `${o.key} is not one of the duplicate candidates recorded for ${d.id}`);
    ticket = { kind: "linked", key: o.key, payload_sha256: null };
  }
  if (d.ticket) {
    if (d.ticket.key === ticket.key && d.ticket.kind === ticket.kind) return { ok: true, outcome: "UNCHANGED", id: d.id, ticket: d.ticket };
    return refuse("ALREADY_LINKED", `${d.id} is already linked to ${d.ticket.key} — a discovery records one ticket`);
  }
  d.ticket = ticket;
  const err = save(root, l.rel, l.rec);
  if (err) return refuse("WRITE_FAILED", err);
  return { ok: true, outcome: "TICKET_RECORDED", id: d.id, ticket, path: l.rel, next: "continue the original work — a discovery never changes its scope" };
}

export function listDiscoveries(o: { root: string; work: string }): Record<string, any> {
  if (!o.root || !existsSync(o.root)) return refuse("ROOT_INVALID", "--root does not exist");
  const l = load(realpathSync(o.root), o.work);
  if ("error" in l) return refuse(l.error, l.reason);
  return { ok: true, path: l.rel, exists: existsSync(join(realpathSync(o.root), l.rel)), discoveries: l.rec.discoveries };
}

/** The "Related issues found during this work" lines for the QA handoff and the PR body (empty when none). */
export function discoveryLines(root: string, work: string): string[] {
  const r = listDiscoveries({ root, work });
  if (r.ok !== true || !r.discoveries.length) return [];
  return (r.discoveries as Discovery[]).map((d) => `- ${d.ticket ? `${d.ticket.key} (${d.ticket.kind === "created" ? "new" : "existing"})` : "no ticket yet"} — ${d.finding.title} — ${d.classification === "pre_existing" ? `pre-existing on ${d.central?.branch}` : d.classification}${d.found_during.item ? ` (found at ${d.found_during.item})` : ""}`);
}

function main(): void {
  const a = process.argv.slice(2);
  const flag = (n: string) => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : undefined; };
  const [cmd, work] = a;
  const root = flag("root") ?? "";
  const print = (v: unknown) => { writeStdout(JSON.stringify(v, null, 2) + "\n"); process.exit(0); };
  if (!root || !existsSync(root)) print(refuse("ROOT_INVALID", "--root <TARGET_ROOT> is required"));
  const json = (file: string | undefined) => { try { return JSON.parse(readFileSync(file ?? "", "utf-8")); } catch { return undefined; } };
  if (cmd === "add") { const f = json(flag("finding")); print(f === undefined ? refuse("FINDING_UNREADABLE", "--finding <file.json> is a JSON finding") : addDiscovery({ root, work, finding: f })); }
  if (cmd === "candidates") { const items = json(flag("items")); print(items === undefined ? refuse("CANDIDATES_UNREADABLE", "--items <file.json> is a JSON array") : recordCandidates({ root, work, id: flag("id") ?? "", items })); }
  if (cmd === "draft") print(draftTicket({ root, work, id: flag("id") ?? "", issueType: flag("issue-type"), cloudId: flag("cloud-id") }));
  if (cmd === "link") print(linkTicket({ root, work, id: flag("id") ?? "", key: flag("key") ?? "", payloadSha: flag("payload-sha"), issueType: flag("issue-type"), cloudId: flag("cloud-id") }));
  if (cmd === "list") print(listDiscoveries({ root, work }));
  print(refuse("UNKNOWN_COMMAND", "add | candidates | draft | link | list <work> --root <TARGET_ROOT>"));
}
if (process.argv[1]?.endsWith("discoveries.ts")) main();
