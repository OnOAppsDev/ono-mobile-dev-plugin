/**
 * feature-release-gate.ts
 *
 * The release boundary for feature open questions (0.9.6, DEV-41 with DEV-16 B4b; contract:
 * docs/feature-questions-contract.md § Boundaries). `/prepare-mobile-release` runs it once for the
 * release's features, before the go/no-go verdict. It enforces — it does not merely report — the
 * questions gate at `release` with sign-off strictness, for every listed feature:
 *   - an open question needed before release (or before any earlier boundary) blocks;
 *   - an accepted risk whose question changed since, or whose scope does not cover release, blocks;
 *   - an answered question not incorporated into the document it changes blocks;
 *   - an unmanaged, unfiled, invalid or deleted-while-tracked questions file blocks.
 * A feature whose planning documents cannot be resolved blocks too (fail closed). Any blocker makes
 * the release a no-go; only a human may waive it, never this script.
 *
 * Read-only. Always exits 0 and prints one JSON object.
 *
 *   node --no-warnings scripts/feature-release-gate.ts --root <dir> --feature <feature> [--feature <feature>]…
 */

import { realpathSync } from "fs";
import { resolveFeatureDocs, type FeatureDoc } from "./feature-docs.ts";
import { verifyFeatureApproval } from "./feature-approval.ts";
import { questionsGate, questionsPath } from "./feature-questions.ts";
import { writeStdout } from "./write-output.ts";

type Blocker = { code: string; feature: string; message: string; id?: string };

export function releaseQuestionsGate(root: string, features: string[]): Record<string, unknown> {
  const blockers: Blocker[] = [];
  const checked: Array<{ feature: string; ok: boolean; questions_file: string; file: string | null }> = [];
  if (!features.length) blockers.push({ code: "RELEASE_FEATURES_REQUIRED", feature: "", message: "no --feature given — list every feature the release ships (a bug-fix-only release does not run this gate)" });
  for (const f of features) {
    const docs = resolveFeatureDocs(root, f);
    if (!docs.ok || docs.tb === null) {
      // The release names a feature by the Task Breakdown's `feature`; without it nothing proves the questions were checked against its documents.
      blockers.push({ code: "FEATURE_DOCS_UNRESOLVED", feature: f, message: `${f}: ${docs.ok ? "no Task Breakdown names this feature — a feature is listed by its Task Breakdown's feature id" : docs.reason}` });
      checked.push({ feature: f, ok: false, questions_file: questionsPath(f), file: null });
      continue;
    }
    // 0.9.6 (F5): an answer counts as incorporated only in a document whose approval verifies for its current
    // content (feature-questions contract) — a token added to a document after its approval does not count.
    const approved = (kind: "feature-analysis" | "dd" | "feature-plan", d: FeatureDoc | null) => d !== null && verifyFeatureApproval(docs.root, kind, d.abs).status === "approved";
    const planOk = approved("feature-plan", docs.tb);
    const g = questionsGate(docs.root, f, "release", { signOff: true, docs: { fa: approved("feature-analysis", docs.fa) ? docs.fa!.buf : null, dd: approved("dd", docs.dd) ? docs.dd!.buf : null, plan: planOk ? [docs.devPlan?.buf ?? null, docs.tb?.buf ?? null] : [null, null] } });
    for (const r of g.reasons) blockers.push({ code: r.code, feature: f, message: `${questionsPath(f)}: ${r.message}`, ...(r.id ? { id: r.id } : {}) });
    checked.push({ feature: f, ok: g.ok, questions_file: questionsPath(f), file: (g as { file?: string }).file ?? null });
  }
  return {
    ok: true,
    stage: "release",
    status: blockers.length ? "no_go" : "pass",
    features: checked,
    blockers,
    message: blockers.length
      ? `release blocked by ${blockers.length} open-question problem(s) — answer, incorporate or accept each (feature-questions.ts), or a human decides the no-go; this gate never waives one`
      : "no open question blocks the release",
  };
}

function main(): void {
  const args = process.argv.slice(2);
  let root = "";
  const features: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const m = /^--(root|feature)(?:=(.*))?$/.exec(args[i]);
    if (!m) { writeStdout(JSON.stringify({ ok: false, outcome: "UNKNOWN_ARGUMENT", reason: `unexpected "${args[i]}" — usage: feature-release-gate.ts --root <dir> --feature <feature>…` }, null, 2) + "\n"); return; }
    const v = m[2] !== undefined ? m[2] : args[++i] ?? "";
    if (m[1] === "root") root = v; else features.push(v);
  }
  if (!root) { writeStdout(JSON.stringify({ ok: false, outcome: "ROOT_REQUIRED", reason: "usage: feature-release-gate.ts --root <dir> --feature <feature>…" }, null, 2) + "\n"); return; }
  writeStdout(JSON.stringify(releaseQuestionsGate(root, features), null, 2) + "\n");
}

const invokedDirectly = typeof process !== "undefined" && process.argv[1] !== undefined && /feature-release-gate\.ts$/.test(realpathSync(process.argv[1]));
if (invokedDirectly) main();
