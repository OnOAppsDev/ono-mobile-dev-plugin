/**
 * block-verification.ts — 0.9.10 (D7): one consolidated verification per Execution Block of a feature.
 *
 * The Bug Flow's fix-cycle verification (bug-verification.ts), generalised to a feature's Execution Block,
 * and run through the same CLI and the same decision call: `bug-verification.ts <verb> feature:<f>/B<n>`.
 * Guardian 0.9.4/0.9.5 and the decision-call guard already treat `bug-verification record` as a material
 * decision, so recording a block's results asks the developer exactly once, as it does for a bug.
 *
 * Every task of the block still runs and records its automated checks, and an automated failure still
 * blocks it. What moves out of the tasks of a `normal` or `trivial` block is manual verification: a criterion
 * only a person can verify is recorded `deferred_to_block_verification` (task-state.ts), and once every task
 * of the block is complete, one checklist covers the whole block:
 *
 *   docs/reviews/<feature>/verification-B<n>.md
 *
 * Items: the block's verification scenario (always first) and its tasks' deferred criteria, merged where
 * identical and never dropped where distinct, on the feature's platform. Plus the automated results and
 * VERIFY-4 developer debt, which a person accepts explicitly.
 *
 * Binding — the staleness rule. The checklist binds four things:
 *   - the approved Dev Plan + Task Breakdown (its content-bound approval fingerprint);
 *   - the block's row;
 *   - the raw task records of the block's tasks only;
 *   - the content of the block's files, meaning its rows' files touched plus the files its tasks
 *     recorded as changed.
 * Another block's work does not stale this block unless it changes one of this block's files. When it
 * does, that file's behaviour changed after it was verified, and the block is verified again. No
 * timestamp decides anything. The machine-readable state lives in the artifact, and the rest is rendered
 * from it, so a hand edit is detected.
 *
 * Depth follows risk (D4/D8). A `trivial` block with no deferred criterion, no debt and passing automated
 * checks for every task is verified by automated evidence alone (`automated`); a `normal` or `high` block's
 * scenario is always walked by a person. A `high` block defers nothing: its tasks check their functional
 * criteria inside the task, early.
 *
 * It never writes task state, the plan, code, a QA repository or Inspector artifacts, and never commits.
 */

import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { createHash } from "crypto";
import { resolveFeatureDocs } from "./feature-docs.ts";
import { verifyFeatureApproval } from "./feature-approval.ts";
import { readTaskState, stateFilePath, type BlockContext } from "./task-state.ts";
import { filesFromCell, rowCells, taskRowsText } from "./task-resume.ts";
import { DEFERRED_TO_BLOCK_VERIFICATION, findBlock, parseExecutionBlocks, type ExecutionBlock, type ParsedBlocks } from "./execution-blocks.ts";
import { canonical } from "./qa-release-gate.ts";
import { nextCommand } from "./next-command.ts";
import { isRenderedForm } from "./line-endings.ts";
import { listDiscoveries } from "./discoveries.ts";

export const BLOCK_VERIFICATION_SCHEMA = 1;
const RESULTS = ["pass", "fail", "blocked", "not_run", "pre_existing"] as const;
const ROUTES = ["implementation", "replan"] as const;
const MARKER = "<!-- block-verification-state";
const WORK = /^feature:([A-Za-z0-9][A-Za-z0-9._-]{0,127})\/(B[1-9][0-9]*)$/;

const sha = (s: string) => `sha256:${createHash("sha256").update(s).digest("hex")}`;
const oneLine = (s: unknown) => String(s ?? "").replace(/\s*\r?\n\s*/g, " ").trim();
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").replace(/[.\s]+$/, "").trim();
export const blockVerificationPath = (feature: string, block: string) => `docs/reviews/${feature}/verification-${block}.md`;
export const blockWorkId = (feature: string, block: string) => `feature:${feature}/${block}`;
/** `feature:<f>/B<n>` → its parts, or null. */
export function parseBlockWork(work: string): { feature: string; block: string } | null {
  const m = WORK.exec(work ?? "");
  return m === null ? null : { feature: m[1], block: m[2] };
}

type Item = { id: string; kind: "scenario" | "criterion"; title: string; detail: string[]; sources: string[]; surfaces: string[] };
type Result = { result: (typeof RESULTS)[number]; notes: string | null; evidence: string | null; route: (typeof ROUTES)[number] | null; task: string | null; by: string; discovery?: string; ticket?: string | null };
/** Review 0.9.10: bound to the block's own rows (its task rows and its block row), not the whole plan — re-approving the plan for an unrelated change does not re-open every block; the plan must still be approved and current. */
type Binding = { rows_fingerprint: string; block_row_fingerprint: string; task_state_fingerprint: string; files_fingerprint: string };
type State = {
  schema: number; feature: string; block: string; risk: string;
  binding: Binding;
  surfaces: string[]; items: Item[];
  changed: Array<{ task: string; description: string }>;
  automated: Array<{ command: string; result: string; tasks: string[] }>;
  developer_debt: Array<{ task: string; ruleId: string; requiredVerification: string }>;
  qa_debt: Array<{ task: string; ruleId: string; requiredVerification: string }>;
  results: Record<string, Result>;
  accepted_debt: { by: string } | null;
};

/* ------------------------------------------------------------------ load */

type Loaded = { root: string; feature: string; block: ExecutionBlock; parsed: ParsedBlocks; tbAbs: string; tbText: string; platform: string };
function load(req: { root: string; work: string }): Loaded | { stop: Record<string, any> } {
  const w = parseBlockWork(req.work);
  if (w === null) return { stop: { ok: false, outcome: "BLOCK_WORK_ID_INVALID", reason: `"${req.work}" is not an Execution Block — name it feature:<feature>/B<n>` } };
  if (!req.root || !existsSync(req.root)) return { stop: { ok: false, outcome: "ROOT_INVALID", reason: `repository root ${req.root ?? ""} does not exist` } };
  const root = realpathSync(req.root);
  const r = resolveFeatureDocs(root, w.feature);
  if (!r.ok || r.tb === null) return { stop: { ok: false, outcome: "BREAKDOWN_MISSING", reason: `no Task Breakdown for feature "${w.feature}"`, route: `/dev-feature-start ${w.feature}` } };
  const tbText = r.tb.buf.toString("utf-8");
  const parsed = parseExecutionBlocks(tbText);
  const block = findBlock(parsed, w.block);
  if (block === null) return { stop: { ok: false, outcome: "BLOCK_UNKNOWN", reason: `the Task Breakdown of "${w.feature}" declares no Execution Block ${w.block}`, route: `/dev-feature-start ${w.feature}` } };
  const platform = String(r.tb.fm.platform ?? "").trim() || "app";
  return { root, feature: w.feature, block, parsed, tbAbs: r.tb.abs, tbText, platform };
}

function rawTasks(l: Loaded): Record<string, any> {
  try {
    const j = JSON.parse(readFileSync(stateFilePath(l.root, l.feature), "utf-8"));
    return j && typeof j.tasks === "object" && j.tasks !== null ? j.tasks : {};
  } catch {
    return {};
  }
}

/** The block's files: its rows' files touched and the files its tasks recorded as changed. */
function blockFiles(l: Loaded, raw: Record<string, any>): string[] {
  const rows = taskRowsText(l.tbText);
  const files = new Set<string>();
  for (const t of l.block.tasks) {
    for (const f of filesFromCell(rowCells(rows, t)?.["files touched"])) if (!f.endsWith("/")) files.add(f.replace(/^\.\//, ""));
    for (const f of Array.isArray(raw[t]?.filesChanged) ? raw[t].filesChanged : []) files.add(String(f).replace(/^\.\//, ""));
  }
  return [...files].sort();
}

function bindingNow(l: Loaded): Binding | { unavailable: string } {
  const rowsText = taskRowsText(l.tbText);
  const cells = l.block.tasks.map((t) => rowCells(rowsText, t));
  if (cells.some((c) => c === null)) return { unavailable: "a task row of the block could not be read from the Task Breakdown" };
  const raw = rawTasks(l);
  const mine = Object.fromEntries(l.block.tasks.map((t) => [t, raw[t] ?? null]));
  const files = blockFiles(l, raw).map((f) => {
    const abs = join(l.root, f);
    let h = "absent";
    try { if (existsSync(abs)) h = sha(readFileSync(abs).toString("base64")); } catch { h = "unreadable"; }
    return `${f}\0${h}`;
  });
  return {
    rows_fingerprint: sha(canonical(cells)),
    block_row_fingerprint: sha(l.block.raw),
    task_state_fingerprint: sha(canonical(mine)),
    files_fingerprint: sha(files.join("\n")),
  };
}

/* -------------------------------------------------------------- checklist */

function buildState(l: Loaded, binding: Binding): State {
  const raw = rawTasks(l);
  const rows = taskRowsText(l.tbText);
  const surfaces = [l.platform];
  const items: Omit<Item, "id">[] = [{
    kind: "scenario",
    title: `Walk ${l.block.id}'s verification scenario: ${oneLine(l.block.scenario)}`,
    detail: [`Covers ${l.block.tasks.join(", ")} together (${l.block.risk} risk) — ${oneLine(l.block.rationale)}`],
    sources: [l.block.id],
    surfaces: [...surfaces],
  }];
  const byKey = new Map<string, Omit<Item, "id">>();
  for (const id of l.block.tasks) {
    for (const c of raw[id]?.acceptanceCriteria ?? []) {
      if (c?.status !== DEFERRED_TO_BLOCK_VERIFICATION) continue;
      const criterion = String(c.criterion ?? "").trim();
      const k = norm(criterion);
      const it = byKey.get(k) ?? { kind: "criterion" as const, title: criterion, detail: [], sources: [], surfaces: [...surfaces] };
      if (!it.sources.includes(id)) it.sources.push(id);
      byKey.set(k, it);
    }
  }
  items.push(...byKey.values());
  const automated = new Map<string, { command: string; result: string; tasks: string[] }>();
  const developer_debt: State["developer_debt"] = [];
  const qa_debt: State["qa_debt"] = [];
  for (const id of l.block.tasks) {
    const t = raw[id] ?? {};
    for (const run of [...(t.validation ?? []), ...(t.developerTesting?.runs ?? [])]) {
      const e = automated.get(run.command) ?? { command: String(run.command), result: "pass", tasks: [] };
      if (run.result !== "pass") e.result = String(run.result);
      if (!e.tasks.includes(id)) e.tasks.push(id);
      automated.set(run.command, e);
    }
    for (const d of t.verificationDebt ?? []) (d.owner === "developer" ? developer_debt : qa_debt).push({ task: id, ruleId: String(d.ruleId), requiredVerification: oneLine(d.requiredVerification) });
  }
  return {
    schema: BLOCK_VERIFICATION_SCHEMA, feature: l.feature, block: l.block.id, risk: String(l.block.risk), binding, surfaces,
    items: items.map((it, i) => ({ id: `V${i + 1}`, ...it })),
    changed: l.block.tasks.map((id) => ({ task: id, description: oneLine(rowCells(rows, id)?.description) })),
    automated: [...automated.values()], developer_debt, qa_debt, results: {}, accepted_debt: null,
  };
}

const pairKeys = (s: State) => s.items.flatMap((it) => it.surfaces.map((surface) => `${it.id}@${surface}`));

function summarize(s: State) {
  const counts: Record<string, number> = { pass: 0, fail: 0, blocked: 0, not_run: 0, pending: 0 };
  const failed: Array<Record<string, unknown>> = [];
  const open: Array<Record<string, unknown>> = [];
  for (const k of pairKeys(s)) {
    const r = s.results[k];
    const [id, surface] = k.split("@");
    const title = s.items.find((i) => i.id === id)?.title;
    if (!r) { counts.pending++; open.push({ id, surface, title, result: "pending" }); continue; }
    counts[r.result] = (counts[r.result] ?? 0) + 1;
    if (r.result === "fail") failed.push({ id, surface, title, notes: r.notes, route: r.route, task: r.task });
    else if (r.result !== "pass" && r.result !== "pre_existing") open.push({ id, surface, title, result: r.result, notes: r.notes, ...(r.ticket ? { ticket: r.ticket } : {}) });
  }
  const reasons: Array<{ code: string; message: string }> = [];
  if (s.developer_debt.length && s.accepted_debt === null) reasons.push({ code: "DEBT_NOT_ACCEPTED", message: "outstanding VERIFY-4 developer debt has not been accepted explicitly" });
  const status = failed.length ? "failed" : open.length || reasons.length ? "incomplete" : "passed";
  return { status, counts, failed, open, reasons };
}

function render(s: State): string {
  const sum = summarize(s);
  const cell = (x: unknown) => oneLine(x).replace(/\|/g, "\\|") || "—";
  const json = JSON.stringify(s, null, 2).replace(/--/g, "-\\u002d");
  return [
    "---", `verification_schema: ${BLOCK_VERIFICATION_SCHEMA}`, "work_type: feature-block", `feature: ${s.feature}`, `block: ${s.block}`, `risk: ${s.risk}`,
    `rows_fingerprint: ${s.binding.rows_fingerprint}`, `block_row_fingerprint: ${s.binding.block_row_fingerprint}`,
    `task_state_fingerprint: ${s.binding.task_state_fingerprint}`, `files_fingerprint: ${s.binding.files_fingerprint}`,
    `status: ${sum.status}`, "generated_by: bug-verification", "---", "",
    `# Execution Block ${s.block} Verification — ${s.feature}`, "",
    "<!-- Generated by scripts/bug-verification.ts (block-verification.ts) from the approved Task Breakdown and the block's task state. Results are recorded only through `bug-verification.ts record`; a hand edit invalidates this file. -->", "",
    "## What changed", "", ...s.changed.map((c) => `- ${c.task} — ${c.description}`), "",
    "## Automated checks already completed", "",
    ...(s.automated.length ? s.automated.map((a) => `- \`${a.command}\` — ${a.result.toUpperCase()} (${a.tasks.join(", ")})`) : ["- none recorded"]), "",
    "## Manual verification checklist", "",
    ...s.surfaces.flatMap((surface) => [`### ${surface}`, "", ...s.items.filter((it) => it.surfaces.includes(surface)).flatMap((it) => [`${it.id}. ${it.title}`, ...it.detail.map((d) => `   - ${d}`), ...(it.kind === "criterion" ? [`   - From: ${it.sources.join(", ")}`] : [])]), ""]),
    "## Known verification debt", "",
    ...(s.developer_debt.length ? s.developer_debt.map((d) => `- ${d.ruleId} (developer, ${d.task}): ${d.requiredVerification}`) : ["- Developer (VERIFY-4): none"]),
    ...(s.qa_debt.length ? s.qa_debt.map((d) => `- ${d.ruleId} (owed to QA, ${d.task}): ${d.requiredVerification}`) : []),
    ...(s.accepted_debt ? [`- Developer debt accepted by ${s.accepted_debt.by}`] : []), "",
    "## Result", "", "| Item | Surface | Result | Notes | Evidence |", "|---|---|---|---|---|",
    ...pairKeys(s).map((k) => { const [id, surface] = k.split("@"); const r = s.results[k]; return `| ${id} | ${surface} | ${r ? r.result : "pending"} | ${cell(r?.notes)} | ${cell(r?.evidence)} |`; }), "",
    `**Overall:** ${sum.status} — ${sum.counts.pass} pass, ${sum.counts.fail} fail, ${sum.counts.blocked} blocked, ${sum.counts.not_run} not run, ${sum.counts.pending} pending${sum.counts.pre_existing ? `, ${sum.counts.pre_existing} pre-existing` : ""}`, "",
    MARKER, json, "-->", "",
  ].join("\n");
}

export function parseBlockArtifact(raw: string, feature: string, block: string): { state: State } | { invalid: string } {
  const text = raw.replace(/\r\n/g, "\n");
  const at = text.lastIndexOf(`${MARKER}\n`);
  if (at < 0) return { invalid: "no verification state in the artifact" };
  let s: State;
  try { s = JSON.parse(text.slice(at + MARKER.length + 1, text.lastIndexOf("\n-->"))); } catch { return { invalid: "the verification state is not readable" }; }
  if (s?.schema !== BLOCK_VERIFICATION_SCHEMA || s.feature !== feature || s.block !== block) return { invalid: "the artifact is not this block's verification" };
  // Review 0.9.10 (P2): the shape is checked before anything renders it — a malformed artifact is invalid, never a crash.
  const arr = (x: unknown) => Array.isArray(x);
  const okShape = typeof s.risk === "string" && s.binding !== null && typeof s.binding === "object" && ["rows_fingerprint", "block_row_fingerprint", "task_state_fingerprint", "files_fingerprint"].every((k) => typeof (s.binding as any)[k] === "string")
    && arr(s.surfaces) && s.surfaces.every((x) => typeof x === "string") && arr(s.items) && s.items.every((it) => it && typeof it.id === "string" && typeof it.title === "string" && arr(it.detail) && arr(it.sources) && arr(it.surfaces))
    && arr(s.changed) && arr(s.automated) && arr(s.developer_debt) && arr(s.qa_debt) && s.results !== null && typeof s.results === "object" && !arr(s.results)
    && Object.values(s.results).every((r) => r && (RESULTS as readonly string[]).includes(r.result)) && (s.accepted_debt === null || typeof s.accepted_debt?.by === "string");
  if (!okShape) return { invalid: "the verification state is malformed" };
  if (!isRenderedForm(raw, render(s))) return { invalid: "the artifact was edited outside scripts/bug-verification.ts" };
  return { state: s };
}

function readArtifact(l: Loaded): { state: State } | { invalid: string } | null {
  const abs = join(l.root, blockVerificationPath(l.feature, l.block.id));
  return existsSync(abs) ? parseBlockArtifact(readFileSync(abs, "utf-8"), l.feature, l.block.id) : null;
}

function writeArtifact(root: string, s: State): void {
  const abs = join(root, blockVerificationPath(s.feature, s.block));
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp`;
  try {
    writeFileSync(tmp, render(s));
    renameSync(tmp, abs);
  } catch (e) {
    try { if (existsSync(tmp)) unlinkSync(tmp); } catch { /* best effort */ }
    throw e;
  }
}

/* ------------------------------------------------------------------ check */

function incomplete(l: Loaded): string[] {
  const st = readTaskState(l.root, l.feature, l.tbAbs);
  return l.block.tasks.filter((id) => st.tasks[id]?.deterministicProof !== true);
}

export function checkBlockVerification(req: { root: string; work: string }): Record<string, any> {
  const l = load(req);
  if ("stop" in l) return { ...l.stop, status: "unavailable" };
  const work = blockWorkId(l.feature, l.block.id);
  const verify = nextCommand("verify-block", work);
  const base = { ok: false, work_id: work, block: l.block.id, risk: l.block.risk, path: blockVerificationPath(l.feature, l.block.id) };
  const got = readArtifact(l);
  if (got === null) {
    const left = incomplete(l);
    return { ...base, status: "missing", reason: `no verification for ${l.block.id}`, next_command: left.length ? nextCommand("implement-task", `${l.feature} ${l.block.id}`) : verify };
  }
  if ("invalid" in got) return { ...base, status: "invalid", reason: got.invalid, next_command: verify };
  const s = got.state;
  const now = bindingNow(l);
  const stale: string[] = [];
  if ("unavailable" in now) stale.push("PLAN_UNREADABLE");
  else {
    if (now.rows_fingerprint !== s.binding.rows_fingerprint) stale.push("PLAN_CHANGED");
    if (verifyFeatureApproval(l.root, "feature-plan", l.tbAbs).status !== "approved") stale.push("PLAN_NOT_APPROVED");
    if (now.block_row_fingerprint !== s.binding.block_row_fingerprint) stale.push("BLOCK_CHANGED");
    if (now.task_state_fingerprint !== s.binding.task_state_fingerprint) stale.push("TASK_STATE_CHANGED");
    if (now.files_fingerprint !== s.binding.files_fingerprint) stale.push("CODE_CHANGED");
  }
  const sum = summarize(s);
  const common = { ...base, items: s.items, surfaces: s.surfaces, counts: sum.counts, results: s.results, failed: sum.failed, open: sum.open, reasons: sum.reasons, developer_debt: s.developer_debt };
  if (stale.length) return { ...common, status: "stale", stale_reasons: stale, reason: `the verification no longer describes the current ${stale.join(", ")}`, next_command: verify };
  if (sum.status === "failed") {
    const replan = sum.failed.some((f) => f.route === "replan");
    const task = sum.failed.find((f) => f.route === "implementation")?.task as string | undefined;
    return { ...common, status: "failed", reason: "a verification item failed", ...(replan ? { route: `/dev-feature-start ${l.feature}` } : task ? { route: `/implement-task ${l.feature} ${task}`, next_command: nextCommand("implement-task", `${l.feature} ${task}`) } : {}) };
  }
  if (sum.status === "incomplete") return { ...common, status: "incomplete", reason: "verification is not finished", next_command: verify };
  return { ...common, ok: true, status: "passed", reason: `${l.block.id} is verified` };
}

/** The gate: a block's verification, fresh and passed. */
export function verifyBlockVerification(req: { root: string; work: string }): Record<string, any> {
  const c = checkBlockVerification(req);
  return { ok: c.status === "passed", status: c.status, work_id: c.work_id ?? null, path: c.path, block: c.block, reason: c.reason, stale_reasons: c.stale_reasons ?? [], failed: c.failed ?? [], counts: c.counts ?? null };
}

/**
 * Every Execution Block of a feature's breakdown and its verification status — the gate review, Pre-PR,
 * the QA handoff and PR readiness share (D8). `ok` when the breakdown has no blocks (the pre-0.9.10 shape)
 * or every block's verification is fresh and passed.
 */
export function blocksVerification(root: string, feature: string, tbText: string): { ok: boolean; blocks: Array<{ block: string; status: string; reason: string; risk: string | null }>; unverified: string[]; orphans: string[] } {
  const parsed = parseExecutionBlocks(tbText);
  const orphans = orphanedDeferrals(root, feature, tbText);
  if (!parsed.present) return { ok: orphans.length === 0, blocks: [], unverified: [], orphans };
  const blocks = parsed.blocks.map((b) => { const v = verifyBlockVerification({ root, work: blockWorkId(feature, b.id) }); return { block: b.id, status: v.status, reason: v.reason, risk: b.risk }; });
  const unverified = blocks.filter((b) => b.status !== "passed").map((b) => b.block);
  return { ok: unverified.length === 0 && orphans.length === 0, blocks, unverified, orphans };
}

/**
 * Review 0.9.10 (P1): complete tasks whose deferred criteria no block will verify — after a replan moved the task
 * out of its block, into a high-risk block, or removed the section. Such a task is implemented, never verified:
 * it needs a new attempt that checks those criteria inside the task. No criterion is silently dropped.
 */
export function orphanedDeferrals(root: string, feature: string, tbText: string): string[] {
  const parsed = parseExecutionBlocks(tbText);
  let store: Record<string, any> = {};
  try { store = JSON.parse(readFileSync(stateFilePath(root, feature), "utf-8")).tasks ?? {}; } catch { store = {}; }
  return Object.entries(store).filter(([id, t]) => {
    if (t?.state !== "complete" || !(t.acceptanceCriteria ?? []).some((c: any) => c?.status === DEFERRED_TO_BLOCK_VERIFICATION)) return false;
    const b = parsed.blocks.find((x) => x.tasks.includes(id));
    return b === undefined || (b.risk !== "normal" && b.risk !== "trivial");
  }).map(([id]) => id).sort();
}

/* --------------------------------------------------------------- generate */

export function generateBlockVerification(req: { root: string; work: string }): Record<string, any> {
  const l = load(req);
  if ("stop" in l) return l.stop;
  if (verifyFeatureApproval(l.root, "feature-plan", l.tbAbs).status !== "approved") return { ok: false, outcome: "PLAN_NOT_APPROVED", reason: "the Dev Plan and Task Breakdown are not approved", route: `/dev-feature-start ${l.feature}` };
  const left = incomplete(l);
  if (left.length) return { ok: false, outcome: "BLOCK_INCOMPLETE", reason: `${l.block.id} is not complete: ${left.join(", ")}`, next_command: nextCommand("implement-task", `${l.feature} ${l.block.id}`) };
  const now = bindingNow(l);
  if ("unavailable" in now) return { ok: false, outcome: "REPOSITORY_UNAVAILABLE", reason: now.unavailable };
  const fresh = buildState(l, now);
  const failing = fresh.automated.filter((a) => a.result !== "pass");
  if (failing.length) return { ok: false, outcome: "AUTOMATED_TESTING_FAILED", reason: `automated checks did not pass: ${failing.map((a) => a.command).join(", ")}` };
  const before = checkBlockVerification(req);
  const view = (s: State, outcome: string, extra: Record<string, unknown> = {}) => ({ ok: true, outcome, work_id: blockWorkId(l.feature, l.block.id), path: blockVerificationPath(l.feature, s.block), block: s.block, risk: s.risk, surfaces: s.surfaces, items: s.items, automated: s.automated, developer_debt: s.developer_debt, status: summarize(s).status, ...extra });
  if (before.status !== "missing" && before.status !== "invalid" && before.status !== "stale") return view((readArtifact(l) as { state: State }).state, "VERIFICATION_CURRENT");
  writeArtifact(l.root, fresh);
  if (before.status === "missing") return view(fresh, "VERIFICATION_GENERATED");
  return view(fresh, "VERIFICATION_REGENERATED", { stale_reasons: before.status === "invalid" ? ["INVALID"] : before.stale_reasons });
}

/* ----------------------------------------------------------------- record */

export function recordBlockVerification(req: { root: string; work: string; results: unknown[]; by?: string; acceptDebt?: boolean; identityProblem: (by: unknown) => { code: string; message: string } | null }): Record<string, any> {
  const refuse = (code: string, reason: string) => ({ ok: false, outcome: "REFUSED", code, reason });
  const l = load(req);
  if ("stop" in l) return l.stop;
  const who = req.identityProblem(req.by);
  if (who) return refuse(who.code, who.message);
  const c = checkBlockVerification(req);
  if (!["incomplete", "failed", "passed"].includes(c.status)) return refuse(`VERIFICATION_${String(c.status).toUpperCase()}`, `the checklist is ${c.status} — generate it again before recording (${c.reason})`);
  const s = (readArtifact(l) as { state: State }).state;
  const pairs = new Set(pairKeys(s));
  const next = { ...s.results };
  for (const x of Array.isArray(req.results) ? (req.results as Array<Record<string, any>>) : []) {
    const k = `${x?.id}@${x?.surface}`;
    if (!pairs.has(k)) return refuse("UNKNOWN_ITEM", `${x?.id} is not a checklist item for surface ${x?.surface}`);
    if (!(RESULTS as readonly string[]).includes(x.result)) return refuse("INVALID_RESULT", `${k}: result must be one of ${RESULTS.join(", ")}`);
    let route: Result["route"] = null;
    let task: string | null = null;
    if (x.result === "fail") {
      if (!(ROUTES as readonly string[]).includes(x.route)) return refuse("FAIL_ROUTE_REQUIRED", `${k}: a failure names where it goes back to — "implementation" (with the task) or "replan"`);
      route = x.route;
      if (route === "implementation") {
        if (!l.block.tasks.includes(x.task)) return refuse("FAIL_TASK_REQUIRED", `${k}: an implementation failure names a task of ${l.block.id} (${l.block.tasks.join(", ")})`);
        task = x.task;
      }
    }
    let found: Record<string, any> | null = null;
    // Review 0.9.10 (P2): every block item checks this feature's own work (its scenario, or a task's acceptance criterion),
    // which the central branch can't have — so it passes or fails; another defect found while checking it is blocked, citing its discovery.
    if (x.result === "pre_existing") return refuse("PRE_EXISTING_NOT_ALLOWED", `${k}: a block item checks this feature's own work — it passes or fails; another defect found here is blocked (citing its discovery)`);
    if (x.result === "blocked" && x.discovery !== undefined) {
      const ds = listDiscoveries({ root: l.root, work: `feature:${l.feature}` });
      found = ds.ok === true ? (ds.discoveries as any[]).find((d) => d.id === x.discovery) ?? null : null;
      if (found === null) return refuse("DISCOVERY_REQUIRED", `${k}: a blocked item citing a discovery names it (discoveries.ts add — D<n>), and ${JSON.stringify(x.discovery ?? null)} is not one`);
    }
    next[k] = { result: x.result, notes: x.notes ? oneLine(x.notes) : null, evidence: x.evidence ? oneLine(x.evidence) : null, route, task, by: (req.by as string).trim(), ...(found ? { discovery: found.id, ticket: found.ticket?.key ?? null } : {}) };
  }
  const updated: State = { ...s, results: Object.fromEntries(Object.entries(next).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))), accepted_debt: req.acceptDebt ? { by: (req.by as string).trim() } : s.accepted_debt };
  try { writeArtifact(l.root, updated); } catch (e) { return refuse("WRITE_FAILED", (e as Error).message); }
  const after = checkBlockVerification(req);
  return { ...after, ok: true, verified: after.ok === true, outcome: "VERIFICATION_RECORDED" };
}

/* ------------------------------------------------------------- automated */

/**
 * A trivial block's verification from automated evidence alone — only when nothing was deferred, there is
 * no verification debt, and every task of the block recorded passing automated checks. A normal or high
 * block's scenario is always a person's walk. Results are written `by: "automated"`, never read as a human
 * attestation. Not a decision: no one is asked.
 */
export function automatedBlockVerification(req: { root: string; work: string }): Record<string, any> {
  const refuse = (code: string, reason: string) => ({ ok: false, outcome: "REFUSED", code, reason, route: "bug-verification.ts record (the developer walks the block's checklist)" });
  const l = load(req);
  if ("stop" in l) return l.stop;
  const c = checkBlockVerification(req);
  if (c.status === "passed") return { ...c, ok: true, verified: true, outcome: "VERIFICATION_CURRENT" };
  if (c.status !== "incomplete") return refuse(`VERIFICATION_${String(c.status).toUpperCase()}`, `the checklist is ${c.status} — generate it again first (${c.reason})`);
  if (l.block.risk !== "trivial") return refuse("MANUAL_VERIFICATION_REQUIRED", `${l.block.id} is a ${l.block.risk}-risk block: its verification scenario is walked by a person`);
  const s = (readArtifact(l) as { state: State }).state;
  const manual = s.items.filter((it) => it.kind !== "scenario");
  if (manual.length) return refuse("MANUAL_VERIFICATION_REQUIRED", `the checklist has items only a person can verify: ${manual.map((it) => `${it.id} ${it.title}`).join("; ")}`);
  if (s.developer_debt.length || s.qa_debt.length) return refuse("VERIFICATION_DEBT", "the block carries verification debt, which a person accepts or clears");
  const raw = rawTasks(l);
  const uncovered = l.block.tasks.filter((t) => !s.automated.some((a) => a.tasks.includes(t)) || !(raw[t]?.developerTesting?.runs ?? []).some((r: any) => r?.result === "pass"));
  if (!s.automated.length || s.automated.some((a) => a.result !== "pass") || uncovered.length) return refuse("AUTOMATED_EVIDENCE_MISSING", `every task of a trivial block needs passing automated checks and developer tests${uncovered.length ? ` — missing for ${uncovered.join(", ")}` : ""}`);
  const evidence = `automated: trivial block — ${s.automated.map((a) => `\`${a.command}\``).join(", ")} pass for ${l.block.tasks.join(", ")}`;
  const results = Object.fromEntries(pairKeys(s).map((k) => [k, { result: "pass", notes: null, evidence: oneLine(evidence), route: null, task: null, by: "automated" }]));
  try { writeArtifact(l.root, { ...s, results: results as State["results"] }); } catch (e) { return refuse("WRITE_FAILED", (e as Error).message); }
  const after = checkBlockVerification(req);
  return { ...after, ok: true, verified: after.ok === true, outcome: "VERIFICATION_AUTOMATED" };
}

/**
 * 0.9.10 (D6): the dependency verdict's view of a feature's blocks — the block a task is in, and whether a
 * block's verification is fresh and passed (computed once per block, only when asked).
 */
export function blockContext(root: string, feature: string, tbText: string): BlockContext & { fresh: (block: string) => boolean } {
  const parsed = parseExecutionBlocks(tbText);
  const seen = new Map<string, Record<string, any>>();
  const check = (block: string) => {
    if (!seen.has(block)) seen.set(block, checkBlockVerification({ root, work: blockWorkId(feature, block) }));
    return seen.get(block)!;
  };
  return {
    blockOf: (task) => parsed.blocks.find((b) => b.tasks.includes(task))?.id ?? null,
    verified: (block) => orderingVerified(check(block)),
    fresh: (block) => check(block).status === "passed",
  };
}

/**
 * For ordering only (D6): a block counts as verified once its verification passed for the current approved
 * plan, block row and block task records — even if work after it (a dependent task) has since changed one of
 * its files. Its behaviour is then verified again before delivery: the review, the QA handoff and PR
 * readiness require every block fresh, and the flow asks for the re-verification once all tasks are done.
 * Never true for a failed, incomplete, invalid or missing verification, or when the plan or records moved.
 */
export function orderingVerified(c: Record<string, any>): boolean {
  if (c.status === "passed") return true;
  if (c.status !== "stale") return false;
  const reasons: string[] = c.stale_reasons ?? [];
  return reasons.length > 0 && reasons.every((r) => r === "CODE_CHANGED") && (c.failed ?? []).length === 0 && (c.open ?? []).length === 0 && (c.reasons ?? []).length === 0;
}
