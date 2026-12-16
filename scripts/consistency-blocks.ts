/**
 * consistency-blocks.ts
 *
 * A document consistency assessment (0.9.6, DEV-16 B3a; docs/feature-approval-contract.md § Document
 * consistency) is written into a downstream document's body. It is substantive content: the document's
 * approval fingerprint covers it like every other byte, and the approval contract accepts a multi-line
 * rationale (feature-approval.ts consistencyMarkers).
 *
 * The one place an assessment is set aside is the regenerate-first comparison (SHARED-013
 * `source_fingerprint`): a Task Breakdown generated from a Design whose ONLY change since is one added
 * assessment of the Design's current upstream was generated from the same text — recording that
 * assessment must not demand a regeneration. B3a corrective amendment (2026-12-15): that exception
 * applies to exactly one block of this exact grammar, and to nothing else:
 *
 *   <blank line>                                                  (optional — removed with the block)
 *   <!-- ono:consistency <expected kind> <expected fingerprint> sha256:<D> -->   (canonical spacing, nothing else on the line)
 *   <blank line>                                                  (optional, at most one)
 *   **Consistency assessment (revised|unchanged):** <rationale of at least three words>   (ONE line)
 *   <blank line, or end of file>
 *
 * Malformed, stale (another fingerprint), mismatched (another kind), duplicate or ambiguous markers, a
 * multi-line rationale, or any other content near a marker do not qualify: the comparison then sees the
 * document as changed, and regenerate-first applies. Structural validity is not semantic correctness —
 * the single rationale line is free text; it is inside the Design's approval and shown in full in its
 * approval question when the assessment was required. Pure; no I/O.
 */

const MARKER_LINE = /^<!-- ono:consistency (feature-analysis|dd) (sha256:[0-9a-f]{64}) sha256:[0-9a-f]{64} -->$/;
const LABEL_LINE = /^\*\*Consistency assessment \((?:revised|unchanged)\):\*\* (.*)$/;
const ANY_MARKER = /ono:consistency/;
const strip = (l: string) => l.replace(/\r$/, "");
const blank = (l: string) => strip(l).trim() === "";

export interface ExpectedUpstream {
  kind: string;
  fingerprint: string;
}

/** The [from, to) line range of an exact qualifying block whose marker is at line `i`, or null. */
function exactBlock(lines: string[], i: number, expected: ExpectedUpstream): [number, number] | null {
  const mk = MARKER_LINE.exec(strip(lines[i]));
  if (!mk || mk[1] !== expected.kind || mk[2] !== expected.fingerprint) return null;
  let j = i + 1;
  if (j < lines.length && blank(lines[j])) j++;
  if (j >= lines.length) return null;
  const lab = LABEL_LINE.exec(strip(lines[j]));
  if (!lab || lab[1].trim().split(/\s+/).filter(Boolean).length < 3 || ANY_MARKER.test(lab[1])) return null;
  j++;
  if (j < lines.length && !blank(lines[j])) return null; // a second rationale line, or content right after it
  const from = i > 0 && blank(lines[i - 1]) ? i - 1 : i;
  return [from, j];
}

/**
 * `buf` without its one qualifying assessment block for `expected` (the Design's current upstream), or
 * null when there is none — or more than one candidate (duplicate / ambiguous: never guessed).
 */
export function withoutAssessmentBlock(buf: Buffer, expected: ExpectedUpstream | null): Buffer | null {
  if (expected === null) return null;
  const lines = buf.toString("utf-8").split("\n");
  const candidates: Array<[number, number]> = [];
  let markersForExpected = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!ANY_MARKER.test(lines[i])) continue;
    if (lines[i].includes(expected.fingerprint)) markersForExpected++;
    const b = exactBlock(lines, i, expected);
    if (b) candidates.push(b);
  }
  if (candidates.length !== 1 || markersForExpected !== 1) return null;
  const [from, to] = candidates[0];
  return Buffer.from([...lines.slice(0, from), ...lines.slice(to)].join("\n"), "utf-8");
}
