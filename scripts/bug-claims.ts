/**
 * bug-claims.ts
 *
 * What a CLOSED bug may have left in the code, and whether that can enter a commit or a pull
 * request (DEV-22, commit and PR boundaries). Read-only.
 *
 * The claim set — the files a closed bug's work touched or was approved to touch:
 *   - every task's `filesChanged` and every checkpoint file (with the content hash recorded then);
 *   - every file the task's run expected or planned to touch;
 *   - the cycle approval's recorded scope (files, tests, directories) and approved expansions.
 * A task-state store or cycle approval that cannot be read, a task without any file record, or a
 * claimed directory makes the claim set `unknown` — never an empty set treated as safe. An unknown
 * claim set claims every changed code file at the boundary.
 *
 * Each claimed file is classified at one boundary — `index` (what a commit would record), `head`
 * (what a pull request would contain) or `worktree` — against the merge base with the target branch:
 *
 *   REMOVED            the file is exactly the merge base's (or absent on both sides). Clean.
 *   KNOWN_REMAINING    mechanically established: the content is byte-for-byte a version the closed
 *                      bug recorded (a checkpoint hash), or the file lies outside every active bug's
 *                      current approved cycle scope — no approved work accounts for its difference.
 *                      Blocks; never attestable.
 *   TRANSFERRED        a valid `transferred` event covers it (receiving bug still approved for the
 *                      same cycle, its plan states the incorporated work and its tasks, those tasks
 *                      complete, its verification fresh and passed, its review fresh). Clean.
 *   RELEASED           a valid `residual-released` attestation covers exactly this content. Clean.
 *   AMBIGUOUS          differs from the merge base, matches no recorded version, and lies inside an
 *                      active bug's approved scope: whether any of the closed bug's change remains is
 *                      a human judgement on the diff — attestable, never decided here.
 *   UNINSPECTABLE      the content or the merge base cannot be read through git — blocks, and is
 *                      never attestable.
 *
 * File-level ownership never proves line-level ownership; an attestation records a human decision
 * about a diff, not the origin of each line.
 */

import { execFileSync } from "child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "fs";
import { join } from "path";
import { createHash } from "crypto";
import { readDisposition, type Disposition, type DispositionEvent } from "./bug-disposition.ts";
import { lifecycleStop } from "./bug-lifecycle.ts";
import { validateBugWorkPlan, bugWorkPlanPath } from "./bug-work-plan.ts";
import { verifyApproval } from "./work-approval.ts";
import { deriveScope, inScope, isCode, readRecord } from "./edit-approval.ts";
import { readTaskState } from "./task-state.ts";
import { resolveBase } from "./pr-scope.ts";
import { GIT_MAX_BUFFER, isStoreArtifact } from "./task-resume.ts";
import { canonical } from "./qa-release-gate.ts";
import { checkVerification, verifyVerification } from "./bug-verification.ts";
import { verifyReviewRecord } from "./bug-review.ts";

export type Boundary = "index" | "head" | "worktree";
export type ClaimClass = "REMOVED" | "KNOWN_REMAINING" | "TRANSFERRED" | "RELEASED" | "AMBIGUOUS" | "UNINSPECTABLE";

const sha = (b: string | Buffer) => `sha256:${createHash("sha256").update(b).digest("hex")}`;

function git(root: string, args: string[]): Buffer | null {
  try {
    return execFileSync("git", ["-C", root, ...args], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: GIT_MAX_BUFFER });
  } catch {
    return null;
  }
}

/* ----------------------------------------------------------------- claims */

export interface ClaimSet {
  status: "ok" | "unknown";
  reasons: string[];
  /** path → content hashes the closed bug recorded for it (sha256:…) */
  files: Record<string, string[]>;
  dirs: string[];
}

export function claimSet(root: string, key: string): ClaimSet {
  const out: ClaimSet = { status: "ok", reasons: [], files: {}, dirs: [] };
  const add = (p: unknown, hash?: unknown) => {
    if (typeof p !== "string" || p.trim() === "") return;
    const rel = p.replace(/^\.\//, "");
    out.files[rel] ??= [];
    if (typeof hash === "string" && /^sha256:[0-9a-f]{64}$/.test(hash) && !out.files[rel].includes(hash)) out.files[rel].push(hash);
  };
  const unknown = (why: string) => {
    out.status = "unknown";
    out.reasons.push(why);
  };
  const storeAbs = join(root, `docs/tasks/bugs/${key}.task-state.json`);
  if (existsSync(storeAbs)) {
    let j: any;
    try {
      j = JSON.parse(readFileSync(storeAbs, "utf-8"));
    } catch {
      unknown(`the task-state store docs/tasks/bugs/${key}.task-state.json cannot be read`);
    }
    if (j !== undefined) {
      if (!j || typeof j.tasks !== "object" || j.tasks === null) unknown("the task-state store has no tasks object");
      else {
        for (const [id, t] of Object.entries(j.tasks as Record<string, any>)) {
          if (!t || typeof t !== "object") {
            unknown(`task ${id} has an unreadable record`);
            continue;
          }
          const ex = t.execution && typeof t.execution === "object" ? t.execution : null;
          const files = Array.isArray(t.filesChanged) ? t.filesChanged : null;
          for (const f of files ?? []) add(f);
          for (const f of ex?.expectedFiles ?? []) add(f);
          for (const f of ex?.plan?.expectedFiles ?? []) add(f);
          for (const s of ex?.plan?.steps ?? []) for (const f of s?.files ?? []) add(f);
          for (const c of ex?.checkpoints ?? []) for (const f of c?.files ?? []) add(f?.path, f?.hash);
          for (const f of t.developerTesting?.testsChanged ?? []) add(f);
          if (files === null && ex === null && t.state !== "unknown") unknown(`task ${id} (${String(t.state)}) records no files and no run — what it changed cannot be established`);
        }
      }
    }
  }
  const rec = readRecord(root, key);
  if (rec !== null) {
    if ("problem" in rec) unknown(`the cycle approval cannot be trusted: ${rec.problem}`);
    else {
      for (const e of rec.record.approved_scope as Array<{ path: string; kind: string }>) {
        if (e.kind === "dir") out.dirs.push(e.path);
        else add(e.path);
      }
      for (const x of rec.record.expansions as Array<{ path: string }>) add(x.path);
    }
  }
  if (out.dirs.length) unknown(`the cycle approval claims directories (${out.dirs.join(", ")}) — every changed file under them is claimed`);
  return out;
}

/* ------------------------------------------------------------- boundaries */

export interface BoundaryView {
  ok: true;
  merge_base: string;
  base: Map<string, string>;
  head: Map<string, string>;
  index: Map<string, string>;
  /** paths whose index, HEAD or working-tree content differs from the merge base */
  changed: Set<string>;
}

function lsTree(root: string, rev: string): Map<string, string> | null {
  const out = git(root, ["-c", "core.quotepath=false", "ls-tree", "-r", "-z", "--full-tree", rev]);
  if (out === null) return null;
  const m = new Map<string, string>();
  for (const e of out.toString("utf-8").split("\0")) {
    const x = /^\d+ \w+ ([0-9a-f]+)\t([\s\S]+)$/.exec(e);
    if (x) m.set(x[2], x[1]);
  }
  return m;
}

export function boundaryView(root: string, base?: string | null): BoundaryView | { ok: false; reason: string } {
  const b = resolveBase(root, base ?? null);
  if ("error" in b) return { ok: false, reason: b.reason };
  const mb = git(root, ["merge-base", b.ref, "HEAD"])?.toString().trim();
  if (!mb) return { ok: false, reason: "no merge base with the target branch" };
  const baseMap = lsTree(root, mb);
  const headMap = lsTree(root, "HEAD");
  const idx = git(root, ["-c", "core.quotepath=false", "ls-files", "-s", "-z"]);
  if (baseMap === null || headMap === null || idx === null) return { ok: false, reason: "git could not list the trees" };
  const index = new Map<string, string>();
  for (const e of idx.toString("utf-8").split("\0")) {
    const x = /^\d+ ([0-9a-f]+) 0\t([\s\S]+)$/.exec(e);
    if (x) index.set(x[2], x[1]);
  }
  const changed = new Set<string>();
  for (const p of new Set([...baseMap.keys(), ...headMap.keys(), ...index.keys()])) {
    if (baseMap.get(p) !== headMap.get(p) || baseMap.get(p) !== index.get(p)) changed.add(p);
  }
  const wt = git(root, ["-c", "core.quotepath=false", "status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  if (wt !== null) {
    const parts = wt.toString("utf-8").split("\0");
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i];
      if (e.length < 4) continue;
      changed.add(e.slice(3));
      if (e[0] === "R" || e[0] === "C") i++;
    }
  }
  return { ok: true, merge_base: mb, base: baseMap, head: headMap, index, changed };
}

/** The blob id of `p` at a boundary; null when absent there. `undefined` when it cannot be read. */
function blobAt(root: string, view: BoundaryView, p: string, boundary: Boundary): string | null | undefined {
  if (boundary === "head") return view.head.get(p) ?? null;
  if (boundary === "index") return view.index.get(p) ?? null;
  if (!existsSync(join(root, p))) return null;
  const out = git(root, ["hash-object", "--", p]);
  return out === null ? undefined : out.toString().trim();
}

function blobHash(root: string, blob: string): string | null {
  const out = git(root, ["cat-file", "blob", blob]);
  return out === null ? null : sha(out);
}

/* ------------------------------------------------------------ active work */

export interface ActiveScope {
  key: string;
  approved_fingerprint: string;
  fix_cycle: number;
  scope_fingerprint: string;
  covers(p: string): boolean;
}

/** Every other bug in the repository that is active and approved now, with its current cycle scope. */
export function activeScopes(root: string, except: string): ActiveScope[] {
  const dir = join(root, "docs/bugs");
  if (!existsSync(dir)) return [];
  const out: ActiveScope[] = [];
  for (const k of readdirSync(dir).sort()) {
    if (k === except || bugWorkPlanPath(k) === null) continue;
    const abs = join(root, bugWorkPlanPath(k) as string);
    if (!existsSync(abs)) continue;
    const buf = readFileSync(abs);
    const v = validateBugWorkPlan(buf);
    if (!v.ok || verifyApproval(buf).status !== "approved") continue;
    if (lifecycleStop(root, k, { planBuf: buf, fixCycle: v.frontmatter.fix_cycle }) !== null) continue;
    const s = deriveScope(buf, v);
    // DEV-47: a scope that cannot be derived covers nothing — its files stay KNOWN_REMAINING (blocking), never AMBIGUOUS.
    if (s.unreadable !== null) continue;
    const rec = readRecord(root, k);
    const expansions = rec !== null && "record" in rec && rec.record.fix_cycle === v.frontmatter.fix_cycle ? (rec.record.expansions as Array<{ path: string; task: string; reason: string; approved_by: string }>) : [];
    out.push({
      key: k,
      approved_fingerprint: v.frontmatter.approved_fingerprint,
      fix_cycle: v.frontmatter.fix_cycle,
      scope_fingerprint: sha(canonical({ scope: s.scope, expansions: expansions.map((x) => x.path).sort() })),
      covers: (p: string) => inScope(p, s.scope as any, expansions as any),
    });
  }
  return out;
}

/* ------------------------------------------------- transfers · attestations */

/** Whether a `transferred` event still holds: the receiving bug's approval and validation cover the work now. */
export function transferValid(root: string, sourceKey: string, e: DispositionEvent, closeFp: string | null): { ok: true } | { ok: false; reason: string } {
  const p = e.params as Record<string, any>;
  if (p.close_event !== closeFp) return { ok: false, reason: "it belongs to an earlier closure of this bug" };
  const recv = String(p.receiver ?? "").replace(/^bug:/, "");
  const abs = join(root, bugWorkPlanPath(recv) ?? "nope");
  if (!existsSync(abs)) return { ok: false, reason: `bug:${recv} has no plan` };
  const buf = readFileSync(abs);
  const v = validateBugWorkPlan(buf);
  if (!v.ok) return { ok: false, reason: `bug:${recv}'s plan is not valid` };
  const stop = lifecycleStop(root, recv, { planBuf: buf, fixCycle: v.frontmatter.fix_cycle });
  if (stop !== null) return { ok: false, reason: `bug:${recv}: ${stop.outcome}` };
  if (verifyApproval(buf).status !== "approved") return { ok: false, reason: `bug:${recv}'s plan is not approved as written` };
  if (v.frontmatter.approved_fingerprint !== p.receiver_approved_fingerprint || v.frontmatter.fix_cycle !== p.receiver_fix_cycle) {
    return { ok: false, reason: `bug:${recv}'s approval or fix cycle changed since the transfer — transfer again against the current approval` };
  }
  const inc = (v.incorporations as Array<{ cycle: number; source: string; files: string[]; tasks: string[] }>).find((x) => x.cycle === v.frontmatter.fix_cycle && x.source === `bug:${sourceKey}`);
  if (!inc) return { ok: false, reason: `bug:${recv}'s current cycle does not state the incorporated work from bug:${sourceKey}` };
  const files = (p.files ?? []) as string[];
  if (!files.every((f) => inc.files.includes(f))) return { ok: false, reason: `bug:${recv}'s incorporated work does not name every transferred file` };
  const state = readTaskState(root, `bug:${recv}`, abs);
  const open = inc.tasks.filter((t) => state.tasks[t]?.deterministicProof !== true);
  if (open.length) return { ok: false, reason: `bug:${recv}'s tasks covering the transferred work are not complete: ${open.join(", ")}` };
  const vf = verifyVerification({ root, work: `bug:${recv}` });
  if (!vf.ok) return { ok: false, reason: `bug:${recv}'s verification is ${vf.status}` };
  // The passed verification must include the incorporated behaviour itself, not only the receiver's own fix.
  const items = (checkVerification({ root, work: `bug:${recv}` }).items ?? []) as Array<{ kind: string; sources: string[] }>;
  if (!items.some((it) => it.kind === "incorporated" && it.sources.includes(`bug:${sourceKey}`))) return { ok: false, reason: `bug:${recv}'s verification does not include the work incorporated from bug:${sourceKey}` };
  const rv = verifyReviewRecord({ root, work: `bug:${recv}` });
  if (rv.status !== "fresh") return { ok: false, reason: `bug:${recv}'s review is ${rv.status}` };
  return { ok: true };
}

export function diffFingerprint(baseBlob: string | null, blob: string | null): string {
  return sha(canonical({ base_blob: baseBlob, blob }));
}

/** Whether a `residual-released` attestation still holds for exactly this content and state. */
export function attestationValid(root: string, view: BoundaryView, e: DispositionEvent, closeFp: string | null, blob: string | null, actives: ActiveScope[]): boolean {
  const p = e.params as Record<string, any>;
  if (p.close_event !== closeFp || p.merge_base !== view.merge_base) return false;
  const a = actives.find((x) => `bug:${x.key}` === p.active);
  if (!a || a.approved_fingerprint !== p.active_approved_fingerprint || a.fix_cycle !== p.active_fix_cycle || a.scope_fingerprint !== p.scope_fingerprint) return false;
  if (!a.covers(p.path)) return false;
  return p.blob === blob && p.base_blob === (view.base.get(p.path) ?? null) && p.diff_fingerprint === diffFingerprint(p.base_blob, p.blob);
}

/* --------------------------------------------------------------- classify */

export interface Classified {
  path: string;
  class: ClaimClass;
  reason: string;
  base_blob: string | null;
  blob: string | null;
  attestable: boolean;
  active?: string;
}

export function classifyClosedBug(root: string, key: string, d: Disposition, view: BoundaryView, boundary: Boundary, claims = claimSet(root, key), actives = activeScopes(root, key)): Classified[] {
  const closeFp = d.status === "valid" ? d.closed?.fp ?? null : null;
  const events = d.status === "valid" ? d.events : [];
  const transfers = events.filter((e) => e.type === "transferred" && e.params.close_event === closeFp);
  const releases = events.filter((e) => e.type === "residual-released" && e.params.close_event === closeFp);
  const changedCode = [...view.changed].filter((p) => isCode(p) && !isStoreArtifact(p) && !p.startsWith("docs/bugs/"));
  const claimed = new Set<string>(Object.keys(claims.files));
  for (const p of changedCode) if (claims.dirs.some((dd) => p.startsWith(dd))) claimed.add(p);
  if (claims.status === "unknown") for (const p of changedCode) claimed.add(p);
  const out: Classified[] = [];
  const validTransfers = new Map<string, { ok: boolean; reason?: string }>();
  for (const p of [...claimed].sort()) {
    const baseBlob = view.base.get(p) ?? null;
    const blob = blobAt(root, view, p, boundary);
    const row = (c: ClaimClass, reason: string, extra: Partial<Classified> = {}): Classified => ({ path: p, class: c, reason, base_blob: baseBlob, blob: blob ?? null, attestable: false, ...extra });
    if (blob === undefined) {
      out.push(row("UNINSPECTABLE", "its content cannot be read through git"));
      continue;
    }
    if (blob === baseBlob) {
      out.push(row("REMOVED", "identical to the merge base"));
      continue;
    }
    const hash = blob === null ? null : blobHash(root, blob);
    if (blob !== null && hash === null) {
      out.push(row("UNINSPECTABLE", "its content cannot be read through git"));
      continue;
    }
    // A valid transfer is checked first: transferred work usually IS the closed bug's recorded content —
    // that is what was transferred, and the receiving bug's approval and validation now cover it.
    const tr = transfers.find((e) => ((e.params.files ?? []) as string[]).includes(p));
    if (tr) {
      if (!validTransfers.has(tr.fp)) validTransfers.set(tr.fp, transferValid(root, key, tr, closeFp));
      const tv = validTransfers.get(tr.fp) as { ok: boolean; reason?: string };
      if (tv.ok) {
        out.push(row("TRANSFERRED", `transferred to ${String(tr.params.receiver)}, whose approval and validation cover it`));
        continue;
      }
    }
    if (hash !== null && (claims.files[p] ?? []).includes(hash)) {
      out.push(row("KNOWN_REMAINING", "byte-for-byte a version the closed bug recorded"));
      continue;
    }
    const covering = actives.filter((a) => a.covers(p));
    if (covering.length === 0) {
      out.push(row("KNOWN_REMAINING", "outside every active bug's approved scope — no approved work accounts for its difference"));
      continue;
    }
    if (releases.some((e) => e.params.path === p && attestationValid(root, view, e, closeFp, blob, actives))) {
      out.push(row("RELEASED", "a human attested that this exact content holds none of the closed bug's changes"));
      continue;
    }
    out.push(row("AMBIGUOUS", `differs from the merge base inside ${covering.map((a) => `bug:${a.key}`).join(", ")}'s approved scope, and matches no version the closed bug recorded — whether any of its change remains is a human judgement on the diff`, { attestable: true, active: `bug:${covering[0].key}` }));
  }
  return out;
}

/* ---------------------------------------------------------- readiness view */

export interface ClosedWork {
  blockers: Array<{ code: string; message: string; [k: string]: unknown }>;
  warnings: Array<{ code: string; message: string; [k: string]: unknown }>;
  bugs: Array<{ bug: string; kind: string | null; claims: string; files: Classified[] }>;
}

/** Every closed (or unreadable-lifecycle) bug in the repository, classified at `boundary`. */
export function closedWork(rootIn: string, boundary: Boundary, base?: string | null): ClosedWork {
  const root = realpathSync(rootIn);
  const res: ClosedWork = { blockers: [], warnings: [], bugs: [] };
  const dir = join(root, "docs/bugs");
  if (!existsSync(dir)) return res;
  let view: BoundaryView | { ok: false; reason: string } | null = null;
  for (const k of readdirSync(dir).sort()) {
    if (bugWorkPlanPath(k) === null) continue;
    const d = readDisposition(root, k);
    if (d.status === "none" || (d.status === "valid" && d.state !== "closed")) continue;
    if (d.status === "invalid" || d.status === "missing") {
      res.blockers.push({ code: d.status === "invalid" ? "BUG_DISPOSITION_INVALID" : "BUG_DISPOSITION_MISSING", message: `bug:${k}: ${d.reason}`, bug: `bug:${k}` });
      continue;
    }
    view ??= boundaryView(root, base);
    if (!view.ok) {
      res.blockers.push({ code: "CLOSED_WORK_OWNERSHIP_UNKNOWN", message: `bug:${k} is closed and its remaining changes cannot be classified: ${view.reason}`, bug: `bug:${k}` });
      continue;
    }
    const claims = claimSet(root, k);
    const files = classifyClosedBug(root, k, d, view, boundary, claims);
    const worktree = boundary === "worktree" ? files : classifyClosedBug(root, k, d, view, "worktree", claims);
    res.bugs.push({ bug: `bug:${k}`, kind: String(d.closed?.params.kind ?? ""), claims: claims.status, files });
    const blocking = files.filter((f) => f.class === "KNOWN_REMAINING" || f.class === "AMBIGUOUS" || f.class === "UNINSPECTABLE");
    const code = boundary === "index" ? "CLOSED_WORK_STAGED" : "CLOSED_WORK_IN_PR";
    const known = blocking.filter((f) => f.class === "KNOWN_REMAINING");
    const amb = blocking.filter((f) => f.class === "AMBIGUOUS");
    const unins = blocking.filter((f) => f.class === "UNINSPECTABLE");
    if (known.length) res.blockers.push({ code, message: `bug:${k} is closed, and changes no approved work accounts for remain ${boundary === "index" ? "staged" : "committed"}: ${known.map((f) => f.path).join(", ")} — revert them yourself, transfer them to an approved bug, or reactivate bug:${k}; nothing is reverted for you`, bug: `bug:${k}`, paths: known.map((f) => f.path) });
    if (unins.length) res.blockers.push({ code: "CLOSED_WORK_OWNERSHIP_UNKNOWN", message: `bug:${k} is closed, and these files cannot be inspected through git: ${unins.map((f) => f.path).join(", ")}`, bug: `bug:${k}`, paths: unins.map((f) => f.path) });
    if (amb.length) res.blockers.push({ code: claims.status === "unknown" ? "CLOSED_WORK_OWNERSHIP_UNKNOWN" : code, message: `bug:${k} is closed, and whether its changes remain in ${amb.map((f) => f.path).join(", ")} cannot be decided mechanically${claims.status === "unknown" ? ` (${claims.reasons.join("; ")})` : ""} — review the diff and attest (bug-transition.ts preview attest), revert, or transfer`, bug: `bug:${k}`, paths: amb.map((f) => f.path), attestable: true });
    if (boundary !== "worktree") {
      const blockingHere = new Set(blocking.map((f) => f.path));
      const onlyWorktree = worktree.filter((f) => (f.class === "KNOWN_REMAINING" || f.class === "AMBIGUOUS" || f.class === "UNINSPECTABLE") && !blockingHere.has(f.path));
      if (onlyWorktree.length) res.warnings.push({ code: "CLOSED_WORK_UNCOMMITTED", message: `bug:${k} is closed, and uncommitted changes in ${onlyWorktree.map((f) => f.path).join(", ")} may still be its work — they are not in this ${boundary === "index" ? "commit" : "pull request"}; do not stage them unless approved work accounts for them`, bug: `bug:${k}`, paths: onlyWorktree.map((f) => f.path) });
    }
    if (blocking.length === 0) res.warnings.push({ code: "CLOSED_WORK_HISTORY", message: `bug:${k} is closed (${String(d.closed?.params.kind)}); none of its changes remain at this boundary — its documents are history`, bug: `bug:${k}`, info: true });
  }
  return res;
}
