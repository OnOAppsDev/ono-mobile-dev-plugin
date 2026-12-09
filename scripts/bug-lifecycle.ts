/**
 * bug-lifecycle.ts
 *
 * The lifecycle precondition every Bug Flow producer and consumer applies (DEV-21 / DEV-22),
 * in one place so no helper re-derives it:
 *
 *   - the disposition record verifies (bug-disposition.ts) — `invalid` and `missing` fail closed;
 *   - the bug is not closed (cancelled, abandoned or superseded);
 *   - a reactivated bug whose plan was ever approved has a NEW fix cycle (fix_cycle greater than
 *     the cycle it was reactivated at) — its old approval can never authorise work again;
 *
 * Evidence freshness stays the implementation gate's (bug-implementation.ts: evidenceDrift, which
 * tolerates a change of QA context with the same evidence) — an interrupted evidence refresh shows
 * there as drift and stops authorising writes.
 *
 * Stop and recovery operations (abandon, failed, blocked, revoke, every read-only verify) do not
 * call this: stopping or recovering work never needs current authorisation.
 *
 * Imports only leaf modules (no task-state, no analyze-bug), so any helper may use it.
 */

import { readFileSync } from "fs";
import { join } from "path";
import { readDisposition, describe, type Disposition } from "./bug-disposition.ts";

export type Stop = { ok: false; outcome: string; reason: string; route?: string; [k: string]: unknown };

export const ROUTE_ANALYZE = "/analyze-bug <bug-ref>";

/** Whether a closed event recorded an approval — the rule for "reactivation needs a new cycle". */
export function closeRecordedApproval(d: Disposition): boolean {
  return d.status === "valid" && d.closed !== null && typeof d.closed.state.approved_fingerprint === "string";
}

/**
 * The lifecycle stop for bug `key`, or null when authorising work is allowed by the lifecycle.
 * `fixCycle` is the plan's current fix cycle (needed for the reactivation rule).
 */
export function lifecycleStop(root: string, key: string, opts: { planBuf?: Buffer | null; fixCycle?: number | null; disposition?: Disposition } = {}): Stop | null {
  const d = opts.disposition ?? readDisposition(root, key, opts.planBuf);
  if (d.status === "invalid") return { ok: false, outcome: "BUG_DISPOSITION_INVALID", reason: `${d.reason} — every gate fails closed until a verified record is restored (e.g. from git)`, disposition: { status: d.status, path: d.path } };
  if (d.status === "missing") return { ok: false, outcome: "BUG_DISPOSITION_MISSING", reason: d.reason, disposition: { status: d.status, path: d.path, evidence: d.evidence } };
  if (d.status === "none") return null;
  if (d.state === "closed") {
    const kind = String(d.closed?.params.kind);
    return {
      ok: false,
      outcome: "BUG_CLOSED",
      reason: `bug:${key} is ${describe(d)} — no work is authorised on it${kind === "superseded" ? "; a superseded bug stays closed — continue in the superseding bug" : "; it continues only through an explicit reactivation (/analyze-bug)"}`,
      disposition: { status: d.status, state: d.state, kind, superseded_by: d.closed?.params.superseded_by ?? null, path: d.path },
      route: kind === "superseded" ? undefined : ROUTE_ANALYZE,
    };
  }
  if (d.state === "reactivated" && d.reactivated !== null && d.reactivated.state.requires_new_cycle === true) {
    const at = Number(d.reactivated.state.fix_cycle_at);
    const cycle = opts.fixCycle ?? null;
    if (cycle === null || cycle <= at) {
      return {
        ok: false,
        outcome: "BUG_REPLAN_REQUIRED",
        reason: `bug:${key} was reactivated at fix cycle ${at}, and its plan had been approved — a new fix cycle (${at + 1}) must be planned and approved before any work; the earlier approval never authorises work again`,
        trigger: "reactivation",
        route: ROUTE_ANALYZE,
      };
    }
  }
  return null;
}

/** Convenience: read the plan bytes for a bug, or null. */
export function planBytes(root: string, key: string): Buffer | null {
  try {
    return readFileSync(join(root, `docs/bugs/${key}/bug-work-plan.md`));
  } catch {
    return null;
  }
}
