/**
 * task-resume.ts
 *
 * ENG-003. The deterministic evidence behind resuming an interrupted `/implement-task`
 * run and reconciling an upstream change: repository snapshots, content fingerprints,
 * the SDLC chain verdict, and the resume verdict itself.
 *
 * This module never reads or writes the task-state file. `scripts/task-state.ts` stays
 * the only component that does (docs/task-state-contract.md, guarantee 4); it passes the
 * record in and persists whatever this module computes. Keeping the two apart means the
 * store has one parser and the evidence has one definition.
 *
 * Every verdict here is a comparison of hashes this module computed itself — of file
 * bytes, of planning-document bodies and sections, of task-row cells. No clock is read,
 * no file timestamp is consulted, and nothing the caller asserts in prose is trusted: a
 * timestamp can move without the content moving, and the content is what the work was
 * built against.
 *
 * It reuses the existing fingerprint infrastructure rather than adding a second one:
 * `fingerprintBody` (SHARED-013) for planning-document bodies, and `splitDocument` for
 * the single definition of where frontmatter ends.
 */

import { withoutBlocksSection } from "./execution-blocks.ts";
import { readFileSync, readdirSync, realpathSync } from "fs";
import { join, isAbsolute, relative, resolve, sep } from "path";
import { createHash } from "crypto";
import { execFileSync } from "child_process";
import { splitDocument, fingerprintBody } from "./migrate-planning-doc.ts";
import { lineEndingForm, matchesSomeLineEndingForm } from "./line-endings.ts";
import { evidenceCredit } from "./validation-evidence.ts";
import { planSection } from "./plan-sections.ts";
import { withoutAssessmentBlock, type ExpectedUpstream } from "./consistency-blocks.ts";
import { contentFingerprint as featureContentFingerprint } from "./feature-approval.ts";

/* --------------------------------------------------------------- hashing */

const sha = (data: Buffer | string): string => `sha256:${createHash("sha256").update(data).digest("hex")}`;

type Bytes = { kind: "file"; buf: Buffer } | { kind: "dir" } | null;

function readBytes(path: string): Bytes {
  try {
    return { kind: "file", buf: readFileSync(path) };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EISDIR") return { kind: "dir" };
    return null;
  }
}

/**
 * The content fingerprint of a file — its raw bytes — or of a directory, as the sorted
 * list of its files' relative paths and fingerprints. `null` means absent. A deleted file
 * therefore has a well-defined value, and "still deleted" matches it.
 */
export function fingerprintFile(path: string): string | null {
  const b = readBytes(path);
  if (b === null) return null;
  if (b.kind === "file") return sha(b.buf);
  const lines: string[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) lines.push(`${relative(path, p).split(sep).join("/")}\0${fingerprintFile(p)}`);
    }
  };
  walk(path);
  return sha(lines.join("\n"));
}

export interface FileHash {
  path: string;
  hash: string | null;
}

export function hashRel(root: string, rel: string): string | null {
  return fingerprintFile(join(root, rel));
}

/** A repository-relative path that stays inside the root, or null. Never persisted absolute. */
export function normalizeRel(root: string, p: string): string | null {
  if (typeof p !== "string" || p.trim() === "") return null;
  const abs = isAbsolute(p) ? p : resolve(root, p);
  const rel = relative(root, abs);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel.split(sep).join("/");
}

/* ----------------------------------------------------------- frontmatter */

export type Frontmatter = Record<string, string | null>;

const NULLISH = new Set(["", "null", "~"]);

/** Flat `key: value` frontmatter through the one shared splitter. Null when there is none. */
export function readFrontmatter(buf: Buffer): Frontmatter | null {
  const split = splitDocument(buf);
  if ("error" in split) return null;
  const out: Frontmatter = {};
  for (const line of split.inner) {
    const m = /^([A-Za-z_][A-Za-z0-9_-]*):(.*)$/.exec(line);
    if (m === null) continue;
    let v = m[2].replace(/\s+#.*$/, "").trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = NULLISH.has(v) ? null : v;
  }
  return out;
}

/* ------------------------------------------------ external-source evidence */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A reference whose authoritative content lives outside the repository. */
export function isExternalRef(ref: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(ref.trim());
}

/**
 * What an external reference points at, independent of how the link was shared. A Figma
 * link is its file key and node — `?m=dev`, `?t=…` share tokens and the file-name slug do
 * not change which design was read. Any other URL is itself, minus its fragment.
 */
export function sourceIdentity(url: string): { kind: "figma" | "generic"; id: string } | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host === "figma.com" || host.endsWith(".figma.com")) {
    const m = /^\/(?:design|file|proto|board|make)\/([A-Za-z0-9]+)/.exec(u.pathname);
    if (m !== null) {
      const node = (u.searchParams.get("node-id") ?? "").replace(/:/g, "-");
      return { kind: "figma", id: `figma:${m[1]}:${node || "root"}` };
    }
  }
  return { kind: "generic", id: `${u.protocol}//${host}${u.port ? `:${u.port}` : ""}${u.pathname}${u.search}` };
}

/**
 * The exact reads that make up the evidence for each kind of external source — always the
 * same set, so a later reading compares like with like. For Figma they are the two reads
 * the normal design step already performs for the linked node: `get_metadata` (the node
 * tree — ids, names, types, geometry) and `get_design_context` (styles, text, layout, the
 * content a design is built from). Screenshots are excluded: rendering is not a stable byte
 * stream. For any other source it is the raw retrieved text as `content`.
 */
export const CANONICAL_PARTS = { figma: ["get_design_context", "get_metadata"], generic: ["content"] } as const;

/**
 * The one canonicalization applied to evidence text: line endings, trailing whitespace,
 * and the query string of every URL inside it. Asset URLs a design read returns are signed
 * per request (`X-Amz-Signature=…`); their path still identifies the asset, so a different
 * asset remains a different design while a re-signed one does not.
 */
export function canonicalizePart(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/, ""))
    .join("\n")
    .trim()
    .replace(/(\bhttps?:\/\/[^\s"'<>()?#]+)\?[^\s"'<>()#]*/g, "$1");
}

export interface EvidenceResult {
  /** `ok` — verified content. `absent` — not read in this invocation. `invalid` — a failed or mismatched read. */
  status: "ok" | "absent" | "invalid";
  fingerprint: string | null;
  detail: string;
}

/**
 * The content fingerprint of an external source, from the evidence the reading step
 * captured: `{ source, parts: [{ name, content }] }`. Anything else in the evidence — a
 * retrieval time, a `lastModified` — is ignored, so no timestamp can make a source look
 * changed or unchanged. Absent or unusable evidence yields no fingerprint at all: an
 * unread source is never reported as unchanged.
 */
export function evidenceFingerprint(evidence: unknown, expectedRef: string): EvidenceResult {
  const fail = (status: "absent" | "invalid", detail: string): EvidenceResult => ({ status, fingerprint: null, detail });
  if (evidence === undefined || evidence === null) return fail("absent", `${expectedRef}: not read in this invocation`);
  if (isObj(evidence) && typeof evidence.error === "string") return fail("invalid", `${expectedRef}: ${evidence.error}`);
  if (!isObj(evidence) || typeof evidence.source !== "string" || !Array.isArray(evidence.parts)) {
    return fail("invalid", `${expectedRef}: evidence must be { source, parts: [{ name, content }] }`);
  }
  const want = sourceIdentity(expectedRef);
  const got = sourceIdentity(evidence.source);
  if (want === null) return fail("invalid", `${expectedRef} is not a URL`);
  if (got === null || got.id !== want.id) return fail("invalid", `evidence was read from ${evidence.source}, not ${expectedRef}`);
  const parts: Array<{ name: string; content: string }> = [];
  for (const p of evidence.parts) {
    if (!isObj(p) || typeof p.name !== "string" || typeof p.content !== "string" || p.content.trim() === "") {
      return fail("invalid", `${expectedRef}: every part needs a name and non-empty content`);
    }
    parts.push({ name: p.name, content: p.content });
  }
  const names = parts.map((p) => p.name).sort();
  const canonical = [...CANONICAL_PARTS[want.kind]];
  if (names.join(",") !== canonical.join(",")) {
    return fail("invalid", `${expectedRef}: evidence parts are [${names.join(", ")}]; a ${want.kind} source requires exactly [${canonical.join(", ")}]`);
  }
  const body = parts
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map((p) => `${p.name}\0${canonicalizePart(p.content)}`)
    .join("\n\0\n");
  return { status: "ok", fingerprint: sha(`source=${want.id}\n${body}`), detail: `${expectedRef}: content verified` };
}

/** Read an evidence file saved by the reading step; a file that cannot be parsed is invalid evidence. */
export function loadEvidenceFile(path: string | undefined): unknown {
  if (path === undefined) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch (e) {
    return { error: `evidence file ${path} could not be read: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/**
 * The content fingerprint of a source specification — generic over where it lives: a
 * repository file is hashed by its raw bytes (no evidence needed); an external URL by the
 * evidence of its content.
 */
export function sourceFingerprint(root: string, ref: string, evidence?: unknown): EvidenceResult {
  if (isExternalRef(ref)) return evidenceFingerprint(evidence, ref);
  const rel = normalizeRel(root, ref);
  const fp = rel === null ? null : hashRel(root, rel);
  return fp === null
    ? { status: "invalid", fingerprint: null, detail: `${ref}: no such file in the repository` }
    : { status: "ok", fingerprint: fp, detail: `${ref}: file content` };
}

/** Evidence the caller supplied for this invocation, keyed by the upstream input it covers. */
export interface ExternalInput {
  design?: unknown;
  requirements?: unknown;
}

/* ------------------------------------------------ design-reference fingerprint */

export const DESIGN_FIELDS = ["design_reference_status", "design_reference_type", "design_reference", "figma_link"] as const;

const norm = (v: unknown): string => (v === null || v === undefined || NULLISH.has(String(v).trim()) ? "" : String(v).trim());

/**
 * The design-reference fingerprint and whether it could be verified: the four carried
 * fields, plus the content of the design actually consumed —
 *
 *   an external reference (a Figma link, a hosted spec)  the evidence fingerprint
 *   a local file or folder in the repository              its bytes
 *   anything else (a named existing screen, none)          the fields alone
 *
 * An external reference with no usable evidence has NO fingerprint: its state is
 * unverifiable, and the attestation gate is the fallback.
 */
export function designReferenceState(root: string, fields: Record<string, unknown>, evidence?: unknown, eol?: "lf" | "crlf"): EvidenceResult {
  // A URL field contributes the identity of what it points at, so a re-shared link to the
  // same node is the same reference while a different file or node is a different one.
  const parts = DESIGN_FIELDS.map((k) => {
    const v = norm(fields[k]);
    return `${k}=${isExternalRef(v) ? (sourceIdentity(v)?.id ?? v) : v}`;
  });
  const external = norm(fields.design_reference_status) === "not_required"
    ? undefined
    : [norm(fields.figma_link), norm(fields.design_reference)].find((v) => v !== "" && isExternalRef(v));
  if (external !== undefined) {
    const r = evidenceFingerprint(evidence, external);
    if (r.fingerprint === null) return r;
    parts.push(`content=${r.fingerprint}`);
    return { status: "ok", fingerprint: sha(parts.join("\n")), detail: r.detail };
  }
  const ref = norm(fields.design_reference);
  if (ref !== "") {
    const rel = normalizeRel(root, ref);
    // DEV-47: `eol` judges a recorded value only — the fingerprint a local design FILE would give written
    // all-LF or all-CRLF (the same text). A folder, and every generated fingerprint, use the bytes as they are.
    const asFile = eol !== undefined && rel !== null ? localFile(root, rel) : null;
    const form = asFile ? lineEndingForm(asFile, eol as "lf" | "crlf") : null;
    const fp = rel === null ? null : asFile ? (form ? sha(form) : null) : hashRel(root, rel);
    if (fp !== null) parts.push(`content=${fp}`);
  }
  return { status: "ok", fingerprint: sha(parts.join("\n")), detail: "design reference: fields and local content" };
}

export function designReferenceFingerprint(root: string, fields: Record<string, unknown>, evidence?: unknown): string | null {
  return designReferenceState(root, fields, evidence).fingerprint;
}

/* ------------------------------------------------------ section fingerprints */

/** GitHub-style heading anchor, so a basis reference reads like the link a human would write. */
export function slugify(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

/**
 * One fingerprint per heading, covering that heading's whole section — up to the next
 * heading at the same or a higher level — so `dd#19-…` covers its subsections and
 * `dd#191-hook` does not see an edit to `dd#192-screen`. Bytes are hashed as they are:
 * there is no normalization to drift from `fingerprintBody`'s.
 */
export function sectionFingerprints(body: string): Record<string, string> {
  const lines = body.split("\n");
  const heads: Array<{ level: number; slug: string; start: number }> = [];
  const seen = new Map<string, number>();
  let fence = false;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) return;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m === null) return;
    const base = slugify(m[2]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    heads.push({ level: m[1].length, slug: n === 0 ? base : `${base}-${n}`, start: i });
  });
  const out: Record<string, string> = {};
  heads.forEach((h, idx) => {
    let end = lines.length;
    for (let j = idx + 1; j < heads.length; j++) {
      if (heads[j].level <= h.level) {
        end = heads[j].start;
        break;
      }
    }
    out[h.slug] = sha(lines.slice(h.start, end).join("\n"));
  });
  return out;
}

/* ------------------------------------------------------------- task rows */

const DEFAULT_COLUMNS = ["id", "description", "platform", "files touched", "depends-on", "size", "acceptance criteria"];

function cells(line: string): string[] {
  let l = line.trim();
  if (l.startsWith("|")) l = l.slice(1);
  if (l.endsWith("|")) l = l.slice(0, -1);
  return l.split("|").map((c) => c.trim().replace(/\s+/g, " "));
}

/** A Bug Work Plan (`work_type: bug`) is bug work's task breakdown. */
export function isBugPlan(fm: Frontmatter | null | undefined): boolean {
  return fm?.work_type === "bug";
}

/**
 * The text whose table rows are tasks. A feature's Task Breakdown is read whole, exactly as
 * before. A Bug Work Plan's tasks are the rows of its `## Tasks` section (cycle 1) and of its
 * `## Fix Cycles` section (`### Cycle n`, n ≥ 2), with HTML comments removed — so neither a
 * table elsewhere in the plan nor the template's commented example cycle is mistaken for one.
 * The rows are still read by the one parser.
 */
export function taskRowsText(markdownIn: string, planType?: "bug"): string {
  // 0.9.6 (scope integrity): a caller that already holds a validated Bug Work Plan passes "bug", so the
  // plan type is the validator's and is never re-decided from a second frontmatter parse of other bytes.
  // 0.9.10 (D1): a feature breakdown is read whole, except its Execution Blocks section — block rows (B1 …)
  // are never task rows. A breakdown without the section reads exactly as before.
  if (planType !== "bug" && !isBugPlan(readFrontmatter(Buffer.from(markdownIn, "utf-8")))) return withoutBlocksSection(markdownIn);
  // DEV-46: the sections are found in the plan's LF form, so a plan checked out with CRLF has the same
  // rows (a row's fingerprint is whitespace-normalised, so it is the same either way).
  const markdown = markdownIn.replace(/\r\n/g, "\n");
  // DEV-47.2: the sections are found by the validator's own heading grammar (plan-sections.ts); a section
  // that is missing or appears more than once has no rows.
  const section = (name: string) => planSection(markdown, name) ?? "";
  return `${section("Tasks")}\n${section("Fix Cycles")}`.replace(/<!--[\s\S]*?-->/g, "");
}

/** The selected row's cells keyed by the breakdown's own header names, lowercased. */
export function rowCells(markdown: string, taskId: string, planType?: "bug"): Record<string, string> | null {
  let columns = DEFAULT_COLUMNS;
  for (const line of taskRowsText(markdown, planType).split("\n")) {
    if (!line.trim().startsWith("|")) continue;
    const c = cells(line);
    if ((c[0] ?? "").toLowerCase() === "id") {
      columns = c.map((x) => x.toLowerCase());
      continue;
    }
    if (c[0] === taskId) {
      const out: Record<string, string> = {};
      columns.forEach((name, i) => (out[name] = c[i] ?? ""));
      return out;
    }
  }
  return null;
}

/** Paths named in a "files touched" cell: backticked tokens, else comma-separated text. */
export function filesFromCell(cell: string | undefined): string[] {
  if (cell === undefined) return [];
  const ticked = [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
  const raw = ticked.length > 0 ? ticked : cell.split(/,|;|<br\s*\/?>/i).map((s) => s.trim());
  return raw.filter((s) => s !== "" && s !== "—" && s !== "-");
}

/* -------------------------------------------------------------------- git */

/**
 * How much git output a helper captures. Node's execFileSync default (1 MiB) is exceeded by
 * `ls-tree -r --full-tree` in repositories with committed iOS Pods/ or vendored SDKs.
 */
export const GIT_MAX_BUFFER = 64 * 1024 * 1024;

/** Why a git invocation produced no output. Carries the git subcommand only — never paths or arguments. */
export interface GitFailure {
  kind: "GIT_OUTPUT_TOO_LARGE" | "GIT_NOT_FOUND" | "GIT_COMMAND_FAILED";
  command: string;
  exitStatus: number | null;
}

export function classifyGitFailure(args: string[], e: unknown): GitFailure {
  let i = 0;
  while (i < args.length && (args[i] === "-C" || args[i] === "-c")) i += 2;
  const command = args[i] ?? "git";
  const err = (e ?? {}) as { code?: unknown; status?: unknown };
  if (err.code === "ENOBUFS") return { kind: "GIT_OUTPUT_TOO_LARGE", command, exitStatus: null };
  if (err.code === "ENOENT") return { kind: "GIT_NOT_FOUND", command, exitStatus: null };
  return { kind: "GIT_COMMAND_FAILED", command, exitStatus: typeof err.status === "number" ? err.status : null };
}

function runGit(root: string, args: string[]): { ok: true; out: Buffer } | { ok: false; failure: GitFailure } {
  try {
    return { ok: true, out: execFileSync("git", ["-C", root, ...args], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: GIT_MAX_BUFFER }) };
  } catch (e) {
    return { ok: false, failure: classifyGitFailure(args, e) };
  }
}

function git(root: string, args: string[]): string | null {
  const r = runGit(root, args);
  return r.ok ? r.out.toString("utf-8") : null;
}

function gitBuf(root: string, args: string[]): Buffer | null {
  const r = runGit(root, args);
  return r.ok ? r.out : null;
}

/** Why the repository's content could not be fingerprinted. */
export type RepositoryReadFailure =
  | GitFailure
  | { kind: "NOT_A_GIT_REPOSITORY"; command: "rev-parse"; exitStatus: number | null }
  | { kind: "HASH_COUNT_MISMATCH"; command: "hash-object"; exitStatus: null };

/** A one-line, path-free explanation of a RepositoryReadFailure, for a stop's `reason`. */
export function describeRepositoryFailure(f: RepositoryReadFailure | undefined): string {
  if (f === undefined) return "";
  switch (f.kind) {
    case "GIT_OUTPUT_TOO_LARGE": return `git ${f.command} output exceeded the ${GIT_MAX_BUFFER / (1024 * 1024)} MiB capture limit`;
    case "GIT_NOT_FOUND": return "the git executable could not be run";
    case "GIT_COMMAND_FAILED": return `git ${f.command} failed${f.exitStatus === null ? "" : ` (exit ${f.exitStatus})`}`;
    case "NOT_A_GIT_REPOSITORY": return "the repository root is not a git repository";
    case "HASH_COUNT_MISMATCH": return "git hash-object returned an unexpected number of ids";
  }
}

export interface GitState {
  available: boolean;
  head: string | null;
  branch: string | null;
  /** Every path git reports modified, added, deleted, renamed or untracked. Sorted. */
  changed: string[];
}

export function gitState(root: string): GitState {
  if (git(root, ["rev-parse", "--is-inside-work-tree"])?.trim() !== "true") {
    return { available: false, head: null, branch: null, changed: [] };
  }
  const head = git(root, ["rev-parse", "-q", "--verify", "HEAD"])?.trim() || null;
  const branch = git(root, ["symbolic-ref", "-q", "--short", "HEAD"])?.trim() || null;
  const status = git(root, ["-c", "core.quotepath=false", "status", "--porcelain=v1", "-z", "--untracked-files=all"]) ?? "";
  const entries = status.split("\0");
  const changed = new Set<string>();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.length < 4) continue;
    changed.add(e.slice(3));
    if (e[0] === "R" || e[0] === "C") {
      if (entries[i + 1]) changed.add(entries[i + 1]);
      i++;
    }
  }
  return { available: true, head, branch, changed: [...changed].sort() };
}

/** The file's fingerprint as committed at `rev`; null when it did not exist there. */
export function hashAtCommit(root: string, rev: string, rel: string): string | null {
  const buf = gitBuf(root, ["cat-file", "blob", `${rev}:${rel}`]);
  return buf === null ? null : sha(buf);
}

function diffNames(root: string, from: string, to: string): string[] | null {
  const out = git(root, ["-c", "core.quotepath=false", "diff", "--name-only", "--no-renames", "-z", from, to]);
  return out === null ? null : out.split("\0").filter(Boolean).sort();
}

function isAncestor(root: string, a: string, b: string): boolean {
  try {
    execFileSync("git", ["-C", root, "merge-base", "--is-ancestor", a, b], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * The repository's content as it is now: every file's git blob id — HEAD's tree overlaid with
 * the working tree's changes (added, modified, untracked; deleted removed) — minus `excluded`.
 * Unlike HEAD, it moves on an uncommitted edit and does NOT move when exactly this content is
 * committed, so it binds "what was reviewed" across the commit that follows a review. Blob
 * ids are git's own (`hash-object` applies the repository's clean filters), so a committed
 * file and the same file uncommitted carry the same id. File modes are not part of it.
 */
export function contentFingerprint(root: string, excluded: (rel: string) => boolean): { available: boolean; head: string | null; fingerprint: string | null; failure?: RepositoryReadFailure } {
  const g = gitState(root);
  if (!g.available) {
    const probe = runGit(root, ["rev-parse", "--is-inside-work-tree"]);
    const failure: RepositoryReadFailure = !probe.ok && probe.failure.kind !== "GIT_COMMAND_FAILED"
      ? probe.failure
      : { kind: "NOT_A_GIT_REPOSITORY", command: "rev-parse", exitStatus: probe.ok ? null : probe.failure.exitStatus };
    return { available: false, head: null, fingerprint: null, failure };
  }
  const blobs = new Map<string, string>();
  if (g.head !== null) {
    const listed = runGit(root, ["-c", "core.quotepath=false", "ls-tree", "-r", "-z", "--full-tree", g.head]);
    if (!listed.ok) return { available: true, head: g.head, fingerprint: null, failure: listed.failure };
    const out = listed.out.toString("utf-8");
    for (const e of out.split("\0")) {
      const m = /^\d+ \w+ ([0-9a-f]+)\t([\s\S]+)$/.exec(e);
      if (m !== null) blobs.set(m[2], m[1]);
    }
  }
  for (const p of g.changed) blobs.delete(p);
  const present = g.changed.filter((p) => readBytes(join(root, p))?.kind === "file");
  if (present.length > 0) {
    const hashed = runGit(root, ["hash-object", "--", ...present]);
    if (!hashed.ok) return { available: true, head: g.head, fingerprint: null, failure: hashed.failure };
    const ids = hashed.out.toString("utf-8").trim().split("\n");
    if (ids.length !== present.length) return { available: true, head: g.head, fingerprint: null, failure: { kind: "HASH_COUNT_MISMATCH", command: "hash-object", exitStatus: null } };
    present.forEach((p, i) => blobs.set(p, ids[i]));
  }
  const entries = [...blobs.entries()].filter(([p]) => !excluded(p)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return { available: true, head: g.head, fingerprint: sha(entries.map(([p, id]) => `${p}\0${id}`).join("\n")) };
}

/** The plugin's own store and its atomic-write temp file — never task work, never external. */
export function isStoreArtifact(rel: string): boolean {
  return /^docs\/tasks\/[^/]+-task-state\.json$/.test(rel) || /^docs\/tasks\/\.[^/]*\.task-state\.tmp$/.test(rel) ||
    // Bug work (Bug Development Flow, Step 5): docs/tasks/bugs/<bug_key>.task-state.json and its temp file.
    /^docs\/tasks\/bugs\/[^/]+\.task-state\.json$/.test(rel) || /^docs\/tasks\/bugs\/\.[^/]*\.task-state\.tmp$/.test(rel) ||
    // Bug Flow UX P0.3: the fix cycle's edit approval (scripts/edit-approval.ts) and its temp file.
    /^docs\/tasks\/bugs\/[^/]+\.cycle-approval\.json$/.test(rel) || /^docs\/tasks\/bugs\/\.[^/]*\.cycle-approval\.tmp$/.test(rel);
}

export interface Baseline {
  gitAvailable: boolean;
  head: string | null;
  branch: string | null;
  /** Dirty and untracked files that existed before the run began, with their content hashes. */
  dirty: FileHash[];
}

export function captureBaseline(root: string, excluded: (rel: string) => boolean): Baseline {
  const g = gitState(root);
  return {
    gitAvailable: g.available,
    head: g.head,
    branch: g.branch,
    dirty: g.changed.filter((p) => !excluded(p)).map((path) => ({ path, hash: hashRel(root, path) })),
  };
}

/* ----------------------------------------------------------- the document chain */

interface Doc {
  rel: string | null;
  abs: string;
  buf: Buffer | null;
  fm: Frontmatter | null;
}

export interface ChainDocs {
  root: string;
  breakdown: Doc;
  analysis: Doc | null;
  dd: Doc | null;
  devPlanRel: string | null;
  /** Evidence supplied for external upstream sources in this invocation, verified against the reference. */
  design: EvidenceResult;
  /** The raw design evidence, so the analysis's own design fields are judged against the same read. */
  designEvidence: unknown;
  requirements: EvidenceResult | null;
}

function loadDoc(root: string, p: string): Doc {
  const abs = isAbsolute(p) ? p : resolve(root, p);
  const b = readBytes(abs);
  const buf = b !== null && b.kind === "file" ? b.buf : null;
  return { rel: normalizeRel(root, abs), abs, buf, fm: buf === null ? null : readFrontmatter(buf) };
}

/** Every upstream document is resolved from the breakdown's own link fields — no filename guessing. */
export function resolveDocs(root: string, breakdownPath: string | undefined, external: ExternalInput = {}): ChainDocs {
  const breakdown = loadDoc(root, breakdownPath ?? "");
  const link = (d: Doc | null, key: string): Doc | null => {
    const v = d?.fm?.[key];
    return v ? loadDoc(root, v) : null;
  };
  const dd = link(breakdown, "dd_link");
  const analysis = link(breakdown, "feature_analysis_link") ?? link(dd, "feature_analysis_link");
  const devPlan = breakdown.fm?.dev_plan_link ? normalizeRel(root, breakdown.fm.dev_plan_link) : null;
  const srcLink = analysis?.fm?.source_link ?? null;
  return {
    root,
    breakdown,
    analysis,
    dd,
    devPlanRel: devPlan,
    design: designReferenceState(root, breakdown.fm ?? {}, external.design),
    designEvidence: external.design,
    requirements: srcLink === null ? null : sourceFingerprint(root, srcLink, external.requirements),
  };
}

/**
 * The upstream artifacts. Their changes are judged by the chain verdict, never by the
 * scope check — a regenerated DD is reconciliation input, not an out-of-scope edit.
 */
export function upstreamArtifacts(docs: ChainDocs): Set<string> {
  const out = new Set<string>();
  for (const d of [docs.breakdown, docs.dd, docs.analysis]) if (d?.rel) out.add(d.rel);
  if (docs.devPlanRel) out.add(docs.devPlanRel);
  const fa = docs.analysis?.fm;
  if (fa?.source_link && !isExternalRef(fa.source_link)) {
    const r = normalizeRel(docs.root, fa.source_link);
    if (r) out.add(r);
  }
  for (const fm of [fa, docs.dd?.fm, docs.breakdown.fm]) {
    const ref = fm?.design_reference;
    if (ref && !isExternalRef(ref)) {
      const r = normalizeRel(docs.root, ref);
      if (r && hashRel(docs.root, r) !== null) out.add(r);
    }
  }
  return out;
}

export type StageName = "feature-analysis" | "dd" | "task-breakdown";
/**
 * `unverifiable`: the input lives outside the repository and its content was not (or could
 * not be) read in this invocation. It is never `current` — nothing was compared — and never
 * `stale` — nothing was shown to change. The attestation gate is the fallback.
 */
export type CheckStatus = "current" | "stale" | "unverifiable" | "unknown";

export interface ChainCheck {
  name: string;
  status: CheckStatus;
  recorded: string | null;
  current: string | null;
  detail: string;
}

export interface StageVerdict {
  stage: StageName;
  /** The one command that regenerates this stage's document. */
  command: string;
  document: string | null;
  /** `pending-upstream`: an earlier stage is stale, so this stage waits for it to be regenerated. */
  status: CheckStatus | "pending-upstream";
  /** This stage's own checks, independent of the stages above it. */
  ownStatus: CheckStatus;
  checks: ChainCheck[];
}

export interface ChainResult {
  stages: StageVerdict[];
  earliestStale: StageVerdict | null;
  /** Every check that could not be verified because an external source was not read. */
  unverifiable: Array<{ stage: StageName; check: string; detail: string }>;
  summary: string;
}

/**
 * DEV-46: the value to compare a recorded fingerprint with — the recorded value itself when it is
 * `fp` of the current bytes in another LF/CRLF form (the same text), otherwise `current` as before.
 */
function sameTextFp(recorded: unknown, buf: Buffer | null | undefined, fp: (b: Buffer) => string | null, current: string | null): string | null {
  return buf && typeof recorded === "string" && recorded !== current && matchesSomeLineEndingForm(recorded, buf, fp) ? recorded : current;
}

/**
 * B3a (document consistency): as sameTextFp, and also when the only change to the upstream body since the
 * value was recorded is ONE added assessment of the Design's current upstream, in the exact grammar of
 * consistency-blocks.ts (B3a corrective amendment, 2026-12-15). Anything else — a malformed, stale,
 * mismatched, duplicate or ambiguous marker, a multi-line rationale, content next to the block — is a
 * change, and regenerate-first applies. `expected` is computed only when that comparison is reached.
 */
function sameTextOrAssessedFp(recorded: unknown, buf: Buffer | null | undefined, fp: (b: Buffer) => string | null, current: string | null, expected: () => ExpectedUpstream | null): string | null {
  const same = sameTextFp(recorded, buf, fp, current);
  if (same === recorded || !buf || typeof recorded !== "string") return same;
  const c = withoutAssessmentBlock(buf, expected());
  return c !== null && (fp(c) === recorded || matchesSomeLineEndingForm(recorded, c, fp)) ? recorded : current;
}

/** The Design's upstream for the assessment exception: its Feature Analysis's current content fingerprint (feature-approval.ts), or null. */
function designUpstream(root: string, dd: Doc | null): ExpectedUpstream | null {
  const link = dd?.fm?.feature_analysis_link;
  if (!link) return null;
  let real = root;
  try { real = realpathSync(root); } catch { return null; }
  const c = featureContentFingerprint(real, "feature-analysis", isAbsolute(link) ? link : resolve(real, link));
  return c.ok ? { kind: "feature-analysis", fingerprint: c.fingerprint } : null;
}

/** DEV-47: the recorded design-reference fingerprint when it names the same local design text with other line endings; else the current one. */
function sameDesignText(root: string, fm: Record<string, unknown> | null | undefined, evidence: unknown, current: string | null): string | null {
  const recorded = fm?.design_reference_fingerprint;
  if (!fm || typeof recorded !== "string" || recorded === current) return current;
  return (["lf", "crlf"] as const).some((eol) => designReferenceState(root, fm, evidence, eol).fingerprint === recorded) ? recorded : current;
}

/** A repository-local source specification's bytes, when it is one regular file (a directory is compared as before). */
function localFile(root: string, ref: string): Buffer | null {
  const rel = normalizeRel(root, ref);
  const b = rel === null ? null : readBytes(join(root, rel));
  return b !== null && b.kind === "file" ? b.buf : null;
}

function compare(name: string, recorded: string | null | undefined, current: string | null, what: string): ChainCheck {
  if (!recorded) {
    return { name, status: "unknown", recorded: null, current, detail: `${what}: not recorded (a document written before this field existed) — unknown, never a mismatch` };
  }
  if (current === null) return { name, status: "stale", recorded, current, detail: `${what}: the recorded input no longer exists` };
  return recorded === current
    ? { name, status: "current", recorded, current, detail: `${what}: unchanged` }
    : { name, status: "stale", recorded, current, detail: `${what}: changed since this document was generated` };
}

function compareDesignFields(down: Doc | null, up: Doc | null): ChainCheck {
  if (!down?.fm || !up?.fm) return { name: "design-fields", status: "unknown", recorded: null, current: null, detail: "design-reference fields: a document is missing" };
  const diff = DESIGN_FIELDS.filter((k) => norm(down.fm?.[k]) !== norm(up.fm?.[k]));
  return diff.length === 0
    ? { name: "design-fields", status: "current", recorded: null, current: null, detail: "design-reference fields: carried verbatim" }
    : { name: "design-fields", status: "stale", recorded: null, current: null, detail: `design-reference fields re-pointed upstream: ${diff.join(", ")}` };
}

const bodyFp = (d: Doc | null): string | null => (d?.buf ? fingerprintBody(d.buf) : null);

function ownStatus(checks: ChainCheck[]): CheckStatus {
  if (checks.some((c) => c.status === "stale")) return "stale";
  if (checks.some((c) => c.status === "unverifiable")) return "unverifiable";
  return checks.some((c) => c.status === "current") ? "current" : "unknown";
}

/**
 * The SDLC chain verdict. Each stage is checked against the stage above it with the
 * fingerprints the stage recorded at generation. The EARLIEST stale stage is the one to
 * rerun; every stage below it is `pending-upstream` — not stale — because whether it
 * must be rerun depends on whether regenerating the stage above actually changes that
 * stage's body. Rerunning it with a byte-identical result leaves everything below current.
 */
export function chainFromDocs(docs: ChainDocs): ChainResult {
  // Bug work has no feature chain. Its upstream is the bug evidence and the approved Bug Work
  // Plan, which scripts/bug-implementation.ts gates before every task (intake is read there,
  // never here); within a run, the plan's sections are basis references like any other.
  if (isBugPlan(docs.breakdown.fm)) {
    return {
      stages: [],
      earliestStale: null,
      unverifiable: [],
      summary: "Upstream chain: Bug Work Plan — its approval and bug-evidence freshness are verified by `scripts/bug-implementation.ts gate` before every bug task; there is no feature chain to check.",
    };
  }
  const { root, analysis: fa, dd, breakdown: tb } = docs;

  const faChecks: ChainCheck[] = [];
  const link = fa?.fm?.source_link ?? null;
  const req = docs.requirements;
  faChecks.push(
    link === null || req === null
      ? { name: "requirements", status: "unknown", recorded: null, current: null, detail: "source specification: none linked (the request was given inline, so the analysis body is the root)" }
      : isExternalRef(link) && req.fingerprint === null && fa?.fm?.source_fingerprint
        ? unverifiable("requirements", fa.fm.source_fingerprint, `source specification ${link}`, req.detail)
        : compare("requirements", fa?.fm?.source_fingerprint, isExternalRef(link) ? req.fingerprint : sameTextFp(fa?.fm?.source_fingerprint, localFile(root, link), sha, req.fingerprint), `source specification ${link}`),
  );
  // The analysis's design fields, verified against the same evidence the breakdown's are:
  // the stage that consumed the design is judged by the design as it is read now.
  const faDesign = fa?.fm ? designReferenceState(root, fa.fm, docs.designEvidence) : null;
  faChecks.push(
    faDesign !== null && faDesign.fingerprint === null && fa?.fm?.design_reference_fingerprint
      ? unverifiable("design-reference", fa.fm.design_reference_fingerprint, "design reference", faDesign.detail)
      : compare("design-reference", fa?.fm?.design_reference_fingerprint, sameDesignText(root, fa?.fm, docs.designEvidence, faDesign?.fingerprint ?? null), "design reference"),
  );

  // DEV-46: a document's recorded source_fingerprint (SHARED-013, generation unchanged) still names the
  // same text when the upstream now has other line endings — only its LF/CRLF forms are tried.
  const ddChecks = [compare("source", dd?.fm?.source_fingerprint, sameTextFp(dd?.fm?.source_fingerprint, fa?.buf, fingerprintBody, bodyFp(fa)), "feature analysis body"), compareDesignFields(dd, fa)];
  const tbChecks = [compare("source", tb.fm?.source_fingerprint, sameTextOrAssessedFp(tb.fm?.source_fingerprint, dd?.buf, fingerprintBody, bodyFp(dd), () => designUpstream(docs.root, dd)), "DD body"), compareDesignFields(tb, dd)];

  const raw: Array<Omit<StageVerdict, "status">> = [
    { stage: "feature-analysis", command: "/analyze-feature", document: fa?.rel ?? null, ownStatus: fa?.fm ? ownStatus(faChecks) : "unknown", checks: faChecks },
    { stage: "dd", command: "/dev-design-start", document: dd?.rel ?? null, ownStatus: dd?.fm ? ownStatus(ddChecks) : "unknown", checks: ddChecks },
    { stage: "task-breakdown", command: "/dev-feature-start", document: tb.rel, ownStatus: tb.fm ? ownStatus(tbChecks) : "unknown", checks: tbChecks },
  ];

  let earliest: StageVerdict | null = null;
  const stages: StageVerdict[] = raw.map((s) => {
    const v: StageVerdict = { ...s, status: earliest === null ? s.ownStatus : "pending-upstream" };
    if (earliest === null && s.ownStatus === "stale") earliest = v;
    return v;
  });
  const e = earliest as StageVerdict | null;
  const unver = stages.flatMap((st) => st.checks.filter((c) => c.status === "unverifiable").map((c) => ({ stage: st.stage, check: c.name, detail: c.detail })));
  const unverNote = unver.length > 0
    ? ` Unverifiable (external content not read — re-read it, or fall back to attestation): ${unver.map((u) => u.detail).join("; ")}.`
    : "";
  return {
    stages,
    earliestStale: e,
    unverifiable: unver,
    summary:
      (e === null
        ? unver.length > 0
          ? "Upstream chain: no stage is known to be stale, but it is not verified."
          : "Upstream chain: current — no stage needs regenerating."
        : `Upstream chain: ${e.stage} is the earliest stale stage (${e.checks.filter((c) => c.status === "stale").map((c) => c.detail).join("; ")}). Rerun ${e.command}; stages below it wait for its result.`) + unverNote,
  };
}

function unverifiable(name: string, recorded: string, what: string, why: string): ChainCheck {
  return { name, status: "unverifiable", recorded, current: null, detail: `${what}: unverifiable — ${why}` };
}

export function chainStatus(root: string, breakdownPath: string, external: ExternalInput = {}): ChainResult {
  return chainFromDocs(resolveDocs(root, breakdownPath, external));
}

/* ------------------------------------------------------------------ basis */

/**
 * Every basis reference a checkpoint or validation may cite, with its current hash:
 *
 *   row, row:<column>          the task row, or one of its cells
 *   dd, dd#<anchor>            the DD body, or one section of it
 *   analysis, analysis#<anchor>
 *   breakdown                  the Task Breakdown body
 *   requirements, design       the source specification and the design reference
 *   probe:<name>               the latest recorded output of a toolchain probe
 */
export function currentBasis(
  docs: ChainDocs,
  taskId: string,
  rowFingerprint: string | null,
  probes: ProbeRecord[] = [],
): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  out.row = rowFingerprint;
  const text = docs.breakdown.buf?.toString("utf-8") ?? "";
  const row = rowCells(text, taskId);
  if (row !== null) for (const [k, v] of Object.entries(row)) out[`row:${k}`] = sha(v);
  for (const [key, doc] of [["dd", docs.dd], ["analysis", docs.analysis]] as const) {
    if (!doc?.buf) continue;
    out[key] = fingerprintBody(doc.buf);
    const split = splitDocument(doc.buf);
    const body = "error" in split ? doc.buf.toString("utf-8") : split.body.toString("utf-8");
    for (const [slug, fp] of Object.entries(sectionFingerprints(body))) out[`${key}#${slug}`] = fp;
  }
  out.breakdown = bodyFp(docs.breakdown);
  // Bug work: the Bug Work Plan's body and each of its sections (`plan#root-cause`,
  // `plan#fix-design`, …), and the bug evidence the plan was approved for.
  if (isBugPlan(docs.breakdown.fm) && docs.breakdown.buf) {
    out.plan = bodyFp(docs.breakdown);
    const split = splitDocument(docs.breakdown.buf);
    if (!("error" in split)) for (const [slug, fp] of Object.entries(sectionFingerprints(split.body.toString("utf-8")))) out[`plan#${slug}`] = fp;
    out.evidence = docs.breakdown.fm?.bug_evidence_fingerprint ?? null;
  }
  out.requirements = docs.requirements?.fingerprint ?? null;
  out.design = docs.breakdown.fm ? docs.design.fingerprint : null;
  for (const p of latestProbes(probes)) out[`probe:${p.name}`] = p.outputFingerprint;
  return out;
}

/**
 * DEV-47: the basis as it would be computed if every upstream document were written with other line
 * endings — all-LF, then all-CRLF — the same text, nothing else. A recorded basis value computed when a
 * document had other line endings (a run begun on macOS, resumed on a Windows `core.autocrlf` checkout,
 * or the other way round) equals that reference's value in one of these forms. A changed text never
 * does: every form reads, CRLF as LF, exactly as the current document. Never used to record a basis —
 * a checkpoint records `currentBasis` — only to judge one (`basisHolds`). External evidence, the design
 * fields and probe outputs are not files in the checkout, and keep their values.
 */
export function basisLineEndingForms(
  docs: ChainDocs,
  taskId: string,
  rowFingerprint: string | null,
  probes: ProbeRecord[] = [],
): Array<Record<string, string | null>> {
  const out: Array<Record<string, string | null>> = [];
  for (const eol of ["lf", "crlf"] as const) {
    const swap = (d: Doc | null): Doc | null => (d?.buf ? { ...d, buf: lineEndingForm(d.buf, eol) } : d);
    const swapped: ChainDocs = { ...docs, breakdown: swap(docs.breakdown) as Doc, dd: swap(docs.dd), analysis: swap(docs.analysis) };
    const form = currentBasis(swapped, taskId, rowFingerprint, probes);
    // A repository-local source specification is a file in the checkout too.
    const src = docs.analysis?.fm?.source_link;
    const local = typeof src === "string" && docs.requirements?.fingerprint && !isExternalRef(src) ? localFile(docs.root, src) : null;
    if (local) { const f = lineEndingForm(local, eol); form.requirements = f ? sha(f) : null; }
    if (docs.breakdown.fm) form.design = designReferenceState(docs.root, docs.breakdown.fm, docs.designEvidence, eol).fingerprint;
    out.push(form);
  }
  return out;
}

/** Whether a recorded basis value still holds: the current value, or that reference's value in another line-ending form of the same text (DEV-47). */
export function basisHolds(ref: string, recorded: string | null, now: Record<string, string | null>, forms: Array<Record<string, string | null>> = []): boolean {
  if (now[ref] === recorded) return true;
  return typeof recorded === "string" && forms.some((f) => f[ref] === recorded);
}

/**
 * Basis references whose current value is missing only because an external source was not
 * read — distinct from a reference that moved or no longer exists.
 */
export function unverifiableRefs(docs: ChainDocs): Set<string> {
  const out = new Set<string>();
  if (docs.breakdown.fm && docs.design.fingerprint === null) out.add("design");
  if (docs.requirements !== null && docs.requirements.fingerprint === null && isExternalRef(docs.analysis?.fm?.source_link ?? "")) out.add("requirements");
  return out;
}

/** The inputs a run records at its start, so a later resume can name exactly what moved. */
export const UPSTREAM_KEYS = ["requirements", "design", "analysis", "dd", "breakdown", "row"] as const;
/** Bug work's additional upstream inputs, recorded only for a run on a Bug Work Plan. */
export const BUG_UPSTREAM_KEYS = ["plan", "evidence"] as const;

/* -------------------------------------------------------- execution records */

export interface PlanStep {
  id: string;
  description: string;
  files: string[];
  basis: string[];
}

export interface Plan {
  expectedFiles: string[];
  steps: PlanStep[];
}

export interface StepCheckpoint {
  seq: number;
  stepId: string;
  /** The step's definition when it completed. A re-plan that redefines the step invalidates it. */
  stepFingerprint: string;
  files: FileHash[];
  basis: Record<string, string | null>;
}

export interface ValidationRecord {
  seq: number;
  kind: "validation" | "developer-test";
  command: string;
  result: "pass" | "fail";
  exitCode: number | null;
  covers: FileHash[];
  basis: Record<string, string | null>;
  /**
   * The optional supporting file, content-bound when recorded. Since 0.9.5 (DEV-23) the hash is
   * never null; a null hash is a record written before 0.9.5 (validation-evidence.ts evidenceCredit).
   */
  evidence: { path: string; hash: string | null } | null;
  /** DEV-23: informational one-line text about the result. Never evidence, never proof, never freshness. */
  summary?: string;
}

export interface ProbeRecord {
  seq: number;
  name: string;
  command: string;
  output: string;
  outputFingerprint: string;
}

export interface ReviewRecord {
  seq: number;
  completed: string[];
  findings: string[];
  covers: FileHash[];
}

export interface ExecutionContext {
  platform: string | null;
  deviceType: string | null;
  accessibility: { applicable: boolean; reason: string | null; standardIds?: string[] } | null;
  designAttestation: string | null;
}

export interface DeveloperTestingCheckpoint {
  seq: number;
  developerTesting: {
    framework: string | null;
    required: boolean;
    testsChanged: string[];
    justification: string | null;
    runs: Array<{ command: string; result: "pass" | "fail" }>;
    notRunReason: string | null;
  };
  verificationDebt: unknown[];
}

export interface ExecutionBlock {
  runId: string;
  baseline: Baseline;
  context: ExecutionContext;
  upstream: Record<string, string | null>;
  /** The row's "files touched" when the run began. */
  expectedFiles: string[];
  plan: Plan | null;
  checkpoints: StepCheckpoint[];
  validations: ValidationRecord[];
  probes: ProbeRecord[];
  developerTesting: DeveloperTestingCheckpoint | null;
  review: ReviewRecord | null;
  /** Monotonic per-run counter: ordering without a clock. */
  seq: number;
  resumes: number;
  restartedFrom: string | null;
  /** Null while the run is active; the terminal state (or `abandoned`) once it is not. */
  outcome: string | null;
  /** B3b (feature work only): the Task Breakdown the run was authorised against — feature-execution.ts. Absent on older runs. */
  planning?: { breakdown: string };
}

export function stepFingerprint(s: PlanStep): string {
  return sha(JSON.stringify({ id: s.id, description: s.description, files: [...s.files].sort(), basis: [...s.basis].sort() }));
}

export function latestProbes(probes: ProbeRecord[]): ProbeRecord[] {
  const by = new Map<string, ProbeRecord>();
  for (const p of probes) if ((by.get(p.name)?.seq ?? -1) < p.seq) by.set(p.name, p);
  return [...by.values()].sort((a, b) => a.seq - b.seq);
}

export function latestValidations(vs: ValidationRecord[]): ValidationRecord[] {
  const by = new Map<string, ValidationRecord>();
  for (const v of vs) {
    const k = `${v.kind}\0${v.command}`;
    if ((by.get(k)?.seq ?? -1) < v.seq) by.set(k, v);
  }
  return [...by.values()].sort((a, b) => a.seq - b.seq);
}

/** Files the task owns: named by the row, the plan, a checkpoint, or the developer-testing decision. */
export function taskOwnedFiles(ex: ExecutionBlock, currentRowFiles: string[], excluded: (rel: string) => boolean): string[] {
  const out = new Set<string>([...ex.expectedFiles, ...currentRowFiles]);
  for (const f of ex.plan?.expectedFiles ?? []) out.add(f);
  for (const s of ex.plan?.steps ?? []) for (const f of s.files) out.add(f);
  for (const c of ex.checkpoints) for (const f of c.files) out.add(f.path);
  for (const f of ex.developerTesting?.developerTesting.testsChanged ?? []) out.add(f);
  return [...out].filter((p) => !excluded(p)).sort();
}

/**
 * Why a recorded file snapshot or basis no longer holds (`changed`), and which basis
 * references cannot be judged at all because their external source was not read
 * (`unverified`). Both empty: it still holds. An unverified reference is never counted as
 * unchanged.
 */
function drift(
  root: string,
  files: FileHash[],
  basis: Record<string, string | null>,
  now: Record<string, string | null>,
  unver: Set<string> = new Set(),
  forms: Array<Record<string, string | null>> = [],
): { changed: string[]; unverified: string[] } {
  const changed: string[] = [];
  const unverified: string[] = [];
  for (const f of files) {
    const cur = hashRel(root, f.path);
    if (cur !== f.hash) changed.push(`${f.path} changed since it was recorded`);
  }
  for (const [ref, h] of Object.entries(basis)) {
    if (unver.has(ref) && now[ref] === null) unverified.push(ref);
    else if (!(ref in now)) changed.push(`basis ${ref} no longer exists`);
    else if (!basisHolds(ref, h, now, forms)) changed.push(`basis ${ref} changed`);
  }
  return { changed, unverified };
}

export interface ValidationVerdict {
  record: ValidationRecord;
  /** True only when every file and basis reference was verified unchanged. */
  valid: boolean;
  reasons: string[];
  /** Basis references that could not be verified; the result is neither carried nor rerun. */
  unverified: string[];
  /** DEV-23: legacy evidence credited as no evidence. Informational; never makes a result valid. */
  warnings: string[];
}

/** Part D: a result is reusable only while its files AND its planning basis are unchanged. */
export function validationVerdicts(
  root: string,
  ex: ExecutionBlock,
  now: Record<string, string | null>,
  unver: Set<string> = new Set(),
  forms: Array<Record<string, string | null>> = [],
): ValidationVerdict[] {
  return latestValidations(ex.validations).map((v) => {
    const d = drift(root, v.covers, v.basis, now, unver, forms);
    const reasons = [...d.changed, ...d.unverified.map((r) => `basis ${r} is unverifiable: its external source was not read`)];
    // DEV-23: the evidence is judged by the same rule the checkpoint applied, and must be the same bytes.
    const ev = evidenceCredit(root, v.evidence);
    const warnings: string[] = [];
    if (ev.kind === "invalid") reasons.push(ev.reason);
    else if (ev.kind === "legacy-unbound") warnings.push(ev.warning);
    return { record: v, valid: reasons.length === 0, reasons, unverified: d.unverified, warnings };
  });
}

/* ---------------------------------------------------------- resume verdict */

export type FileClassName =
  | "matches-checkpoint"
  | "changed-after-checkpoint"
  | "expected-untouched"
  | "partial"
  | "preexisting-unchanged"
  | "outside-scope";

export interface FileClass {
  path: string;
  class: FileClassName;
  /** The checkpoint step for a checkpointed file, or the unfinished step that owns partial work. */
  stepId: string | null;
  recorded: string | null;
  current: string | null;
}

export interface Mismatch {
  kind: "head" | "branch" | "git" | "outside-scope" | "preexisting-changed";
  path: string | null;
  expected: string | null;
  actual: string | null;
  detail: string;
}

export type ResumeStatus = "no-active-run" | "resume" | "reconcile-upstream" | "restart" | "hard-stop";

export interface ResumeVerdict {
  status: ResumeStatus;
  taskId: string;
  runId: string | null;
  attempt: number | null;
  reasons: string[];
  mismatches: Mismatch[];
  files: FileClass[];
  checkpoints: {
    valid: string[];
    invalidated: Array<{ stepId: string; reason: string }>;
    /** Completed steps whose basis cites an external source that was not read: not redone, not verified. */
    unverified: Array<{ stepId: string; refs: string[] }>;
  };
  nextStep: { kind: "plan" | "step" | "validation" | "developer-testing" | "review" | "report"; stepId: string | null };
  partialFiles: string[];
  validations: {
    carried: Array<{ seq: number; command: string; kind: string; result: string }>;
    rerun: Array<{ seq: number; command: string; kind: string; reason: string }>;
    unverified: Array<{ seq: number; command: string; kind: string; refs: string[] }>;
    /** DEV-23: legacy evidence that is not credited (the validation itself is judged as usual). */
    warnings: Array<{ seq: number; command: string; kind: string; warning: string }>;
  };
  developerTesting: { block: DeveloperTestingCheckpoint["developerTesting"]; verificationDebt: unknown[]; runs: Array<{ command: string; result: string; valid: boolean }> } | null;
  review: { completed: string[]; valid: boolean } | null;
  upstream: ChainResult;
  upstreamChanged: string[];
  /** Upstream inputs that could not be verified in this invocation: re-read them, or attest. */
  unverified: string[];
  context: ExecutionContext | null;
  summary: string;
}

export interface EvaluateInput {
  root: string;
  taskId: string;
  state: string | null;
  runId: string | null;
  attempt: number | null;
  execution: ExecutionBlock | null;
  rowFingerprint: string | null;
  breakdownPath: string;
  /** Evidence for external upstream sources, read in this invocation. */
  external?: ExternalInput;
}

/**
 * The resume verdict, in precedence order:
 *
 *   hard-stop           the repository no longer matches the recorded run and the
 *                       difference is not attributable to the run itself
 *   restart             nothing recorded can be verified (a legacy record), or the
 *                       platform / device type changed — the one upstream change that
 *                       genuinely invalidates everything written
 *   reconcile-upstream  a planning stage is stale; rerun the earliest one first
 *   resume              consistent: continue the same run from `nextStep`
 */
export function evaluateExecution(input: EvaluateInput): ResumeVerdict {
  const { root, taskId, execution: ex } = input;
  const docs = resolveDocs(root, input.breakdownPath, input.external);
  const upstream = chainFromDocs(docs);
  const unver = unverifiableRefs(docs);
  const verdict: ResumeVerdict = {
    status: "resume",
    taskId,
    runId: input.runId,
    attempt: input.attempt,
    reasons: [],
    mismatches: [],
    files: [],
    checkpoints: { valid: [], invalidated: [], unverified: [] },
    nextStep: { kind: "plan", stepId: null },
    partialFiles: [],
    validations: { carried: [], rerun: [], unverified: [], warnings: [] },
    developerTesting: null,
    review: null,
    upstream,
    upstreamChanged: [],
    unverified: [...unver].sort(),
    context: ex?.context ?? null,
    summary: "",
  };
  const finish = (status: ResumeStatus, why: string[]): ResumeVerdict => {
    verdict.status = status;
    verdict.reasons.push(...why);
    verdict.summary = `Resume verdict for ${taskId}${input.runId ? ` (${input.runId})` : ""}: ${status}${verdict.reasons.length ? ` — ${verdict.reasons.join("; ")}` : ""}.`;
    return verdict;
  };

  if (input.state !== "in-progress") return finish("no-active-run", [`the task is ${input.state ?? "unrecorded"}, not in-progress`]);
  if (ex === null) {
    return finish("restart", ["legacy in-progress record: it carries no execution block, so there is nothing to verify and nothing to resume"]);
  }

  const artifacts = upstreamArtifacts(docs);
  const excluded = (p: string): boolean => artifacts.has(p) || isStoreArtifact(p);
  const bdText = docs.breakdown.buf?.toString("utf-8") ?? "";
  const row = rowCells(bdText, taskId);
  const rowFiles = filesFromCell(row?.["files touched"]).map((f) => normalizeRel(root, f)).filter((f): f is string => f !== null);
  const now = currentBasis(docs, taskId, input.rowFingerprint, ex.probes);
  const forms = basisLineEndingForms(docs, taskId, input.rowFingerprint, ex.probes);
  // Only a verified value on both sides can show movement; an unread source is `unverified`, not moved.
  verdict.upstreamChanged = [...UPSTREAM_KEYS, ...BUG_UPSTREAM_KEYS].filter((k) => k in ex.upstream && ex.upstream[k] !== null && now[k] !== null && !basisHolds(k, ex.upstream[k], now, forms));

  /* 1. git: HEAD and branch */
  const g = gitState(root);
  const base = ex.baseline;
  let headMoved = false;
  if (base.gitAvailable) {
    if (!g.available) {
      verdict.mismatches.push({ kind: "git", path: null, expected: base.head, actual: null, detail: "the run began in a git repository and git state can no longer be read" });
    } else {
      if (g.branch !== base.branch) {
        verdict.mismatches.push({ kind: "branch", path: null, expected: base.branch, actual: g.branch, detail: `branch is ${g.branch ?? "(detached)"}, the run began on ${base.branch ?? "(detached)"}` });
      }
      if (g.head !== base.head) {
        headMoved = true;
        const names = base.head && g.head && isAncestor(root, base.head, g.head) ? diffNames(root, base.head, g.head) : null;
        const foreign = names?.filter((p) => !excluded(p)) ?? null;
        if (foreign === null) {
          verdict.mismatches.push({ kind: "head", path: null, expected: base.head, actual: g.head, detail: `HEAD moved from ${base.head} to ${g.head}, which is not a descendant of the run's baseline` });
        } else if (foreign.length > 0) {
          verdict.mismatches.push({ kind: "head", path: null, expected: base.head, actual: g.head, detail: `HEAD moved from ${base.head} to ${g.head} with commits touching files outside the upstream artifacts: ${foreign.join(", ")}` });
        }
      }
    }
  } else {
    verdict.reasons.push("the run began outside git: task-owned files are verified by hash, but out-of-scope changes cannot be enumerated");
  }

  const owned = taskOwnedFiles(ex, rowFiles, excluded);
  const ownedSet = new Set(owned);
  const dirtyAt = new Map(base.dirty.map((d) => [d.path, d.hash]));
  const baselineHash = (p: string): string | null | undefined =>
    dirtyAt.has(p) ? (dirtyAt.get(p) ?? null) : base.gitAvailable && base.head ? hashAtCommit(root, base.head, p) : undefined;

  /* 2. the developer's pre-existing work must be exactly as it was */
  for (const d of base.dirty) {
    if (ownedSet.has(d.path) || excluded(d.path)) continue;
    const cur = hashRel(root, d.path);
    if (cur === d.hash) verdict.files.push({ path: d.path, class: "preexisting-unchanged", stepId: null, recorded: d.hash, current: cur });
    else verdict.mismatches.push({ kind: "preexisting-changed", path: d.path, expected: d.hash, actual: cur, detail: `${d.path} was already modified before the run and has changed since` });
  }

  /* 3. nothing outside the task's scope may have changed */
  if (g.available) {
    const changedNow = new Set(g.changed);
    if (headMoved && base.head && g.head) for (const p of diffNames(root, base.head, g.head) ?? []) changedNow.add(p);
    for (const p of [...changedNow].sort()) {
      if (excluded(p) || ownedSet.has(p) || dirtyAt.has(p)) continue;
      const cur = hashRel(root, p);
      const was = base.head ? hashAtCommit(root, base.head, p) : null;
      if (cur === was) continue;
      verdict.files.push({ path: p, class: "outside-scope", stepId: null, recorded: was, current: cur });
      verdict.mismatches.push({ kind: "outside-scope", path: p, expected: was, actual: cur, detail: `${p} changed and is not owned by this task` });
    }
  }

  /* 4. checkpoints: planning basis and step definition */
  const plan = ex.plan;
  const steps = plan?.steps ?? [];
  const latestCp = new Map<string, StepCheckpoint>();
  for (const c of ex.checkpoints) if ((latestCp.get(c.stepId)?.seq ?? -1) < c.seq) latestCp.set(c.stepId, c);
  const invalid = new Map<string, string>();
  const done = new Set<string>();
  const unverifiedSteps = new Map<string, string[]>();
  for (const s of steps) {
    const c = latestCp.get(s.id);
    if (c === undefined) continue;
    if (c.stepFingerprint !== stepFingerprint(s)) {
      invalid.set(s.id, "the step was redefined by a later plan");
      continue;
    }
    const d = drift(root, [], c.basis, now, unver, forms);
    if (d.changed.length > 0) invalid.set(s.id, d.changed.join("; "));
    else {
      // Done either way — an unverified step is not redone — but never reported valid.
      done.add(s.id);
      if (d.unverified.length > 0) unverifiedSteps.set(s.id, d.unverified);
    }
  }
  const stepIndex = new Map(steps.map((s, i) => [s.id, i]));
  const ownerAfter = (p: string, after: number): string | null =>
    steps.find((s, i) => i > after && !done.has(s.id) && s.files.includes(p))?.id ?? null;

  /* 5. file classes (Part E) */
  for (const p of owned) {
    const cur = hashRel(root, p);
    let last: { stepId: string; seq: number; hash: string | null } | null = null;
    for (const c of ex.checkpoints) {
      const f = c.files.find((x) => x.path === p);
      if (f && (last === null || c.seq > last.seq)) last = { stepId: c.stepId, seq: c.seq, hash: f.hash };
    }
    if (last !== null) {
      if (cur === last.hash) {
        verdict.files.push({ path: p, class: "matches-checkpoint", stepId: last.stepId, recorded: last.hash, current: cur });
        continue;
      }
      verdict.files.push({ path: p, class: "changed-after-checkpoint", stepId: last.stepId, recorded: last.hash, current: cur });
      verdict.partialFiles.push(p);
      const owner = ownerAfter(p, stepIndex.get(last.stepId) ?? -1);
      if (owner === null && done.has(last.stepId)) {
        done.delete(last.stepId);
        invalid.set(last.stepId, `${p} changed after this step's checkpoint`);
      }
      continue;
    }
    const was = baselineHash(p);
    if (was !== undefined && cur === was) {
      verdict.files.push({ path: p, class: "expected-untouched", stepId: null, recorded: was, current: cur });
    } else {
      verdict.files.push({ path: p, class: "partial", stepId: ownerAfter(p, -1), recorded: was ?? null, current: cur });
      verdict.partialFiles.push(p);
    }
  }
  verdict.files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  verdict.partialFiles.sort();
  verdict.checkpoints.valid = steps.filter((s) => done.has(s.id) && !unverifiedSteps.has(s.id)).map((s) => s.id);
  verdict.checkpoints.unverified = steps
    .filter((s) => done.has(s.id) && unverifiedSteps.has(s.id))
    .map((s) => ({ stepId: s.id, refs: unverifiedSteps.get(s.id) ?? [] }));
  verdict.checkpoints.invalidated = steps.filter((s) => invalid.has(s.id)).map((s) => ({ stepId: s.id, reason: invalid.get(s.id) ?? "" }));

  /* 6. validations, developer testing, self-review (Part D) */
  const vv = validationVerdicts(root, ex, now, unver, forms);
  for (const v of vv) {
    const r = v.record;
    for (const w of v.warnings) verdict.validations.warnings.push({ seq: r.seq, command: r.command, kind: r.kind, warning: w });
    if (v.valid) verdict.validations.carried.push({ seq: r.seq, command: r.command, kind: r.kind, result: r.result });
    else if (v.reasons.length === v.unverified.length) {
      verdict.validations.unverified.push({ seq: r.seq, command: r.command, kind: r.kind, refs: v.unverified });
    } else verdict.validations.rerun.push({ seq: r.seq, command: r.command, kind: r.kind, reason: v.reasons.join("; ") });
  }
  if (ex.developerTesting !== null) {
    const dt = ex.developerTesting.developerTesting;
    verdict.developerTesting = {
      block: dt,
      verificationDebt: ex.developerTesting.verificationDebt,
      runs: dt.runs.map((run) => ({
        ...run,
        valid: vv.some((v) => v.valid && v.record.command === run.command && v.record.result === run.result),
      })),
    };
  }
  if (ex.review !== null) {
    verdict.review = { completed: ex.review.completed, valid: drift(root, ex.review.covers, {}, now).changed.length === 0 };
  }

  const firstOpen = steps.find((s) => !done.has(s.id));
  verdict.nextStep =
    plan === null
      ? { kind: "plan", stepId: null }
      : firstOpen !== undefined
        ? { kind: "step", stepId: firstOpen.id }
        : verdict.validations.rerun.length > 0 || vv.length === 0
          ? { kind: "validation", stepId: null }
          : verdict.developerTesting === null || verdict.developerTesting.runs.some((r) => !r.valid)
            ? { kind: "developer-testing", stepId: null }
            : verdict.review === null || !verdict.review.valid
              ? { kind: "review", stepId: null }
              : { kind: "report", stepId: null };

  /* 7. the status, in precedence order */
  if (verdict.mismatches.length > 0) return finish("hard-stop", verdict.mismatches.map((m) => m.detail));
  const platformNow = row?.platform || docs.breakdown.fm?.platform || null;
  if (ex.context.platform && platformNow && platformNow !== ex.context.platform) {
    return finish("restart", [`the task's platform changed from ${ex.context.platform} to ${platformNow}; nothing written for the old platform can be reconciled`]);
  }
  const deviceNow = docs.breakdown.fm?.device_type ?? null;
  if (ex.context.deviceType && deviceNow && deviceNow !== ex.context.deviceType) {
    return finish("restart", [`device_type changed from ${ex.context.deviceType} to ${deviceNow}`]);
  }
  if (upstream.earliestStale !== null) {
    return finish("reconcile-upstream", [upstream.summary]);
  }
  const why: string[] = [];
  if (verdict.unverified.length > 0) {
    why.push(`unverifiable upstream input(s): ${verdict.unverified.join(", ")} — re-read the external source and pass its evidence, or fall back to the developer's attestation; work citing it is neither redone nor treated as verified`);
  }
  if (verdict.upstreamChanged.length > 0) why.push(`upstream inputs moved since the run began and the chain is current again: ${verdict.upstreamChanged.join(", ")}`);
  if (verdict.checkpoints.invalidated.length > 0) why.push(`invalidated checkpoints: ${verdict.checkpoints.invalidated.map((i) => i.stepId).join(", ")}`);
  why.push(`next: ${verdict.nextStep.kind}${verdict.nextStep.stepId ? ` ${verdict.nextStep.stepId}` : ""}`);
  return finish("resume", why);
}

/** Task-owned files whose current content differs from the run's baseline — what an abandoned run leaves behind. */
export function changedSinceBaseline(root: string, ex: ExecutionBlock, owned: string[]): string[] {
  const dirtyAt = new Map(ex.baseline.dirty.map((d) => [d.path, d.hash]));
  return owned.filter((p) => {
    const was = dirtyAt.has(p)
      ? (dirtyAt.get(p) ?? null)
      : ex.baseline.gitAvailable && ex.baseline.head
        ? hashAtCommit(root, ex.baseline.head, p)
        : null;
    return hashRel(root, p) !== was;
  });
}
