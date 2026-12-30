# Platform Guardian integration — what changes with ono-mobile-dev-plugin 0.8.0

**For:** the Platform Guardian maintainer · **From:** ono-mobile-dev-plugin 0.8.0 · **Guardian baseline:** 0.6.0 (`routes.json` `verifiedAgainst` 0.7.7)

0.8.0 moves the Pre-PR regression check into this plugin, makes the internal code review mandatory for feature work as well as bug work, requires the planning and review documents to be part of the pull request, and adds a read-only contract the Guardian queries before it opens a pull request. **Nothing in the Guardian was changed by this release.** The changes below are the Guardian's to make, ideally in a release shipped together with 0.8.0.

## Responsibilities (agreed)

| Platform Guardian | ono-mobile-dev-plugin |
|---|---|
| Task routing | Bug Flow and Feature Flow |
| Discovering pending PR review requests, and presenting them | Developer testing, internal code review (`/review-code`) |
| Branch protection; commit and push authorization | Pre-PR (`/pre-pr`) — the only Pre-PR for repositories that use this plugin |
| Pull request creation | Developer-owned QA handoff preparation (`/create-dev-qa-notes`) |
| Enforcing PR readiness — by reading this plugin's readiness contract | Independent PR code review (`/review-pr`) |
| — | PR readiness evidence (`scripts/pr-readiness.ts`) |

The Guardian performs no code review and generates no Pre-PR. This plugin discovers no review requests. Neither duplicates the other's implementation.

The resulting workflow:

```
Development (/implement-task) → Developer testing → Internal code review (/review-code --bug | --feature)
→ Pre-PR (/pre-pr, this plugin) → [bug: QA handoff, /create-dev-qa-notes]
→ Commit · readiness check · push · PR (Guardian) → Independent PR review (/review-pr) → Human approval
```

## 1. Remove the Guardian's own Pre-PR implementation

- **Session closer step 4b** — remove the `platform-guardian:pre-pr` run. Pre-PR now happens before the session closer, in `/pre-pr`, and the closer only reads its result (step 3).
- **`skills/pre-pr/`** — remove the Guardian's copy. The original skill now ships, unchanged, as this plugin's internal `regression-checklist` skill.
- **`prompt-submit.sh` `routed()`** — drop `platform-guardian:pre-pr` from the routed set.
- **No fallback Pre-PR.** Do not keep the Guardian's skill as a fallback for repositories without this plugin: a second implementation would compete with this one. A repository that does not use this plugin (no Ono work, or the plugin not installed) **is not blocked** for missing Pre-PR evidence — the PR proceeds as it does today (§3, `managed: false`).

## 2. Route Pre-PR to this plugin

In the work router and `routing/routes.json`, the Pre-PR intent ("pre-PR", "before I open a PR", "what could I have broken", "regression checklist", "ready for PR") routes to:

```
/ono-mobile-dev-plugin:pre-pr bug:<bug_key>
/ono-mobile-dev-plugin:pre-pr feature:<feature>
```

It refuses until development, developer testing and a fresh internal review with no Blocking finding are done, and says which command comes first — the router does not need to check that. The command is model-invocable, so the closer may start it for the developer.

**Comparison scope — `--base`, not a commit list.** `/pre-pr` (and the readiness check) take `--base <target branch>`: the branch the pull request will target — for the Guardian, its central branch. The scope is then exactly what that pull request will contain: the commits from the merge base of `<target>` and `HEAD` up to `HEAD`, plus the staged, unstaged and untracked changes on top (the gate reports them as `scope.commits` and `scope.uncommitted`). Omitted, the base is resolved as `.platform-guardian.json` `centralBranch` → `origin/HEAD` → `main`/`master`/`develop`. There is no `[commits]` argument: the target branch already determines the commits, and a hand-picked list could disagree with the pull request.

**Result line.** `/pre-pr` ends with one machine-readable line, derived from its recorded result:

```
PRE_PR {"contract":1,"work":"feature:login","head":"<sha>","must":3,"should":2,"watch":1,"topRisk":"…","pdf":"/…/regression-checklist.pdf"}
```

Use it for display at close. **For any decision, use the readiness contract (§3)** — its `pre_pr` block (`status`, `counts`, `pdf_path`) is the authoritative answer and says whether the Pre-PR is still fresh for the current code. The line is not stored anywhere: nothing about the Pre-PR is written into the bug work plan, the task state or the repository.

## 3. Query the PR-readiness contract before push and PR

After the commit (closer step 4) and before the push (step 5):

```
node --no-warnings "<installPath>/scripts/pr-readiness.ts" check --root "<repository root>" --contract 1 --base "<central branch>"
```

- `<installPath>`: the `installPath` of `ono-mobile-dev-plugin@<marketplace>` in `~/.claude/plugins/installed_plugins.json` (`$CLAUDE_CONFIG_DIR/plugins/…` when set).
- `--base`: the branch the pull request targets — the Guardian's central branch. Omitted, the helper resolves `.platform-guardian.json` `centralBranch`, then `origin/HEAD`, then `main`/`master`/`develop`.
- Do **not** pass the Guardian's own `CLAUDE_PLUGIN_DATA`; the helper locates its own data directory.
- Requires Node.js 22.18+ or 24+ and git; no network; read-only; always exits 0 with one JSON object.

The full schema is [`pr-readiness-contract.md`](pr-readiness-contract.md). Branch on it:

| Result | Guardian does |
|---|---|
| `compatible: false` (`CONTRACT_UNSUPPORTED`, `CONTRACT_VERSION_REQUIRED`) | Do not push or open the PR as "ready". Tell the developer which plugin is out of date (`supported_versions` vs the version you asked for). |
| `managed: true`, `ready_for_pr: true` | Push and open the pull request with `pr_metadata.description_markdown` as its body (step 5). Show `warnings` (Major findings, UI not verified, reviewed code left uncommitted). |
| `managed: true`, `ready_for_pr: false` | Do not open the pull request. Show each `blockers[].message`; offer `next_command.display` (`{ skill, args, display }`) for the developer to run. |
| `managed: false` (`NO_ONO_WORK` warning) | Not blocked: proceed as today and show the warning — new development should go through the Ono workflow. Missing Pre-PR evidence never blocks unmanaged work. |
| `AMBIGUOUS_WORK` | Ask which work the PR is for (`candidates`) and query again with `--work <id>`. |
| `status: error` | Show `blockers[0].message`; do not claim readiness. |
| no `scripts/pr-readiness.ts` under the installPath | This plugin is older than 0.8.0: tell the developer to update it; do not assume readiness, and do not run a Pre-PR of your own. |
| this plugin not installed in the session at all | Not a managed repository: proceed as today — no Pre-PR is required and none is run. |

**Managed work keeps its gate.** When the result is `managed: true`, a missing, stale or invalid Pre-PR (`PRE_PR_MISSING`, `PRE_PR_STALE`, `PRE_PR_INVALID`, `PRE_PR_PDF_MISSING`) blocks the pull request — offer `next_command` (`/pre-pr …`); never substitute a Pre-PR of your own.

## 4. Commit the required documents with the code

Planning and review documents are now part of the pull request. When the Guardian commits Ono work, its commit hygiene must **include** these paths (they are listed per work in `documents.required` of the readiness result, and `documents.not_committed` lists the ones a commit left out):

| Work | Paths to commit |
|---|---|
| Feature | the Feature Analysis, Detailed Design, Task Breakdown and Dev Plan — generated Markdown files wherever the repository keeps them (e.g. `docs/<feature>/…`, `docs/<feature>-DD.md`), identified by `documents.required[].path`; and `docs/reviews/<feature>/review.md` |
| Bug | `docs/bugs/<bug_key>/bug-report.json`, `docs/bugs/<bug_key>/bug-work-plan.md`, `docs/bugs/<bug_key>/review-c<cycle>.md` |
| Optional, when present | `docs/qa/<feature>-qa-handoff.md`, `docs/qa/bug-<bug_key>-qa-handoff.md` |

**What each rule rests on — keep the three apart:**

- **Existing Dev Plugin contracts (0.7.7, unchanged):** the Bug Flow commits its artifacts under `docs/bugs/<bug_key>/` and the task state under `docs/tasks/` (`docs/bug-work-plan-contract.md` § *Bug evidence snapshot*, "committed"; `docs/task-state-contract.md`, "committed to Git"). No existing contract says whether `docs/tasks/bugs/<key>.cycle-approval.json` is committed; it is recomputed from the plan on every check, and the readiness contract neither requires nor rejects it.
- **New in 0.8.0 (this plugin):** the documents in the table above are **required** in the pull request — readiness blocks a managed workflow without them (`REQUIRED_DOCS_MISSING`, `REQUIRED_DOCS_NOT_COMMITTED`). Pre-PR output is never in the repository at all: it lives in the plugin's data directory.
- **Proposed for the Guardian:** keep excluding atomic-write temp files (`*.tmp` — `.<key>.task-state.tmp`, `.<key>.cycle-approval.tmp`, `*.bug-review.tmp`, `*.feature-review.tmp`, `*.qa-handoff.tmp`, `*.pre-pr.tmp`), which exist only for the instant of a write; whether to commit the task-state stores and cycle approvals stays the Guardian's current policy — 0.8.0 does not depend on it.

In `routing/committed-artifacts.json`, move the plugin's planning and review documents from "kept out" to "committed". A readiness result with `REQUIRED_DOCS_NOT_COMMITTED` after the Guardian's commit means the hygiene rules still exclude one of them.

## 5. Use the generated PR description

- `gh pr create --base <target> --body-file <file holding pr_metadata.description_markdown> --title <pr_metadata.title_suggestion>` instead of `--fill`.
- Bitbucket (no `gh`): keep giving the compare link, and print `description_markdown` for the developer to paste. Creating Bitbucket pull requests through the API is a separate Guardian decision — it needs a write-scoped token, which `/review-pr` deliberately never uses.
- Until the Guardian does this, `/pre-pr` prints the same description (`pr-readiness.ts describe`) for manual use.

## 6. Specification and Figma references in the description

Already in `description_markdown`, under the stable heading `### Ono references (v1)`: the source specification, the Feature Analysis, Detailed Design, Task Breakdown and Dev Plan (or Bug Report and Fix Plan), the internal review record, the acceptance criteria of the tasks in the PR, and the Figma URL with its node id. Repository documents are linked at the commit (`https://bitbucket.org/<ws>/<repo>/src/<sha>/<path>`), so they resolve once the Guardian has pushed. Figma is never copied into the repository. Nothing is invented: a missing or unreadable reference appears in `pr_metadata.warnings` and as a ⚠️ line. Do not rewrite the section — `/review-pr` reads it back.

## 7. Feature and bug routing

`routing/routes.json`:

- **Feature pipeline:** `/analyze-feature` → (human approves) → `/dev-design-start` → (human approves) → `/dev-feature-start` → (human approves) → `/implement-task <feature> T<n>` … → **`/review-code --feature <feature>`** → **`/pre-pr feature:<feature>`** → ready for PR (session closer).
- **Bug pipeline:** … → `/verify-fix-cycle bug:<key>` → `/review-code --bug <key>` → **`/pre-pr bug:<key>`** → `/create-dev-qa-notes bug:<key>` → ready for PR.
- **Resume:** `node --no-warnings "<installPath>/scripts/feature-flow.ts" status --root <repo> --feature <feature>` returns the feature's `stage`, the human approval it waits on (`waiting_on[].where` = `<path>:<line>`), and `next_command`. It replaces inferring the feature stage from document frontmatter, and it knows whether the review was done ("no file records it" no longer applies: `docs/reviews/<feature>/review.md` does).
- `humanOnly.approvalEdits` is unchanged: the plugin still never sets a planning document's `status`.
- Bump `verifiedAgainst` to 0.8.0; the daily drift check (`check-routes.sh --strict`) flags 0.8.0 until then.

## 8. Independent PR review — invoke `/review-pr` for the selected pull request

Guardian 0.6.0 finds the pull requests waiting for the developer's review (`scripts/review-requests.sh`) and presents them. When the developer selects one, invoke, **with the selected URL unchanged**:

```
/ono-mobile-dev-plugin:review-pr <exact PR URL>
```

```
/ono-mobile-dev-plugin:review-pr https://github.com/owner/repo/pull/12
/ono-mobile-dev-plugin:review-pr https://bitbucket.org/workspace/repo/pull-requests/12
```

| The Guardian | |
|---|---|
| **does** | pass the URL exactly as `gh` (or Bitbucket) returned it — no rewriting, no PR number alone; check that the installed plugin has `commands/review-pr.md` under its `installPath` (0.8.0+), and otherwise tell the developer to update `ono-mobile-dev-plugin` (`/plugin` → **Installed** → update, or marketplace auto-update) instead of offering the review |
| **does not** | check out the PR branch (`gh pr checkout`), require a clean working tree, switch back afterwards, pass or prompt for any credential, run `/review-code` on the PR, or review the PR itself |

What `/review-pr` does with it: it detects the provider from the URL, reads the pull request's metadata, diff and files **from the provider, without checkout** — it works the same when the developer has uncommitted changes, is on another branch, or is in another repository — and pins the whole review to the head and base commits it captured at the start (if the author pushes meanwhile, the report says which commit it covers and suggests a rerun). It reads the specification and Figma frames the pull request references, reports only verified, high-signal findings (or "No actionable findings."), and never comments, approves, requests changes, merges or writes. The decision stays the developer's.

**Authentication** — nothing for the Guardian to pass:
- GitHub: the developer's existing GitHub CLI login (`gh auth login`) — the one the Guardian already uses to find the requests.
- Bitbucket Cloud: `BITBUCKET_API_TOKEN` (an Atlassian API token with `read:pullrequest:bitbucket` and `read:repository:bitbucket`; `BITBUCKET_EMAIL` optional, for Basic authentication) in the environment.

When it is missing, `/review-pr` says exactly what to do; it never asks for a token in the chat. The Guardian's protections do not need to change: the command never writes, commits, pushes, comments, approves, declines or merges.

**Not `/review-code`.** `/review-code` is the developer's internal review of their own changes in the current checkout. Given a pull request URL, it now stops and offers `/review-pr <URL>` (it never treats the URL as a diff baseline). There is no `--pr` option, and none is planned.

## 9. Incompatible versions

| Guardian | Dev plugin | Behaviour |
|---|---|---|
| current (runs Pre-PR) | 0.8.0 | Works; the developer may see two Pre-PR offers — `/pre-pr` tells them to answer **skip** in the closer's. |
| 0.6.0 (`/review-code <PR url>` after `gh pr checkout`) | 0.8.0 | `/review-code` stops on the URL and offers `/review-pr`. Switch to §8 — no checkout. |
| updated (queries the contract) | < 0.8.0 | No `scripts/pr-readiness.ts`: tell the developer to update the plugin. Never assume ready, never run the old Pre-PR as a fallback. |
| updated | 0.8.0 | `--contract 1`. |
| asks `--contract 2` (future) | 0.8.0 | `compatible: false`, `CONTRACT_UNSUPPORTED`, `supported_versions: [1]` — update the plugin. |

The contract version changes only on a breaking change, and the plugin then answers the previous version too for at least one release (`pr-readiness-contract.md` § Compatibility).

## 10. No duplicate Pre-PR

- The vendored skill is internal (`user-invocable: false`) and its description carries none of the Pre-PR trigger phrases, so it never races the Guardian's `platform-guardian:pre-pr` skill on a phrase.
- `/pre-pr` ends by telling the developer to answer "skip" if the closer offers its own pre-PR check.
- The updated closer reads `pre_pr.status` from the readiness result instead of running one; the session log's "pre-PR" line comes from `pre_pr.counts` (`must` / `should`) or "not run".
- Ship the Guardian change in the same release window as 0.8.0.

## 11. Bug lifecycle — 0.9.5 integration contract (DEV-21 / DEV-22)

**Status: confirmed by the Guardian owner for Guardian 0.9.0**, tested against this plugin at `0006862` (the Guardian's `docs/dev-095-integration.md`; combined suite `tests/dev-plugin-integration.sh`). The combined validation on the final 0.9.5 candidate and the Windows session remain release steps.
The Dev Plugin's guarantees below are deterministic and hold without the Guardian; the Guardian's
part is listed separately and is a **release** requirement, not an implementation one.

**A. Human authorization.**
- Read-only, never needing a decision: `bug-transition.ts preview …`, `analyze-bug.ts start`, `work-approval.ts verify`, `pr-readiness.ts check`, `lifecycle-lock.ts status`.
- State-changing, needing an explicit human decision to the plugin's own question: `bug-transition.ts apply <replan|close|supersede|reactivate|transfer|attest|restore-approved|accept-unverified-history> bug:<key> --root <dir> … --expect <token> --by <name> --reason <text>` (the lifecycle transitions live in `scripts/bug-transition.ts`, not in `analyze-bug.ts`); `work-approval.ts approve <path> --by <name> --fingerprint <approval_fingerprint>`; `edit-approval.ts approve bug:<key> --by <name> [--task <id>]` (with `--task`: a same-cycle correction of one completed task — never a cycle-wide authorisation) and `expand`; `qa-handoff-gate.ts approve`; `lifecycle-lock.ts recover bug:<key> --expect <sha256>`.
- Plugin guarantee: the token / fingerprint binds the decision to the exact state shown; any change is `STATE_CHANGED` / `FINGERPRINT_MISMATCH`. `--by` is a plain identity only. **The plugin cannot prove that a human, rather than a tool, answered.**
- Guardian, please confirm: can you tie a state-changing helper call to the user turn that chose that specific option (and record it)? Generic continuation ("Continue", a bare "yes", silence) must never authorise these calls, and the identity and reason must come from the human's answer.

**B. Helper permissions.**
- Allow the subcommands above with their arguments; `--fingerprint` is now **mandatory** for plan approval — an older invocation without it fails with `FINGERPRINT_REQUIRED` (no bypass), so the Guardian's own approval call, if any, must pass it.
- Protect from direct writes (helpers only): `docs/bugs/*/bug-disposition.json`, `docs/bugs/*/approvals/**`, `docs/bugs/*/unapproved/**`, the plan's `status` / `approved_*` / `lifecycle_record` fields and its `**Replan decided by:**` / `**History integrity:**` lines.
- Always allow the stop and recovery operations: `task-state.ts write --state failed|blocked`, `task-state.ts abandon`, `edit-approval.ts revoke`.

**C. Outcomes** (names final for 0.9.5):

| Kind | Outcomes | Expected handling |
|---|---|---|
| Blocking | `BUG_CLOSED`, `SUPERSEDED_TERMINAL`, `BUG_DISPOSITION_INVALID` (a broken, replaced or rolled-back record), `BUG_DISPOSITION_MISSING` (a record that existed and is gone), `BUG_PLAN_INVALID`, `CLOSED_WORK_STAGED`, `CLOSED_WORK_IN_PR`, `CLOSED_WORK_RECORD_NOT_COMMITTED`, `LOCK_UNAVAILABLE` (no git common directory — the Bug Flow needs a git repository), `CORRECTION_TASK_ONLY` | stop; never continue the work; for the record outcomes, restore it from git |
| Needs a human decision | `BUG_REPLAN_REQUIRED`, `APPROVED_CONTENT_CHANGED`, `CLOSED_WORK_OWNERSHIP_UNKNOWN` / attestable `CLOSED_WORK_IN_PR`, a pending reactivation | show the plugin's preview and ask its question |
| Recoverable, no decision | `REPLAN_ACTIVE_RUN` (abandon or finish the run), `CYCLE_APPROVAL_REQUIRED` (the cycle's code-edit question) | follow the route |
| Never retried automatically | `STATE_CHANGED`, `FINGERPRINT_MISMATCH`, `FINGERPRINT_REQUIRED`, `LOCK_BUSY`, `LOCK_LOST`, `RECOVERY_BUSY`, `LOCK_OWNER_NOT_PROVEN_GONE`, `RESTORE_CONFLICT` | report; re-preview or recover explicitly |
| Information | `CLOSED_WORK_UNCOMMITTED`, `CLOSED_WORK_HISTORY`, `ALREADY_APPLIED` | show |

**D. Session recovery.** Derive the bug's state from `analyze-bug.ts start` and `pr-readiness.ts check`, never from conversation memory. Closed and superseded bugs are never offered as continuation candidates. A reactivation and a pending replan need their explicit decision.

**E. Commit and pull-request enforcement.**
- Plugin: `pr-readiness.ts check --contract 1 --boundary staged` answers the commit question (`ready_for_commit`, `CLOSED_WORK_STAGED`); the default answers the pull-request question (`CLOSED_WORK_IN_PR` …). Neither stages, unstages, reverts or deletes anything.
- Guardian: query `--boundary staged` **before** committing and refuse on its blockers; keep querying the default before push and pull request. Treat an answer as commit readiness only with `boundary: "staged"`, `ready_for_commit: true` and no blockers: a plugin older than 0.9.5 ignores `--boundary staged` and answers the pull-request question with no `boundary` field, which is never a commit answer (`pr-readiness-contract.md` § Compatibility). Commit hygiene must include `bug-disposition.json`, `approvals/**` and `unapproved/**` with the bug's documents (`documents.required` lists them), and ignore `.git/ono-locks/` (inside the git directory, never a repository file).
- **Limit:** the plugin cannot see a developer's own `git commit`; the commit boundary is enforced only where the Guardian (or the developer) asks it. The pull-request boundary is deterministic.

**F. Version compatibility.** To confirm for Guardian 0.8.5: (1) how it treats unknown outcomes and fields — it must stop, not continue; (2) whether its allowance blocks the new helpers or arguments; (3) whether it can run a pre-commit readiness query; (4) A. Dev Plugin work proceeds independently; routing, allowances, commit blocking and combined validation need both plugins and are release blockers. A coordinated Guardian release is likely.

**G. Validation checkpoint evidence (DEV-23; Feature Flow and Bug Flow).**
- A validation checkpoint's optional `evidence` is the path of an existing regular file inside the repository, reached through no link, readable, and in a git run not a change resume would report as out of scope. It is never a description. Anything else is refused **at the checkpoint**, and nothing is written.
- The outcome codes are unchanged (`invalid-checkpoint`; `complete-with-stale-validation` later). New additive fields:
  - `field` (`evidence` | `summary`) and `problem` (`EVIDENCE_*`) on the refusal;
  - `warnings` on a written `complete`;
  - `validations.warnings` in a resume verdict.
- Recovery is the agent's immediate retry of the same checkpoint, without `evidence` or with a log the command already wrote. Nothing attaches evidence to an earlier checkpoint. A changed or deleted log means rerunning the validation.
- New optional `summary` (a string, one line, at most 500 characters). It is descriptive text only: never evidence, freshness or proof, and it never changes a result.
- Legacy `{ path, hash: null }` evidence (written before 0.9.5) is credited as no evidence, with a warning, and the record is never rewritten.
- Guardian, please confirm:
  1. whether you validate checkpoint payload schemas (if so, allow `summary`);
  2. that unknown additive result fields are passed through, not stripped;
  3. that a refused checkpoint is never "repaired" on the developer's behalf by stripping fields.

  Guardian's source was not available for this review, so these are open questions.

**H. Pre-PR dependencies (DEV-24; Feature Flow and Bug Flow).**
- `node --no-warnings scripts/pre-pr.ts deps` is a read-only, bounded inspection (Python 3.7+ by running `--version`; a browser **file**, never launched). It needs no work and always exits 0 with `blocking: false`: `PRE_PR_DEPENDENCIES_DISCOVERED` (discovery readiness, not a built PDF) · `PRE_PR_DEPENDENCIES_MISSING` (`notices[]`: dependency, status, found, why, fix) · `PRE_PR_DEPENDENCY_INSPECTION_FAILED` (unknown, never success) · `USAGE`.
- `/analyze-bug`, `/analyze-feature` and `/implement-task` show its warnings and **continue**. `/pre-pr` re-runs the same inspection and stops on `PRE_PR_DEPENDENCY_MISSING` (unchanged; additive `notices`, `recheck`, `pdf_missing`).
- The resolved interpreter is structured — `{ command, args, version, command_line }`, e.g. `py -3` — in `PRE_PR_READY.python`; it was a bare string before 0.9.5.
- **No Guardian change is required**, and the plugin works without the Guardian. If the Guardian's start report wants to mention these dependencies, it may call `deps` instead of probing on its own (please do not add a second, different probe). It must treat `PRE_PR_DEPENDENCIES_MISSING` as information, never as a stop, and never install anything on the developer's behalf.

**Lock recovery.** `lifecycle-lock.ts recover` removes a stale lock only when its owner provably does not exist on this host, platform and PID namespace; otherwise the documented manual procedure applies. The Guardian should never delete lock files itself.

## 12. 0.9.7 and 0.9.8: one native prompt per decision, delivery, merge and release

**The plugin's own confirmation (0.9.7).**
- `hooks/confirm-decision-calls.sh` runs `hooks/lib/decision-call-guard.mjs`. It **asks** on each decision-helper call (plan, fix cycle, planning set, verification, QA handoff, lifecycle decisions, question answers), showing what is decided, the content it is bound to and the label.
- It **denies** indirect forms, and denies decisions in `bypassPermissions` / `dontAsk`. Routine helper calls are allowed.
- **0.9.8 (P0-1):** a decision helper is recognised in any letter case, but only its exact lower-case name is asked. Any other spelling (`Work-Approval.ts`, which runs the real helper on a case-insensitive disk) is denied. No new command becomes approvable.

**Delivery authorised in advance (0.9.7).**
- After a current ready decision, exactly these forms are allowed:
  - `git add -- <paths>`;
  - `git commit -m "<message>"`, with more `-m "<paragraph>"` allowed since 0.9.9 (RC-F1). Inside double quotes `\$`, `` \` ``, `\"` and `\\` are read as the literal characters bash passes; an unescaped `$`, a substitution or any other option is never part of the delivery;
  - `git push [-u] origin <current branch>`;
  - `gh pr create --draft …`.
- The reason always starts **"Delivery authorised in advance"**.
- **0.9.8 (P0-2): the push is judged by its effective destination,** resolved offline from git configuration (no network).
  - **Refused (fail closed):**
    - a protected destination: `main`, `master`, or `centralBranch` from `.platform-guardian.json`, compared case-insensitively;
    - a configured `remote.<r>.push`;
    - `push.default=upstream|tracking` mapping the branch elsewhere;
    - a `pushurl` to another repository;
    - `remote.<r>.mirror`;
    - a `url.<x>.pushInsteadOf` rewrite to another repository;
    - inline `-c` or environment settings that affect pushing;
    - `--all`, `--mirror`, `--prune` or a pattern refspec;
    - a push inside a wrapper, or one that can't be read exactly.
  - **No decision** (Claude Code's normal confirmation): a safe push outside the advance authorisation, such as another branch, another remote or `--force`.

**Merge and release (0.9.8, D9).** Always the developer's separate decision, with or without Guardian: asked, and denied where no prompt can show.
- **Covered:**
  - `gh pr merge` / `glab mr merge` (any flags, env prefixes, wrappers, case);
  - `gh` / `glab release create|delete|edit|upload`;
  - `gh alias set|import`;
  - the GitHub / Bitbucket / GitLab merge and release endpoints through `gh api`, `curl`, `wget` or `http`, including the GraphQL `mergePullRequest`.
- **Not covered, and not claimed:**
  - a script file or alias made beforehand;
  - another program's own HTTP calls;
  - a local `git merge`, though its push to a protected branch is refused.

**The contract Guardian 0.9.4 relies on (stable, pinned by `scripts/decision-call-guard.test.ts` CONTRACT checks).**
- **The call:** `node <dev root>/hooks/lib/decision-call-guard.mjs hook <dev root>`, with the PreToolUse payload on stdin.
- **The output:** `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":…,"permissionDecisionReason":…}}`, or `{}`.
- **Silence rules:**
  - For a decision call, Guardian adds nothing when this guard answers `ask` or `deny`.
  - For delivery, Guardian adds nothing when this guard answers `allow` with the reason prefix "Delivery authorised in advance", after Guardian's own refusals.
- **Timing:** the guard answers within Guardian's 25-second budget. Since 0.9.8, `readyState` reads at most 200 task-state files, only those naming the branch, with 10-second helper timeouts.

**0.9.9 additions (no Guardian change required).**
- **RC-F1:** the pre-authorised commit is `git commit -m <message> [-m <paragraph>]…`. Inside double quotes `\$`, `` \` ``, `\"` and `\\` are literal; an unescaped `$`, a substitution or any other option is never allowed. With Guardian 0.9.4, a commit with a `$` in its message or a `Co-Authored-By` trailer now gets no second prompt.
- **Jira writes:** a separate hook, `hooks/confirm-tracker-writes.json` → `hooks/lib/tracker-write-guard.mjs`, on `mcp__*atlassian|jira|confluence*` tools.
  - Every write is asked with the full payload and its sha256.
  - Denied: bypass/dontAsk, a project not in `.platform-guardian.json` `jira.projects` (0.9.10: read only from the reviewed configuration on origin — § 13), a project that can't be determined (every project or issue reference at any depth must name the one authorised project), an unconfigured transition or a status target (`targetStatus`, `status`), a secret, a local path or invisible/bidirectional characters, a payload too long to show.
  - Reads get no decision.
  - The connector's generic `executeRead` / `executeWrite` / `executeDestructive` tools are judged by the operation they name (`name`) and its `inputs`; any other top-level argument, a missing name or non-object inputs is denied. The confirmation shows, and the sha binds, the whole call.
  - Jira writes from the shell (REST API, acli) are denied by the decision guard.
  - The decision guard's contract above is unchanged.
- **New records** live under `docs/bugs/**` and `docs/reviews/**`: `plan-premises.json`, `clarification.json`, `discoveries.json`. *Corrected in 0.9.10:* Guardian 0.9.5's allowlist covers these paths only as **stays out unless asked**, not as required commit content. PR readiness requires `discoveries.json` once it exists, so a work item with a discovery needs **Guardian 0.9.6** (`requiredInPr`) for its delivery commit to carry it; with Guardian 0.9.5 the `git add` is refused and readiness reports `REQUIRED_DOCS_NOT_COMMITTED`. `clarification.json` and `plan-premises.json` are not required and stay out.

**Older Guardian (0.9.3 and earlier).**
- It asks on its known decision helpers, and on every commit and push, as before. Claude Code merges simultaneous asks into one dialog, so there are two prompts at delivery.
- It doesn't guard merge or release; the Dev plugin does from 0.9.8.

**Guardian's integration test** (`tests/dev-plugin-integration.sh`, 0.9.7 section), run against 0.9.8: 33 of 35. The two differences are expected, stricter behaviour:
- `Bug-Transition.ts` is now denied by the Dev guard, where Guardian's test expected Guardian's own ask.
- Its fixture has no `origin` remote, so the push destination can't be resolved and is refused. With an `origin`, the same push is "Delivery authorised in advance".

## 13. 0.9.10: trusted Jira authorisation, heredoc commits, merge detection (Tom's review of 0.9.9 / Guardian 0.9.6)

**Jira authorisation is read only from the reviewed configuration (P0).** `hooks/lib/tracker-write-guard.mjs` `jiraAuthorization` — used by the tracker guard, `discoveries.ts` and `bug-clarification.ts` — reads `.platform-guardian.json` → `jira` from the commit the **origin remote** serves for its default branch (`git ls-remote --symref origin HEAD`), or for the `centralBranch` that commit names, and only once that commit is fetched. The working tree, the index, local commits, local refs (`origin/main` can be moved locally) and unmerged branches (pushed or not) never authorise a project. Fail closed — every write denied, with the reason — when origin is missing, has several URLs, is rewritten by `insteadOf`, is a local path or `file://`/plain `http://` URL, can't be reached, or its reviewed commit isn't fetched (`git fetch origin`). `ls-remote` runs **outside the repository** (an empty temporary directory), so no repository-local setting — a `remote.<url>.url` alias, proxy, CA, ssh command — shapes the answer. The reviewed commit, its root tree and the config blob are read with replace objects off and **their hashes recomputed** by the dev plugin (independent review: git neither re-hashes loose objects nor ignores `refs/replace`), so a replaced or forged object is refused. Content-bound approval is unchanged: the confirmation shows the payload and its sha256, and now names the reviewed source (`origin/<branch> @ <commit>, origin = <url>`). Independent of Guardian 0.9.6's ask on edits to the `jira` key; with Guardian 0.9.5 the dev plugin's check alone holds.
- *Stated limit — repointing origin (assessed, not a regression).* The trust anchor is the repository the configured origin URL names, plus the developer's own global git/ssh configuration. An agent that repoints origin can make another repository's reviewed configuration speak.
  - **It is not a regression.** Through 0.9.9 the working-tree file authorised, so one file edit was enough. Now an agent needs all of:
    1. a change to `.git/config` — `git remote set-url`, which Claude Code's permission flow shows unless the developer allowed it;
    2. a network repository the developer's credentials can read, whose reviewed default branch lists the target project — one created with `gh repo create` and a push (more commands), or an existing repository legitimately authorised for that project;
    3. a `git fetch` of it.
  - **The developer still decides.** Every Jira write is still a confirmation that shows the full payload, its sha256 and `origin = <url>`, so a repointed origin is visible at the moment of approval.
  - **Why existing mechanisms can't close it:**
    - Neither the Dev Plugin nor Guardian 0.9.6 guards remote configuration: Guardian's write guard protects `.git/ono-locks/*` and the `jira` key, not `.git/config`; the Dev push check judges where a push goes, not URL changes.
    - Remote-tracking refs and every record in the repository are agent-writable.
    - An identity declared in the reviewed configuration is self-asserted by whichever repository is queried.
    - Closing the gap needs an identity pinned outside the repository — new infrastructure, out of scope.
    - An ask on `git remote set-url` would be defence in depth only: a Write to `.git/config` or a script gets around it.
  - **Residual risk: low.** The project list is a scope rule, not the authorisation. The developer's per-write confirmation is the authorisation, and it is unchanged.
- *Team impact:* a project listed only locally, or on an unmerged branch, is no longer authorised — merge the configuration change through review, then `git fetch origin`.

**Heredoc commit messages.** The pre-authorised commit now also accepts `git commit [-m "<message>"]… -m "$(cat <<'DELIM'` … `DELIM` `)"` (`heredocCommit`), and only when the literal message is certain: a single-quoted delimiter, the body ending at its first delimiter line, only `)"` after it, no `'` `"` `` ` `` `\` `$` `#` in the body (bash 3.2 reads `#` as a comment inside `$(…)`) and balanced parentheses (checked identical in bash 3.2, bash, zsh and sh). Any other heredoc (unquoted delimiter, an apostrophe or `$` in the message, anything after the substitution) keeps the normal confirmation. With Guardian 0.9.6 a qualifying heredoc delivery commit gets no second prompt; Guardian's integration test still expects "asked once" — an outdated expectation, as RC-F1's was.

**Decision and merge / release detection.** A command proven to be one literal command — a plugin helper call or the delivery form — is judged as itself first, so merge or release words in its quoted arguments (a decision's `--reason`, a commit message) are data: a decision is asked as `ONO DECISION —`, never as a merge. A command proven to only read or print text — plain words joined by `&&` at most, each `grep`/`egrep`/`fgrep`/`echo`/`printf` or `git log|grep|show|diff` — is not asked either (`grep -rn "gh pr merge" docs/`). Everything else keeps the 0.9.8 rule: a merge or release named anywhere is asked, whatever wraps it (`timeout`, `nice`, `if`/`while`, `!`, `find -exec`, a git alias, a subshell, a process substitution, a backslash-newline split). A first command-position matcher missed these wrapped forms and was replaced after the independent review. A decision and a merge or release in one command is now **denied by the dev plugin itself** (Guardian refuses it too). Merge and release keep their own ask, denied in bypass/dontAsk.

**Execution Blocks.** `bug-verification record "feature:<f>/B<n>"` is the existing decision call (Guardian silent, the dev plugin asks); `execution-blocks.ts order` and `bug-verification automated` are routine on both sides. Block verification artifacts (`docs/reviews/<f>/verification-B<n>.md`) are not required in the PR (as a bug's `verification-c<n>.md`), so Guardian keeping them out of commits is correct.

**Minimum Guardian per workflow.**

| Workflow | Guardian |
|---|---|
| Feature and Bug Flow, Execution Blocks, trusted Jira authorisation, heredoc / trailer delivery commits | 0.9.4 or later (one prompt per decision; delivery without a second prompt) |
| A work item with a discovery (`discoveries.json` required in the PR) | **0.9.6** |
| Guarding an edit of `.platform-guardian.json` → `jira` before it is reviewed | 0.9.6 (the dev plugin's own check needs no Guardian) |
| Bugs sent back to QA shown as waiting at session start | 0.9.6 |

**Verified against the released Guardian** (`v0.9.6` at `1d3ea69`, and `v0.9.5`):
- `tests/dev-plugin-integration.sh`: 0.9.6 44/45 and 0.9.5 37/39, every difference the intended no-second-prompt delivery commit (heredoc; on 0.9.5 also the trailer).
- `Task Planning/dev-plugin-0.9.10/validation/guardian096-check.sh` (both sides' real hooks): 0.9.6 15/15, 0.9.5 14/14 — the `jira` edit asked (0.9.6) / not guarded (0.9.5) while the dev plugin denies a locally added project; `discoveries.json` committed (0.9.6) / refused (0.9.5); block verification artifacts stay out; the block decision asked once; routine helpers silent; merge and release asked; decision + merge refused.

## Unchanged

The Guardian's protected-branch rules (`main`/`master` and the central branch), write guards, secret scanning and commit hygiene for everything not listed above. This plugin's own `block-main-branch-changes`, `protect-secrets` and `require-approval-before-code` hooks keep their behaviour; the code-edit hook's ask now names the Ono command that starts or continues the work, and it never routes.
