/**
 * plan-premises.ts — 0.9.9 (C4, FR-C4): a bug plan's repository premises.
 *
 * A plan is written against the repository as it was: its affected files, including changes not yet
 * committed (Alex's YAMM-1248 plan relied on a staged change that later vanished). The premises are
 * the sha256 of each file in the plan's scope (absent recorded as null) and HEAD, in a helper-written
 * sidecar, docs/bugs/<key>/plan-premises.json, bound to the plan body they were recorded for.
 *
 *   record   after the plan is written (`analyze-bug.ts premises`).
 *   check    `analyze-bug.ts check` and the plan approval:
 *              - PLAN_PREMISE_CHANGED   a file's content changed since the plan was written;
 *              - PLAN_PREMISES_STALE    the plan changed after its premises were recorded;
 *              - PLAN_PREMISES_REQUIRED a plan written by 0.9.9 or later without premises.
 *            A plan written before 0.9.9 (no expected-result basis in its Observed vs Expected) has no
 *            premises, and none is required (D3).
 *
 * Premises are checked before implementation only: at check and at approval. Implementation changes
 * these files on purpose. HEAD is recorded for the reader, never compared: a rebase alone doesn't
 * change a premise.
 */

import { existsSync, readFileSync, statSync } from "fs";
import { execFileSync } from "child_process";
import { createHash } from "crypto";
import { join } from "path";
import { writeAtomic } from "./atomic-file.ts";

export const premisesPath = (key: string) => `docs/bugs/${key}/plan-premises.json`;
const sha = (b: Buffer | string) => `sha256:${createHash("sha256").update(b).digest("hex")}`;
/** The plan body, CRLF read as LF, without its frontmatter fence — what the premises are bound to. */
const bodyOf = (plan: string) => plan.replace(/\r\n/g, "\n").replace(/^[\s\S]*?```yaml[\s\S]*?```\n/, "");

/** A plan written by 0.9.9 or later carries the expected result's basis in Observed vs Expected. */
export const writtenBy099 = (plan: string) => /^\s*[-*]\s+\*\*Expected:\*\*.*\(basis: /m.test(plan);

function fileState(root: string, rel: string): string | null {
  const abs = join(root, rel);
  if (!existsSync(abs)) return null;
  const s = statSync(abs);
  return s.isFile() ? sha(readFileSync(abs)) : "directory";
}

export function recordPremises(root: string, key: string, plan: string, files: string[]): Record<string, any> {
  const safe = files.filter((f) => !f.startsWith("/") && !/^[A-Za-z]:/.test(f) && !f.split("/").includes("..")).sort();
  let head: string | null = null;
  try { head = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { head = null; }
  const rec = { schema: 1, bug_key: key, plan_body: sha(bodyOf(plan)), head, files: Object.fromEntries(safe.map((f) => [f, fileState(root, f)])) };
  const w: any = writeAtomic(join(root, premisesPath(key)), JSON.stringify(rec, null, 2) + "\n");
  if (w && w.ok === false) return { ok: false, code: "WRITE_FAILED", reason: `could not write ${premisesPath(key)}` };
  return { ok: true, outcome: "PREMISES_RECORDED", path: premisesPath(key), files: Object.keys(rec.files).length, head };
}

export function premiseProblem(root: string, key: string, plan: string): { code: string; message: string; changed?: string[] } | null {
  const abs = join(root, premisesPath(key));
  if (!existsSync(abs)) {
    return writtenBy099(plan) ? { code: "PLAN_PREMISES_REQUIRED", message: `the plan's repository premises are not recorded — run analyze-bug.ts premises after the plan is written (${premisesPath(key)})` } : null;
  }
  let rec: any;
  try { rec = JSON.parse(readFileSync(abs, "utf-8")); } catch { return { code: "PLAN_PREMISES_STALE", message: `${premisesPath(key)} is not readable — record the premises again` }; }
  if (rec?.schema !== 1 || rec.bug_key !== key || typeof rec.files !== "object" || rec.files === null) return { code: "PLAN_PREMISES_STALE", message: `${premisesPath(key)} is not this plan's premises record — record them again` };
  if (rec.plan_body !== sha(bodyOf(plan))) return { code: "PLAN_PREMISES_STALE", message: "the plan changed after its premises were recorded — run analyze-bug.ts premises again" };
  const changed = Object.entries(rec.files as Record<string, string | null>).filter(([f, h]) => fileState(root, f) !== h).map(([f]) => f);
  if (changed.length) return { code: "PLAN_PREMISE_CHANGED", changed, message: `the repository no longer matches what the plan was written against: ${changed.join(", ")} changed since the analysis — re-analyse before approving (a vanished uncommitted change is the usual cause)` };
  return null;
}
