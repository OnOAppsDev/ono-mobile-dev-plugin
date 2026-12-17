/**
 * lifecycle-lock.ts
 *
 * Per-work-item consistency lock (DEV-21 / DEV-22). Every plugin helper that changes a bug's
 * lifecycle state — its plan, approvals, disposition record, task state, verification, review or
 * handoff — takes this bug's lock for the duration of its check-and-write, so two helpers can
 * never interleave on the same bug. It is not a repository lock: other bugs and all feature work
 * are never serialised by it.
 *
 *   location   <git common dir>/ono-locks/<namespace>-<key>.lock — shared by every worktree of
 *              the repository, never inside the working tree, never tracked or committed. When the
 *              git common directory cannot be established, every lifecycle write is refused
 *              (LOCK_UNAVAILABLE) — never a fallback namespace.
 *   acquire    the owner record { schema, token, pid, host, platform, pid_ns, op } is written to a
 *              unique temp file and fsynced, then hard-linked to the lock path: the lock appears
 *              atomically WITH its owner record, or not at all (EEXIST). Where hard links are not
 *              supported, the lock is created exclusively ('wx') and the record written into it —
 *              an empty or unreadable lock is then an UNKNOWN owner, and is held.
 *   contend    retried briefly, then LOCK_BUSY naming the owner. No process ever removes another
 *              process's lock automatically.
 *   release    only when the lock still carries this holder's token (token-checked).
 *   recover    explicit and human-initiated only (`recover`). It removes a lock only when ALL hold:
 *                - an exclusive recovery guard is acquired (one recoverer at a time);
 *                - the lock's bytes are exactly the bytes the human was shown (--expect);
 *                - its owner record is well-formed, names this host, this platform and (on Linux)
 *                  this PID namespace;
 *                - the owner pid does not exist (ESRCH).
 *              While the guard is held, nothing but the (dead) owner could remove the lock, and no
 *              new lock can be created while it exists — so the lock removed is the lock inspected.
 *              Positive evidence of a live owner (the pid exists) is never overridden. Any other
 *              owner (another host, another platform or namespace, malformed or empty metadata, a
 *              reused pid) is reported with the documented manual procedure; the helper never
 *              decides it.
 *
 * Namespaces: `bug` (0.9.5) and `feature` (0.9.6, DEV-16). The bug namespace is unchanged: its key
 * is the bug key, folded, and its lock files, outcomes and CLI output are exactly 0.9.5's.
 * A feature's lock is keyed by a HASH of its slug — featureLockKey(slug) = "f" + the first 32 hex
 * digits of sha256(fold(slug)) — so every slug a feature may have (up to 128 characters) names one
 * fixed-length key, and the same feature written in another case shares that lock, as its
 * task-state file does on a case-insensitive filesystem. Only withFeatureLock (and the CLI's
 * `feature:<slug>`) compute that key; nothing calls acquire(…, "feature", …) directly. One process
 * holds at most one acquisition of a feature lock: a nested attempt is LOCK_NESTED at once, never a
 * wait on itself. The owner record's `op` names `feature:<slug>`, so status shows which feature.
 *
 * Always exits 0 and prints one JSON object.
 *
 *   node --no-warnings scripts/lifecycle-lock.ts status  bug:<bug_key> | feature:<slug> --root <TARGET_ROOT>
 *   node --no-warnings scripts/lifecycle-lock.ts recover bug:<bug_key> | feature:<slug> --root <TARGET_ROOT> --expect <sha256 of the lock bytes>
 */

import { execFileSync } from "child_process";
import { closeSync, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeSync } from "fs";
import { hostname } from "os";
import { isAbsolute, join, resolve } from "path";
import { createHash, randomBytes } from "crypto";
import { writeStdout } from "./write-output.ts";

export const LOCK_SCHEMA = 1;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const NAMESPACES = new Set(["bug", "feature"]);
/** A feature slug, exactly as feature-docs.ts FEATURE_SLUG (a test pins the two equal; kept here so the lock imports no planning module). */
export const FEATURE_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type LockOwner = { schema: number; token: string; pid: number; host: string; platform: string; pid_ns: string | null; op: string };
export type LockFailure = { ok: false; outcome: string; reason: string; [k: string]: unknown };
export interface HeldLock {
  namespace: string;
  key: string;
  path: string;
  token: string;
}

const sha = (b: string | Buffer) => `sha256:${createHash("sha256").update(b).digest("hex")}`;

/** This process's PID namespace on Linux (`pid:[4026531836]`), else null — pids are compared only within one. */
export function pidNamespace(): string | null {
  if (process.platform !== "linux") return null;
  try {
    return execFileSync("readlink", ["/proc/self/ns/pid"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || null;
  } catch {
    return null;
  }
}

/** ASCII-only case folding: two keys a case-insensitive filesystem maps to one file share one lock. */
export const foldKey = (k: string) => k.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** The lock key of a feature: "f" + 32 hex digits of sha256 over the folded slug. Null for a slug that is not a feature slug. */
export function featureLockKey(slug: string): string | null {
  if (typeof slug !== "string" || !FEATURE_SLUG.test(slug)) return null;
  return `f${createHash("sha256").update(foldKey(slug)).digest("hex").slice(0, 32)}`;
}

/**
 * The repository's lock directory, <git common dir>/ono-locks — or null when the git common
 * directory cannot be established (not a git repository, git missing, a broken .git). Callers then
 * fail closed with LOCK_UNAVAILABLE: no weaker, independent lock namespace is ever substituted,
 * because two helpers that resolved different namespaces would not exclude each other.
 */
export function lockDir(root: string): string | null {
  try {
    const out = execFileSync("git", ["-C", root, "rev-parse", "--git-common-dir"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    // 0.9.5 (Windows CI): the physical path, so every worktree and every spelling of the same
    // repository (a Windows 8.3 short name, say) names one lock directory. A path that cannot be
    // resolved fails closed below, as an unestablished git directory does.
    return out ? join(realpathSync.native(isAbsolute(out) ? out : resolve(root, out)), "ono-locks") : null;
  } catch {
    return null;
  }
}

/** The lock path for one work item, or null when the key is not path-safe. */
export function lockPath(dir: string, namespace: string, key: string): string | null {
  if (!NAMESPACES.has(namespace) || !KEY.test(key) || key.includes("..")) return null;
  // 0.9.6: a feature lock is named only by its hashed key (featureLockKey), never by a raw name.
  if (namespace === "feature" && !/^f[0-9a-f]{32}$/.test(key)) return null;
  return join(dir, `${namespace}-${foldKey(key)}.lock`);
}

/** The owner record in a lock file, or null when it is empty, unreadable or malformed. */
export function readOwner(bytes: Buffer | null): LockOwner | null {
  if (bytes === null || bytes.length === 0) return null;
  try {
    const o = JSON.parse(bytes.toString("utf-8"));
    const ok = o && o.schema === LOCK_SCHEMA && typeof o.token === "string" && /^[0-9a-f]{32}$/.test(o.token) && Number.isInteger(o.pid) && o.pid > 0 &&
      typeof o.host === "string" && typeof o.platform === "string" && (o.pid_ns === null || typeof o.pid_ns === "string") && typeof o.op === "string";
    return ok ? (o as LockOwner) : null;
  } catch {
    return null;
  }
}

function readBytes(path: string): Buffer | null {
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}

/** true: the pid exists (positive evidence of a live owner); false: it does not (ESRCH); null: cannot tell. */
export function pidAlive(pid: number): boolean | null {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    return null;
  }
}

function writeDurable(path: string, data: string): void {
  const fd = openSync(path, "wx");
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Creates `path` atomically carrying `data`, or reports that it exists. Never overwrites. */
export function createExclusive(path: string, data: string): "created" | "exists" {
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  writeDurable(tmp, data);
  try {
    linkSync(tmp, path);
    return "created";
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return "exists";
    if (code !== "EPERM" && code !== "ENOTSUP" && code !== "EXDEV" && code !== "ENOSYS" && code !== "EOPNOTSUPP") throw e;
    // No hard links here: an exclusive create, then the record. A crash in between leaves an
    // empty lock, which every reader treats as an unknown owner — held, never removed automatically.
    try {
      writeDurable(path, data);
      return "created";
    } catch (e2) {
      if ((e2 as NodeJS.ErrnoException).code === "EEXIST") return "exists";
      throw e2;
    }
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      /* already gone */
    }
  }
}

const busyWait = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Acquires one lock, retrying for at most `waitMs`. Never removes an existing lock. */
export function acquire(root: string, namespace: string, key: string, op: string, waitMs = 2000): HeldLock | LockFailure {
  const dir = lockDir(root);
  if (dir === null) {
    return namespace === "feature"
      ? { ok: false, outcome: "LOCK_UNAVAILABLE", reason: `the git common directory of ${root} cannot be established (not a git repository, or git is unavailable) — Feature Flow approval and implementation need a Git repository: a feature's lifecycle state is changed only under its lock there; nothing was written` }
      : { ok: false, outcome: "LOCK_UNAVAILABLE", reason: `the git common directory of ${root} cannot be established (not a git repository, or git is unavailable) — the Bug Flow's lifecycle state is changed only under its lock there; nothing was written` };
  }
  const path = lockPath(dir, namespace, key);
  if (path === null) return { ok: false, outcome: "LOCK_KEY_INVALID", reason: `"${namespace}:${key}" cannot name a lock` };
  try {
    mkdirSync(dir, { recursive: true });
  } catch (e) {
    return { ok: false, outcome: "LOCK_UNAVAILABLE", reason: `could not create ${dir}: ${(e as Error).message}` };
  }
  const token = randomBytes(16).toString("hex");
  const owner: LockOwner = { schema: LOCK_SCHEMA, token, pid: process.pid, host: hostname(), platform: process.platform, pid_ns: pidNamespace(), op };
  const deadline = Date.now() + waitMs;
  for (let attempt = 0; ; attempt++) {
    let got: "created" | "exists";
    try {
      got = createExclusive(path, JSON.stringify(owner));
    } catch (e) {
      return { ok: false, outcome: "LOCK_UNAVAILABLE", reason: `could not create ${path}: ${(e as Error).message}` };
    }
    if (got === "created") return { namespace, key, path, token };
    if (Date.now() >= deadline) {
      const bytes = readBytes(path);
      return {
        ok: false,
        outcome: "LOCK_BUSY",
        reason: `${namespace}:${key} is being changed by another plugin helper — try again when it finishes; a lock left by a process that is gone is cleared only by an explicit recovery (lifecycle-lock.ts status / recover)`,
        lock_path: path,
        owner: readOwner(bytes),
        lock_bytes_sha256: bytes === null ? null : sha(bytes),
      };
    }
    busyWait(Math.min(25 + attempt * 25, 200) + Math.floor(Math.random() * 20));
  }
}

/** Releases a lock this holder owns. Token-checked: another holder's lock is never removed. */
export function release(lock: HeldLock): { ok: boolean; outcome: string } {
  const owner = readOwner(readBytes(lock.path));
  if (owner === null || owner.token !== lock.token) return { ok: false, outcome: "LOCK_LOST" };
  try {
    unlinkSync(lock.path);
    return { ok: true, outcome: "RELEASED" };
  } catch {
    return { ok: false, outcome: "LOCK_LOST" };
  }
}

/**
 * Runs `fn` holding every listed bug's lock. Keys are de-duplicated by their folded form and
 * acquired in sorted folded order, all before `fn` runs — so two operations needing the same
 * locks always ask in the same order, and a failure to get one releases those already held.
 */
export function withBugLocks<T>(root: string, keys: string[], op: string, fn: (held: HeldLock[]) => T): T | LockFailure {
  const unique = [...new Map(keys.map((k) => [foldKey(k), k])).entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map((e) => e[1]);
  const held: HeldLock[] = [];
  for (const k of unique) {
    const got = acquire(root, "bug", k, op);
    if ("ok" in got) {
      for (const h of held.reverse()) release(h);
      return got;
    }
    held.push(got);
  }
  try {
    return fn(held);
  } finally {
    for (const h of [...held].reverse()) release(h);
  }
}

/** The feature locks this process holds right now, by key: a second acquisition is a programming error. */
const heldFeatureKeys = new Set<string>();

/**
 * Runs `fn` holding one feature's lock (0.9.6, DEV-16). Taken only at a CLI entry point, never
 * inside a library function, for exactly one operation. Fails closed — never runs `fn` unlocked:
 *   LOCK_KEY_INVALID  the slug is not a feature slug;
 *   LOCK_NESTED       this process already holds this feature's lock (immediately; no wait on itself);
 *   LOCK_UNAVAILABLE  no git common directory (Feature Flow needs a Git repository);
 *   LOCK_BUSY         another helper holds it (bounded wait, then the owner is named — never removed).
 * Every failure names the feature and the recovery route (`status`, `recover --expect`).
 */
export function withFeatureLock<T>(root: string, slug: string, op: string, fn: (held: HeldLock) => T): T | LockFailure {
  const key = featureLockKey(slug);
  const route = { status: `lifecycle-lock.ts status feature:${slug} --root <dir>`, recover: `lifecycle-lock.ts recover feature:${slug} --root <dir> --expect <lock_bytes_sha256 from status>` };
  if (key === null) return { ok: false, outcome: "LOCK_KEY_INVALID", reason: `${JSON.stringify(slug)} is not a feature slug, so it cannot name a lock`, feature: slug };
  if (heldFeatureKeys.has(key)) return { ok: false, outcome: "LOCK_NESTED", reason: `this process already holds the lock of feature:${slug} — a nested acquisition is a programming error; nothing was done`, feature: slug };
  const got = acquire(root, "feature", key, `${op} feature:${slug}`);
  if ("ok" in got) return { ...got, feature: slug, ...(got.outcome === "LOCK_BUSY" ? { route } : {}) };
  heldFeatureKeys.add(key);
  try {
    return fn(got);
  } finally {
    heldFeatureKeys.delete(key);
    release(got);
  }
}

/* ------------------------------------------------------------- status · recover */

export function lockStatus(root: string, namespace: string, key: string): Record<string, any> {
  const dir = lockDir(root);
  if (dir === null) return { ok: false, outcome: "LOCK_UNAVAILABLE", reason: "not a git repository" };
  const path = lockPath(dir, namespace, key);
  if (path === null) return { ok: false, outcome: "LOCK_KEY_INVALID", reason: `"${namespace}:${key}" cannot name a lock` };
  const bytes = readBytes(path);
  const guard = readBytes(`${path}.recover`);
  if (bytes === null) return { ok: true, outcome: "UNLOCKED", lock_path: path, recovery_guard: guard === null ? null : { owner: readOwner(guard) } };
  const owner = readOwner(bytes);
  return {
    ok: true,
    outcome: "LOCKED",
    lock_path: path,
    lock_bytes_sha256: sha(bytes),
    owner,
    assessment: assess(owner, namespace),
    recovery_guard: guard === null ? null : { owner: readOwner(guard) },
  };
}

/** What the helper can establish about a lock's owner — never more. */
function assess(owner: LockOwner | null, namespace = "bug"): { owner_state: string; recoverable_by_helper: boolean; manual_procedure: string | null } {
  const manual = (why: string) => ({
    owner_state: why,
    recoverable_by_helper: false,
    manual_procedure: `Make sure no plugin helper of this repository is running for this ${namespace === "feature" ? "feature" : "bug"} — on every machine and environment that shares this repository's .git directory (another host, WSL, a container) — then delete the lock file by hand. The plugin never decides this for you.`,
  });
  if (owner === null) return manual("unknown — the lock is empty or its owner record is malformed (interrupted creation, or an older writer)");
  if (owner.host !== hostname()) return manual(`owned on another host (${owner.host}) — a pid there cannot be checked from here`);
  if (owner.platform !== process.platform) return manual(`owned under another platform (${owner.platform}) — its pids are not this platform's`);
  if (owner.pid_ns !== pidNamespace()) return manual(`owned in another PID namespace (${owner.pid_ns ?? "none"}) — its pid cannot be checked from here`);
  const alive = pidAlive(owner.pid);
  if (alive === true) return { owner_state: `process ${owner.pid} exists — the lock may be in use; if that pid is a different, unrelated process (pid reuse), follow the manual procedure`, recoverable_by_helper: false, manual_procedure: "Confirm that process is not a plugin helper of this repository, then delete the lock file by hand." };
  if (alive === null) return manual(`process ${owner.pid} cannot be checked`);
  return { owner_state: `process ${owner.pid} does not exist on this host`, recoverable_by_helper: true, manual_procedure: null };
}

/** Explicit, human-initiated recovery of a stale lock. Never removes a lock whose owner may be alive. */
export function recoverLock(root: string, namespace: string, key: string, expect: string | undefined): Record<string, any> {
  const dir = lockDir(root);
  if (dir === null) return { ok: false, outcome: "LOCK_UNAVAILABLE", reason: "not a git repository" };
  const path = lockPath(dir, namespace, key);
  if (path === null) return { ok: false, outcome: "LOCK_KEY_INVALID", reason: `"${namespace}:${key}" cannot name a lock` };
  if (!expect || !/^sha256:[0-9a-f]{64}$/.test(expect)) return { ok: false, outcome: "EXPECT_REQUIRED", reason: "recover needs --expect <sha256 of the lock bytes>, from `status`, so the lock removed is the lock that was inspected" };
  const guardPath = `${path}.recover`;
  const guardOwner: LockOwner = { schema: LOCK_SCHEMA, token: randomBytes(16).toString("hex"), pid: process.pid, host: hostname(), platform: process.platform, pid_ns: pidNamespace(), op: "recover" };
  let got: "created" | "exists";
  try {
    got = createExclusive(guardPath, JSON.stringify(guardOwner));
  } catch (e) {
    return { ok: false, outcome: "LOCK_UNAVAILABLE", reason: `could not create the recovery guard: ${(e as Error).message}` };
  }
  if (got === "exists") {
    return { ok: false, outcome: "RECOVERY_BUSY", reason: "another recovery of this lock is in progress, or one was interrupted — if no recovery is running, delete the guard file by hand", guard_path: guardPath, guard_owner: readOwner(readBytes(guardPath)) };
  }
  try {
    const bytes = readBytes(path);
    if (bytes === null) return { ok: true, outcome: "UNLOCKED", changed: false, reason: "there is no lock to recover" };
    if (sha(bytes) !== expect) return { ok: false, outcome: "STATE_CHANGED", reason: "the lock is not the one that was inspected — check its status again", lock_bytes_sha256: sha(bytes) };
    const owner = readOwner(bytes);
    const a = assess(owner, namespace);
    if (!a.recoverable_by_helper) return { ok: false, outcome: "LOCK_OWNER_NOT_PROVEN_GONE", reason: a.owner_state, owner, manual_procedure: a.manual_procedure };
    unlinkSync(path);
    return { ok: true, outcome: "LOCK_RECOVERED", changed: true, removed_owner: owner };
  } finally {
    const g = readOwner(readBytes(guardPath));
    if (g !== null && g.token === guardOwner.token) {
      try {
        unlinkSync(guardPath);
      } catch {
        /* best effort */
      }
    }
  }
}

/** True when `p` exists and is a regular file (not a symlink). */
export function isRegularFile(p: string): boolean {
  try {
    return lstatSync(p).isFile();
  } catch {
    return false;
  }
}

/* --------------------------------------------------------------------- CLI */

function main(): void {
  const args = process.argv.slice(2);
  const flag = (n: string) => {
    const i = args.indexOf(`--${n}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const print = (o: unknown): never => {
    writeStdout(JSON.stringify(o, null, 2) + "\n");
    process.exit(0);
  };
  const [cmd, work] = args;
  const usage = "usage: lifecycle-lock.ts status|recover bug:<bug_key> | feature:<slug> --root <dir> [--expect <sha256>]";
  const m = /^(bug|feature):(.+)$/.exec(work ?? "");
  const root = flag("root");
  if (!m || !root || !existsSync(root)) print({ ok: false, outcome: "USAGE", reason: usage });
  const r = realpathSync(root as string);
  const [, ns, name] = m as RegExpExecArray;
  if (ns === "bug") {
    if (cmd === "status") print(lockStatus(r, "bug", name));
    if (cmd === "recover") print(recoverLock(r, "bug", name, flag("expect")));
  } else {
    // 0.9.6: a feature names its lock by slug; the hashed key is computed only here and in withFeatureLock.
    const key = featureLockKey(name);
    if (key === null) print({ ok: false, outcome: "LOCK_KEY_INVALID", reason: `${JSON.stringify(name)} is not a feature slug`, work: `feature:${name}` });
    if (cmd === "status") print({ work: `feature:${name}`, ...lockStatus(r, "feature", key as string) });
    if (cmd === "recover") print({ work: `feature:${name}`, ...recoverLock(r, "feature", key as string, flag("expect")) });
  }
  print({ ok: false, outcome: "UNKNOWN_COMMAND", reason: usage });
}

const invokedDirectly = typeof process !== "undefined" && process.argv[1] !== undefined && /lifecycle-lock\.ts$/.test(realpathSync(process.argv[1]));
if (invokedDirectly) main();
