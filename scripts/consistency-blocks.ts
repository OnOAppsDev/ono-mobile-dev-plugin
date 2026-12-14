/**
 * consistency-blocks.ts
 *
 * A document consistency assessment (0.9.6, DEV-16 B3a; docs/feature-approval-contract.md § Document
 * consistency) is written into a downstream document's body:
 *
 *   <blank line>                                   (optional — the one directly before the marker)
 *   <!-- ono:consistency <upstream-kind> sha256:<64 hex> -->
 *   <blank line>                                   (optional)
 *   **Consistency assessment (revised|unchanged):** <rationale>
 *   <continuation lines of the rationale, up to the next blank line>
 *
 * It is substantive content: the document's approval fingerprint covers it like every other byte. The
 * one place it is set aside is the regenerate-first comparison (SHARED-013 `source_fingerprint`): a
 * document generated from an upstream body whose ONLY change since is one or more added assessment
 * blocks was generated from the same text — recording an "unchanged" assessment must not demand a
 * regeneration. Any other byte still counts. Pure; no I/O.
 */

const MARKER_LINE = /^<!--\s*ono:consistency\b[^>]*-->\s*$/;
const LABEL_LINE = /^\*\*Consistency assessment \((revised|unchanged)\):\*\*/;
const blank = (l: string) => l.replace(/\r$/, "").trim() === "";
const MAX_BLOCKS = 6;

/** The [from, to) line ranges of the assessment blocks in `lines`. */
function blocks(lines: string[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; i++) {
    if (!MARKER_LINE.test(lines[i].replace(/\r$/, ""))) continue;
    let j = i + 1;
    if (j < lines.length && blank(lines[j])) j++;
    if (j >= lines.length || !LABEL_LINE.test(lines[j].replace(/\r$/, ""))) continue;
    j++;
    while (j < lines.length && !blank(lines[j])) j++;
    const from = i > 0 && blank(lines[i - 1]) ? i - 1 : i;
    out.push([from, j]);
    i = j - 1;
  }
  return out;
}

/**
 * Every version of `buf` with a non-empty subset of its assessment blocks removed — the bytes the
 * document had before those assessments were added (at most 2^6 − 1 candidates; beyond six blocks only
 * "all removed" is tried). Empty when the document carries none.
 */
export function withoutAssessmentBlocks(buf: Buffer): Buffer[] {
  const text = buf.toString("utf-8");
  const lines = text.split("\n");
  const found = blocks(lines);
  if (found.length === 0) return [];
  const subsets: number[][] = [];
  if (found.length > MAX_BLOCKS) subsets.push(found.map((_, k) => k));
  else for (let mask = 1; mask < 1 << found.length; mask++) subsets.push(found.map((_, k) => k).filter((k) => mask & (1 << k)));
  return subsets.map((ks) => {
    const drop = new Set<number>();
    for (const k of ks) for (let x = found[k][0]; x < found[k][1]; x++) drop.add(x);
    return Buffer.from(lines.filter((_, x) => !drop.has(x)).join("\n"), "utf-8");
  });
}
