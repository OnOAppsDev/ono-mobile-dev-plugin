/**
 * bug-work-plan.ts
 *
 * Bug Development Flow, Step 2: the `bug-work-plan` planning document (v1) — one plan per
 * bug, at `docs/bugs/<bug_key>/bug-work-plan.md` in the target repository. This module is
 * its structural contract: it reads a plan and reports whether it has the v1 shape — the
 * frontmatter identity, the eleven fixed sections in order, the required Fix Design and
 * Verification Strategy labels, the cycle-1 task table, and any appended fix cycles — plus
 * the body and section fingerprints later steps bind to. See docs/bug-work-plan-contract.md.
 *
 * It is built on the planning-document framework, not beside it:
 *   - frontmatter        readFrontmatter / splitDocument      (migrate-planning-doc.ts)
 *   - body fingerprint   fingerprintBody                      (migrate-planning-doc.ts)
 *   - section anchors    sectionFingerprints / slugify        (task-resume.ts)
 *   - task rows          fingerprintRow, the Task Breakdown's columns (task-state.ts)
 *   - bug identity       isSafeKey and the intake key rule    (bug-intake.ts)
 * Version detection and migration stay with scripts/migrate-planning-doc.ts.
 *
 * Read-only and deterministic: it generates nothing, approves nothing and writes nothing.
 *
 * Always exits 0 and prints one JSON object; callers branch on `ok`.
 *
 *   node --no-warnings scripts/bug-work-plan.ts validate <path>
 */

import { readFileSync, existsSync, realpathSync } from "fs";
import { CURRENT_SCHEMA_VERSION, fingerprintBody, readFrontmatter, splitDocument } from "./migrate-planning-doc.ts";
import { filesFromCell, sectionFingerprints, slugify } from "./task-resume.ts";
import { fingerprintRow, readDependsOn } from "./task-state.ts";
import { DEV_ORIGINS, isSafeKey } from "./bug-intake.ts";
import { writeStdout } from "./write-output.ts";
import { planHeadings } from "./plan-sections.ts";

export const BUG_WORK_PLAN_KIND = "bug-work-plan";
export const BUG_WORK_PLAN_VERSION = CURRENT_SCHEMA_VERSION[BUG_WORK_PLAN_KIND];

/** The fixed body layout, in order. Identity lives in frontmatter, never in a section. */
export const BUG_WORK_PLAN_SECTIONS = [
  "Reproduction Evidence",
  "Observed vs Expected",
  "Affected Capability & Surfaces",
  "Root Cause",
  "Blast Radius",
  "Fix Design",
  "Verification Strategy",
  "Tasks",
  "Fix Cycles",
  "Repo Knowledge Reference",
  "Open Questions",
] as const;

/** The frontmatter keys, in the template's order. */
export const BUG_WORK_PLAN_FIELDS = [
  "doc_schema_version",
  "work_type",
  "bug_key",
  "qa_bug_id",
  "external_ref",
  "origin",
  "found_in_build",
  "platform",
  "device_type",
  "surfaces",
  "capability",
  "related_feature",
  "bug_evidence_fingerprint",
  "fix_cycle",
  "repo_knowledge_status",
  "repo_knowledge_schema",
  "repo_knowledge_fingerprint",
  "repo_knowledge_freshness",
  "repo_knowledge_reused",
  "repo_knowledge_derived",
  "author",
  "status",
  "approved_by",
  "approved_fingerprint",
  "approved_cycle",
  "date",
] as const;

/**
 * Keys a plan must carry explicitly — nullable ones as the bare `null`. `fix_cycle` defaults
 * to 1 when absent. `repo_knowledge_*` belong to the repo-knowledge-consumer skill, and
 * `author` and `date` to the generator; neither is validated here.
 */
const REQUIRED_FIELDS = [
  "doc_schema_version", "work_type", "bug_key", "qa_bug_id", "external_ref", "origin", "found_in_build", "platform", "device_type",
  "surfaces", "capability", "related_feature", "bug_evidence_fingerprint", "status", "approved_by", "approved_fingerprint", "approved_cycle",
];
const NULLABLE = new Set(["qa_bug_id", "external_ref", "found_in_build", "capability", "related_feature", "approved_by", "approved_fingerprint", "approved_cycle"]);
const ID_FIELDS = ["bug_key", "qa_bug_id", "external_ref", "found_in_build", "capability", "related_feature"];

/** The Task Breakdown's row schema, verbatim — templates/task-breakdown-template.md. */
export const TASK_COLUMNS = ["id", "description", "platform", "files touched", "depends-on", "size", "acceptance criteria"] as const;

export const FIX_DESIGN_LABELS = ["Root-cause fix", "Minimal change surface", "Affected files / areas", "Non-goals", "No unrelated refactoring", "Risks"] as const;
export const VERIFICATION_LABELS = ["Reproduction path", "Developer Testing", "Regression test", "Affected surfaces", "QA re-test", "Verification debt"] as const;
/**
 * What every appended fix cycle records (Bug Development Flow, Step 8). The first five come from
 * QA's failed re-test; the rest are the cycle's analysis — what changes and how it is verified.
 * No tool could produce a cycle before Step 8, so tightening this list kept bug-work-plan@1.
 */
export const CYCLE_LABELS = [
  "Failed build",
  "Failed surfaces",
  "Failed re-test evidence",
  "QA notes",
  "Previous fix claim",
  "Why the previous fix was insufficient",
  "Fix-design delta",
  "New risks",
  "Changed non-goals",
  "Changed affected files / areas",
  "Verification delta",
] as const;

/**
 * 0.9.5 (DEV-21): a fix cycle a developer opened — a material replan after implementation began,
 * before any hand-off to QA — rather than QA's verified reopen. It carries every cycle label, the
 * five QA labels with fixed developer values, plus who decided the replan. The fixed
 * `Failed build` value never equals a build id, so QA reopen matching never mistakes it for a
 * cycle that answers a failed build.
 */
export const DEVELOPER_FAILED_BUILD = "none — developer replan (not handed to QA)";
export const DEVELOPER_CYCLE_LABEL = "Replan decided by";
/** Optional on a cycle: the disclosed approved-history limitation (bug-transition.ts accept-unverified-history). */
export const HISTORY_INTEGRITY_LABEL = "History integrity";
/** Optional, repeatable: work explicitly incorporated from a closed bug (bug-transition.ts transfer). */
const INCORPORATED = /^\s*(?:[-*]\s+)?\*\*Incorporated from (bug:[A-Za-z0-9][A-Za-z0-9._-]{0,63}):\*\*(.*)$/gm;

const QA_ORIGINS = ["qa-execution", "qa-standalone"];
const ORIGINS = [...QA_ORIGINS, ...DEV_ORIGINS];
const PLATFORMS = ["react-native", "react", "ios", "android"];
const DEVICE_TYPES = ["mobile", "tv"];
const STATUSES = ["draft", "approved"];
const SHA256 = /^sha256:[0-9a-f]{64}$/;
const POSITIVE = /^[1-9][0-9]*$/;

/** Where a bug's plan lives in the target repository; null for a key that is not safe as a path. */
/**
 * 0.9.5 (DEV-26). A labelled item with everything nested under it: the text after `**Label:**`
 * plus every following line indented deeper than the label's own line (nested bullets, wrapped
 * text), up to the next line at the label's level or shallower. Nested lines keep their indentation
 * relative to the label, so a list stays a list. null when the label is absent.
 */
export const labelledBlock = (text: string, label: string): string | null => {
  const esc = label.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const lines = text.split(/\r?\n/);
  const head = new RegExp(`^(\\s*)(?:[-*]\\s+)?\\*\\*${esc}:\\*\\*(.*)$`);
  const at = lines.findIndex((l) => head.test(l));
  if (at < 0) return null;
  const m = head.exec(lines[at]) as RegExpExecArray;
  const base = m[1].replace(/\t/g, "    ").length;
  const out = [m[2].trim()];
  const nested: string[] = [];
  for (let k = at + 1; k < lines.length; k++) {
    const l = lines[k].replace(/\t/g, "    ");
    if (l.trim() === "") {
      nested.push("");
      continue;
    }
    const ind = l.length - l.trimStart().length;
    if (ind <= base) break;
    nested.push(l);
  }
  while (nested.length && nested[nested.length - 1] === "") nested.pop();
  const cut = Math.min(...nested.filter((l) => l !== "").map((l) => l.length - l.trimStart().length));
  for (const l of nested) out.push(l === "" ? "" : l.slice(Number.isFinite(cut) ? cut : 0).trimEnd());
  return out.join("\n").trim();
};

export function bugWorkPlanPath(bugKey: string): string | null {
  return isSafeKey(bugKey) ? `docs/bugs/${bugKey}/bug-work-plan.md` : null;
}

export interface PlanTask {
  id: string;
  cycle: number;
  fingerprint: string;
  depends_on: string[];
  platform: string;
  /** The row's `files touched`, as written (0.9.5, for transfer coverage). */
  files: string[];
}

/** Work a cycle explicitly incorporates from a closed bug (0.9.5, DEV-22 transfer coverage). */
export interface Incorporation {
  cycle: number;
  source: string;
  behaviour: string;
  files: string[];
  tasks: string[];
}

export interface PlanCycle {
  cycle: number;
  anchor: string;
  failed_build: string;
  failed_surfaces: string[];
  failed_retest_evidence: string;
  qa_notes: string;
  previous_fix_claim: string;
  why_insufficient: string;
  fix_design_delta: string;
  new_risks: string;
  changed_non_goals: string;
  changed_affected_files: string;
  verification_delta: string;
  tasks: PlanTask[];
  /** `qa` — QA's verified reopen; `developer` — a developer replan (0.9.5). */
  kind: "qa" | "developer";
  replan_decided_by: string | null;
  history_integrity: string | null;
}

type Problem = { code: string; message: string };

/* ----------------------------------------------------------------- body */

interface Heading {
  level: number;
  text: string;
  line: number;
}

/**
 * Headings exactly as sectionFingerprints sees them: code fences are skipped, nothing else.
 * DEV-47.2: the one heading grammar, shared with every section reader (plan-sections.ts).
 */
function headings(lines: string[]): Heading[] {
  return planHeadings(lines);
}

/** The text of a labelled line — `- **Label:** text` — or null when absent. */
function labelled(text: string, label: string): string | null {
  const esc = label.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const m = new RegExp(`^\\s*(?:[-*]\\s+)?\\*\\*${esc}:\\*\\*(.*)$`, "m").exec(text);
  return m ? m[1].trim() : null;
}

function requireLabels(text: string, labels: readonly string[], where: string, problems: Problem[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const label of labels) {
    const v = labelled(text, label);
    if (v === null || v === "") problems.push({ code: "LABEL_MISSING", message: `${where} must state "**${label}:**" with content` });
    else out[label] = v;
  }
  return out;
}

const cellsOf = (line: string): string[] => {
  let l = line.trim();
  if (l.startsWith("|")) l = l.slice(1);
  if (l.endsWith("|")) l = l.slice(0, -1);
  return l.split("|").map((c) => c.trim());
};

/** `—`, `-`, `none` and an empty cell mean no dependencies — the Task Breakdown's rule. */
function dependsOn(cell: string): string[] {
  // 0.9.9 (dependency integrity): the same reader as task state (ranges expanded), and an unreadable part
  // is kept as written, so the TASK_DEPENDENCY rule below refuses it — never dropped.
  const d = readDependsOn(cell);
  return [...d.ids, ...d.problems.map((p) => /^"([^"]*)"/.exec(p)?.[1] ?? p)];
}

/** Exactly one task table in the Task Breakdown's schema, with at least one row, ids for its cycle. */
function taskTable(lines: string[], cycle: number, where: string, platform: string | null, problems: Problem[]): PlanTask[] {
  const starts = lines.flatMap((l, i) => (l.trim().startsWith("|") && !(lines[i - 1] ?? "").trim().startsWith("|") ? [i] : []));
  if (starts.length !== 1) {
    problems.push({ code: "TASK_TABLE", message: `${where} must hold exactly one task table (found ${starts.length})` });
    return [];
  }
  const start = starts[0];
  const header = cellsOf(lines[start]).map((c) => c.toLowerCase());
  if (header.join("|") !== TASK_COLUMNS.join("|") || !/^\|(\s*:?-+:?\s*\|)+$/.test((lines[start + 1] ?? "").trim())) {
    problems.push({ code: "TASK_TABLE", message: `${where}'s task table must use the Task Breakdown columns: ${TASK_COLUMNS.join(" | ")}` });
    return [];
  }
  const idRule = cycle === 1 ? /^T[1-9][0-9]*$/ : new RegExp(`^C${cycle}-T[1-9][0-9]*$`);
  const tasks: PlanTask[] = [];
  for (let i = start + 2; i < lines.length && lines[i].trim().startsWith("|"); i++) {
    const c = cellsOf(lines[i]);
    if (c.length !== TASK_COLUMNS.length) {
      problems.push({ code: "TASK_TABLE", message: `${where}: a task row has ${c.length} cells, not ${TASK_COLUMNS.length}` });
      continue;
    }
    const [id, , rowPlatform, , deps] = c;
    if (!idRule.test(id)) problems.push({ code: "TASK_ID", message: `${where}: task id "${id}" is not ${cycle === 1 ? "T<n>" : `C${cycle}-T<n>`}` });
    if (platform !== null && rowPlatform !== platform) problems.push({ code: "TASK_PLATFORM", message: `${where}: task ${id} carries platform "${rowPlatform}", not the plan's "${platform}"` });
    tasks.push({ id, cycle, fingerprint: fingerprintRow(lines[i]), depends_on: dependsOn(deps), platform: rowPlatform, files: filesFromCell(c[3]).map((f) => f.replace(/^\.\//, "")) });
  }
  if (tasks.length === 0) problems.push({ code: "TASK_TABLE", message: `${where}'s task table has no rows` });
  return tasks;
}

/* ---------------------------------------------------------------- validate */

export function validateBugWorkPlan(buf: Buffer): Record<string, any> {
  const problems: Problem[] = [];
  const split = splitDocument(buf);
  const fm = readFrontmatter(buf);
  if ("error" in split || fm === null) {
    return { ok: false, kind: BUG_WORK_PLAN_KIND, version: BUG_WORK_PLAN_VERSION, errors: [{ code: "NO_FRONTMATTER", message: "no recognizable frontmatter block" }] };
  }

  /* frontmatter */
  const v = fm.values;
  const has = (k: string) => fm.keys.includes(k);
  const val = (k: string): string | null => (v[k] === undefined || v[k].trim() === "" || v[k].trim() === "null" ? null : v[k].trim());
  if ((v.doc_schema_version ?? "").trim() !== String(BUG_WORK_PLAN_VERSION)) {
    problems.push({ code: "SCHEMA_VERSION", message: `doc_schema_version must be ${BUG_WORK_PLAN_VERSION}` });
  }
  if ((v.work_type ?? "").trim() !== "bug") problems.push({ code: "WORK_TYPE", message: "work_type must be bug" });
  for (const k of REQUIRED_FIELDS) {
    if (k === "doc_schema_version" || k === "work_type") continue;
    const explicit = has(k) && v[k].trim() !== "";
    if (!explicit) problems.push({ code: "MISSING_FIELD", message: `${k} is required${NULLABLE.has(k) ? " (write null when it does not apply)" : ""}` });
    else if (!NULLABLE.has(k) && val(k) === null && k !== "surfaces") problems.push({ code: "MISSING_FIELD", message: `${k} is required and cannot be null` });
  }
  for (const k of ID_FIELDS) {
    const x = val(k);
    if (x !== null && !isSafeKey(x)) problems.push({ code: "INVALID_FIELD", message: `${k} "${x}" is not a safe id` });
  }
  const origin = val("origin");
  if (origin !== null && !ORIGINS.includes(origin)) problems.push({ code: "INVALID_FIELD", message: `origin must be one of ${ORIGINS.join(", ")}` });
  const platform = val("platform");
  if (platform !== null && !PLATFORMS.includes(platform)) problems.push({ code: "INVALID_FIELD", message: `platform must be one of ${PLATFORMS.join(", ")}` });
  const device = val("device_type");
  if (device !== null && !DEVICE_TYPES.includes(device)) problems.push({ code: "INVALID_FIELD", message: `device_type must be one of ${DEVICE_TYPES.join(", ")}` });
  const surfacesRaw = (v.surfaces ?? "").trim();
  const surfacesMatch = /^\[(.*)\]$/.exec(surfacesRaw);
  const surfaces = surfacesMatch ? surfacesMatch[1].split(",").map((s) => s.trim()).filter(Boolean) : [];
  if (has("surfaces") && (!surfacesMatch || surfaces.some((s) => !isSafeKey(s)))) problems.push({ code: "INVALID_FIELD", message: "surfaces must be a list of surface ids, e.g. [android] or []" });
  const fingerprint = val("bug_evidence_fingerprint");
  if (fingerprint !== null && !SHA256.test(fingerprint)) problems.push({ code: "INVALID_FIELD", message: "bug_evidence_fingerprint must be sha256:<64 lowercase hex>" });
  const status = val("status");
  if (status !== null && !STATUSES.includes(status)) problems.push({ code: "INVALID_FIELD", message: `status must be one of ${STATUSES.join(", ")}` });
  const fixCycleRaw = has("fix_cycle") ? v.fix_cycle.trim() : "1";
  if (!POSITIVE.test(fixCycleRaw)) problems.push({ code: "INVALID_FIELD", message: "fix_cycle must be a positive integer" });
  const approvedFp = val("approved_fingerprint");
  if (approvedFp !== null && !SHA256.test(approvedFp)) problems.push({ code: "INVALID_FIELD", message: "approved_fingerprint must be null or sha256:<64 lowercase hex>" });
  const approvedCycle = val("approved_cycle");
  if (approvedCycle !== null && !POSITIVE.test(approvedCycle)) problems.push({ code: "INVALID_FIELD", message: "approved_cycle must be null or a positive integer" });

  // The intake identity rule: the QA id, else the external ref, else a generated DEV key.
  const bugKey = val("bug_key");
  const qaId = val("qa_bug_id");
  const ext = val("external_ref");
  if (origin !== null && QA_ORIGINS.includes(origin) && qaId === null) problems.push({ code: "IDENTITY_MISMATCH", message: `a ${origin} bug needs its qa_bug_id` });
  if (origin !== null && !QA_ORIGINS.includes(origin) && qaId !== null) problems.push({ code: "IDENTITY_MISMATCH", message: `a ${origin} bug has no qa_bug_id` });
  if (origin === "external" && ext === null) problems.push({ code: "IDENTITY_MISMATCH", message: "an external bug needs its external_ref" });
  if (bugKey !== null) {
    const expected = qaId ?? ext;
    if (expected !== null ? bugKey !== expected : !/^DEV-[0-9a-f]{8}$/.test(bugKey)) {
      problems.push({ code: "IDENTITY_MISMATCH", message: `bug_key must be ${expected !== null ? `"${expected}" (${qaId !== null ? "the QA id" : "the external ref"})` : "DEV-<8 hex> when there is no QA id or external ref"}` });
    }
  }

  /* body: the fixed sections */
  const body = split.body.toString("utf-8");
  const lines = body.split("\n");
  const heads = headings(lines);
  const known = new Set<string>(BUG_WORK_PLAN_SECTIONS);
  for (const h of heads) {
    if (h.level === 1 || (h.level === 2 && !known.has(h.text))) problems.push({ code: "SECTION_UNEXPECTED", message: `unexpected section "${h.text}" — the body is exactly: ${BUG_WORK_PLAN_SECTIONS.join(", ")}` });
  }
  const h2 = heads.filter((h) => h.level === 2 && known.has(h.text));
  for (const s of BUG_WORK_PLAN_SECTIONS) {
    const n = h2.filter((h) => h.text === s).length;
    if (n === 0) problems.push({ code: "SECTION_MISSING", message: `required section "${s}" is missing` });
    if (n > 1) problems.push({ code: "SECTION_DUPLICATE", message: `section "${s}" appears ${n} times` });
  }
  const order = [...new Map(h2.map((h) => [h.text, h])).values()].map((h) => BUG_WORK_PLAN_SECTIONS.indexOf(h.text as any));
  if (order.some((x, i) => i > 0 && x < order[i - 1])) problems.push({ code: "SECTION_ORDER", message: `sections must appear in order: ${BUG_WORK_PLAN_SECTIONS.join(", ")}` });
  const seen = new Map<string, number>();
  for (const h of heads) seen.set(slugify(h.text), (seen.get(slugify(h.text)) ?? 0) + 1);
  for (const [slug, n] of seen) if (n > 1 && !h2.some((h) => slugify(h.text) === slug)) problems.push({ code: "ANCHOR_COLLISION", message: `anchor #${slug} is not unique` });

  const sectionLines = (name: string): string[] => {
    const h = h2.find((x) => x.text === name);
    if (!h) return [];
    const next = heads.find((x) => x.line > h.line && x.level <= 2);
    return lines.slice(h.line + 1, next ? next.line : lines.length);
  };

  requireLabels(sectionLines("Fix Design").join("\n"), FIX_DESIGN_LABELS, "Fix Design", problems);
  requireLabels(sectionLines("Verification Strategy").join("\n"), VERIFICATION_LABELS, "Verification Strategy", problems);

  /* cycle 1: the Tasks section */
  const tasks: PlanTask[] = h2.some((h) => h.text === "Tasks") ? taskTable(sectionLines("Tasks"), 1, "Tasks", platform, problems) : [];

  /* later cycles: ### Cycle <n> under Fix Cycles */
  const cycles: PlanCycle[] = [];
  const fc = h2.find((h) => h.text === "Fix Cycles");
  if (fc) {
    const end = heads.find((x) => x.line > fc.line && x.level <= 2)?.line ?? lines.length;
    const subs = heads.filter((h) => h.line > fc.line && h.line < end && h.level === 3);
    subs.forEach((h, i) => {
      const m = /^Cycle ([1-9][0-9]*)$/.exec(h.text);
      const expected = i + 2;
      if (!m || Number(m[1]) !== expected) {
        problems.push({ code: "CYCLE_SEQUENCE", message: `Fix Cycles holds only "### Cycle <n>" subsections, consecutive from 2 — expected "Cycle ${expected}", found "${h.text}"` });
        return;
      }
      const n = Number(m[1]);
      const text = lines.slice(h.line + 1, subs[i + 1]?.line ?? end);
      const where = `Cycle ${n}`;
      const before = problems.length;
      const got = requireLabels(text.join("\n"), CYCLE_LABELS, where, problems);
      for (const p of problems.slice(before)) p.code = "CYCLE_LABEL";
      const cycleTasks = taskTable(text, n, where, platform, problems);
      tasks.push(...cycleTasks);
      const joined = text.join("\n");
      const decidedBy = labelled(joined, DEVELOPER_CYCLE_LABEL);
      const developerBuild = (got["Failed build"] ?? "").replace(/`/g, "") === DEVELOPER_FAILED_BUILD;
      if (decidedBy !== null && (decidedBy === "" || !developerBuild)) {
        problems.push({ code: "CYCLE_LABEL", message: `${where}: a developer cycle states "**${DEVELOPER_CYCLE_LABEL}:**" with content and "**Failed build:** ${DEVELOPER_FAILED_BUILD}"` });
      }
      if (decidedBy === null && developerBuild) {
        problems.push({ code: "CYCLE_LABEL", message: `${where}: "${DEVELOPER_FAILED_BUILD}" is a developer cycle's value — it needs "**${DEVELOPER_CYCLE_LABEL}:**"` });
      }
      cycles.push({
        cycle: n,
        anchor: slugify(h.text),
        failed_build: (got["Failed build"] ?? "").replace(/`/g, ""),
        failed_surfaces: (got["Failed surfaces"] ?? "").replace(/`/g, "").split(",").map((s) => s.trim()).filter(Boolean),
        failed_retest_evidence: got["Failed re-test evidence"] ?? "",
        qa_notes: got["QA notes"] ?? "",
        previous_fix_claim: got["Previous fix claim"] ?? "",
        why_insufficient: got["Why the previous fix was insufficient"] ?? "",
        fix_design_delta: got["Fix-design delta"] ?? "",
        new_risks: got["New risks"] ?? "",
        changed_non_goals: got["Changed non-goals"] ?? "",
        changed_affected_files: got["Changed affected files / areas"] ?? "",
        verification_delta: got["Verification delta"] ?? "",
        tasks: cycleTasks,
        kind: decidedBy !== null ? "developer" : "qa",
        replan_decided_by: decidedBy,
        history_integrity: labelled(joined, HISTORY_INTEGRITY_LABEL),
      });
    });
  }
  const latest = 1 + cycles.length;
  if (POSITIVE.test(fixCycleRaw) && Number(fixCycleRaw) !== latest) {
    problems.push({ code: "FIX_CYCLE_MISMATCH", message: `fix_cycle is ${fixCycleRaw}, but the plan's latest cycle is ${latest}` });
  }

  /* task ids and dependencies across the plan */
  const ids = new Map<string, number>();
  for (const t of tasks) {
    if (ids.has(t.id)) problems.push({ code: "TASK_DUPLICATE", message: `task id ${t.id} appears more than once` });
    ids.set(t.id, t.cycle);
  }
  for (const t of tasks) {
    for (const d of t.depends_on) {
      const c = ids.get(d);
      if (d === t.id) problems.push({ code: "TASK_DEPENDENCY", message: `task ${t.id} depends on itself` });
      else if (c === undefined || c > t.cycle) problems.push({ code: "TASK_DEPENDENCY", message: `task ${t.id} depends on ${d}, which is not a task of this or an earlier cycle` });
    }
  }
  // 0.9.9 (dependency integrity, review): a cycle would leave every task in it refused at the gate forever.
  {
    const graph = new Map(tasks.map((t) => [t.id, t.depends_on.filter((d) => d !== t.id && ids.has(d))]));
    const mark = new Map<string, "visiting" | "done">();
    const found = new Set<string>();
    const visit = (id: string, path: string[]): void => {
      const m = mark.get(id);
      if (m === "done") return;
      if (m === "visiting") { found.add([...path.slice(path.indexOf(id)), id].join(" → ")); return; }
      mark.set(id, "visiting");
      for (const d of graph.get(id) ?? []) visit(d, [...path, id]);
      mark.set(id, "done");
    };
    for (const id of graph.keys()) visit(id, []);
    for (const c of found) problems.push({ code: "TASK_DEPENDENCY", message: `dependency cycle: ${c}` });
  }

  /* work incorporated from a closed bug: cycle 1 states it in Fix Design, cycle n in its block */
  const incorporations: Incorporation[] = [];
  const scan = (text: string, cycle: number) => {
    for (const m of text.matchAll(INCORPORATED)) {
      const rest = m[2].trim();
      const parts = rest.split(/\s+—\s+/);
      const behaviour = parts[0] ?? "";
      const files = filesFromCell(/^files:\s*(.*)$/i.exec(parts.find((x) => /^files:/i.test(x)) ?? "")?.[1]).map((f) => f.replace(/^\.\//, ""));
      const tids = (/^tasks:\s*(.*)$/i.exec(parts.find((x) => /^tasks:/i.test(x)) ?? "")?.[1] ?? "").split(/[,\s]+/).map((x) => x.replace(/`/g, "").trim()).filter(Boolean);
      const where = cycle === 1 ? "Fix Design" : `Cycle ${cycle}`;
      if (behaviour === "" || files.length === 0 || tids.length === 0) {
        problems.push({ code: "INCORPORATION_INVALID", message: `${where}: "**Incorporated from ${m[1]}:**" states the behaviour, then "— files: …", then "— tasks: …"` });
        continue;
      }
      for (const t of tids) {
        const task = tasks.find((x) => x.id === t);
        if (!task || task.cycle !== cycle) problems.push({ code: "INCORPORATION_INVALID", message: `${where}: incorporated work names ${t}, which is not a task of this cycle` });
        else for (const f of files) if (!task.files.includes(f)) problems.push({ code: "INCORPORATION_INVALID", message: `${where}: ${t} does not list ${f} in its files touched` });
      }
      incorporations.push({ cycle, source: m[1], behaviour, files, tasks: tids });
    }
  };
  scan(sectionLines("Fix Design").join("\n"), 1);
  if (fc) {
    const end = heads.find((x) => x.line > fc.line && x.level <= 2)?.line ?? lines.length;
    const subs = heads.filter((h) => h.line > fc.line && h.line < end && h.level === 3);
    subs.forEach((h, i) => {
      const m = /^Cycle ([1-9][0-9]*)$/.exec(h.text);
      if (m) scan(lines.slice(h.line + 1, subs[i + 1]?.line ?? end).join("\n"), Number(m[1]));
    });
  }

  return {
    ok: problems.length === 0,
    kind: BUG_WORK_PLAN_KIND,
    version: BUG_WORK_PLAN_VERSION,
    errors: problems,
    frontmatter: {
      doc_schema_version: Number(v.doc_schema_version) || null,
      work_type: val("work_type"),
      bug_key: bugKey,
      qa_bug_id: qaId,
      external_ref: ext,
      origin,
      found_in_build: val("found_in_build"),
      platform,
      device_type: device,
      surfaces,
      capability: val("capability"),
      related_feature: val("related_feature"),
      bug_evidence_fingerprint: fingerprint,
      fix_cycle: POSITIVE.test(fixCycleRaw) ? Number(fixCycleRaw) : null,
      status,
      approved_by: val("approved_by"),
      approved_fingerprint: approvedFp,
      approved_cycle: approvedCycle !== null && POSITIVE.test(approvedCycle) ? Number(approvedCycle) : null,
    },
    sections: h2.map((h) => ({ heading: h.text, anchor: slugify(h.text) })),
    tasks,
    cycles,
    incorporations,
    body_fingerprint: fingerprintBody(buf),
    section_fingerprints: sectionFingerprints(body),
  };
}

/* --------------------------------------------------------------------- CLI */

function main(): void {
  const [cmd, path] = process.argv.slice(2);
  const print = (o: unknown): never => {
    writeStdout(JSON.stringify(o, null, 2) + "\n");
    process.exit(0);
  };
  const refuse = (code: string, message: string) => print({ ok: false, kind: BUG_WORK_PLAN_KIND, version: BUG_WORK_PLAN_VERSION, errors: [{ code, message }] });
  if (cmd !== "validate") refuse("UNKNOWN_COMMAND", "usage: bug-work-plan.ts validate <path>");
  if (!path || !existsSync(path)) refuse("UNREADABLE", `file not found: ${path ?? ""}`);
  print(validateBugWorkPlan(readFileSync(path)));
}

const invokedDirectly = typeof process !== "undefined" && process.argv[1] !== undefined && /bug-work-plan\.ts$/.test(realpathSync(process.argv[1]));
if (invokedDirectly) main();
