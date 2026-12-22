/**
 * edit-approval.ts
 *
 * One code-edit approval per Bug Fix Cycle (Bug Flow UX P0.3). The require-approval-before-code
 * hook asks before every code-file Write/Edit/MultiEdit; for bug work whose current fix cycle a
 * developer approved once, this helper is what lets an in-scope edit through without asking
 * again. It decides deterministically, from files only — never from prose, a clock or session
 * memory:
 *
 *   scope    read-only. The cycle's approvable scope, derived from the approved Bug Work Plan:
 *            the current cycle's `files touched`, the Fix Design's affected files (and, in cycle
 *            n ≥ 2, the cycle's changed affected files), and the platform's conventional test
 *            file for each scoped source file. A path a non-goal names is never in scope; the
 *            repository root and directories shallower than three segments are never in scope.
 *   status   read-only. Whether the cycle approval is valid right now (`APPROVED`), and why not.
 *   check    read-only; the hook's question. May this file be edited without asking? `allow`
 *            only when every condition holds; `ask` otherwise, with a reason code.
 *   approve  writes the cycle approval after a developer said yes, as a named approver.
 *   expand   adds one file to the approved scope after a developer approved that expansion. A
 *            path a non-goal names, or a change the caller declares contradicts a non-goal, is
 *            refused and routed back to /analyze-bug.
 *   revoke   ends the approval early.
 *
 * 0.9.5 (DEV-21/22): every verdict also requires the bug's lifecycle (bug-lifecycle.ts) — a closed
 * bug, an unreadable or vanished lifecycle record, or a reactivation waiting for its new cycle never
 * lets an edit through — and approve / expand / revoke run under the bug's lifecycle lock.
 *
 * The record is docs/tasks/bugs/<bug_key>.cycle-approval.json, beside the bug's task-state
 * store and, like it, a store artifact (never reviewed code). It is bound to the bug, its fix
 * cycle, the plan's recorded approval fingerprint, the branch and the scope, and it seals
 * itself with a fingerprint over its own content. It holds no timestamp: it stops being valid
 * on its own — never by a person remembering to revoke it — when the plan's approval goes
 * stale or is replaced, the fix cycle moves, the branch changes, no task of the cycle is in
 * progress (abandoned or not started), or every task of the cycle is complete.
 *
 * Task state stays per task (scripts/task-state.ts is its only writer). This helper only reads
 * it. It grants nothing but skipping the per-edit question for in-scope code files: never a
 * commit, a push, a merge or a write on main/master, which the other hooks and the commands
 * govern unchanged. Feature work never has a cycle approval, so it is never relaxed.
 *
 * Always exits 0 and prints one JSON object.
 *
 *   node --no-warnings scripts/edit-approval.ts check   --file <path> [--cwd <dir>]
 *   node --no-warnings scripts/edit-approval.ts scope   bug:<bug_key> --root <TARGET_ROOT>
 *   node --no-warnings scripts/edit-approval.ts status  bug:<bug_key> --root <TARGET_ROOT>
 *   node --no-warnings scripts/edit-approval.ts approve bug:<bug_key> --root <TARGET_ROOT> --by <approver> [--task <id>]   (--task: a same-cycle correction of a completed cycle, 0.9.5)
 *   node --no-warnings scripts/edit-approval.ts approve bug:<bug_key> --root <TARGET_ROOT> --by <approver> --plan-fingerprint <approval_fingerprint>   (0.9.7: the plan and its cycle as one decision)
 *   node --no-warnings scripts/edit-approval.ts expand  bug:<bug_key> --root <TARGET_ROOT> --file <path> --task <id> --reason <text> --by <approver> [--contradicts-non-goal]
 *   node --no-warnings scripts/edit-approval.ts revoke  bug:<bug_key> --root <TARGET_ROOT>
 */

import { execFileSync } from "child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "fs";
import { basename, dirname, extname, isAbsolute, join, posix, relative, resolve, sep } from "path";
import { createHash, randomBytes } from "crypto";
import { validateBugWorkPlan, bugWorkPlanPath, labelledBlock } from "./bug-work-plan.ts";
import { canonicalLineEndings } from "./line-endings.ts";
import { planCycleBlock, planSection } from "./plan-sections.ts";
import { approveWorkPackage, plainIdentityProblem, verifyApproval } from "./work-approval.ts";
import { bugKeyOf, readTaskState } from "./task-state.ts";
import { filesFromCell, rowCells } from "./task-resume.ts";
import { canonical } from "./qa-release-gate.ts";
import { PLUGIN_NAME } from "./next-command.ts";
import { lifecycleStop } from "./bug-lifecycle.ts";
import { withBugLocks } from "./lifecycle-lock.ts";
import { featureEditVerdict } from "./feature-edit-gate.ts";
import { expectedUnresolved } from "./expected-result.ts";

export const RECORD_SCHEMA = 1;
/** The code files the require-approval-before-code hook asks about — the same list as the hook. */
export const CODE_EXTENSIONS = [
  ".ts", ".tsx", ".js", ".jsx", ".swift", ".kt", ".kts", ".java", ".m", ".mm", ".cpp", ".h",
  // 0.8.0 Tier A: C/C++ sources and headers, ES/TS module variants, Gradle/Groovy build scripts, stylesheets.
  ".c", ".cc", ".cxx", ".hpp", ".hh", ".mjs", ".cjs", ".mts", ".cts", ".gradle", ".groovy", ".css", ".scss", ".sass", ".less",
];
const PROTECTED_BRANCHES = new Set(["main", "master"]);
/** A directory is approvable only this deep; anything shallower is too broad to approve as one scope. */
export const MIN_DIR_SEGMENTS = 3;

export type ScopeEntry = { path: string; kind: "file" | "dir" | "test"; source: string };
export type Expansion = { path: string; task: string; reason: string; approved_by: string };

const sha = (s: string) => `sha256:${createHash("sha256").update(s).digest("hex")}`;
export const recordPath = (key: string) => `docs/tasks/bugs/${key}.cycle-approval.json`;
/**
 * Every spelling the filesystem may resolve to the same file (0.9.3) — the hook's `name_forms`:
 * the name as written; before its first colon (NTFS stream syntax: x.ts::$DATA is x.ts); and each
 * of those without trailing dots and spaces (Windows drops them: x.ts. is x.ts). 0.9.4 (DEV-17): and
 * each of those with the letters case-insensitive APFS folds to ASCII written as ASCII — U+017F ſ as
 * s, U+212A Kelvin sign as k, U+00DF ß and U+1E9E ẞ as ss.
 */
export function nameForms(p: string): string[] {
  const name = p.split(/[\\/]/).pop() ?? p;
  const cut = name.split(":")[0];
  const trim = (s: string) => s.replace(/[. ]+$/, "");
  const forms = [name, cut, trim(name), trim(cut)];
  const fold = (s: string) => s.replace(/\u017F/g, "s").replace(/\u212A/g, "k").replace(/[\u00DF\u1E9E]/g, "ss");
  return [...forms, ...forms.map(fold)];
}
/** ASCII letters only, like the hook's comparison (0.9.4): toLowerCase() would also fold the Kelvin sign, the hook's C-locale glob would not. */
const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
/** A code file when ANY spelling ends with a code extension, without regard to ASCII case — the hook's glob, exactly. */
export const isCode = (p: string) => nameForms(p).some((f) => CODE_EXTENSIONS.some((e) => asciiLower(f).endsWith(e)));

/* ------------------------------------------------------------------- plan */

const backticked = (text: string) => [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1].trim()).filter((t) => !/\s/.test(t) && /[/.]/.test(t));

/** The value of a `- **Label:** …` line within `text`, or "". */
function labelled(text: string, label: string): string {
  const re = new RegExp(`^\\s*-\\s*\\*\\*${label.replace(/[/]/g, "\\/")}:\\*\\*(.*)$`, "m");
  return re.exec(text)?.[1] ?? "";
}
// DEV-47.2: sections are found by the validator's own heading grammar (plan-sections.ts). A section that
// is missing or appears more than once reads as "" here, which deriveScope reports as unreadable.
function section(body: string, heading: string): string {
  return planSection(body, heading) ?? "";
}
function cycleBlock(body: string, n: number): string {
  return planCycleBlock(body, n) ?? "";
}

/** A plan path as a scope path: relative, normalised, never escaping the root. Null when it cannot be one. */
export function scopePath(raw: string): string | null {
  const t = raw.replace(/^\.\//, "");
  if (t === "" || t === "." || isAbsolute(t) || t.split("/").includes("..")) return null;
  return t;
}

/** The conventional test files for a source file, by platform convention. Exact paths only — never a pattern.
 *  Scope paths are repository-relative with "/" on every platform, so these are built with path.posix: the
 *  platform join would give "\\" on Windows and the test file would never match its scope entry. */
export function testsFor(p: string): string[] {
  const { basename, dirname, extname, join } = posix;
  const ext = extname(p);
  const stem = basename(p, ext);
  const dir = dirname(p);
  if ([".kt", ".kts", ".java"].includes(ext)) {
    if (!p.includes("/src/main/") || /Test$/.test(stem)) return [];
    return ["/src/test/", "/src/androidTest/"].map((t) => join(dirname(p.replace("/src/main/", t)), `${stem}Test${ext}`));
  }
  if ([".ts", ".tsx", ".js", ".jsx"].includes(ext)) {
    if (/\.(test|spec)$/.test(stem) || dir.split("/").includes("__tests__")) return [];
    return [join(dir, `${stem}.test${ext}`), join(dir, `${stem}.spec${ext}`), join(dir, "__tests__", `${stem}.test${ext}`)];
  }
  if (ext === ".swift") {
    if (/Tests?$/.test(stem)) return [];
    const [top, ...rest] = p.split("/");
    if (rest.length === 0) return [];
    return [...new Set([join(`${top}Tests`, ...rest.slice(0, -1), `${stem}Tests.swift`), join(`${top}Tests`, `${stem}Tests.swift`)])];
  }
  return [];
}

function loadPlan(root: string, key: string) {
  const rel = bugWorkPlanPath(key) as string;
  const abs = join(root, rel);
  if (!existsSync(abs)) return null;
  const buf = readFileSync(abs);
  const v = validateBugWorkPlan(buf);
  return { rel, abs, buf, v, fm: (v.frontmatter ?? {}) as Record<string, any> };
}

/**
 * 0.9.6 (B-S2-1, independent review): the validator reads the plan with its HTML comments in place; the scope
 * reads it with them removed. Where the two readings name different paths — a task row's files, the Fix
 * Design's non-goals or affected files, or the cycle's changed ones — a comment is hiding or forging scope
 * data, so the scope is unreadable (fail closed) instead of following either reading. A plan whose comments
 * hold only prose (the template's) reads the same both ways.
 */
function commentDisagreement(raw: string, text: string, fixDesign: string, block: string, cycle: number, tasks: string[], v: Record<string, any>): string | null {
  const paths = (t: string | null) => [...new Set(backticked(t ?? "").map((p) => scopePath(p) ?? `?${p}`))].sort().join("\n");
  const files = (fs: string[] | undefined) => [...new Set((fs ?? []).map((p) => scopePath(p) ?? `?${p}`))].sort().join("\n");
  const differs: string[] = [];
  const rawFix = section(raw, "Fix Design");
  if (paths(labelledBlock(rawFix, "Non-goals")) !== paths(labelledBlock(fixDesign, "Non-goals"))) differs.push("the Fix Design's Non-goals");
  if (paths(labelled(rawFix, "Affected files / areas")) !== paths(labelled(fixDesign, "Affected files / areas"))) differs.push("the Fix Design's affected files");
  if (cycle > 1) {
    const rawBlock = cycleBlock(raw, cycle);
    if (paths(labelledBlock(rawBlock, "Changed non-goals")) !== paths(labelledBlock(block, "Changed non-goals"))) differs.push(`Cycle ${cycle}'s Changed non-goals`);
    if (paths(labelled(rawBlock, "Changed affected files / areas")) !== paths(labelled(block, "Changed affected files / areas"))) differs.push(`Cycle ${cycle}'s changed affected files`);
  }
  const validated = v.tasks as Array<{ id: string; cycle: number; files?: string[] }>;
  for (const id of tasks) {
    const want = validated.find((t) => t.id === id && t.cycle === cycle)?.files;
    if (files(want) !== files(filesFromCell(rowCells(text, id, "bug")?.["files touched"]))) differs.push(`${id}'s files touched`);
  }
  return differs.length ? `the plan reads differently with and without its HTML comments (${differs.join("; ")}) — remove the comment that hides or adds scope data` : null;
}

/**
 * The approvable scope of the plan's current fix cycle — deterministic, from the plan alone.
 *
 * DEV-47: the plan is read in its LF form (canonicalLineEndings — CRLF as LF, nothing else), so an
 * otherwise identical plan checked out with CRLF line endings derives exactly the same scope, non-goals
 * included. `unreadable` is set when a section or label the validator requires for this cycle cannot be
 * read here: the scope is then never approvable or allowing (every caller fails closed on it), instead
 * of an empty non-goal list silently letting a path a non-goal names into scope.
 */
export function deriveScope(buf: Buffer, v: Record<string, any>) {
  const raw = canonicalLineEndings(buf).toString("utf-8");
  const text = raw.replace(/<!--[\s\S]*?-->/g, "");
  const cycle = v.frontmatter.fix_cycle as number;
  const tasks = (v.tasks as Array<{ id: string; cycle: number }>).filter((t) => t.cycle === cycle).map((t) => t.id);
  const fixDesign = section(text, "Fix Design");
  const block = cycle > 1 ? cycleBlock(text, cycle) : "";
  const unreadable =
    fixDesign.trim() === "" ? "the plan's Fix Design section cannot be read"
    : labelledBlock(fixDesign, "Non-goals") === null ? "the Fix Design's Non-goals cannot be read"
    : cycle > 1 && block === "" ? `the plan's Cycle ${cycle} section cannot be read`
    : cycle > 1 && labelledBlock(block, "Changed non-goals") === null ? `Cycle ${cycle}'s Changed non-goals cannot be read`
    : commentDisagreement(raw, text, fixDesign, block, cycle, tasks, v);
  // 0.9.5 (DEV-26.1): a non-goal is its whole item — the lead-in and every nested bullet. Before,
  // only the lead-in line was read, so a path named in a nested bullet could stay in scope. Only
  // backticked repository paths exclude anything (`backticked` below); prose never does.
  const nonGoalText = [labelledBlock(fixDesign, "Non-goals") ?? "", block ? labelledBlock(block, "Changed non-goals") ?? "" : ""].join("\n");
  const nonGoalPaths = [...new Set(backticked(nonGoalText).map(scopePath).filter((p): p is string => p !== null))].sort();
  const underNonGoal = (p: string) => nonGoalPaths.some((g) => p === g || (g.endsWith("/") && p.startsWith(g)));

  const sources = new Map<string, { kind: ScopeEntry["kind"]; sources: string[] }>();
  const ignored: Array<{ path: string; source: string; why: string }> = [];
  const add = (raw: string, kind: ScopeEntry["kind"], source: string) => {
    const p = scopePath(raw);
    if (p === null) return void ignored.push({ path: raw, source, why: "not a path inside the repository" });
    const dir = p.endsWith("/");
    if (dir && p.split("/").filter(Boolean).length < MIN_DIR_SEGMENTS) return void ignored.push({ path: raw, source, why: `a directory shallower than ${MIN_DIR_SEGMENTS} segments is too broad to approve` });
    if (underNonGoal(p)) return void ignored.push({ path: raw, source, why: "named by a non-goal" });
    const e = sources.get(p) ?? { kind: dir ? "dir" : kind, sources: [] };
    if (!e.sources.includes(source)) e.sources.push(source);
    sources.set(p, e);
  };
  // The plan was validated as a Bug Work Plan (v): its rows are read as one, never re-typed from this text.
  for (const id of tasks) for (const f of filesFromCell(rowCells(text, id, "bug")?.["files touched"])) add(f, "file", `${id} files touched`);
  for (const f of backticked(labelled(fixDesign, "Affected files / areas"))) add(f, "file", "Fix Design affected files");
  if (block) for (const f of backticked(labelled(block, "Changed affected files / areas"))) add(f, "file", `Cycle ${cycle} changed affected files`);
  for (const [p, e] of [...sources]) {
    if (e.kind !== "file" || !isCode(p)) continue;
    for (const t of testsFor(p)) if (!sources.has(t) && !underNonGoal(t)) sources.set(t, { kind: "test", sources: [`test for ${p}`] });
  }
  const scope: ScopeEntry[] = [...sources].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([path, e]) => ({ path, kind: e.kind, source: e.sources.join("; ") }));
  return { fix_cycle: cycle, tasks, scope, non_goal_paths: nonGoalPaths, non_goals: nonGoalText.trim(), ignored, unreadable };
}

export const inScope = (rel: string, scope: ScopeEntry[], expansions: Expansion[]) =>
  scope.some((e) => (e.kind === "dir" ? rel.startsWith(e.path) : rel === e.path)) || expansions.some((x) => x.path === rel);

/* ------------------------------------------------------------- repository */

function gitOut(dir: string, args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", dir, ...args], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}
const currentBranch = (root: string) => {
  const b = gitOut(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return b === null || b === "" || b === "HEAD" ? null : b;
};

/** A directory's identity (device and inode), or null when it has none to compare — never a guess. */
function dirIdentity(p: string): string | null {
  try {
    const st = statSync(p, { bigint: true });
    return st.isDirectory() && st.ino !== 0n ? `${st.dev}:${st.ino}` : null;
  } catch {
    return null;
  }
}
/** A file as a path relative to `root`, resolving symlinks of whatever part of it exists; null when it is outside. */
function relativeTo(root: string, file: string): string | null {
  let existing = file;
  const tail: string[] = [];
  while (!existsSync(existing)) {
    const up = dirname(existing);
    if (up === existing) return null;
    tail.unshift(basename(existing));
    existing = up;
  }
  const realExisting = realpathSync(existing);
  const real = join(realExisting, ...tail);
  const inside = (base: string): string | null => {
    const rel = relative(base, real);
    return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? null : rel.split(sep).join("/");
  };
  const direct = inside(root);
  if (direct !== null) return direct;
  // 0.9.5 (Windows CI): one directory can be spelled two ways — a Windows 8.3 short name
  // (C:\Users\RUNNER~1) against git's long name, or another letter case on a case-insensitive
  // volume — and realpathSync keeps the spelling it was given. Only the root's own spelling is
  // reconciled: the resolved file (every link already followed) must have an ancestor that IS the
  // root directory (same device and inode). Below that ancestor the path is used as written, so no
  // file's name is re-spelled into scope, and a file outside the root still has no such ancestor.
  const id = dirIdentity(root);
  if (id === null) return null;
  for (let a = realExisting; ; a = dirname(a)) {
    if (dirIdentity(a) === id) return inside(a);
    if (dirname(a) === a) return null;
  }
}

/**
 * The guidance shown with the ask when no Bug Fix Cycle approval applies: which Ono command
 * starts or continues this work. Guidance only — the decision stays `ask`, and which workflow
 * the developer intends is never inferred (that routing belongs to the Platform Guardian).
 */
export function workflowGuidance(featureTasks: string[], bugsInProgress: string[]): string {
  const cmd = (c: string) => `/${PLUGIN_NAME}:${c}`;
  if (featureTasks.length > 0) {
    return `Feature task in progress: ${featureTasks.join(", ")} (${cmd("implement-task")}). Approve this edit only if it belongs to that task.`;
  }
  if (bugsInProgress.length > 0) {
    return `Bug work is in progress (${bugsInProgress.join(", ")}) but no fix cycle approval covers this edit — continue it with ${cmd("implement-task")} bug:<bug_key> <task-id>.`;
  }
  return `No Ono workflow is active for this change. Start one: ${cmd("analyze-bug")} <bug-ref> for a bug fix, ${cmd("analyze-feature")} <request> for new development, or ${cmd("implement-task")} <feature> <task-id> to continue an approved task.`;
}

/** In-progress feature tasks under `root` (docs/tasks/<feature>-task-state.json), read raw. */
function featureWorkInProgress(root: string): string[] {
  const dir = join(root, "docs/tasks");
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith("-task-state.json")).sort()) {
    try {
      const j = JSON.parse(readFileSync(join(dir, f), "utf-8"));
      for (const [id, t] of Object.entries((j?.tasks ?? {}) as Record<string, any>)) if (t?.state === "in-progress") found.push(`${f.replace(/-task-state\.json$/, "")} ${id}`);
    } catch {
      /* an unreadable feature store says nothing about bug work */
    }
  }
  return found;
}

/* ----------------------------------------------------------------- record */

type Record_ = {
  schema: number; work_id: string; bug_key: string; fix_cycle: number; approved_by: string;
  approved_plan_fingerprint: string; branch: string; status: "active" | "revoked";
  approved_scope: ScopeEntry[]; expansions: Expansion[]; record_fingerprint?: string;
  /** 0.9.5: a same-cycle correction of a completed task — the completed run it reopens. */
  correction_of?: { task: string; run_id: string };
};
const seal = (r: Record_): Record_ => {
  const { record_fingerprint: _, ...rest } = r;
  return { ...rest, record_fingerprint: sha(canonical(rest)) };
};
function writeRecord(root: string, key: string, r: Record_) {
  const abs = join(root, recordPath(key));
  // Unique per process and call (0.9.5): two writers never share a temp file.
  const tmp = join(dirname(abs), `.${key}.${process.pid}.${randomBytes(4).toString("hex")}.cycle-approval.tmp`);
  try {
    // The first Bug Fix Cycle in a repository can be approved before any task state exists,
    // so docs/tasks/bugs/ may not be there yet. Create it; the write stays atomic (temp + rename
    // in the same directory).
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(tmp, JSON.stringify(seal(r), null, 2) + "\n");
    renameSync(tmp, abs);
  } catch (e) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      /* best effort */
    }
    throw e;
  }
}
export function readRecord(root: string, key: string): { record: Record_ } | { problem: string } | null {
  const abs = join(root, recordPath(key));
  if (!existsSync(abs)) return null;
  let r: any;
  try {
    r = JSON.parse(readFileSync(abs, "utf-8"));
  } catch {
    return { problem: "the cycle approval record is not readable JSON" };
  }
  const shaped = r && r.schema === RECORD_SCHEMA && r.work_id === `bug:${key}` && r.bug_key === key && Number.isInteger(r.fix_cycle) &&
    typeof r.approved_by === "string" && typeof r.approved_plan_fingerprint === "string" && typeof r.branch === "string" &&
    (r.status === "active" || r.status === "revoked") && Array.isArray(r.approved_scope) && Array.isArray(r.expansions);
  if (!shaped) return { problem: "the cycle approval record is not in the expected shape" };
  if (seal(r).record_fingerprint !== r.record_fingerprint) return { problem: "the cycle approval record was changed outside scripts/edit-approval.ts" };
  return { record: r };
}

/* --------------------------------------------------------------- evaluate */

type Verdict = { outcome: string; reason: string; record?: Record_; scope?: ReturnType<typeof deriveScope>; work_id: string; scope_changes?: { removed: string[]; added: string[] }; compat?: ScopeCompat };

/** DEV-42: how a sealed legacy record was matched, when it was not byte-equal to the derived scope. Diagnostic only. */
export type ScopeCompat = { rule: "legacy-windows-test-separators"; since: "0.9.4"; normalized: string[]; dropped: string[] };

/**
 * DEV-42 (0.9.6): 0.9.4 on Windows built derived test-file entries with the platform separator
 * ("src\\a.test.ts"); 0.9.5 builds them with "/". A cycle approval 0.9.4 recorded there would never
 * match its unchanged scope again. Applied only to a record whose seal already verified (readRecord), at
 * comparison time only — the record is never rewritten and no approval is re-issued:
 *   - only entries of kind `test` whose path holds "\\" are normalised ("\\" → "/"); file and directory
 *     entries come from plan text and are compared exactly as stored;
 *   - a normalised test entry whose path is also a stored non-test entry is dropped — 0.9.5 never derives
 *     a test entry for a path already in scope, so the result is only ever narrower than the record;
 *   - the result, re-sorted as deriveScope sorts, must then equal the derived scope exactly (path, kind and
 *     source). Anything else — a real addition or removal, a changed kind or source — stays INVALID_APPROVAL.
 * Null when the rule does not apply or does not make the scopes equal.
 */
export function legacyScopeCompat(derived: ScopeEntry[], stored: ScopeEntry[]): ScopeCompat | null {
  if (!stored.some((e) => e.kind === "test" && typeof e.path === "string" && e.path.includes("\\"))) return null;
  const nonTest = new Set(stored.filter((e) => e.kind !== "test").map((e) => e.path));
  const normalized: string[] = [];
  const dropped: string[] = [];
  const out: ScopeEntry[] = [];
  for (const e of stored) {
    if (e.kind !== "test" || typeof e.path !== "string" || !e.path.includes("\\")) {
      out.push(e);
      continue;
    }
    const path = e.path.replace(/\\/g, "/");
    if (nonTest.has(path)) dropped.push(e.path);
    else {
      normalized.push(e.path);
      out.push({ ...e, path });
    }
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  if (canonical(out) !== canonical(derived)) return null;
  return { rule: "legacy-windows-test-separators", since: "0.9.4", normalized, dropped };
}

/** Is bug `key`'s cycle approval valid now — and, given `rel`, does it cover that file? Every input is re-read. */
function evaluate(root: string, key: string, rel?: string): Verdict {
  const work_id = `bug:${key}`;
  let compat: ScopeCompat | null = null;
  const v = (outcome: string, reason: string, extra: Partial<Verdict> = {}): Verdict => ({ outcome, reason, work_id, ...(compat ? { compat } : {}), ...extra });
  const got = readRecord(root, key);
  if (got === null) return v("NO_ACTIVE_APPROVAL", `${work_id} has no cycle approval`);
  if ("problem" in got) return v("INVALID_APPROVAL", got.problem);
  const r = got.record;
  if (r.status !== "active") return v("NO_ACTIVE_APPROVAL", `the cycle approval for ${work_id} was revoked`);
  const plan = loadPlan(root, key);
  if (plan === null || !plan.v.ok) return v("PLAN_APPROVAL_STALE", `the Bug Work Plan for ${work_id} is missing or invalid`);
  const branch = currentBranch(root);
  if (branch !== r.branch) return v("WRONG_BRANCH", `the cycle approval for ${work_id} was given on ${r.branch}, not ${branch ?? "an unknown branch"}`);
  if (plan.fm.fix_cycle !== r.fix_cycle) return v("CYCLE_CHANGED", `the approval is for fix cycle ${r.fix_cycle}; the plan is at fix cycle ${plan.fm.fix_cycle} — each cycle is approved on its own`);
  if (verifyApproval(plan.buf).status !== "approved") return v("PLAN_APPROVAL_STALE", `the Bug Work Plan for ${work_id} is no longer approved as written — re-approve it through /analyze-bug`);
  if (plan.fm.approved_fingerprint !== r.approved_plan_fingerprint) return v("PLAN_CHANGED", `the Bug Work Plan for ${work_id} changed and was approved again since this cycle was approved`);
  const scope = deriveScope(plan.buf, plan.v);
  // DEV-47: required scope data that cannot be read never allows an edit.
  if (scope.unreadable !== null) return v("PLAN_UNREADABLE", `${scope.unreadable} — the approved scope of ${work_id} cannot be derived, so no edit is allowed under it; check the plan (/analyze-bug)`);
  // DEV-42: the seal verified above (readRecord); only then may a 0.9.4 Windows record's test-file separators be normalised.
  if (canonical(scope.scope) !== canonical(r.approved_scope) && (compat = legacyScopeCompat(scope.scope, r.approved_scope as ScopeEntry[])) === null) {
    // 0.9.5 (DEV-26.1): name what moved, so the developer knows why the cycle needs approving again.
    const now = new Set(scope.scope.map((e) => e.path));
    const was = new Set((r.approved_scope as ScopeEntry[]).map((e) => e.path));
    const removed = [...was].filter((p) => !now.has(p)).sort();
    const added = [...now].filter((p) => !was.has(p)).sort();
    const why = [removed.length ? `no longer in scope: ${removed.join(", ")}${removed.some((p) => scope.non_goal_paths.some((g) => p === g || (g.endsWith("/") && p.startsWith(g)))) ? " (named by a non-goal)" : ""}` : "", added.length ? `newly in scope: ${added.join(", ")}` : ""].filter(Boolean).join("; ");
    return v("INVALID_APPROVAL", `the recorded scope is not the scope the approved plan derives${why ? ` — ${why}` : " (an entry's kind or source changed)"}. Approve fix cycle ${r.fix_cycle} again (/implement-task asks); the plan's own approval is unaffected`, { scope_changes: { removed, added } });
  }
  const state = readTaskState(root, work_id, plan.abs);
  if (scope.tasks.length > 0 && scope.tasks.every((id) => state.tasks[id]?.deterministicProof === true)) {
    // A same-cycle correction approved for a completed task waits for that task's new run.
    const c = r.correction_of;
    if (c && scope.tasks.includes(c.task) && state.tasks[c.task]?.runId === c.run_id) {
      return v("WORK_NOT_IN_PROGRESS", `fix cycle ${r.fix_cycle} of ${work_id} is approved for a correction of ${c.task}, which has not started yet`, { record: r, scope });
    }
    return v("CYCLE_COMPLETE", `fix cycle ${r.fix_cycle} of ${work_id} is complete — its edit approval is consumed`, { record: r, scope });
  }
  // A same-cycle correction (0.9.5) authorises its one task only — never the cycle again.
  const corr = r.correction_of;
  if (corr && scope.tasks.some((id) => id !== corr.task && state.tasks[id]?.state === "in-progress")) {
    return v("CORRECTION_TASK_ONLY", `the approval for fix cycle ${r.fix_cycle} of ${work_id} is a correction of ${corr.task} only — another task is in progress`, { record: r, scope });
  }
  if (!scope.tasks.some((id) => state.tasks[id]?.state === "in-progress")) {
    return v("WORK_NOT_IN_PROGRESS", `no task of fix cycle ${r.fix_cycle} of ${work_id} is in progress (not started, or abandoned)`, { record: r, scope });
  }
  const features = featureWorkInProgress(root);
  if (features.length) return v("FEATURE_WORK_ACTIVE", `feature work is in progress (${features.join(", ")}) — the cycle approval covers bug work only`, { record: r, scope });
  // 0.9.5 (DEV-26.1): a path a non-goal names is never editable under this approval — not through
  // the derived scope and not through an expansion recorded before the non-goal was read whole.
  if (rel !== undefined && scope.non_goal_paths.some((g) => rel === g || (g.endsWith("/") && rel.startsWith(g)))) {
    return v("OUT_OF_SCOPE", `${rel} is named by a non-goal of the approved Fix Design — re-plan through /analyze-bug; no approval or expansion covers it`, { record: r, scope });
  }
  if (rel !== undefined && !inScope(rel, scope.scope, r.expansions)) {
    return v("OUT_OF_SCOPE", `${rel} is out of the approved scope of ${work_id} fix cycle ${r.fix_cycle} — an out-of-scope edit needs its own approval`, { record: r, scope });
  }
  // 0.9.5 (DEV-22): a closed bug, an unreadable or vanished lifecycle record, or a reactivation still
  // waiting for its new cycle never lets an edit through. Checked here, on the only path that can
  // allow — every other verdict asks anyway — so the hook pays for it once, not once per bug.
  const life = lifecycleStop(root, key, { planBuf: plan.buf, fixCycle: plan.fm.fix_cycle });
  if (life !== null) return v(life.outcome, life.reason, { record: r, scope });
  return v("APPROVED", `${work_id} fix cycle ${r.fix_cycle} is approved by ${r.approved_by}${rel !== undefined ? ` and ${rel} is in scope` : ""}`, { record: r, scope });
}

/* ------------------------------------------------------------------ check */

/** The hook's question for one file. `allow` only on a Bug Fix Cycle's `APPROVED`; `deny` only from the feature branch (B3b); `ask` for everything else. */
export function checkEdit(req: { file: string; cwd?: string }): Record<string, any> {
  const ask = (outcome: string, reason: string, extra: Record<string, unknown> = {}) => ({ decision: "ask", outcome, reason, hook_note: null as string | null, ...extra });
  if (!req.file) return ask("NO_FILE", "no file to check");
  const abs = isAbsolute(req.file) ? req.file : resolve(req.cwd ?? process.cwd(), req.file);
  if (!isCode(abs)) return ask("NOT_CODE", "not a code file — the hook does not ask about it");
  let probe = dirname(abs);
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
  const top = gitOut(probe, ["rev-parse", "--show-toplevel"]);
  if (top === null) return ask("NO_ACTIVE_APPROVAL", "not inside a git repository");
  const gitRoot = realpathSync(top);
  const relToTop = relativeTo(gitRoot, abs);
  if (relToTop === null) return ask("NO_ACTIVE_APPROVAL", "the file is outside its repository");

  // Every directory from the file up to the repository root may be a TARGET_ROOT with bug approvals.
  const verdicts: Array<{ root: string; verdict: Verdict }> = [];
  const activeBugs: string[] = [];
  const featureTasks: string[] = [];
  const scanned: string[] = [];
  for (let dir = dirname(join(gitRoot, relToTop)); ; dir = dirname(dir)) {
    scanned.push(dir);
    featureTasks.push(...featureWorkInProgress(dir));
    const bugs = join(dir, "docs/tasks/bugs");
    if (existsSync(bugs) && statSync(bugs).isDirectory()) {
      const entries = readdirSync(bugs).sort();
      for (const f of entries.filter((x) => x.endsWith(".cycle-approval.json"))) {
        const key = f.slice(0, -".cycle-approval.json".length);
        const rel = relativeTo(dir, abs);
        if (rel !== null) verdicts.push({ root: dir, verdict: evaluate(dir, key, rel) });
      }
      for (const f of entries.filter((x) => x.endsWith(".task-state.json"))) {
        try {
          const j = JSON.parse(readFileSync(join(bugs, f), "utf-8"));
          if (Object.values((j?.tasks ?? {}) as Record<string, any>).some((t) => t?.state === "in-progress")) activeBugs.push(f);
        } catch {
          /* unreadable: not evidence of activity */
        }
      }
    }
    if (dir === gitRoot || dirname(dir) === dir) break;
  }
  // B3b (B0 §5.3): the feature branch — only when no bug task is in progress (row 8: bug behaviour unchanged).
  // Its verdict is deny or ask, never allow; null when no feature task is in progress.
  if (activeBugs.length === 0) {
    const fv = featureEditVerdict(join(gitRoot, relToTop), scanned);
    if (fv !== null) return fv;
  }
  if (verdicts.length === 0) {
    const bugs = activeBugs.map((f) => `bug:${f.slice(0, -".task-state.json".length)}`);
    return ask("NO_ACTIVE_APPROVAL", "no bug fix cycle is approved here", { hook_note: workflowGuidance(featureTasks, bugs) });
  }
  const note = (vd: Verdict) => `[${vd.work_id}: ${vd.outcome}] ${vd.reason}.`;
  if (activeBugs.length > 1) {
    return ask("MULTIPLE_ACTIVE_WORK", `more than one bug has a task in progress (${activeBugs.join(", ")}) — which one this edit belongs to is ambiguous`, { hook_note: "More than one bug has a task in progress, so no cycle approval applies." });
  }
  const ok = verdicts.find((x) => x.verdict.outcome === "APPROVED");
  if (ok) return { decision: "allow", outcome: "APPROVED", reason: ok.verdict.reason, work_id: ok.verdict.work_id, hook_note: note(ok.verdict), ...(ok.verdict.compat ? { compat: ok.verdict.compat } : {}) };
  const pick = verdicts.find((x) => x.verdict.outcome !== "WORK_NOT_IN_PROGRESS" && x.verdict.outcome !== "NO_ACTIVE_APPROVAL") ?? verdicts[0];
  return ask(pick.verdict.outcome, pick.verdict.reason, { work_id: pick.verdict.work_id, hook_note: note(pick.verdict) });
}

/* ---------------------------------------------------- scope · status · write */

function resolveWork(req: { root: string; work: string }) {
  const key = bugKeyOf(req.work ?? "");
  if (key === null) return { error: { ok: false, outcome: "BUG_WORK_ID_INVALID", reason: `"${req.work}" is not bug work — name it bug:<bug_key>` } };
  if (!req.root || !existsSync(req.root)) return { error: { ok: false, outcome: "BUG_ROOT_INVALID", reason: `repository root ${req.root ?? ""} does not exist` } };
  return { key, root: realpathSync(req.root) };
}

export function cycleScope(req: { root: string; work: string }): Record<string, any> {
  const w = resolveWork(req);
  if ("error" in w) return w.error;
  const plan = loadPlan(w.root, w.key);
  if (plan === null || !plan.v.ok) return { ok: false, outcome: "BUG_PLAN_INVALID", reason: `no valid Bug Work Plan for ${w.key}` };
  const scope = deriveScope(plan.buf, plan.v);
  if (scope.unreadable !== null) return { ok: false, outcome: "PLAN_UNREADABLE", reason: scope.unreadable };
  return { ok: true, outcome: "SCOPE", work_id: `bug:${w.key}`, ...scope };
}

export function cycleStatus(req: { root: string; work: string }): Record<string, any> {
  const w = resolveWork(req);
  if ("error" in w) return w.error;
  let vd = evaluate(w.root, w.key);
  // `reusable` must never be true for a closed bug, an unreadable or vanished record, or a pending
  // reactivation (the per-edit path checks this only where it could allow).
  if (vd.outcome === "WORK_NOT_IN_PROGRESS" || vd.outcome === "FEATURE_WORK_ACTIVE" || vd.outcome === "CYCLE_COMPLETE") {
    const plan = loadPlan(w.root, w.key);
    const life = plan === null ? null : lifecycleStop(w.root, w.key, { planBuf: plan.buf, fixCycle: plan.fm.fix_cycle });
    if (life !== null) vd = { outcome: life.outcome, reason: life.reason, work_id: vd.work_id };
  }
  return {
    ok: true,
    outcome: vd.outcome,
    reason: vd.reason,
    work_id: vd.work_id,
    record_path: recordPath(w.key),
    active: vd.outcome === "APPROVED",
    consumed: vd.outcome === "CYCLE_COMPLETE",
    // Valid, and waiting only for a task to start: /implement-task's own run start makes it active.
    reusable: vd.outcome === "APPROVED" || vd.outcome === "WORK_NOT_IN_PROGRESS",
    fix_cycle: vd.record?.fix_cycle ?? null,
    approved_by: vd.record?.approved_by ?? null,
    expansions: vd.record?.expansions ?? [],
    ...(vd.scope_changes ? { scope_changes: vd.scope_changes } : {}),
    // DEV-42: present only when a sealed 0.9.4 record matched through the legacy separator rule.
    compat: vd.compat ?? null,
  };
}

const refuse = (code: string, reason: string, extra: Record<string, unknown> = {}) => ({ ok: false, outcome: "REFUSED", code, reason, ...extra });

export function approveCycle(req: { root: string; work: string; by?: string; task?: string; planFingerprint?: string }): Record<string, any> {
  const w = resolveWork(req);
  if ("error" in w) return w.error;
  const who = plainIdentityProblem(req.by);
  if (who) return refuse(who.code, who.message);
  // 0.9.7 R1: the plan and its fix cycle are one decision, so one confirmation. With
  // --plan-fingerprint the plan is approved first, exactly as `work-approval.ts approve` does
  // (bound to the fingerprint of the content shown; FINGERPRINT_MISMATCH approves nothing), and
  // only after the cycle's own preconditions are known to hold, so a refusal approves neither.
  let planApproval: Record<string, any> | null = null;
  if (req.planFingerprint !== undefined) {
    if (req.task) return refuse("CORRECTION_NOT_COMBINED", "a same-cycle correction (--task) is approved on its own, never together with the plan");
    const p0 = loadPlan(w.root, w.key);
    if (p0 === null || !p0.v.ok) return refuse("BUG_PLAN_INVALID", `no valid Bug Work Plan for ${w.key}`, { route: "/analyze-bug <bug-ref>" });
    const b0 = currentBranch(w.root);
    if (b0 === null) return refuse("BRANCH_UNKNOWN", "the current branch cannot be read — a cycle approval is bound to a branch; nothing was approved");
    if (PROTECTED_BRANCHES.has(b0)) return refuse("BRANCH_PROTECTED", `${b0} is protected — create a fix branch first; nothing was approved`);
    const s0 = deriveScope(p0.buf, p0.v);
    if (s0.unreadable !== null) return refuse("PLAN_UNREADABLE", `${s0.unreadable} — the cycle's scope cannot be derived; nothing was approved`, { route: "/analyze-bug <bug-ref>" });
    if (s0.tasks.length === 0) return refuse("CYCLE_COMPLETE", `fix cycle ${s0.fix_cycle} has nothing left to implement; nothing was approved`);
    if (s0.scope.length === 0) return refuse("SCOPE_EMPTY", "the plan names no file or area this cycle may change; nothing was approved");
    planApproval = approveWorkPackage(p0.abs, { by: req.by, kind: "bug-work-plan", fingerprint: req.planFingerprint });
    if (planApproval.ok !== true) return refuse(String(planApproval.code ?? "PLAN_APPROVAL_REFUSED"), `${planApproval.reason ?? "the plan was not approved"} — neither the plan nor the cycle was approved`, { plan_approval: planApproval });
  }
  const plan = loadPlan(w.root, w.key);
  if (plan === null || !plan.v.ok) return refuse("BUG_PLAN_INVALID", `no valid Bug Work Plan for ${w.key}`, { route: "/analyze-bug <bug-ref>" });
  if (verifyApproval(plan.buf).status !== "approved") return refuse("PLAN_NOT_APPROVED", "the Bug Work Plan is not approved for its current fix cycle — approve it through /analyze-bug first", { route: "/analyze-bug <bug-ref>" });
  // 0.9.9 (FR-A4): never a fix cycle while the expected behaviour is unknown or ambiguous.
  const open = expectedUnresolved(w.root, w.key, plan.buf.toString("utf-8").replace(/\r\n/g, "\n"));
  if (open !== null) return refuse(open.code, `${open.message} — nothing was approved`, { route: "/analyze-bug <bug-ref>" });
  const life = lifecycleStop(w.root, w.key, { planBuf: plan.buf, fixCycle: plan.fm.fix_cycle });
  if (life !== null) return refuse(life.outcome, life.reason, { route: life.route ?? null });
  const branch = currentBranch(w.root);
  if (branch === null) return refuse("BRANCH_UNKNOWN", "the current branch cannot be read — a cycle approval is bound to a branch");
  if (PROTECTED_BRANCHES.has(branch)) return refuse("BRANCH_PROTECTED", `${branch} is protected — create a fix branch first`);
  const scope = deriveScope(plan.buf, plan.v);
  if (scope.unreadable !== null) return refuse("PLAN_UNREADABLE", `${scope.unreadable} — the cycle's scope cannot be derived, so it cannot be approved`, { route: "/analyze-bug <bug-ref>" });
  const state = readTaskState(w.root, `bug:${w.key}`, plan.abs);
  const complete = scope.tasks.length > 0 && scope.tasks.every((id) => state.tasks[id]?.deterministicProof === true);
  if (scope.tasks.length === 0) return refuse("CYCLE_COMPLETE", `fix cycle ${scope.fix_cycle} has nothing left to implement`);
  // 0.9.5 (DEV-21): a complete cycle is approved again only for a same-cycle correction of one named
  // task — the implementation was wrong, the approved plan still holds (a verification failure
  // routed back to `implementation`). Anything material is a replan, never this.
  let correction: { task: string; run_id: string } | undefined;
  if (!complete && req.task) return refuse("CORRECTION_NOT_NEEDED", `fix cycle ${scope.fix_cycle} is not complete — the cycle approval (without --task) covers its tasks; a correction approval is only for a completed cycle`);
  if (complete) {
    if (!req.task) return refuse("CYCLE_COMPLETE", `fix cycle ${scope.fix_cycle} is complete — a same-cycle correction is approved for one task: --task <id>`);
    if (!scope.tasks.includes(req.task)) return refuse("TASK_NOT_CURRENT", `${req.task} is not a task of fix cycle ${scope.fix_cycle} (${scope.tasks.join(", ")})`);
    const runId = state.tasks[req.task]?.runId;
    if (typeof runId !== "string") return refuse("TASK_STATE_UNREADABLE", `${req.task} has no completed run to correct`);
    correction = { task: req.task, run_id: runId };
  }
  if (scope.scope.length === 0) return refuse("SCOPE_EMPTY", "the plan names no file or area this cycle may change");
  const record: Record_ = {
    schema: RECORD_SCHEMA, work_id: `bug:${w.key}`, bug_key: w.key, fix_cycle: scope.fix_cycle, approved_by: (req.by as string).trim(),
    approved_plan_fingerprint: plan.fm.approved_fingerprint, branch, status: "active", approved_scope: scope.scope, expansions: [],
    ...(correction ? { correction_of: correction } : {}),
  };
  try {
    writeRecord(w.root, w.key, record);
  } catch (e) {
    return refuse("WRITE_FAILED", `could not write ${recordPath(w.key)}: ${(e as Error).message}`);
  }
  return { ok: true, outcome: "CYCLE_APPROVED", record_path: recordPath(w.key), work_id: record.work_id, fix_cycle: record.fix_cycle, branch, approved_by: record.approved_by, tasks: scope.tasks, scope: scope.scope, ...(planApproval ? { plan_approval: { changed: planApproval.changed, approval_fingerprint: planApproval.approval_fingerprint, approved_cycle: planApproval.approved_cycle } } : {}) };
}

export function expandScope(req: { root: string; work: string; file: string; task: string; reason: string; by?: string; contradictsNonGoal?: boolean }): Record<string, any> {
  const w = resolveWork(req);
  if ("error" in w) return w.error;
  const who = plainIdentityProblem(req.by);
  if (who) return refuse(who.code, who.message);
  if (!req.reason || !req.reason.trim()) return refuse("REASON_REQUIRED", "say why the file must change");
  const vd = evaluate(w.root, w.key);
  if (vd.outcome !== "APPROVED") return refuse("NO_VALID_APPROVAL", `there is no valid cycle approval to expand (${vd.outcome}: ${vd.reason})`);
  // (the lifecycle is part of `evaluate`: a closed bug never reaches APPROVED)
  const r = vd.record as Record_;
  const scope = vd.scope as ReturnType<typeof deriveScope>;
  if (r.correction_of && req.task !== r.correction_of.task) return refuse("CORRECTION_TASK_ONLY", `the approval is a correction of ${r.correction_of.task} only — it cannot be expanded for ${req.task}`);
  if (!scope.tasks.includes(req.task)) return refuse("TASK_NOT_CURRENT", `${req.task} is not a task of fix cycle ${r.fix_cycle} (${scope.tasks.join(", ")})`);
  const rel = relativeTo(w.root, isAbsolute(req.file) ? req.file : join(w.root, req.file));
  if (rel === null) return refuse("FILE_OUTSIDE_ROOT", `${req.file} is not inside ${w.root}`);
  const route = "/analyze-bug <bug-ref>";
  if (req.contradictsNonGoal) return refuse("NON_GOAL_CONFLICT", "the change contradicts a non-goal of the approved Fix Design — re-plan through /analyze-bug instead of widening the approval", { route });
  if (scope.non_goal_paths.some((g) => rel === g || (g.endsWith("/") && rel.startsWith(g)))) {
    return refuse("NON_GOAL_CONFLICT", `${rel} is named by a non-goal of the approved Fix Design — re-plan through /analyze-bug instead of widening the approval`, { route });
  }
  if (inScope(rel, scope.scope, r.expansions)) return { ok: true, outcome: "ALREADY_IN_SCOPE", path: rel };
  const expansion: Expansion = { path: rel, task: req.task, reason: req.reason.trim(), approved_by: (req.by as string).trim() };
  try {
    writeRecord(w.root, w.key, { ...r, expansions: [...r.expansions, expansion] });
  } catch (e) {
    return refuse("WRITE_FAILED", `could not write ${recordPath(w.key)}: ${(e as Error).message}`);
  }
  return { ok: true, outcome: "SCOPE_EXPANDED", path: rel, expansion };
}

export function revokeCycle(req: { root: string; work: string }): Record<string, any> {
  const w = resolveWork(req);
  if ("error" in w) return w.error;
  const got = readRecord(w.root, w.key);
  if (got === null) return { ok: true, outcome: "NO_APPROVAL" };
  if ("problem" in got) return refuse("INVALID_APPROVAL", got.problem);
  try {
    writeRecord(w.root, w.key, { ...got.record, status: "revoked" });
  } catch (e) {
    return refuse("WRITE_FAILED", `could not write ${recordPath(w.key)}: ${(e as Error).message}`);
  }
  return { ok: true, outcome: "REVOKED", record_path: recordPath(w.key) };
}

/* --------------------------------------------------------------------- CLI */

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i >= 0) return args[i + 1];
  const eq = args.find((a) => a.startsWith(`${name}=`));
  return eq?.slice(name.length + 1);
}
const print = (o: unknown) => process.stdout.write(JSON.stringify(o) + "\n");

const invokedDirectly = typeof process !== "undefined" && process.argv[1] !== undefined && /edit-approval\.ts$/.test(realpathSync(process.argv[1]));
if (invokedDirectly) {
  const [cmd, ...args] = process.argv.slice(2);
  const work = args[0] && !args[0].startsWith("--") ? args[0] : "";
  const root = flag(args, "--root") ?? "";
  try {
    if (cmd === "check") print(checkEdit({ file: flag(args, "--file") ?? "", cwd: flag(args, "--cwd") }));
    else if (cmd === "scope") print(cycleScope({ root, work }));
    else if (cmd === "status") print(cycleStatus({ root, work }));
    else if (cmd === "approve" || cmd === "expand" || cmd === "revoke") {
      // 0.9.5: under the bug's lifecycle lock — never interleaved with a close, replan or task start.
      const key = bugKeyOf(work);
      const run = () =>
        cmd === "approve" ? approveCycle({ root, work, by: flag(args, "--by"), task: flag(args, "--task"), planFingerprint: flag(args, "--plan-fingerprint") })
        : cmd === "expand" ? expandScope({ root, work, file: flag(args, "--file") ?? "", task: flag(args, "--task") ?? "", reason: flag(args, "--reason") ?? "", by: flag(args, "--by"), contradictsNonGoal: args.includes("--contradicts-non-goal") })
        : revokeCycle({ root, work });
      print(key === null || !root || !existsSync(root) ? run() : withBugLocks(realpathSync(root), [key], `edit-approval ${cmd}`, run));
    }
    else print({ ok: false, outcome: "UNKNOWN_COMMAND", reason: "usage: edit-approval.ts check --file <path> [--cwd <dir>] | scope|status|approve|expand|revoke bug:<bug_key> --root <dir> …" });
  } catch (e) {
    // Never fail open: an error is an `ask`.
    print({ ok: false, decision: "ask", outcome: "HELPER_ERROR", reason: (e as Error).message });
  }
}
