/**
 * bug-fixture.ts — test support (not a suite).
 *
 * Approves a Bug Work Plan fixture the way the Bug Flow does since 0.9.5 (DEV-21/22,
 * approved-history integrity): a fix cycle n ≥ 2 is approved only on top of the approved content
 * of the cycles before it. A fixture written directly at cycle n is therefore approved through its
 * own history — cycle 1, then each later cycle, each approval recorded and snapshotted — exactly
 * as /analyze-bug's append-cycle and re-approval would have produced it. A cycle-1 plan is
 * approved once, as before.
 */

import { readFileSync, writeFileSync } from "fs";
import { approvalFingerprint, approveWorkPackage, rewriteFrontmatterValues, verifyApproval } from "./work-approval.ts";
import { validateBugWorkPlan } from "./bug-work-plan.ts";

const NO_CYCLES = "No additional fix cycles yet. Cycle 1 is the Tasks section above.";

/** The plan as it was at fix cycle `k`: later `### Cycle` blocks removed, `fix_cycle: k`. */
export function planAtCycle(text: string, k: number): string {
  const head = text.indexOf("\n## Fix Cycles\n");
  if (head < 0) return text;
  const from = head + "\n## Fix Cycles\n".length;
  const end = text.indexOf("\n## ", from);
  const section = text.slice(from, end < 0 ? text.length : end);
  const parts = section.split(/(?=^### Cycle )/m);
  const kept = parts.filter((p) => {
    const m = /^### Cycle ([1-9][0-9]*)/.exec(p);
    return m === null || Number(m[1]) <= k;
  });
  let body = kept.join("");
  if (k === 1) body = `\n${NO_CYCLES}\n`;
  const out = text.slice(0, from) + body.replace(/\n*$/, "\n") + (end < 0 ? "" : text.slice(end));
  return out.replace(/^fix_cycle: [0-9]+/m, `fix_cycle: ${k}`);
}

/** Approves `path` as `by`, through every earlier cycle's approval when the plan is past cycle 1. */
export function approveThroughHistory(path: string, by = "dana"): Record<string, any> {
  const finalText = readFileSync(path, "utf-8");
  const n = validateBugWorkPlan(Buffer.from(finalText)).frontmatter?.fix_cycle ?? 1;
  if (n <= 1) return approveWorkPackage(path, { by, fingerprint: approvalFingerprint(readFileSync(path)) as string });
  let carried: Record<string, string> | null = null;
  for (let k = 1; k <= n; k++) {
    let text = k === n ? finalText : planAtCycle(finalText, k);
    if (carried !== null) {
      const rw = rewriteFrontmatterValues(Buffer.from(text), carried);
      if (!rw.ok) throw new Error(`fixture: ${rw.message}`);
      text = rw.buf.toString("utf-8");
    }
    writeFileSync(path, text);
    const r = approveWorkPackage(path, { by, fingerprint: approvalFingerprint(readFileSync(path)) as string });
    if (r.ok !== true) return r;
    const v = verifyApproval(readFileSync(path));
    carried = { status: "approved", approved_by: by, approved_fingerprint: v.recorded.approved_fingerprint, approved_cycle: String(v.recorded.approved_cycle) };
  }
  return { ok: true, status: "approved", approval_fingerprint: approvalFingerprint(readFileSync(path)) };
}
