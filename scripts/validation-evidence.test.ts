/**
 * validation-evidence.test.ts
 *
 * DEV-23 (0.9.5): a validation checkpoint's optional `evidence` file is judged by one rule when
 * the checkpoint is recorded and whenever the validation is credited later (resume, complete).
 * Reported in two real Windows sessions (YSV-426 on 0.9.2, YSV-430 on 0.9.3): a free-text result
 * summary passed as `evidence` was accepted (hash null) and later refused at completion as
 * "evidence … is gone", forcing a rerun of every validation.
 *
 * Every scenario runs against a real git repository (Feature Flow fixture); the Bug Flow cases —
 * the gate, closed and reactivated bugs, developer replans, same-cycle corrections — are in
 * bug-lifecycle.test.ts § 12f. Platform-specific cases say so: a junction exists only on Windows,
 * a FIFO and chmod-unreadable files only on POSIX; each is reported INFO where it cannot run.
 *
 *   node scripts/validation-evidence.test.ts
 */

import { spawnSync, execFileSync } from "child_process";
import { createHash } from "crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { join, dirname, relative } from "path";
import { featureRepo, put, git, tmpRoot, FEATURE as F, CODE2, TEST1, TEST_CMD, type FeatureRepo } from "./feature-fixture.ts";
import { readTaskState, resumeTask, stateFilePath, writeCheckpoint, writeTaskState } from "./task-state.ts";
import { evidenceCredit, inspectEvidence, summaryProblem, SUMMARY_MAX } from "./validation-evidence.ts";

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
const info = (s: string) => console.log(`INFO  ${s}`);
if (spawnSync("git", ["--version"]).status !== 0) {
  console.log("SUITE SKIPPED: git is not installed.");
  process.exit(0);
}
const WIN = process.platform === "win32";
const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
const sha = (b: string | Buffer) => `sha256:${createHash("sha256").update(b).digest("hex")}`;
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf-8");
const flat = (s: string) => s.replace(/\s+/g, " ");
const TMP = tmpRoot("validation-evidence-");
const LINT = "npm run lint";
const HASH = /^sha256:[0-9a-f]{64}$/;

let n = 0;
interface Run extends FeatureRepo { runId: string; cp: (payload: Record<string, unknown>) => any; store: () => string }
/** A feature repository with build/ ignored, T1 in progress, its hook written. */
function run(o: { git?: boolean } = {}): Run {
  const r = featureRepo(TMP, `r${++n}`);
  put(r.root, ".gitignore", "node_modules/\nbuild/\n");
  git(r.root, "add", "-A");
  git(r.root, "commit", "-qm", "ignore build output");
  if (o.git === false) rmSync(join(r.root, ".git"), { recursive: true, force: true });
  const s = writeTaskState(r.root, F, "T1", "in-progress", { platform: "react" } as any, r.tb, { mode: "start" } as any);
  if (s.status !== "written") throw new Error(`fixture start: ${s.summary}`);
  put(r.root, CODE2, "export function useLogin() { return 2; }\n");
  const runId = s.runId as string;
  return {
    ...r,
    runId,
    cp: (payload) => writeCheckpoint(r.root, F, "T1", runId, "validation", { command: LINT, result: "pass", exitCode: 0, basis: ["row:acceptance criteria"], ...payload }, r.tb),
    store: () => readFileSync(stateFilePath(r.root, F), "utf-8"),
  };
}
const DT = { framework: "jest", required: true, testsChanged: [TEST1], justification: null, runs: [{ command: TEST_CMD, result: "pass" }], notRunReason: null };
const completePayload = (validation = [{ command: LINT, result: "pass" }, { command: TEST_CMD, result: "pass" }]) => ({
  platform: "react", filesChanged: [CODE2, TEST1], standardIds: [], validation,
  acceptanceCriteria: [{ criterion: "useLogin submits the code and stores the session", met: true }],
  developerTesting: DT, deviations: [], blockers: [],
  accessibility: { applicable: false, reason: "fixture: no accessibility surface", standardIds: [], checks: [] },
});
const complete = (r: Run, validation?: Array<{ command: string; result: string }>) => writeTaskState(r.root, F, "T1", "complete", completePayload(validation) as any, r.tb);
const lastValidation = (r: Run) => {
  const ex = readTaskState(r.root, F, r.tb).tasks["T1"].execution;
  return ex?.validations[ex.validations.length - 1];
};
/** Rewrite the stored record as an older plugin wrote it (the legacy and tamper cases). */
function setStoredEvidence(r: Run, evidence: unknown): void {
  const p = stateFilePath(r.root, F);
  const j = JSON.parse(readFileSync(p, "utf-8"));
  const vs = j.tasks.T1.execution.validations;
  if (evidence === "__delete_key__") delete vs[vs.length - 1].evidence;
  else vs[vs.length - 1].evidence = evidence;
  writeFileSync(p, `${JSON.stringify(j, null, 2)}\n`);
}
const rerunReason = (r: Run) => {
  const v = resumeTask(r.root, F, "T1", r.tb);
  return { v, reason: v.validations.rerun.find((x) => x.command === LINT)?.reason ?? "", carried: v.validations.carried.some((x) => x.command === LINT) };
};

try {
  /* ── 1. checkpoint creation ───────────────────────────────────────── */
  {
    const r = run();
    put(r.root, "build/lint.log", "0 problems\n");
    const ok = r.cp({ evidence: "build/lint.log" });
    const v = lastValidation(r);
    check("CR-1 a regular, ignored report file is accepted as evidence", ok.status === "written", ok.summary);
    check("CR-1b its content hash is bound when recorded (never null)", v?.evidence?.path === "build/lint.log" && v.evidence.hash === sha("0 problems\n"), JSON.stringify(v?.evidence));
    put(r.root, "build/lint report (final).log", "ok\n");
    const sp = r.cp({ evidence: "build/lint report (final).log" });
    check("CR-2 a file name with spaces and parentheses is a valid path, not free text", sp.status === "written" && lastValidation(r)?.evidence?.path === "build/lint report (final).log", sp.summary);
    const abs = r.cp({ evidence: join(r.root, "build/lint.log") });
    check("CR-2b an absolute path inside the repository is accepted and stored repository-relative", abs.status === "written" && lastValidation(r)?.evidence?.path === "build/lint.log", abs.summary);
    const none = r.cp({});
    check("CR-3 no evidence is accepted, recorded as null", none.status === "written" && lastValidation(r)?.evidence === null);
    const sum = r.cp({ summary: "eslint: 0 errors, 2 pre-existing warnings" });
    check("CR-4 a one-line summary is accepted and stored as informational text", sum.status === "written" && lastValidation(r)?.summary === "eslint: 0 errors, 2 pre-existing warnings" && lastValidation(r)?.evidence === null);
    check("CR-4b a summary of exactly the maximum length is accepted", r.cp({ summary: "x".repeat(SUMMARY_MAX) }).status === "written");

    const before = r.store();
    const bad = (payload: Record<string, unknown>) => {
      const w = r.cp(payload);
      return { w, unchanged: r.store() === before };
    };
    for (const [id, v, why] of [
      ["CR-5a", 42, "a number"], ["CR-5b", "", "empty"], ["CR-5c", "   ", "whitespace"], ["CR-5d", ["a.log"], "a list"],
      ["CR-5e", "x".repeat(SUMMARY_MAX + 1), "too long"], ["CR-5f", "line one\nline two", "two lines"], ["CR-5g", "a\u2028b", "a Unicode line separator"],
    ] as Array<[string, unknown, string]>) {
      const { w, unchanged } = bad({ summary: v });
      check(`${id} an invalid summary (${why}) is refused, naming the summary field, and nothing is written`, w.status === "refused" && w.reason === "invalid-checkpoint" && w.field === "summary" && unchanged, w.summary);
    }

    const free = bad({ evidence: "webpack 5.106.2 compiled with 3 warnings, exit 0" });
    check("CR-6 free text passed as evidence is refused at the checkpoint (EVIDENCE_MISSING) — the YSV-426 / YSV-430 input", free.w.status === "refused" && free.w.reason === "invalid-checkpoint" && free.w.field === "evidence" && free.w.problem === "EVIDENCE_MISSING", free.w.summary);
    check("CR-6b …and the store is byte-identical — a rejected checkpoint persists nothing", free.unchanged);
    const msg = free.w.summary as string;
    check("CR-6c the diagnostic names the field, the problem, that evidence is optional, the summary field and the immediate retry",
      /evidence "webpack/.test(msg) && /names no existing file/.test(msg) && /optional/.test(msg) && /summary/.test(msg) && /retry this same checkpoint/.test(msg) && /Do not rerun/.test(msg), msg);
    check("CR-6d …and says the value reads like a description", /reads like a description/.test(msg));
    for (const [id, v, code] of [
      ["CR-7", "build/never-written.log", "EVIDENCE_MISSING"],
      ["CR-8a", "", "EVIDENCE_EMPTY"], ["CR-8b", "  ", "EVIDENCE_EMPTY"],
      ["CR-9a", 7, "EVIDENCE_NOT_STRING"], ["CR-9b", null, "EVIDENCE_NOT_STRING"], ["CR-9c", { path: "build/lint.log", hash: null }, "EVIDENCE_NOT_STRING"],
      ["CR-10", "build", "EVIDENCE_NOT_A_FILE"],
      ["CR-11a", "../outside.log", "EVIDENCE_OUTSIDE_REPOSITORY"], ["CR-11b", join(TMP, "scratchpad-build.log"), "EVIDENCE_OUTSIDE_REPOSITORY"], ["CR-11c", ".", "EVIDENCE_OUTSIDE_REPOSITORY"],
      ["CR-12a", "C:build.log", "EVIDENCE_UNSAFE_PATH"], ["CR-12b", "\\\\server\\share\\build.log", "EVIDENCE_UNSAFE_PATH"], ["CR-12c", "//server/share/build.log", "EVIDENCE_UNSAFE_PATH"],
      ["CR-12d", "\\\\?\\C:\\repo\\build.log", "EVIDENCE_UNSAFE_PATH"], ["CR-12e", "build/lint.log\0.txt", "EVIDENCE_UNSAFE_PATH"],
    ] as Array<[string, unknown, string]>) {
      writeFileSync(join(TMP, "scratchpad-build.log"), "outside\n");
      const { w, unchanged } = bad({ evidence: v });
      check(`${id} evidence ${JSON.stringify(v)?.slice(0, 40)} is refused (${code}) and nothing is written`, w.status === "refused" && w.problem === code && w.field === "evidence" && unchanged, `${w.problem}: ${w.summary}`);
    }

    // Links: an escape, and an in-repository link (the target could be retargeted later).
    writeFileSync(join(TMP, "secret.log"), "outside the repository\n");
    symlinkSync(join(TMP, "secret.log"), join(r.root, "build/escape.log"));
    mkdirSync(join(TMP, "outdir"), { recursive: true });
    writeFileSync(join(TMP, "outdir/x.log"), "x\n");
    symlinkSync(join(TMP, "outdir"), join(r.root, "build/linked-dir"), WIN ? "junction" : "dir");
    symlinkSync(join(r.root, "build/lint.log"), join(r.root, "build/alias.log"));
    for (const [id, v] of [["CR-13a", "build/escape.log"], ["CR-13b", "build/linked-dir/x.log"], ["CR-13c", "build/alias.log"]]) {
      const { w, unchanged } = bad({ evidence: v });
      check(`${id} ${v} passes through a link and is refused (EVIDENCE_LINKED), nothing written`, w.status === "refused" && w.problem === "EVIDENCE_LINKED" && unchanged, `${w.problem}: ${w.summary}`);
    }
    if (WIN) check("CR-13d (Windows) the escaping directory link above is an NTFS junction and is refused", true);
    else info("CR-13d junction escape: Windows only — on this platform the same path is a directory symlink (CR-13b); runs in the bug-lifecycle-windows CI job");

    if (!WIN && !isRoot) {
      put(r.root, "build/locked.log", "secret\n");
      chmodSync(join(r.root, "build/locked.log"), 0o000);
      const { w, unchanged } = bad({ evidence: "build/locked.log" });
      check("CR-14 an unreadable file is refused (EVIDENCE_UNREADABLE), nothing written", w.problem === "EVIDENCE_UNREADABLE" && unchanged, `${w.problem}: ${w.summary}`);
      chmodSync(join(r.root, "build/locked.log"), 0o644);
      const fifo = spawnSync("mkfifo", [join(r.root, "build/pipe.log")]);
      if (fifo.status === 0) {
        // In a child process with a time bound: a checkpoint that blocks reading the pipe (as the
        // pre-0.9.5 check did) is a failed assertion here, never a hung suite.
        const script = `import { writeCheckpoint } from ${JSON.stringify(new URL("./task-state.ts", import.meta.url).href)};
const w = writeCheckpoint(${JSON.stringify(r.root)}, ${JSON.stringify(F)}, "T1", ${JSON.stringify(r.runId)}, "validation", { command: "npm run lint", result: "pass", basis: ["row:acceptance criteria"], evidence: "build/pipe.log" }, ${JSON.stringify(r.tb)});
process.stdout.write(JSON.stringify(w));`;
        const c = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", script], { encoding: "utf-8", timeout: 20_000 });
        let w: any = null;
        try { w = JSON.parse(c.stdout); } catch { /* reported below */ }
        check("CR-15 a FIFO is a special file: refused without blocking (EVIDENCE_NOT_A_FILE)", c.error === undefined && w?.problem === "EVIDENCE_NOT_A_FILE" && r.store() === before,
          c.error ? `the checkpoint did not return within 20 s (${(c.error as Error).message}) — it blocked reading the pipe` : `${w?.problem}: ${w?.summary ?? c.stderr.slice(0, 200)}`);
      } else info("CR-15 mkfifo unavailable: FIFO case not run");
    } else info("CR-14/15 unreadable and FIFO files: POSIX non-root only — not run here");

    // FI. The link walk and the physical resolution are separate filesystem calls; another
    // process could insert a link between them. Reproduced deterministically by standing in for
    // the resolution: the resolved file must still be inside the repository and be the file named.
    const outsideFile = join(TMP, "secret.log");
    const fiOut = inspectEvidence(r.root, "build/lint.log", process.platform, { resolvePhysical: () => outsideFile });
    check("FI-1 a path that resolves outside the repository after the walk (a link inserted in between) is refused (EVIDENCE_OUTSIDE_REPOSITORY)", !fiOut.ok && fiOut.problem === "EVIDENCE_OUTSIDE_REPOSITORY", JSON.stringify(fiOut));
    // The stand-in resolver answers as the real one does: physical paths, under the root's physical
    // spelling (on Windows the long name — the fixture's temporary root may be an 8.3 short name).
    const physicalRoot = realpathSync.native(r.root);
    const fiElse = inspectEvidence(r.root, "build/lint.log", process.platform, { resolvePhysical: () => join(physicalRoot, "src/app.ts") });
    check("FI-2 a path that resolves to a different file inside the repository after the walk is refused (EVIDENCE_LINKED)", !fiElse.ok && fiElse.problem === "EVIDENCE_LINKED", JSON.stringify(fiElse));
    const fiCase = inspectEvidence(r.root, "build/lint.log", process.platform, { resolvePhysical: (a) => join(physicalRoot, relative(realpathSync(r.root), a)) });
    check("FI-3 the identity resolution (the root re-spelled physically, nothing else) is accepted — the seam alone changes nothing", fiCase.ok === true);

    // Windows-only string forms, judged as Windows would (platform injected).
    for (const [id, v] of [["CR-16a", "build/lint.log:hidden"], ["CR-16b", "build/NUL"], ["CR-16c", "build/com1.log"], ["CR-16d", "build/lint.log."], ["CR-16e", "build/lint.log "]]) {
      const w = inspectEvidence(r.root, v, "win32");
      check(`${id} (Windows rules) ${JSON.stringify(v)} is refused as unsafe`, !w.ok && w.problem === "EVIDENCE_UNSAFE_PATH", JSON.stringify(w));
    }
    check("CR-16f the Windows rules do not refuse an ordinary name with spaces", inspectEvidence(r.root, "build/lint report (final).log", "win32").ok === true);
    if (WIN) {
      const bs = r.cp({ evidence: "build\\lint.log" });
      check("CR-16g (Windows) backslashes are accepted and stored with forward slashes", bs.status === "written" && lastValidation(r)?.evidence?.path === "build/lint.log", bs.summary);
    } else info("CR-16g backslash separators: Windows only (on POSIX a backslash is part of a file name)");

    if (existsSync(join(r.root, "BUILD/LINT.LOG"))) {
      const ci = r.cp({ evidence: "BUILD/LINT.LOG" });
      check("CR-17 case-insensitive filesystem: another letter case names the same file and is stored in its real case", ci.status === "written" && lastValidation(r)?.evidence?.path === "build/lint.log", ci.summary);
    } else info("CR-17 case-sensitive filesystem: the letter-case case does not apply");

    const allHashed = readTaskState(r.root, F, r.tb).tasks["T1"].execution?.validations.every((x) => x.evidence === null || (typeof x.evidence.hash === "string" && HASH.test(x.evidence.hash)));
    check("CR-18 no checkpoint recorded since DEV-23 holds evidence with a null hash", allHashed === true);
  }

  /* ── 2. git artifact state (decision 3) ─────────────────────────────── */
  {
    const r = run();
    put(r.root, "lint.log", "0 problems\n");
    const u = r.cp({ evidence: "lint.log" });
    check("G-1 an untracked file git does not ignore is refused (EVIDENCE_OUT_OF_SCOPE_CHANGE) — resume would stop on it", u.status === "refused" && u.problem === "EVIDENCE_OUT_OF_SCOPE_CHANGE" && /does not ignore/.test(u.summary), u.summary);
    put(r.root, "build/lint.log", "0 problems\n");
    check("G-2 an ignored report is accepted", r.cp({ evidence: "build/lint.log" }).status === "written");
    check("G-3 a tracked, unchanged file is accepted", r.cp({ evidence: "src/app.ts" }).status === "written");
    put(r.root, "src/app.ts", "export const app = 2;\n");
    const tm = r.cp({ evidence: "src/app.ts" });
    check("G-4 a tracked file with uncommitted changes the task does not own is refused", tm.problem === "EVIDENCE_OUT_OF_SCOPE_CHANGE" && /tracked file/.test(tm.summary), tm.summary);
    put(r.root, "src/app.ts", "export const app = 1;\n");
    check("G-5 a file the task owns (changed by the task) is accepted", r.cp({ evidence: CODE2 }).status === "written");
    // A pre-existing untracked file, unchanged since the run began, is the developer's — accepted;
    // once changed it would be a pre-existing change and is refused.
    const p = featureRepo(TMP, `r${++n}`);
    put(p.root, "notes.log", "before the run\n");
    const s = writeTaskState(p.root, F, "T1", "in-progress", { platform: "react" } as any, p.tb, { mode: "start" } as any);
    const cpP = (ev: string) => writeCheckpoint(p.root, F, "T1", s.runId as string, "validation", { command: LINT, result: "pass", basis: ["row:acceptance criteria"], evidence: ev }, p.tb);
    check("G-6 an untracked file already present and unchanged when the run began is accepted", cpP("notes.log").status === "written");
    put(p.root, "notes.log", "changed during the run\n");
    check("G-7 …once it changes it is refused (resume would report a pre-existing change)", cpP("notes.log").problem === "EVIDENCE_OUT_OF_SCOPE_CHANGE");
    // A git failure in a git-backed run is a refusal, never "ignored".
    const idx = join(TMP, "broken-index");
    writeFileSync(idx, "not an index");
    const before = r.store();
    process.env.GIT_INDEX_FILE = idx;
    let gf: any;
    try {
      gf = r.cp({ evidence: "build/lint.log" });
    } finally {
      delete process.env.GIT_INDEX_FILE;
    }
    check("G-8 git status failing in a git-backed run refuses the evidence (EVIDENCE_GIT_UNINSPECTABLE), nothing written", gf.problem === "EVIDENCE_GIT_UNINSPECTABLE" && r.store() === before, gf.summary);
    // A run that began outside git keeps its behaviour: no git state to judge.
    const ng = run({ git: false });
    put(ng.root, "lint.log", "0 problems\n");
    check("G-9 a run that began outside git accepts a valid file without a git check (unchanged non-git behaviour)", ng.cp({ evidence: "lint.log" }).status === "written");
    check("G-10 …but still never accepts free text there", ng.cp({ evidence: "exit 0" }).problem === "EVIDENCE_MISSING");
  }

  /* ── 3. evidence integrity at resume and completion ─────────────────── */
  {
    const mk = () => {
      const r = run();
      put(r.root, "build/lint.log", "0 problems\n");
      r.cp({ evidence: "build/lint.log" });
      return r;
    };
    const u = mk();
    const ru = rerunReason(u);
    check("I-1 unchanged evidence: the validation is carried on resume", ru.carried && ru.v.validations.warnings.length === 0, JSON.stringify(ru.v.validations));
    const cu = complete(u);
    check("I-1b …and completion is written", cu.status === "written" && cu.warnings === undefined, cu.summary);

    const cases: Array<[string, (r: Run) => void, RegExp]> = [
      ["I-2 modified", (r) => put(r.root, "build/lint.log", "0 problems\n1 more line\n"), /changed after it was recorded/],
      ["I-3 deleted", (r) => rmSync(join(r.root, "build/lint.log")), /was deleted or moved after it was recorded/],
      ["I-4 replaced with a directory", (r) => { rmSync(join(r.root, "build/lint.log")); mkdirSync(join(r.root, "build/lint.log")); }, /no longer a regular file/],
      ["I-5 its directory replaced by a link to an identical copy", (r) => {
        const copy = join(TMP, `copy-${++n}`);
        mkdirSync(copy, { recursive: true });
        writeFileSync(join(copy, "lint.log"), "0 problems\n");
        renameSync(join(r.root, "build"), join(r.root, "build-moved"));
        symlinkSync(copy, join(r.root, "build"), WIN ? "junction" : "dir");
      }, /no longer resolves safely/],
    ];
    if (!WIN && !isRoot) cases.push(["I-6 made unreadable", (r) => chmodSync(join(r.root, "build/lint.log"), 0o000), /can no longer be read/]);
    else info("I-6 unreadable after recording: POSIX non-root only");
    for (const [name, mutate, re] of cases) {
      const r = mk();
      mutate(r);
      const { reason, carried } = rerunReason(r);
      const c = complete(r);
      check(`${name}: resume schedules a rerun with the exact reason`, !carried && re.test(reason), reason);
      check(`${name}: completion is refused with the same reason — resume and completion agree`, c.status === "refused" && c.reason === "complete-with-stale-validation" && re.test(c.summary), c.summary);
      if (name.startsWith("I-6")) chmodSync(join(r.root, "build/lint.log"), 0o644);
    }
  }

  /* ── 4. legacy records ──────────────────────────────────────────────── */
  {
    // As 0.9.2 / 0.9.3 stored it: free text as the path, hash null.
    const r = run();
    r.cp({});
    setStoredEvidence(r, { path: "exit 0, no output", hash: null });
    const legacyBytes = r.store();
    const lr = rerunReason(r);
    check("L-1 an explicit legacy hash:null is credited as no evidence: the validation is carried", lr.carried, JSON.stringify(lr.v.validations));
    check("L-2 …with an explicit warning that it was never content-bound", lr.v.validations.warnings.some((w) => w.command === LINT && /without a content hash/.test(w.warning) && /not credited as evidence/.test(w.warning)));
    check("L-3 resume does not rewrite the legacy record", r.store() === legacyBytes);
    const lc = complete(r);
    check("L-4 completion is written, carrying the warning", lc.status === "written" && (lc.warnings ?? []).some((w) => /without a content hash/.test(w)), JSON.stringify(lc));
    const kept = readTaskState(r.root, F, r.tb).tasks["T1"].execution?.validations.find((v) => v.command === LINT);
    check("L-5 the historical evidence fields are preserved verbatim on the terminal record", kept?.evidence?.path === "exit 0, no output" && kept.evidence.hash === null);

    // A file created later at the legacy path is never credited.
    const lt = run();
    lt.cp({});
    setStoredEvidence(lt, { path: "build/lint.log", hash: null });
    put(lt.root, "build/lint.log", "written after the checkpoint\n");
    const cr = evidenceCredit(lt.root, { path: "build/lint.log", hash: null });
    check("L-6 a file created later at a legacy path is not credited retrospectively (still legacy-unbound, never verified)", cr.kind === "legacy-unbound" && rerunReason(lt).v.validations.warnings.length === 1);

    // Malformed is not legacy.
    for (const [id, ev] of [
      ["L-7a", { path: "build/lint.log" }], ["L-7b", { path: "build/lint.log", hash: "md5:abc" }], ["L-7c", { path: "build/lint.log", hash: "" }],
      ["L-7d", "build/lint.log"], ["L-7e", { path: "", hash: null }], ["L-7f", { hash: null }], ["L-7g", { path: "build/lint.log", hash: 0 }], ["L-7h", ["build/lint.log", null]],
    ] as Array<[string, unknown]>) {
      const m = run();
      put(m.root, "build/lint.log", "x\n");
      m.cp({ evidence: "build/lint.log" });
      setStoredEvidence(m, ev);
      const { reason, carried } = rerunReason(m);
      check(`${id} malformed evidence ${JSON.stringify(ev)} is not treated as legacy null: rerun`, !carried && /malformed/.test(reason), reason);
      // The diagnostic says which part is malformed (contract § Validation evidence): a record with
      // no path or no hash key is reported as such, a present but invalid hash as an invalid hash.
      const noKey = typeof ev === "object" && ev !== null && !Array.isArray(ev) && (!("hash" in ev) || typeof (ev as any).path !== "string" || (ev as any).path === "");
      const badHash = typeof ev === "object" && ev !== null && !Array.isArray(ev) && "hash" in ev && typeof (ev as any).path === "string" && (ev as any).path !== "";
      if (noKey) check(`${id}b …reported as a record with no path or no hash`, /no path or no hash/.test(reason), reason);
      else if (badHash) check(`${id}b …reported as a malformed hash`, /evidence hash for .* is malformed/.test(reason), reason);
    }
    const dk = run();
    dk.cp({});
    setStoredEvidence(dk, "__delete_key__");
    check("L-7i a record with no evidence key at all reads as no evidence (the field was always present; absence predates nothing)", rerunReason(dk).carried);

    // A pre-0.9.5 record with a real hash is integrity-checked.
    const rh = run();
    put(rh.root, "build/lint.log", "0 problems\n");
    rh.cp({});
    setStoredEvidence(rh, { path: "build/lint.log", hash: sha("0 problems\n") });
    check("L-8 a legacy record with a real hash is verified when the file is unchanged", rerunReason(rh).carried);
    put(rh.root, "build/lint.log", "edited\n");
    check("L-8b …and refused once it changed", /changed after it was recorded/.test(rerunReason(rh).reason));
    const rd = run();
    mkdirSync(join(rd.root, "build/reports"), { recursive: true });
    rd.cp({});
    setStoredEvidence(rd, { path: "build/reports", hash: sha("whatever") });
    check("L-8c a legacy directory evidence (accepted before 0.9.5) is no longer credited: rerun", /no longer a regular file/.test(rerunReason(rd).reason));

    // Legacy credit never bypasses freshness.
    const lf = run();
    lf.cp({});
    setStoredEvidence(lf, { path: "exit 0", hash: null });
    put(lf.root, CODE2, "export function useLogin() { return 3; }\n");
    const lfr = rerunReason(lf);
    check("L-9 a legacy null-hash validation whose covered file changed is still rerun", !lfr.carried && /changed/.test(lfr.reason), lfr.reason);
  }

  /* ── 5. recovery ────────────────────────────────────────────────────── */
  {
    const r = run();
    const rej = r.cp({ evidence: "exit 0, 0 errors" });
    const retry = r.cp({ summary: "exit 0, 0 errors" });
    check("R-1 a rejected checkpoint can be retried at once without evidence, the text in summary — no rerun", rej.status === "refused" && retry.status === "written");
    check("R-1b …and completion is then accepted on the first try", complete(r).status === "written");

    const r2 = run();
    r2.cp({ evidence: "build passed" });
    put(r2.root, "build/out.log", "compiled\n");
    check("R-2 …or retried with a log the command already wrote", r2.cp({ evidence: "build/out.log" }).status === "written" && complete(r2).status === "written");

    // Previously accepted evidence changed: completion refused; only a fresh validation clears it.
    const r3 = run();
    put(r3.root, "build/lint.log", "0 problems\n");
    r3.cp({ evidence: "build/lint.log" });
    put(r3.root, "build/lint.log", "overwritten by another run\n");
    check("R-3 changed evidence refuses completion", complete(r3).status === "refused");
    const fresh = r3.cp({ evidence: "build/lint.log", summary: "re-ran eslint: 0 problems" });
    check("R-3b a fresh validation checkpoint binds the current log and completion is accepted", fresh.status === "written" && complete(r3).status === "written", fresh.summary);
    const hist = readTaskState(r3.root, F, r3.tb).tasks["T1"].execution?.validations.filter((v) => v.command === LINT) ?? [];
    check("R-3c the earlier record is kept as history with its original hash — nothing was attached retrospectively", hist.length === 2 && hist[0].evidence?.hash === sha("0 problems\n") && hist[1].evidence?.hash === sha("overwritten by another run\n"));

    // The summary never credits anything.
    const r4 = run();
    r4.cp({ result: "fail", exitCode: 1, summary: "all checks passed" });
    const c4 = complete(r4);
    check("R-4 a failed validation with an optimistic summary still cannot be reported as passed", c4.status === "refused" && /recorded fail, reported pass/.test(c4.summary), c4.summary);
    const r5 = run();
    r5.cp({ summary: "eslint clean" });
    put(r5.root, CODE2, "export function useLogin() { return 9; }\n");
    check("R-5 a summary does not keep a validation fresh once its covered files change", !rerunReason(r5).carried);
    check("R-6 summaryProblem accepts absence and rejects non-strings", summaryProblem(undefined) === null && summaryProblem(1) !== null);
  }

  /* ── 6. resume, restart, completed tasks, deterministic proof ───────── */
  {
    const r = run();
    put(r.root, "build/lint.log", "0 problems\n");
    r.cp({ evidence: "build/lint.log" });
    const w = writeTaskState(r.root, F, "T1", "in-progress", { platform: "react" } as any, r.tb, { mode: "resume" } as any);
    check("P-1 a run with valid evidence resumes as the same run", w.status === "written" && w.runId === r.runId, w.summary);
    const c = complete(r);
    rmSync(join(r.root, "build/lint.log"));
    const view = readTaskState(r.root, F, r.tb).tasks["T1"];
    check("P-2 deleting the optional log after a valid completion does not retract deterministic proof", c.status === "written" && view.deterministicProof === true);

    const s = run();
    put(s.root, "build/lint.log", "0 problems\n");
    s.cp({ evidence: "build/lint.log" });
    rmSync(join(s.root, "build/lint.log"));
    const rs = writeTaskState(s.root, F, "T1", "in-progress", { platform: "react" } as any, s.tb, { mode: "restart" } as any);
    const ex = readTaskState(s.root, F, s.tb).tasks["T1"].execution;
    check("P-3 a restart begins a fresh run: nothing from the earlier run is credited", rs.status === "written" && ex?.validations.length === 0 && ex.restartedFrom === s.runId);
  }

  /* ── 7. guidance and contract ───────────────────────────────────────── */
  {
    const skill = flat(read("skills/platform-implementation/SKILL.md"));
    const impl = flat(read("commands/implement-task.md"));
    const contract = flat(read("docs/task-state-contract.md"));
    const agent = flat(read("agents/feature-implementer.md"));
    check("D-1 the methodology says evidence is an optional path to an existing file, never a description", /evidence[^.]*optional/i.test(skill) && /never a description/i.test(skill));
    check("D-2 the methodology names summary for descriptive text", /`summary`/.test(skill) && /500/.test(skill));
    check("D-3 the methodology shows a refused free-text example and the immediate retry", /EVIDENCE_MISSING/.test(skill) && /retry/i.test(skill));
    check("D-4 the methodology does not tell the implementer to create log files", /do not (create|write) a log/i.test(skill));
    check("D-5 implement-task distinguishes validation evidence from the accessibility check's evidence", /accessibility[^.]*evidence[^.]*(unchanged|different|free text)/i.test(impl) || /free text[^.]*accessibility/i.test(impl));
    check("D-6 the contract documents the evidence rule, summary, legacy null hashes and the problem codes",
      /EVIDENCE_OUT_OF_SCOPE_CHANGE/.test(contract) && /legacy/i.test(contract) && /`summary`/.test(contract) && /same bytes|byte-identical|same content hash/i.test(contract));
    check("D-7 the implementer agent defers to §6a, which carries the evidence rule (the agent file itself is unchanged)", /platform-implementation\/SKILL\.md` §6a/.test(agent));
    check("D-8 the changelog records DEV-23", /DEV-23/.test(read("CHANGELOG.md")));
    check("D-9 the Windows CI job runs this suite", /validation-evidence/.test(read(".github/workflows/check.yml")));
    check("D-10 check.ts registers this suite", /"validation-evidence"/.test(read("scripts/check.ts")));
  }
} finally {
  try {
    execFileSync(process.platform === "win32" ? "cmd" : "chmod", process.platform === "win32" ? ["/c", "echo"] : ["-R", "u+rwx", TMP], { stdio: "ignore" });
  } catch { /* best effort */ }
  rmSync(TMP, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nALL TESTS PASSED" : `\n${failures} TEST(S) FAILED`);
process.exit(failures > 0 ? 1 : 0);
