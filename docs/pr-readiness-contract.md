# PR Readiness Contract

**Contract:** `ono-pr-readiness` · **Version: 1**
**Owner:** `ono-mobile-dev-plugin` (0.8.0+)
**Helper:** [`scripts/pr-readiness.ts`](../scripts/pr-readiness.ts) — metadata built by [`scripts/pr-metadata.ts`](../scripts/pr-metadata.ts)
**Consumer:** the Platform Guardian's session closer, after its commit and before it pushes and opens the pull request — see [`guardian-integration.md`](guardian-integration.md)

The one read-only question another plugin asks this plugin: **is the Ono work on this branch ready for a pull request, and what should the pull request say?**

## Invocation

```
node --no-warnings "<installPath>/scripts/pr-readiness.ts" check --root <repository> --contract 1 [--base <target branch>] [--work <bug:<key>|feature:<feature>>] [--boundary staged|committed]
```

- `--boundary staged` (0.9.5) asks the **commit** question instead: may the index be committed? It classifies closed bugs' remaining changes in the index (`docs/bug-work-plan-contract.md` § *Closed work at the commit and pull-request boundaries*) and returns `boundary: "staged"`, `ready_for_commit`, `closed_work`, `blockers` and `warnings` (`ready_for_pr` is always `false` in this mode). Without it (`committed`, the default) the result is the pull-request answer below, which also carries `closed_work` and the closed-work blockers.

- `<installPath>` is this plugin's entry in Claude Code's `~/.claude/plugins/installed_plugins.json` (`ono-mobile-dev-plugin@<marketplace>`; `CLAUDE_CONFIG_DIR` relocates `~/.claude`).
- `--contract` is **required**. Without it the result is `status: contract-required`; with a version this plugin does not support, `status: unsupported-contract`. Neither is ever ready.
- `--base` is the pull request's target. Omitted, it is resolved exactly as `scripts/pr-scope.ts` does: `.platform-guardian.json` `centralBranch`, then `origin/HEAD`, then `main` / `master` / `develop`.
- `--work` names the work when more than one is on the branch (`AMBIGUOUS_WORK`). Work is identified from the branch's own changes — its planning documents, review records and task-state stores; the file claims of task-state stores the branch did not change are consulted only when the branch names no work at all.
- `--doc` names the feature's Task Breakdown when several exist (a Preserve or Version copy). Without it, the breakdown the internal review was taken against is used, when it still exists and still matches the review.
- `--data` overrides the plugin's data directory (tests). Without it the helper finds its own data directory through the plugin registry; it never reads the `CLAUDE_PLUGIN_DATA` environment variable, which inside another plugin's hook is that plugin's.
- Node.js 22.18+ or 24+ (`scripts/node-preflight.mjs`), git. No network.

It **always exits 0** and prints **one JSON object**. It writes nothing — not in the repository, not in the data directory — and runs no git command that changes anything. Branch on `ready_for_pr`, `compatible` and `blockers`, never on the exit code.

## Result (version 1)

```json
{
  "contract": "ono-pr-readiness",
  "contract_version": 1,
  "supported_versions": [1],
  "plugin": { "name": "ono-mobile-dev-plugin", "version": "0.8.0" },
  "status": "ok",
  "compatible": true,
  "ready_for_pr": false,
  "managed": true,
  "repo": {
    "root": "/abs/repo", "branch": "feature/login", "head": "<sha>",
    "base": { "branch": "develop", "ref": "refs/remotes/origin/develop", "source": "guardian-config" },
    "merge_base": "<sha>",
    "remote": { "host": "bitbucket.org", "owner": "onoapps", "repo": "yes-tv", "kind": "bitbucket" }
  },
  "work": { "type": "feature", "id": "feature:login" },
  "scope": { "code_files": 3, "committed": ["src/…"], "reviewed_files": 3, "committed_matches_reviewed": true, "not_reviewed": [], "uncommitted_reviewed": [] },
  "review": { "status": "fresh", "record_path": "docs/reviews/login/review.md", "counts": { "blocking": 0, "major": 1, "minor": 2, "nit": 0 }, "ui_conformance": "verified", "reasons": [] },
  "pre_pr": { "status": "fresh", "pdf_path": "/…/plugins/data/…/regression-checklist.pdf", "pdf_available": true, "counts": { "must": 3, "should": 2, "watch": 1, "critical": 2 }, "reasons": [] },
  "documents": {
    "required": [ { "kind": "feature-analysis", "label": "Feature Analysis", "path": "docs/login/login-feature-analysis.md", "status": "in-pr" } ],
    "missing": [],
    "not_committed": ["docs/reviews/login/review.md"]
  },
  "references": [ "… see Pull request metadata …" ],
  "blockers": [ { "code": "REQUIRED_DOCS_NOT_COMMITTED", "message": "…", "paths": ["docs/reviews/login/review.md"] } ],
  "warnings": [ { "code": "MAJOR_FINDINGS", "message": "…" } ],
  "pr_metadata": { "schema": 1, "…": "…", "description_markdown": "## …" },
  "next_command": null
}
```

| Field | Meaning |
|---|---|
| `status` | `ok` · `contract-required` · `unsupported-contract` · `error` |
| `compatible` | `false` for `contract-required` and `unsupported-contract` — the caller and this plugin do not speak the same contract; update the plugin that is out of date |
| `ready_for_pr` | `true` only when `blockers` is empty |
| `managed` | `true` — Ono work was identified; `false` — none was (`NO_ONO_WORK`); `null` — not evaluated |
| `documents.required[].status` | `in-pr` (committed on this branch) · `in-base` (already on the target, unchanged) · `uncommitted` · `missing` · `ignored` (git-ignored, so a commit can never include it) |
| `next_command` | the first blocker's command, `{ skill, args, display }` (docs/command-handoff.md) — the developer runs it; the Guardian never runs it on their behalf |

## Required documents

| Work | Required in the pull request |
|---|---|
| Feature | the Feature Analysis, Detailed Design, Task Breakdown and Dev Plan (wherever the repository keeps them — resolved from their link fields), the internal review record `docs/reviews/<feature>/review.md`, and, once it exists, the QA handoff (`qa_handoff_link`, by default `docs/qa/<feature>-qa-handoff.md`; 0.9.7 R1-F5) and the discoveries record `docs/reviews/<feature>/discoveries.json` (0.9.9; needs Guardian 0.9.6 to be committed) |
| Bug | the Bug Report snapshot `docs/bugs/<key>/bug-report.json`, the Bug Fix Plan `docs/bugs/<key>/bug-work-plan.md`, the internal review record `docs/bugs/<key>/review-c<cycle>.md`, and, once it exists, the QA handoff `docs/qa/bug-<key>-qa-handoff.md` (0.9.7 R1-F5) and the discoveries record `docs/bugs/<key>/discoveries.json` (0.9.9; needs Guardian 0.9.6 to be committed) |

Acceptance criteria live in the Task Breakdown (feature) and the Bug Fix Plan (bug), and are listed in the pull request description. External references — Figma, a hosted specification, a tracker — are **references**, never copied into the repository. Not required, and not judged, by this contract: the task-state store (`docs/tasks/**`, committed under the existing task-state contract), cycle approvals, and atomic-write `*.tmp` files. Pre-PR output is never in the repository: it lives in the plugin's data directory.

**A legacy bug** — its Bug Work Plan already on the target at the merge base (planned before this branch) and no evidence snapshot — does not require `bug-report.json`; the warning `LEGACY_BUG_NO_SNAPSHOT` says so. A bug planned on the branch, or a new fix cycle (which writes the snapshot with its plan), keeps the requirement.

## Blockers and warnings

| Code | Blocks | When |
|---|---|---|
| `REVIEW_MISSING` · `REVIEW_STALE` | yes | no internal review, or it no longer describes the code, specification, design or task state |
| `BLOCKING_FINDINGS` | yes | the fresh internal review has an unresolved Blocking finding |
| `PRE_PR_MISSING` · `PRE_PR_STALE` · `PRE_PR_INVALID` · `PRE_PR_PDF_MISSING` | yes | no valid, current Pre-PR. Since 0.9.7 (R1-F4) the PDF is optional: `PRE_PR_PDF_MISSING` is no longer produced, and the code stays reserved so existing consumers (Guardian) keep parsing |
| `REQUIRED_DOCS_MISSING` | yes | a required document does not exist or is git-ignored |
| `REQUIRED_DOCS_NOT_COMMITTED` | yes | a required document exists but HEAD does not carry its current content |
| `SCOPE_NOT_REVIEWED` | yes | committed code differs from the code that was reviewed and Pre-PR'd |
| `PLAN_NOT_APPROVED` · `FEATURE_DOCS_UNRESOLVED` | yes | a planning document is not approved, or the documents cannot be resolved |
| `QUESTIONS_BLOCKING` | yes | feature work (0.9.6, DEV-41 with DEV-16 B4b): the questions gate at `qa-handoff` with sign-off strictness refuses — an open, stale or unincorporated question needed by the QA handoff, or an unmanaged or unfiled questions file. Its `reasons` name each code and question. Open questions needed only before `release` are the warning `QUESTIONS_BEFORE_RELEASE` here. `/prepare-mobile-release` enforces them with `feature-release-gate.ts` |
| `AMBIGUOUS_WORK` | yes | more than one Ono work item is on the branch — query again with `--work`. A closed bug (0.9.5) is never a candidate |
| `CLOSED_WORK_IN_PR` | yes | a closed bug's changes remain committed that no approved work accounts for (`KNOWN_REMAINING`), or whose ownership is ambiguous (`AMBIGUOUS`, `attestable: true`) — revert, transfer or attest; nothing is reverted for you |
| `CLOSED_WORK_STAGED` | yes (`--boundary staged`) | the same, in the index — the commit would carry them |
| `CLOSED_WORK_OWNERSHIP_UNKNOWN` | yes | a closed bug's ownership records cannot be read, or its files cannot be inspected through git — never treated as an empty, safe claim set |
| `CLOSED_WORK_RECORD_NOT_COMMITTED` | yes | a closed bug's lifecycle record is not committed while its plan is |
| `BUG_DISPOSITION_INVALID` · `BUG_DISPOSITION_MISSING` | yes | a bug's lifecycle record does not verify, or it existed and is gone |
| `CLOSED_WORK_UNCOMMITTED` | no | a closed bug's possible changes are only in the working tree — not in this commit or pull request; do not stage them unless approved work accounts for them |
| `CLOSED_WORK_HISTORY` | no (information) | a closed bug's documents are on the branch and none of its changes remain |
| `CONTRACT_VERSION_REQUIRED` · `CONTRACT_UNSUPPORTED` | yes | see Invocation |
| `NO_ONO_WORK` | **no** (warning) | no Ono work tracks the branch's changes — the pull request is not blocked; new development should use the Ono workflow |
| `REVIEWED_CODE_NOT_COMMITTED` | no | reviewed changes left out of the commit will not be in the pull request |
| `LEGACY_BUG_NO_SNAPSHOT` | no | a bug planned before the evidence snapshot existed — `bug-report.json` is not required |
| `MAJOR_FINDINGS` · `UI_NOT_VERIFIED` | no | reported in the pull request description |
| `DOC_MISSING` · `DOC_NOT_COMMITTED` · `DESIGN_REFERENCE_MISSING` · `DESIGN_INACCESSIBLE` · `DESIGN_NOT_VERIFIED` · `DESIGN_EVIDENCE_MISMATCH` · `DESIGN_CHANGED` · `FIGMA_NODE_MISSING` · `FIGMA_LINK_UNRECOGNISED` | no | metadata warnings (below) |

## Pull request metadata (`pr_metadata`, schema 1)

| Field | Meaning |
|---|---|
| `work`, `title_suggestion` | the work's identity and a title from its own documents |
| `references[]` | `{ kind: spec \| ui \| review, type, label, from, status, url, path?, figma?, access?, note? }` |
| `references[].status` | `linked` · `not-committed` · `missing` · `not-applicable` · `identifier-only` |
| `references[].access` | external references: `accessed` — the internal review proved the read with ENG-003 evidence of this exact Figma file and node (`review.design_verification: verified`) · `inaccessible` (the read failed) · `not-verified` (no evidence, evidence of another node or file, or a design that drifted from the analysis) |
| `acceptance_criteria[]` | `{ task, criterion }` for the tasks in the pull request |
| `review_summary`, `pre_pr_summary` | counts, UI conformance, Major findings |
| `warnings[]` | missing or inaccessible references |
| `description_markdown` | the pull request description, ready to use as the body |

Rules: a repository document is linked at the commit that carries it — `https://bitbucket.org/<ws>/<repo>/src/<sha>/<path>` (GitHub: `https://github.com/<owner>/<repo>/blob/<sha>/<path>`) — only when HEAD carries exactly the working tree's content; the link resolves once the commit is pushed. Figma keeps its original URL and node id. A bare identifier (a tracker key) is shown as text; no URL is ever built from it. No local filesystem path and no Pre-PR output appear in the description. Its `### Ono references (v1)` heading is the stable anchor `/review-pr` reads back.

## Pre-PR dependencies (`pre-pr.ts deps` and the gate) — 0.9.5, DEV-24

The Pre-PR PDF is built by the vendored `md_to_pdf_open.py` on **Python 3.7 or later** (the
technical minimum — it calls `subprocess.run(capture_output=…)`; install a current release, not
3.7) printing through a **Chromium-family browser**. Both are mandatory for `/pre-pr` and for
nothing else. One inspection, `inspectDependencies` in `scripts/pre-pr.ts`, serves both uses:

- **Early, never blocking:** `node --no-warnings scripts/pre-pr.ts deps` — no work id, no
  repository, no plan. `/analyze-bug`, `/analyze-feature` and `/implement-task` run it once per
  invocation, right after the Node.js preflight, and continue whatever it says.
- **Mandatory:** the `/pre-pr` gate runs the same inspection again (never a cached result) after
  its readiness checks — a readiness stop always comes first — and stops with
  `PRE_PR_DEPENDENCY_MISSING` (unchanged; now with `notices` and `recheck`, and `pdf_missing: true`
  when only a lost PDF needed rebuilding).

`deps` always exits 0 and prints one object with `blocking: false`:

| `outcome` | Meaning |
|---|---|
| `PRE_PR_DEPENDENCIES_DISCOVERED` | a compatible Python answered `--version`, and a browser **file** was found. Discovery readiness only: the browser is not launched and no PDF is built |
| `PRE_PR_DEPENDENCIES_MISSING` | at least one is not available; `notices[]` gives `{ dependency, status, found, why, fix }` per dependency |
| `PRE_PR_DEPENDENCY_INSPECTION_FAILED` | the inspection itself failed — nothing is known; never read as discovered |
| `USAGE` | a malformed invocation — not a dependency result |

**Python** (`python.status`): `available` · `missing` · `unusable` (the Microsoft Store alias,
identified by its own message — `store-alias` — or, on Windows, only suspected from exit 9009;
a non-zero exit; malformed `--version` output; no execute permission) · `version-unsupported`
(Python 2, or 3.6 and older) · `timeout` · `discovery-failed` (a start-up error that is none of
these). Candidates, in order: `python3`, `python` (POSIX); `python`, `py -3`, `python3` (Windows).
Each runs `<command> <prefix…> --version` directly — never through a shell, so a Bash alias does
not count — bounded by 3 s (`PYTHON_PROBE_TIMEOUT_MS`): at most 6 s on POSIX and 9 s on Windows,
and normally one process. The bound holds when a launcher's own child keeps the output pipes open (Node closes them when the timeout fires; `pre-pr-dependencies.test.ts` PY-10b–e pin it on every runner). A launcher that hangs is `timeout`. A launcher that exits on its own while its child holds the pipes is classified by the platform's process model: on Linux and macOS the probe waits for the pipes, so the bound fires and the candidate is `timeout`; on Windows the probe returns when the launcher exits and classifies the launcher's own run. A candidate is `available` only when it exited 0 with a valid supported version — never after a timeout, a failed exit or invalid version output. Only the candidate itself is killed; a child it started may outlive the probe and exits on its own. The first compatible candidate wins; a failed one never stops the search.
`python.attempts[]` records each candidate's result.

**The interpreter** is `{ command, args, version }` — `py -3` is `{ command: "py", args: ["-3"] }` —
plus `command_line`, its POSIX-quoted form for the Bash tool. The gate's `python` field had been a
bare command string before 0.9.5; it is now this object (its only reader, `/pre-pr`, was updated).
`findPython()` keeps its old shape (a bare command or null).

**Browser** (`browser.status`): `candidate-found` (with `path`, `source`: `PRE_PR_BROWSER`,
`known-path` or `PATH`, and `launch_verified: false` always) · `missing` · `discovery-failed` (the
script's candidate list could not be read). The list is read from `md_to_pdf_open.py` itself, so
both look in the same places in the same order; on POSIX a PATH entry must also be executable, as
Python's `shutil.which` requires. Known limits, unchanged by DEV-24: a per-user Chrome install
(`%LOCALAPPDATA%`), Brave on Windows and browsers outside the script's list are not found — set
`PRE_PR_BROWSER`; on Windows the PATH names have no `.exe`, so the Node side does not find them
there although the script might (it can only report *missing* too often, never *found* wrongly).

**The PDF commands.** `PRE_PR_READY` carries the resolved `python`; `/pre-pr` runs the PDF script
with `python.command_line`. Since 0.9.7 (R1-F4) the PDF is optional. Without Python or a browser, `PRE_PR_READY` carries `pdf: "unavailable"` and `pdf_notices`, and the checklist is recorded without `--pdf`. A lost PDF leaves the Pre-PR `fresh` (`pdf_available: false`): nothing is regenerated or rerun.

Nothing is installed, downloaded or reconfigured: no PATH, alias or system change, ever.

## Compatibility

- **Additive changes** (new fields, new warning codes) keep version 1. A consumer ignores fields it does not know.
- **A breaking change** (a field removed or its meaning changed, a new blocking rule a v1 consumer would misread) is version 2, and this plugin then answers both `--contract 1` and `--contract 2` for at least one release.
- **Commit readiness requires `boundary: "staged"`.** A response without `boundary: "staged"` is a pull-request answer and must never be interpreted as a commit-readiness answer. That covers a pre-0.9.5 plugin (0.9.4 and older silently ignore `--boundary staged` and answer the pull-request question, with no `boundary` field), this plugin's own default pull-request answer (which carries no `boundary` field either), a `--boundary` value other than `staged` (answered as the pull-request question), and every `contract-required`, `unsupported-contract` or `error` result. Consumers must require `boundary: "staged"`, `ready_for_commit: true` and no blockers before treating a response as commit readiness; `ready_for_pr` never answers the commit question.
- **The plugin does not have the script** (older than 0.8.0) — the consumer finds no `scripts/pr-readiness.ts` under the installPath: it must not assume readiness; it tells the developer to update `ono-mobile-dev-plugin`.
