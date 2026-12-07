/**
 * bug-disposition.ts
 *
 * The bug's lifecycle record (DEV-22): docs/bugs/<bug_key>/bug-disposition.json, an append-only
 * chain of human-authorised lifecycle events. Absent, a bug is active — exactly the behaviour of
 * every bug before 0.9.5. Only scripts/bug-transition.ts writes it, under the bug's lock.
 *
 *   { schema: 1, bug_key, events: [ { seq, type, prev, state, params, token, by, reason, fp } ] }
 *
 *   seq     1, 2, … with no gap.
 *   prev    the previous event's fp (null for the first).
 *   fp      sha256 over the canonical JSON of the event without fp.
 *   state   what the event was bound to (fix cycle, recorded plan approval, task-state fingerprint …).
 *   token   the transition token the human's decision was given for (bug-transition.ts).
 *
 * Event types and the lifecycle they produce:
 *
 *   closed               active|reactivated → closed. params.kind: cancelled | abandoned | superseded
 *                        (superseded names params.superseded_by).
 *   reactivated          closed (cancelled | abandoned) → reactivated. A superseded bug stays closed.
 *   transferred          closed → closed: work handed to an active bug (bug-claims.ts validates it).
 *   residual-released    closed → closed: the narrow shared-file attestation (bug-claims.ts).
 *   history-unverified   active|reactivated: the approved history could not be recovered.
 *   approved-restored    active|reactivated: verified approved content was restored over edits.
 *
 * Integrity: a broken fp, prev or seq, a foreign bug_key, an unknown event or an illegal order is
 * `invalid`, and every gate fails closed. The chain detects accidental corruption and inconsistent
 * history; it does not prove that a human — rather than a tool — made the decisions it records.
 *
 * A record that existed and is gone must not silently make closed work active again. It is
 * `missing` (fail closed) when the record is absent but its existence is established by:
 *   - the plan's `lifecycle_record` frontmatter marker (written with the first event);
 *   - the record in HEAD's tree;
 *   - the record in the index.
 * A record that was never committed, on a plan whose marker was never written or was removed with
 * it, cannot be told from no record at all — that case is documented, not detected.
 *
 * A record that is present must extend the copies in HEAD and the index (an earlier valid prefix
 * put back in place of a longer committed or staged chain is `invalid`). A chain that was never
 * committed or staged can be rolled back to an earlier prefix undetected (documented limitation).
 */

import { execFileSync } from "child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "fs";
import { join, relative, sep } from "path";
import { createHash } from "crypto";
import { canonical } from "./qa-release-gate.ts";
import { readFrontmatter, splitDocument, splitValueAndComment } from "./migrate-planning-doc.ts";

export const DISPOSITION_SCHEMA = 1;
export const MARKER_FIELD = "lifecycle_record";
export const EVENT_TYPES = ["closed", "reactivated", "transferred", "residual-released", "history-unverified", "approved-restored"] as const;
export const CLOSE_KINDS = ["cancelled", "abandoned", "superseded"] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export type LifecycleState = "active" | "closed" | "reactivated";

export interface DispositionEvent {
  seq: number;
  type: EventType;
  prev: string | null;
  state: Record<string, unknown>;
  params: Record<string, unknown>;
  token: string;
  by: string;
  reason: string;
  fp: string;
}
export interface DispositionFile {
  schema: number;
  bug_key: string;
  events: DispositionEvent[];
}

export type Disposition =
  | { status: "none"; state: "active"; path: string; head: null; events: []; bytes: null }
  | { status: "missing"; state: null; path: string; head: null; events: []; bytes: null; evidence: string[]; reason: string }
  | { status: "invalid"; state: null; path: string; head: null; events: []; bytes: Buffer | null; reason: string }
  | {
      status: "valid";
      state: LifecycleState;
      path: string;
      head: string;
      events: DispositionEvent[];
      bytes: Buffer;
      /** The event that closed the bug (the latest `closed`), when it is closed or was reactivated from it. */
      closed: DispositionEvent | null;
      /** The latest reactivation, while the bug is reactivated. */
      reactivated: DispositionEvent | null;
    };

const sha = (b: string | Buffer) => `sha256:${createHash("sha256").update(b).digest("hex")}`;
const SHA = /^sha256:[0-9a-f]{64}$/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const dispositionPath = (key: string): string | null => (KEY.test(key) && !key.includes("..") ? `docs/bugs/${key}/bug-disposition.json` : null);

/** The fingerprint of an event: sha256 over the canonical JSON of everything but `fp`. */
export function eventFingerprint(e: Omit<DispositionEvent, "fp"> | DispositionEvent): string {
  const { fp: _drop, ...rest } = e as DispositionEvent;
  return sha(canonical(rest));
}

/** Folds the event list into the lifecycle state, or the first illegal step. */
export function replay(events: DispositionEvent[]): { state: LifecycleState; closed: DispositionEvent | null; reactivated: DispositionEvent | null } | { error: string } {
  let state: LifecycleState = "active";
  let closed: DispositionEvent | null = null;
  let reactivated: DispositionEvent | null = null;
  for (const e of events) {
    if (e.type === "closed") {
      if (state === "closed") return { error: `event ${e.seq} closes a bug that is already closed` };
      const kind = e.params.kind;
      if (!CLOSE_KINDS.includes(kind as any)) return { error: `event ${e.seq} has no valid close kind` };
      if (kind === "superseded" && (typeof e.params.superseded_by !== "string" || !/^bug:/.test(e.params.superseded_by as string))) return { error: `event ${e.seq} supersedes without naming the superseding bug` };
      state = "closed";
      closed = e;
      reactivated = null;
    } else if (e.type === "reactivated") {
      if (state !== "closed" || closed === null) return { error: `event ${e.seq} reactivates a bug that is not closed` };
      if (closed.params.kind === "superseded") return { error: `event ${e.seq} reactivates a superseded bug` };
      if (!Number.isInteger(e.state.fix_cycle_at)) return { error: `event ${e.seq} does not record the fix cycle it reactivated at` };
      state = "reactivated";
      reactivated = e;
    } else if (e.type === "transferred" || e.type === "residual-released") {
      if (state !== "closed") return { error: `event ${e.seq} (${e.type}) needs a closed bug` };
    } else if (e.type === "history-unverified" || e.type === "approved-restored") {
      if (state === "closed") return { error: `event ${e.seq} (${e.type}) needs an active bug` };
    } else return { error: `event ${e.seq} has an unknown type` };
  }
  return { state, closed, reactivated };
}

/** Structural and chain verification of a record's bytes, for `key`. */
export function verifyRecord(bytes: Buffer, key: string): { ok: true; file: DispositionFile } | { ok: false; reason: string } {
  let f: any;
  try {
    f = JSON.parse(bytes.toString("utf-8"));
  } catch {
    return { ok: false, reason: "the disposition record is not readable JSON" };
  }
  if (!f || f.schema !== DISPOSITION_SCHEMA) return { ok: false, reason: `the disposition record's schema is not ${DISPOSITION_SCHEMA}` };
  if (f.bug_key !== key) return { ok: false, reason: `the disposition record names ${String(f.bug_key)}, not ${key}` };
  if (!Array.isArray(f.events) || f.events.length === 0) return { ok: false, reason: "the disposition record has no events" };
  let prev: string | null = null;
  for (let i = 0; i < f.events.length; i++) {
    const e = f.events[i];
    const shaped = e && e.seq === i + 1 && EVENT_TYPES.includes(e.type) && (e.prev === null || SHA.test(e.prev)) && e.state && typeof e.state === "object" &&
      e.params && typeof e.params === "object" && typeof e.token === "string" && SHA.test(e.token) && typeof e.by === "string" && e.by.trim() !== "" &&
      typeof e.reason === "string" && e.reason.trim() !== "" && SHA.test(e.fp);
    if (!shaped) return { ok: false, reason: `event ${i + 1} is not in the expected shape` };
    if (e.prev !== prev) return { ok: false, reason: `event ${i + 1} does not follow event ${i} (chain broken)` };
    if (eventFingerprint(e) !== e.fp) return { ok: false, reason: `event ${i + 1} was changed outside scripts/bug-transition.ts (fingerprint mismatch)` };
    prev = e.fp;
  }
  const r = replay(f.events);
  if ("error" in r) return { ok: false, reason: `the disposition history is inconsistent: ${r.error}` };
  return { ok: true, file: f as DispositionFile };
}

/** The plan's lifecycle marker (`lifecycle_record: sha256:…`), or null. */
export function planMarker(planBuf: Buffer | null): string | null {
  if (planBuf === null) return null;
  const fm = readFrontmatter(planBuf);
  const raw = fm?.values?.[MARKER_FIELD];
  if (raw === undefined) return null;
  const v = splitValueAndComment(raw).value;
  return SHA.test(v) ? v : null;
}

/**
 * The record's blob ids in HEAD and in the index, in ONE git process (cat-file --batch-check) —
 * the only git call on the code-edit hook's path. null entries: not there (or no git).
 */
export function committedBlobs(root: string, rel: string): { head: string | null; index: string | null } {
  try {
    const out = execFileSync("git", ["-C", root, "cat-file", "--batch-check=%(objectname)"], { input: `HEAD:${rel}\n:${rel}\n`, stdio: ["pipe", "pipe", "ignore"] }).toString().split("\n");
    const id = (l: string | undefined) => (l && /^[0-9a-f]{40,64}$/.test(l.trim()) ? l.trim() : null);
    return { head: id(out[0]), index: id(out[1]) };
  } catch {
    return { head: null, index: null };
  }
}

/** git's blob id of `bytes` (sha1 repositories), computed in-process — no git call. */
const blobId = (bytes: Buffer) => createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes])).digest("hex");

/** Why a record that is absent should exist: the plan's marker, HEAD's tree, the index. */
export function establishedEvidence(root: string, rel: string, planBuf: Buffer | null): string[] {
  const out: string[] = [];
  if (planMarker(planBuf) !== null) return [`the Bug Work Plan's ${MARKER_FIELD} marker`];
  const c = committedBlobs(root, rel);
  if (c.head !== null) out.push("the record is in HEAD");
  if (c.index !== null) out.push("the record is in the index");
  return out;
}

/**
 * A rollback check against the committed and staged copies: the working record must extend each of
 * them (their events are a prefix of its events). An earlier valid prefix put back in place of a
 * longer committed or staged chain — closed work silently reactivated — is detected here. A chain
 * that was never committed or staged cannot be checked this way (documented limitation).
 */
function rollbackProblem(root: string, rel: string, key: string, bytes: Buffer, events: DispositionEvent[]): string | null {
  const c = committedBlobs(root, rel);
  const mine = blobId(bytes);
  for (const [where, id] of [["HEAD", c.head], ["the index", c.index]] as const) {
    if (id === null || id === mine) continue;
    let other: Buffer;
    try {
      other = execFileSync("git", ["-C", root, "cat-file", "blob", id], { stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return `the record in ${where} cannot be read`;
    }
    const v = verifyRecord(other, key);
    if (!v.ok) continue; // a broken committed copy says nothing about the working one
    const theirs = v.file.events.map((e) => e.fp);
    const ours = events.map((e) => e.fp);
    if (theirs.length > ours.length || theirs.some((fp, i) => ours[i] !== fp)) {
      return `${rel} does not extend the record in ${where} (${theirs.length} event(s) there, ${ours.length} here) — an older or diverging lifecycle record was put in its place; restore it from ${where === "HEAD" ? "HEAD (git checkout HEAD -- " + rel + ")" : "the index (git checkout -- " + rel + ")"}`;
    }
  }
  return null;
}

/** Reads and verifies a bug's disposition. `planBuf` is the plan's bytes when the caller has them (null: read it). */
export function readDisposition(rootIn: string, key: string, planBuf?: Buffer | null): Disposition {
  const rel = dispositionPath(key);
  if (rel === null) return { status: "invalid", state: null, path: "", head: null, events: [], bytes: null, reason: `"${key}" is not a path-safe bug key` };
  const root = realpathSync(rootIn);
  const abs = join(root, rel);
  const plan = planBuf !== undefined ? planBuf : readPlan(root, key);
  if (!existsSync(abs)) {
    const evidence = establishedEvidence(root, rel, plan);
    if (evidence.length) {
      return {
        status: "missing", state: null, path: rel, head: null, events: [], bytes: null, evidence,
        reason: `${rel} is missing, but this bug's lifecycle record was established (${evidence.join("; ")}) — closed work is never treated as active because its record disappeared. Restore it (git checkout HEAD -- ${rel}, or from the commit \`git log --all -- ${rel}\` names); the plugin never recreates it`,
      };
    }
    return { status: "none", state: "active", path: rel, head: null, events: [], bytes: null };
  }
  let bytes: Buffer;
  try {
    if (!lstatSync(abs).isFile()) return { status: "invalid", state: null, path: rel, head: null, events: [], bytes: null, reason: `${rel} is not a regular file` };
    const real = realpathSync(abs);
    if (relative(root, real).split(sep).join("/") !== rel) return { status: "invalid", state: null, path: rel, head: null, events: [], bytes: null, reason: `${rel} resolves outside its place in the repository` };
    bytes = readFileSync(abs);
  } catch (e) {
    return { status: "invalid", state: null, path: rel, head: null, events: [], bytes: null, reason: `${rel} cannot be read: ${(e as Error).message}` };
  }
  const v = verifyRecord(bytes, key);
  if (!v.ok) return { status: "invalid", state: null, path: rel, head: null, events: [], bytes, reason: v.reason };
  const marker = planMarker(plan);
  if (marker !== null && marker !== v.file.events[0].fp) {
    return { status: "invalid", state: null, path: rel, head: null, events: [], bytes, reason: `${rel} is not the record the Bug Work Plan's ${MARKER_FIELD} marker names — it was replaced` };
  }
  const rolled = rollbackProblem(root, rel, key, bytes, v.file.events);
  if (rolled !== null) return { status: "invalid", state: null, path: rel, head: null, events: [], bytes, reason: rolled };
  const r = replay(v.file.events) as { state: LifecycleState; closed: DispositionEvent | null; reactivated: DispositionEvent | null };
  return { status: "valid", state: r.state, path: rel, head: v.file.events[v.file.events.length - 1].fp, events: v.file.events, bytes, closed: r.closed, reactivated: r.reactivated };
}

function readPlan(root: string, key: string): Buffer | null {
  try {
    return readFileSync(join(root, `docs/bugs/${key}/bug-work-plan.md`));
  } catch {
    return null;
  }
}

/** The record with one more event appended (pure; the caller writes it). */
export function withEvent(
  key: string,
  current: DispositionFile | null,
  e: { type: EventType; state: Record<string, unknown>; params: Record<string, unknown>; token: string; by: string; reason: string },
): { ok: true; file: DispositionFile; event: DispositionEvent; bytes: Buffer } | { ok: false; reason: string } {
  const events = current?.events ?? [];
  const draft: Omit<DispositionEvent, "fp"> = { seq: events.length + 1, type: e.type, prev: events.length ? events[events.length - 1].fp : null, state: e.state, params: e.params, token: e.token, by: e.by, reason: e.reason };
  const event = { ...draft, fp: eventFingerprint(draft) } as DispositionEvent;
  const file: DispositionFile = { schema: DISPOSITION_SCHEMA, bug_key: key, events: [...events, event] };
  const r = replay(file.events);
  if ("error" in r) return { ok: false, reason: r.error };
  return { ok: true, file, event, bytes: Buffer.from(JSON.stringify(file, null, 2) + "\n", "utf-8") };
}

/**
 * The plan's bytes with `lifecycle_record: <value>` set in its frontmatter — inserted before the
 * closing delimiter when absent, the value replaced when present — keeping the plan's line endings
 * and asserting the body and the text above the frontmatter byte-identical. The marker is not an
 * approval-bound field, so it never moves the approval fingerprint.
 */
export function withPlanMarker(buf: Buffer, value: string): { ok: true; buf: Buffer } | { ok: false; reason: string } {
  const split = splitDocument(buf);
  if ("error" in split) return { ok: false, reason: split.error };
  const assemble = (inner: string[]) => Buffer.concat([split.leading, Buffer.from([split.open, ...inner, split.close].join(split.eol) + split.eol, "utf-8"), split.body]);
  if (!assemble(split.inner).equals(buf)) return { ok: false, reason: "the frontmatter cannot be rewritten byte-faithfully" };
  const at = split.inner.findIndex((l) => new RegExp(`^${MARKER_FIELD}:`).test(l));
  const line = `${MARKER_FIELD}: ${value}`;
  const inner = at >= 0 ? split.inner.map((l, i) => (i === at ? line : l)) : [...split.inner, line];
  const out = assemble(inner);
  const again = splitDocument(out);
  if ("error" in again || !again.body.equals(split.body) || !again.leading.equals(split.leading)) return { ok: false, reason: "body-preservation assertion failed" };
  return { ok: true, buf: out };
}

/** A short human description of the lifecycle state, for messages. */
export function describe(d: Disposition): string {
  if (d.status !== "valid") return d.status === "none" ? "active" : d.status;
  if (d.state === "closed") return `closed (${String(d.closed?.params.kind)}${d.closed?.params.kind === "superseded" ? ` by ${String(d.closed?.params.superseded_by)}` : ""})`;
  return d.state;
}
