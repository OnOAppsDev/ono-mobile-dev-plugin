/**
 * lifecycle-lock.test.ts
 *
 * Pins the per-bug consistency lock (DEV-21 / DEV-22) and the atomic file writer:
 * atomic acquisition with the owner record, contention, token-checked release, no automatic
 * takeover, conservative explicit recovery (live owner, dead owner, pid reuse, unknown owner,
 * other host / platform / PID namespace, interrupted creation, interrupted and competing
 * recoveries), worktrees sharing one lock, deterministic multi-lock ordering, compare-before-write.
 *
 *   node --no-warnings scripts/lifecycle-lock.test.ts
 */

import { execFileSync, spawn, spawnSync } from "child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "fs";
import { createHash } from "crypto";
import { hostname, tmpdir } from "os";
import { join, dirname } from "path";
import { pathToFileURL } from "url";
import { acquire, release, lockDir, lockPath, lockStatus, recoverLock, withBugLocks, withFeatureLock, featureLockKey, FEATURE_SLUG, readOwner, pidAlive, pidNamespace, foldKey, LOCK_SCHEMA } from "./lifecycle-lock.ts";
import { FEATURE_SLUG as FEATURE_SLUG_DOCS } from "./feature-docs.ts";
import { writeAtomic, tempName, writeOnce } from "./atomic-file.ts";
import { aliasesOf } from "./bug-fixture.ts";

const HERE = import.meta.dirname ?? __dirname;
const REPO_ROOT = dirname(HERE);
let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}
const sha = (b: string | Buffer) => `sha256:${createHash("sha256").update(b).digest("hex")}`;
const git = (root: string, ...a: string[]) => execFileSync("git", ["-C", root, ...a], { encoding: "utf-8" }).trim();
const TMP = realpathSync(mkdtempSync(join(tmpdir(), "lifecycle-lock-")));
let n = 0;
function repo(): string {
  const root = join(TMP, `r${++n}`);
  mkdirSync(root, { recursive: true });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "t@t");
  git(root, "config", "user.name", "t");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "a");
  return root;
}
// 0.9.5 (Windows CI): import() takes a URL. A bare Windows path ("D:/a/…") is read as a URL with the
// scheme "d:" and refused, so the child processes name the module by its file: URL on every platform.
const MODULE_URL = pathToFileURL(join(HERE, "lifecycle-lock.ts")).href;
/** A child process that takes bug:<key>'s lock and holds it until killed. */
function holder(root: string, key: string): Promise<{ pid: number; kill: () => Promise<void> }> {
  const code = `import(${JSON.stringify(MODULE_URL)}).then((m) => { const h = m.acquire(${JSON.stringify(root)}, "bug", ${JSON.stringify(key)}, "test holder"); process.stdout.write(("token" in h) ? "held\\n" : "busy\\n"); setInterval(() => {}, 1000); });`;
  const c = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  c.stderr.on("data", (d) => (err += d));
  return new Promise((res, rej) => {
    // kill() resolves once the child has exited and been reaped (a zombie still "exists").
    c.stdout.once("data", () => res({ pid: c.pid as number, kill: () => new Promise<void>((done) => { c.once("exit", () => done()); c.kill("SIGKILL"); }) }));
    // A holder that exits before reporting never stands in for a held lock: the suite fails with its error.
    c.once("exit", (code) => rej(new Error(`lock holder exited (${code}) before taking the lock: ${err.slice(0, 600)}`)));
  });
}
const waitGone = (pid: number) => {
  for (let i = 0; i < 100 && pidAlive(pid) === true; i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
};

try {
  /* ── acquisition, location, release ── */
  {
    const root = repo();
    const dir = lockDir(root) as string;
    check("1 the lock directory is inside the git common directory — never the working tree", dir.endsWith("ono-locks") && realpathSync.native(dirname(dir)) === realpathSync.native(join(root, ".git")), dir);
    const h = acquire(root, "bug", "BUG-1", "test");
    check("2 a lock is acquired with its owner record in one step", "token" in h && readOwner(readFileSync((h as any).path))?.token === (h as any).token && readOwner(readFileSync((h as any).path))?.pid === process.pid);
    check("3 git status never shows the lock (no repository artifact)", git(root, "status", "--porcelain") === "");
    const again = acquire(root, "bug", "BUG-1", "test", 100);
    check("4 a second acquisition is LOCK_BUSY and names the owner", "ok" in again && again.outcome === "LOCK_BUSY" && (again as any).owner?.pid === process.pid);
    check("5 another bug's lock is independent (no repository lock)", "token" in acquire(root, "bug", "BUG-2", "test"));
    // Token-checked release: a lock that is not ours is never removed.
    const path = (h as any).path as string;
    const theirs = JSON.stringify({ ...readOwner(readFileSync(path)), token: "f".repeat(32) });
    writeFileSync(path, theirs);
    check("6 release never removes a lock carrying another token (LOCK_LOST)", release(h as any).outcome === "LOCK_LOST" && readFileSync(path, "utf-8") === theirs);
    writeFileSync(path, JSON.stringify({ ...readOwner(Buffer.from(theirs)), token: (h as any).token }));
    check("7 release removes its own lock", release(h as any).outcome === "RELEASED" && !existsSync(path));
    check("8 an unsafe key never names a lock", (acquire(root, "bug", "../x", "t") as any).outcome === "LOCK_KEY_INVALID" && lockPath(dir, "bug", "a/b") === null && lockPath(dir, "feature", "x") === null);
    check("9 keys a case-insensitive filesystem folds together share one lock", lockPath(dir, "bug", "BUG-7") === lockPath(dir, "bug", "bug-7") && foldKey("BUG-7") === "bug-7");
  }

  /* ── no git lock namespace → fail closed, never a substitute ── */
  {
    const plain = join(TMP, "not-a-repo");
    mkdirSync(plain);
    const r = acquire(plain, "bug", "BUG-1", "t") as any;
    check("9a a directory that is not a git repository has no lock: LOCK_UNAVAILABLE, nothing created", r.outcome === "LOCK_UNAVAILABLE" && readdirSync(plain).length === 0, JSON.stringify(r));
    const broken = join(TMP, "broken-git");
    mkdirSync(broken);
    writeFileSync(join(broken, ".git"), "gitdir: /nonexistent/elsewhere\n");
    const b = acquire(broken, "bug", "BUG-1", "t") as any;
    check("9b a repository whose git directory cannot be resolved fails closed — no independent namespace is chosen", b.outcome === "LOCK_UNAVAILABLE" && readdirSync(broken).join() === ".git", JSON.stringify(b));
    check("9c withBugLocks never runs its body without the lock", (withBugLocks(plain, ["BUG-1"], "t", () => "ran") as any).outcome === "LOCK_UNAVAILABLE");
  }

  /* ── worktrees share the lock ── */
  {
    const root = repo();
    const wt = join(TMP, `wt${n}`);
    git(root, "worktree", "add", "-q", "-b", "other", wt);
    check("10 every worktree of a repository resolves the same lock directory", lockDir(wt) === lockDir(root), `${lockDir(wt)} vs ${lockDir(root)}`);
    const h = acquire(root, "bug", "BUG-1", "main worktree");
    check("11 a lock taken in one worktree blocks the same bug in another", (acquire(wt, "bug", "BUG-1", "wt", 100) as any).outcome === "LOCK_BUSY");
    release(h as any);
  }

  /* ── 0.9.5 (PR #70 Windows CI): another spelling of the same repository shares its lock ── */
  {
    const root = repo();
    const other = repo();
    const aliases = aliasesOf(root);
    console.log(`INFO  alias: ${aliases.length ? aliases.map((a) => `${a.kind} ${a.path}`).join(" · ") : `none on this platform/volume (${process.platform}) — the alias cases below did not run`}`);
    if (process.platform === "win32") check("10a on Windows a genuine alias of the repository exists (its long name or 8.3 short name)", aliases.some((a) => a.kind.startsWith("Windows")), JSON.stringify(aliases));
    for (const { kind, path: alias } of aliases) {
      check(`10b (${kind}) the alias resolves the same lock directory`, lockDir(alias) === lockDir(root), `${lockDir(alias)} vs ${lockDir(root)}`);
      const h = acquire(root, "bug", "BUG-1", "root");
      check(`10c (${kind}) a lock taken through one spelling blocks the same bug through the other`, "token" in h && (acquire(alias, "bug", "BUG-1", "alias", 100) as any).outcome === "LOCK_BUSY");
      release(h as any);
    }
    check("10d a different repository never shares the lock directory", lockDir(other) !== null && lockDir(other) !== lockDir(root));
  }

  /* ── multi-lock ordering, no deadlock ── */
  {
    const root = repo();
    const order: string[] = [];
    const r = withBugLocks(root, ["b", "A", "a", "B"], "t", (held) => { order.push(...held.map((x) => x.key)); return "ran"; });
    check("12 locks are de-duplicated by folded key and taken in sorted order", r === "ran" && JSON.stringify(order.map(foldKey)) === '["a","b"]', JSON.stringify(order));
    check("13 all are released afterwards", readdirSync(lockDir(root) as string).filter((f) => f.endsWith(".lock")).length === 0);
    const h = acquire(root, "bug", "b", "t");
    const failed = withBugLocks(root, ["a", "b"], "t", () => "ran") as any;
    check("14 when one lock is busy, the ones already taken are released (nothing half-held)", failed.outcome === "LOCK_BUSY" && !existsSync(lockPath(lockDir(root) as string, "bug", "a") as string));
    release(h as any);
    // Two processes taking [x,y] and [y,x] repeatedly never deadlock.
    const script = (keys: string[]) => `import(${JSON.stringify(MODULE_URL)}).then((m) => { let ok = 0, busy = 0; for (let i = 0; i < 15; i++) { const r = m.withBugLocks(${JSON.stringify(root)}, ${JSON.stringify(keys)}, "x", () => { const t = Date.now() + 5; while (Date.now() < t); return 1; }); if (r === 1) ok++; else busy++; } process.stdout.write(JSON.stringify({ ok, busy })); });`;
    // A child that prints nothing, or no JSON, is a failed child — never evidence; its exit status and
    // error output are kept for the failure message.
    const run = (keys: string[]) => new Promise<any>((res) => {
      const c = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", script(keys)], { stdio: ["ignore", "pipe", "pipe"] });
      let o = "", e = "";
      c.stdout.on("data", (d) => (o += d));
      c.stderr.on("data", (d) => (e += d));
      c.on("close", (code) => {
        try {
          res(JSON.parse(o));
        } catch {
          res({ child_failed: true, code, stdout: o.slice(0, 300), stderr: e.slice(0, 600) });
        }
      });
    });
    const [a, b] = await Promise.all([run(["x", "y"]), run(["y", "x"])]);
    check("15 opposite orders from two processes never deadlock — every attempt completes", a.ok === 15 && b.ok === 15, JSON.stringify([a, b]));
    if (process.platform === "win32") {
      // Evidence for the 0.9.5 correction: the bare drive-letter form this test used before is refused.
      const bare = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", `import(${JSON.stringify(join(HERE, "lifecycle-lock.ts").replace(/\\/g, "/"))}).then(() => console.log("imported"), (e) => console.log(e.code ?? e.message))`], { encoding: "utf-8" });
      console.log(`INFO  15 a bare Windows path given to import(): ${bare.stdout.trim() || bare.stderr.trim().split("\n")[0]}`);
    }
  }

  /* ── recovery is explicit and conservative ── */
  {
    const root = repo();
    const dir = lockDir(root) as string;
    const path = lockPath(dir, "bug", "BUG-9") as string;
    // Live owner.
    const live = await holder(root, "BUG-9");
    const st = lockStatus(root, "bug", "BUG-9");
    check("16 status reports a live owner as not recoverable by the helper", st.outcome === "LOCKED" && st.assessment.recoverable_by_helper === false && st.owner.pid === live.pid);
    const r1 = recoverLock(root, "bug", "BUG-9", st.lock_bytes_sha256);
    check("17 a lock whose owner process exists is never removed", r1.outcome === "LOCK_OWNER_NOT_PROVEN_GONE" && existsSync(path), JSON.stringify(r1));
    check("18 there is no generic override of a live owner (no such option exists)", !/owner-not-running|--force/.test(readFileSync(join(HERE, "lifecycle-lock.ts"), "utf-8").replace(/\/\*\*[\s\S]*?\*\//g, "")));
    // Dead owner.
    await live.kill();
    waitGone(live.pid);
    check("19 no automatic takeover: a dead owner's lock still blocks acquisition", (acquire(root, "bug", "BUG-9", "t", 100) as any).outcome === "LOCK_BUSY");
    const st2 = lockStatus(root, "bug", "BUG-9");
    check("20 a dead owner on this host is reported recoverable", st2.assessment.recoverable_by_helper === true, JSON.stringify(st2.assessment));
    check("21 recovery needs the inspected bytes (--expect)", recoverLock(root, "bug", "BUG-9", undefined).outcome === "EXPECT_REQUIRED");
    check("22 recovery with other bytes is STATE_CHANGED", recoverLock(root, "bug", "BUG-9", sha("other")).outcome === "STATE_CHANGED" && existsSync(path));
    const r2 = recoverLock(root, "bug", "BUG-9", st2.lock_bytes_sha256);
    check("23 the dead owner's lock is recovered explicitly", r2.outcome === "LOCK_RECOVERED" && !existsSync(path) && !existsSync(`${path}.recover`), JSON.stringify(r2));
    // A competing recovery holding stale bytes cannot remove a newly acquired live lock.
    const fresh = acquire(root, "bug", "BUG-9", "new holder");
    const r3 = recoverLock(root, "bug", "BUG-9", st2.lock_bytes_sha256);
    check("24 a second recovery with the old bytes cannot remove the newly acquired lock", r3.outcome === "STATE_CHANGED" && existsSync(path) && readOwner(readFileSync(path))?.token === (fresh as any).token, JSON.stringify(r3));
    release(fresh as any);
    // PID reuse: the recorded pid now belongs to an unrelated live process.
    const reused = { schema: LOCK_SCHEMA, token: "a".repeat(32), pid: process.pid, host: hostname(), platform: process.platform, pid_ns: pidNamespace(), op: "gone helper" };
    writeFileSync(path, JSON.stringify(reused));
    const st3 = lockStatus(root, "bug", "BUG-9");
    check("25 pid reuse (the pid is alive) is never treated as a dead owner — manual procedure", st3.assessment.recoverable_by_helper === false && /pid reuse/.test(st3.assessment.owner_state) && recoverLock(root, "bug", "BUG-9", st3.lock_bytes_sha256).outcome === "LOCK_OWNER_NOT_PROVEN_GONE");
    // Unknown owner: interrupted creation leaves an empty lock; malformed metadata.
    for (const [what, bytes] of [["an empty lock (crash before the owner record)", ""], ["malformed metadata", "{not json"], ["an owner record missing fields", JSON.stringify({ schema: 1, pid: 1 })]] as const) {
      writeFileSync(path, bytes);
      const s = lockStatus(root, "bug", "BUG-9");
      check(`26 ${what}: held, unknown owner, never removed by the helper`, (acquire(root, "bug", "BUG-9", "t", 100) as any).outcome === "LOCK_BUSY" && s.assessment.recoverable_by_helper === false && recoverLock(root, "bug", "BUG-9", s.lock_bytes_sha256).outcome === "LOCK_OWNER_NOT_PROVEN_GONE" && existsSync(path));
    }
    // Another host, another platform, another PID namespace.
    for (const [what, patch] of [["another host", { host: `${hostname()}-elsewhere` }], ["another platform", { platform: process.platform === "win32" ? "linux" : "win32" }], ["another PID namespace", { pid_ns: "pid:[1]" }]] as const) {
      writeFileSync(path, JSON.stringify({ ...reused, pid: 999999, ...patch }));
      const s = lockStatus(root, "bug", "BUG-9");
      check(`27 an owner on ${what}: pid absence here proves nothing — not recoverable by the helper`, s.assessment.recoverable_by_helper === false && recoverLock(root, "bug", "BUG-9", s.lock_bytes_sha256).outcome === "LOCK_OWNER_NOT_PROVEN_GONE" && existsSync(path), JSON.stringify(s.assessment));
    }
    // An interrupted recovery leaves its guard: recovery is busy, the lock untouched.
    writeFileSync(path, JSON.stringify({ ...reused, pid: 999999 }));
    writeFileSync(`${path}.recover`, JSON.stringify({ ...reused, op: "recover" }));
    const s4 = lockStatus(root, "bug", "BUG-9");
    check("28 an interrupted (or concurrent) recovery holds the guard — a second recovery is RECOVERY_BUSY, the lock untouched", recoverLock(root, "bug", "BUG-9", s4.lock_bytes_sha256).outcome === "RECOVERY_BUSY" && existsSync(path));
    rmSync(`${path}.recover`);
    // Two recoveries at once on one dead-owner lock: exactly one removes it.
    const s5 = lockStatus(root, "bug", "BUG-9");
    const rec = () => new Promise<string>((res) => { const c = spawn(process.execPath, ["--no-warnings", join(HERE, "lifecycle-lock.ts"), "recover", "bug:BUG-9", "--root", root, "--expect", s5.lock_bytes_sha256], { stdio: ["ignore", "pipe", "ignore"] }); let o = ""; c.stdout.on("data", (d) => (o += d)); c.on("close", () => res(JSON.parse(o).outcome)); });
    const outs = (await Promise.all([rec(), rec()])).sort();
    check("29 two simultaneous recoveries: one recovers, the other finds it busy or already gone", outs.filter((o) => o === "LOCK_RECOVERED").length === 1 && outs.every((o) => ["LOCK_RECOVERED", "RECOVERY_BUSY", "UNLOCKED"].includes(o)) && !existsSync(path), JSON.stringify(outs));
    check("30 leftover temp files from an interrupted acquisition never block a new lock", (() => { writeFileSync(`${path}.123.abc.tmp`, "x"); const h = acquire(root, "bug", "BUG-9", "t"); const ok = "token" in h; if (ok) release(h as any); return ok; })());
  }

  /* ── atomic, compare-before-write file replacement ── */
  {
    const d = join(TMP, "files");
    mkdirSync(d);
    const f = join(d, "x.json");
    writeFileSync(f, "one\r\n");
    check("31 temp names are unique per call", tempName(f) !== tempName(f));
    check("32 a write over unexpected content is CONTENT_CHANGED and keeps the other change", (() => { const r = writeAtomic(f, "two\n", { expect: Buffer.from("zero\n") }); return !r.ok && r.code === "CONTENT_CHANGED" && readFileSync(f, "utf-8") === "one\r\n"; })());
    check("33 a write over the expected bytes replaces them exactly (CRLF kept as given)", writeAtomic(f, "two\r\n", { expect: Buffer.from("one\r\n") }).ok && readFileSync(f, "utf-8") === "two\r\n");
    check("34 no temp file is left behind", readdirSync(d).join() === "x.json");
    check("35 writeOnce never overwrites other content", (() => { const r = writeOnce(f, Buffer.from("three\n")); return !r.ok && readFileSync(f, "utf-8") === "two\r\n"; })());
    check("36 writeOnce of identical content is a no-op", (() => { const r = writeOnce(f, Buffer.from("two\r\n")); return r.ok && r.written === false; })());
  }

  /* ── CLI and registration ── */
  {
    const root = repo();
    const out = JSON.parse(spawnSync(process.execPath, ["--no-warnings", join(HERE, "lifecycle-lock.ts"), "status", "bug:BUG-1", "--root", root], { encoding: "utf-8" }).stdout);
    check("37 CLI status prints one JSON object", out.outcome === "UNLOCKED");
    check("38 the suite is registered", readFileSync(join(REPO_ROOT, "scripts/check.ts"), "utf-8").includes('"lifecycle-lock"'));
  }

  /* ── 0.9.6 (DEV-16 B1): the feature namespace ── */
  {
    const root = repo();
    const dir = lockDir(root) as string;
    const k = featureLockKey("checkout-v2") as string;
    check("F1 a feature lock key is f + 32 hex digits of sha256 over the folded slug", k === `f${createHash("sha256").update("checkout-v2").digest("hex").slice(0, 32)}`);
    check("F2 the key is a valid lock key, the file is feature-<key>.lock", lockPath(dir, "feature", k) === join(dir, `feature-${k}.lock`));
    const long = `a${"b".repeat(127)}`;
    check("F3 a 128-character slug names one 33-character key", featureLockKey(long)?.length === 33 && lockPath(dir, "feature", featureLockKey(long) as string) !== null);
    check("F4 a slug longer than 128 characters, or not a slug, names no key", featureLockKey(`${long}c`) === null && featureLockKey("../x") === null && featureLockKey("") === null && featureLockKey("a b") === null);
    check("F5 the same feature in another case shares one key", featureLockKey("Checkout-V2") === k);
    check("F6 the lock's slug rule is exactly feature-docs.ts FEATURE_SLUG", FEATURE_SLUG.source === FEATURE_SLUG_DOCS.source && FEATURE_SLUG.flags === FEATURE_SLUG_DOCS.flags);
    check("F7 the bug lock file name is unchanged (bug-<folded key>.lock)", lockPath(dir, "bug", "BUG-44") === join(dir, "bug-bug-44.lock"));
    check("F8 a bug key can never produce a feature- file, and only a hashed key names a feature lock (a raw name, such as a bug key, names none)", !(lockPath(dir, "bug", k) as string).includes("feature-") && lockPath(dir, "feature", "BUG-44") === null && lockPath(dir, "feature", "checkout-v2") === null && lockPath(dir, "feature", k.toUpperCase()) === null);

    // withFeatureLock: runs the operation under the lock and releases it.
    let inside: any = null;
    const r = withFeatureLock(root, "checkout-v2", "test op", () => { inside = lockStatus(root, "feature", k); return 7; });
    check("F9 withFeatureLock runs the operation holding the feature's lock, the owner op naming feature:<slug>", r === 7 && inside?.outcome === "LOCKED" && inside.owner?.op === "test op feature:checkout-v2");
    check("F10 the lock is released afterwards", lockStatus(root, "feature", k).outcome === "UNLOCKED");
    const t0 = Date.now();
    let nested: any = null;
    withFeatureLock(root, "checkout-v2", "outer", () => { nested = withFeatureLock(root, "Checkout-V2", "inner", () => "ran"); });
    check("F11 a nested acquisition of the same feature (any case) is LOCK_NESTED at once — the inner operation never runs, no wait on itself", nested?.outcome === "LOCK_NESTED" && Date.now() - t0 < 1000);
    check("F12 after LOCK_NESTED the outer lock is still released", lockStatus(root, "feature", k).outcome === "UNLOCKED");
    let threw = false;
    try { withFeatureLock(root, "checkout-v2", "throws", () => { throw new Error("boom"); }); } catch { threw = true; }
    check("F13 an operation that throws still releases the lock", threw && lockStatus(root, "feature", k).outcome === "UNLOCKED" && withFeatureLock(root, "checkout-v2", "again", () => "ok") === "ok");
    check("F14 an invalid slug is LOCK_KEY_INVALID — the operation never runs", (withFeatureLock(root, "../x", "op", () => "ran") as any).outcome === "LOCK_KEY_INVALID");
    const nogit = join(TMP, "nogit-feature");
    mkdirSync(nogit, { recursive: true });
    const un = withFeatureLock(nogit, "checkout-v2", "op", () => "ran") as any;
    check("F15 outside a git repository: LOCK_UNAVAILABLE, saying Feature Flow needs a Git repository — never an unlocked run", un.outcome === "LOCK_UNAVAILABLE" && /Feature Flow approval and implementation need a Git repository/.test(un.reason));
    check("F16 the bug LOCK_UNAVAILABLE message is unchanged", /the Bug Flow's lifecycle state is changed only under its lock there; nothing was written$/.test((acquire(nogit, "bug", "BUG-1", "op") as any).reason));
    const bugAndFeature = withFeatureLock(root, "BUG-44", "feature op", () => { const h = acquire(root, "bug", "BUG-44", "bug op"); const ok = "token" in h; if (ok) release(h as any); return ok; });
    check("F17 a feature lock never excludes a bug lock of the same name (separate namespaces)", bugAndFeature === true);

    // Contention across processes: a live holder → LOCK_BUSY naming the feature; never taken over.
    const code = `import(${JSON.stringify(MODULE_URL)}).then((m) => { const h = m.acquire(${JSON.stringify(root)}, "feature", m.featureLockKey("checkout-v2"), "test holder feature:checkout-v2"); process.stdout.write(("token" in h) ? "held\\n" : "busy\\n"); setInterval(() => {}, 1000); });`;
    const c = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
    await new Promise<void>((res) => c.stdout.once("data", () => res()));
    const busy = withFeatureLock(root, "CHECKOUT-v2", "approve", () => "ran") as any;
    check("F18 another process holds the feature: LOCK_BUSY after a bounded wait, naming the feature, its owner and the recovery route — the operation never runs", busy.outcome === "LOCK_BUSY" && busy.feature === "CHECKOUT-v2" && busy.owner?.pid === c.pid && /recover feature:CHECKOUT-v2/.test(busy.route?.recover ?? ""));
    const cli = (...a: string[]) => JSON.parse(spawnSync(process.execPath, ["--no-warnings", join(HERE, "lifecycle-lock.ts"), ...a], { encoding: "utf-8" }).stdout);
    const st = cli("status", "feature:checkout-v2", "--root", root);
    check("F19 CLI status feature:<slug> shows the work, the lock path and the owner (its op names the slug)", st.work === "feature:checkout-v2" && st.outcome === "LOCKED" && st.lock_path.endsWith(`feature-${k}.lock`) && /feature:checkout-v2/.test(st.owner?.op ?? ""));
    check("F20 recover refuses while the owner is alive — positive evidence is never overridden", cli("recover", "feature:checkout-v2", "--root", root, "--expect", st.lock_bytes_sha256).outcome === "LOCK_OWNER_NOT_PROVEN_GONE");
    await new Promise<void>((done) => { c.once("exit", () => done()); c.kill("SIGKILL"); });
    check("F21 recover with bytes other than the ones inspected is STATE_CHANGED", cli("recover", "feature:checkout-v2", "--root", root, "--expect", `sha256:${"0".repeat(64)}`).outcome === "STATE_CHANGED");
    const st2 = cli("status", "feature:checkout-v2", "--root", root);
    check("F22 the holder is gone: the lock is still there (no automatic recovery) and status says it is recoverable", st2.outcome === "LOCKED" && st2.assessment?.recoverable_by_helper === true);
    check("F23 explicit recovery with the inspected bytes removes it", cli("recover", "feature:checkout-v2", "--root", root, "--expect", st2.lock_bytes_sha256).outcome === "LOCK_RECOVERED" && lockStatus(root, "feature", k).outcome === "UNLOCKED");
    check("F24 CLI refuses a feature name that is not a slug", cli("status", "feature:../x", "--root", root).outcome === "LOCK_KEY_INVALID");
    const bugStatus = cli("status", "bug:BUG-1", "--root", root);
    check("F25 CLI status bug:<key> output is unchanged (no work field; the 0.9.5 keys)", JSON.stringify(Object.keys(bugStatus).sort()) === JSON.stringify(["lock_path", "ok", "outcome", "recovery_guard"]) && bugStatus.lock_path.endsWith("bug-bug-1.lock"));
    // Only withFeatureLock and the CLI compute the feature key: no production module acquires "feature" directly.
    const direct = readdirSync(HERE).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "lifecycle-lock.ts").filter((f) => /acquire\([^)]*["']feature["']/.test(readFileSync(join(HERE, f), "utf-8")));
    check("F26 no module calls acquire(…, \"feature\", …) directly", direct.length === 0, direct.join(", "));
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
console.log(failures === 0 ? "\nall lifecycle-lock checks passed" : `\n${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
