/**
 * plan-sections.ts
 *
 * The one Bug Work Plan heading grammar (0.9.6, DEV-47.2). The validator (bug-work-plan.ts) and every
 * reader of a plan section — the code-edit scope (edit-approval.ts), the implementation and review
 * context (bug-implementation.ts), `/analyze-bug`'s plan check and cycle append (analyze-bug.ts) and the
 * task rows (task-resume.ts) — find sections through these functions, so a heading the validator
 * accepts is the heading every reader finds, and a heading it rejects is found by none.
 * (Headings only: HTML comments are compared separately by the code-edit scope — edit-approval.ts
 * commentDisagreement — and a disagreement there is PLAN_UNREADABLE.)
 *
 *   heading line    `#{1,6}`, then whitespace, then the text; trailing whitespace and a closing run of
 *                   `#` are not part of the text (`## Fix Design `, `## Fix Design ##` and
 *                   `##  Fix Design` are all "Fix Design"). Matching is exact and case-sensitive.
 *   code fences     a line opening or closing a ``` or ~~~ fence toggles fencing; no heading is read
 *                   inside a fence.
 *   section         from the line after its `##` heading up to the next heading of level 1 or 2, or the
 *                   end of the body.
 *   cycle block     a `### Cycle <n>` heading inside the one `## Fix Cycles` section, up to the next
 *                   level-3 heading in that section or the section's end.
 *   uniqueness      a section (or cycle block) that is missing, or appears more than once, is not
 *                   readable: null — never the first or the last occurrence, never an empty section.
 *
 * Callers pass the text they read (the readers pass the plan's LF form, DEV-47). Pure; no I/O.
 */

export interface PlanHeading {
  level: number;
  text: string;
  line: number;
}

/** The plan's headings: code fences are skipped, nothing else. */
export function planHeadings(lines: string[]): PlanHeading[] {
  const out: PlanHeading[] = [];
  let fence = false;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) return;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) out.push({ level: m[1].length, text: m[2], line: i });
  });
  return out;
}

/**
 * Where a `## <name>` section lies in `body`, as character offsets: `start` is the line break before
 * its heading (0 when the heading is the first line), `from` the first character after the heading
 * line, `end` the line break before the next level-1/2 heading (or the end of the body). Null when the
 * section is missing or appears more than once.
 */
export function planSectionSpan(body: string, name: string): { start: number; from: number; end: number } | null {
  const lines = body.split("\n");
  const heads = planHeadings(lines);
  const hits = heads.filter((h) => h.level === 2 && h.text === name);
  if (hits.length !== 1) return null;
  const h = hits[0];
  const next = heads.find((x) => x.line > h.line && x.level <= 2);
  const lineStart: number[] = [];
  let at = 0;
  for (const l of lines) {
    lineStart.push(at);
    at += l.length + 1;
  }
  const from = h.line + 1 < lines.length ? lineStart[h.line + 1] : body.length;
  const end = next ? Math.max(lineStart[next.line] - 1, from) : body.length;
  return { start: Math.max(lineStart[h.line] - 1, 0), from, end };
}

/** The text of the `## <name>` section, or null when it is missing or appears more than once. */
export function planSection(body: string, name: string): string | null {
  const s = planSectionSpan(body, name);
  return s === null ? null : body.slice(s.from, s.end);
}

/**
 * The `### Cycle <n>` block of the one `## Fix Cycles` section, its heading line included — or null
 * when Fix Cycles or that cycle is missing or appears more than once.
 */
export function planCycleBlock(body: string, n: number): string | null {
  const lines = body.split("\n");
  const heads = planHeadings(lines);
  const fcs = heads.filter((h) => h.level === 2 && h.text === "Fix Cycles");
  if (fcs.length !== 1) return null;
  const fc = fcs[0];
  const end = heads.find((x) => x.line > fc.line && x.level <= 2)?.line ?? lines.length;
  const subs = heads.filter((h) => h.line > fc.line && h.line < end && h.level === 3);
  const hits = subs.filter((h) => h.text === `Cycle ${n}`);
  if (hits.length !== 1) return null;
  const i = subs.indexOf(hits[0]);
  return lines.slice(hits[0].line, subs[i + 1]?.line ?? end).join("\n");
}
