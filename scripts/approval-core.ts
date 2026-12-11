/**
 * approval-core.ts
 *
 * The pure pieces every content-bound approval shares (0.9.6, DEV-16 B1). They were written for the
 * Bug Work Plan approval (0.9.5, work-approval.ts) and moved here unchanged, so the feature approval
 * (feature-approval.ts) can use them without importing any bug module. The one addition is
 * rewriteFrontmatterValues' optional `insertAfter`; without it — as every bug caller calls it — its
 * behaviour is 0.9.5's. work-approval.ts re-exports them; every bug caller and the bug fingerprint
 * are untouched (approval-literals.test.ts pins the bug fingerprint as literals).
 *
 *   fingerprintPayload        sha256 over the canonical JSON of an approval payload
 *   plainIdentityProblem      why an approver is not an explicit, plain human identity
 *   rewriteFrontmatterValues  set frontmatter values in place, byte-faithfully
 *
 * No I/O. Never writes a file.
 */

import { createHash } from "crypto";
import { splitDocument, splitValueAndComment } from "./migrate-planning-doc.ts";
import { canonical } from "./qa-release-gate.ts";

export const sha = (b: string | Buffer): string => `sha256:${createHash("sha256").update(b).digest("hex")}`;

/** An approval fingerprint: `sha256:` and 64 lowercase hex digits. */
export const FP_HEX = /^sha256:([0-9a-f]{64})$/;

/** sha256 over the canonical JSON (keys sorted recursively, no whitespace) of the payload. */
export function fingerprintPayload(payload: Record<string, unknown>): string {
  return sha(canonical(payload));
}

/**
 * A plain identity that survives a YAML scalar unchanged: a letter or digit first, then
 * letters, digits, spaces, `. _ @ + -`, at most 100 characters. No `#` (a comment), no
 * `:`, no line break, and not a placeholder.
 */
const APPROVER = /^[A-Za-z0-9][A-Za-z0-9 ._@+-]{0,99}$/;
const PLACEHOLDERS = new Set(["null", "none", "n/a", "na", "tbd", "todo", "true", "false", "yes", "no"]);

/** Why `by` is not an explicit, plain human identity — or null when it is. Shared by every approval. */
export function plainIdentityProblem(by: string | undefined): { code: string; message: string } | null {
  if (by === undefined || by.trim() === "") return { code: "APPROVER_REQUIRED", message: "approval needs an explicit human identity (--by <identity>); the approver is never inferred" };
  if (by !== by.trim() || !APPROVER.test(by) || PLACEHOLDERS.has(by.toLowerCase())) {
    return { code: "APPROVER_INVALID", message: `approver ${JSON.stringify(by)} is not a plain identity (letters, digits, spaces, . _ @ + -; at most 100 characters)` };
  }
  return null;
}

/** Rebuild a document from its split parts the way the migration framework writes one. */
function assemble(split: { leading: Buffer; open: string; inner: string[]; close: string; body: Buffer; eol: string }, inner: string[]): Buffer {
  return Buffer.concat([split.leading, Buffer.from([split.open, ...inner, split.close].join(split.eol) + split.eol, "utf-8"), split.body]);
}

/**
 * Set frontmatter values in place, byte-faithfully: each key must appear exactly once, each
 * line keeps its comment, and the body and the text above the frontmatter are asserted
 * byte-identical. Pure — the caller writes the result. Shared by every approval writer.
 *
 * 0.9.6 (DEV-16 B1): `opts.insertAfter` — keys absent from the frontmatter are inserted, in the
 * order given, directly after the line of that key (which must itself appear exactly once), in the
 * document's own line ending. Without it (every bug caller), behaviour is exactly 0.9.5's: a
 * missing key is refused.
 */
export function rewriteFrontmatterValues(buf: Buffer, values: Record<string, string>, opts: { insertAfter?: string } = {}): { ok: true; buf: Buffer } | { ok: false; code: string; message: string } {
  const split = splitDocument(buf);
  if ("error" in split) return { ok: false, code: "FRONTMATTER_UNREWRITABLE", message: split.error };
  if (!assemble(split, split.inner).equals(buf)) {
    return { ok: false, code: "FRONTMATTER_UNREWRITABLE", message: "the frontmatter block cannot be rewritten byte-faithfully (mixed line endings?)" };
  }
  const seen: Record<string, number> = {};
  let inner = split.inner.map((raw) => {
    const m = /^([A-Za-z_][A-Za-z0-9_]*):(.*)$/.exec(raw);
    if (!m || !(m[1] in values)) return raw;
    seen[m[1]] = (seen[m[1]] ?? 0) + 1;
    const { comment } = splitValueAndComment(m[2]);
    return `${m[1]}: ${values[m[1]]}${comment ? ` ${comment}` : ""}`;
  });
  if (opts.insertAfter !== undefined) {
    const missing = Object.keys(values).filter((f) => seen[f] === undefined);
    if (missing.length) {
      const anchor = new RegExp(`^${opts.insertAfter}:`);
      const at = inner.map((l, i) => (anchor.test(l) ? i : -1)).filter((i) => i >= 0);
      if (at.length !== 1) return { ok: false, code: "FRONTMATTER_UNREWRITABLE", message: `cannot insert ${missing.join(", ")}: ${opts.insertAfter} must appear exactly once in the frontmatter` };
      inner = [...inner.slice(0, at[0] + 1), ...missing.map((f) => `${f}: ${values[f]}`), ...inner.slice(at[0] + 1)];
      for (const f of missing) seen[f] = 1;
    }
  }
  const wrong = Object.keys(values).filter((f) => seen[f] !== 1);
  if (wrong.length) return { ok: false, code: "FRONTMATTER_UNREWRITABLE", message: `each field must appear exactly once in the frontmatter: ${wrong.join(", ")}` };
  const out = assemble(split, inner);
  const outSplit = splitDocument(out);
  if ("error" in outSplit || !outSplit.body.equals(split.body) || !outSplit.leading.equals(split.leading)) {
    return { ok: false, code: "BODY_CHANGED", message: "body-preservation assertion failed" };
  }
  return { ok: true, buf: out };
}
