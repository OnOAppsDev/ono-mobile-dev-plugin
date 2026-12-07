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

import { readFileSync, realpathSync, statSync, writeFileSync } from "fs";
import { spawnSync } from "child_process";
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

/**
 * 0.9.5 (PR #70 Windows CI): genuine other spellings of an existing directory — never invented
 * ones. On Windows: its long name and its 8.3 short name (from cmd's %~s, which exists only where
 * the volume keeps short names). On a case-insensitive volume (macOS, Windows): the same path with
 * one letter of its last component in the other case. Each is kept only if it names the very same
 * directory (device and inode), so a test that uses one exercises a real alias of the platform.
 */
export function aliasesOf(dir: string): Array<{ kind: string; path: string }> {
  const id = (p: string): string | null => {
    try {
      const st = statSync(p, { bigint: true });
      return st.isDirectory() && st.ino !== 0n ? `${st.dev}:${st.ino}` : null;
    } catch {
      return null;
    }
  };
  const want = id(dir);
  if (want === null) return [];
  const found: Array<{ kind: string; path: string }> = [];
  const add = (kind: string, p: string) => {
    if (p && p !== dir && !found.some((f) => f.path === p) && id(p) === want) found.push({ kind, path: p });
  };
  if (process.platform === "win32") {
    const long = realpathSync.native(dir);
    add("Windows long name", long);
    const r = spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", `for %A in ("${long}") do @echo %~sA`], { encoding: "utf-8", windowsVerbatimArguments: true, windowsHide: true });
    add("Windows 8.3 short name", (r.stdout ?? "").trim());
  }
  const m = /[A-Za-z](?=[^\\/]*$)/.exec(dir);
  if (m) {
    const c = m[0];
    add("letter case", dir.slice(0, m.index) + (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()) + dir.slice(m.index + 1));
  }
  return found;
}
