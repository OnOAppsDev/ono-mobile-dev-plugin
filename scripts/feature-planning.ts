/**
 * feature-planning.ts
 *
 * The planning-approval decision of the Feature Flow (0.9.6, DEV-16 B3b): whether a feature's planning
 * chain is approved and current — the Feature Analysis, the Detailed Design (regenerated first when the
 * approved analysis moved), the upstream chain verdict, and the Dev Plan / Task Breakdown set — through
 * the content-bound approval (feature-docs.ts → feature-approval.ts verify) and task-resume's chain
 * verdict. One decision, two consumers:
 *
 *   - feature-flow.ts status presents it (stages, approval questions, the planning question gates);
 *   - feature-edit-gate.ts (the code-edit hook's feature branch) denies on anything but `complete`.
 *
 * It never reads the questions file: the stage question gates and the approval request belong to the
 * flow's presentation, not to this decision (D-q4 — the code-edit hook never reads questions). Read-only.
 */

import { fingerprintBody } from "./migrate-planning-doc.ts";
import { matchesSomeLineEndingForm } from "./line-endings.ts";
import { chainStatus } from "./task-resume.ts";
import { type FeatureDoc, type ResolvedFeatureDocs } from "./feature-docs.ts";
import { type FeatureApprovalKind } from "./feature-approval.ts";

export type PlanningStep =
  | { state: "analysis-missing" }
  | { state: "waiting"; kind: FeatureApprovalKind; primary: FeatureDoc; docs: FeatureDoc[] }
  | { state: "design-missing" }
  | { state: "breakdown-missing" }
  | { state: "upstream-stale"; stale: string; command: string; summary: string | null }
  | { state: "complete" };

/** The first planning step that is not approved and current, in flow order — or `complete`. */
export function planningStep(r: ResolvedFeatureDocs): PlanningStep {
  // 1. Feature Analysis.
  if (r.fa === null) return { state: "analysis-missing" };
  if (!r.fa.approved) return { state: "waiting", kind: "feature-analysis", primary: r.fa, docs: [r.fa] };
  // 2. Detailed Design — regenerated when the approved analysis moved since it was built.
  if (r.dd === null) return { state: "design-missing" };
  const ddSrc = r.dd.fm.source_fingerprint ?? null;
  // DEV-46: the same analysis text in another line-ending form is not a change (only LF/CRLF forms are tried).
  if (ddSrc !== null && ddSrc !== fingerprintBody(r.fa.buf) && !matchesSomeLineEndingForm(ddSrc, r.fa.buf, fingerprintBody)) {
    return { state: "upstream-stale", stale: "dd", command: "/dev-design-start", summary: null };
  }
  if (!r.dd.approved) return { state: "waiting", kind: "dd", primary: r.dd, docs: [r.dd] };
  // 3. Task Breakdown and Dev Plan. The upstream chain first: a breakdown generated from a Design that
  // has since changed is regenerated before its approval is asked for again (0.9.6 B2, regenerate-first).
  if (r.tb === null) return { state: "breakdown-missing" };
  const chain = chainStatus(r.root, r.tb.abs);
  if (chain.earliestStale !== null) return { state: "upstream-stale", stale: chain.earliestStale.stage, command: chain.earliestStale.command, summary: chain.summary };
  // The Dev Plan and Task Breakdown are approved together, as one set (verified through the breakdown).
  if (!r.tb.approved || (r.devPlan !== null && !r.devPlan.approved)) {
    return { state: "waiting", kind: "feature-plan", primary: r.tb, docs: [r.tb, r.devPlan].filter((d): d is FeatureDoc => d !== null) };
  }
  return { state: "complete" };
}
