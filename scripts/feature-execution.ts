/**
 * feature-execution.ts
 *
 * `execution.planning.breakdown` (0.9.6, DEV-16 B3b; B0 §5.4; docs/task-state-contract.md): the Task
 * Breakdown a feature task run was authorised against, recorded in the run's execution block.
 *
 *   Owner      task-state.ts, at every authorising feature write (start · restart · resume · complete),
 *              under the feature lock, after the B3a gate accepted that exact breakdown. Nothing else
 *              writes it; bug work never carries it.
 *   Shape      a repository-relative path, `/`-separated, of the breakdown's REAL path (every symbolic
 *              link followed) relative to the repository's real root. Never absolute, never `..`,
 *              never `\`.
 *   Reading    validated before use, never trusted for being recorded (validateRecordedBreakdown):
 *              malformed → FEATURE_EXECUTION_INVALID; missing, moved, aliased out of the repository's
 *              breakdown, another kind, another feature, or not the breakdown the feature resolves to
 *              → FEATURE_PLAN_MISSING. Identity is by real path (case and short-name spellings of the
 *              same file compare equal through realpath + file identity), never by spelling alone.
 *   Absent     a run started before B3b (legacy): not identified by the hook (B0 row 10); the run's
 *              next authorising write records it. Nothing is invented for history.
 *
 * Never read as approval: the planning approval is always verified separately (feature-planning.ts).
 */

import { existsSync, realpathSync, statSync } from "fs";
import { isAbsolute, relative, resolve, sep } from "path";
import { loadFeatureDoc, resolveFeatureDocs } from "./feature-docs.ts";

/** The repository-relative, `/`-separated real path of `breakdown` under `root`, or null when it is not a file inside it. */
export function canonicalBreakdown(root: string, breakdown: string | undefined): string | null {
  if (!breakdown) return null;
  try {
    const realRoot = realpathSync.native(root);
    const abs = realpathSync.native(isAbsolute(breakdown) ? breakdown : resolve(realRoot, breakdown));
    const rel = relative(realRoot, abs);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel) || !statSync(abs).isFile()) return null;
    return rel.split(sep).join("/");
  } catch {
    return null;
  }
}

export type RecordedBreakdown =
  | { ok: true; rel: string; abs: string }
  | { ok: false; code: "FEATURE_EXECUTION_INVALID" | "FEATURE_PLAN_MISSING"; message: string };

const fileId = (p: string): string | null => {
  try {
    const st = statSync(p, { bigint: true });
    return st.isFile() && st.ino !== 0n ? `${st.dev}:${st.ino}` : null;
  } catch {
    return null;
  }
};

/** Validates a recorded `execution.planning.breakdown` for `feature` under `root` (B0 rows 9 and 11). */
export function validateRecordedBreakdown(root: string, feature: string, value: unknown): RecordedBreakdown {
  const invalid = (why: string): RecordedBreakdown => ({ ok: false, code: "FEATURE_EXECUTION_INVALID", message: `execution.planning.breakdown ${JSON.stringify(value)} ${why}` });
  const missing = (why: string): RecordedBreakdown => ({ ok: false, code: "FEATURE_PLAN_MISSING", message: `the recorded breakdown ${JSON.stringify(value)} ${why}` });
  if (typeof value !== "string" || value === "") return invalid("is not a non-empty string");
  if (value.includes("\0") || value.includes("\\")) return invalid("is not a /-separated path");
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) return invalid("is absolute; it is recorded relative to the repository");
  if (value.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) return invalid("is not a normalised repository-relative path");
  let realRoot: string;
  try {
    realRoot = realpathSync.native(root);
  } catch {
    return missing("cannot be checked: the repository root is unreadable");
  }
  const given = resolve(realRoot, ...value.split("/"));
  if (!existsSync(given)) return missing("no longer exists (deleted or moved)");
  let abs: string;
  try {
    abs = realpathSync.native(given);
  } catch {
    return missing("cannot be resolved");
  }
  const rel = relative(realRoot, abs);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return invalid("resolves outside the repository (a symbolic link or alias)");
  const doc = loadFeatureDoc(realRoot, abs);
  if (doc === null) return missing("is not a readable planning document");
  if (doc.kind !== "task-breakdown") return missing(`is a ${doc.kind}, not a task breakdown`);
  if (doc.fm.feature !== feature) return missing(`names feature "${doc.fm.feature}", not "${feature}"`);
  const r = resolveFeatureDocs(realRoot, feature, null);
  if (!r.ok) return missing(`cannot be confirmed as the feature's breakdown: ${r.reason}`);
  if (r.tb === null) return missing(`but feature "${feature}" resolves no Task Breakdown`);
  const a = fileId(abs), b = fileId(r.tb.abs);
  if (a === null || b === null || a !== b) return missing(`is not the Task Breakdown feature "${feature}" resolves to (${r.tb.rel})`);
  return { ok: true, rel: rel.split(sep).join("/"), abs };
}
