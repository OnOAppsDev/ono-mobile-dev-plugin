/**
 * edit-approval-compat.test.ts
 *
 * DEV-42 (0.9.6, release blocker): a fix-cycle approval that 0.9.4 recorded on Windows stored its
 * derived test-file entries with "\" — the candidate keeps it valid only through a comparison-time
 * rule applied after the record's seal verified; the record is never rewritten and no approval is
 * re-issued (docs/bug-work-plan-contract.md § Cycle approval compatibility). The upgrade gates:
 *
 *   U1  a sealed 0.9.4-shape record, nothing else changed → reusable, reported in `compat`
 *   U2  the same record plus a real scope change → INVALID_APPROVAL
 *   U3  the record with its seal broken, or sealed over normalised paths → invalid
 *   U4  check (and the hook) allow an in-scope test-file edit under the legacy record
 *   U5  the real 0.9.4 scripts (release e2c07a9, `git archive`) approve a plan and a cycle — on the
 *       Windows runner that is the field case — and the candidate verifies the cycle as reusable
 *   U6  0.9.5-written artifacts (release 2d0f309): bug plan approval, cycle approval and task state
 *       verify unchanged under the candidate
 *
 *   node --no-warnings scripts/edit-approval-compat.test.ts
 */

import { execFileSync, spawnSync } from "child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "fs";
import { createHash } from "crypto";
import { tmpdir } from "os";
import { join, dirname, delimiter } from "path";
import { pathToFileURL } from "url";
import * as EA from "./edit-approval.ts";
import { approveThroughHistory } from "./bug-fixture.ts";
import { writeTaskState, readTaskState } from "./task-state.ts";
import { verifyApproval } from "./work-approval.ts";
import { canonical } from "./qa-release-gate.ts";

const HERE = import.meta.dirname ?? __dirname;
const REPO_ROOT = dirname(HERE);
const HOOK = join(REPO_ROOT, "hooks/require-approval-before-code.sh");
let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}
const git = (root: string, ...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf-8" }).trim();
const sealOf = (rest: Record<string, unknown>) => `sha256:${createHash("sha256").update(canonical(rest)).digest("hex")}`;
const show = (x: any) => JSON.stringify([x?.decision, x?.outcome, x?.code, x?.reason, x?.compat]).slice(0, 700);

const W = "bug:BUG-43";
const MAIN = "app/src/main/java/com/acme/checkout/CheckoutTotals.kt";
const TEST = "app/src/test/java/com/acme/checkout/CheckoutTotalsTest.kt";
const VM = "app/src/main/java/com/acme/checkout/CheckoutViewModel.kt";
const VM_TEST = "app/src/test/java/com/acme/checkout/CheckoutViewModelTest.kt";
const VM_ATEST = "app/src/androidTest/java/com/acme/checkout/CheckoutViewModelTest.kt";
const OUTSIDE = "app/src/main/java/com/acme/checkout/CheckoutScreen.kt";
const REPRO = "The reported reproduction path no longer fails: with SAVE10 applied, checkout shows the discounted total";
const PLAN = (() => {
  const p = readFileSync(join(HERE, "fixtures/bug-work-plans/bwp-cycle1.md"), "utf-8")
    .replace("| T1 | S | T1's test passes; existing totals tests pass |", `| T1 | S | ${REPRO}; T1's test passes |`)
    .replace(`- **Affected files / areas:** \`${MAIN}\``, `- **Affected files / areas:** \`${MAIN}\`, \`${VM}\``);
  return p.replace(/(\| T2 \|[^\n]*\n)/, `$1| T3 | Show the discounted total in the view model | android | \`${VM}\` | T2 | S | The view model exposes the discounted total |\n`);
})();

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "edit-approval-compat-")));
let n = 0;
interface Repo { root: string; plan: string }
function repo(o: { approve?: boolean } = {}): Repo {
  const root = join(TMP, `repo-${++n}`);
  const plan = join(root, "docs/bugs/BUG-43/bug-work-plan.md");
  mkdirSync(dirname(plan), { recursive: true });
  for (const f of [MAIN, TEST, VM, OUTSIDE]) {
    mkdirSync(join(root, dirname(f)), { recursive: true });
    writeFileSync(join(root, f), "// v0\n");
  }
  writeFileSync(plan, PLAN);
  if (o.approve !== false) approveThroughHistory(plan);
  git(root, "init", "-q", "-b", "fix/bug-43");
  git(root, "config", "user.email", "t@t");
  git(root, "config", "user.name", "t");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "plan");
  return { root, plan };
}
const REC = (r: Repo) => join(r.root, "docs/tasks/bugs/BUG-43.cycle-approval.json");
const STATUS = (r: Repo) => EA.cycleStatus({ root: r.root, work: W }) as Record<string, any>;
const CHECK = (r: Repo, rel: string) => EA.checkEdit({ file: join(r.root, rel), cwd: r.root }) as Record<string, any>;
const start = (r: Repo, task: string) => {
  const w = writeTaskState(r.root, W, task, "in-progress", { platform: "android" } as any, r.plan, { mode: "start" } as any);
  if (w.status !== "written") throw new Error(`start ${task}: ${JSON.stringify(w)}`);
};

/** The record 0.9.4 wrote on Windows for this scope: test entries built with "\", sorted by that path, plus the
 *  "\" duplicate of a test file the plan already names (0.9.4's `sources.has` never matched it) — sealed as 0.9.4 sealed. */
function legacyRecord(r: Repo, o: { tamper?: (x: any) => void; sealNormalised?: boolean; backslashFile?: boolean } = {}) {
  const rec = JSON.parse(readFileSync(REC(r), "utf-8"));
  const win = (p: string) => p.replace(/\//g, "\\");
  const scope = (rec.approved_scope as Array<{ path: string; kind: string; source: string }>).map((e) => (e.kind === "test" ? { ...e, path: win(e.path) } : o.backslashFile && e.path === VM ? { ...e, path: win(e.path) } : e));
  scope.push({ path: win(TEST), kind: "test", source: `test for ${MAIN}` });
  scope.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const { record_fingerprint: _, ...rest } = { ...rec, approved_scope: scope };
  const sealed = { ...rest, record_fingerprint: sealOf(o.sealNormalised ? { ...rest, approved_scope: rec.approved_scope } : rest) };
  o.tamper?.(sealed);
  writeFileSync(REC(r), JSON.stringify(sealed, null, 2) + "\n");
  return readFileSync(REC(r), "utf-8");
}

try {
  /* ── U1: a sealed 0.9.4 Windows record, nothing else changed ── */
  {
    const r = repo();
    const a = EA.approveCycle({ root: r.root, work: W, by: "dana" }) as Record<string, any>;
    check("fixture: the cycle is approved by the candidate", a.ok === true && a.outcome === "CYCLE_APPROVED", JSON.stringify(a));
    check("fixture: the candidate's own record needs no compatibility (compat null)", STATUS(r).compat === null && STATUS(r).reusable === true, show(STATUS(r)));
    const before = legacyRecord(r);
    check("fixture: the legacy record really holds \"\\\" test entries and the duplicate", /CheckoutViewModelTest\.kt/.test(before) && before.includes("app\\\\src\\\\test\\\\java") && (JSON.parse(before).approved_scope as any[]).length === 1 + (JSON.parse(before).approved_scope as any[]).filter((e) => !e.path.includes("\\")).length + (JSON.parse(before).approved_scope as any[]).filter((e) => e.path.includes("\\")).length - 1);
    const s = STATUS(r);
    check("U1 the legacy record is reusable (not INVALID_APPROVAL)", s.reusable === true && s.outcome === "WORK_NOT_IN_PROGRESS", show(s));
    check("U1 compat reports the rule, every normalised test entry and the dropped duplicate", s.compat?.rule === "legacy-windows-test-separators" && s.compat.since === "0.9.4" && s.compat.normalized.length === 3 && s.compat.normalized.includes(VM_TEST.replace(/\//g, "\\")) && s.compat.dropped.length === 1 && s.compat.dropped[0] === TEST.replace(/\//g, "\\"), show(s));
    check("U1 the record is never rewritten (status reads it, byte for byte unchanged)", readFileSync(REC(r), "utf-8") === before);
    start(r, "T1");
    check("U1 with a task in progress it is the active approval (APPROVED), still reported in compat", STATUS(r).outcome === "APPROVED" && STATUS(r).compat?.normalized.length === 3, show(STATUS(r)));
    check("U1 and still never rewritten, nor re-issued (same approver, same seal)", readFileSync(REC(r), "utf-8") === before && JSON.parse(readFileSync(REC(r), "utf-8")).approved_by === "dana");

    /* ── U4: check and the hook allow an in-scope test-file edit under it ── */
    const c = CHECK(r, VM_TEST);
    check("U4 check allows the in-scope test file of a scoped source file under the legacy record", c.decision === "allow" && c.outcome === "APPROVED" && c.compat?.rule === "legacy-windows-test-separators", show(c));
    check("U4 a source file in scope is allowed too", CHECK(r, VM).decision === "allow", show(CHECK(r, VM)));
    check("U4 a file outside the scope still asks (OUT_OF_SCOPE)", CHECK(r, OUTSIDE).decision === "ask" && CHECK(r, OUTSIDE).outcome === "OUT_OF_SCOPE", show(CHECK(r, OUTSIDE)));
    const RUNNER_PATH = `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`;
    const h = spawnSync("bash", [HOOK.replace(/\\/g, "/")], { input: JSON.stringify({ tool_name: "Edit", tool_input: { file_path: join(r.root, VM_ATEST), old_string: "a", new_string: "b" }, cwd: r.root }), encoding: "utf-8", env: { ...process.env, PATH: RUNNER_PATH, CLAUDE_PLUGIN_ROOT: REPO_ROOT } });
    const hj = (() => { try { return JSON.parse(h.stdout); } catch { return null; } })();
    check("U4 the code-edit hook allows the instrumented test file under the legacy record", h.status === 0 && hj?.hookSpecificOutput?.permissionDecision === "allow", (h.stdout + h.stderr).slice(0, 400));
    check("U4 nothing the hook or check did rewrote the record", readFileSync(REC(r), "utf-8") === before);
  }

  /* ── U2: the legacy record plus a real scope change ── */
  {
    const r = repo();
    EA.approveCycle({ root: r.root, work: W, by: "dana" });
    legacyRecord(r, { tamper: undefined });
    const rec = JSON.parse(readFileSync(REC(r), "utf-8"));
    const reseal = (scope: any[]) => {
      const { record_fingerprint: _, ...rest } = { ...rec, approved_scope: scope };
      writeFileSync(REC(r), JSON.stringify({ ...rest, record_fingerprint: sealOf(rest) }, null, 2) + "\n");
    };
    reseal([...rec.approved_scope, { path: OUTSIDE, kind: "file", source: "T2 files touched" }]);
    check("U2 a legacy record with an extra file (the plan no longer derives it) → INVALID_APPROVAL, named", STATUS(r).outcome === "INVALID_APPROVAL" && STATUS(r).compat === null && STATUS(r).scope_changes?.removed.includes(OUTSIDE), show(STATUS(r)));
    reseal(rec.approved_scope.filter((e: any) => e.path !== VM));
    check("U2 a legacy record missing a legitimate file → INVALID_APPROVAL", STATUS(r).outcome === "INVALID_APPROVAL" && STATUS(r).scope_changes?.added.includes(VM), show(STATUS(r)));
    reseal(rec.approved_scope.map((e: any) => (e.kind === "test" && !e.path.startsWith(TEST.slice(0, 8).replace(/\//g, "\\") + "x") && e.path.includes("androidTest") ? { ...e, path: e.path.replace("androidTest", "otherTest") } : e)));
    check("U2 a test entry that differs by more than its separators → INVALID_APPROVAL", STATUS(r).outcome === "INVALID_APPROVAL", show(STATUS(r)));
    reseal(rec.approved_scope.map((e: any) => (e.kind === "test" && e.path.includes("\\") ? { ...e, source: `${e.source} (edited)` } : e)));
    check("U2 a test entry whose source changed → INVALID_APPROVAL (source is compared, never normalised)", STATUS(r).outcome === "INVALID_APPROVAL", show(STATUS(r)));
    const f = repo();
    EA.approveCycle({ root: f.root, work: W, by: "dana" });
    legacyRecord(f, { backslashFile: true });
    check("U2 a \"\\\" in a file entry (plan text, never derived) is not normalised → INVALID_APPROVAL", STATUS(f).outcome === "INVALID_APPROVAL" && STATUS(f).compat === null, show(STATUS(f)));
  }

  /* ── U3: integrity first ── */
  {
    const r = repo();
    EA.approveCycle({ root: r.root, work: W, by: "dana" });
    legacyRecord(r, { tamper: (x) => { x.approved_by = "mallory"; } });
    check("U3 a legacy record changed after sealing → INVALID_APPROVAL (changed outside), no compatibility applied", STATUS(r).outcome === "INVALID_APPROVAL" && /changed outside/.test(STATUS(r).reason) && STATUS(r).compat === null, show(STATUS(r)));
    const q = repo();
    EA.approveCycle({ root: q.root, work: W, by: "dana" });
    legacyRecord(q, { sealNormalised: true });
    check("U3 a record whose seal covers the normalised paths, not its stored bytes → invalid (normalisation never precedes the seal check)", STATUS(q).outcome === "INVALID_APPROVAL" && /changed outside/.test(STATUS(q).reason), show(STATUS(q)));
    check("U3 and check asks, never allows", CHECK(q, VM_TEST).decision === "ask", show(CHECK(q, VM_TEST)));
  }

  /* ── U5 / U6: records written by the released code itself ── */
  const extract = (commit: string) => {
    const dir = join(TMP, `release-${commit}`);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
      const tar = execFileSync("git", ["-C", REPO_ROOT, "archive", "--format=tar", commit, "scripts", ".claude-plugin"], { maxBuffer: 1 << 28 });
      // Extract from inside the directory: GNU tar on Windows reads "C:\\…" given to -C as a remote host.
      execFileSync("tar", ["-x"], { input: tar, cwd: dir });
    }
    return join(dir, "scripts");
  };
  const run = (scripts: string, file: string, args: string[]) => {
    const p = spawnSync(process.execPath, ["--no-warnings", join(scripts, file), ...args], { encoding: "utf-8", env: { ...process.env, HOME: TMP } });
    try { return JSON.parse(p.stdout); } catch { return { raw: (p.stdout + p.stderr).slice(0, 400) }; }
  };
  for (const [gate, commit, label] of [["U5", "e2c07a9", "0.9.4"], ["U6", "2d0f309", "0.9.5"]] as const) {
    const r = repo({ approve: false });
    const old = extract(commit);
    const fp = run(old, "work-approval.ts", ["verify", r.plan]);
    const ap = run(old, "work-approval.ts", ["approve", r.plan, "--by", "dana", ...(fp.approval_fingerprint ? ["--fingerprint", fp.approval_fingerprint] : [])]);
    check(`${gate} fixture: ${label}'s own work-approval approves the plan`, ap.ok === true, JSON.stringify(ap).slice(0, 400));
    git(r.root, "add", "-A");
    git(r.root, "commit", "-qm", "approved");
    check(`${gate} the ${label}-approved plan verifies as approved under the candidate`, verifyApproval(readFileSync(r.plan)).status === "approved", JSON.stringify(verifyApproval(readFileSync(r.plan))).slice(0, 300));
    const ca = run(old, "edit-approval.ts", ["approve", W, "--root", r.root, "--by", "dana"]);
    check(`${gate} fixture: ${label}'s own edit-approval approves the cycle`, ca.ok === true, JSON.stringify(ca).slice(0, 400));
    if (!existsSync(REC(r))) continue;
    const written = readFileSync(REC(r), "utf-8");
    const s = STATUS(r);
    const windowsRecord = written.includes("\\\\");
    check(`${gate} the cycle ${label} recorded${windowsRecord ? " (with \"\\\" test entries)" : ""} is reusable under the candidate`, s.reusable === true && (windowsRecord ? s.compat?.rule === "legacy-windows-test-separators" : s.compat === null), show(s));
    if (gate === "U5" && process.platform === "win32") check("U5 on Windows the 0.9.4 record really is the field shape (\"\\\" test entries)", windowsRecord, written.slice(0, 300));
    // The task-state library of the release, as /implement-task's run start calls it (its CLI also wants the evidence snapshot).
    const ts = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", `const m = await import(${JSON.stringify(pathToFileURL(join(old, "task-state.ts")).href)}); process.stdout.write(JSON.stringify(m.writeTaskState(${JSON.stringify(r.root)}, ${JSON.stringify(W)}, "T1", "in-progress", { platform: "android" }, ${JSON.stringify(r.plan)}, { mode: "start" })));`], { encoding: "utf-8", env: { ...process.env, HOME: TMP } });
    const t = (() => { try { return JSON.parse(ts.stdout); } catch { return { raw: (ts.stdout + ts.stderr).slice(0, 400) }; } })();
    if (gate === "U6") {
      check("U6 fixture: 0.9.5's task-state starts T1", t.status === "written" || t.ok === true, JSON.stringify(t).slice(0, 400));
      const st = readTaskState(r.root, W, r.plan);
      check("U6 0.9.5 task state reads unchanged under the candidate (T1 in progress)", st.tasks.T1?.state === "in-progress", JSON.stringify(st.tasks.T1 ?? null).slice(0, 300));
      check("U6 with it, the 0.9.5 cycle approval is active and allows an in-scope edit", STATUS(r).outcome === "APPROVED" && CHECK(r, VM).decision === "allow", show(CHECK(r, VM)));
    }
    check(`${gate} the ${label} record is never rewritten by the candidate`, readFileSync(REC(r), "utf-8") === written);
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} edit-approval-compat check(s) FAILED`);
  process.exit(1);
}
console.log("\nall edit-approval-compat checks passed");
