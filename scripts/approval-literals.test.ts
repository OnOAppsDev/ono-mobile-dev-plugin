/**
 * approval-literals.test.ts
 *
 * 0.9.6 (DEV-16 B1, step 0): the bug approval fingerprint, pinned as literals BEFORE any change to
 * the approval code. Two independent sources must agree on every literal:
 *   1. the merged 0.9.5 code (`work-approval.ts approvalFingerprint`), and
 *   2. a re-implementation written here from the documented algorithm
 *      (docs/bug-work-plan-contract.md, "Approval"): sha256 over the canonical JSON — keys sorted,
 *      no whitespace — of { algorithm, body, leading, fields }, where `body` is the sha256 of the
 *      bytes after the frontmatter block, `leading` the sha256 of the bytes above it, and `fields`
 *      the twelve bound values as typed (fix_cycle an integer, surfaces a sorted de-duplicated
 *      list, `null` as null). It imports nothing from the approval code.
 * The literals were computed at 2d0f3097ab41641aa6d54b5175e4da346768da7a (the merged 0.9.5) by both
 * and are never re-pinned to follow a code change: a change here is a change to every recorded bug
 * approval.
 *
 *   node --no-warnings scripts/approval-literals.test.ts
 */

import { readFileSync } from "fs";
import { createHash } from "crypto";
import { join } from "path";
import { approvalFingerprint } from "./work-approval.ts";
import { withPlanMarker } from "./bug-disposition.ts";

const HERE = import.meta.dirname ?? __dirname;
let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}

/* ------------------------------------------- the independent re-implementation */

const hex = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const BOUND = ["bug_key", "qa_bug_id", "external_ref", "origin", "found_in_build", "platform", "device_type", "surfaces", "capability", "related_feature", "bug_evidence_fingerprint", "fix_cycle"];

function canon(v: unknown): string {
  if (v === null) return "null";
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  const o = v as Record<string, unknown>;
  return "{" + Object.keys(o).sort().map((k) => JSON.stringify(k) + ":" + canon(o[k])).join(",") + "}";
}

/** The fenced-YAML bug plan split, byte-exact: text above the fence line, the key lines, the bytes after the closing fence line. */
function split(buf: Buffer): { leading: Buffer; keys: Record<string, string>; body: Buffer } {
  let pos = 0;
  let open = -1;
  let close = -1;
  let afterClose = -1;
  const keys: Record<string, string> = {};
  while (pos < buf.length) {
    let end = buf.indexOf(0x0a, pos);
    const next = end === -1 ? buf.length : end + 1;
    if (end === -1) end = buf.length;
    let line = buf.subarray(pos, end).toString("utf-8");
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (open === -1 && line === "```yaml") open = pos;
    else if (open !== -1 && close === -1 && line === "```") {
      close = pos;
      afterClose = next;
      break;
    } else if (open !== -1) {
      const m = /^([a-z_]+):\s*(.*)$/.exec(line);
      if (m) keys[m[1]] = m[2].replace(/\s+#.*$/, "").trim();
    }
    pos = next;
  }
  if (open === -1 || close === -1) throw new Error("no fenced frontmatter");
  return { leading: buf.subarray(0, open), keys, body: buf.subarray(afterClose) };
}

function typed(k: string, raw: string): unknown {
  if (raw === "null" || raw === "") return null;
  if (k === "fix_cycle") return Number(raw);
  if (k === "surfaces") return [...new Set(raw.replace(/^\[|\]$/g, "").split(",").map((s) => s.trim()).filter(Boolean))].sort();
  return raw;
}

function independentFingerprint(buf: Buffer): string {
  const s = split(buf);
  const fields: Record<string, unknown> = {};
  for (const k of BOUND) fields[k] = typed(k, s.keys[k] ?? "null");
  const payload = { algorithm: "work-approval/bug-work-plan/v1", body: `sha256:${hex(s.body)}`, leading: `sha256:${hex(s.leading)}`, fields };
  return `sha256:${hex(canon(payload))}`;
}

/* ------------------------------------------------------------------ cases */

const C1 = readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle1.md"), "utf-8");
const C2 = readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle2.md"), "utf-8");
const marked = withPlanMarker(Buffer.from(C1), `sha256:${"ab".repeat(32)}`);
if (!marked.ok) throw new Error("fixture: the lifecycle marker could not be set");

const CASES: Array<{ name: string; text: string; literal: string }> = [
  { name: "cycle 1, LF", text: C1, literal: "sha256:f159f53582bbdc9247af3d1540c1e2fc026395b7698c5c8a82a80c87e2d3e282" },
  { name: "cycle 1, CRLF", text: C1.replace(/\r?\n/g, "\r\n"), literal: "sha256:42f67d933bc023364c3ad16cce6a0df55c50c326e0d43d997050beedd387c6d1" },
  { name: "cycle 1, unbound fields quoted (author, date)", text: C1.replace(/^author: (.*)$/m, 'author: "$1"').replace(/^date: (.*)$/m, "date: '$1'"), literal: "sha256:f159f53582bbdc9247af3d1540c1e2fc026395b7698c5c8a82a80c87e2d3e282" },
  { name: "cycle 2, unsorted surfaces with a duplicate", text: C2.replace(/^surfaces: .*$/m, "surfaces: [mobile, android-tv, mobile]"), literal: "sha256:a540be7169b4dc57600347c4c67b507a6b911b76b36d0c7773929d3d73e0ffcb" },
  { name: "cycle 1 with a lifecycle record marker", text: marked.buf.toString("utf-8"), literal: "sha256:f159f53582bbdc9247af3d1540c1e2fc026395b7698c5c8a82a80c87e2d3e282" },
];

for (const c of CASES) {
  const buf = Buffer.from(c.text, "utf-8");
  const code = approvalFingerprint(buf);
  const indep = independentFingerprint(buf);
  check(`L-${c.name}: the approval code gives the 0.9.5 literal`, code === c.literal, String(code));
  check(`L-${c.name}: the independent re-implementation gives the 0.9.5 literal`, indep === c.literal, indep);
}

// A bound identity field written quoted is not a valid bug plan: no fingerprint, never a different one.
for (const f of ["bug_key", "platform"]) {
  const q = C1.replace(new RegExp(`^${f}: (.*)$`, "m"), `${f}: "$1"`);
  check(`L-quoted bound field ${f} has no approval fingerprint`, approvalFingerprint(Buffer.from(q)) === null);
}
// The surfaces set binding is order-free: the same set in another order is the same literal.
check("L-surfaces order and duplicates do not move the fingerprint", approvalFingerprint(Buffer.from(C2.replace(/^surfaces: .*$/m, "surfaces: [android-tv, mobile]"))) === CASES[3].literal);

console.log(failures === 0 ? "\nall approval-literals checks passed" : `\n${failures} approval-literals check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
