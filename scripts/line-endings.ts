/**
 * line-endings.ts
 *
 * The one line-ending equivalence the plugin recognises (0.9.6: the Feature approval amendment and
 * DEV-46). A repository file can reach a checkout with LF or with CRLF line endings — Git's
 * core.autocrlf converts every line of a text file on checkout and back on commit — and the plugin
 * must not read that conversion as a change. Nothing else is equivalent: a lone CR, trailing spaces,
 * tabs, blank lines, a missing final line ending and the Unicode form all still count.
 *
 *   canonicalLineEndings    every CRLF pair as LF — the content fingerprint form (Feature approval)
 *   lineEndingForms         the current bytes, and the same text written all-LF and all-CRLF
 *   lineEndingForm          one of those two converted forms, by name (DEV-47: the task-resume basis)
 *   matchesSomeLineEndingForm
 *                           historical compatibility: a recorded fingerprint, computed when the file
 *                           had other line endings, still matches the same text now
 *   isRenderedForm          integrity of an artifact the plugin re-renders: exactly its rendering, in
 *                           LF or in CRLF — never a mix, never anything else
 *
 * The rule never changes how a fingerprint is generated, never rewrites a record, and is used only
 * where a recorded value is compared with content read now. Raw-byte comparisons (compare-before-
 * write, atomic replacement, rollback) never use it. Pure; no I/O.
 */

/** Every CRLF pair as LF. latin1 maps each byte to one code unit and back, so this edits bytes, never characters. */
export function canonicalLineEndings(b: Buffer): Buffer {
  return b.indexOf("\r\n") === -1 ? b : Buffer.from(b.toString("latin1").replace(/\r\n/g, "\n"), "latin1");
}

/** `lf` (no CRLF pair in it) with every LF written as CRLF. */
function crlfOf(lf: Buffer): Buffer {
  return Buffer.from(lf.toString("latin1").replace(/\n/g, "\r\n"), "latin1");
}

/**
 * `b`, and the same text written entirely with LF and entirely with CRLF line endings — at most
 * three candidates, each of which reads, CRLF as LF, exactly as `b` does (a candidate that would not,
 * e.g. from a lone CR before a CRLF, is dropped). Never any other representation.
 */
export function lineEndingForms(b: Buffer): Buffer[] {
  const canon = canonicalLineEndings(b);
  const out: Buffer[] = [b];
  for (const c of [canon, crlfOf(canon)]) {
    if (canonicalLineEndings(c).equals(canon) && !out.some((x) => x.equals(c))) out.push(c);
  }
  return out;
}

/**
 * One of `b`'s two converted forms (DEV-47): the same text written all-LF, or all-CRLF — null when that
 * form would not read, CRLF as LF, exactly as `b` does. A form of lineEndingForms, named.
 */
export function lineEndingForm(b: Buffer, eol: "lf" | "crlf"): Buffer | null {
  const canon = canonicalLineEndings(b);
  if (eol === "lf") return canon;
  const c = crlfOf(canon);
  return canonicalLineEndings(c).equals(canon) ? c : null;
}

/**
 * Historical compatibility (DEV-46): `recorded` — a fingerprint computed from this file when it was
 * written, possibly with other line endings — is `fingerprint(form)` for one of `b`'s line-ending
 * forms. A recorded value that is not a string never matches; a changed text never matches, because
 * every candidate is the current text.
 */
export function matchesSomeLineEndingForm(recorded: unknown, b: Buffer, fingerprint: (form: Buffer) => string | null): boolean {
  if (typeof recorded !== "string" || recorded === "") return false;
  return lineEndingForms(b).some((form) => fingerprint(form) === recorded);
}

/**
 * Integrity of a re-rendered artifact (DEV-46): the file is exactly `rendered` (written with LF), or
 * exactly `rendered` with every line ending CRLF — the two forms Git's line-ending conversion
 * produces. A mix of both, or any other byte, is not the rendering.
 */
export function isRenderedForm(text: string, rendered: string): boolean {
  return text === rendered || (!rendered.includes("\r") && text === rendered.replace(/\n/g, "\r\n"));
}
