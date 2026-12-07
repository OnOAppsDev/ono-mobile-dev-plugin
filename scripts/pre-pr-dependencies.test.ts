/**
 * pre-pr-dependencies.test.ts
 *
 * DEV-24 (0.9.5): the Pre-PR PDF's dependencies — Python 3.7+ and a Chromium-family browser —
 * are inspected early, without blocking, by /analyze-bug, /analyze-feature and /implement-task
 * (`pre-pr.ts deps`), with exactly the rules the mandatory /pre-pr gate applies. Reported in
 * two real Windows sessions (YSV-426 on 0.9.2, YSV-430 on 0.9.3): only the Microsoft Store
 * alias stood in for Python, and nothing said so until /pre-pr, after the whole flow.
 *
 * The fake interpreters are small Node.js scripts run through the probe's executable-plus-argument
 * -prefix interface (`{ command: node, args: [script] }`), so the same cases run on macOS, Linux
 * and Windows. Cases that need a POSIX file mode or a shell-script executable on PATH say so and
 * are reported INFO elsewhere. Platform-specific *rules* (Windows candidates, exit 9009) are
 * judged by passing the platform as an argument — that is simulation, not execution on Windows.
 *
 *   node scripts/pre-pr-dependencies.test.ts
 */

import { spawnSync } from "child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "fs";
import { join, dirname } from "path";
import * as P from "./pre-pr.ts";
import * as FR from "./feature-review.ts";
import { COMMAND_STEP } from "./node-preflight.mjs";
import { CODE1, FEATURE, featureRepo, implement, reviewInput, tmpRoot, figmaEvidence } from "./feature-fixture.ts";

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
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf-8");
const WIN = process.platform === "win32";
const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
const TMP = tmpRoot("pre-pr-deps-");
const DATA = join(TMP, "plugin-data");
mkdirSync(DATA);
const W = `feature:${FEATURE}`;

/** A fake interpreter: a Node script in a directory whose name has spaces, run as `node <script> [prefix] --version`. */
const FAKES = join(TMP, "fake pythons");
mkdirSync(FAKES);
let fN = 0;
function fake(body: string): { command: string; args: string[] } {
  const p = join(FAKES, `py ${++fN}.mjs`);
  writeFileSync(p, body);
  return { command: process.execPath, args: [p] };
}
const says = (text: string, code = 0, stream: "out" | "err" = "out") =>
  fake(`process.${stream === "out" ? "stdout" : "stderr"}.write(${JSON.stringify(text)}); process.exit(${code});`);
const PY312 = says("Python 3.12.4\n");
const probe = (cands: Array<{ command: string; args: string[] }>, timeoutMs = 3000) => P.probePython({ candidates: cands, timeoutMs });

try {
  /* ── 1. Python discovery ─────────────────────────────────────────── */
  {
    const ok = probe([PY312]);
    check("PY-1 a compatible Python 3 is available, with its executable, argument prefix and version", ok.status === "available" && ok.interpreter?.command === process.execPath && ok.interpreter.args.length === 1 && ok.interpreter.version === "3.12.4", JSON.stringify(ok));
    check("PY-1b …and its path contains spaces, passed as one argument", ok.interpreter?.args[0].includes("fake pythons") === true);
    check("PY-2 Python 3.7.0, the technical minimum, is accepted", probe([says("Python 3.7.0\n")]).status === "available");
    const p36 = probe([says("Python 3.6.15\n")]);
    check("PY-3 Python 3.6 is refused as version-unsupported", p36.status === "version-unsupported" && p36.attempts[0].result === "version-unsupported", JSON.stringify(p36));
    const p2 = probe([says("Python 2.7.18\n", 0, "err")]);
    check("PY-4 Python 2 (which prints its version on stderr) is refused", p2.status === "version-unsupported" && p2.attempts[0].result === "python2", JSON.stringify(p2));
    const none = probe([{ command: "ono-no-such-python-dev24", args: [] }]);
    check("PY-5 a missing executable is missing", none.status === "missing" && none.attempts[0].result === "not-found", JSON.stringify(none));
    const store = probe([says("Python was not found; run without arguments to install from the Microsoft Store, or disable this shortcut from Settings > Manage App Execution Aliases.\n", 9009)]);
    check("PY-6 the Microsoft Store alias (its own message) is unusable, identified as the alias", store.status === "unusable" && store.attempts[0].result === "store-alias", JSON.stringify(store));
    const sus = P.classifyPythonRun({ command: "python", args: [] }, { status: 9009, stdout: "", stderr: "" }, "win32");
    check("PY-6b (Windows rules, simulated) exit 9009 without the message is only *suspected* to be the alias", sus.result === "store-alias-suspected");
    check("PY-6c …and on other platforms exit 9009 is a plain failure, never a Store diagnosis", P.classifyPythonRun({ command: "python3", args: [] }, { status: 9009, stdout: "", stderr: "" }, "linux").result === "failed");
    for (const [id, text] of [["PY-7a", "Python 3.x\n"], ["PY-7b", "Python 3.12.1\nwarning: something\n"], ["PY-7c", "Pythonic 3.12\n"], ["PY-7d", "3.12.1\n"], ["PY-7e", ""], ["PY-7f", "Python 3\n"]]) {
      const r = probe([says(text)]);
      check(`${id} malformed version output ${JSON.stringify(text)} is refused`, r.status === "unusable" && r.attempts[0].result === "malformed-version", JSON.stringify(r.attempts[0]));
    }
    const nz = probe([says("Python 3.12.4\n", 1)]);
    check("PY-8 a non-zero exit is refused even with a valid-looking version", nz.status === "unusable" && nz.attempts[0].result === "failed", JSON.stringify(nz.attempts[0]));
    if (!WIN && !isRoot) {
      const noexec = join(FAKES, "not executable");
      writeFileSync(noexec, "#!/bin/sh\necho 'Python 3.12.4'\n");
      chmodSync(noexec, 0o644);
      const ne = probe([{ command: noexec, args: [] }]);
      check("PY-9 a file that cannot be executed is unusable (permission-denied)", ne.status === "unusable" && ne.attempts[0].result === "permission-denied", JSON.stringify(ne.attempts[0]));
    } else info("PY-9 permission-denied executable: POSIX non-root only");
    const t0 = Date.now();
    const hung = probe([fake("setTimeout(() => {}, 60000);")], 500);
    const took = Date.now() - t0;
    check("PY-10 a hung candidate times out within its bound and is never accepted", hung.status === "timeout" && hung.attempts[0].result === "timeout" && took < 5000, `${hung.status} in ${took} ms`);
    // 0.9.5 release validation: a launcher whose child keeps the output pipes open must not stretch
    // the bound — whether the launcher hangs (and is killed) or exits on its own. Node's spawnSync
    // closes its pipes when the timeout fires; these pin that on every runner. The grandchild is
    // short-lived and exits by itself — the probe never kills anything but the candidate.
    // When the launcher exits on its own, the outcome depends on the platform (PR #70 Windows CI):
    // on Linux and macOS spawnSync waits for the pipes to close, so the bound fires (timeout); on
    // Windows it returns when the launcher exits, with the launcher's own output. Either is correct
    // ONLY within the bound, and `available` ONLY for a launcher that exited 0 with a valid supported
    // version — never after a timeout, a failed exit or invalid version output (PY-10c/d/e).
    const grandchild = `require("child_process").spawn(process.execPath, ["-e", "setTimeout(()=>{}, 3000)"], { stdio: ["ignore", "inherit", "inherit"] })`;
    const hangsWithChild = fake(`${grandchild.replace("require(\"child_process\")", "(await import('child_process'))")}; setTimeout(() => {}, 60000);`);
    let t1 = Date.now();
    const lc = probe([hangsWithChild], 500);
    const lcMs = Date.now() - t1;
    check("PY-10b a hung launcher whose child holds the pipes is still bounded by the timeout, and never accepted", lc.status === "timeout" && lcMs < 2000, `${lc.status} in ${lcMs} ms`);
    const exitsWithChild = fake(`${grandchild.replace("require(\"child_process\")", "(await import('child_process'))")}.unref(); process.stdout.write("Python 3.12.4\\n"); process.exit(0);`);
    t1 = Date.now();
    const ec = probe([exitsWithChild], 500);
    const ecMs = Date.now() - t1;
    const ecTimedOut = ec.status === "timeout" && ec.attempts[0]?.result === "timeout" && ec.interpreter === null;
    const ecCompleted = ec.status === "available" && ec.attempts[0]?.result === "ok" && ec.interpreter?.version === "3.12.4";
    check("PY-10c a launcher that exits 0 with a valid version while its child holds the pipes is bounded — a timeout, or available from its own completed run", ecMs < 2000 && (ecTimedOut || ecCompleted), `${ec.status} in ${ecMs} ms: ${JSON.stringify(ec.attempts)}`);
    info(`PY-10c outcome on ${process.platform}: ${ec.status} in ${ecMs} ms`);
    const failsWithChild = fake(`${grandchild.replace("require(\"child_process\")", "(await import('child_process'))")}.unref(); process.stdout.write("Python 3.12.4\\n"); process.exit(1);`);
    t1 = Date.now();
    const fc = probe([failsWithChild], 500);
    const fcMs = Date.now() - t1;
    check("PY-10d a launcher that exits non-zero while its child holds the pipes is bounded, and never available", fcMs < 2000 && fc.status !== "available" && fc.interpreter === null && ["timeout", "failed"].includes(fc.attempts[0]?.result), `${fc.status} in ${fcMs} ms: ${JSON.stringify(fc.attempts)}`);
    const badWithChild = fake(`${grandchild.replace("require(\"child_process\")", "(await import('child_process'))")}.unref(); process.stdout.write("Python 3.x\\n"); process.exit(0);`);
    t1 = Date.now();
    const bc = probe([badWithChild], 500);
    const bcMs = Date.now() - t1;
    check("PY-10e a launcher that prints an invalid version while its child holds the pipes is bounded, and never available", bcMs < 2000 && bc.status !== "available" && bc.interpreter === null && ["timeout", "malformed-version"].includes(bc.attempts[0]?.result), `${bc.status} in ${bcMs} ms: ${JSON.stringify(bc.attempts)}`);
    const fb = probe([{ command: "ono-no-such-python-dev24", args: [] }, says("Python 3.6.9\n"), PY312]);
    check("PY-11 a failed candidate does not stop discovery: a later valid one is found", fb.status === "available" && fb.attempts.length === 3 && fb.interpreter?.version === "3.12.4", JSON.stringify(fb.attempts.map((a) => a.result)));
    const multi = probe([says("Python 3.11.9\n"), PY312]);
    check("PY-12 with several Pythons the first compatible candidate in order is used", multi.interpreter?.version === "3.11.9" && multi.attempts.length === 1);
    const hungThenOk = probe([fake("setTimeout(() => {}, 60000);"), PY312], 500);
    check("PY-13 a hung candidate does not hide a later valid one", hungThenOk.status === "available" && hungThenOk.attempts[0].result === "timeout");
    const err = P.classifyPythonRun({ command: "python3", args: [] }, { status: null, stdout: "", stderr: "", error: Object.assign(new Error("spawn EINVAL"), { code: "EINVAL" }) });
    check("PY-14 a start-up error other than not-found or permission is a discovery failure", err.result === "error");
    check("PY-14b …and a probe made only of such errors reports discovery-failed, never available", P.inspectDependencies({ python: () => ({ status: "discovery-failed", interpreter: null, attempts: [{ ...err }] }), browser: () => "/b" }).discovery_ready === false);
    const realErr = probe([{ command: "py\0thon", args: [] }]);
    check("PY-14c a candidate that cannot even be started (a real start-up error) makes the probe discovery-failed — not available, not missing", realErr.status === "discovery-failed" && realErr.interpreter === null && realErr.attempts[0].result === "error", JSON.stringify(realErr));
    check("PY-14d …and the early inspection then reports it as missing, never discovered", P.prePrDependencies({ python: () => realErr, browser: () => "/b" }).outcome === "PRE_PR_DEPENDENCIES_MISSING");

    // The Windows launcher and the candidate order (Windows rules, simulated).
    const wc = P.pythonCandidates("win32");
    check("PY-15 Windows candidates: python, then the launcher `py -3`, then python3 (usually only the Store alias)", JSON.stringify(wc) === JSON.stringify([{ command: "python", args: [] }, { command: "py", args: ["-3"] }, { command: "python3", args: [] }]));
    check("PY-15b POSIX candidates: python3, then python", JSON.stringify(P.pythonCandidates("linux")) === JSON.stringify([{ command: "python3", args: [] }, { command: "python", args: [] }]));
    const launcher = fake(`const a = process.argv.slice(2); if (a[0] === "-3" && a[1] === "--version") { process.stdout.write("Python 3.13.1\\n"); process.exit(0); } process.stderr.write("bad args " + JSON.stringify(a)); process.exit(2);`);
    const py3 = probe([{ command: launcher.command, args: [...launcher.args, "-3"] }]);
    check("PY-16 a launcher's argument prefix is passed before --version, as separate arguments", py3.status === "available" && py3.interpreter?.args.at(-1) === "-3", JSON.stringify(py3.attempts));
    check("PY-16b findPython keeps its pre-0.9.5 shape: a bare command or null", P.findPython() === null || typeof P.findPython() === "string");
  }

  /* ── 2. Browser discovery ────────────────────────────────────────── */
  {
    const saved = process.env.PRE_PR_BROWSER;
    const marker = join(TMP, "browser-was-launched");
    const stub = join(TMP, "browser stub.sh");
    writeFileSync(stub, `#!/bin/sh\ntouch ${JSON.stringify(marker)}\n`);
    chmodSync(stub, 0o755);
    process.env.PRE_PR_BROWSER = stub;
    const b = P.probeBrowser();
    check("BR-1 PRE_PR_BROWSER is the explicit override: candidate found, its path and source named", b.status === "candidate-found" && b.path === stub && b.source === "PRE_PR_BROWSER", JSON.stringify(b));
    check("BR-2 a found browser is never reported as launch-verified", b.launch_verified === false && /launched only when the PDF is built/.test(b.detail));
    const d = P.prePrDependencies({ python: () => probe([PY312]), browser: () => P.probeBrowser() });
    check("BR-3 the early inspection reports discovery, not a working PDF", d.outcome === "PRE_PR_DEPENDENCIES_DISCOVERED" && d.browser.launch_verified === false && /launched only when/.test(d.reason), JSON.stringify(d).slice(0, 300));
    check("BR-4 the early inspection launches no browser", !existsSync(marker));
    process.env.PRE_PR_BROWSER = join(TMP, "no-such-browser");
    const viaScript = P.findBrowser();
    check("BR-5 a PRE_PR_BROWSER that does not exist is not taken; the script's own list decides, exactly as md_to_pdf_open.py does", viaScript !== join(TMP, "no-such-browser"));
    const noList = join(TMP, "no-list.py");
    writeFileSync(noList, "print('no candidates here')\n");
    const df = P.probeBrowser(noList);
    check("BR-6 a candidate list that cannot be read is a discovery failure, never a found browser", df.status === "discovery-failed" && df.path === null, JSON.stringify(df));
    const miss = P.inspectDependencies({ python: () => probe([PY312]), browser: () => null });
    check("BR-7 a missing browser makes discovery not ready, naming the browser and PRE_PR_BROWSER", !miss.discovery_ready && miss.notices[0].dependency === "browser" && /PRE_PR_BROWSER/.test(miss.notices[0].fix));
    if (saved === undefined) delete process.env.PRE_PR_BROWSER;
    else process.env.PRE_PR_BROWSER = saved;
    if (WIN) info("BR-9 PATH execute-bit rule: POSIX only (Windows has no execute bit; its PATH names carry no .exe — a documented limitation)");
    else {
      // A candidate list with only a PATH name, so the machine's real browsers do not interfere.
      const onlyName = join(TMP, "only-name.py");
      writeFileSync(onlyName, 'candidates = [\n]\nfor name in ("ono-fake-browser-dev24",):\n    pass\n');
      const pbin = join(TMP, "browser-bin");
      mkdirSync(pbin);
      const fb = join(pbin, "ono-fake-browser-dev24");
      writeFileSync(fb, "#!/bin/sh\n");
      chmodSync(fb, 0o644);
      const savedPath = process.env.PATH;
      const savedB = process.env.PRE_PR_BROWSER;
      delete process.env.PRE_PR_BROWSER;
      process.env.PATH = pbin;
      try {
        const notExec = P.probeBrowser(onlyName);
        chmodSync(fb, 0o755);
        const execd = P.probeBrowser(onlyName);
        check("BR-9 on PATH a browser must be executable, as Python's shutil.which requires — so discovery never names a file the PDF script would skip", notExec.status === "missing" && execd.status === "candidate-found" && execd.source === "PATH", JSON.stringify([notExec.status, execd.status]));
      } finally {
        process.env.PATH = savedPath;
        if (savedB !== undefined) process.env.PRE_PR_BROWSER = savedB;
      }
    }
    const cand = P.browserCandidates();
    check("BR-8 the browser list is still read from the vendored script (7 paths, 6 names), unchanged", cand.paths.length === 7 && cand.names.length === 6);
  }

  /* ── 3. The early inspection: outcomes, never blocking ───────────── */
  {
    const missing = P.prePrDependencies({ python: () => probe([says("Python was not found; run without arguments to install from the Microsoft Store\n", 9009)]), browser: () => "/b" });
    check("EA-1 a missing dependency is PRE_PR_DEPENDENCIES_MISSING, explicitly non-blocking", missing.ok === false && missing.outcome === "PRE_PR_DEPENDENCIES_MISSING" && missing.blocking === false, JSON.stringify(missing).slice(0, 300));
    const n = missing.notices?.[0];
    check("EA-2 the notice names the dependency, what was found, why it is needed and the fix", n?.dependency === "python" && n.status === "unusable" && /Microsoft Store/.test(n.found ?? "") && /md_to_pdf_open\.py/.test(n.why) && n.fix.length > 0, JSON.stringify(n));
    check("EA-3 the reason says the command continues and when it becomes mandatory, with the recheck", /continues/.test(missing.reason) && /\/pre-pr/.test(missing.reason) && /pre-pr\.ts" deps/.test(missing.recheck));
    const thrown = P.prePrDependencies({ python: () => { throw new Error("probe crashed"); }, browser: () => "/b" });
    check("EA-4 an internal failure is PRE_PR_DEPENDENCY_INSPECTION_FAILED — never reported as discovered", thrown.ok === false && thrown.outcome === "PRE_PR_DEPENDENCY_INSPECTION_FAILED" && thrown.blocking === false, JSON.stringify(thrown));
    const cli = spawnSync(process.execPath, ["--no-warnings", join(HERE, "pre-pr.ts"), "deps", "unexpected"], { encoding: "utf-8" });
    const cj = JSON.parse(cli.stdout);
    check("EA-5 a malformed invocation is a usage error, not a dependency result", cli.status === 0 && cj.ok === false && cj.outcome === "USAGE");
    const real = spawnSync(process.execPath, ["--no-warnings", join(HERE, "pre-pr.ts"), "deps"], { encoding: "utf-8", cwd: TMP });
    const rj = JSON.parse(real.stdout);
    check("EA-6 `deps` needs no work id, repository or plan, always exits 0 and is one of the two inspection outcomes", real.status === 0 && ["PRE_PR_DEPENDENCIES_DISCOVERED", "PRE_PR_DEPENDENCIES_MISSING"].includes(rj.outcome) && rj.blocking === false, real.stdout.slice(0, 200));
    check("EA-7 `deps` wrote nothing (no file in its working directory)", !readdirSync(TMP).some((f) => /pre-pr|\.json$|\.pdf$|\.html$/.test(f)));
    if (WIN) info("EA-8 PATH-stripped CLI run: POSIX only (fake interpreters on PATH are shell scripts)");
    else {
      const bin = join(TMP, "empty-bin");
      mkdirSync(bin);
      const s = spawnSync(process.execPath, ["--no-warnings", join(HERE, "pre-pr.ts"), "deps"], { encoding: "utf-8", env: { ...process.env, PATH: bin } });
      const sj = JSON.parse(s.stdout);
      check("EA-8 with no Python on PATH the CLI reports python missing and still exits 0", s.status === 0 && sj.outcome === "PRE_PR_DEPENDENCIES_MISSING" && sj.python.status === "missing", s.stdout.slice(0, 300));
    }
  }

  /* ── 4. Mandatory Pre-PR enforcement and the PDF commands ─────────── */
  {
    const r = featureRepo(TMP, "ready");
    implement(r, "T1");
    const early = P.prePrGate({ root: r.root, work: W, data: DATA }, { python: () => null, browser: () => null });
    check("EN-1 a work-readiness stop is never replaced by a dependency result", early.outcome === "PRE_PR_REVIEW_MISSING", early.outcome);
    implement(r, "T2");
    const c = FR.featureReviewContext({ root: r.root, feature: FEATURE });
    const rp = join(TMP, "review.json");
    writeFileSync(rp, JSON.stringify(reviewInput(c.binding)));
    const wr = FR.writeFeatureReview({ root: r.root, feature: FEATURE, review: rp, designEvidence: figmaEvidence(TMP) });
    if (!wr.ok) throw new Error(JSON.stringify(wr));

    const disc = P.prePrDependencies({ python: () => probe([PY312]), browser: () => "/b" });
    const gone = P.prePrGate({ root: r.root, work: W, data: DATA }, { python: () => probe([{ command: "ono-no-such-python-dev24", args: [] }]), browser: () => "/b" });
    check("EN-2 a dependency that disappeared after a successful early check still stops /pre-pr (PRE_PR_DEPENDENCY_MISSING)", disc.outcome === "PRE_PR_DEPENDENCIES_DISCOVERED" && gone.ok === false && gone.outcome === "PRE_PR_DEPENDENCY_MISSING" && /mandatory/.test(gone.reason), JSON.stringify(gone).slice(0, 300));
    const both = P.prePrGate({ root: r.root, work: W, data: DATA }, { python: () => null, browser: () => null });
    check("EN-3 both missing: both named, as before", both.outcome === "PRE_PR_DEPENDENCY_MISSING" && both.missing.length === 2);

    const launcher: P.PythonProbe = { status: "available", interpreter: { command: "py", args: ["-3"], version: "3.13.1" }, attempts: [] };
    const ready = P.prePrGate({ root: r.root, work: W, data: DATA }, { python: () => launcher, browser: () => "/b" });
    check("EN-4 ready: the gate hands on the resolved interpreter, structured, for the initial build", ready.outcome === "PRE_PR_READY" && ready.python.command === "py" && JSON.stringify(ready.python.args) === '["-3"]' && ready.python.command_line === "py -3", JSON.stringify(ready.python));

    // Record a Pre-PR (a valid one-page PDF made by hand — no Python needed), then lose its PDF.
    const out = join(TMP, "out");
    mkdirSync(out);
    const md = join(out, "regression-checklist.md");
    writeFileSync(md, `# Pre-PR checklist — login (abc1234)\n\n## What changed\nSign-in.\n\n## 🎯 Critical areas\n- Session\n\n## 🔴 Must test\n- [ ] Login → works\n\n## 🟠 Should test\n\n## ⚠️ Watch out\n- Code length (\`${CODE1}:1\`)\n\n---\nLocal only. Do not commit or include in the PR.\n`);
    const pdf = join(out, "regression-checklist.pdf");
    writeFileSync(pdf, "%PDF-1.4\n1 0 obj << /Type /Pages /Count 1 >> endobj\n2 0 obj << /Type /Page /Parent 1 0 R >> endobj\n%%EOF\n");
    const rec = P.recordPrePr({ root: r.root, work: W, data: DATA, checklist: md, pdf });
    if (!rec.ok) throw new Error(JSON.stringify(rec));
    unlinkSync(rec.pdf_path);
    const lostNoPy = P.prePrGate({ root: r.root, work: W, data: DATA }, { python: () => null, browser: () => "/b" });
    check("EN-5 PDF lost and no Python: a dependency stop, saying the checklist is still valid — no misleading rebuild command", lostNoPy.outcome === "PRE_PR_DEPENDENCY_MISSING" && lostNoPy.pdf_missing === true && lostNoPy.regenerate === undefined && /still valid/.test(lostNoPy.reason), JSON.stringify(lostNoPy).slice(0, 300));
    const lostPy = P.prePrGate({ root: r.root, work: W, data: DATA }, { python: () => launcher, browser: () => "/b" });
    check("EN-6 PDF lost: the rebuild uses the resolved interpreter with its prefix (py -3), never a hard-coded python3",
      lostPy.outcome === "PRE_PR_PDF_MISSING" && JSON.stringify(lostPy.regenerate.argv.slice(0, 3)) === JSON.stringify(["py", "-3", P.PDF_SCRIPT]) && lostPy.regenerate.command.startsWith("py -3 ") && !/python3/.test(lostPy.regenerate.command.split(" ")[0]), JSON.stringify(lostPy.regenerate));
    check("EN-7 …its arguments are the recorded checklist and --no-open, each its own element", lostPy.regenerate.argv.at(-2) === rec.checklist_path && lostPy.regenerate.argv.at(-1) === "--no-open");
    const spaced: P.PythonProbe = { status: "available", interpreter: { command: "/opt/my python/bin/python3", args: [], version: "3.12.4" }, attempts: [] };
    const sp = P.prePrGate({ root: r.root, work: W, data: DATA }, { python: () => spaced, browser: () => "/b" });
    check("EN-8 an interpreter path with spaces stays one argument in the shell command (quoted)", sp.regenerate.command.startsWith("'/opt/my python/bin/python3' ") && sp.regenerate.argv[0] === "/opt/my python/bin/python3", sp.regenerate.command);
    const v = P.verifyPrePr({ root: r.root, work: W, data: DATA });
    check("EN-9 verify (read by readiness) carries no interpreter and runs no probe: script and arguments only", v.status === "pdf-missing" && v.regenerate.command === undefined && v.regenerate.script === P.PDF_SCRIPT, JSON.stringify(v.regenerate));
    check("EN-10 shellQuote keeps quotes, spaces and $ inside one argument", P.shellQuote(["a b", "it's", "$HOME", "plain"]) === "'a b' 'it'\\''s' '$HOME' plain");

    if (WIN) info("EN-11/12 real PATH changes: POSIX only (the fake python3 on PATH is a shell script)");
    else {
      // Real probes, no injection: the gate sees the PATH as it is now — nothing is cached.
      const bin = join(TMP, "path-bin");
      mkdirSync(bin);
      const gitPath = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).stdout.trim();
      symlinkSync(gitPath, join(bin, "git"));
      const savedPath = process.env.PATH;
      process.env.PATH = bin;
      try {
        const before = P.prePrDependencies();
        writeFileSync(join(bin, "python3"), "#!/bin/sh\necho 'Python 3.12.4'\n");
        chmodSync(join(bin, "python3"), 0o755);
        const after = P.prePrDependencies();
        check("EN-11 a Python installed after a warning is found by the next inspection (no cache)", before.python.status === "missing" && after.python.status === "available", JSON.stringify([before.python.status, after.python.status]));
        unlinkSync(join(bin, "python3"));
        const g = P.prePrGate({ root: r.root, work: W, data: DATA });
        check("EN-12 …and removed again, the real gate stops /pre-pr", g.outcome === "PRE_PR_DEPENDENCY_MISSING", g.outcome);
      } finally {
        process.env.PATH = savedPath;
      }
    }
  }

  /* ── 5. Workflow integration and boundaries ──────────────────────── */
  {
    for (const f of ["analyze-bug", "analyze-feature", "implement-task"]) {
      const t = read(`commands/${f}.md`);
      check(`WF-${f} carries the dependency notice right after the Node.js preflight, once`, t.includes(`\n${COMMAND_STEP}\n\n${P.DEPENDENCY_STEP}\n\n`) && t.split(P.DEPENDENCY_STEP).length === 2);
    }
    check("WF-step the notice never stops the command and runs once per invocation", /never a stop/.test(P.DEPENDENCY_STEP) && /once/.test(P.DEPENDENCY_STEP) && /continue with this command/.test(P.DEPENDENCY_STEP));
    check("WF-step a failed or unexpected result is a warning, never read as discovered", /any other result, or if the command fails/.test(P.DEPENDENCY_STEP));
    const others = readdirSync(join(REPO_ROOT, "commands")).filter((f) => !["analyze-bug.md", "analyze-feature.md", "implement-task.md"].includes(f));
    check("WF-only no other command runs the early inspection (not /review-code, not /pre-pr, not recovery)", others.every((f) => !read(`commands/${f}`).includes("pre-pr.ts\" deps")), others.filter((f) => read(`commands/${f}`).includes("pre-pr.ts\" deps")).join(","));
    const hooks = readdirSync(join(REPO_ROOT, "hooks")).filter((f) => /\.(sh|json|mjs)$/.test(f)).map((f) => read(`hooks/${f}`)).join("\n") + read("hooks/lib/hook-json.sh");
    check("WF-hook no hook probes Python or a browser", !/pre-pr\.ts|python|PRE_PR_BROWSER/.test(hooks));
    check("WF-node the Node.js preflight is unchanged in purpose: no Python or browser in it", !/python|browser/i.test(read("scripts/node-preflight.mjs")));
    const src = read("scripts/pre-pr.ts");
    check("WF-install nothing is ever installed: no winget, brew, apt or pip is executed", !/(spawnSync|execFileSync|execSync|spawn)\(\s*["'`](winget|brew|apt|apt-get|pip|pip3|curl)/.test(src));
    check("WF-shell Python is probed without a shell", !/shell:\s*true/.test(src));
    const pp = read("commands/pre-pr.md");
    check("WF-pre-pr /pre-pr's step 3 runs the PDF script on the gate's resolved interpreter (the initial build), not only mentions it", /Wherever the skill runs `md_to_pdf_open\.py`[^\n]*run it with the gate's `python\.command_line` in place of that word/.test(pp));
    check("WF-pre-pr-regen /pre-pr runs the rebuild command exactly as the gate gives it (resolved interpreter)", /regenerate\.command` exactly as given/.test(pp));
    check("WF-pre-pr /pre-pr still never completes without the PDF and installs nothing", /PDF is mandatory/.test(pp) && /never completes this command/.test(pp) && /Never install anything yourself/.test(pp));
    const contract = read("docs/pr-readiness-contract.md");
    check("DOC-1 the contract documents deps, its outcomes and the interpreter shape", /pre-pr\.ts deps/.test(contract) && /PRE_PR_DEPENDENCIES_DISCOVERED/.test(contract) && /PRE_PR_DEPENDENCY_INSPECTION_FAILED/.test(contract) && /command_line/.test(contract));
    check("DOC-2 README states Python 3.7+ as the technical minimum and the Store alias", /3\.7/.test(read("README.md")) && /Store/.test(read("README.md")));
    check("DOC-3 the Guardian contract describes the dependency inspection", /pre-pr\.ts deps/.test(read("docs/guardian-integration.md")));
    check("DOC-4 the changelog records DEV-24", /DEV-24/.test(read("CHANGELOG.md")));
    check("DOC-5 check.ts registers this suite and the Windows job runs it", /"pre-pr-dependencies"/.test(read("scripts/check.ts")) && /pre-pr-dependencies/.test(read(".github/workflows/check.yml")));
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nALL TESTS PASSED" : `\n${failures} TEST(S) FAILED`);
process.exit(failures > 0 ? 1 : 0);
