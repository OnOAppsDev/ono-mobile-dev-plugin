/**
 * execution-blocks.ts — 0.9.10 (Feature Execution and Validation Optimization, D1/D2).
 *
 * A feature's Task Breakdown may group its tasks into Execution Blocks, in one optional section after
 * the task table:
 *
 *   ## Execution Blocks
 *   | block | tasks | rationale | verification scenario | risk |
 *   |---|---|---|---|---|
 *   | B1 | T21, T22, T24, T27 | ad UI: shared PlayerUI.js, one flow | start title → ad break → skip → resume | normal |
 *   | B2 | T23, T25 | playback transition into the programme | ads → programme handover | high |
 *
 * A block is implemented in one /implement-task run (the instructions are loaded once), its tasks one at a
 * time in dependency order, each with its own task record and its row's acceptance criteria. In a
 * `normal` or `trivial` block, a criterion only a person can verify is deferred to the block's one
 * consolidated verification (bug-verification.ts, work id `feature:<f>#B<n>`); in a `high` block nothing
 * is deferred — its functional criteria are checked inside the task, early. Tasks in no block run singly,
 * exactly as before 0.9.10.
 *
 * The section is part of the Task Breakdown's body, so the existing planning approval covers it: no new
 * approval, no new state. Task rows are never touched, so their fingerprints — and completed tasks — are
 * unchanged. This module is the only reader of the section; it is pure (no I/O).
 *
 *   parseExecutionBlocks   the blocks as written, with every problem found
 *   blockProblems          what planning approval refuses (EXECUTION_BLOCKS_INVALID)
 *   breakdownWarnings      review signals that never refuse (BREAKDOWN_LARGE_UNGROUPED)
 *   blockOf / blockOrder   the block a task belongs to; a block's tasks in dependency order
 *   withoutBlocksSection   the breakdown with the section removed — the text whose table rows are tasks
 */

import { planHeadings } from "./plan-sections.ts";

export const BLOCKS_HEADING = "Execution Blocks";
export const RISKS = ["high", "normal", "trivial"] as const;
export type Risk = (typeof RISKS)[number];
export const BLOCK_ID = /^B[1-9][0-9]*$/;
/** More tasks than this in no block is a review signal at planning (owner decision 3: advisory, above 15). */
export const LARGE_UNGROUPED = 15;
export const DEFERRED_TO_BLOCK_VERIFICATION = "deferred_to_block_verification";

export interface ExecutionBlock {
  id: string;
  tasks: string[];
  rationale: string;
  scenario: string;
  risk: Risk | null;
  /** The raw row, for the verification's binding. */
  raw: string;
}

export interface ParsedBlocks {
  /** False when the breakdown has no Execution Blocks section — the pre-0.9.10 shape. */
  present: boolean;
  blocks: ExecutionBlock[];
  problems: string[];
}

const REQUIRED = ["block", "tasks", "rationale", "verification scenario", "risk"];
const EMPTY = /^(|[-\u2013\u2014]|none|n\/a|tbd)$/i;

function cells(line: string): string[] {
  let l = line.trim();
  if (l.startsWith("|")) l = l.slice(1);
  if (l.endsWith("|")) l = l.slice(0, -1);
  return l.split("|").map((c) => c.trim().replace(/\s+/g, " "));
}

/** Every `## Execution Blocks` section's line span (start inclusive, end exclusive), code fences skipped. */
function spans(lines: string[]): Array<[number, number]> {
  const heads = planHeadings(lines);
  return heads
    .filter((h) => h.level === 2 && h.text === BLOCKS_HEADING)
    .map((h) => [h.line, heads.find((x) => x.line > h.line && x.level <= 2)?.line ?? lines.length] as [number, number]);
}

/** The breakdown without its Execution Blocks section(s): block rows are never read as task rows. */
export function withoutBlocksSection(markdown: string): string {
  const lines = markdown.split("\n");
  // Review 0.9.10 (P3): headings inside HTML comments are not headings — the same blanking the parser applies.
  const sp = spans(markdown.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " ")).split("\n"));
  if (sp.length === 0) return markdown;
  return lines.filter((_, i) => !sp.some(([a, b]) => i >= a && i < b)).join("\n");
}

/**
 * The task ids a `tasks` cell names: ids or ascending same-prefix ranges (`T21–T24`), separated by commas,
 * semicolons or spaces. Anything else is a problem. Kept local (not task-state's readDependsOn) so this
 * module stays import-free of the store; the grammar is the same.
 */
export function readTaskList(cell: string): { ids: string[]; problems: string[] } {
  const ids: string[] = [];
  const problems: string[] = [];
  const cleaned = cell.replace(/`/g, "").replace(/\s*([\u2013\u2014])\s*/g, "$1").replace(/([A-Za-z0-9])\s+-\s+([A-Za-z])/g, "$1-$2").trim();
  for (const part of cleaned.split(/[,;\s]+/).filter(Boolean)) {
    if (/^(and|&)$/i.test(part)) continue;
    if (/^[A-Za-z]+[0-9]+$/.test(part)) { if (!ids.includes(part)) ids.push(part); continue; }
    const m = /^([A-Za-z]+)([0-9]+)[-\u2013\u2014]([A-Za-z]+)([0-9]+)$/.exec(part);
    if (m === null || m[1] !== m[3] || Number(m[2]) > Number(m[4]) || Number(m[4]) - Number(m[2]) >= 500) { problems.push(`"${part}" is not a task id or an ascending range of task ids`); continue; }
    const width = m[2].startsWith("0") && m[2].length === m[4].length ? m[2].length : 0;
    for (let n = Number(m[2]); n <= Number(m[4]); n++) { const id = `${m[1]}${String(n).padStart(width, "0")}`; if (!ids.includes(id)) ids.push(id); }
  }
  return { ids, problems };
}

/** The Execution Blocks section, read completely: every block as written and every problem in it. */
export function parseExecutionBlocks(markdownIn: string): ParsedBlocks {
  const markdown = markdownIn.replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " "));
  const lines = markdown.split("\n");
  const sp = spans(lines);
  if (sp.length === 0) return { present: false, blocks: [], problems: [] };
  const problems: string[] = [];
  if (sp.length > 1) problems.push(`the breakdown has ${sp.length} "## ${BLOCKS_HEADING}" sections — one at most`);
  const blocks: ExecutionBlock[] = [];
  let columns: string[] | null = null;
  for (const [a, b] of sp) {
    for (let i = a + 1; i < b; i++) {
      const line = lines[i];
      if (!line.trim().startsWith("|")) continue;
      const c = cells(line);
      if (c.every((x) => /^:?-{3,}:?$/.test(x))) continue;
      if ((c[0] ?? "").toLowerCase() === "block") {
        columns = c.map((x) => x.toLowerCase());
        const missing = REQUIRED.filter((r) => !columns!.includes(r));
        if (missing.length) problems.push(`the Execution Blocks table has no ${missing.map((m) => `"${m}"`).join(", ")} column`);
        continue;
      }
      if (columns === null) { problems.push(`an Execution Blocks row comes before the table's header (| block | tasks | rationale | verification scenario | risk |)`); continue; }
      const get = (name: string) => c[columns!.indexOf(name)] ?? "";
      const id = get("block");
      const list = readTaskList(get("tasks"));
      const riskRaw = get("risk").toLowerCase();
      const risk = (RISKS as readonly string[]).includes(riskRaw) ? (riskRaw as Risk) : null;
      blocks.push({ id, tasks: list.ids, rationale: get("rationale"), scenario: get("verification scenario"), risk, raw: line.trim() });
      for (const p of list.problems) problems.push(`${id || "a block"}: ${p}`);
    }
  }
  if (blocks.length === 0) problems.push(`the "## ${BLOCKS_HEADING}" section declares no block — remove it, or add | block | tasks | rationale | verification scenario | risk | rows`);
  return { present: true, blocks, problems };
}

/** One task row, as much of it as block validation needs. */
export interface TaskRowLite {
  id: string;
  dependsOn: string[];
}

/**
 * What planning approval refuses (EXECUTION_BLOCKS_INVALID): the section's own problems, block ids that
 * aren't B<n> or repeat, a task with no row or in two blocks, an empty block, a missing rationale or
 * verification scenario, an unknown risk, and a cycle between blocks — a block that waits on another
 * block (through any task, single or grouped) which waits on it, which could never be verified.
 * Empty when the section is absent or sound.
 */
export function blockProblems(parsed: ParsedBlocks, rows: Record<string, TaskRowLite>): string[] {
  if (!parsed.present) return [];
  const out = [...parsed.problems];
  const seen = new Map<string, string>();
  const ids = new Set<string>();
  for (const b of parsed.blocks) {
    if (!BLOCK_ID.test(b.id)) out.push(`"${b.id}" is not a block id — blocks are B1, B2, …`);
    else if (ids.has(b.id)) out.push(`${b.id} appears more than once`);
    ids.add(b.id);
    if (b.tasks.length === 0) out.push(`${b.id} names no task`);
    for (const t of b.tasks) {
      if (rows[t] === undefined) out.push(`${b.id} names ${t}, which has no row in the breakdown`);
      const other = seen.get(t);
      if (other !== undefined && other !== b.id) out.push(`${t} is in both ${other} and ${b.id} — a task belongs to one block at most`);
      seen.set(t, b.id);
    }
    if (EMPTY.test(b.rationale.trim())) out.push(`${b.id} states no rationale (why its tasks belong together)`);
    if (EMPTY.test(b.scenario.trim())) out.push(`${b.id} states no verification scenario`);
    if (b.risk === null) out.push(`${b.id}: risk must be one of ${RISKS.join(", ")}`);
  }
  // A cycle between units — a block, or a task in no block — through the declared dependencies.
  const unit = (t: string) => seen.get(t) ?? t;
  const edges = new Map<string, Set<string>>();
  for (const r of Object.values(rows)) {
    for (const d of r.dependsOn) {
      if (rows[d] === undefined) continue;
      const a = unit(r.id), b = unit(d);
      if (a === b) continue;
      if (!edges.has(a)) edges.set(a, new Set());
      edges.get(a)!.add(b);
    }
  }
  const state = new Map<string, "visiting" | "done">();
  const cycles = new Set<string>();
  const visit = (u: string, path: string[]) => {
    const m = state.get(u);
    if (m === "done") return;
    if (m === "visiting") { const at = path.indexOf(u); const c = [...path.slice(at), u]; if (c.some((x) => BLOCK_ID.test(x))) cycles.add(c.join(" → ")); return; }
    state.set(u, "visiting");
    for (const v of edges.get(u) ?? []) visit(v, [...path, u]);
    state.set(u, "done");
  };
  for (const u of edges.keys()) visit(u, []);
  for (const c of cycles) out.push(`blocks wait on each other: ${c} — no block in the cycle could ever be verified`);
  return out;
}

/** Review signals for the planning presentation. Never a refusal (owner decision 3). */
export function breakdownWarnings(parsed: ParsedBlocks, taskIds: string[]): Array<{ code: string; message: string }> {
  const grouped = new Set(parsed.blocks.flatMap((b) => b.tasks));
  const single = taskIds.filter((t) => !grouped.has(t));
  if (taskIds.length > LARGE_UNGROUPED && single.length > LARGE_UNGROUPED) {
    return [{
      code: "BREAKDOWN_LARGE_UNGROUPED",
      message: `${taskIds.length} tasks, ${single.length} of them in no Execution Block — each single task gets its own run and its own verification. Consider grouping tasks that share files, a user flow and a verification scenario into blocks (## ${BLOCKS_HEADING}), keeping high-risk rows in small blocks of their own. A review signal, not a limit`,
    }];
  }
  return [];
}

/** The block a task belongs to, or null (a single task). */
export function blockOf(parsed: ParsedBlocks, task: string): ExecutionBlock | null {
  return parsed.blocks.find((b) => b.tasks.includes(task)) ?? null;
}

/** The block named `id`, or null. */
export function findBlock(parsed: ParsedBlocks, id: string): ExecutionBlock | null {
  return parsed.blocks.find((b) => b.id === id) ?? null;
}

/** A block's tasks in dependency order (dependencies inside the block first; otherwise as listed). */
export function blockOrder(block: ExecutionBlock, rows: Record<string, TaskRowLite>): string[] {
  const inBlock = new Set(block.tasks);
  const out: string[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (t: string) => {
    if (state.get(t) !== undefined) return;
    state.set(t, "visiting");
    for (const d of rows[t]?.dependsOn ?? []) if (inBlock.has(d)) visit(d);
    state.set(t, "done");
    out.push(t);
  };
  for (const t of block.tasks) visit(t);
  return out;
}

/* --------------------------------------------------------------------- CLI */

/**
 * `node --no-warnings scripts/execution-blocks.ts order --breakdown <Task Breakdown> --block B<n>` — read-only:
 * the block's tasks in dependency order, its risk, and whether it defers criteria to its verification.
 * Always exits 0 and prints one JSON object.
 */
async function cli(argv: string[]): Promise<void> {
  const { readFileSync, existsSync } = await import("fs");
  const { taskRowsText } = await import("./task-resume.ts");
  const { parseBreakdown } = await import("./task-state.ts");
  const flag = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const print = (o: unknown) => process.stdout.write(JSON.stringify(o) + "\n");
  const [cmd] = argv;
  const path = flag("--breakdown");
  if (cmd !== "order" || !path) return print({ ok: false, outcome: "USAGE", reason: "usage: execution-blocks.ts order --breakdown <Task Breakdown> --block B<n>" });
  if (!existsSync(path)) return print({ ok: false, outcome: "BREAKDOWN_MISSING", reason: `${path} does not exist` });
  const text = readFileSync(path, "utf-8");
  const parsed = parseExecutionBlocks(text);
  const b = findBlock(parsed, flag("--block") ?? "");
  if (b === null) return print({ ok: false, outcome: "BLOCK_UNKNOWN", reason: `the Task Breakdown declares no Execution Block ${flag("--block") ?? ""}`, blocks: parsed.blocks.map((x) => x.id) });
  const rows = parseBreakdown(taskRowsText(text));
  print({ ok: true, block: b.id, risk: b.risk, defers: b.risk === "normal" || b.risk === "trivial", order: blockOrder(b, rows), scenario: b.scenario, rationale: b.rationale });
}
const self = typeof process !== "undefined" && process.argv[1] !== undefined && /execution-blocks\.ts$/.test(process.argv[1]);
if (self) void cli(process.argv.slice(2));
