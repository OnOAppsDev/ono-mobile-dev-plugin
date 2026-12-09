/**
 * validation-evidence.ts
 *
 * DEV-23 (0.9.5). The one definition of a validation checkpoint's optional `evidence` file, used
 * when the checkpoint is recorded (task-state.ts checkpoint) and whenever the validation is later
 * credited (task-resume.ts validationVerdicts — resume and `complete`). Before 0.9.5 the
 * checkpoint checked only the *shape* of the path and completion checked that the file
 * *existed*: a sentence such as "exit 0, 0 errors" was accepted as a path, stored with
 * `hash: null`, and refused later as "evidence … is gone". Now both ends apply the same rule.
 *
 * Evidence is optional. When given, it names an existing regular file inside the repository —
 * a log or report the validation command actually wrote — never a description of the result
 * (a description goes in the checkpoint's informational `summary`). It must:
 *
 *   - be a non-empty string, free of NUL and of Windows forms that do not name one plain file
 *     (drive-relative `C:x`, UNC and device paths `\\server\x` `\\?\x` `//x`, and on Windows
 *     alternate data streams `x:y`, reserved device names `NUL` `COM1.txt`, and components
 *     ending in a dot or a space, which Windows silently strips);
 *   - lie inside the repository lexically (normalizeRel) AND physically: the path may not pass
 *     through any symbolic link or junction, inside the repository or out — so it can never
 *     resolve to a different file later because a link was retargeted;
 *   - be a regular file (not a directory, FIFO, socket or device) that can be read and hashed.
 *
 * The stored path is the file's physical repository-relative path (its real case on a
 * case-insensitive filesystem), with forward slashes; the stored hash is the sha256 of its raw
 * bytes — the same fingerprint task-resume.ts gives every file, so a record written before 0.9.5
 * with a real hash is compared like for like.
 *
 * Remaining limitation: the checks and the read are separate filesystem operations. A file or a
 * link swapped between them by another process is not detected at that instant; it is detected
 * at the next resume or completion, which re-checks the path and compares the hash.
 *
 * This module never writes, moves, creates or deletes a file, and never changes git state.
 */

import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from "fs";
import { isAbsolute, join, relative, resolve, sep } from "path";
import { createHash } from "crypto";
import { execFileSync } from "child_process";

export type EvidenceProblem =
  | "EVIDENCE_NOT_STRING"
  | "EVIDENCE_EMPTY"
  | "EVIDENCE_UNSAFE_PATH"
  | "EVIDENCE_OUTSIDE_REPOSITORY"
  | "EVIDENCE_LINKED"
  | "EVIDENCE_MISSING"
  | "EVIDENCE_NOT_A_FILE"
  | "EVIDENCE_UNREADABLE"
  | "EVIDENCE_OUT_OF_SCOPE_CHANGE"
  | "EVIDENCE_GIT_UNINSPECTABLE";

export type EvidenceInspection =
  | { ok: true; path: string; hash: string }
  | { ok: false; problem: EvidenceProblem; detail: string };

const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const sha = (buf: Buffer): string => `sha256:${createHash("sha256").update(buf).digest("hex")}`;
const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i;

/** Why a raw path string cannot name one plain file on this platform, or null. */
function unsafeForm(p: string, win: boolean): string | null {
  if (p.includes("\0")) return "contains a NUL character";
  if (/^[A-Za-z]:(?![\\/])/.test(p)) return "is a Windows drive-relative path (C:name) — it depends on that drive's current directory";
  if (/^[\\/]{2}/.test(p)) return "is a UNC or device path (\\\\server\\…, \\\\?\\…, //…) — evidence must be a file inside the repository";
  if (!win) return null;
  const parts = p.replace(/^[A-Za-z]:/, "").split(/[\\/]/);
  for (const c of parts) {
    if (c === "" || c === "." || c === "..") continue;
    if (c.includes(":")) return `has a component with ":" (${c}) — an NTFS alternate data stream, not a plain file`;
    if (/[. ]$/.test(c)) return `has a component ending in a dot or a space (${c}) — Windows strips it, so the name is ambiguous`;
    if (WIN_RESERVED.test(c)) return `names a Windows reserved device (${c})`;
  }
  return null;
}

/**
 * Inspects `value` as validation evidence for the repository at `root`. Used verbatim when a
 * checkpoint is recorded and, with the stored path, when the validation is credited later.
 *
 * `fault` exists for one test only (validation-evidence.test.ts § FI): it stands in for the
 * physical resolution of the file, to reproduce deterministically what another process could
 * do between the link walk and that resolution — insert a link that leads elsewhere. Production
 * callers never pass it.
 */
export function inspectEvidence(
  root: string,
  value: unknown,
  platform: NodeJS.Platform = process.platform,
  fault: { resolvePhysical?: (abs: string) => string } = {},
): EvidenceInspection {
  const no = (problem: EvidenceProblem, detail: string): EvidenceInspection => ({ ok: false, problem, detail });
  if (typeof value !== "string") return no("EVIDENCE_NOT_STRING", `is ${value === null ? "null" : Array.isArray(value) ? "a list" : `a ${typeof value}`}, not a path string`);
  if (value.trim() === "") return no("EVIDENCE_EMPTY", "is empty");
  const unsafe = unsafeForm(value, platform === "win32");
  if (unsafe !== null) return no("EVIDENCE_UNSAFE_PATH", unsafe);

  // Lexical containment: the same arithmetic normalizeRel applies to every repository path.
  const abs = isAbsolute(value) ? resolve(value) : resolve(root, value);
  const lexRel = relative(resolve(root), abs);
  if (lexRel === "" || lexRel === ".." || lexRel.startsWith(`..${sep}`) || isAbsolute(lexRel)) {
    return no("EVIDENCE_OUTSIDE_REPOSITORY", "is outside the repository — evidence must be a file inside it");
  }

  // Physical containment, with no link anywhere on the way.
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch (e) {
    return no("EVIDENCE_UNREADABLE", `cannot be checked: the repository root cannot be resolved (${(e as NodeJS.ErrnoException).code ?? "error"})`);
  }
  const lexAbs = join(realRoot, lexRel);
  let cur = realRoot;
  const parts = lexRel.split(sep);
  for (let i = 0; i < parts.length; i++) {
    cur = join(cur, parts[i]);
    let st;
    try {
      st = lstatSync(cur);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return no("EVIDENCE_MISSING", "names no existing file");
      return no("EVIDENCE_UNREADABLE", `cannot be inspected (${code ?? "error"})`);
    }
    if (st.isSymbolicLink()) return no("EVIDENCE_LINKED", `passes through a symbolic link or junction (${parts.slice(0, i + 1).join("/")}) — name the file's own location instead`);
    if (i < parts.length - 1 && !st.isDirectory()) return no("EVIDENCE_MISSING", "names no existing file");
  }
  let physical: string;
  try {
    physical = (fault.resolvePhysical ?? realpathSync.native)(lexAbs);
  } catch (e) {
    return no("EVIDENCE_UNREADABLE", `cannot be resolved (${(e as NodeJS.ErrnoException).code ?? "error"})`);
  }
  let realRootNative: string;
  try {
    realRootNative = realpathSync.native(root);
  } catch {
    realRootNative = realRoot;
  }
  const physRel = relative(realRootNative, physical);
  if (physRel === "" || physRel === ".." || physRel.startsWith(`..${sep}`) || isAbsolute(physRel)) {
    return no("EVIDENCE_OUTSIDE_REPOSITORY", "resolves outside the repository");
  }
  // Without any link on the way, the physical path can differ only in letter case (or a Windows
  // short name); anything else means the filesystem resolved it somewhere else.
  if (physRel.toLowerCase() !== lexRel.toLowerCase() && !(platform === "win32" && /~\d/.test(lexRel))) {
    return no("EVIDENCE_LINKED", "resolves to a different location than it names");
  }

  // A regular file that can be read. The type is checked before reading, so a FIFO never blocks.
  let fd: number;
  try {
    fd = openSync(physical, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EISDIR") return no("EVIDENCE_NOT_A_FILE", "is a directory, not a file");
    if (code === "ENOENT") return no("EVIDENCE_MISSING", "names no existing file");
    return no("EVIDENCE_UNREADABLE", `cannot be read (${code ?? "error"})`);
  }
  try {
    const st = fstatSync(fd);
    if (st.isDirectory()) return no("EVIDENCE_NOT_A_FILE", "is a directory, not a file");
    if (!st.isFile()) return no("EVIDENCE_NOT_A_FILE", "is a special file (a pipe, socket or device), not a regular file");
    let buf: Buffer;
    try {
      buf = readFileSync(fd);
    } catch (e) {
      return no("EVIDENCE_UNREADABLE", `cannot be read (${(e as NodeJS.ErrnoException).code ?? "error"})`);
    }
    return { ok: true, path: physRel.split(sep).join("/"), hash: sha(buf) };
  } finally {
    closeSync(fd);
  }
}

/**
 * The git-state rule (DEV-23 decision 3), applied when the checkpoint is recorded: evidence the
 * resume check would later report as an out-of-scope change is refused now, with the same
 * semantics as task-resume.ts evaluateExecution step 3 — a path git reports as changed
 * (untracked and not ignored, or tracked and modified) is out of scope unless the task owns it,
 * it is an upstream artifact or the store, or it was already dirty when the run began and is
 * byte-identical to then. Ignored files and unchanged tracked files are accepted.
 *
 * Only for a run whose baseline was captured in git: a run that began outside git keeps its
 * pre-0.9.5 behaviour (resume cannot enumerate out-of-scope changes there either). In a git run,
 * a git command that fails is a refusal — never read as "ignored" or "unchanged".
 */
export function evidenceScopeProblem(
  root: string,
  rel: string,
  hash: string,
  ctx: { gitBaseline: boolean; owned: Set<string>; excluded: (rel: string) => boolean; dirtyAtStart: Map<string, string | null> },
): { problem: EvidenceProblem; detail: string } | null {
  if (!ctx.gitBaseline) return null;
  if (ctx.excluded(rel) || ctx.owned.has(rel)) return null;
  let out: string;
  try {
    out = execFileSync("git", ["-C", root, "-c", "core.quotepath=false", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--", rel], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (e) {
    return { problem: "EVIDENCE_GIT_UNINSPECTABLE", detail: `cannot be checked against git (git status failed: ${((e as Error).message ?? "").split("\n")[0]}) — it is not assumed to be ignored` };
  }
  const entries = out.split("\0").filter((x) => x.length >= 4);
  if (entries.length === 0) return null; // tracked and unchanged, or ignored
  if (ctx.dirtyAtStart.has(rel)) {
    if (ctx.dirtyAtStart.get(rel) === hash) return null; // the developer's pre-existing file, unchanged
    return { problem: "EVIDENCE_OUT_OF_SCOPE_CHANGE", detail: "was already modified before this run and has changed since — resume would stop on it as a pre-existing change" };
  }
  const untracked = entries.some((x) => x.startsWith("??"));
  return {
    problem: "EVIDENCE_OUT_OF_SCOPE_CHANGE",
    detail: untracked
      ? "is a new file git does not ignore — resume would stop on it as a change outside this task. Use a report the repository already ignores, or omit evidence"
      : "is a tracked file with uncommitted changes outside this task — resume would stop on it. Omit evidence, or name a file this task owns",
  };
}

/* ------------------------------------------------------------- consumption */

export type EvidenceCredit =
  | { kind: "none" }
  | { kind: "verified"; path: string }
  | { kind: "legacy-unbound"; path: string; warning: string }
  | { kind: "invalid"; problem: EvidenceProblem | "EVIDENCE_CHANGED" | "EVIDENCE_RECORD_MALFORMED"; reason: string };

/**
 * How a recorded validation's evidence stands now, before the validation is credited.
 *
 *   null                                  no evidence: nothing to check
 *   { path, hash: "sha256:<64 hex>" }      re-inspected with the checkpoint's own rule; it must
 *                                          still be the same regular file, safely inside the
 *                                          repository, readable and byte-identical
 *   { path, hash: null } (exactly null)    a record written before 0.9.5, when the checkpoint
 *                                          accepted a path that named no file. It was never
 *                                          bound to any content, so it is not credited as
 *                                          evidence — the validation stands on its covers,
 *                                          basis and result alone, exactly like one recorded
 *                                          without evidence — and a file created there later
 *                                          is never looked at. A warning says so.
 *   anything else                         malformed: the validation is not credited
 *
 * The record is never rewritten. A null hash cannot be proven to be from before 0.9.5 (records
 * carry no per-checkpoint writer version); since 0.9.5 the helper never writes one, and crediting
 * it as "no evidence" grants nothing that omitting evidence would not.
 */
export function evidenceCredit(root: string, recorded: unknown): EvidenceCredit {
  if (recorded === null || recorded === undefined) return { kind: "none" };
  if (typeof recorded !== "object" || Array.isArray(recorded)) {
    return { kind: "invalid", problem: "EVIDENCE_RECORD_MALFORMED", reason: "the recorded evidence is malformed (not an object) — rerun the validation" };
  }
  const r = recorded as Record<string, unknown>;
  if (typeof r.path !== "string" || r.path.trim() === "" || !("hash" in r)) {
    return { kind: "invalid", problem: "EVIDENCE_RECORD_MALFORMED", reason: "the recorded evidence is malformed (no path or no hash) — rerun the validation" };
  }
  if (r.hash === null) {
    return {
      kind: "legacy-unbound",
      path: r.path,
      warning: `legacy evidence "${clip(r.path)}" was recorded before 0.9.5 without a content hash — it never named a verified file, so it is not credited as evidence; the validation stands on its covered files, basis and result alone`,
    };
  }
  if (typeof r.hash !== "string" || !HASH_RE.test(r.hash)) {
    return { kind: "invalid", problem: "EVIDENCE_RECORD_MALFORMED", reason: `the recorded evidence hash for ${clip(r.path)} is malformed — rerun the validation` };
  }
  const now = inspectEvidence(root, r.path);
  if (!now.ok) {
    const what: Record<string, string> = {
      EVIDENCE_MISSING: "was deleted or moved after it was recorded",
      EVIDENCE_NOT_A_FILE: `is no longer a regular file (${now.detail})`,
      EVIDENCE_UNREADABLE: `can no longer be read (${now.detail})`,
      EVIDENCE_LINKED: `no longer resolves safely (${now.detail})`,
      EVIDENCE_OUTSIDE_REPOSITORY: `no longer resolves safely (${now.detail})`,
      EVIDENCE_UNSAFE_PATH: `is no longer a safe path (${now.detail})`,
    };
    return { kind: "invalid", problem: now.problem, reason: `evidence ${r.path} ${what[now.problem] ?? now.detail}` };
  }
  if (now.path !== r.path && now.path.toLowerCase() !== r.path.toLowerCase()) {
    return { kind: "invalid", problem: "EVIDENCE_LINKED", reason: `evidence ${r.path} now resolves to ${now.path}` };
  }
  if (now.hash !== r.hash) return { kind: "invalid", problem: "EVIDENCE_CHANGED", reason: `evidence ${r.path} changed after it was recorded` };
  return { kind: "verified", path: r.path };
}

/* ------------------------------------------------------------- the summary */

export const SUMMARY_MAX = 500;

/** Why a `summary` value cannot be recorded, or null. Absent is fine. */
export function summaryProblem(v: unknown): string | null {
  if (v === undefined) return null;
  if (typeof v !== "string") return `summary must be a string (got ${v === null ? "null" : typeof v})`;
  if (v.trim() === "") return "summary is empty — omit it, or describe the result in one line";
  if (/[\r\n\u2028\u2029]/.test(v)) return "summary must be a single line — join the lines, or keep the full output in a log file named by evidence";
  if (v.length > SUMMARY_MAX) return `summary is ${v.length} characters; at most ${SUMMARY_MAX} — shorten it, or keep the full output in a log file named by evidence`;
  return null;
}

/* --------------------------------------------------------- the diagnostic */

export const clip = (s: string, n = 80): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The checkpoint refusal for invalid evidence: the field, the problem, and the way forward. */
export function evidenceRefusal(value: unknown, problem: EvidenceProblem, detail: string): string {
  const shown = typeof value === "string" ? `"${clip(value)}"` : "the value";
  const looksLikeText = typeof value === "string" && problem === "EVIDENCE_MISSING" && /\s/.test(value.trim());
  return (
    `evidence ${shown} ${detail}${looksLikeText ? " (it reads like a description of the result, which belongs in summary)" : ""}. ` +
    "evidence is optional: it names an existing regular file inside the repository that the command wrote (a log or report), never a description. " +
    "Nothing was recorded. If the command has just run and the files it covers have not changed since, retry this same checkpoint now — without evidence " +
    "(put the result text in summary, one line, at most 500 characters) or with the path of a log it already wrote. Do not rerun the command only to fix this field."
  );
}
