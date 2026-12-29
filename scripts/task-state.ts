/**
 * task-state.ts
 *
 * Deterministic per-task lifecycle store for `/implement-task` (SHARED-004).
 * See docs/task-state-contract.md for the schema, the states, the trust levels and
 * the fingerprint normalization this file implements.
 *
 * This is the ONLY component in the plugin that reads or writes
 * `<TARGET_ROOT>/docs/tasks/{FEATURE}-task-state.json`. Commands receive its
 * normalized output and never touch the file themselves, so the contract lives in
 * exactly one place.
 *
 * Two properties matter most, and both are boundary conditions rather than features:
 *
 *   1. It never blocks a command. An absent, malformed, invalid or too-new file
 *      degrades to `unknown` for every task and the caller falls back to asking a
 *      human — exactly the behaviour that existed before this store did.
 *   2. A terminal `complete` cannot be recorded without verification evidence. The
 *      writer refuses it structurally rather than trusting the caller's prose, the
 *      same posture PROTECTED_KEYS takes in migrate-planning-doc.ts.
 *
 * Deterministic and clock-free by construction: no clock is read and no randomness is
 * used. "When, and by whom" is answered by Git. The caller supplies HEAD; this script
 * never shells out to git.
 *
 * ENG-003 adds the execution record behind a deterministic resume: an in-progress record
 * carries an `execution` block (baseline, context, plan, checkpoints, validations), the
 * shared implementation methodology appends checkpoints to it for the active run, and
 * `resume` evaluates it against the repository. The evidence itself — hashes, git state,
 * the upstream chain — is computed in scripts/task-resume.ts, which never touches this
 * file; this script remains its only reader and writer. Git is read only through that
 * module, and only to capture and verify tree state.
 *
 * Bug work (Bug Development Flow, Step 5) runs on this same store: the work id
 * `bug:<bug_key>` takes the place of the feature slug, the approved Bug Work Plan takes the
 * place of the Task Breakdown, and the state file is docs/tasks/bugs/<bug_key>.task-state.json
 * — a name no feature slug can produce. See docs/task-state-contract.md, "Bug work".
 *
 * Always exits 0 and always prints one JSON object. Callers branch on `status`.
 *
 *   node --no-warnings scripts/task-state.ts read  --root <dir> --feature <slug> [--breakdown <path>]
 *   node --no-warnings scripts/task-state.ts write --root <dir> --feature <slug> --task <id>
 *                                                 --state <in-progress|complete|blocked|failed>
 *                                                 [--mode <start|resume|restart>]
 *                                                 [--breakdown <path>] [--payload <json>] [--head <sha>]
 *   node --no-warnings scripts/task-state.ts checkpoint --root <dir> --feature <slug> --task <id> --run <runId>
 *                                                 --kind <kind> --payload <json> --breakdown <path>
 *   node --no-warnings scripts/task-state.ts resume --root <dir> --feature <slug> --task <id> --breakdown <path>
 *   node --no-warnings scripts/task-state.ts abandon --root <dir> --feature <slug> --task <id> --run <runId>
 *                                                 --reason <text> --breakdown <path>
 *   node --no-warnings scripts/task-state.ts chain --root <dir> --breakdown <path>
 *   node --no-warnings scripts/task-state.ts fingerprint --file <path> [--raw]
 *   node --no-warnings scripts/task-state.ts design-fingerprint --root <dir> --file <planning doc> [--design-evidence <json>]
 *   node --no-warnings scripts/task-state.ts source-fingerprint --root <dir> --source <path|url> [--source-evidence <json>]
 *
 * chain, resume, write and checkpoint also accept --design-evidence / --source-evidence: the
 * evidence file the design- or spec-reading step saved, so an external source is judged by
 * the content actually read rather than by its URL.
 */

import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  unlinkSync,
  openSync,
  fsyncSync,
  closeSync,
  realpathSync,
} from "fs";
import { join, dirname } from "path";
import { createHash } from "crypto";
import { fingerprintBody } from "./migrate-planning-doc.ts";
import { canonicalBreakdown } from "./feature-execution.ts";
import {
  UPSTREAM_KEYS,
  BUG_UPSTREAM_KEYS,
  captureBaseline,
  chainStatus,
  changedSinceBaseline,
  currentBasis,
  basisLineEndingForms,
  designReferenceState,
  evaluateExecution,
  filesFromCell,
  fingerprintFile,
  hashRel,
  isStoreArtifact,
  latestValidations,
  loadEvidenceFile,
  normalizeRel,
  readFrontmatter,
  resolveDocs,
  rowCells,
  sourceFingerprint,
  stepFingerprint,
  taskRowsText,
  taskOwnedFiles,
  unverifiableRefs,
  upstreamArtifacts,
  validationVerdicts,
  type ExecutionBlock,
  type ExternalInput,
  type PlanStep,
  type ResumeVerdict,
} from "./task-resume.ts";
import { writeStdout } from "./write-output.ts";
import { DEFERRED_TO_BLOCK_VERIFICATION, blockOf, blockProblems, breakdownWarnings, parseExecutionBlocks } from "./execution-blocks.ts";
export { DEFERRED_TO_BLOCK_VERIFICATION };
import { evidenceRefusal, evidenceScopeProblem, inspectEvidence, summaryProblem } from "./validation-evidence.ts";

/** Highest schema version this helper understands. Pinned by docs/task-state-contract.md. */
export const CURRENT_SCHEMA_VERSION = 1;

/**
 * This plugin's version, stamped into `producedBy.version`. Held as a constant rather
 * than read from plugin.json so the helper performs no I/O beyond the state file and the
 * breakdown; `scripts/task-state.test.ts` asserts it matches .claude-plugin/plugin.json
 * so the two cannot drift. It records the version that actually wrote a record, never a
 * planned future release — a release bump is separate work.
 */
export const PLUGIN_VERSION = "0.9.10";

export const WRITABLE_STATES = ["in-progress", "complete", "blocked", "failed"] as const;
export type TaskState = (typeof WRITABLE_STATES)[number];

export type Provenance = "plugin-verified" | "human-attested";

export type ReadStatus =
  | "ok"
  | "absent"
  | "unparseable"
  | "invalid"
  | "schema-too-new"
  | "feature-mismatch";

export interface AcceptanceCriterion {
  criterion: string;
  met: boolean;
  /**
   * Bug work only (Bug Flow P1). A criterion only a person can verify — on a device, visually —
   * is recorded `{ met: false, status: "deferred_to_cycle_verification" }`: it is neither met
   * nor failed, and the fix cycle's consolidated verification (scripts/bug-verification.ts)
   * verifies it once for the whole cycle. `passed` is the same as `met: true`; `failed` blocks.
   * Feature work never defers a criterion.
   */
  status?: "passed" | "failed" | typeof DEFERRED_TO_CYCLE_VERIFICATION | typeof DEFERRED_TO_BLOCK_VERIFICATION;
}

export const DEFERRED_TO_CYCLE_VERIFICATION = "deferred_to_cycle_verification";

/**
 * 0.9.5 (DEV-27). The criteria of a plan row's `acceptance criteria` cell, in order — the one
 * splitter every reader uses (completion, the gate, verification, the QA handoff, analysis).
 * `<br>` always separates criteria. A `;` separates them only at the top level of the text: not
 * inside parentheses, brackets or backticks, and not inside an inline enumeration — between one
 * marker and the next consecutive one (`(4) … ; … (5)`), which is one item of one criterion. A `;`
 * after an enumeration's last item still separates, as before.
 */
export function splitAcceptanceCriteria(cell: string): string[] {
  const out: string[] = [];
  for (const seg of String(cell ?? "").split(/<br\s*\/?>/i)) {
    const marks: Array<{ n: number; at: number }> = [];
    const re = /(^|\s)(?:\((\d{1,2})\)|(\d{1,2})[.)])(?=\s)/g;
    for (let m; (m = re.exec(seg)) !== null; ) marks.push({ n: Number(m[2] ?? m[3]), at: m.index + m[1].length });
    const inside: Array<[number, number]> = [];
    for (let k = 0; k + 1 < marks.length; k++) if (marks[k + 1].n === marks[k].n + 1) inside.push([marks[k].at, marks[k + 1].at]);
    let depth = 0;
    let tick = false;
    let start = 0;
    for (let c = 0; c < seg.length; c++) {
      const ch = seg[c];
      if (ch === "`") tick = !tick;
      else if (tick) continue;
      else if (ch === "(" || ch === "[") depth++;
      else if ((ch === ")" || ch === "]") && depth > 0) depth--;
      else if (ch === ";" && depth === 0 && !inside.some(([a, b]) => c > a && c < b)) {
        out.push(seg.slice(start, c));
        start = c + 1;
      }
    }
    out.push(seg.slice(start));
  }
  return out.map((c) => c.trim()).filter(Boolean);
}

/**
 * Whether one recorded criterion lets a task complete: met (and not marked otherwise), or — for
 * bug work only — explicitly deferred to the cycle's consolidated verification and not met.
 */
export function criterionSettled(c: AcceptanceCriterion, bugWork: boolean, blockDeferral = false): boolean {
  if (c.met === true) return c.status === undefined || c.status === "passed";
  if (bugWork) return c.met === false && c.status === DEFERRED_TO_CYCLE_VERIFICATION;
  // 0.9.10 (D4): a feature task in a normal or trivial Execution Block defers to the block's verification.
  return blockDeferral && c.met === false && c.status === DEFERRED_TO_BLOCK_VERIFICATION;
}

export interface ValidationEntry {
  command: string;
  result: string;
}

/**
 * SHARED-014. A mechanically verifiable accessibility check. Tier is constrained to 1|2
 * by construction: Tier 3 has no representation here, so a Tier 3 "pass" is not a value
 * this type can hold. See `standards/shared/verification.md` (`VERIFY-1`).
 */
export interface AccessibilityCheck {
  ruleId: string;
  tier: 1 | 2;
  result: "pass" | "fail";
  evidence?: string;
}

/**
 * SHARED-014. Accessibility as a recorded completion dimension.
 *
 * `applicable: false` is a positive statement with a required reason — a TV task, or a
 * task that touches no accessibility-relevant surface. It is NOT what an absent block
 * means: absence reads as `notRecorded` (see `accessibilityStatus`), never as a pass and
 * never as "not applicable".
 */
export interface AccessibilityBlock {
  applicable: boolean;
  reason: string | null;
  deviceType: string | null;
  standardIds: string[];
  checks: AccessibilityCheck[];
  /**
   * 0.9.5 (DEV-29). The implementer's statement, after inspecting the repository's validation
   * tooling, that no mechanical accessibility check exists for this change. It never substitutes
   * for a check that exists, and the helper does not — cannot — prove the absence; it only makes
   * the statement explicit and requires every cited rule to be owed to QA as pending debt.
   */
  noMechanicalCheck?: { reason: string };
}

/**
 * SHARED-014. Generic verification debt: an obligation the plugin cannot discharge.
 *
 * Deliberately domain-tagged rather than accessibility-specific — performance, battery
 * and device-capability domains are expected to use the same field without a migration.
 * SHARED-014 populates only `domain: "accessibility"`.
 *
 * There is no `result` field, and `status` is only ever written as `pending`. Neither
 * omission is an oversight: it makes "the plugin recorded this as verified" unrepresentable,
 * which is the structural form of `VERIFY-2`.
 */
export interface VerificationDebtEntry {
  domain: string;
  ruleId: string;
  requiredVerification: string;
  whyNotAutomatable: string;
  owner: string;
  status: "pending";
}

/** Absent block vs. a recorded decision — three distinct readings, never collapsed. */
export type AccessibilityStatus = "notRecorded" | "applicable" | "notApplicable";

/**
 * Stage 3. One developer test command that actually executed. `result` is `pass` or
 * `fail` and nothing softer — "assumed", "expected" and "skipped" are not results — and
 * the command must also appear, with the same result, in the record's `validation`.
 */
export interface DeveloperTestingRun {
  command: string;
  result: "pass" | "fail";
}

/**
 * Stage 3. The mandatory developer-testing decision: tests that live in the code
 * repository (unit, component, repository integration). Not QA automation.
 *
 * A terminal `complete` cannot be written without it. Absent on records written before
 * Stage 3 — that reads as `notRecorded`, never as "not required".
 */
export interface DeveloperTestingBlock {
  /** The in-repo developer test framework detected, or null when the repository has none. */
  framework: string | null;
  required: boolean;
  /** Test files added or updated by this change. */
  testsChanged: string[];
  /** Required when not required, or when a framework exists and no test was touched. */
  justification: string | null;
  /** Only what actually ran. */
  runs: DeveloperTestingRun[];
  /** Required when tests are required and none ran. */
  notRunReason: string | null;
}

export type DeveloperTestingStatus = "notRecorded" | "required" | "notRequired";

/** Stage 3. The debt domain developer testing records, and the only owner it may name. */
export const DEVELOPER_TESTING_DOMAIN = "developer-testing";
export const DEVELOPER_OWNER = "developer";

export interface TaskRecord {
  state: TaskState;
  provenance: Provenance;
  attempt: number;
  runId: string;
  rowFingerprint: string | null;
  platform: string | null;
  head: string | null;
  filesChanged: string[];
  standardIds: string[];
  validation: ValidationEntry[];
  acceptanceCriteria: AcceptanceCriterion[];
  deviations: string[];
  blockers: string[];
  /** SHARED-014. Absent on records written before it — read via `accessibilityStatus`. */
  accessibility?: AccessibilityBlock;
  /** SHARED-014. Absent on records written before it; absence is not "no debt". */
  verificationDebt?: VerificationDebtEntry[];
  /** Stage 3. Absent on records written before it — read via `developerTestingStatus`. */
  developerTesting?: DeveloperTestingBlock;
  /** ENG-003. The run's execution evidence. Absent on records written before it: nothing to resume. */
  execution?: ExecutionBlock;
}

export interface TaskStateFile {
  taskStateSchemaVersion: number;
  feature: string;
  producedBy: { plugin: string; version: string };
  tasks: Record<string, TaskRecord>;
}

export interface TaskView {
  state: TaskState | "unknown";
  provenance: Provenance | null;
  attempt: number | null;
  runId: string | null;
  /** null when no breakdown was supplied — staleness cannot be judged without the current row. */
  stale: boolean | null;
  /** Only true for a plugin-verified, non-stale `complete`. The sole deterministic proof. */
  deterministicProof: boolean;
  /** Read from the Task Breakdown, never from the store. null when no breakdown was supplied. */
  dependsOn: string[] | null;
  /** 0.9.9: the parts of the row's depends-on cell that could not be read (readDependsOn); null without a breakdown. */
  dependsOnProblems?: string[] | null;
  filesChanged: string[];
  standardIds: string[];
  /** SHARED-014. `notRecorded` for legacy records: never conflated with `notApplicable`. */
  accessibilityStatus: AccessibilityStatus;
  /** Null when the block is absent — distinct from a recorded block with no checks. */
  accessibility: AccessibilityBlock | null;
  /** Empty for a legacy record; `accessibilityStatus` says whether that means anything. */
  verificationDebt: VerificationDebtEntry[];
  /** Stage 3. The subset of `verificationDebt` owned by QA — what a QA handoff lists. */
  qaVerificationDebt: VerificationDebtEntry[];
  /** Stage 3. The subset owned by the developer. Never presented as owed to QA. */
  developerVerificationDebt: VerificationDebtEntry[];
  /** Stage 3. `notRecorded` for legacy records: never conflated with `notRequired`. */
  developerTestingStatus: DeveloperTestingStatus;
  developerTesting: DeveloperTestingBlock | null;
  /** The HEAD the run was based on, as recorded. */
  head: string | null;
  platform: string | null;
  blockers: string[];
  /** ENG-003. Null for a record written before execution tracking — never read as an empty run. */
  execution: ExecutionBlock | null;
  /**
   * 0.9.10 (D5): the recorded criteria deferred to the task's Execution Block verification. A complete task
   * with any is `implemented` until its block's verification passes; with none it is `verified`.
   */
  deferredCriteria?: string[];
}

/** A structurally usable execution block, or null. Anything less is treated as absent. */
function readExecution(v: unknown): ExecutionBlock | null {
  if (!isRecord(v) || typeof v.runId !== "string" || !isRecord(v.baseline)) return null;
  if (!Array.isArray(v.checkpoints) || !Array.isArray(v.validations) || !isRecord(v.context)) return null;
  const ex = v as unknown as ExecutionBlock;
  return {
    ...ex,
    baseline: { ...ex.baseline, dirty: Array.isArray(ex.baseline.dirty) ? ex.baseline.dirty : [] },
    upstream: isRecord(ex.upstream) ? ex.upstream : {},
    expectedFiles: Array.isArray(ex.expectedFiles) ? ex.expectedFiles : [],
    probes: Array.isArray(ex.probes) ? ex.probes : [],
    plan: ex.plan ?? null,
    developerTesting: ex.developerTesting ?? null,
    review: ex.review ?? null,
    seq: typeof ex.seq === "number" ? ex.seq : 0,
    resumes: typeof ex.resumes === "number" ? ex.resumes : 0,
    restartedFrom: ex.restartedFrom ?? null,
    outcome: ex.outcome ?? null,
  };
}

/**
 * SHARED-014. Reads the accessibility dimension off a raw record.
 *
 * The load-bearing case is the legacy record written before SHARED-014: the block is
 * absent, and absence must read as `notRecorded`. It is NOT `notApplicable` (which is a
 * recorded decision with a reason) and NOT a pass. Collapsing those three would let a
 * record that never considered accessibility look like one that cleared it.
 */
function readAccessibility(raw: Record<string, unknown>): {
  accessibilityStatus: AccessibilityStatus;
  accessibility: AccessibilityBlock | null;
  verificationDebt: VerificationDebtEntry[];
} {
  const debtRaw = Array.isArray(raw.verificationDebt) ? raw.verificationDebt : [];
  const verificationDebt = debtRaw.filter(isRecord).map((d) => ({
    domain: String(d.domain ?? ""),
    ruleId: String(d.ruleId ?? ""),
    requiredVerification: String(d.requiredVerification ?? ""),
    whyNotAutomatable: String(d.whyNotAutomatable ?? ""),
    owner: String(d.owner ?? ""),
    status: "pending" as const,
  }));

  const a = raw.accessibility;
  if (!isRecord(a) || typeof a.applicable !== "boolean") {
    return { accessibilityStatus: "notRecorded", accessibility: null, verificationDebt };
  }

  const checksRaw = Array.isArray(a.checks) ? a.checks : [];
  const block: AccessibilityBlock = {
    applicable: a.applicable,
    reason: typeof a.reason === "string" ? a.reason : null,
    deviceType: typeof a.deviceType === "string" ? a.deviceType : null,
    standardIds: strArray(a.standardIds),
    checks: checksRaw.filter(isRecord).map((c) => ({
      ruleId: String(c.ruleId ?? ""),
      tier: (c.tier === 2 ? 2 : 1) as 1 | 2,
      result: (c.result === "fail" ? "fail" : "pass") as "pass" | "fail",
      ...(typeof c.evidence === "string" ? { evidence: c.evidence } : {}),
    })),
    ...(isRecord(a.noMechanicalCheck) ? { noMechanicalCheck: { reason: typeof a.noMechanicalCheck.reason === "string" ? a.noMechanicalCheck.reason : "" } } : {}),
  };
  return {
    accessibilityStatus: block.applicable ? "applicable" : "notApplicable",
    accessibility: block,
    verificationDebt,
  };
}

/**
 * Stage 3. Reads the developer-testing dimension and splits debt by owner, so a consumer
 * never has to filter — and never forgets to — before telling QA what it owes.
 */
function readDeveloperTesting(
  raw: Record<string, unknown>,
  verificationDebt: VerificationDebtEntry[],
): Pick<
  TaskView,
  "qaVerificationDebt" | "developerVerificationDebt" | "developerTestingStatus" | "developerTesting"
> {
  const qaVerificationDebt = verificationDebt.filter((d) => d.owner === "qa");
  const developerVerificationDebt = verificationDebt.filter((d) => d.owner === DEVELOPER_OWNER);
  const t = raw.developerTesting;
  if (!isRecord(t) || typeof t.required !== "boolean") {
    return { qaVerificationDebt, developerVerificationDebt, developerTestingStatus: "notRecorded", developerTesting: null };
  }
  const runsRaw = Array.isArray(t.runs) ? t.runs : [];
  const block: DeveloperTestingBlock = {
    framework: typeof t.framework === "string" ? t.framework : null,
    required: t.required,
    testsChanged: strArray(t.testsChanged),
    justification: typeof t.justification === "string" ? t.justification : null,
    runs: runsRaw.filter(isRecord).map((r) => ({
      command: String(r.command ?? ""),
      result: (r.result === "pass" ? "pass" : "fail") as "pass" | "fail",
    })),
    notRunReason: typeof t.notRunReason === "string" ? t.notRunReason : null,
  };
  return {
    qaVerificationDebt,
    developerVerificationDebt,
    developerTestingStatus: block.required ? "required" : "notRequired",
    developerTesting: block,
  };
}

export interface ReadResult {
  available: boolean;
  status: ReadStatus;
  path: string;
  feature: string;
  schema: number | null;
  tasks: Record<string, TaskView>;
  summary: string;
  detail?: string;
}

export type WriteStatus = "written" | "refused" | "unreadable";

export interface WriteResult {
  status: WriteStatus;
  path: string;
  taskId: string;
  state?: TaskState;
  attempt?: number;
  runId?: string;
  reason?:
    | "complete-without-verification"
    | "complete-without-developer-testing"
    | "complete-with-stale-validation"
    | "invalid-accessibility"
    | "invalid-developer-testing"
    | "invalid-checkpoint"
    | "active-run-exists"
    | "resume-inconsistent"
    | "no-active-run"
    | "run-mismatch"
    | "feature-mismatch"
    | "schema-too-new"
    | "invalid-state"
    | "unparseable"
    | "write-failed"
    | "invalid-bug-completion"
    | "deferral-not-allowed"
    | "invalid-block-completion";
  summary: string;
  detail?: string;
  /** abandon only: task-owned files whose content differs from the run's baseline. Never touched. */
  taskOwnedChanges?: string[];
  /** DEV-23: an invalid-checkpoint refusal names the payload field at fault and, for evidence, the problem code. */
  field?: "evidence" | "summary";
  problem?: string;
  /** DEV-23: a `complete` that was written but credited legacy evidence as no evidence says so here. */
  warnings?: string[];
}

/* ------------------------------------------------------------------ paths */

/**
 * The single discovery rule. There is no link field on any planning document: the
 * Task Breakdown is human-approved and is never mutated for discovery.
 */
export function stateFilePath(targetRoot: string, feature: string): string {
  const bug = bugKeyOf(feature);
  if (bug !== null) return join(targetRoot, "docs", "tasks", "bugs", `${bug}.task-state.json`);
  return join(targetRoot, "docs", "tasks", `${feature}-task-state.json`);
}

/**
 * Bug work's id: the explicit `bug:` prefix and a path-safe bug key — never inferred from a
 * name. Its state file ends `.task-state.json`, while every feature's ends `-task-state.json`,
 * so no feature slug can ever name a bug's file.
 */
export const BUG_WORK_ID = /^bug:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export function bugKeyOf(workId: string): string | null {
  return BUG_WORK_ID.test(workId) && !workId.includes("..") ? workId.slice("bug:".length) : null;
}
export const isBugWork = (workId: string): boolean => workId.startsWith("bug:");

/** The bug fix task's first acceptance criterion begins with exactly this (`/analyze-bug`). */
export const BUG_REPRO_CRITERION = "The reported reproduction path no longer fails";

/* ----------------------------------------------------- row fingerprinting */

/** Normalization is specified in docs/task-state-contract.md and must not drift. */
export function normalizeRow(rawLine: string): string {
  let line = rawLine.trim();
  if (line.startsWith("|")) line = line.slice(1);
  if (line.endsWith("|")) line = line.slice(0, -1);
  return line
    .split("|")
    .map((cell) => cell.trim().replace(/\s+/g, " "))
    .join(" ");
}

export function fingerprintRow(rawLine: string): string {
  return `sha256:${createHash("sha256").update(normalizeRow(rawLine), "utf-8").digest("hex")}`;
}

/**
 * A task id: `T3` (a feature task, or a bug's cycle-1 task), or `C2-T1` — a bug's fix-cycle
 * task (Bug Development Flow, Step 8). One rule for every row and every `depends-on`.
 */
const TASK_ID = /^(?:[A-Za-z]+[0-9]+|C[1-9][0-9]*-T[1-9][0-9]*)$/;

export interface ParsedRow {
  id: string;
  fingerprint: string;
  dependsOn: string[];
  /** 0.9.9 (dependency integrity): every part of the depends-on cell that is not a task id or a valid range. */
  dependsOnProblems: string[];
  platform: string | null;
}

/**
 * Extract task rows from a Task Breakdown. Column order follows
 * templates/task-breakdown-template.md: id | description | platform | files touched |
 * depends-on | size | acceptance criteria. A row whose first cell is not a task id is
 * skipped, which drops the header and the `|---|` separator without special-casing them.
 */
export function parseBreakdown(markdown: string): Record<string, ParsedRow> {
  const rows: Record<string, ParsedRow> = {};
  for (const rawLine of markdown.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith("|")) continue;
    const cells = splitCells(rawLine);
    const id = (cells[0] ?? "").trim();
    if (!TASK_ID.test(id)) continue;
    const dependsRaw = (cells[4] ?? "").trim();
    // 0.9.9 (review): a second row with the same id never silently replaces the first one's dependencies.
    const duplicate = rows[id] !== undefined;
    const earlier = rows[id];
    rows[id] = {
      id,
      fingerprint: fingerprintRow(rawLine),
      ...(() => { const d = readDependsOn(dependsRaw); return { dependsOn: d.ids, dependsOnProblems: d.problems }; })(),
      platform: (cells[2] ?? "").trim() || null,
    };
    if (duplicate) {
      const r = rows[id];
      r.dependsOn = [...new Set([...earlier.dependsOn, ...r.dependsOn])];
      r.dependsOnProblems = [...new Set([...earlier.dependsOnProblems, ...r.dependsOnProblems, `${id} appears more than once in the breakdown — one row per task`])];
    }
  }
  return rows;
}

function splitCells(rawLine: string): string[] {
  let line = rawLine.trim();
  if (line.startsWith("|")) line = line.slice(1);
  if (line.endsWith("|")) line = line.slice(0, -1);
  return line.split("|").map((c) => c.trim());
}

/** `—`, `-`, `none` and an empty cell all mean "no dependencies". The task ids a cell declares (ranges expanded). */
export function parseDependsOn(cell: string): string[] {
  return readDependsOn(cell).ids;
}

/** The longest range a depends-on cell may expand (T1–T500); a longer one is a typo, never 100,000 ids. */
export const MAX_DEPENDENCY_RANGE = 500;
const CYCLE_TASK_ID = /^C[1-9][0-9]*-T[1-9][0-9]*$/;
const RANGE = /^([A-Za-z]+)([0-9]+)[-\u2013\u2014]([A-Za-z]+)([0-9]+)$/;

/**
 * 0.9.9 (dependency integrity): a depends-on cell read completely — never a declared dependency
 * silently dropped. Each part, separated by commas, semicolons, spaces, `and` or `&`, is:
 *   - a task id (`T3`, `C2-T1`);
 *   - a range of ids with the same prefix, ascending: `T39-T50`, `T39–T50`, `T39 — T50` (hyphen, en
 *     or em dash, spaced or not), expanded to every id in it;
 *   - anything else is a problem (an unreadable part, a reversed, mixed-prefix, fix-cycle or too-long
 *     range), reported with the part, so the task it belongs to is never treated as free to start.
 * Whether the ids exist, and cycles, are judged against the whole breakdown (walkDependencies,
 * breakdownDependencyProblems).
 */
export function readDependsOn(cell: string): { ids: string[]; problems: string[] } {
  const cleaned = cell.replace(/`/g, "").trim();
  // "No dependencies", as breakdowns write it: empty, a lone dash (hyphen, en or em), `none` or `N/A`
  // (any case, a trailing period, a parenthetical note) — what pre-0.9.9 plans meant by it.
  if (cleaned === "" || /^[-\u2013\u2014]$/.test(cleaned) || /^(none|n\/a)\.?(\s*\([^)]*\))?\.?$/i.test(cleaned)) return { ids: [], problems: [] };
  const joined = cleaned.replace(/\s*([\u2013\u2014])\s*/g, "$1").replace(/([A-Za-z0-9])\s+-\s+([A-Za-z])/g, "$1-$2");
  const ids: string[] = [];
  const problems: string[] = [];
  const add = (id: string) => { if (!ids.includes(id)) ids.push(id); };
  for (const part of joined.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)) {
    if (/^(and|&)$/i.test(part)) continue;
    if (CYCLE_TASK_ID.test(part) || TASK_ID.test(part)) { add(part); continue; }
    const m = RANGE.exec(part);
    if (m === null) { problems.push(`"${part}" is not a task id or a range of task ids`); continue; }
    const [, p1, a, p2, b] = m;
    if (p1 !== p2) { problems.push(`"${part}" mixes prefixes (${p1} and ${p2}) — a range is ${p1}<from>–${p1}<to>`); continue; }
    if (/^C$/i.test(p1)) { problems.push(`"${part}" — fix-cycle tasks are listed one by one, never as a range`); continue; }
    const from = Number(a), to = Number(b);
    if (from > to) { problems.push(`"${part}" is a reversed range — write ${p1}${to}–${p1}${from}`); continue; }
    if (to - from + 1 > MAX_DEPENDENCY_RANGE) { problems.push(`"${part}" spans ${to - from + 1} tasks (at most ${MAX_DEPENDENCY_RANGE})`); continue; }
    // Zero-padded ids (`T01–T03`) keep their width, so they name the rows as written.
    const width = a.startsWith("0") && a.length === b.length ? a.length : 0;
    for (let n = from; n <= to; n++) add(`${p1}${String(n).padStart(width, "0")}`);
  }
  return { ids, problems };
}

/* ---------------------------------------------------------------- reading */

function unknownView(dependsOn: string[] | null): TaskView {
  return {
    state: "unknown",
    provenance: null,
    attempt: null,
    runId: null,
    stale: null,
    deterministicProof: false,
    dependsOn,
    filesChanged: [],
    standardIds: [],
    accessibilityStatus: "notRecorded",
    accessibility: null,
    verificationDebt: [],
    qaVerificationDebt: [],
    developerVerificationDebt: [],
    developerTestingStatus: "notRecorded",
    developerTesting: null,
    head: null,
    platform: null,
    blockers: [],
    execution: null,
  };
}

/**
 * A degraded read still enumerates every task the breakdown declares, each explicitly
 * `unknown` with `deterministicProof: false` and its real `dependsOn` list. Returning an
 * empty map instead would let a caller iterate zero dependencies and conclude — vacuously
 * — that all of them are proven. Absence of a record must read as "not proven", never as
 * "nothing to check".
 */
function emptyRead(
  status: ReadStatus,
  path: string,
  feature: string,
  summary: string,
  breakdownRows: Record<string, ParsedRow> | null,
  detail?: string,
): ReadResult {
  const tasks: Record<string, TaskView> = {};
  if (breakdownRows !== null) {
    for (const [id, row] of Object.entries(breakdownRows)) tasks[id] = { ...unknownView(row.dependsOn), dependsOnProblems: row.dependsOnProblems };
  }
  const out: ReadResult = {
    available: false,
    status,
    path,
    feature,
    schema: null,
    tasks,
    summary,
  };
  if (detail !== undefined) out.detail = detail;
  return out;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function strArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/** One step on a dependency path, for a stop message that names the exact chain. */
export interface DependencyProblem {
  /** `["T7","T3","T1"]` — requested task first, offending task last. */
  path: string[];
  reason: "stale" | "removed" | "in-progress" | "missing" | "cycle" | "unproven" | "unreadable" | "unverified";
}

/**
 * 0.9.10 (D6): what the dependency verdict needs to know about Execution Blocks — the block a task is in
 * (null for a single task) and whether a block's consolidated verification is fresh and passed. Absent,
 * no block is verified: an `implemented` task (complete, with criteria deferred to its block) satisfies
 * only a dependent in its own block.
 */
export interface BlockContext {
  blockOf: (task: string) => string | null;
  verified: (block: string) => boolean;
}

/**
 * Walk the requested task's TRANSITIVE dependency closure and return every problem that
 * must block it, each with the exact path that reached it.
 *
 * Why transitive: T1 -> T3 -> T7. If T1's row changes, T3's own row is untouched and T3
 * still reports `deterministicProof: true`, so a direct-only check lets T7 proceed on a
 * foundation that moved. Direct checking cannot see that.
 *
 * Cycles are detected defensively with three-colour marking rather than a depth cap: a
 * cycle in an approved breakdown is a defect, and dependency proof inside one is
 * undecidable, so it is reported as a stop with the cycle path rather than being walked
 * forever.
 *
 * No persisted graph and no new state: `dependsOn` is read from the breakdown row on
 * every call, exactly as the store's contract already requires, and this result is
 * thrown away when the command exits.
 */
export function walkDependencies(
  tasks: Record<string, TaskView>,
  requested: string,
): DependencyProblem[] {
  const problems: DependencyProblem[] = [];
  const state = new Map<string, "visiting" | "done">();

  const visit = (id: string, path: string[]): void => {
    const mark = state.get(id);
    if (mark === "done") return;
    if (mark === "visiting") {
      problems.push({ path: [...path, id], reason: "cycle" });
      return;
    }
    state.set(id, "visiting");

    const view = tasks[id];
    if (view === undefined) {
      problems.push({ path: [...path, id], reason: "missing" });
      state.set(id, "done");
      return;
    }

    // The requested task's own condition is judged by the caller; this walk reports
    // only what its dependencies contribute.
    if (id !== requested) {
      if (view.stale === true && view.dependsOn === null) {
        problems.push({ path: [...path, id], reason: "removed" });
      } else if (view.stale === true) {
        problems.push({ path: [...path, id], reason: "stale" });
      } else if (view.state === "in-progress") {
        problems.push({ path: [...path, id], reason: "in-progress" });
      } else if (!view.deterministicProof) {
        problems.push({ path: [...path, id], reason: "unproven" });
      }
    }

    for (const dep of view.dependsOn ?? []) visit(dep, [...path, id]);
    state.set(id, "done");
  };

  visit(requested, []);
  return problems;
}

/**
 * 0.9.9 (dependency integrity): whether `requested` may start or complete, deterministically — the one
 * rule the task gates (feature-task-gate.ts, bug-task-gate.ts) and the Feature Flow's routing use.
 * It is walkDependencies over the transitive closure, plus every unreadable depends-on part in it:
 *   - every dependency is proven (plugin-verified, non-stale `complete`);
 *   - or it is a non-stale `complete` a person asserted in the store (`human-attested`, written by hand,
 *     never by the helper) — accepted for ordering and listed as an attestation, never as verification;
 *   - anything else (unknown, in progress, blocked, failed, stale, removed, missing, a cycle, an
 *     unreadable declaration) is a problem with its exact path.
 */
export function dependencyVerdict(tasks: Record<string, TaskView>, requested: string, blocks?: BlockContext): { ok: boolean; problems: Array<DependencyProblem & { detail?: string }>; attested: string[] } {
  const attested: string[] = [];
  const problems: Array<DependencyProblem & { detail?: string }> = [];
  for (const p of walkDependencies(tasks, requested)) {
    const id = p.path[p.path.length - 1];
    const v = tasks[id];
    if (p.reason === "unproven" && v !== undefined && v.state === "complete" && v.provenance === "human-attested" && v.stale === false) {
      if (!attested.includes(id)) attested.push(id);
      continue;
    }
    problems.push(p);
  }
  // Every task in the closure whose own depends-on cell has an unreadable part: its declared graph is incomplete.
  const seen = new Set<string>();
  const visit = (id: string, path: string[]): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const v = tasks[id];
    if (v === undefined) return;
    if (id === requested && v.dependsOn === null) problems.push({ path: [id], reason: "missing", detail: "no Task Breakdown row was read for it" });
    for (const d of v.dependsOnProblems ?? []) problems.push({ path: [...path, id], reason: "unreadable", detail: d });
    for (const dep of v.dependsOn ?? []) visit(dep, [...path, id]);
  };
  visit(requested, []);
  // 0.9.10 (D6): an `implemented` dependency (complete, criteria deferred to its block) satisfies only a
  // dependent in the same block; any other dependent needs it `verified` — its block's verification passed.
  const edges = new Set<string>();
  const walk = (id: string, path: string[]): void => {
    for (const dep of tasks[id]?.dependsOn ?? []) {
      const key = `${id}>${dep}`;
      if (edges.has(key)) continue;
      edges.add(key);
      const d = tasks[dep];
      if (d !== undefined && d.state === "complete" && (d.deferredCriteria?.length ?? 0) > 0) {
        const bd = blocks?.blockOf(dep) ?? null;
        const same = bd !== null && blocks?.blockOf(id) === bd;
        if (!same && !(bd !== null && blocks?.verified(bd) === true)) {
          problems.push({ path: [...path, id, dep], reason: "unverified", detail: `${dep} is implemented, but ${bd ?? "its block"}'s verification has not passed — ${id} is ${blocks?.blockOf(id) ? `in ${blocks.blockOf(id)}` : "in no block"}` });
        }
      }
      walk(dep, [...path, id]);
    }
  };
  walk(requested, []);
  return { ok: problems.length === 0, problems, attested };
}

/** One line per problem: `T51 → T38 (unproven)`, `T51 (unreadable: "T39..T50" is not …)`. */
export function describeDependencyProblems(problems: Array<DependencyProblem & { detail?: string }>): string {
  return problems.map((p) => `${p.path.join(" → ")} (${p.reason}${p.detail ? `: ${p.detail}` : ""})`).join("; ");
}

/**
 * 0.9.10 (D2): the breakdown's Execution Blocks, as planning approval checks them — the section's own
 * problems, unknown or repeated tasks, missing rationale or scenario, an unknown risk, blocks waiting on
 * each other. Empty when the breakdown has no blocks (the pre-0.9.10 shape) or they are sound.
 */
export function breakdownBlockProblems(markdown: string): string[] {
  const rows = parseBreakdown(taskRowsText(markdown));
  return blockProblems(parseExecutionBlocks(markdown), rows);
}

/** 0.9.10: review signals for the planning presentation (BREAKDOWN_LARGE_UNGROUPED); never a refusal. */
export function breakdownBlockWarnings(markdown: string): Array<{ code: string; message: string }> {
  return breakdownWarnings(parseExecutionBlocks(markdown), Object.keys(parseBreakdown(taskRowsText(markdown))));
}

/**
 * 0.9.9: the whole breakdown's declared graph, as planning approval checks it — every unreadable
 * depends-on part, every id with no row, self-dependencies and cycles. Empty when it is sound.
 */
export function breakdownDependencyProblems(markdown: string): string[] {
  const rows = parseBreakdown(taskRowsText(markdown));
  const out: string[] = [];
  for (const r of Object.values(rows)) {
    for (const d of r.dependsOnProblems) out.push(`${r.id}: ${d}`);
    for (const d of r.dependsOn) {
      if (d === r.id) out.push(`${r.id} depends on itself`);
      else if (rows[d] === undefined) out.push(`${r.id} depends on ${d}, which has no row in the breakdown`);
    }
  }
  const state = new Map<string, "visiting" | "done">();
  const cycles = new Set<string>();
  const visit = (id: string, path: string[]): void => {
    const m = state.get(id);
    if (m === "done") return;
    if (m === "visiting") { const at = path.indexOf(id); cycles.add([...path.slice(at), id].join(" → ")); return; }
    state.set(id, "visiting");
    for (const d of rows[id]?.dependsOn ?? []) if (rows[d] !== undefined && d !== id) visit(d, [...path, id]);
    state.set(id, "done");
  };
  for (const id of Object.keys(rows)) visit(id, []);
  for (const c of cycles) out.push(`dependency cycle: ${c}`);
  return out;
}

export interface ImpactReport {
  unchanged: string[];
  modified: string[];
  removed: string[];
  unrecorded: string[];
}

/**
 * Classify every task in the feature by comparing current rows against the fingerprints
 * already stored in the state file. Deterministic set-and-hash arithmetic over data the
 * reader has already produced — no regeneration, which could not be deterministic
 * because decomposing a DD into rows is model work.
 *
 * `unrecorded` deliberately conflates "newly introduced by the upstream change" with
 * "existed all along, never implemented": both are simply absent from the store, and
 * neither has work to invalidate. Distinguishing them would require persisting the whole
 * prior row set.
 */
export function impactReport(tasks: Record<string, TaskView>): ImpactReport {
  const out: ImpactReport = { unchanged: [], modified: [], removed: [], unrecorded: [] };
  for (const id of Object.keys(tasks).sort()) {
    const v = tasks[id];
    if (v.state === "unknown" && v.attempt === null) out.unrecorded.push(id);
    else if (v.stale === true && v.dependsOn === null) out.removed.push(id);
    else if (v.stale === true) out.modified.push(id);
    else out.unchanged.push(id);
  }
  return out;
}

export function readTaskState(
  targetRoot: string,
  feature: string,
  breakdownPath?: string,
): ReadResult {
  const path = stateFilePath(targetRoot, feature);

  let breakdownRows: Record<string, ParsedRow> | null = null;
  if (breakdownPath !== undefined && breakdownPath !== "" && existsSync(breakdownPath)) {
    try {
      breakdownRows = parseBreakdown(taskRowsText(readFileSync(breakdownPath, "utf-8")));
    } catch {
      breakdownRows = null;
    }
  }

  if (!existsSync(path)) {
    return emptyRead(
      "absent",
      path,
      feature,
      "Task state: none recorded for this feature. Every task is unknown; dependency completeness must be confirmed with the developer.",
      breakdownRows,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch (e) {
    return emptyRead(
      "unparseable",
      path,
      feature,
      "Task state: file exists but could not be parsed. Treating every task as unknown.",
      breakdownRows,
      e instanceof Error ? e.message : String(e),
    );
  }

  if (!isRecord(parsed) || !isRecord(parsed.tasks) || typeof parsed.feature !== "string") {
    return emptyRead(
      "invalid",
      path,
      feature,
      "Task state: file is not a valid task-state document. Treating every task as unknown.",
      breakdownRows,
    );
  }

  const schema = typeof parsed.taskStateSchemaVersion === "number" ? parsed.taskStateSchemaVersion : null;
  if (schema === null) {
    return emptyRead("invalid", path, feature, "Task state: missing taskStateSchemaVersion. Treating every task as unknown.", breakdownRows);
  }
  if (schema > CURRENT_SCHEMA_VERSION) {
    return emptyRead(
      "schema-too-new",
      path,
      feature,
      `Task state: written against schema ${schema}, which is newer than the supported ${CURRENT_SCHEMA_VERSION}. Treating every task as unknown.`,
      breakdownRows,
    );
  }
  if (parsed.feature !== feature) {
    return emptyRead(
      "feature-mismatch",
      path,
      feature,
      `Task state: file records feature "${parsed.feature}" but "${feature}" was requested. Treating every task as unknown.`,
      breakdownRows,
    );
  }

  const tasks: Record<string, TaskView> = {};
  for (const [id, raw] of Object.entries(parsed.tasks)) {
    if (!isRecord(raw)) continue;
    const state = (WRITABLE_STATES as readonly string[]).includes(String(raw.state))
      ? (raw.state as TaskState)
      : "unknown";
    const provenance: Provenance | null =
      raw.provenance === "plugin-verified" || raw.provenance === "human-attested"
        ? raw.provenance
        : null;
    const recordedFp = typeof raw.rowFingerprint === "string" ? raw.rowFingerprint : null;

    let stale: boolean | null = null;
    if (breakdownRows !== null) {
      const current = breakdownRows[id];
      stale = current === undefined || recordedFp === null ? true : current.fingerprint !== recordedFp;
    }

    const a11y = readAccessibility(raw);
    tasks[id] = {
      state,
      provenance,
      attempt: typeof raw.attempt === "number" ? raw.attempt : null,
      runId: typeof raw.runId === "string" ? raw.runId : null,
      stale,
      deterministicProof: state === "complete" && provenance === "plugin-verified" && stale === false,
      dependsOn: breakdownRows === null ? null : (breakdownRows[id]?.dependsOn ?? null),
      dependsOnProblems: breakdownRows === null ? null : (breakdownRows[id]?.dependsOnProblems ?? null),
      filesChanged: strArray(raw.filesChanged),
      standardIds: strArray(raw.standardIds),
      ...a11y,
      ...readDeveloperTesting(raw, a11y.verificationDebt),
      head: typeof raw.head === "string" ? raw.head : null,
      platform: typeof raw.platform === "string" ? raw.platform : null,
      blockers: strArray(raw.blockers),
      execution: readExecution(raw.execution),
      deferredCriteria: (Array.isArray(raw.acceptanceCriteria) ? raw.acceptanceCriteria : []).filter((c: any) => isRecord(c) && c.status === DEFERRED_TO_BLOCK_VERIFICATION).map((c: any) => String(c.criterion ?? "").trim()),
    };
  }

  // Tasks present in the breakdown but never recorded are explicitly unknown, so a caller
  // never has to distinguish "absent from the file" from "not asked about".
  if (breakdownRows !== null) {
    for (const [id, row] of Object.entries(breakdownRows)) {
      if (tasks[id] !== undefined) continue;
      tasks[id] = { ...unknownView(row.dependsOn), dependsOnProblems: row.dependsOnProblems };
    }
  }

  const counts: Record<string, number> = {};
  let staleCount = 0;
  for (const v of Object.values(tasks)) {
    counts[v.state] = (counts[v.state] ?? 0) + 1;
    if (v.stale === true) staleCount += 1;
  }
  const parts = Object.entries(counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, n]) => `${n} ${k}`);

  return {
    available: true,
    status: "ok",
    path,
    feature,
    schema,
    tasks,
    summary: `Task state: ${parts.join(", ")}${staleCount > 0 ? ` (${staleCount} stale)` : ""}.`,
  };
}

/* ---------------------------------------------------------------- writing */

/** Sibling temp file, fsync, rename. A crash leaves the old inode or the new one. */
function writeAtomic(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${process.pid}.task-state.tmp`);
  try {
    writeFileSync(tmp, contents);
    const fd = openSync(tmp, "r+");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (e) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      /* the original file is untouched either way */
    }
    throw e;
  }
}

export interface WritePayload {
  platform?: string | null;
  head?: string | null;
  filesChanged?: string[];
  standardIds?: string[];
  validation?: ValidationEntry[];
  acceptanceCriteria?: AcceptanceCriterion[];
  deviations?: string[];
  blockers?: string[];
  accessibility?: AccessibilityBlock;
  verificationDebt?: VerificationDebtEntry[];
  developerTesting?: DeveloperTestingBlock;
}

/**
 * SHARED-014. Validates the accessibility block and verification debt.
 *
 * Returns null when the payload is acceptable, or the refusal reason. Called for every
 * write, not only `complete`: a malformed block is a malformed record whatever the state.
 *
 * The rules enforced here are the ones that must not be left to prose, because prose is
 * what a caller can quietly not follow:
 *   - Tier 3 cannot appear as a check at all (the type says 1|2; this enforces it at runtime).
 *   - A Tier 1/2 check cannot claim to satisfy a manual-only rule (`VERIFY-2`).
 *   - Debt is only ever written `pending` — the plugin cannot mark it discharged.
 *   - `applicable: false` requires a reason and forbids citing rules anyway.
 */
/**
 * Rules whose own statement requires assistive technology or a human on a device — VERIFY-2's
 * class: no Tier 1/2 check may be recorded against them. 0.9.5 (DEV-29): `REACT-TV-UI-7`
 * ("verified with the TV platform's own screen reader"; stage "QA / implementation"). A rule is
 * listed only for what its standard says, never because a repository lacks tooling.
 */
export const MANUAL_ONLY_RULE_IDS = ["A11Y-SR-1", "REACT-TV-UI-7"] as const;

/** 0.9.5 (DEV-29): a reason that says nothing is not a reason. */
const PLACEHOLDER_REASON = /^(n\/?a|none|na|tbd|todo|-+|\.+|no|no tool|no tools|nothing|unknown)$/i;
export function noMechanicalCheckProblem(a: AccessibilityBlock): string | null {
  const n = a.noMechanicalCheck;
  if (n === undefined) return null;
  if (a.applicable !== true) return "accessibility.noMechanicalCheck applies only to an applicable accessibility block";
  const reason = typeof n?.reason === "string" ? n.reason.trim() : "";
  if (reason === "" || PLACEHOLDER_REASON.test(reason) || reason.length < 20) {
    return "accessibility.noMechanicalCheck.reason must say what was inspected and why none of it applies (for example which lint, audit or test tooling the repository has) — not a placeholder";
  }
  if (a.checks.length > 0) return "accessibility.noMechanicalCheck contradicts the recorded checks — a mechanical check ran; record its result instead of the declaration";
  return null;
}

export function accessibilityProblem(payload: WritePayload): string | null {
  const a = payload.accessibility;
  const debt = payload.verificationDebt ?? [];

  for (const d of debt) {
    if (!d.domain || !d.ruleId || !d.requiredVerification || !d.whyNotAutomatable || !d.owner) {
      return "Refused: every verificationDebt entry requires domain, ruleId, requiredVerification, whyNotAutomatable and owner.";
    }
    if (d.status !== "pending") {
      return `Refused: verificationDebt status may only be written as "pending" — the plugin cannot record an obligation it did not discharge as "${d.status}".`;
    }
  }

  if (a === undefined) return null;

  // 0.9.5 (DEV-29): judged before anything else, so no branch below can skip it.
  const nmc = noMechanicalCheckProblem(a);
  if (nmc !== null) return `Refused: ${nmc}.`;

  if (a.applicable === false) {
    if (typeof a.reason !== "string" || a.reason.trim() === "") {
      return "Refused: accessibility.applicable=false requires a non-empty reason.";
    }
    if (a.standardIds.length > 0 || a.checks.length > 0) {
      return "Refused: accessibility.applicable=false must cite no standard IDs and record no checks.";
    }
    return null;
  }

  for (const c of a.checks) {
    if (c.tier !== 1 && c.tier !== 2) {
      return `Refused: accessibility check "${c.ruleId}" declares tier ${String(c.tier)}. Only Tier 1 and Tier 2 are recordable checks; a Tier 3 requirement is recorded as verificationDebt (VERIFY-1).`;
    }
    if (c.result !== "pass" && c.result !== "fail") {
      return `Refused: accessibility check "${c.ruleId}" has result "${String(c.result)}"; expected "pass" or "fail".`;
    }
    if ((MANUAL_ONLY_RULE_IDS as readonly string[]).includes(c.ruleId)) {
      return `Refused: "${c.ruleId}" requires assistive-technology validation and cannot be satisfied by Tier ${c.tier} evidence (VERIFY-2). Record it as verificationDebt instead.`;
    }
  }
  return null;
}

const nonEmpty = (v: unknown): boolean => typeof v === "string" && v.trim() !== "";

/**
 * Stage 3. Validates the developer-testing block and developer-owned debt.
 *
 * Returns null when acceptable, or the refusal reason. Called for every write: a
 * malformed decision is a malformed record whatever the state. What must not be left to
 * prose:
 *   - Not required → a justification. A framework exists but no test touched → a justification.
 *   - A run is `pass`/`fail` only, and must be a command `validation` records with the same
 *     result — a test result cannot be asserted that the completion report never ran.
 *   - Required tests that did not run need a reason AND a `developer-testing` debt entry.
 *   - `developer-testing` debt is owned by the developer, never by QA.
 */
export function developerTestingProblem(payload: WritePayload): string | null {
  for (const d of payload.verificationDebt ?? []) {
    if (d.domain === DEVELOPER_TESTING_DOMAIN && d.owner !== DEVELOPER_OWNER) {
      return `Refused: developer-testing verification debt is owned by "${DEVELOPER_OWNER}", not "${d.owner}". It is the developer's obligation and is never transferred to QA (VERIFY-4).`;
    }
  }

  const t = payload.developerTesting as unknown;
  if (t === undefined) return null;
  if (!isRecord(t) || typeof t.required !== "boolean") {
    return "Refused: developerTesting.required must be a boolean.";
  }
  const framework = t.framework === null || t.framework === undefined ? null : t.framework;
  if (framework !== null && !nonEmpty(framework)) {
    return "Refused: developerTesting.framework must be the detected framework's name, or null when the repository has none.";
  }
  const testsChanged = Array.isArray(t.testsChanged) ? t.testsChanged : null;
  const runs = Array.isArray(t.runs) ? t.runs : null;
  if (testsChanged === null || runs === null) {
    return "Refused: developerTesting requires testsChanged and runs arrays (empty when none).";
  }

  if (t.required === false && !nonEmpty(t.justification)) {
    return "Refused: developerTesting.required=false requires a non-empty justification.";
  }
  if (framework !== null && testsChanged.length === 0 && !nonEmpty(t.justification)) {
    return `Refused: the repository has a developer test framework ("${String(framework)}") but no test was added or updated; record a justification for not modifying tests.`;
  }

  const validation = payload.validation ?? [];
  for (const r of runs) {
    if (!isRecord(r) || !nonEmpty(r.command)) {
      return "Refused: every developerTesting run requires the command that was executed.";
    }
    if (r.result !== "pass" && r.result !== "fail") {
      return `Refused: developer test "${String(r.command)}" has result "${String(r.result)}"; only "pass" or "fail" from an actual run is recordable.`;
    }
    if (!validation.some((v) => v.command === r.command && v.result === r.result)) {
      return `Refused: developer test "${String(r.command)}" (${String(r.result)}) is not in the validation commands this report says were run. A test result is recorded only for a test that actually ran.`;
    }
  }

  if (t.required === true && runs.length === 0) {
    if (!nonEmpty(t.notRunReason)) {
      return "Refused: developer tests are required but none ran; record notRunReason.";
    }
    const debt = (payload.verificationDebt ?? []).filter((d) => d.domain === DEVELOPER_TESTING_DOMAIN);
    if (debt.length === 0) {
      return `Refused: developer tests are required but none ran; record a "${DEVELOPER_TESTING_DOMAIN}" verificationDebt entry owned by "${DEVELOPER_OWNER}".`;
    }
  }
  return null;
}

/**
 * Structural gate for the terminal `complete` state: at least one acceptance criterion,
 * every one met, and at least one validation entry. The contract requires that a
 * `complete` record can only exist after section 10 verification succeeded, so the
 * helper refuses rather than trusting the caller.
 */
export function verificationSatisfied(payload: WritePayload, bugWork = false, blockDeferral = false): boolean {
  return verificationProblems(payload, bugWork, blockDeferral).length === 0;
}

/**
 * The same gate as `verificationSatisfied`, naming every condition that fails — so a refused
 * `complete` says what is missing instead of restating the whole rule. `verificationSatisfied`
 * is exactly "this list is empty": the rule itself lives only here.
 */
export function verificationProblems(payload: WritePayload, bugWork = false, blockDeferral = false): string[] {
  const problems: string[] = [];
  const ac = payload.acceptanceCriteria ?? [];
  const val = payload.validation ?? [];
  if (ac.length === 0) problems.push("no acceptance criterion is recorded (acceptanceCriteria is empty)");
  const unsettled = ac.filter((c) => !criterionSettled(c, bugWork, blockDeferral));
  if (unsettled.length > 0) {
    const label = (c: AcceptanceCriterion) => `"${String(c.criterion ?? "").trim() || "(unnamed)"}"`;
    problems.push(
      `${unsettled.length === 1 ? "an acceptance criterion is" : `${unsettled.length} acceptance criteria are`} not ${bugWork ? "met or deferred to the fix cycle's verification" : blockDeferral ? "met or deferred to the Execution Block's verification" : "met"}: ${unsettled.map(label).join(", ")}`,
    );
  }
  if (val.length === 0) problems.push("no validation entry is recorded (validation is empty)");

  // SHARED-014. Accessibility gates completion only where it applies, and only on the
  // evidence the plugin actually produced: a failing Tier 1/2 check is a proven defect
  // and blocks. Outstanding verification debt does NOT block — the plugin proved nothing
  // either way, and blocking would make completion depend on device availability.
  const a = payload.accessibility;
  if (a !== undefined && a.applicable === true) {
    if (a.standardIds.length === 0) problems.push("accessibility applies (accessibility.applicable is true) but no standard ID is cited (accessibility.standardIds is empty)");
    if (a.checks.length === 0 && a.noMechanicalCheck === undefined) {
      problems.push("accessibility applies (accessibility.applicable is true) but no accessibility check is recorded (accessibility.checks is empty) — record at least one Tier 1 or Tier 2 check that was run, or, only when the repository genuinely has no mechanical check for this change, accessibility.noMechanicalCheck with the reason and QA-owned pending debt for every cited rule. Never record an unrelated stand-in check");
    }
    if (a.checks.length === 0 && a.noMechanicalCheck !== undefined) {
      // 0.9.5 (DEV-29): the declaration is honest only if nothing cited is left unowned.
      const nmc = noMechanicalCheckProblem(a);
      if (nmc !== null) problems.push(nmc);
      const debt = payload.verificationDebt ?? [];
      const owed = (id: string) => debt.some((d) => d.domain === "accessibility" && d.ruleId === id && d.owner === "qa" && d.status === "pending");
      const uncovered = a.standardIds.filter((id) => !owed(id));
      if (uncovered.length > 0) problems.push(`accessibility.noMechanicalCheck needs a pending, QA-owned accessibility verificationDebt entry for every cited rule — none for: ${uncovered.join(", ")}`);
      const failedValidation = (payload.validation ?? []).filter((v) => v.result === "fail");
      if (failedValidation.length > 0) problems.push(`accessibility.noMechanicalCheck cannot accompany a failed validation (${failedValidation.map((v) => `\`${v.command}\``).join(", ")}) — a failure is a proven defect, not an absence of tooling`);
    }
    const failing = a.checks.filter((c) => c.result === "fail");
    if (failing.length > 0) problems.push(`accessibility check${failing.length === 1 ? "" : "s"} failed: ${failing.map((c) => `"${c.ruleId}"`).join(", ")}`);
  }

  // Stage 3. A failing developer test is a proven defect and blocks, exactly like a
  // failing Tier 1 check. Developer-testing debt, like all debt, does not.
  const failedRuns = (payload.developerTesting?.runs ?? []).filter((r) => r.result === "fail");
  if (failedRuns.length > 0) problems.push(`developer test${failedRuns.length === 1 ? "" : "s"} failed: ${failedRuns.map((r) => `\`${r.command}\``).join(", ")}`);
  return problems;
}

/**
 * Bug work's completion rule, on top of every rule above (Bug Development Flow, Step 5):
 *
 *   - the plan row's acceptance criteria are recorded verbatim and met — never weakened or
 *     rewritten — or, for one only a person can verify, deferred to the fix cycle's
 *     consolidated verification (`deferred_to_cycle_verification`, never met);
 *   - the fix task (its first criterion is the reported reproduction path) requires developer
 *     testing, and a regression test that failed before the fix and passes after it — one of
 *     the developer tests that actually ran — or, when one cannot be authored, the reason and
 *     a VERIFY-4 developer-testing debt owned by the developer.
 */
export function bugCompletionProblem(payload: WritePayload, row: Record<string, string> | null): string | null {
  if (row === null) return "Refused: the bug task's row could not be read from the Bug Work Plan (--breakdown).";
  const criteria = splitAcceptanceCriteria(row["acceptance criteria"] ?? "");
  const recorded = new Map((payload.acceptanceCriteria ?? []).map((c) => [String(c.criterion ?? "").trim(), c]));
  const missing = criteria.filter((c) => { const r = recorded.get(c); return r === undefined || !criterionSettled(r, true); });
  if (missing.length > 0) {
    // DEV-27.1: name the whole expected list, as split, so recovery never depends on re-reading the plan.
    return `Refused: bug work records the Bug Work Plan row's acceptance criteria verbatim, each met — missing, unmet or rewritten: ${missing.map((c) => `"${c}"`).join(", ")}. The row's criteria, as the plugin splits them (record each one verbatim): ${criteria.map((c, i) => `${i + 1}. "${c}"`).join("; ")}.`;
  }
  if (!(criteria[0] ?? "").toLowerCase().startsWith(BUG_REPRO_CRITERION.toLowerCase())) return null;
  const dt = payload.developerTesting as unknown;
  if (!isRecord(dt) || dt.required !== true) {
    return "Refused: the bug's fix task requires developer testing (developerTesting.required: true) — the reported reproduction path is verified by a test, or the reason it cannot be is recorded as VERIFY-4 debt.";
  }
  const reg = dt.regression;
  if (!isRecord(reg)) {
    return 'Refused: the bug\'s fix task records developerTesting.regression — { "command", "failedBefore": true, "passesAfter": true }, or { "notFeasibleReason" } with a VERIFY-4 developer-testing debt.';
  }
  if (nonEmpty(reg.notFeasibleReason)) {
    const debt = (payload.verificationDebt ?? []).some((d) => d.domain === DEVELOPER_TESTING_DOMAIN && d.ruleId === "VERIFY-4" && d.owner === DEVELOPER_OWNER);
    return debt ? null : `Refused: a regression test recorded as not feasible needs a "${DEVELOPER_TESTING_DOMAIN}" verificationDebt entry with ruleId VERIFY-4, owned by "${DEVELOPER_OWNER}".`;
  }
  if (!nonEmpty(reg.command) || reg.failedBefore !== true || reg.passesAfter !== true) {
    return "Refused: the regression test must have failed before the fix and pass after it (developerTesting.regression: command, failedBefore: true, passesAfter: true).";
  }
  const runs = Array.isArray(dt.runs) ? (dt.runs as Array<Record<string, unknown>>) : [];
  if (!runs.some((r) => r.command === reg.command && r.result === "pass")) {
    return `Refused: the regression test "${String(reg.command)}" must be one of the developer tests that actually ran and passed (developerTesting.runs).`;
  }
  return null;
}

/** 0.9.10: a block task's row criteria, verbatim, each settled (met, or deferred where the block allows it). */
export function blockCompletionProblem(payload: WritePayload, row: Record<string, string> | null, block: string, blockDeferral: boolean): string | null {
  if (row === null) return `Refused: the task's row could not be read from the Task Breakdown (--breakdown).`;
  const criteria = splitAcceptanceCriteria(row["acceptance criteria"] ?? "");
  const recorded = new Map((payload.acceptanceCriteria ?? []).map((c) => [String(c.criterion ?? "").trim(), c]));
  const missing = criteria.filter((c) => { const r = recorded.get(c); return r === undefined || !criterionSettled(r, false, blockDeferral); });
  if (missing.length === 0) return null;
  return `Refused: a task of Execution Block ${block} records its row's acceptance criteria verbatim, each met${blockDeferral ? ` or deferred to ${block}'s verification ("${DEFERRED_TO_BLOCK_VERIFICATION}")` : ""} — missing, unmet or rewritten: ${missing.map((c) => `"${c}"`).join(", ")}. The row's criteria, as the plugin splits them (record each one verbatim): ${criteria.map((c, i) => `${i + 1}. "${c}"`).join("; ")}.`;
}

/**
 * ENG-003. How an `in-progress` write relates to a run already on record:
 *
 *   start    (default) a new run: attempt + 1 and a fresh execution block. Refused over an
 *            active checkpointed run, so an interruption is never silently discarded.
 *   resume   the SAME run: attempt and runId unchanged, evidence kept. Refused unless the
 *            helper itself verifies the repository still matches the recorded execution.
 *   restart  a new run chosen explicitly over an active one: attempt + 1, fresh execution,
 *            `restartedFrom` naming the run it replaced.
 */
export interface WriteOptions {
  mode?: "start" | "resume" | "restart";
  /** Evidence for external upstream sources (a Figma design, a hosted spec) read in this invocation. */
  external?: ExternalInput;
}

export function writeTaskState(
  targetRoot: string,
  feature: string,
  taskId: string,
  state: string,
  payload: WritePayload = {},
  breakdownPath?: string,
  options: WriteOptions = {},
): WriteResult {
  const path = stateFilePath(targetRoot, feature);

  if (!(WRITABLE_STATES as readonly string[]).includes(state)) {
    return {
      status: "refused",
      path,
      taskId,
      reason: "invalid-state",
      summary: `Refused: "${state}" is not a writable state (${WRITABLE_STATES.join(", ")}).`,
    };
  }
  const nextState = state as TaskState;

  const a11yProblem = accessibilityProblem(payload);
  if (a11yProblem !== null) {
    return {
      status: "refused",
      path,
      taskId,
      reason: "invalid-accessibility",
      summary: a11yProblem,
    };
  }

  const devTestProblem = developerTestingProblem(payload);
  if (devTestProblem !== null) {
    return {
      status: "refused",
      path,
      taskId,
      reason: "invalid-developer-testing",
      summary: devTestProblem,
    };
  }

  // 0.9.10 (D4): a feature task in a normal or trivial Execution Block may defer a criterion only a person
  // can verify to the block's one verification; a high-risk block, a single task and every other status never.
  // A breakdown without an Execution Blocks section keeps the pre-0.9.10 behaviour exactly (no deferral at all).
  const parsedBlocks = nextState === "complete" && !isBugWork(feature) && breakdownPath !== undefined && existsSync(breakdownPath)
    ? parseExecutionBlocks(readFileSync(breakdownPath, "utf-8"))
    : null;
  const featureBlock = parsedBlocks === null ? null : blockOf(parsedBlocks, taskId);
  const blockDeferral = featureBlock !== null && (featureBlock.risk === "normal" || featureBlock.risk === "trivial");
  if (parsedBlocks?.present === true) {
    const deferred = (payload.acceptanceCriteria ?? []).filter((c) => c?.status === DEFERRED_TO_BLOCK_VERIFICATION || c?.status === DEFERRED_TO_CYCLE_VERIFICATION);
    if (deferred.length > 0 && (!blockDeferral || deferred.some((c) => c.status === DEFERRED_TO_CYCLE_VERIFICATION))) {
      const why = deferred.some((c) => c.status === DEFERRED_TO_CYCLE_VERIFICATION)
        ? `"${DEFERRED_TO_CYCLE_VERIFICATION}" is bug work's status — a feature task in a normal or trivial Execution Block uses "${DEFERRED_TO_BLOCK_VERIFICATION}"`
        : featureBlock === null
          ? `${taskId} is in no Execution Block, so nothing is deferred: its criteria are met inside the task`
          : `${taskId} is in ${featureBlock.id}, a ${featureBlock.risk ?? "unknown"}-risk block — its functional criteria are checked inside the task, early, never deferred`;
      return refuse(path, taskId, "deferral-not-allowed", `Refused: ${why} (deferred: ${deferred.map((c) => `"${String(c.criterion ?? "").trim()}"`).join(", ")}). Check them now and record them met, or record \`blocked\`.`);
    }
  }

  const verification = nextState === "complete" ? verificationProblems(payload, isBugWork(feature), blockDeferral) : [];
  if (verification.length > 0) {
    return {
      status: "refused",
      path,
      taskId,
      reason: "complete-without-verification",
      summary:
        `Refused: a terminal \`complete\` is not verified — ${verification.join("; ")}. ` +
        "A `complete` requires every acceptance criterion recorded and met, plus at least one validation entry; and where accessibility applies, cited standard IDs, at least one recorded check, and no failing Tier 1/2 check or developer test. Record `failed` or `blocked` instead.",
    };
  }

  if (nextState === "complete" && payload.developerTesting === undefined) {
    return {
      status: "refused",
      path,
      taskId,
      reason: "complete-without-developer-testing",
      summary:
        "Refused: a terminal `complete` requires the developer-testing decision — whether developer tests were required, which were added or updated or why none were, what actually ran, and developer-owned debt for anything that could not be written or run.",
    };
  }

  if (nextState === "complete" && isBugWork(feature)) {
    const text = breakdownPath !== undefined && existsSync(breakdownPath) ? readFileSync(breakdownPath, "utf-8") : "";
    const problem = bugCompletionProblem(payload, rowCells(text, taskId));
    if (problem !== null) return refuse(path, taskId, "invalid-bug-completion", problem);
  }

  // 0.9.10 (D4, 100% AC coverage): a block task records its row's acceptance criteria verbatim, each met or
  // (in a normal or trivial block) deferred — what the block's verification lists is exactly the row's text.
  if (featureBlock !== null) {
    const problem = blockCompletionProblem(payload, rowCells(readFileSync(breakdownPath as string, "utf-8"), taskId), featureBlock.id, blockDeferral);
    if (problem !== null) return refuse(path, taskId, "invalid-block-completion", problem);
  }

  const loaded = loadForWrite(path, feature, taskId);
  if ("refusal" in loaded) return loaded.refusal;
  const file = loaded.file;

  const prior = file.tasks[taskId];
  const priorExec = readExecution(prior?.execution);
  const mode = options.mode ?? "start";
  // B3b (B0 §5.4): every authorising feature write records the run's Task Breakdown — its real path,
  // repository-relative and /-separated — for the code-edit hook. Bug work never carries it.
  const planningOf = (ex: ExecutionBlock): ExecutionBlock => {
    if (isBugWork(feature)) return ex;
    const breakdown = canonicalBreakdown(targetRoot, breakdownPath);
    return breakdown === null ? ex : { ...ex, planning: { breakdown } };
  };
  const fingerprint = rowFingerprintFor(breakdownPath, taskId) ?? prior?.rowFingerprint ?? null;

  // ENG-003. Resume continues the SAME run: same attempt, same runId, same execution
  // evidence. It is refused unless the helper itself verifies the repository still
  // matches that evidence — the caller's say-so is never enough.
  if (nextState === "in-progress" && mode === "resume") {
    if (prior?.state !== "in-progress" || priorExec === null || breakdownPath === undefined) {
      return refuse(path, taskId, "resume-inconsistent",
        `Refused: ${taskId} has no checkpointed in-progress run to resume${breakdownPath === undefined ? " (and --breakdown is required to verify one)" : ""}. Start or restart it instead.`);
    }
    const verdict = evaluateExecution({
      root: targetRoot, taskId, state: prior.state, runId: prior.runId, attempt: prior.attempt,
      execution: priorExec, rowFingerprint: fingerprint, breakdownPath, external: options.external,
    });
    if (verdict.status !== "resume") {
      return { ...refuse(path, taskId, "resume-inconsistent", `Refused: ${verdict.summary}`), detail: JSON.stringify(verdict.mismatches) };
    }
    file.tasks[taskId] = { ...prior, execution: planningOf({ ...priorExec, resumes: priorExec.resumes + 1 }) };
    const failed = saveFile(path, file);
    if (failed !== null) return failed(taskId);
    return { status: "written", path, taskId, state: "in-progress", attempt: prior.attempt, runId: prior.runId,
      summary: `Resumed ${prior.runId} (resume ${priorExec.resumes + 1}); attempt unchanged.` };
  }

  if (nextState === "in-progress" && mode === "start" && prior?.state === "in-progress" && priorExec !== null) {
    return refuse(path, taskId, "active-run-exists",
      `Refused: ${prior.runId} is an active, checkpointed run. Evaluate it with \`resume\`, then write --mode resume or --mode restart — a plain start would silently discard it.`);
  }

  // A new run is announced by `in-progress`, and that is the only thing that advances the
  // attempt counter. A terminal write belongs to the run already in flight and keeps its number.
  const attempt =
    nextState === "in-progress" ? (prior?.attempt ?? 0) + 1 : (prior?.attempt ?? 1);
  const runId = `${taskId}-attempt-${attempt}`;

  let execution: ExecutionBlock | undefined;
  if (nextState === "in-progress") {
    execution = planningOf(newExecution(targetRoot, taskId, runId, payload, breakdownPath, fingerprint,
      mode === "restart" ? (prior?.runId ?? null) : null, options.external));
  } else if (priorExec !== null && priorExec.runId === runId) {
    execution = nextState === "complete" ? planningOf({ ...priorExec, outcome: nextState }) : { ...priorExec, outcome: nextState };
  }

  // Part D. A terminal `complete` may not cite a validation the run recorded if that
  // result no longer holds — its files or its planning basis moved after it ran.
  const completionWarnings: string[] = [];
  if (nextState === "complete" && execution !== undefined) {
    const docs = resolveDocs(targetRoot, breakdownPath, options.external);
    const now = currentBasis(docs, taskId, fingerprint, execution.probes);
    const verdicts = validationVerdicts(targetRoot, execution, now, unverifiableRefs(docs), basisLineEndingForms(docs, taskId, fingerprint, execution.probes));
    const stale: string[] = [];
    for (const v of payload.validation ?? []) {
      const match = verdicts.find((x) => x.record.command === v.command);
      if (match === undefined) continue;
      for (const w of match.warnings) completionWarnings.push(`"${v.command}": ${w}`);
      if (!match.valid) stale.push(`"${v.command}": ${match.reasons.join("; ")}`);
      else if (match.record.result !== v.result) stale.push(`"${v.command}": recorded ${match.record.result}, reported ${v.result}`);
    }
    if (stale.length > 0) {
      return refuse(path, taskId, "complete-with-stale-validation",
        `Refused: the completion report cites validation results that no longer hold — ${stale.join(" | ")}. Rerun them, checkpoint the new results, then record completion.`);
    }
  }

  file.tasks[taskId] = {
    state: nextState,
    provenance: "plugin-verified",
    attempt,
    runId,
    rowFingerprint: fingerprint,
    platform: payload.platform ?? prior?.platform ?? null,
    head: payload.head ?? null,
    filesChanged: payload.filesChanged ?? [],
    standardIds: payload.standardIds ?? [],
    validation: payload.validation ?? [],
    acceptanceCriteria: payload.acceptanceCriteria ?? [],
    deviations: payload.deviations ?? [],
    blockers: payload.blockers ?? [],
    ...(payload.accessibility !== undefined ? { accessibility: payload.accessibility } : {}),
    ...(payload.verificationDebt !== undefined ? { verificationDebt: payload.verificationDebt } : {}),
    ...(payload.developerTesting !== undefined ? { developerTesting: payload.developerTesting } : {}),
    ...(execution !== undefined ? { execution } : {}),
  };

  const failed = saveFile(path, file);
  if (failed !== null) return failed(taskId);

  return {
    status: "written",
    path,
    taskId,
    state: nextState,
    attempt,
    runId,
    summary: `Recorded ${taskId} as ${nextState} (${runId}).`,
    ...(completionWarnings.length > 0 ? { warnings: completionWarnings } : {}),
  };
}

function refuse(path: string, taskId: string, reason: NonNullable<WriteResult["reason"]>, summary: string): WriteResult {
  return { status: "refused", path, taskId, reason, summary };
}

/** Load the existing store for a write, or the refusal that stops it. An absent file is an empty store. */
function loadForWrite(path: string, feature: string, taskId: string): { file: TaskStateFile } | { refusal: WriteResult } {
  const file: TaskStateFile = {
    taskStateSchemaVersion: CURRENT_SCHEMA_VERSION,
    feature,
    producedBy: { plugin: "ono-mobile-dev-plugin", version: PLUGIN_VERSION },
    tasks: {},
  };
  if (!existsSync(path)) return { file };
  let existing: unknown;
  try {
    existing = JSON.parse(readFileSync(path, "utf-8"));
  } catch (e) {
    return {
      refusal: {
        status: "refused",
        path,
        taskId,
        reason: "unparseable",
        summary: "Refused: the existing task-state file could not be parsed. Fix or delete it before recording state.",
        detail: e instanceof Error ? e.message : String(e),
      },
    };
  }
  if (isRecord(existing)) {
    const schema =
      typeof existing.taskStateSchemaVersion === "number" ? existing.taskStateSchemaVersion : 0;
    if (schema > CURRENT_SCHEMA_VERSION) {
      return { refusal: refuse(path, taskId, "schema-too-new", `Refused: the existing file is schema ${schema}, newer than the supported ${CURRENT_SCHEMA_VERSION}.`) };
    }
    if (typeof existing.feature === "string" && existing.feature !== feature) {
      return { refusal: refuse(path, taskId, "feature-mismatch", `Refused: the existing file records feature "${existing.feature}", not "${feature}".`) };
    }
    if (isRecord(existing.tasks)) {
      for (const [id, raw] of Object.entries(existing.tasks)) {
        if (isRecord(raw)) file.tasks[id] = raw as unknown as TaskRecord;
      }
    }
  }
  return { file };
}

/** Sorted, pretty-printed, atomic. Returns null on success, or a builder for the failure result. */
function saveFile(path: string, file: TaskStateFile): null | ((taskId: string) => WriteResult) {
  const ordered: Record<string, TaskRecord> = {};
  for (const id of Object.keys(file.tasks).sort((a, b) => a.localeCompare(b))) {
    ordered[id] = file.tasks[id];
  }
  try {
    writeAtomic(path, `${JSON.stringify({ ...file, tasks: ordered }, null, 2)}\n`);
    return null;
  } catch (e) {
    return (taskId: string) => ({
      status: "unreadable",
      path,
      taskId,
      reason: "write-failed",
      summary: "Task state could not be written; the previous file is unchanged.",
      detail: e instanceof Error ? e.message : String(e),
    });
  }
}

function rowFingerprintFor(breakdownPath: string | undefined, taskId: string): string | null {
  if (breakdownPath === undefined || breakdownPath === "" || !existsSync(breakdownPath)) return null;
  try {
    return parseBreakdown(taskRowsText(readFileSync(breakdownPath, "utf-8")))[taskId]?.fingerprint ?? null;
  } catch {
    return null;
  }
}

const excludedFor = (docs: ReturnType<typeof resolveDocs>): ((rel: string) => boolean) => {
  const artifacts = upstreamArtifacts(docs);
  return (rel) => artifacts.has(rel) || isStoreArtifact(rel);
};

function rowFilesFor(targetRoot: string, docs: ReturnType<typeof resolveDocs>, taskId: string): string[] {
  const row = rowCells(docs.breakdown.buf?.toString("utf-8") ?? "", taskId);
  const files = filesFromCell(row?.["files touched"]).map((f) => normalizeRel(targetRoot, f));
  return [...new Set(files.filter((f): f is string => f !== null))].sort();
}

/**
 * The execution block a new run starts with: the repository baseline, the confirmed
 * context, the upstream fingerprints the run is built against, and the row's files.
 */
function newExecution(
  targetRoot: string,
  taskId: string,
  runId: string,
  payload: WritePayload,
  breakdownPath: string | undefined,
  rowFingerprint: string | null,
  restartedFrom: string | null,
  external?: ExternalInput,
): ExecutionBlock {
  const docs = resolveDocs(targetRoot, breakdownPath, external);
  const now = currentBasis(docs, taskId, rowFingerprint);
  const upstream: Record<string, string | null> = {};
  for (const k of UPSTREAM_KEYS) upstream[k] = now[k] ?? null;
  for (const k of BUG_UPSTREAM_KEYS) if (now[k] !== undefined) upstream[k] = now[k];
  const row = rowCells(docs.breakdown.buf?.toString("utf-8") ?? "", taskId);
  return {
    runId,
    baseline: captureBaseline(targetRoot, excludedFor(docs)),
    context: {
      platform: payload.platform ?? (row?.platform || null) ?? docs.breakdown.fm?.platform ?? null,
      deviceType: docs.breakdown.fm?.device_type ?? null,
      accessibility: null,
      designAttestation: null,
    },
    upstream,
    expectedFiles: rowFilesFor(targetRoot, docs, taskId),
    plan: null,
    checkpoints: [],
    validations: [],
    probes: [],
    developerTesting: null,
    review: null,
    seq: 0,
    resumes: 0,
    restartedFrom,
    outcome: null,
  };
}

/* ------------------------------------------------------------ checkpoints */

/**
 * ENG-003. What the shared implementation methodology may append for the ACTIVE run.
 * None of these is a lifecycle state: a checkpoint can never move a task to complete,
 * failed or blocked, and cannot be written for a run that is not in progress.
 */
export const CHECKPOINT_KINDS = ["context", "plan", "step", "validation", "probe", "developer-testing", "review"] as const;

const strList = (v: unknown): string[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null;

export function writeCheckpoint(
  targetRoot: string,
  feature: string,
  taskId: string,
  runId: string,
  kind: string,
  payload: unknown,
  breakdownPath?: string,
  external?: ExternalInput,
): WriteResult {
  const path = stateFilePath(targetRoot, feature);
  const loaded = loadForWrite(path, feature, taskId);
  if ("refusal" in loaded) return loaded.refusal;
  const file = loaded.file;
  const prior = file.tasks[taskId];
  const ex0 = readExecution(prior?.execution);
  if (prior?.state !== "in-progress" || ex0 === null) {
    return refuse(path, taskId, "no-active-run",
      `Refused: ${taskId} has no active checkpointed run (state: ${prior?.state ?? "unrecorded"}). Only /implement-task starts a run.`);
  }
  if (prior.runId !== runId) {
    return refuse(path, taskId, "run-mismatch", `Refused: the active run is ${prior.runId}, not ${runId}.`);
  }
  const bad = (why: string): WriteResult => refuse(path, taskId, "invalid-checkpoint", `Refused: ${kind} checkpoint — ${why}`);
  if (!(CHECKPOINT_KINDS as readonly string[]).includes(kind)) {
    return bad(`"${kind}" is not a checkpoint kind (${CHECKPOINT_KINDS.join(", ")}). Lifecycle state is written only by /implement-task.`);
  }
  if (!isRecord(payload)) return bad("the payload must be a JSON object");

  const ex: ExecutionBlock = structuredClone(ex0);
  const docs = resolveDocs(targetRoot, breakdownPath, external);
  const unver = unverifiableRefs(docs);
  const fingerprint = rowFingerprintFor(breakdownPath, taskId) ?? prior.rowFingerprint ?? null;
  const now = currentBasis(docs, taskId, fingerprint, ex.probes);
  const excluded = excludedFor(docs);
  const owned = taskOwnedFiles(ex, rowFilesFor(targetRoot, docs, taskId), excluded);
  const seq = ex.seq + 1;
  const rels = (v: unknown): string[] | null => {
    const list = strList(v);
    if (list === null) return null;
    const out = list.map((p) => normalizeRel(targetRoot, p));
    return out.every((p): p is string => p !== null) ? [...new Set(out as string[])] : null;
  };
  const snapshot = (files: string[]) => files.map((p) => ({ path: p, hash: hashRel(targetRoot, p) }));
  const resolveBasis = (refs: string[]): Record<string, string | null> | string => {
    const out: Record<string, string | null> = {};
    for (const r of refs) {
      if (unver.has(r) && now[r] === null) {
        return `basis reference "${r}" cites an external source whose content was not read in this invocation — pass the evidence of the read the work was built against (--${r === "design" ? "design" : "source"}-evidence)`;
      }
      if (!(r in now) || now[r] === null) return `basis reference "${r}" does not resolve against the current documents`;
      out[r] = now[r];
    }
    return out;
  };

  switch (kind) {
    case "context": {
      const a = payload.accessibility;
      if (a !== undefined && (!isRecord(a) || typeof a.applicable !== "boolean")) return bad("accessibility.applicable must be a boolean");
      if (payload.deviceType !== undefined && typeof payload.deviceType !== "string") return bad("deviceType must be a string");
      ex.context = {
        ...ex.context,
        ...(typeof payload.deviceType === "string" ? { deviceType: payload.deviceType } : {}),
        ...(isRecord(a)
          ? { accessibility: { applicable: a.applicable as boolean, reason: typeof a.reason === "string" ? a.reason : null, ...(strList(a.standardIds) ? { standardIds: strList(a.standardIds) as string[] } : {}) } }
          : {}),
        ...(typeof payload.designAttestation === "string" ? { designAttestation: payload.designAttestation } : {}),
      };
      break;
    }
    case "plan": {
      const expected = rels(payload.expectedFiles ?? []);
      if (expected === null) return bad("expectedFiles must be repository-relative paths inside the target root");
      if (!Array.isArray(payload.steps) || payload.steps.length === 0) return bad("a plan needs at least one step");
      const steps: PlanStep[] = [];
      for (const s of payload.steps) {
        if (!isRecord(s) || typeof s.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(s.id)) return bad("every step needs an id of letters, digits, _ or -");
        if (steps.some((x) => x.id === s.id)) return bad(`duplicate step id ${s.id}`);
        const files = rels(s.files ?? []);
        const basis = strList(s.basis ?? []);
        if (files === null) return bad(`step ${s.id}: files must be repository-relative paths inside the target root`);
        if (basis === null) return bad(`step ${s.id}: basis must be a list of basis references`);
        const resolved = resolveBasis(basis);
        if (typeof resolved === "string") return bad(`step ${s.id}: ${resolved}`);
        steps.push({ id: s.id, description: typeof s.description === "string" ? s.description : "", files, basis });
      }
      ex.plan = { expectedFiles: expected, steps };
      break;
    }
    case "step": {
      const step = ex.plan?.steps.find((s) => s.id === payload.stepId);
      if (ex.plan === null) return bad("record the plan before any step");
      if (step === undefined) return bad(`step "${String(payload.stepId)}" is not in the recorded plan`);
      const files = payload.files === undefined ? step.files : rels(payload.files);
      if (files === null) return bad("files must be repository-relative paths inside the target root");
      const basis = resolveBasis(step.basis);
      if (typeof basis === "string") return bad(basis);
      ex.checkpoints.push({ seq, stepId: step.id, stepFingerprint: stepFingerprint(step), files: snapshot(files), basis });
      break;
    }
    case "validation": {
      if (typeof payload.command !== "string" || payload.command.trim() === "") return bad("command is required");
      if (payload.result !== "pass" && payload.result !== "fail") {
        return bad(`result "${String(payload.result)}" — only "pass" or "fail" from a command that actually ran is recordable`);
      }
      const vkind = payload.kind ?? "validation";
      if (vkind !== "validation" && vkind !== "developer-test") return bad('kind must be "validation" or "developer-test"');
      const covers = payload.covers === undefined ? owned : rels(payload.covers);
      if (covers === null) return bad("covers must be repository-relative paths inside the target root");
      let refs = strList(payload.basis ?? null);
      if (refs === null) {
        const set = new Set<string>();
        for (const s of ex.plan?.steps ?? []) if (s.files.some((f) => covers.includes(f))) for (const r of s.basis) set.add(r);
        if (now["row:acceptance criteria"]) set.add("row:acceptance criteria");
        refs = [...set].sort();
      }
      const basis = resolveBasis(refs);
      if (typeof basis === "string") return bad(basis);
      // DEV-23 (0.9.5): the summary is informational text and nothing more — never evidence,
      // never part of freshness, never proof that the command ran.
      const sp = summaryProblem(payload.summary);
      if (sp !== null) return { ...bad(`${sp}. summary is optional, informational only.`), field: "summary" };
      // DEV-23: evidence, when given, must be the file the checkpoint will be judged by later —
      // inspected here with the same rule resume and completion apply (validation-evidence.ts).
      let evidence: { path: string; hash: string } | null = null;
      if (payload.evidence !== undefined) {
        const ins = inspectEvidence(targetRoot, payload.evidence);
        if (!ins.ok) return { ...bad(evidenceRefusal(payload.evidence, ins.problem, ins.detail)), field: "evidence", problem: ins.problem };
        const scope = evidenceScopeProblem(targetRoot, ins.path, ins.hash, {
          gitBaseline: ex.baseline.gitAvailable === true,
          owned: new Set(owned),
          excluded,
          dirtyAtStart: new Map(ex.baseline.dirty.map((d) => [d.path, d.hash])),
        });
        if (scope !== null) return { ...bad(evidenceRefusal(payload.evidence, scope.problem, scope.detail)), field: "evidence", problem: scope.problem };
        evidence = { path: ins.path, hash: ins.hash };
      }
      ex.validations.push({
        seq,
        kind: vkind,
        command: payload.command,
        result: payload.result,
        exitCode: typeof payload.exitCode === "number" ? payload.exitCode : null,
        covers: snapshot(covers),
        basis,
        evidence,
        ...(typeof payload.summary === "string" ? { summary: payload.summary } : {}),
      });
      break;
    }
    case "probe": {
      if (typeof payload.name !== "string" || typeof payload.command !== "string" || typeof payload.output !== "string") {
        return bad("name, command and output are required strings");
      }
      ex.probes.push({ seq, name: payload.name, command: payload.command, output: payload.output, outputFingerprint: `sha256:${createHash("sha256").update(payload.output, "utf-8").digest("hex")}` });
      break;
    }
    case "developer-testing": {
      const dt = payload.developerTesting as DeveloperTestingBlock | undefined;
      const debt = (Array.isArray(payload.verificationDebt) ? payload.verificationDebt : []) as VerificationDebtEntry[];
      const validation = latestValidations(ex.validations).map((v) => ({ command: v.command, result: v.result }));
      const problem =
        (dt === undefined ? "developerTesting is required" : null) ??
        accessibilityProblem({ verificationDebt: debt }) ??
        developerTestingProblem({ developerTesting: dt, verificationDebt: debt, validation });
      if (problem !== null) return bad(problem);
      ex.developerTesting = { seq, developerTesting: dt as DeveloperTestingBlock, verificationDebt: debt };
      break;
    }
    case "review": {
      const completed = strList(payload.completed);
      const findings = strList(payload.findings ?? []);
      if (completed === null || findings === null) return bad("completed and findings must be lists of strings");
      ex.review = { seq, completed, findings, covers: snapshot(owned) };
      break;
    }
  }

  ex.seq = seq;
  file.tasks[taskId] = { ...prior, execution: ex };
  const failed = saveFile(path, file);
  if (failed !== null) return failed(taskId);
  return { status: "written", path, taskId, state: "in-progress", attempt: prior.attempt, runId, summary: `Checkpoint ${kind} #${seq} recorded for ${runId}.` };
}

/* ------------------------------------------------------- resume / abandon */

/** ENG-003. Read-only: the deterministic resume verdict for a task's recorded run. */
export function resumeTask(targetRoot: string, feature: string, taskId: string, breakdownPath: string, external?: ExternalInput): ResumeVerdict {
  const r = readTaskState(targetRoot, feature, breakdownPath);
  let raw: Record<string, unknown> | null = null;
  if (r.available) {
    try {
      const doc = JSON.parse(readFileSync(stateFilePath(targetRoot, feature), "utf-8"));
      raw = isRecord(doc) && isRecord(doc.tasks) && isRecord(doc.tasks[taskId]) ? (doc.tasks[taskId] as Record<string, unknown>) : null;
    } catch {
      raw = null;
    }
  }
  const view = r.tasks[taskId];
  return evaluateExecution({
    root: targetRoot,
    taskId,
    state: view?.state === "unknown" || view === undefined ? null : view.state,
    runId: view?.runId ?? null,
    attempt: view?.attempt ?? null,
    execution: readExecution(raw?.execution),
    rowFingerprint: rowFingerprintFor(breakdownPath, taskId),
    breakdownPath,
    external,
  });
}

/**
 * ENG-003. Abandon the active run: record it `failed` with an explicit `abandoned`
 * outcome, keeping its attempt and runId. The working tree is never touched — the result
 * lists the task-owned files that differ from the run's baseline, so reverting any of them
 * stays a separate, confirmed decision.
 */
export function abandonTask(
  targetRoot: string,
  feature: string,
  taskId: string,
  runId: string,
  reason: string,
  breakdownPath?: string,
): WriteResult {
  const path = stateFilePath(targetRoot, feature);
  const loaded = loadForWrite(path, feature, taskId);
  if ("refusal" in loaded) return loaded.refusal;
  const file = loaded.file;
  const prior = file.tasks[taskId];
  if (prior?.state !== "in-progress") {
    return refuse(path, taskId, "no-active-run", `Refused: ${taskId} is ${prior?.state ?? "unrecorded"}; only an in-progress run can be abandoned.`);
  }
  if (prior.runId !== runId) return refuse(path, taskId, "run-mismatch", `Refused: the active run is ${prior.runId}, not ${runId}.`);
  const ex = readExecution(prior.execution);
  const docs = resolveDocs(targetRoot, breakdownPath);
  const changes = ex === null ? [] : changedSinceBaseline(targetRoot, ex, taskOwnedFiles(ex, rowFilesFor(targetRoot, docs, taskId), excludedFor(docs)));
  file.tasks[taskId] = {
    ...prior,
    state: "failed",
    filesChanged: changes,
    blockers: [`abandoned: ${reason.trim() || "no reason given"}`],
    ...(ex !== null ? { execution: { ...ex, outcome: "abandoned" } } : {}),
  };
  const failed = saveFile(path, file);
  if (failed !== null) return failed(taskId);
  return {
    status: "written",
    path,
    taskId,
    state: "failed",
    attempt: prior.attempt,
    runId,
    taskOwnedChanges: changes,
    summary: `Abandoned ${runId}; recorded as failed. ${changes.length} task-owned file(s) still differ from the run's baseline and were left untouched.`,
  };
}

/* -------------------------------------------------------------------- CLI */

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  const root = flag("root") ?? process.cwd();
  const feature = flag("feature") ?? "";
  const breakdown = flag("breakdown");
  if (isBugWork(feature) && bugKeyOf(feature) === null) {
    writeStdout(`${JSON.stringify({ status: "invalid", detail: `"${feature}" is not a bug work id (bug:<bug_key>, a path-safe key)` }, null, 2)}\n`);
    process.exit(0);
  }

  // SHARED-013: the upstream body fingerprint a command compares against a downstream
  // document's recorded `source_fingerprint`. Always exits 0 and always prints one JSON
  // object, like every other mode here, so a caller branches on `status` not exit code.
  if (mode === "fingerprint") {
    const file = flag("file");
    if (file === undefined) {
      writeStdout(`${JSON.stringify({ status: "invalid", detail: "--file is required" }, null, 2)}\n`);
      process.exit(0);
    }
    if (!existsSync(file)) {
      writeStdout(`${JSON.stringify({ status: "absent", path: file, fingerprint: null }, null, 2)}\n`);
      process.exit(0);
    }
    // ENG-003: --raw hashes the file's bytes, for an upstream input that is not a planning
    // document (a source specification). Planning documents keep the body-only fingerprint.
    const fp = process.argv.includes("--raw") ? fingerprintFile(file) : fingerprintBody(readFileSync(file));
    writeStdout(
      `${JSON.stringify(
        fp === null
          ? { status: "unparseable", path: file, fingerprint: null, detail: "no recognizable frontmatter block" }
          : { status: "ok", path: file, fingerprint: fp },
        null,
        2,
      )}\n`,
    );
    process.exit(0);
  }

  if (mode === "read") {
    writeStdout(`${JSON.stringify(readTaskState(root, feature, breakdown), null, 2)}\n`);
    process.exit(0);
  }

  // ENG-003: evidence the reading step saved for external upstream sources. Absent means
  // not read in this invocation — the sources are then unverifiable, never unchanged.
  const external: ExternalInput = {
    design: loadEvidenceFile(flag("design-evidence")),
    requirements: loadEvidenceFile(flag("source-evidence")),
  };

  const print = (v: unknown): never => {
    writeStdout(`${JSON.stringify(v, null, 2)}\n`);
    process.exit(0);
  };
  const requireBreakdown = (): string => {
    if (breakdown === undefined || breakdown === "") {
      print({ status: "invalid", detail: "--breakdown is required: resume and reconciliation are judged against the current documents" });
    }
    return breakdown as string;
  };

  // ENG-003: the design-reference fingerprint of a planning document's four fields,
  // which /analyze-feature stamps as `design_reference_fingerprint`.
  if (mode === "design-fingerprint") {
    const file = flag("file");
    const fm = file !== undefined && existsSync(file) ? readFrontmatter(readFileSync(file)) : null;
    if (fm === null) print({ status: file === undefined ? "invalid" : "unparseable", path: file ?? null, fingerprint: null });
    const st = designReferenceState(root, fm as Record<string, string | null>, external.design);
    print(st.fingerprint === null
      ? { status: "unverifiable", path: file, fingerprint: null, detail: st.detail }
      : { status: "ok", path: file, fingerprint: st.fingerprint, detail: st.detail });
  }

  // ENG-003: the content fingerprint of a source specification — a repository file by its
  // bytes, an external URL by the evidence of its content — stamped as `source_fingerprint`.
  if (mode === "source-fingerprint") {
    const source = flag("source");
    if (source === undefined) print({ status: "invalid", detail: "--source is required" });
    const r = sourceFingerprint(root, source as string, external.requirements);
    print(r.fingerprint === null
      ? { status: "unverifiable", source, fingerprint: null, detail: r.detail }
      : { status: "ok", source, fingerprint: r.fingerprint, detail: r.detail });
  }

  // ENG-003: the upstream SDLC chain verdict and its earliest stale stage.
  if (mode === "chain") print({ status: "ok", ...chainStatus(root, requireBreakdown(), external) });

  // ENG-003: the read-only resume verdict for one task's recorded run. 0.9.6 (DEV-16 B3a): for feature
  // work it also carries the implementation gate's verdict — informational, never authorising.
  if (mode === "resume") {
    const bd = requireBreakdown();
    const verdict = resumeTask(root, feature, flag("task") ?? "", bd, external);
    if (isBugWork(feature)) print(verdict);
    const g = await import("./feature-task-gate.ts");
    const stop = g.featureTaskPrecondition(root, feature, flag("task") ?? "", "resume", bd);
    print({ ...verdict, implementation_gate: stop === null ? { allowed: true, reason: null, summary: null } : { allowed: false, reason: stop.reason, summary: stop.summary, route: stop.route ?? null } });
  }

  // ENG-003: append a checkpoint to the active run. The only write the shared
  // implementation methodology may perform; it can never set a lifecycle state.
  // 0.9.5 (DEV-21/22): a direct write for bug work runs under the bug's lifecycle lock, after the
  // preconditions of what it does (scripts/bug-task-gate.ts) — authorising writes need the full
  // implementation gate and the cycle's code-edit approval; stopping writes need none. Loaded at
  // run time, only for bug work, so this module's static imports stay as they were.
  // 0.9.6 (DEV-16 B3a): feature work likewise — every write under the feature's lock, authorising writes
  // after the feature task gate (scripts/feature-task-gate.ts: planning approved and current, the run's
  // breakdown the feature's own, the task's question gate); stopping writes and checkpoints need none.
  const guarded = async (op: "start" | "restart" | "resume" | "complete" | "checkpoint" | "stop", run: () => unknown): Promise<unknown> => {
    if (!isBugWork(feature)) {
      const f = await import("./feature-task-gate.ts");
      return f.guardedFeatureWrite(existsSync(root) ? realpathSync(root) : root, feature, flag("task") ?? "", op, breakdown, run);
    }
    const g = await import("./bug-task-gate.ts");
    return g.guardedBugWrite(existsSync(root) ? realpathSync(root) : root, feature, flag("task") ?? "", op, { qaRepo: flag("qa-repo"), report: flag("report") }, run);
  };

  if (mode === "checkpoint") {
    let payload: unknown = {};
    try {
      payload = JSON.parse(flag("payload") ?? "{}");
    } catch (e) {
      print({ status: "refused", path: stateFilePath(root, feature), taskId: flag("task") ?? "", reason: "unparseable", summary: "Refused: --payload is not valid JSON.", detail: e instanceof Error ? e.message : String(e) });
    }
    const bd = requireBreakdown();
    print(await guarded("checkpoint", () => writeCheckpoint(root, feature, flag("task") ?? "", flag("run") ?? "", flag("kind") ?? "", payload, bd, external)));
  }

  // ENG-003: abandon the active run. Lifecycle — /implement-task only.
  if (mode === "abandon") {
    const bd = requireBreakdown();
    print(await guarded("stop", () => abandonTask(root, feature, flag("task") ?? "", flag("run") ?? "", flag("reason") ?? "", bd)));
  }

  if (mode === "write") {
    const taskId = flag("task") ?? "";
    const state = flag("state") ?? "";
    const rawPayload = flag("payload");
    let payload: WritePayload = {};
    if (rawPayload !== undefined) {
      try {
        payload = JSON.parse(rawPayload) as WritePayload;
      } catch (e) {
        writeStdout(
          `${JSON.stringify(
            {
              status: "refused",
              path: stateFilePath(root, feature),
              taskId,
              reason: "unparseable",
              summary: "Refused: --payload is not valid JSON.",
              detail: e instanceof Error ? e.message : String(e),
            },
            null,
            2,
          )}\n`,
        );
        process.exit(0);
      }
    }
    const head = flag("head");
    if (head !== undefined) payload.head = head;
    const writeMode = (flag("mode") ?? "start") as WriteOptions["mode"];
    const op = state === "in-progress" ? (writeMode === "restart" ? "restart" : writeMode === "resume" ? "resume" : "start") : state === "complete" ? "complete" : "stop";
    const result = await guarded(op, () => writeTaskState(root, feature, taskId, state, payload, breakdown, { mode: writeMode, external }));
    writeStdout(`${JSON.stringify(result, null, 2)}\n`);
    process.exit(0);
  }

  writeStdout(
    `${JSON.stringify(
      {
        status: "refused",
        path: "",
        taskId: "",
        reason: "invalid-state",
        summary: 'Refused: first argument must be one of read, write, checkpoint, resume, abandon, chain, fingerprint, design-fingerprint, source-fingerprint.',
      },
      null,
      2,
    )}\n`,
  );
  process.exit(0);
}

const invokedDirectly =
  process.argv[1] !== undefined && /task-state\.ts$/.test(realpathSync(process.argv[1]));
if (invokedDirectly) void main();
