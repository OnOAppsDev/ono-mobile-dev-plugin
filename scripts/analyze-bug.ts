/**
 * analyze-bug.ts
 *
 * The deterministic half of `/analyze-bug` (Bug Development Flow, Step 4). The command owns
 * the judgement — routing questions, Project Knowledge, root cause, fix design, tasks, the
 * approval conversation; this helper owns every decision that must come out the same twice:
 *
 *   start     read-only. Runs bug intake (scripts/bug-intake.ts) and reads any existing plan
 *             at docs/bugs/<bug_key>/bug-work-plan.md, then names exactly one outcome — and,
 *             when the flow may proceed, the routing a human already confirmed (if any) and
 *             the capability QA bound (if any). When plan content is to be written it names
 *             the planning subagent (`planner`); on `BUG_PLAN_APPROVED`, the `next_command`
 *             (scripts/next-command.ts, docs/command-handoff.md).
 *   scaffold  writes the cycle-1 draft plan's deterministic half — frontmatter identity from
 *             intake, the routing and capability, Reproduction Evidence, Observed vs Expected,
 *             and the empty sections the analysis fills. Only when `start` says
 *             `BUG_PLAN_NEW` or `BUG_PLAN_REGENERATE`; never over an approved, stale or
 *             invalid plan.
 *   persist-evidence  writes the canonical evidence snapshot, docs/bugs/<bug_key>/bug-report.json
 *             (scripts/bug-evidence.ts) from an explicit source — once; never over different
 *             evidence the plan has not reconciled to. compare-evidence is its read-only twin.
 *             With no source, every command reads the snapshot instead (Bug Flow P1.5).
 *   check     read-only. The plan is a valid bug-work-plan, still matches intake, and meets
 *             the generation rules (docs/bug-work-plan-contract.md, "Generation").
 *
 * It never reads Project Knowledge (that is the repo-knowledge-consumer skill's job, and
 * Project Knowledge never decides whether a bug exists), never writes a QA repository,
 * never creates task state, never approves (scripts/work-approval.ts does) and reads no clock.
 * Since 0.9.5 the only processes it can cause are read-only git calls made by the helpers it uses
 * (approved-content recovery, the lifecycle record's committed copies) and, for its CLI writes,
 * the lock's `git rev-parse --git-common-dir`.
 *
 * Always exits 0 and prints one JSON object; callers branch on `outcome` / `ok`.
 *
 *   node --no-warnings scripts/analyze-bug.ts start    <ref-args> --root <TARGET_ROOT>
 *   node --no-warnings scripts/analyze-bug.ts scaffold <ref-args> --root <TARGET_ROOT>
 *        [--platform <p> --device-type <d>] [--capability <id>] [--author <name>] [--date YYYY-MM-DD]
 *   node --no-warnings scripts/analyze-bug.ts check    <ref-args> --root <TARGET_ROOT>
 *
 *   <ref-args>  BUG-27 | qa=BUG-27 | qa=BUG-27,external=KEY  --qa-repo <path>
 *             | --external <key> --report <file.json>
 *             | --origin dev-review|dev-testing|production --report <file.json>
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "fs";
import { dirname, join, relative, resolve, sep } from "path";
import { randomBytes } from "crypto";
import { lookupQaBug, normalizeBug, isSafeKey, evidenceFingerprint } from "./bug-intake.ts";
import { validateBugWorkPlan, bugWorkPlanPath, BUG_WORK_PLAN_FIELDS, BUG_WORK_PLAN_SECTIONS, DEVELOPER_FAILED_BUILD, DEVELOPER_CYCLE_LABEL, HISTORY_INTEGRITY_LABEL } from "./bug-work-plan.ts";
import { nextCommand, subagentType } from "./next-command.ts";
import { afterCycle, checkVerification } from "./bug-verification.ts";
import { compareEvidence as compareSnapshot, describeSource, intakeFromSnapshot, readSnapshot, saveSnapshot, snapshotPath } from "./bug-evidence.ts";
import { ensureSnapshot, recoverApproved, rewriteFrontmatterValues, verifyApproval } from "./work-approval.ts";
import { deriveScope } from "./edit-approval.ts";
import { readDisposition, describe as describeDisposition, type Disposition } from "./bug-disposition.ts";
import { writeAtomic } from "./atomic-file.ts";
import { withBugLocks } from "./lifecycle-lock.ts";
import { fingerprintBody, readFrontmatter, splitDocument } from "./migrate-planning-doc.ts";
import { canonicalLineEndings, matchesSomeLineEndingForm } from "./line-endings.ts";
import { rowCells, sectionFingerprints } from "./task-resume.ts";
import { readTaskState, stateFilePath, BUG_REPRO_CRITERION, splitAcceptanceCriteria } from "./task-state.ts";
import { writeStdout } from "./write-output.ts";
import { planSection, planSectionSpan } from "./plan-sections.ts";
// 0.9.0 — the single-target routing exception, and nothing else: Project Knowledge is read here
// only to prove the repository's one routing pair (routing section). It never decides whether
// the bug exists, its capability, its fix or any approval.
import { readRepoKnowledge, singleRoutingTarget, MANIFEST_REL } from "./read-repo-knowledge.ts";
import { BEHAVIOUR_DECISION, behaviourDecision, expectedUnresolved, rootCauseCallsDeliberate } from "./expected-result.ts";
import { premiseProblem, recordPremises } from "./plan-premises.ts";

const PLUGIN_ROOT = dirname(import.meta.dirname ?? __dirname);
const TEMPLATE = join(PLUGIN_ROOT, "templates/bug-work-plan-template.md");
const PLATFORMS = ["react-native", "react", "ios", "android"];
const DEVICE_TYPES = ["mobile", "tv"];
const DEV_ORIGIN_FLAGS = ["dev-review", "dev-testing", "production"];
/** The fix task's first acceptance criterion begins with exactly this. */
export const REPRO_CRITERION = BUG_REPRO_CRITERION;
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9 ._@+-]{0,99}$/;

export interface BugRequest {
  root: string;
  ref?: string;
  qaRepo?: string;
  external?: string;
  origin?: string;
  report?: string;
  platform?: string;
  deviceType?: string;
  capability?: string;
  author?: string;
  date?: string;
  /** The original document a --report was extracted from, once (provenance only). */
  sourceDocument?: string;
  /** `manual` when the --report is hand-prepared structured evidence. */
  sourceType?: string;
  /** compare-evidence: the bug whose snapshot the source is compared with (defaults to the source's own key). */
  key?: string;
}

/* ------------------------------------------------------------------ intake */

/** The request → one intake call, exactly as bug-intake.ts defines it. Shared with /implement-task's bug gate. */
export function runIntake(req: BugRequest): { result?: Record<string, any>; refusal?: { outcome: string; reason: string }; evidenceRef?: string; evidenceSource?: string } {
  const isDev = req.origin !== undefined;
  const modes = [req.ref !== undefined, req.external !== undefined, isDev].filter(Boolean).length;
  if (modes === 0) return { refusal: { outcome: "BUG_REF_REQUIRED", reason: "name the bug: a QA ref (BUG-27 / qa=BUG-27 with --qa-repo), --external <key> --report <file>, or --origin dev-review|dev-testing|production --report <file>" } };
  if (modes > 1) return { refusal: { outcome: "BUG_REF_CONFLICT", reason: "give exactly one of: a QA ref, --external, --origin" } };
  // Bug Flow P1.5: with no source, a bug that already has a canonical evidence snapshot is read from it.
  const snapKey = !req.qaRepo && !req.report ? (req.ref !== undefined ? req.ref.replace(/^(bug:|qa=)/, "") : req.external) : undefined;
  if (snapKey !== undefined && req.root && existsSync(req.root) && snapshotPath(snapKey) !== null) {
    const got = intakeFromSnapshot(realpathSync(req.root), snapKey);
    if ("invalid" in got) return { refusal: { outcome: "BUG_EVIDENCE_SNAPSHOT_INVALID", reason: `${got.invalid} — re-run /analyze-bug with the original source to persist it again` } };
    if ("result" in got) return { result: got.result, evidenceRef: got.evidenceRef, evidenceSource: got.evidence_source };
    // 0.9.9 (C6): a plan written before the snapshot existed (before 0.9.5) resumes from its own recorded
    // evidence — never re-derived, never persisted as a snapshot, and its expected result reads as legacy.
    if (!req.report && (req.external !== undefined || !req.qaRepo)) {
      const legacy = intakeFromPlan(realpathSync(req.root), snapKey);
      if (legacy !== null) return { result: legacy, evidenceRef: bugWorkPlanPath(snapKey) as string, evidenceSource: "legacy-plan" };
    }
  }
  if (req.ref !== undefined) {
    if (!req.qaRepo) return { refusal: { outcome: "BUG_QA_REPO_REQUIRED", reason: "a QA bug is read from its QA repository — pass --qa-repo <path>; it is never searched for or guessed" } };
    const result = lookupQaBug(req.qaRepo, req.ref);
    return { result, evidenceRef: result.provenance?.evidence?.path, evidenceSource: "explicit" };
  }
  if (isDev && !DEV_ORIGIN_FLAGS.includes(req.origin as string)) {
    return { refusal: { outcome: "BUG_REF_REQUIRED", reason: `--origin must be one of ${DEV_ORIGIN_FLAGS.join(", ")} (an external tracker bug uses --external)` } };
  }
  if (!req.report) return { refusal: { outcome: "BUG_REPORT_REQUIRED", reason: "an external or Dev-discovered bug needs its report: --report <file.json>" } };
  let report: Record<string, unknown>;
  try {
    report = JSON.parse(readFileSync(req.report, "utf-8"));
    if (!report || typeof report !== "object" || Array.isArray(report)) throw new Error("not a JSON object");
  } catch (e) {
    return {
      result: { ok: false, status: "invalid", context_level: "insufficient", code: "INVALID_REPORT", reason: `--report ${req.report} is not a readable JSON report: ${(e as Error).message}`, missing: ["report_source"], dev_may_start: false },
    };
  }
  const input = req.external !== undefined ? { ...report, origin: "external", external_ref: req.external } : { ...report, origin: req.origin };
  return { result: normalizeBug(input, { source: "report-file", path: req.report }), evidenceRef: req.report, evidenceSource: "explicit" };
}

/**
 * 0.9.9 (C6): a valid plan's own recorded evidence, shaped like an intake result, or null. Its
 * fingerprint is the plan's (the evidence it was approved against), so no drift is invented; the
 * source is declared (`legacy-plan`) and nothing is written from it.
 */
export function intakeFromPlan(root: string, key: string): Record<string, any> | null {
  const rel = bugWorkPlanPath(key);
  if (rel === null || !existsSync(join(root, rel))) return null;
  const buf = readFileSync(join(root, rel));
  const v = validateBugWorkPlan(buf);
  if (!v.ok || v.frontmatter?.bug_key !== key) return null;
  const fm = v.frontmatter;
  // Review 0.9.9 (P0): only approved legacy work resumes this way. A draft without its snapshot is read
  // from its source again — otherwise deleting the snapshot would erase an unknown expected result.
  if (fm.approved_cycle === null || fm.approved_cycle === undefined || fm.approved_cycle === "null") return null;
  const text = canonicalLineEndings(buf).toString("utf-8");
  const title = /^# Bug Work Plan — [^:]+: (.+)$/m.exec(text)?.[1]?.trim() ?? key;
  const repro = sectionText(text, "Reproduction Evidence");
  const steps = [...(/^- \*\*Steps:\*\*\s*$([\s\S]*?)(?=^- \*\*|(?![\s\S]))/m.exec(repro)?.[1] ?? "").matchAll(/^\s+\d+\.\s+(.+)$/gm)].map((m) => m[1].trim());
  const ove = sectionText(text, "Observed vs Expected");
  const strip = (s: string | undefined) => (s ?? "").replace(/\s*\[(evidence|reused|inference|unknown)[^\]]*\]/g, "").replace(/\s*\(basis: [^)]*\)\s*$/, "").trim();
  const actual = strip(/^- \*\*Observed:\*\*\s*(.+)$/m.exec(ove)?.[1]);
  const expected = strip(/^- \*\*Expected:\*\*\s*(.+)$/m.exec(ove)?.[1]);
  if (!fm.origin || !steps.length || !actual) return null;
  return {
    ok: true, status: "ready_for_dev", dev_may_start: true, context_level: fm.qa_bug_id ? "partial" : "full", qa_state: null, qa_state_verified: false,
    reason: "Legacy plan: no evidence snapshot and no source — resumed from the evidence the plan recorded.",
    warnings: [{ code: "EVIDENCE_SNAPSHOT_MISSING_LEGACY", message: `no canonical evidence snapshot exists for this plan (written before 0.9.5) — it resumes from the evidence it recorded (${rel}); pass the original source to /analyze-bug once to persist a snapshot` }],
    provenance: { evidence: { source: "legacy-plan", path: rel }, state: null },
    identity: { work_type: "bug", bug_key: key, qa_bug_id: fm.qa_bug_id ?? null, external_ref: fm.external_ref ?? null, origin: fm.origin, found_in_build: fm.found_in_build ?? null, surfaces: fm.surfaces ?? [], capability: fm.capability ?? null, related_feature: fm.related_feature ?? null },
    evidence: { title, description: null, steps, expected, actual, severity: null, environment: null, linked_cases: [], related_scopes: [], expected_basis: "legacy", expected_source: null },
    expected_unresolved: false,
    bug_evidence_fingerprint: fm.bug_evidence_fingerprint,
    qa: null, reopened: null,
  };
}

/* ---------------------------------------------------------------- routing */

/** Approved Task Breakdowns of the related feature under docs/ — the routing a human confirmed for it. */
function featureBreakdowns(root: string, feature: string): Array<{ path: string; platform: string; device_type: string }> {
  const out: Array<{ path: string; platform: string; device_type: string }> = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 6 || !existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!["node_modules", ".git", "bugs", "tasks"].includes(e.name)) walk(p, depth + 1);
      } else if (e.name.endsWith(".md")) {
        const fm = readFrontmatter(readFileSync(p));
        const v = fm?.values ?? {};
        if (fm && v.feature?.trim() === feature && fm.keys.includes("dev_plan_link") && v.status?.trim() === "approved") {
          out.push({ path: relative(root, p).split(sep).join("/"), platform: (v.platform ?? "").trim(), device_type: (v.device_type ?? "").trim() });
        }
      }
    }
  };
  walk(join(root, "docs"), 0);
  return out;
}

/**
 * Routing, in this precedence (docs/bug-work-plan-contract.md § Routing):
 *   1. `existing-plan` — carried from the existing plan, as recorded;
 *   2. the related feature's one approved Task Breakdown — as a human confirmed it;
 *   3. `repo-single-target` (0.9.0) — only for a bug with no related feature, when validated
 *      Project Knowledge proves the repository supports exactly one routing pair and the
 *      ticket's evidence does not contradict it (`repoSingleTarget`);
 *   4. otherwise the developer confirms it from repo-analyst's detection.
 * The tracker's affected surfaces and environment are corroborating evidence — they may
 * disambiguate among the targets the repository supports, never add one.
 */
function routing(root: string, identity: Record<string, any>, plan: Record<string, any> | null, environment: string | null = null, planBody: string | null = null) {
  const corroborating_surfaces = identity.surfaces ?? [];
  const corroborating_environment = environment;
  if (plan) {
    const recorded = planBody === null ? null : recordedRouting(planBody);
    return { platform: plan.platform, device_type: plan.device_type, source: "existing-plan", requires_confirmation: false, reason: "the routing confirmed for the existing plan", recorded, corroborating_surfaces, corroborating_environment };
  }
  const ask = (reason: string, extra: Record<string, unknown> = {}) => ({ platform: null, device_type: null, source: null, requires_confirmation: true, reason, corroborating_surfaces, corroborating_environment, ...extra });
  if (!identity.related_feature) {
    const single = repoSingleTarget(root, corroborating_surfaces, environment);
    if (single.ok) {
      return {
        platform: single.platform,
        device_type: single.device_type,
        source: "repo-single-target",
        requires_confirmation: false,
        reason: `the repository's single target, proven by Project Knowledge (surfaces ${single.surfaces.join(", ")}, knowledge at ${single.knowledge_head.slice(0, 12)})`,
        evidence: { surfaces: single.surfaces, knowledge_head: single.knowledge_head, manifest: MANIFEST_REL, mapping: single.mapping },
        corroborating_surfaces,
        corroborating_environment,
      };
    }
    return ask("no related feature with human-confirmed routing — confirm the platform and device type once", { repo_single_target: { eligible: false, reason: single.reason } });
  }
  const found = featureBreakdowns(root, identity.related_feature);
  if (found.length !== 1) return ask(`related feature ${identity.related_feature} has ${found.length} approved Task Breakdowns — confirm the platform and device type once`);
  const [b] = found;
  if (!PLATFORMS.includes(b.platform) || !DEVICE_TYPES.includes(b.device_type)) return ask(`${b.path} does not carry a valid platform and device type — confirm them once`);
  return { platform: b.platform, device_type: b.device_type, source: b.path, requires_confirmation: false, reason: `inherited from the approved Task Breakdown of related feature ${identity.related_feature}`, corroborating_surfaces, corroborating_environment };
}

/**
 * What a ticket's surface or environment says about routing — exact names only (trimmed,
 * case-insensitive). Anything else is unrecognised, and unrecognised evidence is never read as
 * agreement: the developer confirms.
 */
const TICKET_TARGETS: Readonly<Record<string, { platform?: string; device?: string }>> = {
  android: { platform: "android" },
  "android tv": { platform: "android", device: "tv" },
  "android-tv": { platform: "android", device: "tv" },
  androidtv: { platform: "android", device: "tv" },
  "google tv": { platform: "android", device: "tv" },
  "google-tv": { platform: "android", device: "tv" },
  ios: { platform: "ios", device: "mobile" },
  ipados: { platform: "ios", device: "mobile" },
  iphone: { platform: "ios", device: "mobile" },
  ipad: { platform: "ios", device: "mobile" },
  tvos: { platform: "ios", device: "tv" },
  "apple tv": { platform: "ios", device: "tv" },
  "apple-tv": { platform: "ios", device: "tv" },
  appletv: { platform: "ios", device: "tv" },
  "react native": { platform: "react-native" },
  "react-native": { platform: "react-native" },
  expo: { platform: "react-native" },
  tv: { device: "tv" },
  mobile: { device: "mobile" },
  phone: { device: "mobile" },
  tablet: { device: "mobile" },
};

/**
 * One piece of ticket evidence against the proven pair: agrees, contradicts, or is not
 * recognised. A declared surface id agrees (it is one of the targets that proved the pair). In
 * a React Native app the OS (`ios`, `android`) is a surface of the one platform, never another.
 */
export function ticketEvidence(value: string, pair: { platform: string; device_type: string }, surfaceIds: string[]): "agrees" | "contradicts" | "unrecognised" {
  const v = value.trim().toLowerCase();
  if (surfaceIds.some((id) => id.trim().toLowerCase() === v)) return "agrees";
  const t = TICKET_TARGETS[v];
  if (t === undefined) return "unrecognised";
  if (t.device !== undefined && t.device !== pair.device_type) return "contradicts";
  if (t.platform === undefined || t.platform === pair.platform) return "agrees";
  if (pair.platform === "react-native" && (t.platform === "ios" || t.platform === "android")) return "agrees";
  return "contradicts";
}

/**
 * 0.9.2 — the deployment-environment words that are neutral in a ticket's Environment field:
 * they say where or when, never which platform. A closed list: any other word is unrecognised.
 */
export const NEUTRAL_ENVIRONMENT_WORDS: ReadonlySet<string> = new Set([
  "production", "prod", "staging", "stg", "stage", "qa", "uat", "dev", "development", "test", "testing",
  "beta", "alpha", "release", "rc", "preprod", "sandbox", "live", "internal", "debug",
]);
/**
 * A version or build number, strictly bounded: digits with up to three dot-separated parts, an
 * optional leading `v`, an optional `-rc` / `-beta` / `-alpha` suffix with digits, or `#<digits>`.
 * Nothing else — so `4.2-androidtv` or `v5-tvos` is never absorbed as a version.
 */
const VERSION_TOKEN = /^(v?\d{1,9}(\.\d{1,9}){0,3}(-(rc|beta|alpha)\d{0,3})?|#\d{1,9})$/;
/** The multi-word target names, matched as whole words, longest first (never as substrings). */
const TARGET_PHRASES = Object.keys(TICKET_TARGETS).filter((k) => k.includes(" ")).map((k) => k.split(" ")).sort((a, b) => b.length - a.length);

/**
 * The Environment field read word by word (0.9.2). Neutral words and strict version numbers say
 * nothing about routing; a declared surface id or an exact canonical target name is evidence and
 * is judged like any ticket evidence; any other word makes the whole value unrecognised. Every
 * evidence word counts: one contradiction is a contradiction, whatever else agrees.
 */
export function environmentEvidence(value: string, pair: { platform: string; device_type: string }, surfaceIds: string[]): "neutral" | "agrees" | "contradicts" | "unrecognised" {
  const words = value.trim().toLowerCase().split(/[\s,;:|/()\[\]]+/).filter((w) => w !== "");
  if (words.length === 0) return "neutral";
  const ids = new Set(surfaceIds.map((id) => id.trim().toLowerCase()));
  const verdicts: Array<"agrees" | "contradicts" | "unrecognised"> = [];
  for (let i = 0; i < words.length; ) {
    const phrase = TARGET_PHRASES.find((p) => p.every((w, k) => words[i + k] === w));
    if (phrase) {
      verdicts.push(ticketEvidence(phrase.join(" "), pair, surfaceIds));
      i += phrase.length;
      continue;
    }
    const w = words[i++];
    if (ids.has(w) || TICKET_TARGETS[w] !== undefined) verdicts.push(ticketEvidence(w, pair, surfaceIds));
    else if (!NEUTRAL_ENVIRONMENT_WORDS.has(w) && !VERSION_TOKEN.test(w)) verdicts.push("unrecognised");
  }
  if (verdicts.includes("contradicts")) return "contradicts";
  if (verdicts.includes("unrecognised")) return "unrecognised";
  return verdicts.length > 0 ? "agrees" : "neutral";
}

/** Rule 3: the proven single target, unless any ticket evidence contradicts it or is unrecognised. */
function repoSingleTarget(root: string, surfaces: string[], environment: string | null): { ok: true; platform: string; device_type: string; surfaces: string[]; knowledge_head: string; mapping: unknown } | { ok: false; reason: string } {
  let target;
  try {
    target = singleRoutingTarget(readRepoKnowledge(root));
  } catch (e) {
    return { ok: false, reason: `Project Knowledge could not be read (${(e as Error).message})` };
  }
  if (target.status !== "single") return { ok: false, reason: target.reason };
  const pair = { platform: target.platform, device_type: target.device_type };
  // Affected surfaces: exact, as before. The environment: word by word (0.9.2) — neutral words never block.
  const judged = [
    ...surfaces.map((s) => ["surface", s, ticketEvidence(String(s), pair, target.surfaces)] as const),
    ...(environment !== null ? [["environment", environment, environmentEvidence(environment, pair, target.surfaces)] as const] : []),
  ];
  for (const [kind, value, verdict] of judged) {
    if (verdict === "agrees" || verdict === "neutral") continue;
    return { ok: false, reason: `the ticket's ${kind} ${JSON.stringify(value)} ${verdict === "contradicts" ? "contradicts" : "is not recognised against"} the repository's single target ${target.platform} / ${target.device_type}` };
  }
  // 0.9.9 (C8, owner D4): routine changes since inspection (they add or remove no target) are accepted
  // only when the ticket itself corroborates the target — a surface or environment word that agrees.
  if (target.routineChanges?.length && !judged.some(([, , v]) => v === "agrees")) {
    return { ok: false, reason: `routine changes since the knowledge was generated (${target.routineChanges.slice(0, 3).join("; ")}) and the ticket names no surface or environment that corroborates ${target.platform} / ${target.device_type}` };
  }
  return { ok: true, platform: target.platform, device_type: target.device_type, surfaces: target.surfaces, knowledge_head: target.knowledgeHead, mapping: target.mapping };
}

/** The routing line of a plan the helper routed from Project Knowledge: the source, the surfaces and the knowledge commit. */
export function singleTargetHow(surfaces: string[], knowledgeHead: string): string {
  return `${SINGLE_TARGET_MARK}: the repository's single target — surfaces ${surfaces.map((x) => `\`${x}\``).join(", ")} in \`${MANIFEST_REL}\`, knowledge at \`${knowledgeHead.slice(0, 12)}\``;
}

/** The plan's recorded routing line — how its platform and device type were decided. */
export const ROUTING_LINE = /^- \*\*Platform \/ device type:\*\* ([a-z-]+) \/ ([a-z]+) — (.+)$/m;
/** The marker of a routing the helper selected from Project Knowledge (correctable while a draft). */
export const SINGLE_TARGET_MARK = "resolved from Project Knowledge (`repo-single-target`)";

function recordedRouting(body: string): { platform: string; device_type: string; how: string; source: "repo-single-target" | "developer" | "feature" | "other" } | null {
  const m = ROUTING_LINE.exec(body);
  if (!m) return null;
  const how = m[3];
  const source = how.startsWith(SINGLE_TARGET_MARK) ? "repo-single-target" : how.startsWith("confirmed by the developer") ? "developer" : how.startsWith("inherited from") ? "feature" : "other";
  return { platform: m[1], device_type: m[2], how, source };
}

/**
 * Common names for a target that are not routing values. Named in the refusal so the developer can
 * confirm the canonical pair — never applied silently: an unrecognised or aliased value is refused.
 */
const ROUTING_ALIASES: Record<string, string> = {
  tvos: "tvOS / Apple TV is --platform ios --device-type tv",
  appletv: "tvOS / Apple TV is --platform ios --device-type tv",
  androidtv: "Android TV / Google TV is --platform android --device-type tv",
  googletv: "Android TV / Google TV is --platform android --device-type tv",
  iphone: "iPhone / iPad is --platform ios --device-type mobile",
  ipad: "iPhone / iPad is --platform ios --device-type mobile",
  ipados: "iPhone / iPad is --platform ios --device-type mobile",
  rn: "React Native (including Expo) is --platform react-native",
  reactnative: "React Native (including Expo) is --platform react-native",
  expo: "React Native (including Expo) is --platform react-native",
  web: "React web is --platform react",
};

export function routingHint(platform: string | undefined, deviceType: string | undefined): string | null {
  const hints = [platform, deviceType]
    .filter((v): v is string => typeof v === "string" && !PLATFORMS.includes(v) && !DEVICE_TYPES.includes(v))
    .map((v) => ROUTING_ALIASES[v.toLowerCase().replace(/[^a-z]/g, "")])
    .filter((h): h is string => h !== undefined);
  return hints.length ? [...new Set(hints)].join("; ") : null;
}

/* ------------------------------------------------------------------ assess */

const IDENTITY_DRIFT_FIELDS = ["qa_bug_id", "external_ref", "origin"] as const;

/**
 * What changed between the evidence a plan recorded and the current intake — one rule, used by
 * `/analyze-bug` and by `/implement-task`'s bug gate. A change of QA context alone is not a
 * change of evidence: when `found_in_build` is unknown on one side (partial context does not
 * re-derive QA's value), the fingerprint is compared with the plan's value in its place, and
 * a match is reported in `transition`. A `found_in_build` both sides know and disagree on,
 * any other evidence field, or the identity, is drift.
 */
export function evidenceDrift(fm: Record<string, any>, it: Record<string, any>): { drift: string[]; transition: boolean } {
  const drift: string[] = IDENTITY_DRIFT_FIELDS.filter((f) => (fm[f] ?? null) !== (it.identity[f] ?? null));
  const planFound = fm.found_in_build ?? null;
  const nowFound = it.identity.found_in_build ?? null;
  if (planFound !== null && nowFound !== null && planFound !== nowFound) drift.push("found_in_build");
  let transition = false;
  if (fm.bug_evidence_fingerprint !== it.bug_evidence_fingerprint) {
    const comparable = (planFound === null || nowFound === null) &&
      evidenceFingerprint({ ...it.evidence, surfaces: it.identity.surfaces, found_in_build: planFound }) === fm.bug_evidence_fingerprint;
    if (comparable) transition = true;
    else drift.push("bug_evidence_fingerprint");
  }
  return { drift, transition };
}

function assess(req: BugRequest): Record<string, any> {
  if (!req.root || !existsSync(req.root) || !statSync(req.root).isDirectory()) {
    return { ok: false, outcome: "BUG_ROOT_INVALID", proceed: null, reason: `repository root ${req.root ?? ""} does not exist — resolve TARGET_ROOT first` };
  }
  const root = realpathSync(req.root);
  const got = runIntake(req);
  if (got.refusal) return { ok: false, outcome: got.refusal.outcome, proceed: null, reason: got.refusal.reason };
  const it = got.result as Record<string, any>;
  const base = { root, intake: it, context_level: it.context_level, warnings: it.warnings ?? [], evidence_ref: got.evidenceRef ?? null, evidence_source: got.evidenceSource ?? "explicit" };

  if (it.context_level === "insufficient" || it.status === "invalid" || it.status === "ambiguous") {
    return { ...base, ok: false, outcome: "BUG_INSUFFICIENT_EVIDENCE", proceed: null, reason: it.reason, code: it.code, missing: it.missing ?? [], candidates: it.candidates ?? [] };
  }
  // A verified reopen (full QA context only — partial context never reports `reopened`)
  // continues the existing plan in its next fix cycle; it is not a denial.
  const reopened = it.status === "reopened";
  if (!reopened && it.dev_may_start !== true) {
    return { ...base, ok: false, outcome: "BUG_QA_DENIED", proceed: null, reason: it.reason };
  }

  const key = it.identity.bug_key as string;
  const rel = bugWorkPlanPath(key) as string;
  const abs = join(root, rel);
  const taskState = stateFilePath(root, `bug:${key}`);
  const common = {
    ...base,
    bug_key: key,
    plan_path: rel,
    plan_exists: existsSync(abs),
    task_state_path: relative(root, taskState).split(sep).join("/"),
    task_state_exists: existsSync(taskState),
    knowledge: { capability: it.identity.capability ?? null, capability_source: it.identity.capability ? "qa-intake" : null },
  };
  // 0.9.5 (DEV-22): the bug's lifecycle comes first — a closed bug is never planned, appended or
  // approved, and a record that vanished never makes closed work active again.
  const disposition = readDisposition(root, key, common.plan_exists ? readFileSync(abs) : null);
  const life = lifecycleOutcome(disposition, key, reopened ? it.reopened : undefined);
  if (life !== null) return { ...common, ...life };
  if (!common.plan_exists) {
    if (reopened) {
      return { ...common, ok: false, outcome: "BUG_REOPENED", proceed: null, reason: "QA re-tested a fix and it failed, but there is no Bug Work Plan to continue — a reopened bug continues the plan of the fix that failed; nothing is created here", reopened: it.reopened };
    }
    return { ...common, ok: true, outcome: "BUG_PLAN_NEW", proceed: "create", reason: "no plan exists yet — create the cycle-1 plan", plan: null, routing: routing(root, it.identity, null, it.evidence?.environment ?? null) };
  }

  const buf = readFileSync(abs);
  const v = validateBugWorkPlan(buf);
  const latestCycle = v.frontmatter?.fix_cycle ?? 1;
  if (!v.ok && latestCycle > 1 && v.frontmatter?.bug_key === key &&
      v.errors.every((e: any) => (e.code === "CYCLE_LABEL" || e.code === "TASK_TABLE") && e.message.startsWith(`Cycle ${latestCycle}`))) {
    // An appended cycle whose analysis is not written yet: resume it, never append again.
    return { ...common, ok: true, outcome: "BUG_CYCLE_INCOMPLETE", proceed: "complete-cycle", reason: `fix cycle ${latestCycle} was appended and its analysis is not finished — fill it, then validate and approve`, cycle: latestCycle, plan: { valid: false, errors: v.errors } };
  }
  if (!v.ok && !reopened && incompleteInitialPlan(v, key, common.task_state_exists)) {
    // The cycle-1 scaffold whose analysis is not written yet — the interrupted /analyze-bug run.
    // Its frontmatter already records the developer-confirmed routing: resume the analysis with
    // it, never ask again. Evidence drift follows the regeneration rule a valid draft follows.
    const fm = v.frontmatter;
    const { drift } = evidenceDrift(fm, it);
    const route = routing(root, it.identity, fm, it.evidence?.environment ?? null, buf.toString("utf-8"));
    const plan = { valid: false, errors: v.errors, drift, frontmatter: fm };
    if (drift.length) {
      return { ...common, ok: true, outcome: "BUG_PLAN_REGENERATE", proceed: "regenerate", reason: `the bug evidence changed (${drift.join(", ")}) and the plan is an unfinished draft with no task state — regenerate it in place`, plan, routing: route };
    }
    return { ...common, ok: true, outcome: "BUG_PLAN_INCOMPLETE", proceed: "complete-plan", reason: "the cycle-1 plan was scaffolded and its analysis is not finished — continue the analysis with the routing it records", plan, routing: route };
  }
  if (!v.ok) {
    return { ...common, ok: false, outcome: "BUG_PLAN_INVALID", proceed: null, reason: `${rel} is not a valid bug-work-plan — fix it by hand or remove it; it is never overwritten`, plan: { valid: false, errors: v.errors } };
  }
  const fm = v.frontmatter;
  if (fm.bug_key !== key) {
    return { ...common, ok: false, outcome: "BUG_PLAN_INVALID", proceed: null, reason: `${rel} records bug_key ${fm.bug_key}, not ${key}`, plan: { valid: false, errors: [{ code: "IDENTITY_MISMATCH", message: `bug_key ${fm.bug_key} ≠ ${key}` }] } };
  }
  const approval = verifyApproval(buf);
  const { drift } = evidenceDrift(fm, it);
  const progress = cycleProgress(root, key, abs, v);
  const plan = { valid: true, approval: { status: approval.status, reasons: approval.reasons }, drift, frontmatter: fm, cycle: progress };
  const withPlan = { ...common, plan };

  if (reopened) {
    const failed = it.reopened?.failed_fix_build ?? null;
    // Only QA's cycles answer a failed build; a developer cycle (0.9.5) never does.
    const cycles = (v.cycles as Array<{ cycle: number; failed_build: string; kind?: string }>).filter((c) => c.kind !== "developer");
    const answered = cycles.length > 0 && cycles[cycles.length - 1].failed_build === failed;
    const identityDrift = drift.filter((f) => f !== "bug_evidence_fingerprint" && f !== "found_in_build");
    if (!answered && cycles.some((c) => c.failed_build === failed)) {
      return { ...withPlan, ok: false, outcome: "BUG_PLAN_STALE", proceed: null, reason: `QA's failed fix ${failed} is already answered by an earlier cycle, not the latest — the plan and QA disagree; nothing is appended` };
    }
    if (!answered) {
      if (identityDrift.length > 0) {
        return { ...withPlan, ok: false, outcome: "BUG_PLAN_STALE", proceed: null, reason: `the bug's identity changed (${identityDrift.join(", ")}) — a new cycle cannot continue a different bug` };
      }
      // 0.9.5 (D1): a new cycle freezes the plan's current content as approved history — only
      // content that verifies as approved (or an explicitly recorded unverified-history decision
      // for exactly this content) may become history.
      const hist = approvedHistory(root, key, buf, approval, disposition);
      if (hist !== null && progress.handed_off) return { ...withPlan, ...hist };
      if (!progress.handed_off) {
        return { ...withPlan, ok: false, outcome: "BUG_REOPEN_UNMATCHED", proceed: null, reason: `QA reopened the bug after fix ${failed} failed, but fix cycle ${progress.cycle} of this plan was never handed to QA — this reopen does not follow this plan's fix, so no cycle is appended`, reopened: it.reopened };
      }
      return {
        ...withPlan,
        ok: true,
        outcome: "BUG_CYCLE_NEW",
        proceed: "append-cycle",
        reason: `QA re-tested the cycle-${progress.cycle} fix (${failed}) and it failed — append fix cycle ${progress.cycle + 1} to the same plan`,
        next_cycle: progress.cycle + 1,
        evidence_class: drift.length > 0 ? "changed" : "unchanged",
        drift,
        reopened: it.reopened,
        routing: routing(root, it.identity, fm, it.evidence?.environment ?? null, buf.toString("utf-8")),
        ...(approval.status !== "approved" ? { history_integrity: "unverified" } : {}),
      };
    }
    // The latest cycle already answers this reopen: report that cycle's state below.
  }

  // 0.9.5 (DEV-21/22): a reactivated bug whose plan was approved continues only in a new cycle.
  const pendingReactivation = disposition.status === "valid" && disposition.state === "reactivated" && disposition.reactivated?.state.requires_new_cycle === true &&
    fm.fix_cycle <= Number(disposition.reactivated.state.fix_cycle_at);
  if (pendingReactivation) {
    const hist = approvedHistory(root, key, buf, approval, disposition);
    if (hist !== null) return { ...withPlan, ...hist };
    if (progress.recorded > 0 && progress.cycle === fm.fix_cycle && cycleHasActiveRun(progress)) {
      return { ...withPlan, ok: false, outcome: "REPLAN_ACTIVE_RUN", proceed: null, reason: "a task of this cycle is in progress — abandon or finish it before a new cycle is planned", route: `/implement-task bug:${key} <task> --abandon` };
    }
    return replanRequired(withPlan, key, ["reactivation"], drift, { reason: `bug:${key} was reactivated; its plan had been approved, so work continues only in a new fix cycle (${fm.fix_cycle + 1}), planned and approved afresh` });
  }

  if (drift.length) {
    // 0.9.5 (DEV-21): new evidence under an approved plan already in implementation, not handed to
    // QA, is a developer replan — never a dead end. Edited content is recovered first (D1).
    if (common.task_state_exists && progress.recorded > 0 && !progress.handed_off && approval.status !== "draft") {
      const hist = approvedHistory(root, key, buf, approval, disposition);
      if (hist !== null) return { ...withPlan, ...hist };
      if (cycleHasActiveRun(progress)) return { ...withPlan, ok: false, outcome: "REPLAN_ACTIVE_RUN", proceed: null, reason: "the bug evidence changed, and a task of this cycle is in progress — abandon or finish it before the new cycle is planned", drift, route: `/implement-task bug:${key} <task> --abandon` };
      return replanRequired(withPlan, key, ["drift"], drift, { reason: `the bug evidence changed (${drift.join(", ")}) under fix cycle ${fm.fix_cycle}, already in implementation and not handed to QA — re-plan it as a new fix cycle with the new evidence` });
    }
    if (fm.fix_cycle === 1 && approval.status === "draft" && !common.task_state_exists) {
      return { ...withPlan, ok: true, outcome: "BUG_PLAN_REGENERATE", proceed: "regenerate", reason: `the bug evidence changed (${drift.join(", ")}) and the plan is an unapproved draft with no task state — regenerate it in place`, routing: routing(root, it.identity, fm, it.evidence?.environment ?? null, buf.toString("utf-8")) };
    }
    return { ...withPlan, ok: false, outcome: "BUG_PLAN_STALE", proceed: null, reason: `the bug evidence changed (${drift.join(", ")}) under a plan that is ${approval.status === "draft" ? "already in implementation (task state exists)" : `${approval.status}`}${fm.fix_cycle > 1 ? `, at fix cycle ${fm.fix_cycle}` : ""} — reconciling it needs a verified reopen or a human decision; nothing is regenerated` };
  }
  if (approval.status === "approved") {
    if (progress.complete && progress.handed_off) {
      if (it.context_level !== "full") {
        return { ...withPlan, ok: false, outcome: "BUG_REOPEN_UNVERIFIED", proceed: null, reason: `fix cycle ${progress.cycle} was handed to QA, and QA's state is unavailable (partial context) — whether QA reopened the bug cannot be verified, so a new cycle cannot start; read the bug again once QA's state is available` };
      }
      return { ...withPlan, ok: true, outcome: "BUG_CYCLE_HANDED_OFF", proceed: null, reason: `fix cycle ${progress.cycle} is implemented and handed to QA — QA re-tests it; a new cycle starts only after a verified reopen`, next_action: null };
    }
    // 0.9.5 (DEV-21): the cycle's verification failed and the developer said the Fix Design is wrong —
    // this is where the replan happens (it used to point back at /verify-fix-cycle, a loop).
    if (!progress.handed_off && progress.recorded > 0) {
      const vf = checkVerification({ root, work: `bug:${key}` });
      if (vf.status === "failed" && (vf.failed ?? []).some((f: any) => f.route === "replan")) {
        if (cycleHasActiveRun(progress)) return { ...withPlan, ok: false, outcome: "REPLAN_ACTIVE_RUN", proceed: null, reason: "verification asked for a replan, and a task of this cycle is in progress — abandon or finish it first", route: `/implement-task bug:${key} <task> --abandon` };
        return replanRequired(withPlan, key, ["verification"], drift, {
          reason: `fix cycle ${progress.cycle}'s verification failed and names a replan (${(vf.failed ?? []).filter((f: any) => f.route === "replan").map((f: any) => `${f.id} on ${f.surface}`).join(", ")}) — plan the next fix cycle`,
          verification: { path: vf.path, failed: (vf.failed ?? []).filter((f: any) => f.route === "replan") },
        });
      }
    }
    return {
      ...withPlan,
      ok: true,
      outcome: "BUG_PLAN_APPROVED",
      proceed: null,
      reason: `the plan is approved for fix cycle ${progress.cycle} and still matches the bug evidence`,
      next_action: progress.first_incomplete ? `/implement-task bug:${key} ${progress.first_incomplete}` : `/verify-fix-cycle bug:${key}, then /review-code --bug ${key}, then /create-dev-qa-notes bug:${key}`,
      next_command: progress.first_incomplete ? nextCommand("implement-task", `bug:${key} ${progress.first_incomplete}`) : afterCycle(root, key),
      next_action_note: "Persist the bug's canonical evidence snapshot (persist-evidence) so /implement-task needs no source; without one, pass the evidence source to /implement-task too (--qa-repo=<path> for a QA bug, --report=<path> otherwise): it re-reads the evidence before every task.",
    };
  }
  if (approval.status === "draft" || (approval.status === "approval_stale" && progress.recorded === 0)) {
    // 0.9.9 (FR-A4/A6): the plan is written, and its expected behaviour is open — clarify, never approve.
    const open = expectedUnresolved(root, key, buf.toString("utf-8"), it.evidence?.expected_basis, { newApproval: true });
    // RC clarification (D3): a draft on legacy or missing evidence is read again with its basis before it is offered.
    if (open !== null && open.code !== "EXPECTED_UNRESOLVED") {
      return { ...withPlan, ok: true, outcome: `BUG_${open.code}`, proceed: "reread-evidence", reason: open.message, expected_basis: open.basis };
    }
    if (open !== null) {
      return { ...withPlan, ok: true, outcome: "BUG_EXPECTED_UNRESOLVED", proceed: "clarify", reason: open.message, expected_basis: open.basis, clarification: { route: `node --no-warnings "<plugin>/scripts/bug-clarification.ts" draft ${key} --root <TARGET_ROOT>` } };
    }
    return { ...withPlan, ok: true, outcome: "BUG_PLAN_AWAITING_APPROVAL", proceed: "approve", reason: approval.status === "draft" ? "the plan is a current draft — present it for approval" : `the plan changed after it was approved${fm.fix_cycle > 1 ? ` (fix cycle ${fm.fix_cycle} is new)` : ""} — present it for approval`, routing: routing(root, it.identity, fm, it.evidence?.environment ?? null, buf.toString("utf-8")) };
  }
  if (approval.status === "approval_stale") {
    // 0.9.5 (DEV-21 + D1): the approved plan was edited after implementation began. The edits are
    // never approved in place: recover the approved content (or record that it cannot be), then the
    // change is planned as a new developer cycle.
    const hist = approvedHistory(root, key, buf, approval, disposition);
    if (hist !== null) return { ...withPlan, ...hist };
    if (progress.handed_off) return { ...withPlan, ok: false, outcome: "BUG_PLAN_STALE", proceed: null, reason: "the plan changed after this cycle was handed to QA — QA's re-test decides the next cycle" };
    if (cycleHasActiveRun(progress)) return { ...withPlan, ok: false, outcome: "REPLAN_ACTIVE_RUN", proceed: null, reason: "a task of this cycle is in progress — abandon or finish it before the new cycle is planned", route: `/implement-task bug:${key} <task> --abandon` };
    return replanRequired(withPlan, key, ["history-unverified"], drift, { reason: "the plan changed after approval and its approved content cannot be recovered; that limitation is recorded — plan the change as a new developer cycle" });
  }
  return { ...withPlan, ok: false, outcome: "BUG_PLAN_INVALID", proceed: null, reason: `the plan's approval fields are inconsistent (${(approval.reasons ?? []).map((r: any) => r.code).join(", ")}) — they are written only by scripts/work-approval.ts` };
}

/* ------------------------------------------------------- lifecycle (0.9.5) */

/** What `start` reports for a bug whose lifecycle stops planning; null when it is active (or reactivated). */
function lifecycleOutcome(d: Disposition, key: string, reopened?: unknown): Record<string, any> | null {
  const preview = (t: string) => `node --no-warnings "\${CLAUDE_PLUGIN_ROOT}/scripts/bug-transition.ts" preview ${t} bug:${key} --root <TARGET_ROOT>`;
  if (d.status === "invalid") return { ok: false, outcome: "BUG_DISPOSITION_INVALID", proceed: null, reason: `${d.reason} — nothing is planned until a verified record is restored (e.g. from git)`, disposition: { status: "invalid", path: d.path } };
  if (d.status === "missing") return { ok: false, outcome: "BUG_DISPOSITION_MISSING", proceed: null, reason: d.reason, disposition: { status: "missing", path: d.path, evidence: d.evidence } };
  if (d.status !== "valid" || d.state !== "closed") return null;
  const kind = String(d.closed?.params.kind);
  return {
    ok: false,
    outcome: kind === "superseded" ? "SUPERSEDED_TERMINAL" : "BUG_CLOSED",
    proceed: null,
    reason: `bug:${key} is ${describeDisposition(d)}${kind === "superseded" ? " — a superseded bug stays closed; continue in the superseding bug" : " — it continues only through an explicit reactivation, decided by a human"}`,
    disposition: { status: "valid", state: "closed", kind, superseded_by: d.closed?.params.superseded_by ?? null, reason: d.closed?.reason ?? null, path: d.path },
    ...(kind === "superseded" ? {} : { reactivation: { preview: preview("reactivate") } }),
    ...(reopened !== undefined ? { reopened, note: "QA reopened this bug after it was closed — reopening the bug's work is a developer's explicit reactivation, never automatic" } : {}),
  };
}

/** The current cycle has a task in progress (an active run that a replan would orphan). */
function cycleHasActiveRun(progress: { active?: string[] }): boolean {
  return (progress.active ?? []).length > 0;
}

/**
 * D1 — approved-history integrity. null when the plan's current content may become history: it
 * verifies as approved, or a recorded `history-unverified` decision names exactly this body.
 * Otherwise the outcome that stops the new cycle, with the recovery route.
 */
export function approvedHistory(root: string, key: string, buf: Buffer, approval: Record<string, any>, d: Disposition): Record<string, any> | null {
  if (approval.status === "approved") return null;
  // DEV-46: the decision names the body as it was recorded; the same text in another line-ending form is that body.
  if (d.status === "valid" && d.events.some((e) => e.type === "history-unverified" && matchesSomeLineEndingForm(e.params.body_fingerprint, buf, fingerprintBody))) return null;
  if (approval.status === "invalid") {
    return { ok: false, outcome: "BUG_PLAN_INVALID", proceed: null, reason: `the plan's approval fields are inconsistent (${(approval.reasons ?? []).map((r: any) => r.code).join(", ")}) — they are written only by scripts/work-approval.ts; nothing is appended` };
  }
  const recorded = approval.recorded?.approved_fingerprint ?? null;
  const got = recorded === null ? null : recoverApproved(root, key, recorded);
  const preview = (t: string) => `node --no-warnings "\${CLAUDE_PLUGIN_ROOT}/scripts/bug-transition.ts" preview ${t} bug:${key} --root <TARGET_ROOT>`;
  return {
    ok: false,
    outcome: "APPROVED_CONTENT_CHANGED",
    proceed: null,
    reason: approval.status === "draft"
      ? "the plan is not approved as written — its current content was never approved, so it cannot become a cycle's approved history"
      : `the plan was edited after it was approved (${(approval.reasons ?? []).map((r: any) => r.code).join(", ")}) — unapproved edits never become approved history by appending a cycle`,
    recovery: got !== null
      ? { recoverable: true, source: got.source, ...(got.commit ? { commit: got.commit } : {}), ...(got.path ? { path: got.path } : {}), preview: preview("restore-approved"), note: "the current edits are preserved under docs/bugs/<bug_key>/unapproved/ before the approved content is restored" }
      : { recoverable: false, recorded_approval: recorded, preview: preview("accept-unverified-history"), note: "the approved content cannot be recovered (no verified snapshot, no matching commit); recording the limitation discloses it — it never makes the edited history approved" },
  };
}

/** The developer-replan outcome (0.9.5, DEV-21): a human decides; nothing is appended here. */
function replanRequired(withPlan: Record<string, any>, key: string, triggers: string[], drift: string[], extra: Record<string, unknown>): Record<string, any> {
  return {
    ...withPlan,
    ok: false,
    outcome: "BUG_REPLAN_REQUIRED",
    proceed: "replan",
    triggers,
    drift,
    evidence_class: drift.length > 0 ? "changed" : "unchanged",
    preview: `node --no-warnings "\${CLAUDE_PLUGIN_ROOT}/scripts/bug-transition.ts" preview replan bug:${key} --root <TARGET_ROOT> --trigger ${triggers[0]}`,
    ...extra,
  };
}

/**
 * Whether an invalid plan is only an unfinished cycle-1 scaffold: its frontmatter is valid and
 * names this bug, it is at fix cycle 1, a draft with empty approval fields and no task state,
 * and every validation problem is analysis not yet written — a cycle-1 Fix Design or
 * Verification Strategy label without content, or the Tasks table with no rows. Anything else
 * (a frontmatter, identity, section-structure or task-row problem) is not unfinished: it is
 * invalid, and stays BUG_PLAN_INVALID.
 */
function incompleteInitialPlan(v: Record<string, any>, key: string, taskStateExists: boolean): boolean {
  const fm = v.frontmatter;
  if (!fm || taskStateExists) return false;
  if (fm.bug_key !== key || fm.fix_cycle !== 1 || fm.status !== "draft") return false;
  if (fm.approved_by !== null || fm.approved_fingerprint !== null || fm.approved_cycle !== null) return false;
  if (!PLATFORMS.includes(fm.platform) || !DEVICE_TYPES.includes(fm.device_type)) return false;
  const errors = (v.errors ?? []) as Array<{ code: string; message: string }>;
  return errors.length > 0 && errors.every((e) =>
    (e.code === "LABEL_MISSING" && /^(Fix Design|Verification Strategy) must state "\*\*[^"]+:\*\*" with content$/.test(e.message)) ||
    (e.code === "TASK_TABLE" && e.message === "Tasks's task table has no rows"));
}

/**
 * Where the plan's current fix cycle stands: its tasks (T<n> in cycle 1, C<n>-T<m> later), how
 * many have task state, which are not yet proven complete, and whether this cycle was handed to
 * QA — the bug's handoff names this cycle and is `ready-for-qa` (the handoff gate verified that
 * approval when it was given).
 */
function cycleProgress(root: string, key: string, planAbs: string, v: Record<string, any>) {
  const n = v.frontmatter.fix_cycle as number;
  const ids = (v.tasks as Array<{ id: string; cycle: number }>).filter((t) => t.cycle === n).map((t) => t.id);
  const state = readTaskState(root, `bug:${key}`, planAbs);
  const recorded = ids.filter((id) => state.tasks[id] !== undefined && state.tasks[id].state !== "unknown").length;
  const incomplete = ids.filter((id) => state.tasks[id]?.deterministicProof !== true);
  const active = ids.filter((id) => state.tasks[id]?.state === "in-progress");
  const handoff = join(root, `docs/qa/bug-${key}-qa-handoff.md`);
  const hf = existsSync(handoff) ? readFrontmatter(readFileSync(handoff))?.values ?? {} : {};
  const handedOff = hf.work_type === "bug" && hf.bug_key === key && hf.fix_cycle === String(n) && hf.status === "ready-for-qa";
  return { cycle: n, tasks: ids, recorded, incomplete, active, first_incomplete: incomplete[0] ?? null, complete: ids.length > 0 && incomplete.length === 0, handed_off: handedOff };
}

/** The outcomes whose next step is writing plan content — done by the planning subagent, never in the main conversation. */
const PLANNING = new Set(["create", "regenerate", "complete-plan", "append-cycle", "complete-cycle"]);

export function startBug(req: BugRequest): Record<string, any> {
  const { root, ...out } = assess(req);
  if (PLANNING.has(out.proceed)) out.planner = { subagent_type: subagentType("feature-architect") };
  // Bug Flow P1.5: how this intake stands against the canonical evidence snapshot (read-only).
  const key = out.intake?.identity?.bug_key;
  if (root && typeof key === "string" && snapshotPath(key) !== null) {
    const r = readSnapshot(root, key);
    const path = snapshotPath(key);
    if (r.status !== "valid") out.evidence_snapshot = { status: r.status === "missing" && out.evidence_source === "legacy-plan" ? "missing (legacy)" : r.status, path, ...(r.status === "invalid" ? { code: r.code, reason: r.reason } : {}) };
    else {
      const c = compareSnapshot(r.snapshot, out.intake);
      out.evidence_snapshot = { status: c.outcome === "SAME_EVIDENCE" ? "current" : c.outcome === "NEW_EVIDENCE" ? "differs" : "conflict", path, comparison: c.outcome, changed: c.changed, source: out.evidence_source };
      if (c.outcome === "SAME_EVIDENCE" && out.next_action_note) out.next_action_note = `The evidence is read from ${path}; /implement-task needs no source argument.`;
    }
  }
  return out;
}

/** Whether the plan (if any) already records this intake's evidence — the reconciliation the snapshot follows. */
function planState(root: string, intake: Record<string, any>): "none" | "reconciled" | "unreconciled" {
  const abs = join(root, bugWorkPlanPath(intake.identity.bug_key) as string);
  if (!existsSync(abs)) return "none";
  const v = validateBugWorkPlan(readFileSync(abs));
  if (!v.ok) return "unreconciled";
  return evidenceDrift(v.frontmatter, intake).drift.length === 0 ? "reconciled" : "unreconciled";
}

function sourceOf(root: string, req: BugRequest, intake: Record<string, any>) {
  return describeSource(root, { qaRepo: req.qaRepo, qaId: intake.identity?.qa_bug_id ?? undefined, report: req.report, document: req.sourceDocument, sourceType: req.sourceType });
}

/**
 * Persist the intake as the bug's canonical evidence snapshot (docs/bugs/<bug_key>/bug-report.json).
 * Written once, from an explicit source; the same evidence is never rewritten, and new evidence
 * only once the plan reconciled to it. Intake read from the snapshot itself writes nothing.
 */
export function persistEvidence(req: BugRequest): Record<string, any> {
  const a = assess(req);
  const it = a.intake as Record<string, any> | undefined;
  if (!it || !it.identity || it.context_level === "insufficient" || it.status === "invalid" || it.status === "ambiguous") {
    return { ok: false, outcome: a.outcome === "BUG_INSUFFICIENT_EVIDENCE" || !a.outcome ? "BUG_INSUFFICIENT_EVIDENCE" : a.outcome, reason: a.reason, missing: a.missing ?? [] };
  }
  if (it.dev_may_start !== true && it.status !== "reopened") return { ok: false, outcome: "BUG_QA_DENIED", reason: it.reason };
  const key = it.identity.bug_key as string;
  if (a.evidence_source !== "explicit") return { ok: true, outcome: "UNCHANGED", changed: false, bug_key: key, path: snapshotPath(key), reason: "the evidence was read from the snapshot itself" };
  return { ...saveSnapshot(a.root, it, sourceOf(a.root, req, it), { plan: planState(a.root, it) }), bug_key: key };
}

/** Read-only: a source against the bug's snapshot — SAME_EVIDENCE, NEW_EVIDENCE, IDENTITY_CONFLICT or INVALID_SOURCE. */
export function compareEvidence(req: BugRequest): Record<string, any> {
  if (!req.root || !existsSync(req.root)) return { ok: false, outcome: "BUG_ROOT_INVALID", reason: "--root does not exist" };
  const root = realpathSync(req.root);
  const got = runIntake({ ...req, root });
  const it = got.result;
  if (got.refusal || !it || it.ok === false || it.context_level === "insufficient" || !it.identity) return { ok: false, outcome: "INVALID_SOURCE", reason: got.refusal?.reason ?? it?.reason ?? "the source could not be normalized" };
  const key = req.key ?? it.identity.bug_key;
  const r = readSnapshot(root, key);
  if (r.status === "missing") return { ok: true, outcome: "NO_SNAPSHOT", bug_key: key, path: snapshotPath(key) };
  if (r.status === "invalid") return { ok: false, outcome: "SNAPSHOT_INVALID", bug_key: key, code: r.code, reason: r.reason };
  const c = compareSnapshot(r.snapshot, it);
  return { ok: c.outcome === "SAME_EVIDENCE" || c.outcome === "NEW_EVIDENCE", ...c, bug_key: key, path: r.path, snapshot_fingerprint: r.snapshot.bug_evidence_fingerprint, source_fingerprint: it.bug_evidence_fingerprint };
}

/* ---------------------------------------------------------------- scaffold */

const oneLine = (s: unknown) => String(s ?? "").replace(/\s*\r?\n\s*/g, " ").trim();
const yamlValue = (v: unknown): string => (v === null || v === undefined ? "null" : Array.isArray(v) ? `[${v.join(", ")}]` : String(v));

function templateSections(): { fm: string[]; sections: Record<string, string> } {
  const buf = readFileSync(TEMPLATE);
  const split = splitDocument(buf) as any;
  const body: string = split.body.toString("utf-8");
  const sections: Record<string, string> = {};
  const parts = body.split(/^## /m).slice(1);
  for (const p of parts) {
    const nl = p.indexOf("\n");
    sections[p.slice(0, nl)] = p.slice(nl + 1).trim();
  }
  return { fm: split.inner as string[], sections };
}

/** Reproduction Evidence and Observed vs Expected, from intake — the deterministic half the scaffold writes and a changed-evidence cycle refreshes. */
function evidenceBlocks(a: Record<string, any>): { repro: string[]; observed: string[] } {
  const it = a.intake;
  const id = it.identity;
  const ev = it.evidence;
  const isQa = id.qa_bug_id !== null;
  // 0.9.9 (C5): a report file is often temporary — the plan cites the canonical snapshot it is persisted to.
  const label = `[evidence: ${isQa ? a.evidence_ref : snapshotPath(id.bug_key) ?? a.evidence_ref}]`;
  const partial = it.context_level === "partial";
  const source = isQa
    ? `QA bug \`${id.qa_bug_id}\` (origin \`${id.origin}\`) — the QA repository's hash-verified ledger ${label}`
    : `${id.origin === "external" ? `external tracker \`${id.external_ref}\`` : `\`${id.origin}\` report`} — ${label}`;
  const repro = [
    `- **Source:** ${source}`,
    `- **Intake context level:** ${partial ? "partial — QA ownership state unverified" : "full"}`,
    `- **QA state:** ${!isQa ? "not a QA bug" : it.qa_state ? `${it.qa_state} (verified)` : "unavailable"}`,
    "- **Steps:**",
    ...ev.steps.map((s: string, i: number) => `  ${i + 1}. ${oneLine(s)}`),
    `- **Found in build:** ${id.found_in_build ?? "unknown"}`,
    `- **Affected surfaces:** ${id.surfaces.length ? id.surfaces.join(", ") : "unknown"}`,
    ...(id.external_ref && isQa ? [`- **External reference:** ${id.external_ref}`] : []),
    ...(ev.environment ? [`- **Environment:** ${oneLine(ev.environment)}`] : []),
    ...(ev.description ? [`- **Description:** ${oneLine(ev.description)}`] : []),
    ...(it.qa?.reproductions?.length
      ? ["- **QA reproductions:**", ...it.qa.reproductions.map((r: any) => `  - \`${r.run}\` — ${r.outcome} on ${r.build} / ${r.surface} / ${r.device}${r.notes ? ` — ${oneLine(r.notes)}` : ""}`)]
      : []),
    ...(it.qa?.evidence?.length ? [`- **QA evidence:** ${it.qa.evidence.map((e: string) => `\`${e}\``).join(", ")}`] : []),
    ...(a.warnings.length
      ? ["", "**Partial-context warnings** — preserved verbatim from intake:", "", ...a.warnings.map((w: any) => `- \`${w.code}\` — ${oneLine(w.message)}`)]
      : []),
  ];
  // 0.9.9 (FR-A1/A3, C1/C3): the expected result carries its basis; an unknown one is never filled in.
  const basis = String(ev.expected_basis ?? "legacy");
  const from = ev.expected_source ? ` — ${oneLine(ev.expected_source)}` : "";
  const expected =
    basis === "unknown"
      ? `- **Expected:** [unknown] — the ticket states no expected result (basis: unknown${from}). The behaviour decision under Open Questions must be answered by QA or the owner before this plan can be approved.`
      : basis === "ambiguous"
        ? `- **Expected:** [unknown] — the ticket's wording allows more than one behaviour${ev.expected ? `: "${oneLine(ev.expected)}"` : ""} (basis: ambiguous${from}). The behaviour decision under Open Questions must be answered by QA or the owner before this plan can be approved.`
        : `- **Expected:** ${oneLine(ev.expected)} ${label} (basis: ${basis === "legacy" ? "legacy — provenance not recorded" : `${basis}${from}`})`;
  const observed = [`- **Observed:** ${oneLine(ev.actual)} ${label}`, expected];
  return { repro, observed };
}

function scaffoldText(a: Record<string, any>, route: { platform: string; device_type: string; how: string }, capability: { id: string | null; how: string }, req: BugRequest): string {
  const it = a.intake;
  const id = it.identity;
  const ev = it.evidence;
  const tpl = templateSections();
  const owned: Record<string, unknown> = {
    doc_schema_version: 1,
    work_type: "bug",
    bug_key: id.bug_key,
    qa_bug_id: id.qa_bug_id,
    external_ref: id.external_ref,
    origin: id.origin,
    found_in_build: id.found_in_build,
    platform: route.platform,
    device_type: route.device_type,
    surfaces: id.surfaces,
    capability: capability.id,
    related_feature: id.related_feature,
    bug_evidence_fingerprint: it.bug_evidence_fingerprint,
    fix_cycle: 1,
    status: "draft",
    approved_by: null,
    approved_fingerprint: null,
    approved_cycle: null,
    ...(req.author ? { author: req.author } : {}),
    ...(req.date ? { date: req.date } : {}),
  };
  const fmLines: string[] = [];
  for (const f of BUG_WORK_PLAN_FIELDS) {
    if (f in owned) fmLines.push(`${f}: ${yamlValue(owned[f])}`);
    else {
      // Fields the command fills by its own rules (repo_knowledge_* per the consumer skill's Step 6): kept as the template states them.
      if (f === "repo_knowledge_status") fmLines.push(...tpl.fm.filter((l) => l.startsWith("# repo_knowledge_*")));
      fmLines.push(...tpl.fm.filter((l) => l.startsWith(`${f}:`)));
    }
  }

  const { repro, observed } = evidenceBlocks(a);
  const affected = [
    `- **Platform / device type:** ${route.platform} / ${route.device_type} — ${route.how}`,
    `- **Affected surfaces:** ${id.surfaces.length ? id.surfaces.join(", ") : "unknown"} (from intake — corroborating evidence, never routing)`,
    `- **Capability:** ${capability.id ?? "not located"} — ${capability.how}`,
    `- **Related feature:** ${id.related_feature ?? "none"}`,
  ];

  const emptyLabels = (s: string) => s.replace(/^(- \*\*[^*]+:\*\*).*$/gm, "$1");
  const out: string[] = [];
  for (const name of BUG_WORK_PLAN_SECTIONS) {
    let s = tpl.sections[name] ?? "";
    if (name === "Fix Design" || name === "Verification Strategy") s = emptyLabels(s);
    if (name === "Tasks") s = s.split("\n").filter((l) => !/^\| T1 \|/.test(l)).join("\n");
    const filled = name === "Reproduction Evidence" ? repro : name === "Observed vs Expected" ? observed : name === "Affected Capability & Surfaces" ? affected : null;
    out.push(`## ${name}\n\n${s}${filled ? `\n\n${filled.join("\n")}` : ""}\n`);
  }
  return [`# Bug Work Plan — ${id.bug_key}: ${oneLine(ev.title)}`, "", "```yaml", ...fmLines, "```", "", out.join("\n")].join("\n");
}

/** The helper's only write: a sibling temp file, then a rename. */
function atomicWrite(abs: string, data: string | Buffer): string | null {
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = `${abs}.${process.pid}.${randomBytes(4).toString("hex")}.analyze-bug.tmp`;
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, abs);
    return null;
  } catch (e) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      /* best effort */
    }
    return (e as Error).message;
  }
}

function refuse(code: string, reason: string, extra: Record<string, unknown> = {}): Record<string, any> {
  return { ok: false, outcome: "SCAFFOLD_REFUSED", code, reason, ...extra };
}

export function scaffoldPlan(req: BugRequest): Record<string, any> {
  if (req.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(req.date)) return refuse("INVALID_ARGUMENT", "--date must be YYYY-MM-DD");
  if (req.author !== undefined && !PLAIN.test(req.author)) return refuse("INVALID_ARGUMENT", "--author must be a plain name");
  if (req.capability !== undefined && !isSafeKey(req.capability)) return refuse("INVALID_ARGUMENT", "--capability must be a capability id");
  const a = assess(req);
  if (a.outcome !== "BUG_PLAN_NEW" && a.outcome !== "BUG_PLAN_REGENERATE") {
    const { root, ...shown } = a;
    return { ...shown, ok: false, code: "NOT_SCAFFOLDABLE", reason: `${a.outcome}: ${a.reason} — no plan is written` };
  }

  // Routing: a confirmed (or inherited) platform and device type, never chosen here.
  const r = a.routing;
  if ((req.platform !== undefined && !PLATFORMS.includes(req.platform)) || (req.deviceType !== undefined && !DEVICE_TYPES.includes(req.deviceType))) {
    const hint = routingHint(req.platform, req.deviceType);
    return refuse("ROUTING_INVALID", `platform must be one of ${PLATFORMS.join(", ")} and device type one of ${DEVICE_TYPES.join(", ")}${hint ? ` — ${hint}` : ""}`);
  }
  let route: { platform: string; device_type: string; how: string };
  if (r.requires_confirmation) {
    if (!req.platform || !req.deviceType) return refuse("ROUTING_REQUIRED", "the platform and device type must be confirmed by the developer (--platform, --device-type) — QA surfaces never decide them");
    route = { platform: req.platform, device_type: req.deviceType, how: "confirmed by the developer" };
  } else {
    if ((req.platform && req.platform !== r.platform) || (req.deviceType && req.deviceType !== r.device_type)) {
      return refuse("ROUTING_CONFLICT", `the routing is ${r.platform} / ${r.device_type} (${r.reason}); a different value is not applied silently${r.source === "repo-single-target" ? " — scaffold with the automatic routing first (no --platform / --device-type), then correct it explicitly with `reroute`" : ""}`);
    }
    route = {
      platform: r.platform,
      device_type: r.device_type,
      how:
        r.source === "repo-single-target"
          ? singleTargetHow(r.evidence.surfaces, r.evidence.knowledge_head)
          : r.source === "existing-plan"
            // A regenerated draft whose routing the helper selected keeps that record (and stays correctable).
            ? r.recorded?.source === "repo-single-target" ? r.recorded.how : "carried from the existing plan, as confirmed"
            : `inherited from \`${r.source}\` (the approved Task Breakdown of related feature \`${a.intake.identity.related_feature}\`)`,
    };
  }

  // Capability: the one QA bound wins; a Project Knowledge lookup fills it only when none was bound.
  const bound = a.knowledge.capability as string | null;
  if (bound && req.capability && req.capability !== bound) {
    return refuse("CAPABILITY_CONFLICT", `QA bound capability ${bound}; the looked-up ${req.capability} never overrides it`);
  }
  const capability = bound
    ? { id: bound, how: "bound by QA intake" }
    : req.capability
      ? { id: req.capability, how: `located in Project Knowledge — \`docs/project/capabilities.md#capability-${req.capability}\`` }
      : { id: null, how: "the change surface is discovered live" };

  const text = scaffoldText(a, route, capability, req);
  const abs = join(a.root, a.plan_path);
  if (!resolve(abs).startsWith(a.root + sep)) return refuse("UNSAFE_PATH", `${a.plan_path} escapes the repository root`);
  const failed = atomicWrite(abs, text);
  if (failed !== null) return refuse("WRITE_FAILED", `could not write ${a.plan_path}: ${failed}`);
  // The plan now records this evidence: the canonical snapshot follows it (Bug Flow P1.5).
  const evidence = a.evidence_source === "explicit" ? saveSnapshot(a.root, a.intake, sourceOf(a.root, req, a.intake), { plan: "reconciled" }) : { ok: true, outcome: "UNCHANGED", changed: false };
  return {
    ok: true,
    outcome: "SCAFFOLDED",
    evidence_snapshot: { outcome: evidence.outcome, changed: evidence.changed, path: snapshotPath(a.intake.identity.bug_key) },
    plan_path: a.plan_path,
    regenerated: a.outcome === "BUG_PLAN_REGENERATE",
    routing: route,
    capability,
    context_level: a.context_level,
    warnings: a.warnings,
    to_fill: ["Affected Capability & Surfaces (Project Knowledge state)", "Root Cause", "Blast Radius", "Fix Design", "Verification Strategy", "Tasks", "Repo Knowledge Reference", "Open Questions", "repo_knowledge_* frontmatter"],
  };
}

/* ------------------------------------------------------------- fix cycles */

/** The cycle labels the analysis writes; append-cycle leaves them empty, so an unfinished cycle never validates. */
const CYCLE_JUDGEMENT = ["Why the previous fix was insufficient", "Fix-design delta", "New risks", "Changed non-goals", "Changed affected files / areas", "Verification delta"];

/**
 * 0.9.0 — the human correction of a routing the helper selected from Project Knowledge.
 *
 *   reroute <ref-args> --root <TARGET_ROOT> --platform <p> --device-type <d>
 *
 * Only for the unapproved cycle-1 draft of a bug whose recorded routing is `repo-single-target`
 * (its routing line carries that mark): status draft, never approved, no task state, no Bug
 * Fix Cycle approval. The developer's explicit, canonical choice replaces it, and the draft is
 * scaffolded again in place — its analysis was written for the wrong platform lane, so it is
 * cleared, with its six `repo_knowledge_*` fields; the command refills those and re-scopes the
 * surface for the corrected routing (the end of step 6) before the analysis continues. The
 * routing line then records the developer's decision ("confirmed by the developer …"), so the
 * draft is never correctable again and the routing is carried, as confirmed, from then on.
 *
 * Scaffold first (0.9.2): before a draft exists there is nothing to correct — `REROUTE_NO_DRAFT`.
 * The automatic routing is always recorded by `scaffold` first, then corrected here.
 *
 * Never: an approved (or once-approved) plan, a later fix cycle, a plan with task state, a
 * routing a developer confirmed, a routing inherited from a related feature. Identity,
 * evidence, capability, author and date are kept; nothing else in the repository is touched.
 */
export function rerouteDraft(req: BugRequest): Record<string, any> {
  const no = (code: string, reason: string) => ({ ok: false, outcome: "REROUTE_REFUSED", code, reason });
  if ((req.platform !== undefined && !PLATFORMS.includes(req.platform)) || (req.deviceType !== undefined && !DEVICE_TYPES.includes(req.deviceType))) {
    const hint = routingHint(req.platform, req.deviceType);
    return no("ROUTING_INVALID", `platform must be one of ${PLATFORMS.join(", ")} and device type one of ${DEVICE_TYPES.join(", ")}${hint ? ` — ${hint}` : ""}`);
  }
  if (!req.platform || !req.deviceType) return no("ROUTING_REQUIRED", "the corrected platform and device type are the developer's explicit choice (--platform, --device-type)");
  const a = assess(req);
  // 0.9.2: the correction is applied to a draft — never before the automatic routing is recorded.
  if (a.outcome === "BUG_PLAN_NEW") {
    return no("REROUTE_NO_DRAFT", "there is no draft to correct yet — run `scaffold` first (without --platform / --device-type: it records the automatic routing), then `reroute` with the developer's choice");
  }
  const allowed = a.outcome === "BUG_PLAN_INCOMPLETE" || (a.outcome === "BUG_PLAN_AWAITING_APPROVAL" && a.plan?.approval?.status === "draft");
  if (!allowed) return no("REROUTE_NOT_ALLOWED", `${a.outcome}: only an unapproved cycle-1 draft can have its routing corrected — ${a.reason}`);
  const fm = a.plan.frontmatter;
  if (fm.fix_cycle !== 1 || fm.status !== "draft" || fm.approved_by !== null || fm.approved_fingerprint !== null || fm.approved_cycle !== null) {
    return no("REROUTE_NOT_ALLOWED", "the plan is not an unapproved cycle-1 draft — an approved plan's routing is never changed here");
  }
  if (a.task_state_exists) return no("REROUTE_NOT_ALLOWED", "the bug has task state — implementation started under this routing");
  if (existsSync(join(a.root, `docs/tasks/bugs/${a.bug_key}.cycle-approval.json`))) return no("REROUTE_NOT_ALLOWED", "a Bug Fix Cycle approval exists for this bug");
  const recorded = a.routing?.recorded;
  if (!recorded || recorded.source !== "repo-single-target") {
    return no("REROUTE_NOT_ALLOWED", `the recorded routing is ${recorded ? `${recorded.platform} / ${recorded.device_type} — ${recorded.how}` : "unreadable"}; only a routing selected from Project Knowledge (\`repo-single-target\`) is corrected here — a developer-confirmed or inherited routing is never overridden`);
  }
  if (recorded.platform !== fm.platform || recorded.device_type !== fm.device_type) return no("REROUTE_NOT_ALLOWED", "the plan's routing line and frontmatter disagree — fix the plan by hand");
  if (req.platform === fm.platform && req.deviceType === fm.device_type) return no("REROUTE_UNCHANGED", `the routing is already ${fm.platform} / ${fm.device_type}`);

  const body = readFileSync(join(a.root, a.plan_path), "utf-8");
  const capLine = /^- \*\*Capability:\*\* (?:.+?) — (.+)$/m.exec(body);
  const capability = { id: fm.capability ?? null, how: capLine ? capLine[1] : fm.capability ? "as recorded" : "the change surface is discovered live" };
  const route = {
    platform: req.platform,
    device_type: req.deviceType,
    how: `confirmed by the developer — correcting ${fm.platform} / ${fm.device_type}, which was resolved from Project Knowledge (\`repo-single-target\`)`,
  };
  const text = scaffoldText(a, route, capability, { ...req, author: fm.author ?? req.author, date: fm.date ?? req.date });
  const abs = join(a.root, a.plan_path);
  if (!resolve(abs).startsWith(a.root + sep)) return no("UNSAFE_PATH", `${a.plan_path} escapes the repository root`);
  const failed = atomicWrite(abs, text);
  if (failed !== null) return no("WRITE_FAILED", `could not write ${a.plan_path}: ${failed}`);
  return {
    ok: true,
    outcome: "REROUTED",
    plan_path: a.plan_path,
    routing: { platform: route.platform, device_type: route.device_type, source: "developer", how: route.how },
    previous: { platform: fm.platform, device_type: fm.device_type, source: "repo-single-target" },
    cleared: ["Root Cause", "Blast Radius", "Fix Design", "Verification Strategy", "Tasks", "Repo Knowledge Reference", "Open Questions", "repo_knowledge_* frontmatter"],
    next: "refill the six repo_knowledge_* fields and scope the corrected context to one surface (/analyze-bug step 6, after the scaffold), then continue the analysis at step 7; the plan is approved once, as before",
  };
}

/**
 * Append the next fix cycle to the existing Bug Work Plan — only when `start` says
 * `BUG_CYCLE_NEW` (a verified reopen of the handed-off current cycle).
 *
 *   - `### Cycle N+1` goes at the end of `## Fix Cycles`, carrying QA's failed re-test
 *     (failed build and surfaces, the re-test run, QA's notes and evidence, the fix claims)
 *     and empty judgement labels for the analysis; `fix_cycle` becomes N+1.
 *   - Changed evidence: Reproduction Evidence and Observed vs Expected are refreshed from
 *     intake first, marked as refreshed, with their previous text kept in the new cycle; the
 *     frontmatter evidence fields follow intake.
 *   - Every earlier cycle — the Tasks section and each `### Cycle k` — and, for unchanged
 *     evidence, the whole shared analysis is asserted byte-identical before anything is written.
 *
 * The approval is left as it was: it no longer matches, so the plan reads `approval_stale`
 * until a human approves the new cycle through work-approval.ts.
 */
/**
 * A developer-initiated cycle (0.9.5, DEV-21): who decided, why, and what triggered it. Only
 * scripts/bug-transition.ts passes this, after a human's explicit decision bound to the state.
 */
export interface DeveloperCycle {
  trigger: "verification" | "drift" | "decision" | "reactivation" | "history-unverified";
  by: string;
  reason: string;
  /** The failed verification that asked for the replan (its artifact and the failed items). */
  verification?: { path: string; artifact_sha256: string; failed: Array<{ id: string; surface: string }> } | null;
  /** The plan's content must match what the decision was shown (sha256 of the plan bytes). */
  expectPlan: Buffer;
}

export function appendCycle(req: BugRequest, developer?: DeveloperCycle): Record<string, any> {
  const a = assess(req);
  if (developer === undefined) {
    if (a.outcome !== "BUG_CYCLE_NEW") {
      const { root, ...shown } = a;
      return { ...shown, ok: false, code: a.context_level === "partial" ? "BUG_REOPEN_UNVERIFIED" : "NOT_APPENDABLE", reason: `${a.outcome}: ${a.reason} — no cycle is appended` };
    }
    if (a.context_level !== "full") return refuse("BUG_REOPEN_UNVERIFIED", "a new fix cycle needs a verified QA reopen (full QA context)");
  } else {
    // A developer replan: the outcome that asked for it, or an explicit decision on an approved plan
    // already in implementation and not handed to QA (never a substitute for a QA reopen).
    const decided = a.outcome === "BUG_PLAN_APPROVED" && developer.trigger === "decision" && (a.plan?.cycle?.recorded ?? 0) > 0 && a.plan?.cycle?.handed_off !== true;
    if (!(a.outcome === "BUG_REPLAN_REQUIRED" || decided)) {
      const { root, ...shown } = a;
      const why = a.outcome === "BUG_PLAN_APPROVED" && (a.plan?.cycle?.recorded ?? 0) === 0
        ? "no task of this cycle has started — revise the plan in place and approve it again (no new cycle is needed)"
        : `${a.outcome}: ${a.reason}`;
      return { ...shown, ok: false, code: a.outcome === "REPLAN_ACTIVE_RUN" ? "REPLAN_ACTIVE_RUN" : "NOT_APPENDABLE", reason: `${why} — no cycle is appended` };
    }
    if ((a.plan?.cycle?.active ?? []).length > 0) return refuse("REPLAN_ACTIVE_RUN", "a task of this cycle is in progress — abandon or finish it before a new cycle is planned");
  }
  const abs = join(a.root, a.plan_path);
  const buf = readFileSync(abs);
  if (developer !== undefined && !buf.equals(developer.expectPlan)) return refuse("STATE_CHANGED", "the plan changed since the replan was decided — nothing was appended; preview it again");
  // The content becoming history is the approved content: keep its snapshot before the plan moves on.
  const approvedNow = verifyApproval(buf).status === "approved";
  if (approvedNow) {
    const snap = ensureSnapshot(a.root, a.bug_key, buf);
    if (!snap.ok) return refuse(snap.code, `${snap.message} — nothing was appended`);
  }
  const split = splitDocument(buf) as any;
  let body: string = split.body.toString("utf-8");
  // DEV-47.1: a plan checked out with CRLF (Git core.autocrlf) is one line-ending form — the cycle is
  // appended to its LF form and the result written back all-CRLF, so it reads exactly as the LF plan
  // would and every earlier line keeps its bytes. A body mixing LF and CRLF is not converted.
  const crlf = body.includes("\r\n") && !/(^|[^\r])\n/.test(body);
  if (crlf) body = body.replace(/\r\n/g, "\n");
  const fm = a.plan.frontmatter;
  const n: number = fm.fix_cycle;
  const next = n + 1;
  const ro = developer === undefined ? a.intake.reopened : null;
  const latest = ro?.latest_retest ?? {};
  const failed: string = ro?.failed_fix_build ?? "";
  const earlier = (ro?.previous_fix_claims ?? []).filter((c: any) => c.build !== failed);
  const changed = a.evidence_class === "changed";
  // DEV-47.2: sections are located by the validator's own heading grammar (plan-sections.ts) — never a
  // guessed offset; a section that cannot be located refuses the append and nothing is written.
  const sectionBody = (name: string) => {
    const s = planSectionSpan(body, name);
    return s === null ? null : { ...s, text: body.slice(s.from, s.end) };
  };
  const quote = (t: string) => t.trim().split("\n").map((l) => (l.trim() === "" ? ">" : `> ${l}`)).join("\n");

  const unverified = !approvedNow;
  const integrity = unverified
    ? [`- **${HISTORY_INTEGRITY_LABEL}:** unverified — the approved content of cycle ${n} (${fm.approved_fingerprint ?? "no recorded approval"}) could not be recovered; the earlier sections as of ${fingerprintBody(buf)} were not approved as written (recorded in the bug's disposition record)`]
    : [];
  const lines = developer === undefined
    ? [
        `- **Failed build:** ${failed}`,
        `- **Failed surfaces:** ${(ro.failed_surfaces ?? []).join(", ")}`,
        `- **Failed re-test evidence:** [evidence: qa-ledger/runs/${latest.run}.jsonl] \`${latest.run}\` — ${latest.outcome} on ${latest.build} / ${latest.surface} / ${latest.device} (${latest.at})`,
        `- **QA notes:** ${oneLine(latest.notes) || "none"}; evidence: ${(ro.evidence ?? []).length ? ro.evidence.map((e: string) => `\`${e}\``).join(", ") : "none"}`,
        `- **Previous fix claim:** ${failed} — failed (the cycle ${n} fix)${earlier.length ? `; earlier: ${earlier.map((c: any) => `${c.build} ${c.outcome}`).join(", ")}` : ""}`,
        ...integrity,
        ...CYCLE_JUDGEMENT.map((l) => `- **${l}:**`),
      ]
    : [
        `- **Failed build:** ${DEVELOPER_FAILED_BUILD}`,
        "- **Failed surfaces:** none",
        `- **Failed re-test evidence:** ${developer.verification ? `[evidence: ${developer.verification.path}] \`${developer.verification.artifact_sha256}\` — failed: ${developer.verification.failed.map((f) => `${f.id} on ${f.surface}`).join(", ")}` : `none — ${developer.trigger}`}`,
        "- **QA notes:** none",
        `- **Previous fix claim:** cycle ${n} — not handed to QA`,
        `- **${DEVELOPER_CYCLE_LABEL}:** ${oneLine(developer.by)} — ${developer.trigger}: ${oneLine(developer.reason)}`,
        ...integrity,
        ...CYCLE_JUDGEMENT.map((l) => `- **${l}:**`),
      ];
  const evidenceChange: string[] = [];
  if (changed) {
    const reproNow = sectionBody("Reproduction Evidence"), observedNow = sectionBody("Observed vs Expected");
    if (reproNow === null || observedNow === null) return refuse("PLAN_INVALID", "the plan's Reproduction Evidence or Observed vs Expected section cannot be located — nothing was appended");
    const oldRepro = stripComments(reproNow.text);
    const oldObserved = stripComments(observedNow.text);
    evidenceChange.push(
      `- **Evidence change:** \`${fm.bug_evidence_fingerprint}\` → \`${a.intake.bug_evidence_fingerprint}\` (${a.drift.join(", ")}). Reproduction Evidence and Observed vs Expected were refreshed for this cycle; their previous text:`,
      "",
      quote(oldRepro),
      ">",
      quote(oldObserved),
    );
    const { repro, observed } = evidenceBlocks(a);
    const marker = `*Refreshed for Cycle ${next}: the bug evidence changed (${a.drift.join(", ")}). The previous evidence is kept under \`### Cycle ${next}\`.*`;
    for (const [name, content] of [["Reproduction Evidence", repro], ["Observed vs Expected", observed]] as const) {
      const sec = sectionBody(name);
      if (sec === null) return refuse("PLAN_INVALID", `the plan's ${name} section cannot be located — nothing was appended`);
      body = `${body.slice(0, sec.from)}\n${marker}\n\n${content.join("\n")}\n${body.slice(sec.end)}`;
    }
  }
  const table = ["| id | description | platform | files touched | depends-on | size | acceptance criteria |", "|---|---|---|---|---|---|---|"];
  const block = [`### Cycle ${next}`, "", ...lines, ...(evidenceChange.length ? ["", ...evidenceChange] : []), "", ...table, ""].join("\n");
  body = body.replace("No additional fix cycles yet. Cycle 1 is the Tasks section above.", "Cycle 1 is the Tasks section above.");
  const rk = planSectionSpan(body, "Repo Knowledge Reference");
  if (rk === null) return refuse("PLAN_INVALID", "the plan has no Repo Knowledge Reference section to append before");
  const at = rk.start;
  const head = body.slice(0, at).replace(/\n*$/, "\n");
  body = `${head}\n${block}${body.slice(at)}`;

  const assembled = Buffer.concat([split.leading, Buffer.from([split.open, ...split.inner, split.close].join(split.eol) + split.eol, "utf-8"), Buffer.from(crlf ? body.replace(/\n/g, "\r\n") : body, "utf-8")]);
  const values: Record<string, string> = { fix_cycle: String(next) };
  if (changed) {
    values.bug_evidence_fingerprint = a.intake.bug_evidence_fingerprint;
    values.found_in_build = yamlValue(a.intake.identity.found_in_build);
    values.surfaces = yamlValue(a.intake.identity.surfaces);
  }
  const out = rewriteFrontmatterValues(assembled, values);
  if (!out.ok) return refuse(out.code, `${out.message} — nothing was written`);

  // History is immutable: every earlier cycle, and (unchanged evidence) the shared analysis.
  const anchorsOf = (b: Buffer) => sectionFingerprints((splitDocument(b) as any).body.toString("utf-8"));
  const before = anchorsOf(buf), after = anchorsOf(out.buf);
  const kept = ["tasks", ...Array.from({ length: n - 1 }, (_, i) => `cycle-${i + 2}`),
    ...(changed ? [] : ["reproduction-evidence", "observed-vs-expected", "affected-capability--surfaces", "root-cause", "blast-radius", "fix-design", "verification-strategy"])];
  const moved = kept.filter((k) => before[k] !== after[k]);
  if (moved.length > 0) return refuse("HISTORY_CHANGED", `appending would change ${moved.join(", ")} — earlier cycles are immutable; nothing was written`);

  // Over exactly the bytes assessed: another writer's change is kept, never overwritten.
  const w = writeAtomic(abs, out.buf, { expect: buf });
  if (!w.ok) return refuse(w.code === "CONTENT_CHANGED" ? "STATE_CHANGED" : "WRITE_FAILED", w.message);
  // A reopen with unchanged evidence leaves the snapshot alone; refreshed evidence replaces it with the plan.
  const evidence = a.evidence_source === "explicit" ? saveSnapshot(a.root, a.intake, sourceOf(a.root, req, a.intake), { plan: "reconciled" }) : { ok: true, outcome: "UNCHANGED", changed: false };
  return {
    ok: true,
    outcome: "CYCLE_APPENDED",
    evidence_snapshot: { outcome: evidence.outcome, changed: evidence.changed, path: snapshotPath(a.intake.identity.bug_key) },
    plan_path: a.plan_path,
    cycle: next,
    evidence_class: a.evidence_class,
    drift: a.drift,
    to_fill: [...CYCLE_JUDGEMENT.map((l) => `Cycle ${next}: ${l}`), `Cycle ${next}: task table (C${next}-T1, …)`, ...(changed ? ["Root Cause and other analysis the changed evidence affects — mark refreshed content"] : [])],
    approval: "stale — the new cycle needs one human approval (work-approval.ts)",
    cycle_kind: developer === undefined ? "qa" : "developer",
    ...(unverified ? { history_integrity: "unverified" } : {}),
  };
}

/* ------------------------------------------------------------------- check */

// DEV-47.2: found by the validator's own heading grammar (plan-sections.ts); missing or duplicated reads as "".
function sectionText(body: string, name: string): string {
  return planSection(body, name) ?? "";
}
const stripComments = (s: string) => s.replace(/<!--[\s\S]*?-->/g, "").trim();

/**
 * DEV-27.1 (0.9.6): the rows whose acceptance criteria cell has a top-level `;` and no `<br>` — ambiguous,
 * because `;` is "next criterion" to the helper and may be "same sentence" to its author. A warning only:
 * the split (splitAcceptanceCriteria, DEV-27) is unchanged and an approved plan stays valid.
 */
export function ambiguousCriteria(text: string, ids: Iterable<string>): Array<{ code: string; message: string; task: string; criteria: string[] }> {
  const out: Array<{ code: string; message: string; task: string; criteria: string[] }> = [];
  for (const id of ids) {
    const cell = rowCells(text, id)?.["acceptance criteria"] ?? "";
    const split = splitAcceptanceCriteria(cell);
    if (/<br\s*\/?>/i.test(cell) || split.length < 2) continue;
    out.push({ code: "CRITERIA_SEMICOLON_AMBIGUOUS", task: id, criteria: split, message: `${id}'s acceptance criteria use a top-level ";" and no <br>, so they are read as ${split.length} criteria: ${split.map((c, i) => `${i + 1}. "${c}"`).join(" ")} — if that is not what was meant, separate criteria with <br> and keep ";" inside one criterion only in parentheses, brackets or backticks` });
  }
  return out;
}

export function checkPlan(req: BugRequest): Record<string, any> {
  const a = assess(req);
  const problems: Array<{ code: string; message: string }> = [];
  if (!a.plan_path) return { ok: false, outcome: a.outcome, reason: a.reason, problems: [{ code: "NO_PLAN_CONTEXT", message: a.reason }] };
  const abs = join(a.root, a.plan_path);
  if (!existsSync(abs)) return { ok: false, outcome: a.outcome, problems: [{ code: "PLAN_MISSING", message: `${a.plan_path} does not exist` }] };
  const buf = readFileSync(abs);
  const v = validateBugWorkPlan(buf);
  if (!v.ok) for (const e of v.errors) problems.push({ code: "PLAN_INVALID", message: `${e.code}: ${e.message}` });
  if (a.plan?.drift?.length) problems.push({ code: "PLAN_STALE", message: `the plan no longer matches intake: ${a.plan.drift.join(", ")}` });

  // DEV-47: sections are read in the plan's LF form, so a CRLF checkout is checked exactly like its LF copy.
  const body = canonicalLineEndings((splitDocument(buf) as any).body ?? Buffer.alloc(0)).toString("utf-8");
  for (const name of BUG_WORK_PLAN_SECTIONS) {
    if (stripComments(sectionText(body, name)) === "") problems.push({ code: "SECTION_EMPTY", message: `section "${name}" has no content` });
  }
  if (!/\[(evidence: [^\]]+|reused: [^\]]+|inference|unknown)\]/.test(stripComments(sectionText(body, "Root Cause")))) {
    problems.push({ code: "EVIDENCE_LABELS", message: "Root Cause must label its claims [evidence: <path>], [reused: <path>#<anchor>], [inference] or [unknown] — never an unlabelled root cause" });
  }
  // The current fix cycle: cycle 1 is the Tasks section; cycle n ≥ 2 is `### Cycle n`.
  const cycleNo: number = v.frontmatter?.fix_cycle ?? 1;
  const tasks: Array<{ id: string; cycle: number }> = v.tasks ?? [];
  const ids = new Set(tasks.filter((t) => t.cycle === cycleNo).map((t) => t.id));
  const text = buf.toString("utf-8");
  const criteria = [...ids].map((id) => splitAcceptanceCriteria(rowCells(text, id)?.["acceptance criteria"] ?? "")[0] ?? "");
  if (!criteria.some((c) => c.toLowerCase().startsWith(REPRO_CRITERION.toLowerCase()))) {
    problems.push({ code: "REPRO_CRITERION", message: `the fix task's first acceptance criterion must begin "${REPRO_CRITERION}"${cycleNo > 1 ? ` — in cycle ${cycleNo}, the failed re-test path is mandatory acceptance evidence` : ""}` });
  }
  const cycle = cycleNo > 1 ? (v.cycles ?? []).find((c: any) => c.cycle === cycleNo) : null;
  const regression = cycle
    ? String(cycle.verification_delta ?? "")
    : /^\s*[-*]\s+\*\*Regression test:\*\*(.*)$/m.exec(sectionText(body, "Verification Strategy"))?.[1]?.trim() ?? "";
  const named = [...regression.matchAll(/\b(?:C[1-9][0-9]*-)?T[1-9][0-9]*\b/g)].map((m) => m[0]);
  if (!/^Not feasible:\s*\S/i.test(regression) && !named.some((t) => ids.has(t))) {
    problems.push({ code: "REGRESSION_PLAN", message: cycle
      ? `Cycle ${cycleNo}'s Verification delta must name the cycle task that writes or updates the regression test (C${cycleNo}-T<n>), or begin "Not feasible:" with the reason`
      : 'Regression test must name the task that writes or extends it (T<n>), or begin "Not feasible:" with the reason' });
  }
  if (cycle) {
    const missingSurfaces = (cycle.failed_surfaces as string[]).filter((sf) => !regression.includes(sf));
    if (missingSurfaces.length > 0) problems.push({ code: "CYCLE_SURFACES", message: `Cycle ${cycleNo}'s Verification delta must cover the surfaces the re-test failed on: ${missingSurfaces.join(", ")}` });
  }
  // 0.9.9 (FR-A3/A4, C1/C2): an open expected behaviour, or a Root Cause that treats deliberate-looking
  // code as the defect, needs a blocking behaviour decision with its candidates; an open one can't be approved.
  const gate = a.root && a.bug_key ? expectedUnresolved(a.root, a.bug_key, body, a.intake?.evidence?.expected_basis, { newApproval: a.plan?.approval?.status !== "approved" }) : null;
  const open = gate !== null && gate.code === "EXPECTED_UNRESOLVED" ? gate : null;
  if ((open !== null || rootCauseCallsDeliberate(body)) && behaviourDecision(body) === null) {
    problems.push({ code: "BEHAVIOUR_DECISION_REQUIRED", message: `${open !== null ? "the expected behaviour is not known" : "Root Cause calls code that looks deliberate the defect"} — Open Questions must hold ${BEHAVIOUR_DECISION} followed by at least two indented candidate behaviours (\`  - …\`), for QA or the owner to choose; never pick one silently` });
  }
  if (gate !== null) problems.push({ code: gate.code, message: gate.message });
  // 0.9.9 (C4): the repository the plan was written against still holds. The first check of a plan body
  // records its premises (the analysis is done against the repository as it is now); every later check and
  // the approval compare them, so a premise that vanishes before approval is caught.
  let premises: Record<string, any> | null = null;
  if (v.ok && a.root && a.bug_key && a.plan?.approval?.status !== "approved") {
    let pp = premiseProblem(a.root, a.bug_key, buf.toString("utf-8"));
    if (pp !== null && (pp.code === "PLAN_PREMISES_REQUIRED" || pp.code === "PLAN_PREMISES_STALE")) {
      premises = planPremises(req);
      pp = premises.ok === true ? premiseProblem(a.root, a.bug_key, buf.toString("utf-8")) : pp;
    }
    if (pp !== null) problems.push({ code: pp.code, message: pp.message });
  }
  // 0.9.9 (C5): an evidence label never names an absolute, temporary or outside path; a repository path
  // that doesn't exist is a warning (it may be written by the fix).
  const pathWarnings: Array<{ code: string; message: string }> = [];
  for (const bad of invalidEvidencePaths(a.root, cycleNo > 1 ? cycleBlockText(body, cycleNo) : body)) {
    const entry = { code: bad.missing ? "EVIDENCE_PATH_MISSING" : "EVIDENCE_PATH_INVALID", message: `[evidence: ${bad.ref}] ${bad.why} — cite a repository-relative file that exists, or the canonical snapshot (docs/bugs/<bug_key>/bug-report.json)` };
    (bad.missing ? pathWarnings : problems).push(entry);
  }
  if (a.context_level === "partial") {
    const repro = stripComments(sectionText(body, "Reproduction Evidence"));
    for (const w of a.warnings) if (!repro.includes(`\`${w.code}\``)) problems.push({ code: "PARTIAL_WARNINGS", message: `Reproduction Evidence must keep the intake warning ${w.code}` });
  }
  // 0.9.5 (DEV-26.1): a non-blocking warning — a path a non-goal names that the plan also lists for
  // editing. The non-goal wins (it is never in the approved scope); the author should resolve it.
  const warnings: Array<{ code: string; message: string; path: string; source: string }> = [];
  if (v.ok) {
    for (const ig of deriveScope(buf, v).ignored) {
      if (/non-goal/.test(ig.why)) warnings.push({ code: "NON_GOAL_SCOPE_CONFLICT", path: ig.path, source: ig.source, message: `${ig.path} is listed for editing (${ig.source}) but a non-goal names it — it stays out of the approved scope; remove one of the two` });
    }
  }
  const ambiguous = ambiguousCriteria(text, ids);
  return { ok: problems.length === 0, outcome: a.outcome, plan_path: a.plan_path, problems, warnings: [...warnings, ...ambiguous, ...pathWarnings], ...(premises?.ok ? { premises: { recorded: premises.path, files: premises.files } } : {}) };
}

/* ---------------------------------------------------- C4/C5 helpers (0.9.9) */

/** Cycle n's block (`### Cycle n` up to the next ### or ##) — where a later cycle's new evidence labels are. */
function cycleBlockText(body: string, n: number): string {
  const m = new RegExp(`^###\\s+Cycle\\s+${n}\\s*$([\\s\\S]*?)(?=^#{2,3}\\s|(?![\\s\\S]))`, "m").exec(body);
  return m ? m[1] : "";
}

/** The [evidence: …] labels that name a path which is absolute, temporary, outside the repository or missing. */
export function invalidEvidencePaths(root: string, text: string): Array<{ ref: string; why: string; missing?: boolean }> {
  const out: Array<{ ref: string; why: string; missing?: boolean }> = [];
  for (const m of stripComments(text).matchAll(/\[evidence: ([^\]]+)\]/g)) {
    for (const raw of m[1].split(/,\s+/)) {
      const ref = raw.trim();
      if (/\s/.test(ref)) continue; // prose ("QA run R-12 on build 201"), not a path
      const path = ref.replace(/#.*$/, "").replace(/:\d+(-\d+)?$/, "");
      if (!/[/.]/.test(path)) continue;
      if (/^(\/|[A-Za-z]:[\\/]|~|\\)/.test(path)) out.push({ ref, why: "is an absolute path" });
      else if (path.split(/[\\/]/).includes("..")) out.push({ ref, why: "leaves the repository" });
      else if (/^(tmp|temp|private|var\/folders)\//i.test(path)) out.push({ ref, why: "is a temporary location" });
      else if (/^qa-ledger\//.test(path) || /^docs\/bugs\/[^/]+\/bug-report\.json$/.test(path)) continue; // the QA repository's ledger; the canonical snapshot
      else if (root && !existsSync(join(root, path))) out.push({ ref, why: "names a file that does not exist in the repository", missing: true });
    }
  }
  return out;
}

/** 0.9.9 (C4): record the plan's repository premises after it is written (`premises`). */
export function planPremises(req: BugRequest): Record<string, any> {
  const a = assess(req);
  if (!a.plan_path || !a.root) return { ok: false, outcome: a.outcome, reason: a.reason ?? "no plan context" };
  const abs = join(a.root, a.plan_path);
  if (!existsSync(abs)) return { ok: false, code: "PLAN_MISSING", reason: `${a.plan_path} does not exist` };
  const buf = readFileSync(abs);
  const v = validateBugWorkPlan(buf);
  if (!v.ok) return { ok: false, code: "PLAN_INVALID", reason: "the plan is not a valid bug-work-plan yet — finish it, then record its premises" };
  const s = deriveScope(buf, v);
  return recordPremises(a.root, a.bug_key, buf.toString("utf-8"), s.scope.filter((e: any) => e.kind !== "dir").map((e: any) => e.path));
}

/* --------------------------------------------------------------------- CLI */

function main(): void {
  const args = process.argv.slice(2);
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(args[i]);
    if (!m) positional.push(args[i]);
    else if (m[2] !== undefined) flags[m[1]] = m[2];
    else flags[m[1]] = args[++i] ?? "";
  }
  const print = (o: unknown): never => {
    writeStdout(JSON.stringify(o, null, 2) + "\n");
    process.exit(0);
  };
  const [cmd, ref] = positional;
  const req: BugRequest = {
    root: flags.root ?? "",
    ref,
    qaRepo: flags["qa-repo"],
    external: flags.external,
    origin: flags.origin,
    report: flags.report,
    platform: flags.platform,
    deviceType: flags["device-type"],
    capability: flags.capability,
    author: flags.author,
    date: flags.date,
    sourceDocument: flags["source-document"],
    sourceType: flags["source-type"],
    key: flags.key,
  };
  // 0.9.5 (DEV-21/22): every write runs under the bug's lifecycle lock, so it never interleaves
  // with an approval, a close, a replan or a task start on the same bug.
  const locked = (fn: (r: BugRequest) => Record<string, any>): Record<string, any> => {
    const got = req.root && existsSync(req.root) ? runIntake({ ...req, root: realpathSync(req.root) }) : null;
    const key = got?.result?.identity?.bug_key;
    if (typeof key !== "string" || !isSafeKey(key)) return fn(req);
    const r = withBugLocks(realpathSync(req.root), [key], `analyze-bug ${cmd}`, () => fn(req));
    return r as Record<string, any>;
  };
  if (cmd === "start") print(startBug(req));
  if (cmd === "scaffold") print(locked(scaffoldPlan));
  if (cmd === "check") print(checkPlan(req));
  if (cmd === "premises") print(locked(planPremises));
  if (cmd === "append-cycle") print(locked((r) => appendCycle(r)));
  if (cmd === "reroute") print(locked(rerouteDraft));
  if (cmd === "persist-evidence") print(locked(persistEvidence));
  if (cmd === "compare-evidence") print(compareEvidence(req));
  print({ ok: false, outcome: "UNKNOWN_COMMAND", reason: "usage: analyze-bug.ts start|scaffold|check|premises|append-cycle|reroute|persist-evidence|compare-evidence <ref-args> --root <TARGET_ROOT> [--source-document <file>] [--source-type manual]" });
}

const invokedDirectly = typeof process !== "undefined" && process.argv[1] !== undefined && /analyze-bug\.ts$/.test(realpathSync(process.argv[1]));
if (invokedDirectly) main();
