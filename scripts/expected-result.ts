/**
 * expected-result.ts — 0.9.9 (FR-A3/A4, C1–C3): one rule for "is the bug's expected behaviour known?"
 *
 * A bug whose expected result is unknown or ambiguous can be analysed, but no plan and no fix cycle can
 * be approved, so nothing downstream (implementation, edits, delivery) can start. The rule is read from
 * three places, and any one of them is enough to refuse:
 *
 *   1. the canonical evidence snapshot, docs/bugs/<key>/bug-report.json — its expected_basis;
 *   2. the plan's Observed vs Expected, whose Expected line is `[unknown]` while unresolved;
 *   3. the caller's intake result, when it has one.
 *
 * It also names the behaviour decision a plan must carry while the expected behaviour is open, or
 * whenever its Root Cause treats deliberate-looking code as the defect (C2).
 *
 * Pure reads: no write, no process, no clock.
 */

import { existsSync } from "fs";
import { join } from "path";
import { readSnapshot } from "./bug-evidence.ts";
import { UNRESOLVED_BASES } from "./bug-intake.ts";

export const BEHAVIOUR_DECISION = "**Behaviour decision (blocking):**";

/** The Observed vs Expected section's Expected line says the expected behaviour is unknown. */
export function planSaysUnknown(body: string): boolean {
  const m = /^##\s+Observed vs Expected\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(body);
  return m !== null && /^\s*[-*]\s+\*\*Expected:\*\*\s*\[unknown\]/m.test(m[1].replace(/<!--[\s\S]*?-->/g, ""));
}

/** Root Cause calls code that looks deliberate the defect (C2): "intentional", "deliberate", "by design", "on purpose". */
export function rootCauseCallsDeliberate(body: string): boolean {
  const m = /^##\s+Root Cause\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(body);
  return m !== null && /\b(intentional(ly)?|deliberate(ly)?|by design|on purpose)\b/i.test(m[1].replace(/<!--[\s\S]*?-->/g, ""));
}

/** The behaviour decision in Open Questions, with its candidate behaviours (at least two), or null. */
/**
 * 0.9.9 live validation: the decision's question, read like its candidates — from Open Questions with HTML
 * comments removed, so the template's own example line (inside its instruction comment) is never taken.
 */
export function behaviourQuestion(body: string): string {
  const m = /^##\s+Open Questions\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(body);
  if (m === null) return "";
  const section = m[1].replace(/<!--[\s\S]*?-->/g, "");
  const at = section.indexOf(BEHAVIOUR_DECISION);
  return at < 0 ? "" : section.slice(at + BEHAVIOUR_DECISION.length).split("\n")[0].trim();
}

export function behaviourDecision(body: string): { candidates: string[] } | null {
  const m = /^##\s+Open Questions\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(body);
  if (m === null) return null;
  const section = m[1].replace(/<!--[\s\S]*?-->/g, "");
  const at = section.indexOf(BEHAVIOUR_DECISION);
  if (at < 0) return null;
  const lines = section.slice(at + BEHAVIOUR_DECISION.length).split("\n").slice(1);
  const candidates: string[] = [];
  for (const l of lines) {
    const c = /^\s{2,}[-*]\s+(.+?)\s*$/.exec(l);
    if (c) candidates.push(c[1]);
    else if (l.trim() !== "") break;
  }
  return candidates.length >= 2 ? { candidates } : null;
}

/**
 * Why this bug's plan or fix cycle can't be approved because its expected behaviour is open, or null.
 * `basis` is the caller's intake basis when it has one.
 */
export function expectedUnresolved(root: string, key: string, planBody: string | null, basis?: string, o: { newApproval?: boolean } = {}): { code: "EXPECTED_UNRESOLVED" | "EVIDENCE_SNAPSHOT_REQUIRED" | "EXPECTED_PROVENANCE_REQUIRED"; message: string; basis: string } | null {
  let b = basis;
  if (b === undefined) {
    const r = readSnapshot(root, key);
    if (r.status === "valid") b = r.snapshot.evidence.expected_basis ?? "legacy";
    // RC clarification 0.9.9: a plan becoming approved (new, or changed since its approval) has its evidence
    // snapshot (written at scaffold since 0.9.5). Without a valid one the expected result's basis can't be
    // read, so nothing is approved (fail closed).
    // The decision guard denies the native decision itself when the snapshot is missing (planApprovalWithoutEvidence).
    else if (o.newApproval && (r.status === "invalid" || (planBody !== null && /^\s*[-*]\s+\*\*Expected:\*\*.*\(basis: /m.test(planBody)))) return { code: "EVIDENCE_SNAPSHOT_REQUIRED", basis: "unknown", message: `the bug's evidence snapshot (docs/bugs/${key}/bug-report.json) is ${r.status}, so where its expected result comes from can't be verified — re-run /analyze-bug with the original source` };
  }
  // D3: `legacy` (a pre-0.9.9 snapshot) is never a verified fact. An approved plan and its cycles continue,
  // but nothing becomes newly approved on it: the evidence is read again with its basis (PROVENANCE_ADDED,
  // same fingerprint), so an unverified expected result never becomes an approved requirement.
  if (o.newApproval && b === "legacy") return { code: "EXPECTED_PROVENANCE_REQUIRED", basis: "legacy", message: `the expected result's provenance is not recorded (legacy evidence snapshot docs/bugs/${key}/bug-report.json) — read the bug's evidence again with its expected_basis and source (/analyze-bug; PROVENANCE_ADDED, fingerprint unchanged), then approve` };
  const open = (b !== undefined && UNRESOLVED_BASES.has(b)) || (planBody !== null && planSaysUnknown(planBody));
  if (!open) return null;
  const why = b !== undefined && UNRESOLVED_BASES.has(b) ? `the expected result is ${b}` : "the plan's Expected is [unknown]";
  return {
    code: "EXPECTED_UNRESOLVED",
    basis: b ?? "unknown",
    message: `${why} — nothing can be approved or implemented until QA or the owner states the expected behaviour. Return the ticket for clarification (/analyze-bug: bug-clarification.ts draft), then read the answer in as new evidence (expected_basis clarified)`,
  };
}
