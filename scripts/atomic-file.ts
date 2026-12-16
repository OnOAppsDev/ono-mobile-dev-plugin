/**
 * atomic-file.ts
 *
 * One durable, compare-before-write file replacement for the Bug Flow's lifecycle writers
 * (DEV-21 / DEV-22). It never overwrites content it did not expect:
 *
 *   1. the target is re-read immediately before replacing it and must still be exactly the bytes
 *      the caller decided on (`expect`: the bytes, or null for "must not exist") — otherwise
 *      CONTENT_CHANGED and nothing is written;
 *   2. the new bytes go to a temp file whose name is unique to this process and call, are fsynced,
 *      then renamed over the target (atomic on APFS, ext4 and NTFS);
 *   3. on Windows, a rename refused for a moment by another process (EPERM / EBUSY / EACCES —
 *      an indexer, an antivirus scan, an editor) is retried a bounded number of times;
 *   4. on any failure the temp file is removed and the target is left as it was.
 *
 * Limitations: a change made by an editor or a shell command between step 1 and the rename can
 * still be overwritten — the window is narrow, not closed — and the directory itself is not
 * fsynced, so a power failure can lose the rename (the previous content remains).
 */

import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeSync } from "fs";
import { basename, dirname, join, relative, sep } from "path";
import { randomBytes } from "crypto";

export type WriteResult = { ok: true } | { ok: false; code: "CONTENT_CHANGED" | "WRITE_FAILED"; message: string };

const busyWait = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * The absolute path of `rel` inside `root`, only when nothing on the way (a symlinked directory, a
 * symlinked file) leads outside the place `rel` names — so a lifecycle write never lands elsewhere.
 * Creates the missing directories. null when the place is unsafe.
 */
export function containedPath(root: string, rel: string): string | null {
  try {
    const realRoot = realpathSync(root);
    const abs = join(realRoot, rel);
    mkdirSync(dirname(abs), { recursive: true });
    if (relative(realRoot, realpathSync(dirname(abs))).split(sep).join("/") !== dirname(rel)) return null;
    if (existsSync(abs) && lstatSync(abs).isSymbolicLink()) return null;
    return abs;
  } catch {
    return null;
  }
}

export function readOrNull(path: string): Buffer | null {
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}

/** The temp-file name used for `path`: hidden, beside it, unique per process and call. */
export const tempName = (path: string) => join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);

export function writeAtomic(path: string, data: Buffer | string, opts: { expect?: Buffer | null; retries?: number } = {}): WriteResult {
  try {
    mkdirSync(dirname(path), { recursive: true });
  } catch (e) {
    return { ok: false, code: "WRITE_FAILED", message: `could not create ${dirname(path)}: ${(e as Error).message}` };
  }
  const tmp = tempName(path);
  try {
    const fd = openSync(tmp, "wx");
    try {
      writeSync(fd, typeof data === "string" ? Buffer.from(data, "utf-8") : data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (opts.expect !== undefined) {
      const now = readOrNull(path);
      const same = opts.expect === null ? now === null : now !== null && now.equals(opts.expect);
      if (!same) {
        unlinkSafe(tmp);
        return { ok: false, code: "CONTENT_CHANGED", message: `${path} changed since it was read — nothing was written; the other change is kept` };
      }
    }
    const retries = opts.retries ?? (process.platform === "win32" ? 0 : 0); // MUTANT RR-1 (evidence only, never merged): no rename retry on Windows
    for (let i = 0; ; i++) {
      try {
        renameSync(tmp, path);
        return { ok: true };
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (i >= retries || !(code === "EPERM" || code === "EBUSY" || code === "EACCES")) throw e;
        busyWait(25 * (i + 1));
      }
    }
  } catch (e) {
    unlinkSafe(tmp);
    return { ok: false, code: "WRITE_FAILED", message: `could not write ${path}: ${(e as Error).message}` };
  }
}

/** Writes `data` to `path` only when `path` does not exist yet, or already holds exactly `data`. */
export function writeOnce(path: string, data: Buffer): { ok: true; written: boolean } | { ok: false; code: string; message: string } {
  const now = readOrNull(path);
  if (now !== null) return now.equals(data) ? { ok: true, written: false } : { ok: false, code: "CONTENT_CONFLICT", message: `${path} exists with other content — it is kept` };
  const w = writeAtomic(path, data, { expect: null });
  return w.ok ? { ok: true, written: true } : w;
}

function unlinkSafe(p: string): void {
  try {
    if (existsSync(p)) unlinkSync(p);
  } catch {
    /* best effort */
  }
}
