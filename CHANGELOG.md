# Changelog

All notable changes to this plugin are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this plugin adheres to [Semantic Versioning](https://semver.org/). The
version below is the plugin's own `version` in
[`plugin.json`](.claude-plugin/plugin.json).

## [0.9.10] - 2026-12-29

**Feature Execution and Validation Optimization.** Related tasks run and are verified together, without losing a single acceptance criterion. Also included: the final Guardian 0.9.6 integration and the security fixes from Tom's review (Jira authorisation only from the reviewed configuration, heredoc delivery commits, merge detection).

> **Guardian 0.9.6 is required for workflows involving bug discoveries** (a Bug or Feature Flow work item with a `discoveries.json`). PR readiness requires that record, and Guardian 0.9.5 or earlier keeps it out of commits. All other flows work with Guardian 0.9.4 or later.

**Validation:**
- Strict: 75 suites, 8,420 assertions, 0 failures.
- Mutation:
  - 0.9.10 feature work: 41/41.
  - Guardian integration and security extension: 23/24, with 1 proven equivalent.
- Migration from 0.9.9: 20/20.
- Guardian `tests/dev-plugin-integration.sh`: 0.9.6 44/45 and 0.9.5 37/39. With only the outdated "asked once" delivery-commit expectations updated, 45/45 and 39/39.
- Independent reviews, including a security review of the Jira authorisation: all findings fixed with regression tests.
- CI: 8/8, Windows included.
- No client Jira writes.

### Known limitations (accepted by the owner)
- **Windows field validation (FV-099-WIN)** is still outstanding. Windows CI is green. Field validation is required before a broad developer rollout.
- **Repository identity is a trust boundary.** An agent that repoints origin (`git remote set-url`) to another network repository it can read could make that repository's reviewed configuration authorise a project. Every Jira write is still confirmed with its payload and origin's URL. Repository identity protection is a shared Dev Plugin / Guardian security backlog item (`docs/guardian-integration.md` § 13).
- **Benchmark measurement:**
  - The efficiency results come from an IRIS-like fixture; the IRIS field pilot has not run.
  - "Verification documents" stands in for verification scripts.
  - The total derived helper-call reduction (−17.8%) misses the discovery's ≥30% target. Redundant calls: −74.8%.
- **Pre-existing, unchanged:** an allowed delivery commit runs repository-local git hooks. The push check's wrapper coverage falls back to the normal prompt, never to an allow.

### Added
- **Execution Blocks.** An optional `## Execution Blocks` table in the Task Breakdown groups cohesive tasks: block, tasks, rationale, verification scenario, risk (`high`, `normal`, `trivial`).
  - It is validated at the existing planning approval (`EXECUTION_BLOCKS_INVALID`). No new approval stage.
  - More than 15 ungrouped tasks is a warning (`BREAKDOWN_LARGE_UNGROUPED`), never a refusal.
- **Block runs.** `/implement-task <feature> B<n>` runs a block's tasks one at a time, in dependency order, in one run. Each task keeps its own record, attempt, scope and criteria.
  - Repository-wide checks run once per block. High-risk work keeps full early validation.
- **Consolidated block verification.** `/verify-block feature:<feature>/B<n>` runs through the Bug Flow's `bug-verification.ts` and its one decision call.
  - One checklist per block: the block's scenario plus every deferred criterion.
  - It is bound to the block's rows, task records and file contents, and goes stale on change.
  - A trivial block may be verified by automation. Normal and high-risk blocks need a person.
- **Implemented vs verified.** Normal and trivial block tasks may defer manual criteria to the block verification (`deferred_to_block_verification`).
  - A dependent in another block needs the block verified (`unverified`). All 0.9.9 dependency refusals still apply.
  - Review, QA handoff and PR readiness need every block verified and current.
- **Advisory overhead signal** in `feature-flow status`: runs, blocks and ungrouped tasks.

### Changed
- **Duplicate-search refresh (deferred from 0.9.9).** Drafting a discovered-bug ticket needs a duplicate search from the last 15 minutes (`DUPLICATE_SEARCH_STALE`).
  - Candidates already declined don't ask again. A new candidate goes through the existing duplicate workflow.
  - Linking a ticket created from a drafted payload is unchanged.
- `/implement-task` loads its bug-work section (`docs/implement-task/bug-work.md`) only for bug work.
- Planning guidance: tasks are sized by cohesion, not by count.

### Security (Tom's review of 0.9.9 and Guardian 0.9.6)
- **Jira authorisation comes only from the reviewed configuration (P0).** `.platform-guardian.json` → `jira` is read from the commit the origin remote serves for its reviewed branch, never from the working tree, the index, local commits or refs, or unmerged branches. It fails closed (every write denied, with the reason) when that can't be established. The reviewed objects are hash-verified, and the remote is asked from outside the repository, so replaced or forged objects and repository-local remote aliases don't count. Content-bound approval is unchanged, and the confirmation names the source (`origin/<branch> @ <commit>`). This covers the tracker guard, `discoveries.ts draft` (`JIRA_AUTHORIZATION_UNTRUSTED`) and Bug Flow clarification.
- **A decision and a merge or release in one command** is now denied by the Dev Plugin itself.

### Changed (Guardian 0.9.6 review)
- **Heredoc commit messages:** the pre-authorised delivery commit accepts `-m "$(cat <<'EOF' … EOF )"` when its literal message is certain (quoted delimiter; no `' " \` \\ $ #`; balanced parentheses; nothing after the substitution). Any other heredoc keeps the normal confirmation.
- **Fewer false merge prompts.** A plugin decision call whose `--reason` mentions a merge is shown as the decision, and a plain read-only command (`grep -rn "gh pr merge" docs/`, `git log --grep=…`) is not asked. Any other command naming a merge or release is still asked, whatever wraps it.

### Compatibility
- A breakdown without blocks behaves exactly as in 0.9.9: same rows, fingerprints and refusals. No approved plan is rewritten.
- Adding blocks to an approved plan goes through the existing re-approval. Completed tasks keep their proof.
- **A project listed only locally, or on an unmerged branch, is no longer authorised for Jira writes.** Merge the configuration change through review, then `git fetch origin`. Projects already on the reviewed branch work as before.
- **Minimum Guardian:** 0.9.4 for all flows. **0.9.6** for a work item with a discovery, because `discoveries.json` is required in the PR and Guardian 0.9.5 keeps it out of commits (corrected in `docs/guardian-integration.md`). Guardian 0.9.6 integration: 44/45, and 0.9.5: 37/39. Every difference is the intended no-second-prompt delivery commit (heredoc; on 0.9.5 also the trailer).

## [0.9.9] - 2026-12-29

**Bug Intake and Bug Discovery.** A bug with no stated expected behaviour is never implemented, and goes back to QA with one confirmed comment. Other bugs found during the work are checked against the central branch, searched for duplicates and ticketed with one confirmation, and the work carries on. Alex's verified findings C1–C8 are resolved (C9 is pending evidence). RC-F1 is fixed. Normal-path prompts are unchanged.

**Validation:**
- Strict: 74 suites, 8,228 assertions, 0 failures.
- Mutation: 103/103 cumulative for 0.9.9.
- Migration from 0.9.7 and 0.9.8: 11/11 each.
- Guardian 0.9.4 and 0.9.5 integration: unchanged.
- Independent reviews: all findings fixed with regression tests.
- CI: 8/8, Windows included.
- **Live Jira** in an isolated sandbox project, through the real plugin with the owner's content-bound approval of every write:
  - intake;
  - return to QA (comment, reassignment, transition);
  - Bug Flow and Feature Flow discovery (link to an existing ticket);
  - continuation after QA's answer;
  - PR references;
  - 15 refused cases (modified payload, replay, unauthorised or hidden project, unconfigured transition, `targetStatus`, local path, bidirectional character, `addGraphContext`, REST through `curl`, dontAsk, missing configuration).

### Known limitations
- **Windows field validation (FV-099-WIN)** has not been performed. Windows CI is green. Field validation is required before a broad developer rollout.
- **Generic Jira writes and deletes** (`executeWrite`, `executeDestructive`, `deleteJiraIssue`) are validated by unit tests only. The connector used for live validation doesn't expose them.
- **The native prompt's rendering of long payloads** was not exercised live (the validation used a relay showing the same text).
- **The duplicate search** before a discovery ticket is created is not refreshed automatically. It is re-run by procedure; deterministic enforcement is in the 0.9.10 backlog.
- **Backlog:**
  - The Jira authorisation is read from the working tree's `.platform-guardian.json`, not from `HEAD`. Every write is still asked with its content.
  - A Jira issue link through `addGraphContext` is refused (fail closed).
  - Code that no task recorded is reviewed but reaches readiness without acceptance-criteria verification (pre-existing).

### Added
- **Expected result provenance (C1–C3).**
  - Every report declares `expected_basis`: `stated` (checked against the ticket's `source_text`), `developer`, `clarified`, `unknown` or `ambiguous`, with `expected_source`.
  - A report without a basis is refused, and an invented expected result can't be recorded as stated.
  - The plan shows `[unknown]` and a blocking behaviour decision with its candidate behaviours.
  - Plan and cycle approval refuse `EXPECTED_UNRESOLVED`. The native prompt shows `Expected: … (basis: …)`.
  - A plan becomes approved only on a valid evidence snapshot with a recorded basis. A legacy (pre-0.9.9) snapshot is read again with its basis first (`EXPECTED_PROVENANCE_REQUIRED`, then `PROVENANCE_ADDED`, fingerprint unchanged). Already-approved plans and their cycles continue unchanged (D3).
  - The decision guard denies, rather than asks, the approval of a never-approved bug plan whose snapshot is missing or unreadable.
- **Return to QA** (`scripts/bug-clarification.ts`): the "what is missing" note and the exact Jira operations.
  - The comment.
  - Reassignment, only to the ticket's reporter or the configured QA owner.
  - A transition, only the project's configured one.
  - Each is recorded with its payload hash. The answer re-enters as `clarified` evidence.
- **Jira write guard** (`hooks/confirm-tracker-writes.json`): every Atlassian MCP write is asked with the full payload and its sha256.
  - Denied: bypass/dontAsk, unauthorised or undeterminable projects (`.platform-guardian.json` `jira.projects`, D7), unconfigured transitions (D1), secrets, local paths.
  - Jira writes from the shell are denied.
- **Bug discovery** (`scripts/discoveries.ts`), in the Bug and Feature flows:
  - pre-existing vs regression, derived from a central-branch commit the helper verifies;
  - at most 3 duplicate candidates;
  - a ticket draft in the QA plugin's bug-writing standard;
  - one guarded create, recorded with its payload hash.
- **Verification result `pre_existing`**, which doesn't block. The discovery record travels with the PR, and is listed in the QA handoff and the PR description.
- **C4:** plan premises (`plan-premises.json`); `PLAN_PREMISE_CHANGED` at check and approval.
- **C5:** `EVIDENCE_PATH_INVALID` for absolute or temporary evidence paths. New plans cite the canonical snapshot.
- **C6:** a legacy plan without a snapshot resumes from its own evidence.
- **C7:** tracker build strings (`1.8.14 (24413)`) are normalised.
- **C8:** `.gitignore`, Android `assets/` and build.gradle edits that touch no target line are routine. With a corroborating ticket (D4), the single target is routed without asking.

### Fixed
- **Dependency integrity** (reported from a live feature; owner-approved addition to 0.9.9).
  - `depends-on` was read by dropping every part it didn't recognise. `T38, T39–T50` became `T38`, and `TBD` or `T1/T2` became no dependency at all. Now ranges expand, and anything else is reported.
  - The deterministic dependency walk (`walkDependencies`) had no production caller. `task-state.ts` now refuses a start, restart or completion whose closure isn't proven (`DEPENDENCIES_NOT_PROVEN`) or whose declaration is invalid (`DEPENDENCY_DECLARATION_INVALID`), for features and bugs.
  - The Feature Flow never offers such a task.
  - Planning approval refuses an invalid graph (`TASK_DEPENDENCY_INVALID`).
  - Approved plans are never rewritten. A hand-written human-attested completion still satisfies the ordering, listed as an attestation.
- **Jira writes against the live Atlassian connector** (found in final validation, before any live write).
  - The connector also offers generic `executeRead` / `executeWrite` / `executeDestructive` tools. The tracker guard now judges the operation they name and its `inputs`: reads stay unasked, the project (D7) and transition (D1) checks apply, and the confirmation and sha cover the whole call. Any other top-level argument, a missing name or non-object inputs is denied.
  - Payloads match the live tools: `createJiraIssue` takes `issueType` (not `issueTypeName`); the clarification comment is `addOrEditJiraIssueComment`; reassignment is `editJiraIssue` `assignee: {id}`.
  - An independent review of the guard then found pre-existing gaps, now closed fail-closed: `targetStatus`, a `status` field or an unconfigured transition name beside a configured id is denied (D1); D7 now sees every project or issue reference at any depth (target projects, issue lists, rank anchors, a Project field); a Confluence-looking operation naming a Jira issue is project-gated; a write tier is never read as a read, and a nested execute call is denied; local paths after punctuation and invisible or bidirectional characters are denied.
  - Live sandbox validation found that the clarification note's question was taken from the plan template's example line inside its HTML comment (`<the question, for QA or the owner>`). The question is now read from the Open Questions section with comments removed (`behaviourQuestion`).
  - `cloudId` is required by the connector, so `discoveries.ts draft` refuses without `--cloud-id` (`CLOUD_ID_REQUIRED`) and `bug-clarification.ts draft` gives the note with no operations. The drafted payload is then exactly what is sent, and its sha what is recorded.
- **RC-F1:** the pre-authorised commit accepts several `-m` (a `Co-Authored-By` trailer) and literal `\$`/`` \` ``/`\"`/`\\` inside double quotes. An unescaped `$`, a substitution, any other option or a second command is still never allowed. With Guardian 0.9.4 there is no second prompt.

### Compatibility (D3)
- 0.9.7 and 0.9.8 snapshots and approved plans continue unchanged, and read as `legacy` (provenance not recorded). Fingerprints are unchanged.
- Re-reading the same evidence with its basis adds provenance (`PROVENANCE_ADDED`).
- The Guardian 0.9.4 contract is unchanged.

## [0.9.8] - 2026-12-21

**Security Hardening and Guardian Compatibility.** These are the fixes from Guardian 0.9.4's review of 0.9.7 (OnO-platform-guardian PR #74), plus independent merge and release approval. Workflows, approvals and prompts on the normal path are unchanged.

**Validation:**
- Strict: 70 suites, 7,876 assertions.
- Mutation: 27/27.
- Migration from 0.9.7: 9/9.
- An independent adversarial review, with all findings fixed.
- CI: 8/8, Windows included.
- A live macOS check with Guardian 0.9.4 (Tom's checklist): steps 1, 2, 4, 5 and 6 pass; step 3 is partial (RC-F1); step 7 (Windows live) is pending.

### Known limitations
- **RC-F1 (scheduled for 0.9.9).** The pre-authorised delivery commit is exactly `git commit -m "<message>"`, parsed strictly. A message with an escaped character (`\$`) or a second `-m` (for example a `Co-Authored-By` trailer) falls outside it, so with Guardian 0.9.4 active the commit is asked once. Security is unaffected.
- **Merge and release coverage** is listed above; scripts, aliases made beforehand and other programs' HTTP calls are not covered.
- **Windows live validation** is pending on a Windows machine (checklist in the release notes); Windows CI is green.
- **Model behaviour observed in live runs**, enforced by the guard, not caused by it:
  - inline-code commands (`node -e`, piped shell);
  - subagents writing scratch or repro files;
  - a chat "Do you approve?" before the native decision call.

  Each raised the guard's normal confirmation; none bypassed it.

### Security
- **P0-1 — decision helpers in any letter case.** On a case-insensitive disk (macOS, Windows), `scripts/Work-Approval.ts` runs the real helper, but 0.9.7's guard gave it no decision.
  - Detection is now case-insensitive.
  - Only the exact lower-case helper name and verb are asked; any other spelling of a decision helper is **denied**, naming the canonical form.
  - On macOS and Windows the plugin root is compared case-folded, so a legitimate call is never denied for how its root is written.
  - No new command becomes approvable.
- **P0-2 — the push is judged by its effective destination.** In 0.9.7 the authorised `git push [-u] origin <branch>` could land on `main` through `remote.origin.push` (`refs/heads/<b>:refs/heads/main`) or `push.default=upstream` with an upstream of `main`, or on another repository through a `pushurl`.
  - Every `git push` is now resolved offline from git configuration.
  - **Refused (fail closed):**
    - a protected destination: `main`, `master` or `.platform-guardian.json` `centralBranch`, compared case-insensitively;
    - a configured push refspec;
    - an upstream mapping to another branch;
    - a push URL to another repository;
    - a mirror;
    - a `pushInsteadOf` rewrite;
    - inline `-c` or environment push settings;
    - `--all`, `--mirror`, `--prune` or a pattern refspec;
    - a push that can't be read exactly;
    - a remote that isn't configured.
  - A safe push outside the advance authorisation gets Claude Code's normal confirmation. The delivery itself is unchanged.
- **Merge and release keep their own approval (D9),** with or without Guardian. They are asked, and denied where no prompt can show.
  - **Covered:**
    - `gh pr merge` / `glab mr merge`;
    - `gh` / `glab release create|delete|edit|upload`;
    - `gh alias set|import`;
    - the GitHub / Bitbucket / GitLab merge and release endpoints through `gh api`, `curl`, `wget` or `http`, and GraphQL `mergePullRequest`.
  - **Not covered, and stated:**
    - scripts or aliases made beforehand;
    - other programs' HTTP calls;
    - a local `git merge`, though its push to a protected branch is refused.

- **Independent review hardening.**
  - Detection now reads the command as the shell does (quotes and escapes removed, continued lines joined, any `git` path), so a split name, a backslash, a line break or a glob can't hide a push, a decision helper or a merge.
  - Repository identity includes the host.
  - Every `url.*.insteadOf` and `pushInsteadOf` rewrite is resolved, a remote with several URLs is refused, and `heads/<name>` refspecs are normalised.
  - Any inline `-c` on a push, and a variable in its arguments, is refused.
  - Read-only pipes that mention `push` (`git log | grep push`) stay undecided.

### Compatibility
- **Guardian 0.9.4 contract kept and pinned:**
  - the guard's module path, `hook <root>` interface and output format;
  - the reason prefix "Delivery authorised in advance".
- **Delivery check bounded:** at most 200 task-state files, only those naming the branch, with 10-second helper timeouts, so it answers within Guardian's 25-second budget.
- **Documentation:** `docs/guardian-integration.md` § 12 covers 0.9.7 and 0.9.8, and the QA-handoff instructions now say Guardian 0.9.4+ adds no prompt for the authorised delivery (older Guardian asks once each).
- **Guardian's `tests/dev-plugin-integration.sh`:** 33 of 35 against 0.9.8. The two differences are stricter Dev behaviour: a mis-spelled helper is denied by the plugin, and its fixture has no `origin`, so the push is unresolvable.

## [0.9.7] - 2026-12-20

Autonomous execution by default, with a human only for material decisions:
- **Bug Flow:** routing plus two native decisions, the plan and fix cycle, then the ready decision.
- **Feature Flow:** one planning decision for the Analysis, Design and plan; in-scope code edits without asking; review, Pre-PR and the QA handoff in one run.
- **Delivery for both flows:** one commit, a push and a draft PR after the ready decision, authorised in advance. Merge and release stay separate.
- **Complex integrations:** a lead platform plus `## Platforms in scope`, per-platform tasks, adaptive planning depth, consolidated questions answered under one decision, and a mandatory security review where it applies.
- **R4 final validation:** real draft PRs, Windows CI including the decision guard, mutation testing (16/16), 0.9.6 → 0.9.7 migration (9/9), and live recovery from a failing test and from Blocking and Major review findings.

### Compatibility
- **Guardian:** no Guardian change is required. Guardian 0.9.3 still asks on decision calls, on commit and on push, and denies a push to a protected branch.
  - Its commit and push confirmations still apply at delivery: two prompts.
  - It doesn't know the newer `feature-questions answer` forms. The plugin's own confirmation covers them, and denies them in modes without a prompt.
  - The QA handoff that 0.9.7 now commits is already in Guardian's `requiredInPr`.
- **Migration:** work started or approved under 0.9.6 continues unchanged. Approved planning stays approved, a plan in mid-planning keeps the one-document approval, and 0.9.6 drafts get the one planning decision.

### Known limitations
- **L1:** fixing review findings in Feature Flow, after every task is complete, raises one code-edit prompt per file, as in 0.9.6. No task scope is in progress. Bug Flow is not affected.
- **The 8-line final summary** is required by the command text only; the model sometimes exceeds it.
- **Agent delegation (for evaluation in 0.9.8).** The model sometimes does the planning or implementation itself instead of using the specialised agents, and once stopped after Pre-PR instead of continuing to the QA handoff. Every approval gate, the edit gate, review, readiness and delivery still applied.
- **With Guardian installed,** delivery adds Guardian's commit and push confirmations. A live run with Guardian loaded needs an inspected repository; the 0.9.7 evidence is R1's live check plus a hook-level replay.

### Added
- **`confirm-decision-calls` hook** (`hooks/confirm-decision-calls.sh`, `hooks/lib/decision-call-guard.mjs`; tests `scripts/decision-call-guard.test.ts`).
  - **Decision calls:** a decision-helper call in its one simple form is **asked** in Claude Code's own prompt, showing what is decided, the content it is bound to and the label it is recorded under. The developer's Yes is the authorisation; No records nothing.
  - **Indirect forms** of a decision call (a variable, a wrapper, eval, a pipe, a copy, a second command) are **denied**. Inline or decoded code is asked.
  - **Routine helper calls** in the simple form, and reading the git identity, are **allowed**, so they raise no prompt.
  - **Delivery:** after a current ready decision (QA handoff `ready-for-qa` and current), the exact forms of the one commit, the push of the fix branch and `gh pr create --draft` are allowed. The push and the draft PR also need `ready_for_pr: true`. A force push, a push to `main`/`master`, a tag, `--amend`, `--no-verify`, `gh pr ready`, a merge and a release are never allowed. Guardian's own `ask` on commit and push still applies.
- **`edit-approval.ts approve --plan-fingerprint`:** the Bug Work Plan and its fix cycle approved as **one decision**, bound to the presented fingerprint. The cycle's preconditions are checked first, so a refusal approves neither.
- **`bug-verification.ts automated`:** a cycle is verified by automated evidence alone, but only when the reported reproduction path is its only obligation, nothing was deferred to manual verification, there's no debt, and a regression test failed before the fix and passes after it. Results are recorded as `automated`, never as a person.

### Changed
- **Bug Flow decisions:** two decisions, authorise (the plan + cycle) and ready (the QA handoff), each one native confirmation. No chat approval question, no typed name: `--by` is the git identity, a label, never the proof. Every step between them runs without "Continue?", "Run verification now?" or "Review the fix?" (`docs/command-handoff.md` § Autonomous Bug Flow).
- **`/create-dev-qa-notes bug:…`** delivers after the ready decision: one commit, push, and a draft PR from the PR-readiness description. Merge and release always need their own authorisation.
- **Bug Flow subagents** (planning, implementation, review) carry a tool discipline in their prompts: Read/Grep/Glob for files, one shell command per Bash call, no inline code, no scratch files outside the repository. Delegated work therefore stays prompt-free. The shared agents are unchanged.
- **Verification follows implementation without asking** once every task is complete, even though the cycle's edit approval is then consumed. Verification edits no code.

### R2 — Feature Flow

#### Added
- **One planning approval** (`feature-planning.ts` `planningSet` / `approvePlanningSet`; `work-approval.ts approve <task breakdown> --kind feature-planning`).
  - The Feature Analysis, the Detailed Design and the Dev Plan + Task Breakdown are written as drafts and approved **together, by one decision**, bound to the plan set's fingerprint. That fingerprint binds the Design's and the Analysis's content too.
  - Each document is still approved by the 0.9.6 `approveFeature`, bound to its own content, upstream first.
  - A changed or replayed decision approves nothing.
  - Only a clean set is offered: anything needing a reconfirmation, a migration, an assessment or an answer keeps the one-document path.
- **Feature scope authorisation** (`feature-edit-gate.ts` `taskScope`). Under approved and current planning, a code edit to a file the in-progress task's approved row names (or a conventional test of it) is **allowed** without a prompt. Anything else asks, as a scope expansion.
  - A row whose HTML comments hide or add a path, a path escaping the repository, a directory shallower than three segments, or several runs in progress never allows.
  - The deny for unapproved or stale planning (0.9.6 B3b) is unchanged.
- **`/ono`:** a thin entry point that reads the existing status helpers and runs the command they name. It decides nothing itself.

#### Changed
- **Feature planning commands** run the next planning step without asking. The planning approval is a decision call answered in Claude Code's own prompt (no chat question, no typed name).
- **`/implement-task`, `/review-code`, `/pre-pr` (features)** continue without "Continue?" inside the approved plan (`docs/command-handoff.md` § Autonomous Feature Flow). Per-task reports stay in the task state; the chat gets one line per step.
- **Adaptive DD depth:** the planner chooses `Standard` or `Comprehensive` from the feature's signals and records why; the developer is no longer asked. A small feature gets a short DD, approved with the plan.
- **Decision labels:** a decision call whose `--by` label the helper would refuse (for example `Name <email>`) is denied by the hook **before** the developer is asked, so no Yes is wasted. The rule is pinned equal to the helper's.
- **Tool discipline** in the feature commands and in the feature implementer's prompt: Write/Read/Grep/Glob for files, one simple helper call per Bash command, no inline code.
- **Review triage** (`platform-review` §9, from BMAD): every finding is verified at its line and routed `patch` / `bad_plan` / `intent_gap` / `defer`; the fix loop is capped at 2 rounds. Each pass loads only the standards families in scope.

### R3 — Security review and multi-platform integration

#### Added
- **Security pass in the feature review** (`feature-review.ts` check `security`, `FEATURE-CHECK-SECURITY`).
  - Required when the Task Breakdown marks the work `Security-sensitive: yes`, or when the pull request changes a security-sensitive file. The file list is fixed: manifests, entitlements, platform security configuration, dependency manifests, service configuration.
  - `mobile-security-reviewer` runs as a third pass over the same scope. Its `SEC-*` findings are saved in the same review record, with the same binding, freshness and Blocking gate.
  - A required security pass missing from the record makes the review stale (`SECURITY_REVIEW_REQUIRED`).
- **Feature delivery under advance authorisation** (REQ-097-DEL). After the feature's ready decision (the QA handoff approval, a native confirmation), `/create-dev-qa-notes <feature>` delivers as the Bug Flow does: one commit, the push of the feature branch, and a draft PR.
  - The `confirm-decision-calls` hook allows exactly those forms only while the feature QA handoff is `ready-for-qa` and current, plus `ready_for_pr` for the push and the PR.
  - Guardian's own prompts on commit and push are unchanged. Merge and release are never done.

#### Changed
- **Multi-platform features.** `platform` stays exactly one, the lead. Other platforms the repository offers go into the analysis's `## Platforms in scope`, confirmed in the same single answer.
  - The DD is written by one architect run per platform lane (always `Comprehensive`), names every sensitive file, and marks security-sensitive work.
  - The breakdown groups rows by platform: one platform per row, cross-platform order in `depends-on`, sensitive files listed explicitly.
  - `/implement-task` refuses a row whose platform is not in scope.
- **Consolidated questions:** vendor, technical and product questions are gathered once and asked in one message, grouped, with recommended defaults.
  - **The answers are recorded with one decision** (R3-F1): `feature-questions.ts answer --items <file> --expect <items_sha256>`. The native confirmation lists every answer, and each stays bound to its own `question_hash`. It is all or nothing, and the history names the batch. A single answer's confirmation now shows the answer text.
- **Feature Pre-PR** goes on to the QA handoff (the ready decision) and delivery, instead of handing off to the session closer.

### R4 — Final validation

#### Changed
- **The Pre-PR PDF is optional** (R1-F4, owner-agreed).
  - The checklist is the result. The one-page PDF is built when Python and a Chromium browser are available; otherwise `/pre-pr` records the checklist without `--pdf` (`pdf: "unavailable"`, with its notices) and never stops.
  - A lost PDF leaves the Pre-PR `fresh`. A PDF that is given must still be a valid one-page PDF.
  - `PRE_PR_PDF_MISSING` is no longer produced; the code stays reserved for existing consumers.
- **The QA handoff is part of the pull request** (R1-F5, owner decision). Once it exists, `pr-readiness` lists the bug's or feature's QA handoff among the required documents, so delivery commits it and QA receives it. It is the same file Platform Guardian already lists as `requiredInPr`. Verification records and task state stay out.
- **The final report has a fixed line template** (R1-F3): `PR`, `Changed`, `Tests`, `Review`, `Not verified`, `Next`, within 8 lines.
- **Tool discipline** forbids inline code (`node -e`, `python -c`, an interpreter heredoc) in the Feature Flow commands and in the bug subagents, after live runs raised inline-code prompts. Files are changed with Write and Edit.
- **The feature ready decision's prompt** names what it authorises (the commit, the push and the draft PR).

#### Fixed
- **Windows: the one planning decision** (`approvePlanningSet`) resolves the repository with the native real path. An 8.3 short path such as `C:\Users\RUNNER~1\…` was refused as "not inside the repository". Found by the Windows CI job.
- **Windows: the decision guard** recognises the plugin path in Git Bash form (`/c/Users/…`) and with a lower-case drive letter.
- **Windows: the decision hook script** finds its directory from a backslash-only path. Before, it fell back to its fail-closed `ask`, even for routine calls.

#### Security
- **No prompt, no decision** (R1-F6): in `bypassPermissions` and `dontAsk` modes, where Claude Code shows no confirmation prompt, a decision call is denied, as Platform Guardian does. The routine helpers and the delivery rule are unchanged. The permission modes are documented in `docs/command-handoff.md`.

#### Tests
- `decision-call-guard` now runs in the Windows CI job.
- New checks close the two gaps found by mutation testing: a push to a protected branch with a ready state, and an approved row whose HTML comments disagree.

## [0.9.6] - 2026-12-17

Stability and reliability: content-bound Feature Flow approvals (DEV-16: the planning approval chain, the implementation and code-edit gates, the feature review and the QA handoff approval), open questions enforced at the approvals, the QA handoff and the release (DEV-41), cross-platform Bug Flow plan parsing and enforcement integrity (DEV-46, DEV-47), 0.9.4 Windows approval compatibility (DEV-42), canonical Bug Flow decision calls (DEV-44) and the pre-release fixes from the independent review. Known limitations and the items moved to 0.9.7 are listed under Limits.

### Compatibility
- **Guardian:** no Guardian change is required. With the released Guardian (0.9.2 or 0.9.3) every existing workflow works and every new decision call is fail-safe: it is asked, or (Guardian 0.9.2 in auto mode) refused with a route, and never auto-approved. Protecting the feature approval fields and prompting for question decisions are part of a future Guardian integration contract.

### Added
- **Feature implementation gate** (DEV-16 B3a with DEV-41's task-level question gate; `scripts/feature-task-gate.ts`, [`docs/task-state-contract.md`](docs/task-state-contract.md) § *Feature work: direct invocation*). `task-state.ts` now checks feature work itself, as it has checked bug work since 0.9.5:
  - **Start, restart, resume and complete** are refused unless:
    - the run's `--breakdown` is the feature's own (`FEATURE_PLAN_MISMATCH`);
    - the planning chain is approved and current as `feature-flow.ts status` decides it (`PLANNING_NOT_APPROVED`, with the flow's stage, message and next command — content-bound approvals, regenerate-first, legacy routed to reconfirmation; never a `status` field);
    - the task's questions don't block it (`QUESTIONS_BLOCKING_TASK`: `implementation` blocks every task, `task:<id>` only that task; sign-off strictness).
  - **Every feature write** runs under the feature lock. Checkpoints, `failed`, `blocked` and `abandon` are never refused for approval or question reasons.
  - **Read-only verdict:** `feature-task-gate.ts check`, and `implementation_gate` in `task-state.ts resume`.
  - **`/implement-task`** asks the flow and the gate instead of reading `status`, and gains §7c: recording a blocker found mid-task, stopping only the affected work, keeping its progress.
- **Feature QA handoff approval** (DEV-16 B4b, with DEV-41's QA-handoff and readiness gates; `scripts/feature-qa-handoff.ts`, [`docs/feature-approval-contract.md`](docs/feature-approval-contract.md) § *Feature QA handoff*).
  - **`ready-for-qa` only through one approval:** `work-approval.ts approve --kind feature-qa-handoff`, under the feature lock, from the literal command `feature-qa-handoff.ts check` returns. A status set by hand is never ready-for-qa.
  - **Preconditions:** the approved planning chain, a fresh review without Blocking findings, every task complete, one acknowledgement per Major finding (none missing, none extra), the questions gate at `qa-handoff`, the QA contract sections, and every accepted question risk named for QA.
  - **Binding:** the handoff's content and identity fields, the plan set, the review's findings and reviewed code, the task state, the Major findings and the accepted risks. Any change makes the approval stale.
  - **PR readiness:** feature work is blocked by `QUESTIONS_BLOCKING` when the questions gate at `qa-handoff` refuses; release-only questions are a warning there.
  - **Release gate:** `/prepare-mobile-release` runs `scripts/feature-release-gate.ts` for every feature it ships. An open question needed before release (or earlier), a stale or out-of-scope accepted risk, an unincorporated answer, or an unmanaged, unfiled or invalid questions file makes it `no_go`. A feature whose planning documents can't be resolved blocks too. The gate never waives anything; only a human decides a no-go.
  - **`/create-dev-qa-notes <feature>`:** checks readiness first, then asks for the approval (step 10). The QA Plugin is never needed; the bug handoff is unchanged.
  - **Existing handoffs** marked `ready-for-qa` before 0.9.6 verify as `legacy_unbound` and are reconfirmed when next used.
- **Review binding** (DEV-16 B4a; [`docs/feature-approval-contract.md`](docs/feature-approval-contract.md) § *Review binding*).
  - **Binding:** the feature review record (`review_schema: 2`) binds each planning document's content fingerprint: its body, leading text and the fields its approval binds.
  - **Effect:** a material planning change makes the review stale. A re-approval of the same content doesn't.
  - **Old records:** a record written before 0.9.6 is stale with `REVIEW_REBIND_REQUIRED`, so review again. It is never accepted.
  - **Lock:** `feature-review.ts record` takes the feature lock.
- **Feature code-edit enforcement** (DEV-16 B3b; [`docs/task-state-contract.md`](docs/task-state-contract.md) § *Feature work: the code-edit hook*).
  - **Denies:** the code-edit hook now **denies** `Write`, `Edit` and `MultiEdit` of a code file during an identified feature run:
    - when planning isn't approved and current (`FEATURE_PLAN_NOT_APPROVED`), decided by the Feature Flow's own planning decision, now shared (`feature-planning.ts`);
    - when the run's recorded breakdown can't be confirmed (`FEATURE_PLAN_MISSING`);
    - when the recorded breakdown is malformed (`FEATURE_EXECUTION_INVALID`).
  - **Never allows:** otherwise every feature code edit is still asked.
  - **New field:** authorising feature writes record `execution.planning.breakdown`, the real repository-relative path. Older runs are left unidentified until their next authorising write.
  - **Unchanged:** bug work, and the hook never reads feature questions.
- **Document consistency** (DEV-16 B3a; [`docs/feature-approval-contract.md`](docs/feature-approval-contract.md) § *Document consistency*). After a material upstream change, a Detailed Design or plan set is approved again only once it carries an assessment for exactly the current upstream version: an `<!-- ono:consistency … -->` marker (from `work-approval.ts consistency`) and a `revised` or `unchanged` rationale, bound by the approval like any other content.
  - **`approved_upstream`:** a downstream approval now also records the upstream version it was made against.
  - **Integrity corrections (B3a corrective amendment, 2026-12-15):**
    - **Regeneration:** the regenerate-first exception sets aside exactly one well-formed assessment of the current analysis; nothing else.
    - **Assessed content:** the marker also records the assessed content (`sha256:<U> sha256:<D>`), so a later downstream edit makes the assessment outdated (`CONSISTENCY_ASSESSMENT_OUTDATED`), and duplicates are refused (`CONSISTENCY_ASSESSMENT_AMBIGUOUS`).
    - **`approved_upstream`:** it waives an assessment only when proven against the committed approved content, so a committed forgery no longer skips it.
  - **Refusals:** missing, stale, mismatched, malformed or rationale-less assessments refuse (`CONSISTENCY_*`), and the flow shows `consistency-assessment-required`.
  - **Unchanged:** regenerate-first; it now sets aside only added assessment blocks.
  - **Not required:** initial approvals, legacy reconfirmations, downstream-only revisions and line-ending-only conversions.
  - **Older approvals:** content-bound approvals made before this stay valid while current.
- **Feature approval foundation** (`scripts/feature-approval.ts`, [`docs/feature-approval-contract.md`](docs/feature-approval-contract.md)), reached through `work-approval.ts --kind feature-analysis | dd | feature-plan`:
  - **Content-bound approval:** each document is approved for its content and its upstream's content. Approving a Design binds the analysis it was written from; approving the Dev Plan and Task Breakdown, as one set, binds the Design.
  - **Statuses:** `legacy_unbound` for documents approved before 0.9.6 (never treated as approved), `partial` for an interrupted set approval, and `APPROVAL_INCOMPLETE` for hand-written approvals.
  - **Writes:** byte-faithful key insertion; compare-before-write; a set rollback that never overwrites someone else's change (`ROLLBACK_CONFLICT_PRESERVED`).
  - **`feature-qa-handoff`** is registered and refused until a later package.
- **Feature lifecycle lock** (`lifecycle-lock.ts`):
  - namespace `feature`, keyed by a hash of the slug, so every slug length and case shares one lock;
  - `withFeatureLock` with `LOCK_NESTED`;
  - `status` and `recover feature:<slug>`;
  - outside a Git repository, feature approval is `LOCK_UNAVAILABLE`.
- **`scripts/approval-literals.test.ts`:** the bug approval fingerprint pinned as 0.9.5 literals (LF, CRLF, quoted fields, unsorted surfaces, a lifecycle marker), checked against an independent re-implementation.

- **Planning approval in the chat, recorded by the helper** (B2):
  - the Feature Analysis, the Detailed Design, and the Dev Plan and Task Breakdown (together, as one set) are approved by the developer's answer to one explicit question: "Approve, as <your name>";
  - `feature-flow.ts status` returns `approval_request` with the exact question, the answer and the literal approval command;
  - "yes" or "continue" never approves, and nobody edits `status` by hand any more;
  - every consumer (the flow, the internal review, PR readiness, Pre-PR) reads the same verified approval;
  - a change to an approved document, a bound field or its upstream makes the approval stale, and the flow asks again; re-approving unchanged content invalidates nothing downstream.
  - a breakdown written from a Design that changed since is regenerated (`/dev-feature-start`) before the plan set's approval is asked for again, as in 0.9.5: a new approval is not a reconciliation with the changed Design.
- **Canonical approval calls:** the approval command is one literal call (absolute paths, no shell variable, wrapper or substitution), so the Platform Guardian can show exactly which decision, by whom, on what. This follows the 9 Dec Windows field QA, where a variable-built call left Guardian's prompt without the approver's name.
- **`approval-invalid` stage:** for documents that can't be approved as they are.
- **Feature open questions** (DEV-41, B2q; `scripts/feature-questions.ts`, [`docs/feature-questions-contract.md`](docs/feature-questions-contract.md)):
  - one file per feature, `docs/<slug>-open-questions.md`, with structured records, a generated summary and a free-text Notes region;
  - every question names the stage it is needed before; an open question stops that stage's approval (`QUESTIONS_BLOCKING`) and the flow (`questions-blocking`) before it offers the approval or generates the next document;
  - an answer records who gave it and how (`--by`, `--via`); an answer that changes a document must be in it, as an `ono:q` token, before the document is approved (`QUESTION_NOT_INCORPORATED`), and a changed answer makes the token stale;
  - a person may accept the risk of an open question, for that question's gate only, but never of a mandatory one; every decision is bound to the question as shown (`--expect`);
  - hand-written or appended content is classified through `import` before an approval;
  - the approval question names the answers incorporated into the documents being approved, and says that approving does not accept a risk, clear a mandatory question or decide any other question; with no questions, the wording is unchanged;
  - `/analyze-feature` records questions as they come up; `/dev-design-start` and `/dev-feature-start` read their stage's answers, write them into the document with their tokens, and stop on `questions-blocking` (one shared procedure, `docs/command-handoff.md` § Feature open questions).
- **Approvals hold across line endings:** the Feature approval fingerprint reads every CRLF as LF — and nothing else — so a planning document approved in a Windows (`core.autocrlf`) checkout stays approved on macOS and Linux, and the other way round. Whitespace, Unicode form and every other byte still count; writes and compare-before-write still use the exact bytes; the Bug Work Plan fingerprint is unchanged.

### Upgrade note: approvals given before 0.9.6
- **Every hand-approved planning document needs one reconfirmation.** A Feature Analysis, Detailed Design, or Dev Plan and Task Breakdown approved by setting `status: approved` before 0.9.6 is `legacy_unbound` after the update. It isn't treated as approved until it is **reconfirmed once** ("Reconfirm, as <your name>"; one answer for the plan set).
- **Nothing is lost or changed:** the documents' content, the task progress and the recorded history stay as they are, and nothing is converted automatically.
- **Older-schema documents** are migrated first (frontmatter only).
- **Marketplace timing:** the marketplace tracks `main`, so employees will see this question the first time they continue a feature after the update.

### Changed
- **Planning document migration** (`migrate-planning-doc.ts`):
  - writing a feature document takes the feature's lifecycle lock and replaces the file only if it is unchanged since it was read;
  - new status `locked`; outside a Git repository a write is refused;
  - the approval keys and the bound fields no step owns are unwritable.
- **The four feature templates** carry `approved_by: null` and `approved_fingerprint: null`, written only by the approval helper.
- **Shared approval helpers moved, unchanged:** the helpers every approval shares (`fingerprintPayload`, `plainIdentityProblem`, `rewriteFrontmatterValues`) moved byte-for-byte to `scripts/approval-core.ts` and are re-exported by `work-approval.ts`. The bug approval and its fingerprint are unchanged.
- **Optional key insertion:** `rewriteFrontmatterValues` gained an optional key insertion, used only by feature approvals.

### Fixed
- **DEV-27.1 — a plain-prose `;` in acceptance criteria** (follow-up to DEV-27; field finding B, 2026-12-09). A top-level `;` still separates criteria (DEV-27), so no existing plan is reinterpreted. Three changes make the split visible instead:
  - Bug Work Plans are generated with `<br>` between criteria and never a top-level `;` inside one.
  - `analyze-bug.ts check` warns about a criteria cell with a top-level `;` and no `<br>` (`CRITERIA_SEMICOLON_AMBIGUOUS`), naming how it is read. It is only a warning, so an approved plan stays valid.
  - The completion refusal lists every criterion of the row, numbered, exactly as split, so recovery never depends on re-reading the plan.
  
  The original field plan was not available. It is still to be added as a regression fixture, and the earlier deferral to cycle verification still needs judging against it.
- **DEV-44 — Bug Flow decision calls written so the Platform Guardian can read them** (field finding A, 2026-12-09). A plan approval built through a shell variable (`P=…; node "$P/work-approval.ts" approve …`) was shown by Guardian without its values. Every Bug Flow decision helper call (`work-approval approve`, `edit-approval approve|expand`, `bug-transition apply`, `bug-verification record`, `qa-handoff-gate approve`) is now one simple command, `node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/<helper>.ts" <verb> …`. It is never built through a variable, wrapper, `eval` or substitution, and never chained to another decision ([`docs/command-handoff.md`](docs/command-handoff.md) § *Bug Flow decision calls*). Each bug command that makes such a call carries the rule. A contract test (`scripts/bug-decision-calls.test.ts`) holds commands, skills and agents to it. Guardian is unchanged and is not taught more shell.
- **DEV-42 — a fix-cycle approval recorded on Windows by 0.9.4 was rejected after the upgrade** (release blocker; field report 2026-12-09). 0.9.4 wrote the derived test-file entries with `\`, and 0.9.5 derives them with `/`, so an unchanged scope gave `INVALID_APPROVAL`. Such a record is now accepted through one comparison-time rule, applied only after its seal verifies:
  - only derived `test` entries are normalised (`\` → `/`);
  - a duplicate of a file the plan already names is dropped, so the result is only ever narrower;
  - the result must equal the derived scope exactly.
  
  The record is never rewritten and no approval is re-issued. Real scope changes and broken seals are still `INVALID_APPROVAL`. `edit-approval.ts status` reports a record matched this way as `compat`. Upgrade gates U1–U6 (`scripts/edit-approval-compat.test.ts`) cover it, including the real 0.9.4 scripts on Windows CI.
- **DEV-41 — recording a question decision made the feature's internal review stale** (found with DEV-16 B4b; this branch, before release). The questions file (`docs/<feature>-open-questions.md`) was classed as code in the pull request's scope, so adding, answering or accepting a question gave `REVIEW_CODE_CHANGED` — against the contract, which never binds the questions file to the review. It is now a work document, like the review records and QA handoffs: bound by its own gates, never part of the reviewed code.
- **DEV-47 — a Bug Work Plan's non-goals could be lost from the code-edit scope** (enforcement; S2 High — re-rated from S1 by the owner on 2026-12-14 after the corrected released-version assessment).
  - **Released 0.9.5, any platform:** a Fix Design heading the validator accepts but the scope reader did not find (`## Fix Design ` with a trailing space, `## Fix Design ##`, `##  Fix Design`) dropped every non-goal, so a path a non-goal names and a task row lists was approvable and then allowed by the code-edit hook. Shown with the real 0.9.5 hook; the Platform Guardian 0.9.2 makes no decision on these edits.
  - **This branch, before release:** after DEV-46 read CRLF task rows, a CRLF plan (Windows checkout) lost its non-goals the same way, and its Root Cause's `[inference]` flag; in 0.9.5 a CRLF plan's cycle could not be approved at all (`SCOPE_EMPTY`).
  - Now the plan is read in its LF form for the scope, the plan context and the plan check, and required scope data that cannot be read is `PLAN_UNREADABLE`: never approvable, never allowing, and covering nothing for closed-work ownership. The task-resume basis tolerates a line-ending-only conversion. No record is rewritten; 0.9.5 approvals and task records hold as they are (`scripts/fixtures/upgrade-095/bug-cycle`).
- **DEV-47.1 — a new fix cycle could not be appended to a CRLF plan** (follows DEV-47). On a Windows `core.autocrlf` checkout, `/analyze-bug`'s `append-cycle` refused a verified reopen with `PLAN_INVALID` ("no Repo Knowledge Reference section"), so the bug could not continue (fail-closed; reproduced through the real reopen path). Now an all-CRLF plan is appended to in its LF form and written back all-CRLF: the result reads exactly as the LF plan's, every earlier line keeps its bytes, and a plan mixing LF and CRLF is handled exactly as before. Approval, history immutability and compare-before-write are unchanged.
- **DEV-47.2 — the Bug Work Plan validator and its section readers used different heading rules** (follows DEV-47). The validator accepted `## Fix Design `, `## Fix Design ##` and `##  Fix Design` and skipped headings inside code fences; the readers matched `\n## <name>\n` exactly and took the first match, fenced or not. In 0.9.5 that dropped the non-goals (DEV-47), and a fenced `## Fix Design` copy saying "none." placed before the real section replaced its non-goals in the code-edit scope. Now one grammar (`scripts/plan-sections.ts`) serves the validator and every reader: a heading the validator accepts is read, a fenced heading is not a heading, and a missing or duplicated section is never read. A required label present only inside an HTML comment stays `PLAN_UNREADABLE`. A 0.9.5 cycle approval recorded on a heading variant is `INVALID_APPROVAL` until the cycle is approved again.
- **HTML comments could hide or forge a bug cycle's scope (B-S2-1, pre-existing since 0.9.5; independent substantive review).** The validator reads a plan with its HTML comments in place, the scope without them. A comment-prefixed decoy task row, or a decoy Fix Design before a commented-out real one, was read by the scope as real, so the hook allowed a file no validated task names or dropped a non-goal. Now, when the two readings name different paths (a current-cycle row's files, the Fix Design's non-goals or affected files, a cycle's changed ones), the scope is `PLAN_UNREADABLE` (fail closed). Comments holding only prose, like the template's, read the same both ways.
- **Open questions, before release (independent substantive review; the questions layer is new in 0.9.6):**
  - **F1:** a risk accepted for one stage also cleared every later stage, so a question needed before release, accepted with `--scope design`, passed the release gate. An acceptance now covers exactly the stages it names.
  - **F2:** any question write silently deleted unfiled items (and with them their block and their text). Writes now refuse with `QUESTIONS_UNFILED` until the items are imported.
  - **F4:** committing the deletion of the questions file cleared every question gate. A file committed earlier on the branch's history and now missing is `QUESTIONS_MISSING`.
  - **F5:** the release gate counted an answer's token in a document that was no longer approved. It now reads tokens only from documents whose approval verifies.
- **Scope integrity — the code-edit scope could re-decide a validated Bug Work Plan's type** (enforcement; release blocker; found by the 0.9.6 independent mutant review, new in 0.9.6 — 0.9.5 is not affected the same way). A plan with a second `work_type: feature` frontmatter line ending in a lone CR (`\r\r\n`) was accepted by the validator as a bug plan, but the scope's row reader parsed the line-ending-canonicalised text, read it as a feature, scanned the whole document and could take a task row from a table outside `## Tasks` (a decoy `T2`) into the approved scope, so the hook allowed edits to a file the validated tasks never name. Now every reader that holds a validated Bug Work Plan (the scope, the implementation context, the review context and the QA handoff check) reads its rows as a bug plan's; the plan type is never re-decided from a second frontmatter parse. Test-only follow-up: a Non-goals line ending in a lone CR on a CRLF plan is now covered (it kills the D47-1 mutant).
- **DEV-46 — a Git line-ending conversion read as tampering or a change** (Windows `core.autocrlf`, both directions; Bug and Feature; affects 0.9.5). A bug cycle completed on macOS, checked out on Windows, showed its plan approval stale, its review record "edited" (`REVIEW_RECORD_INCONSISTENT`), its verification invalid, its QA handoff blocked and the cycle back in progress; a reviewed feature showed `REVIEW_SPEC_CHANGED` and asked to regenerate the Design. Now a recorded fingerprint also matches the same text written all-LF or all-CRLF — nothing else — and records are read at LF or CRLF line ends. Fingerprint generation, the Bug fingerprint literals, record integrity and approving are unchanged; no record is rewritten. Records written by 0.9.5 are verified as they are (`scripts/fixtures/upgrade-095`).

### Limits
- **Detection only:** feature approval detects changed content but can't restore earlier approved content (snapshots: DEV-32).
- **External editors:** the lock and compare-before-write don't protect against an editor writing between the final compare and the rename.
- **Non-path tokens recorded as files (DEV-43, deferred to 0.9.7).** Every backticked token in a plan's "files touched" cell is still read as a path, as in 0.9.5. So does a token in the Fix Design's affected files that contains `/` or `.`. A cell like `` `AboutSystem.module.scss` (the `.item` rule) `` therefore puts `.item` in scope, claims and listings.
  - **No security regression against 0.9.5.** The extraction and scope code is unchanged from 0.9.5. The code-edit hook decides only for code files, so a token like `.item` never widens an allowed code edit. The new feature code-edit gate only asks or denies, never allows. DEV-42's compatibility rule touches only derived test entries.
  - **Workaround:** backtick only repository paths in "files touched".
  - **Moved to 0.9.7 with the fix:** the release gates U7–U9 and the later-created phantom-file test.
- **DEV-27.1, without the original field plan.** The regression test is representative of the reported behaviour, not an exact reproduction of the field case.
- **Feature QA handoff and later code changes (F3, 0.9.7).** The handoff binds the reviewed code (the review record), not the current code: after a code change it stays `ready-for-qa` until the review is recorded again. The review becomes stale, so PR readiness blocks (`REVIEW_STALE`) until the code is reviewed again.
- **Open questions, fail-closed limits (0.9.7):** a multi-paragraph answer, reason or assumption is stored truncated and the feature then blocks (F6); the release gate's hint to name a Task Breakdown with `--doc` refers to an option the script does not take (F7).
- **Bug plan parsing limits (0.9.7):** a `~~~` fence is closed by a backtick fence, unlike CommonMark — the validator and the scope agree, but a rendered view can differ (B-S2-2); a plan with a literal `<!--` in a code span is `PLAN_UNREADABLE` (fail closed; B-S3).
- **Hand-written approvals (0.9.7).** An approval fingerprint is not a secret: writing `status: approved`, `approved_by` and the matching `approved_fingerprint` by hand verifies as approved. The binding detects stale and partial edits, not a deliberate forgery; protecting the approval fields (Guardian G2, or a Dev guard) is planned. Not a regression: before 0.9.6 a hand status change was itself the approval.
- **Crafted-plan coverage (0.9.7).** The implementation, review and QA-handoff readers of a validated bug plan share the fixed row reader, but have no end-to-end crafted-plan test of their own.

## [0.9.5] - 2026-12-08

Bug Flow stabilization: DEV-21 to DEV-30, with DEV-26.1. Feature Flow shares three of them — validation evidence (DEV-23), the early Pre-PR dependency notice (DEV-24) and the accessibility declaration (DEV-29); its approval architecture is unchanged. The approval fingerprint algorithm, the QA Plugin and the Inspector contracts are unchanged, and no runtime dependency on the Guardian, the Inspector or the QA Plugin is added.

### Compatibility and migration

- **Plan approval** now requires `--fingerprint` (`FINGERPRINT_REQUIRED` without it); existing approvals verify unchanged.
- **Cycle code-edit approvals** whose recorded scope includes a path a nested non-goal names read `INVALID_APPROVAL` with the paths (`scope_changes`): approve the cycle again. Others are unaffected.
- **Task-state records** written before 0.9.5 stay readable: validation evidence with `hash: null` is credited as no evidence (with a warning); legacy directory evidence reruns once.
- **Pre-PR**: `PRE_PR_READY.python` is now `{ command, args, version, command_line }` (was a bare string); `verify`'s `regenerate` carries no interpreter. Python 3.7 or later is required for the PDF.
- **Evidence snapshots** without `external_url` remain valid; one is recorded only when a snapshot is first written or its evidence changes.
- **Bug lifecycle**: every lifecycle write needs a git repository (`LOCK_UNAVAILABLE` outside one); `bug-disposition.json`, `approvals/**` and `unapproved/**` are committed with the bug's documents.
- **Guardian**: use Guardian 0.9.0 or later with this release — its owner confirmed the integration contract (`docs/guardian-integration.md` § 11) against the release candidate. With Guardian 0.8.5, every bug PR is held back until its lifecycle records are committed by hand.
- **Commit readiness** (`pr-readiness.ts check --boundary staged`) is answered only with `boundary: "staged"`. A plugin older than 0.9.5 ignores the flag and answers the pull-request question with no `boundary` field; consumers must never read such an answer as commit readiness (`docs/pr-readiness-contract.md` § Compatibility).

### Fixed

- **DEV-21 — a failed developer verification that names `replan` had no route.** `/verify-fix-cycle` sent the developer to `/analyze-bug`, which reported the plan approved and sent them back to verification (a loop); editing the plan instead hit `BUG_PLAN_STALE` ("a later step"). Now `/analyze-bug` reports `BUG_REPLAN_REQUIRED` and the replan is a **developer fix cycle** of the same plan (`### Cycle n+1`, `**Replan decided by:**`), decided explicitly by a human through `scripts/bug-transition.ts`. New evidence under a plan in implementation, and an explicit decision without a failed verification, take the same route. An implementation-only correction stays in the cycle (`edit-approval.ts approve --task <id>` when the cycle was complete). A revision before any task started is still an in-place revision and a fresh approval (YSV-426).
- **DEV-22 — no supported way to cancel, abandon, supersede, reactivate or rescope a bug**, and a second bug's leftover artifacts made readiness `AMBIGUOUS_WORK`. A bug's lifecycle record (`docs/bugs/<bug_key>/bug-disposition.json`, an append-only, verified event chain) now records closure (cancelled · abandoned · superseded), reactivation (no new ticket; a plan that had been approved needs a new cycle and a fresh approval), transfers and attestations. Every authorising helper refuses closed work; a record that existed and vanished fails closed. Workflow cancellation never reverts code, stages, unstages or deletes anything.
- **Approved-history integrity (D1).** Appending a cycle — QA's or a developer's — no longer freezes unapproved edits as approved history: an approved plan edited after approval is `APPROVED_CONTENT_CHANGED`, recovered from its content-addressed snapshot (`docs/bugs/<bug_key>/approvals/`) or a verified commit (`restore-approved`, edits preserved under `unapproved/`), or recorded as unverifiable (`accept-unverified-history`). From fix cycle 2 on, approval refuses changed earlier cycles. Valid approved plans reopen exactly as before.
- **DEV-23 — free-text validation evidence was accepted, then blocked completion** (YSV-426 on 0.9.2, YSV-430 on 0.9.3, both on Windows). A validation checkpoint accepted any relative-looking string as its `evidence` path — including a result description such as `"exit 0, 0 errors"` — stored it with `hash: null`, and `complete` later refused it as "evidence … is gone", forcing every validation to be rerun. One rule (`scripts/validation-evidence.ts`) now judges evidence at the checkpoint and whenever the validation is credited: an existing regular file inside the repository, lexically and physically, reached through no symbolic link or junction, readable, and — in a git run — not a change resume would report as out of scope. Invalid evidence is refused at the checkpoint with `field: "evidence"`, a `problem` code and the immediate retry, and nothing is written. Credited evidence must be byte-identical: a log changed, deleted, replaced or re-linked after it was recorded invalidates its validation with the exact reason (before, only existence was checked). Feature Flow and Bug Flow alike.
- **DEV-24 — a missing Python surfaced only at `/pre-pr`, after the whole flow** (YSV-426 on 0.9.2, YSV-430 on 0.9.3, Windows with only the Microsoft Store alias). `/analyze-bug`, `/analyze-feature` and `/implement-task` now run a read-only, bounded dependency inspection (`pre-pr.ts deps`) right after the Node.js preflight and warn — without stopping — when the Pre-PR PDF's Python or browser is missing, unusable, too old, timed out or undiscoverable, naming the fix and how to recheck. `/pre-pr` re-checks with the same rules and still stops (`PRE_PR_DEPENDENCY_MISSING`). Python discovery now runs each candidate directly with a 3 s bound, parses the version (3.7 or later; Python 2 and 3.6 refused), recognises the Store alias, rejects malformed output and keeps looking after a failed candidate; on Windows the `py -3` launcher is found.
- **Windows: a lost Pre-PR PDF was rebuilt with a hard-coded `python3`** — on Windows usually the Store alias even when `python` works. The rebuild (`PRE_PR_PDF_MISSING`) is now offered only when the dependencies are available, with the resolved interpreter and its arguments (`regenerate.argv`, quoted `regenerate.command`), and the initial build uses the same interpreter (`PRE_PR_READY.python.command_line`).
- **Windows: another spelling of the repository folder refused an approved edit and split the lock directory** (found by this release's Windows CI). A repository reached through a Windows 8.3 short name (`C:\Users\RUNNER~1\…`) while git reports the long name was treated as outside itself: `require-approval-before-code` asked for an approved in-scope edit (it never allowed a wrong one), and the lifecycle lock directory was named two ways. The code-edit check now reconciles only the repository folder's own spelling, by directory identity (device and inode) of an ancestor of the resolved file; every path below it is used as written, so nothing is re-spelled into scope. The lock directory is the physical path of the git common directory. The same applies to a letter-case spelling of the folder on a case-insensitive volume.
- **Windows: an approved source file's conventional test file was never in the Bug Fix Cycle scope** (found by this release's Windows CI; present since the per-cycle approval was introduced). The derived test path was built with the platform's path join, so on Windows it was `app\src\test\…\FooTest.kt` and never matched the `/` scope paths: editing it always asked (it never allowed a wrong file). It is now built with `/`, as on macOS and Linux. The derivation rules are unchanged — the same conventional names only, never a test a non-goal names (exactly or under a non-goal directory), and a recorded expansion still covers exactly its own file.
- **DEV-25 — the QA handoff showed a deferred reproduction criterion as "not met"** (YSV-430) although the cycle's verification had passed. A criterion now reads by its recorded status: met; deferred to the cycle's consolidated verification — verified there (only when that verification is this bug's, this cycle's and passed) or not verified yet, with the reason; not met; or unresolved. Nothing deferred is ever shown as met.
- **DEV-26 — the QA handoff dropped nested non-goals** (YSV-430), keeping only the lead-in "…specifically:". The Fix Design's non-goals are now read with everything nested under them and rendered as a nested list in Known Limitations; the implementer's plan context carries them too.
- **DEV-27 — an acceptance criterion was cut at a `;` inside its own text** (YSV-430: a verification item began mid-sentence). One splitter now serves completion, the gate, verification, the QA handoff and analysis: `<br>` and a top-level `;` separate criteria as before; a `;` inside parentheses, brackets, backticks or an item of an inline enumeration (`(4) … ; … (5)`) does not.
- **DEV-28 — whose step `/register-build` is.** The QA handoff and its R9 message now say that binding a QA bug and `/register-build` are QA's steps, in the QA team's own plugin; the developer runs neither and does not need that plugin. `check` adds `qa_next_action_owner: "qa"`; `qa_next_action` is unchanged.
- **DEV-30 — the external ticket URL was lost.** Intake accepted only a tracker key. A report may now carry `external_url` — the ticket's own link, validated (absolute http(s), no whitespace or credentials) — sealed in the evidence snapshot's provenance, outside the bug's identity and evidence fingerprint. The pull-request description links it, and the QA handoff shows it beside the key. Without one, the key alone is shown; no URL is ever built from a key.
- **DEV-26.1 — a path named in a nested non-goal could stay in the approved code-edit scope.** `edit-approval.ts` read only the `**Non-goals:**` (and `**Changed non-goals:**`) line itself, so a backticked path in a nested bullet that the plan also listed for editing stayed in scope, and an expansion into it was accepted. Non-goals are now read whole (the shared `labelledBlock`, in `bug-work-plan.ts`), so such a path and its conventional test file are never in scope; an expansion into it is refused (`NON_GOAL_CONFLICT`), and one recorded earlier no longer authorises the edit — the hook asks. A cycle approval recorded with the wider scope reads `INVALID_APPROVAL` naming the paths that left the scope (`scope_changes`); approving the cycle again restores it. Plan approvals and unaffected cycle approvals are unchanged. `/analyze-bug`'s check warns (`NON_GOAL_SCOPE_CONFLICT`, non-blocking). Only backticked paths exclude anything; prose never does.
- **DEV-29 — an applicable accessibility requirement with no mechanical check could not complete honestly** (YSV-430 / DEV-8775bf06: a `git diff --quiet` was recorded as accessibility evidence to pass the gate). An applicable block may now carry `noMechanicalCheck: { reason }` in place of checks — a specific reason (what was inspected and why none of it applies), no check recorded, no failed validation, and a pending, QA-owned accessibility debt entry for every cited standard ID; anything less is refused. The helper cannot prove the absence of tooling and does not claim to. `/implement-task` requires inspecting the repository's tooling first and forbids stand-in evidence; the QA handoff carries the reason and every owed rule. `REACT-TV-UI-7` joins `A11Y-SR-1` as manual-only (its standard requires the platform screen reader); `REACT-TV-FOCUS-3` does not (its standard places it at the Diff stage).
- **Direct helper invocation.** `task-state.ts` now re-checks bug work itself — starting, resuming, restarting or completing a bug task needs the implementation gate and the cycle's code-edit approval; stopping work (`failed`, `blocked`, `abandon`) never does. Verification, review, QA handoff, Pre-PR and code-edit approval refuse closed work directly.

### Changed

- **`PRE_PR_READY.python` is structured** — `{ command, args, version, command_line }` instead of a bare command string; `verify`'s `regenerate` carries the script and its arguments, no interpreter (it runs no probe). `findPython()` keeps its shape.
- **Validation checkpoints take an optional `summary`** — one line, at most 500 characters, informational only: never evidence, never freshness, never proof. Records written before 0.9.5 whose evidence has `hash: null` are credited as having no evidence, with a warning (`validations.warnings`, `warnings` on `complete`), and are never rewritten; a legacy record with a real hash is integrity-checked; legacy directory evidence is no longer credited. Accessibility checks' free-text `evidence` is unchanged (DEV-29 is separate).
- **Plan approval needs the presented fingerprint.** `work-approval.ts approve … --fingerprint <approval_fingerprint>` is mandatory; an older invocation without it fails with `FINGERPRINT_REQUIRED`. Existing approvals verify unchanged (same algorithm).
- **Closed work at the commit and pull-request boundaries.** `pr-readiness.ts check --boundary staged` answers the commit question; the default reports `CLOSED_WORK_IN_PR` / `CLOSED_WORK_OWNERSHIP_UNKNOWN` / `CLOSED_WORK_RECORD_NOT_COMMITTED` (blocking) and `CLOSED_WORK_UNCOMMITTED` / `CLOSED_WORK_HISTORY` (information). A closed bug is never a work candidate. Ambiguous shared-file residue can be attested by a human, bound to the exact diff and state; known remaining changes never can.
- **Per-bug consistency lock** (`scripts/lifecycle-lock.ts`, in the git common directory): every lifecycle writer runs under it; no automatic takeover; explicit, conservative recovery only. Unique temp names for the Bug Flow writers.
- **Same-cycle correction approval** (`edit-approval.ts approve … --task <id>`): only for a completed cycle, for one task; it never authorises another task, its scope cannot be expanded for another task, and it is consumed when that task completes again.
- **Transfer coverage is verified:** the cycle's verification generates an `incorporated` item per `Incorporated from` line, and a transfer is valid only with it passed. A developer cycle's checklist gets a `developer-replan` item instead of a bogus "QA re-test of build none".
- **Lifecycle record rollback:** a record that does not extend its committed or staged copy (an earlier valid prefix put back) is invalid. Lifecycle writes refuse a symlinked bug, approvals or unapproved directory. Outside a git repository (no git common directory) every lifecycle write fails closed (`LOCK_UNAVAILABLE`).
- **Guardian:** the 0.9.5 integration contract (`docs/guardian-integration.md` § 11) is confirmed by its owner for Guardian 0.9.0.

## [0.9.4] - 2026-11-29

Maintenance release. It corrects a production regression in the 0.9.3 secrets guard (DEV-12), makes the approval guard classify Unicode spellings of a code file the same way in the hook and the helper under any locale (DEV-17), and makes CI run the negative controls that need the released hooks (DEV-18). Bug Flow, Feature Flow, Pre-PR, approval policy, routing and the QA and Inspector artifacts are unchanged.

### Fixed

- **DEV-12 — secrets: ordinary code blocked as an env file** (`hooks/scan-for-secrets.sh`). 0.9.3 blocked `authToken = process.env.AUTH_TOKEN;` and `password = BuildConfig.PASSWORD` in `src/app.environment.ts`, and `password = BuildConfig.PASSWORD` in `.env.example`, all allowed by 0.9.2. Two causes:
  - since 0.9.2, any path containing `.env` anywhere (`app.environment.ts`, `.env.d/loader.ts`) was read as an env file; 0.9.3's case-insensitive key names and its spaces around `=` made ordinary assignments in such source files match;
  - a value that only names where a credential comes from was taken for the credential.

  Now:
  - a file is an env file by its **own name**: `.env`, `.env.<anything>`, `<anything>.env` or `.envrc`, in any case, in every spelling that reaches the same file on Windows (trailing dots and spaces, `::$DATA`), after `/` or `\`. Every other file is a source file and gets the source-file patterns (AWS, GitHub, Stripe, Slack, private keys, quoted generic assignments), as before;
  - a value that is **exactly** a configuration reference — `process.env.NAME`, `process.env["NAME"]` / `['NAME']`, `import.meta.env.NAME`, `BuildConfig.NAME`, `Config.NAME` (react-native-config) or `${NAME}`, with at most a trailing `;` — is not a credential. Nothing else is exempt: not `$NAME` (a password may start with `$`), not `${NAME:-default}`, not a reference followed by anything, not `MyConfig.` / `config.` / `Config.A.B`, not other dotted text (a JWT is dotted).

  Every 0.9.3 DEV-12 protection still blocks (`.ENV`, `export`, spaces around `=`, lower-case keys, `PROD.ENV`, `.ENV.LOCAL`), and so does a credential in `.envrc`. The placeholder rules and the 12-character minimum are unchanged.
- **DEV-17 — approval: Unicode spellings of a code file** (`hooks/require-approval-before-code.sh`, `scripts/edit-approval.ts`). Case-insensitive APFS folds four non-ASCII letters to ASCII: `ſ` (U+017F) is `s`, the Kelvin sign (U+212A) is `k`, `ß` (U+00DF) and `ẞ` (U+1E9E) are `ss`. So `x.tſ`, `Main.<Kelvin>t` and `b.cß` *are* `x.ts`, `Main.kt` and `b.css` there. Both 0.9.2 and 0.9.3 wrote them without asking. In 0.9.3 the hook folded the Kelvin sign only under a UTF-8 locale, while the helper always folded it. Now each spelling of a name is also taken with those letters written as ASCII (replaced byte for byte), and both compare ASCII case only — the hook with `LC_ALL=C` — so they agree under any locale. More asks only: look-alikes that no filesystem folds (fullwidth letters, Cyrillic `ѕ`, dotless `ı`, and `İ`, which a UTF-8 bash would have lower-cased to `i` — `app.swİft` is not `app.swift` on APFS) and documentation files still pass through. Approval scope, records and ownership are unchanged.

### Changed

- **DEV-18 — CI: historical negative controls** (`.github/workflows/check.yml`, `scripts/hooks.test.ts`). Every job checks out the full history (`fetch-depth: 0`) and first confirms that the 0.9.2 and 0.9.3 release commits are present. The negative controls that run a released hook read from those commits; under GitHub Actions a missing commit is now a failure instead of an INFO line (in 0.9.3 CI, the DEV-12 negative control was left out this way). Locally, a shallow clone still prints the INFO line. The six jobs are unchanged.

### Tests

- `hooks` § 7: Tom's three examples, exactly (with and without indentation); source files whose path contains `.env`, with their source-file patterns still applied; 15 env-file spellings with a real credential; the 9 accepted reference forms; 12 values that are not references; positives; the 0.9.3 hook as the negative control (it blocks all three examples). DEV-17: what this filesystem does (reported, not asserted), the folded code names under `LC_ALL=C` and `en_US.UTF-8`, look-alikes and docs, the approval record, NFC/NFD, and the 0.9.3 hook as the negative control.
- `edit-approval`: hook ↔ helper parity on 32 Unicode names under `C`, `C.UTF-8` and `en_US.UTF-8`.
- `hook-checkout` § 6 (Windows, both readers): Tom's examples, the Windows env-file spellings, the folded code names; what NTFS does with those letters is reported, not asserted.
- **Expectations changed on purpose:**
  - the byte pins of `scan-for-secrets.sh`, `require-approval-before-code.sh` and `edit-approval.ts`;
  - `nameForms` now returns eight spellings (the four of 0.9.3, and each with the APFS folds);
  - the planning-fixture digest follows the version stamp;
  - the DEV-12 0.9.2 negative control is required in CI.

### Known limitations

- **Behaviour now more permissive than 0.9.2, accepted:**
  - in a real `.env` file, a value that is exactly one of the reference forms is allowed (0.9.2 blocked it when the key was upper case and `=` had no spaces);
  - a file inside a folder named like `.env.d/` is an env file only if its own name is one.
- A reference name is any identifier: `BuildConfig.<anything>` is not inspected further.
- DEV-17 folds only the letters case-insensitive APFS folds to ASCII (enumerated on macOS 26.5.2 over every code point). On a case-sensitive filesystem they are different files and the hook asks anyway (conservative). What NTFS does with them is reported by the Windows job, not assumed.

## [0.9.3] - 2026-11-26

Security and routing hardening from the independent review of 0.9.2 (DEV-08 … DEV-12) and a routing correction from production feedback (DEV-15). The guards now judge the file a path reaches, not its spelling; routing freshness sees Expo config plugins and ignored build configuration, and no longer reads the AGP bundle output name as a build input. Bug Flow, Feature Flow, Pre-PR, approvals and the QA artifacts are unchanged.

### Security

- **DEV-08 — main-branch protection: filesystem aliases** (`hooks/block-main-branch-changes.sh`). On a case-insensitive filesystem (macOS by default, Windows) a write to `…/REPO/src/a.ts` when the repository is `…/repo` was allowed on `main`: the hook compared path strings, and bash's `pwd -P` keeps the spelling it is given. A path with a symlink and then `..` (`<link into the repository>/../b.ts`) was also allowed, because `cd` applies `..` before resolving the link. The hook now walks up from the nearest existing directory — resolved as written and physically (`cd -P`) — and blocks when a folder on the way **is** the repository's top level (`-ef`: same device and inode). Nothing is lowercased: on a case-sensitive filesystem a different-case folder is a different folder and stays allowed. This covers case aliases and Windows 8.3 short names alike, with shell builtins only. It is one marked block: without it the hook is the 0.9.2 hook byte for byte. Writes outside the repository (siblings, its parent folder, temp folders) and every feature-branch write are unchanged.
- **DEV-09 — approval before code: name aliases** (`hooks/require-approval-before-code.sh`, `scripts/edit-approval.ts`). `scripts/X.TS` (and every code extension in upper or mixed case) passed without approval; on APFS it overwrote `scripts/x.ts`. A file is now classified by every spelling the filesystem may resolve to the same file, and is code when **any** of them is:
  - the name as written;
  - before its first colon (NTFS `x.ts::$DATA`);
  - without trailing dots and spaces (Windows `x.ts.`, `x.ts `).

  All forms compare without regard to case. The Bug Fix Cycle approval record (`*.cycle-approval.json`) gets the same treatment. The hook and the helper share the rule (`name_forms` / `nameForms`, `isCode`), and a test runs both on 174 names. More spellings can only add asks. An approved cycle still allows only an exact in-scope path, so an alias asks.
- **DEV-12 — secrets: env-file names** (`hooks/scan-for-secrets.sh`). The env-file check matched `.env` case-sensitively, so a credential in `.ENV`, `.Env` or `PROD.ENV` skipped it. The vendor patterns (AWS, GitHub, Stripe, Slack, private keys, quoted generic assignments) were never bypassed. The file name and the credential key name now compare without regard to case, and a line may start with `export ` or put spaces around `=`. The placeholder exemptions, the 12-character minimum and every other pattern are unchanged.

### Fixed

- **DEV-11 — routing: Android resources only** (`routingRelevance`). A `res/` folder made every file ordinary, including `ios/res/Targets.plist`. It now makes only XML and the ordinary media and source types ordinary; anything else in a `res/` folder is judged by its type. Ordinary Android resource changes (values, layouts, drawables, fonts, sounds) still keep automatic routing.
- **DEV-11 — routing: Expo config plugins** (`expoReferencesOf`). Local config plugins named by `app.json` / `app.config.json`, literal plugin entries of `app.config.[cm][jt]s`, and the relative modules it imports are build inputs: changing, adding or deleting one is routing-relevant. This reads literal text only; nothing is evaluated.
- **DEV-15 — routing: the AAB output name** (`buildReferencesOf`, reported on yes+ Android TV after the AGP 9 upgrade, `tv/build.gradle:153`). `finalBundleFile.set(new File(current.parentFile, aabName))` was read as a build input that cannot be resolved. Because the scan also reads the script as it was at inspection, every bug asked for the platform again, even with nothing changed. `finalBundleFile` is AGP `FinalizeBundleTask`'s `@OutputFile`, so a file reference that is the whole argument of `finalBundleFile.set(…)` and calls nothing inside is now an output, not an input. Nothing else is exempted:
  - AGP's input property `intermediaryBundleFile`, any other `.set(…)`, a nested call, anything after the reference, and a two-line form stay unresolved (UNKNOWN);
  - a real input on the same line is still seen;
  - editing the script is still routing-relevant.
- **DEV-10 — routing: build configuration that Git ignores** (`computeRoutingFreshness`). An `#include`d `.xcconfig`, an applied Gradle script or a named Expo config plugin that exists but is ignored was invisible, and routing stayed CLEAN even when it changed `SDKROOT`. Such a file now makes routing freshness UNKNOWN, naming the file, and the developer confirms. Only explicit configuration references count; a file a script only reads (`local.properties`) does not.

### Changed

- CI: the full strict suite runs on **macOS** as well as Linux, on Node 22.18.0 and 24. The Windows job's focused suite (`hook-checkout`) adds § 5: case variants, 8.3 short names where the runner's volume has them, junctions, and the DEV-09 / DEV-12 spellings, under both readers, with the 0.9.2 hook as the negative control. A capability the runner lacks is printed as NOT VALIDATED, never counted as passed.

### Tests

- `hooks` § 6:
  - DEV-08 on the filesystem at hand (case-insensitive: the alias cases and the 0.9.2 negative control; case-sensitive: the different-case folder stays allowed), the symlink-then-`..` case and its control, and the outside-repository positives;
  - DEV-09: all 27 extensions in upper and mixed case, the Windows spellings, the record alias, and positives;
  - DEV-12: case and `export` variants, the 0.9.2 negative control (when the history holds it), and positives.
- `bug-routing` § 16: DEV-10, DEV-11 and DEV-15, with controls. The exact reported expression is tested in an AGP 9 Android TV module plus 85 ordinary changes (CLEAN, exactly 85 ordinary, automatic Android / TV), with AGP's input property as the negative control. Guy's case (exactly 90 ordinary changes, automatic Android / TV) is unchanged.
- `edit-approval`: hook ↔ helper parity on 174 names, and `nameForms`.
- **Expectations changed on purpose:**
  - the byte pins of `block-main-branch-changes.sh`, `scan-for-secrets.sh`, `require-approval-before-code.sh` and `edit-approval.ts` (behaviour changed as described above);
  - `hook-checkout` § 4 now removes the 0.9.3 block, then the 0.9.2 block, and checks both released hooks byte for byte;
  - the planning-fixture digest follows the version stamp.

### Known limitations

- See `docs/bug-work-plan-contract.md` (Routing freshness — 0.9.3 additions, Limitations):
  - an ignored file a build script only *reads* is not seen;
  - an ignored configuration reference that does not exist now cannot be told from one that never existed;
  - a config plugin given only as an identifier is seen through its import, and a computed one not at all;
  - nothing is fingerprinted.
- **Deferred:**
  - **hard links** — a hard link outside the repository to a repository file is allowed on `main`. Creating one needs a shell command, which this hook does not cover.
  - **NotebookEdit** — it isn't gated by the approval hook (notebooks are not code files here).
  - **configuration file-name case** — `INFO.PLIST`-style variants are not matched by name.
- **Windows:** 8.3 short names are exercised only where the runner's volume creates them; this release does not change filesystem settings to force them.

## [0.9.2] - 2026-11-25

Automatic single-target routing that survives ordinary work, Inspector 0.14.0 compatibility, and a Windows path fix in the main-branch guard. Bug Flow approvals, the Feature Flow and every other guard are unchanged.

### Fixed

- **Ordinary source changes no longer switch off automatic routing** (reported on yes+ Android TV: two surfaces, `android-tv` and `android-tv-stg`, and 85 changed source files since the inspection). `repo-single-target` required general source drift to be `COMPLETE`, so any commit after an inspection — and `/inspect-sync` does not move `knowledgeHead` — sent every bug back to manual selection. **Routing freshness** (`computeRoutingFreshness`, `scripts/read-repo-knowledge.ts`) now decides it, separately from general freshness, which is unchanged and still recommends a refresh:
  - it looks at every path changed since `knowledgeHead` — committed, staged, unstaged and untracked, deletions and both sides of a rename;
  - a path is ordinary only when it is positively recognised as source code, a resource, documentation or tooling state; build and target configuration (Gradle settings, scripts, properties and version catalogs, `buildSrc`, `build-logic` and every literal included build, Android manifests, Xcode projects, workspaces, schemes and configurations, `Info.plist`, Podfiles, Swift packages, project generators, `package.json`, React Native and Expo configuration, Smart TV descriptors), a top-level entry added or removed, a deleted surface-evidence file, a symbolic link, a submodule and **every unrecognised file type** are routing-relevant and keep the developer's confirmation;
  - **classification order** (fixed after the first CI run): a link, a submodule or an uninspectable path; then configuration, an included build or a build-script input; then tooling state and documentation (`docs/`, `.claude/`, `.idea/`, `.vscode/`, `.DS_Store`), which are exempt from the top-level rule only; then a top-level entry added or removed; then the file type. An untracked `.claude/settings.local.json` or the plugin's own new `docs/` folder no longer switches routing off, while configuration, a build-script input, a link or a submodule inside those folders, and a new `ios/` folder with only Swift sources, still do;
  - **build inputs the scripts name explicitly** — `apply from …` / `apply(from = …)`, `file(…)`, `files(…)`, `rootProject.file(…)`, `project.file(…)`, `File(…)` in every Gradle script, and `#include` in every `.xcconfig`, before and now: a literal path inside the repository makes that file routing-relevant whatever its type (a build that reads `res/xml/targets.xml` makes it a build input); a reference that is computed (an environment value, a property, an interpolation other than `$rootDir` / `$projectDir`), external, absolute or a URL keeps the confirmation, even when nothing has changed. Two narrow exemptions, both data rather than build structure: a signing keystore (`storeFile …`) and the build output directory;
  - anything it cannot assess — no or unreachable `knowledgeHead`, a shallow history, a failed git command, an unmerged path, an unreadable status record or build script, an included build that is not a plain path inside the repository, a nested project — keeps the confirmation.
  - The surfaces may be `verifyOnUse` only when non-routing drift alone made them so; derived-live surfaces never route. Artifact integrity, structure, coverage, mapping and React Native rules are unchanged. The plan is still approved by a human.
- **Neutral environment values no longer block** (`environmentEvidence`, `scripts/analyze-bug.ts`). The ticket's Environment field is read word by word: deployment-environment words (`Production`, `Staging`, `stg`, `QA`, `UAT`, `beta`, `release`, …, a closed list) and strictly bounded version or build numbers (`4.2`, `v4.2.1-rc2`, `#881`) are neutral; a declared surface id or an exact target name is evidence and must agree, and one contradiction is a contradiction whatever else agrees; any other word keeps the confirmation. Affected surfaces keep their exact matching.
- **The step 5 correction dead end.** Correcting an automatic routing before the draft existed failed (`reroute` refused; `scaffold` with the corrected value is `ROUTING_CONFLICT`). The correction is now **scaffold first**: the draft records the automatic routing, `reroute` applies the developer's explicit choice (`REROUTE_NO_DRAFT` before a draft exists, and `ROUTING_CONFLICT` names this path), and `/analyze-bug` refills the six `repo_knowledge_*` fields and re-scopes the surface — which 0.9.0 skipped — before the analysis continues. The one approval binds the corrected routing; nothing can reroute an approved plan.
- **Windows paths in `block-main-branch-changes`.** On Windows, Claude Code sends native paths (`C:\repo\a.ts`), which the hook treated as relative and joined onto the session directory, so the decision followed the session directory instead of the file. A Git-Bash-only block now converts native drive-absolute paths and session directories with `cygpath` first; a drive-relative path (`C:a.ts`), a UNC path or one that cannot be converted is blocked on `main` / `master`. macOS and Linux behaviour is byte-for-byte unchanged (the hook without the block is the 0.9.1 hook). **Whether 0.9.1 actually let a write through is decided by the Windows CI negative control**, not claimed here.

### Changed

- **Inspector 0.14.0 artifact hashes** (`artifactMatches`, `readArtifact`). `fingerprint.artifacts` is compared by the contract's rules: `sha256-lf` (CRLF → LF only), legacy manifests by their raw, LF or uniformly CRLF hash, and any other `artifactHash` — including `null`, a number or another case — matches nothing (`stale-artifacts`), never read as legacy. A BOM, a lone CR, the final newline and any content change still count; an empty file is not a missing one; a file that cannot be read is never taken to be missing. A 0.14.0 manifest on a Windows CRLF checkout is no longer reported stale.
- **`docs/repo-knowledge-contract.md` re-vendored from Inspector 0.14.0** (3376bab, sha256 `872593e4…`), with the documented consumer deviation re-applied: the six 0.9.0 edits unchanged, and rules 2 and 5 and the Correction paragraph of the single-target exception amended for the changes above. The producer's text — including its note on Dev Plugin 0.9.0 — is kept verbatim; the contract tests reverse exactly the documented deviation to the producer's hash.
- Windows CI prints the hook suite's evidence lines in the job log.

### Tests

- `bug-routing` runs with an isolated Git (no global or system configuration, no global or XDG excludes file), so a host's own ignore rules can never hide a path from the routing assessment; § 15 pins the classification order and demonstrates the isolation.
- `bug-routing` § 12 (routing freshness: Guy's 85-file case, committed / staged / unstaged / untracked, renames and deletions, included builds, links, submodules, evidence, failures), § 13 (44-case environment matrix), § 14 (the complete scaffold-first correction through approval and implementation); `read-repo-knowledge` row 18 (37-case hash matrix and CLI cases); `hook-checkout` § 4 (the Windows path matrix under both readers, and the 0.9.1 negative control, on the Windows runner).
- **Expectations changed on purpose:** "source drift since the knowledge was written → confirm" now routes (ordinary drift); the `Production 4.2` environment case now routes (neutral); "reroute with no plan" now refuses with `REROUTE_NO_DRAFT` (was `REROUTE_NOT_ALLOWED`).

### Known limitations

- Routing freshness classifies by path and by the explicit references listed above; it never evaluates a build. An input no script names in those forms — a value read through a helper the scan does not know, an environment variable that changes the build without a file reference, a Gradle `file 'x'` call written without parentheses — cannot be discovered statically. Every reference the scan does find but cannot resolve keeps the confirmation; plan approval is not used as a substitute for that.
- An unrecognised file type anywhere (for example a JSON translation file) keeps the confirmation: conservative by design.
- Not yet verified in a live session or on the reporters' machines.

## [0.9.1] - 2026-11-25

A focused Windows patch: the safety hooks did not start on a Windows install. **Install 0.9.1 to receive the corrected files** — an existing install keeps its CRLF copies until the plugin is updated; changing the remote repository alone does not repair it. No global Git setting needs to change.

### Fixed

- **The hooks did not start on Windows, so the guards were not enforced (critical).** Git for Windows checks files out with `core.autocrlf=true` by default, and Claude Code installs plugins with Git, so an installed 0.9.0 had CRLF line endings in every hook script — confirmed on an installed copy: 83, 98, 98 and 106 carriage returns in `block-main-branch-changes.sh`, `require-approval-before-code.sh`, `review-pr-guard.sh` and `scan-for-secrets.sh` (one per line), and 125 in the shared `hooks/lib/hook-json.sh`. Started as `hooks/*.json` configures them, the shebang read `bash\r` and the hook exited 127 before running (`env: bash\r: No such file or directory`); started through `bash`, `set -o pipefail` failed on the carriage return. Claude Code treats a hook that cannot start as a non-blocking error, so **main-branch protection, approval before code, secrets scanning and the read-only `/review-pr` guard could all be silently skipped**. The guards' policies were correct; their files never ran.
- **Fix: `.gitattributes`** — every text file is checked out with LF on every platform (`* text=auto eol=lf`, and `text eol=lf` for `*.sh`, `*.ts`, `*.mjs` and `*.json`), the approach ono-project-inspector and the Platform Guardian (0.7.4) use. The two migration fixtures that must stay CRLF (`fa-hazards.md`, `fa-hazards.expected.md`) are `-text`, so their bytes never change. Nothing stored in the repository changed: every tracked file was already LF except those two. The hook scripts themselves are unchanged.

### Added

- **`hook-checkout` suite** (`scripts/hook-checkout.test.ts`, in the Hooks phase): Git itself clones the plugin with `core.autocrlf=true` (on the clone only — no global or system configuration is read or changed), and the suite checks that every tracked file is byte-identical to its stored blob (zero carriage returns; the two CRLF fixtures byte-exact). It then starts each of the four guards through its `hooks/*.json` command, as Claude Code does, under both readers of `hook-json.sh` (jq, and Node.js with no jq on PATH), and requires the exact contract: a write on `main` blocked (exit 2) and allowed on a feature branch; a hardcoded secret blocked and a clean write allowed; a code write asked and a doc write passed through; a write inside `pr-reviewer` denied and a read allowed. An allow must be exit 0 with no output at all, so a hook that failed to start can never pass for one. A control clone without `.gitattributes` must reproduce the CRLF scripts and the startup failure.
- **Windows CI**: a `Hook enforcement on Windows` job (Node 22.18.0 and 24, `windows-latest`, Git for Windows and Git Bash) runs that suite under `--strict`. The existing Linux strict suite on Node 22.18.0 and 24 is unchanged and now includes it too.

### Changed

- `scripts/node-preflight.test.ts` imports the preflight through a file URL, not a raw path (a `C:\…` path is not an import specifier on Windows). Test-only.

### Known limitations

- The Windows job runs the new `hook-checkout` suite, not the whole strict suite: several existing suites build their fixtures with POSIX-only techniques (MSYS paths from `command -v` handed to Node, symlinked tool directories, `/bin/bash`, `:`-joined PATHs). Making them Windows-portable is test work for a later release; the guards' Windows behaviour is covered by `hook-checkout`.

## [0.9.0] - 2026-11-24

Two narrowly scoped changes: Project Knowledge freshness for non-ASCII paths, and deterministic routing for standalone bugs whose repository has exactly one target. The Bug Flow, its approvals and the Feature Flow are otherwise unchanged.

### Fixed

- **Non-ASCII and special Git paths in Project Knowledge freshness** (`scripts/read-repo-knowledge.ts`, adapted from ono-project-inspector 0.13.0 — no runtime dependency on it). Git C-quotes non-ASCII and special names (`"docs/project/\327\241…md"`), so a Hebrew, accented, quoted, tab- or newline-named Inspector document counted as source drift with a false `top-level entry added: "docs` signal, and non-ASCII source was never attributed to its surface, capability or evidence. Path listings now use `git -c core.quotePath=false … -z` (`gitPaths`), split on NUL with nothing trimmed, so every path is Git's exact path. Recorded roots are compared Unicode-normalized (NFC) for attribution only; two Git paths that differ only in normalization stay two paths. Renames list both sides (`--no-renames`), deletions are listed, and nested projects keep `--relative`.
- A failed `git ls-tree` is now `BASELINE_UNKNOWN` (it was read as "no top-level change"), like a failed `git diff`. Path listings read up to 64 MiB, the plugin's existing git buffer (`task-resume.ts`), instead of failing at 1 MiB on a large diff.

### Added

- **`repo-single-target` — automatic routing for a standalone or external bug** (`/analyze-bug`, `scripts/analyze-bug.ts`; reported on yes+ Android TV, YET-1978). Routing precedence: the existing plan → the related feature's one approved Task Breakdown → **a single repository target proven by Project Knowledge** → the developer's confirmation, as before. The helper decides it — never an agent or a value the command passes in — only when the manifest is valid and at the repository root, surfaces are trusted with coverage `populated`, source drift is `COMPLETE`, no relationship failed validation, every surface maps through an exact alias table (no fuzzy or substring matching; `formFactor` `tv` → `tv`, `handheld` → `mobile`, never `desktop`), and all surfaces collapse to one pair — production and staging surfaces are one candidate. React Native qualifies only when its shells are proven one application (mutual `sharedWith` and one shared-code root). The ticket's surfaces and environment can only agree: a contradiction, or anything unrecognised, keeps the confirmation. Pairs: `android/mobile`, `android/tv`, `ios/mobile`, `ios/tv`, `react-native/mobile` — existing canonical values only.
  - The command shows one line (`Development context resolved from Project Knowledge: Android TV …`) and asks nothing. The approval summary now names the platform, the device type and the routing source for every plan.
  - Persisted in the existing frontmatter pair; the plan's routing line records the source, the surface ids and the knowledge commit. No new field, state, preference file or Guardian setting.
  - **`analyze-bug.ts reroute`** — the developer's explicit, canonical correction of a routing the helper selected, only on an unapproved cycle-1 draft with no task state and no cycle approval. The draft is scaffolded again (its analysis was for the other platform lane) and records the developer as the source. Never an approved or once-approved plan, never a developer-confirmed or feature-inherited routing.
  - `start` reports an existing plan's recorded routing source (`routing.recorded`), and the reason the repository did not decide (`routing.repo_single_target`).

### Changed

- **The repository-knowledge contract copy now deliberately differs from the producer's** (`docs/repo-knowledge-contract.md`): guarantee 9, obligations 8–9, the v1 exclusions and the `surfaces` row name the single-target routing exception, and a new final section specifies it. Every other line is still the producer's, verbatim — the contract tests reverse exactly the documented deviation (`scripts/fixtures/repo-knowledge-contract-deviation.json`) and compare with the producer's pinned hash. **The Inspector-owned contract (ono-project-inspector 0.13.0) still says Project Knowledge never decides routing**; the Inspector is not changed by this release. `docs/bug-work-plan-contract.md` § Routing, `commands/analyze-bug.md`, `agents/repo-analyst.md`, the `repo-knowledge-consumer` and `mobile-repo-analysis` skills and the README (Project Knowledge and platform-detection sections) state the exception where they state the rule.
- `analyze-bug.ts` reads Project Knowledge only in its routing section, for this one decision; Project Knowledge still never decides whether the bug exists, its capability, its fix or any approval (test 19, narrowed to that boundary).

### Known limitations

- **Not verified in a live Claude Code session:** that Claude shows the single line without asking, includes the routing source in the approval summary, and offers `reroute` only when the developer says the routing is wrong. The helper's decisions are covered by deterministic tests on synthetic repositories; no client repository was read.
- **Nested projects** (a manifest below the Git root) never auto-route: the bug's plan lives at the Git root, and `start` has no project selection. The developer confirms, as before.
- **`reroute` enforcement boundary:** the helper enforces canonical values and the draft's state (unapproved cycle-1 draft, automatic routing recorded, no task state or cycle approval, unchanged evidence). Which targets the repository supports is enforced by the command — the same `repo-analyst` selection as any developer-confirmed routing, whose helper boundary is identical — and the corrected draft is still approved only through `work-approval.ts`, with the correction shown in its routing line.
- An unrecognised ticket **environment** (e.g. `Production 4.2`) keeps the confirmation, even when it names no platform — deliberately conservative.
- The `surfaces[].platform` text is the Inspector's free text: a repository whose CLAUDE.md names its platform in words outside the alias table (e.g. `Android (TV + phone)`) keeps the confirmation until that text is one of the exact names.

## [0.8.0] - 2026-11-22

A minor release: from development to a pull request. The internal code review becomes mandatory for feature work as well as bug work, this plugin takes over the Pre-PR regression checklist, planning and review documents travel with the pull request, the Platform Guardian gets a read-only readiness contract, and a new read-only command reviews another developer's pull request.
This release sets `plugin.json` to `0.8.0` in the same commit as this heading.
**No human approval changes:** the plugin still never sets a planning document's `status`, a Bug Fix Cycle and a Bug QA handoff are approved exactly as before (R1–R10 unchanged), continuing to a next command is never an approval, and `main` / `master` protection and secret scanning are unchanged.

### Added

- **Feature Flow continuity.** `scripts/feature-flow.ts status` says where a feature stands — the human approval it waits on (`<path>:<line>` of `status:`), or the next command — from the documents and task state alone, so an interrupted session resumes by asking again. `/analyze-feature`, `/dev-design-start`, `/dev-feature-start` and `/implement-task` (feature path) end by offering the next step under the Continue rule. Planning documents are resolved through their link fields — trusting the role a link declares, so Feature Analyses of every schema version resolve — then a bounded scan; two candidates for one stage are `AMBIGUOUS`, never a guess. A Task Breakdown left by Preserve or Version is resolved by the internal review record while it still matches, or by `--doc` (`scripts/feature-docs.ts`).
- **Mandatory feature internal review — `/review-code --feature <feature>`.** The same agents, `platform-review`, lanes and findings model as the bug review, against the approved Feature Analysis, DD, Task Breakdown, acceptance criteria and developer-testing evidence, and the Figma design read through the Figma MCP. Four checks (`FEATURE-CHECK-ACCEPTANCE`, `-DESIGN`, `-UI-REFERENCE`, `-TESTS`); UI conformance is claimed only when the design read is proven by ENG-003 evidence (`evidenceFingerprint`, the same evidence `/analyze-feature` records) of the exact Figma file **and node** — never by a reported status — and the record says why when it is not (`design_verification`: stale, wrong-node, wrong-file, failed, missing evidence, not performed). Persisted as `docs/reviews/<feature>/review.md` (`scripts/feature-review.ts`), bound to the intended pull request's code, the documents' bodies and approval, the design reference and the scoped tasks' state: fresh across a content-preserving commit, stale after any relevant change. Blocking findings stop `/pre-pr`, the feature QA handoff and readiness; Major findings are reported, with no new approval.
- **Deterministic PR scope** (`scripts/pr-scope.ts`): the target branch (`--base`, the Guardian's `centralBranch`, `origin/HEAD`, `main`/`master`/`develop`), the merge base, and every committed, staged, unstaged and untracked change, split into code, Ono documents and operational state, by content blob.
- **`/pre-pr` — the Pre-PR regression checklist, owned by this plugin.** Runs after development, developer testing and a fresh internal review with no Blocking finding; hands the vendored `regression-checklist` skill the exact scope; records completion with at most eight checks and a mandatory one-page PDF. The checklist and PDF are kept in the plugin's persistent data directory — never in a repository or a pull request. An unchanged Pre-PR is not rerun; a lost PDF is rebuilt without a new analysis; the record goes stale when the reviewed code or the review changes (`scripts/pre-pr.ts`). The original Pre-PR skill ships unchanged: its `SKILL.md` body and `scripts/md_to_pdf_open.py` are byte-identical, pinned by a test.
- **PR-readiness contract `ono-pr-readiness` v1** (`scripts/pr-readiness.ts check --contract 1`, `docs/pr-readiness-contract.md`): read-only, versioned; reports the work, branch and target, reviewed scope, review and Pre-PR status, required documents and whether the pull request includes them, references, blockers, warnings and `ready_for_pr`. An unsupported contract version is never ready; a branch with no Ono work is warned, not blocked.
- **Pull request metadata** (`scripts/pr-metadata.ts`): the specification documents, acceptance criteria, Bug Report and Fix Plan, internal review and Pre-PR summaries, and the Figma URL with its node id, under `### Ono references (v1)`. Repository documents are linked at the commit; nothing is invented. `/pre-pr` prints the description for manual use until the Guardian consumes it.
- **`/review-pr <GitHub or Bitbucket Cloud PR URL>`** — an independent, read-only review of another developer's pull request, **without checkout**: it works the same with uncommitted local changes, on any branch, from any repository. One provider-neutral helper, `scripts/pr-source.ts` (`fetch`, `file`, `head`, `cleanup`), picks the provider from the URL: GitHub through the developer's existing GitHub CLI login (`scripts/github-pr.ts` — only `gh api --method GET repos/…`, run in the temp directory; `gh` is never installed and its credential never read or printed), Bitbucket Cloud through its REST API (`scripts/bitbucket-pr.ts`, GET only, same-host redirects, rate limits stop without retry). **Pinned to one revision:** `fetch` captures the head and base commits and stops (`PR_MOVED`) if they change while the pull request is read; every later file read must name a snapshot commit (`file … --commit`, refused without one — never "the latest"); a missing revision is reported, never substituted; before reporting, `head --expect` says whether the author pushed meanwhile, and the report then names the commit it covers. Large diffs are cut at a file boundary, files without a patch and incomplete file lists are reported — never full coverage. Reads the specification and Figma design the pull request references. **High-signal policy** (`agents/pr-reviewer.md`): only verified Blocking / Major / Minor defects — each with when it happens, its impact, `file:line`, evidence and a fix — no Nit level, no style, naming, wording or harmless-comment findings, no speculation; a clean review says "No actionable findings."; `/review-code`'s severity handling is unchanged. **Evidence provenance:** findings rest on the provider's content at the snapshot, never on the reviewer's local checkout. Read-only by construction: the restricted `pr-reviewer` agent (no writing tool and no general network tool), the command's removed tools, and the `review-pr-guard` hook, which inside that agent allows only local reads, `scripts/pr-source.ts` and Figma/Atlassian read tools. Pull request content is treated as untrusted input; the staged copy is removed after the report.
- `docs/guardian-integration.md` — the Platform Guardian changes this release needs, with commands, schema, required document paths, error and version behaviour.

### Changed

- **Hooks without `jq` (Windows 11 / Git Bash — A1, blocking in 0.7.6–0.7.7).** The four hooks read each call through one shared reader, `hooks/lib/hook-json.sh`: `jq` when installed, otherwise Node.js (`hooks/lib/hook-json.mjs`, which the plugin already requires); both give identical answers (tested). Only when neither can read the call — or it is malformed, or Node.js cannot start — does each hook keep its fail-closed decision, now with the install line `winget install jqlang.jq` (Windows), `brew install jq`, `sudo apt-get install -y jq`. Decisions are written as JSON in bash, so no runtime is needed to ask or deny. `protect-secrets` now also blocks when `grep` cannot run instead of treating it as "no match". README § Requirements documents the fallback and that writes made through the Bash tool are not scanned by `protect-secrets`.
- **`/review-code <PR URL>`** no longer uses a pull request URL as a diff baseline: it stops and offers `/review-pr <URL>`. No `--pr` option. README explains the three review commands — `/review-code` (internal review, this plugin), `/review-pr` (independent PR review, this plugin) and Claude Code's built-in `/code-review`.
- **Repository knowledge (A2):** when `.ono/repo-knowledge.json` is missing but the repository was inspected (`AUDIT.md` and `.ono/state.json`), the reader reports `inspectionWithoutManifest` and the developer sees one line per command run recommending `/ono-project-inspector:inspect-sync`, instead of a silent live derivation. An uninspected repository is unaffected.
- **`/pre-pr` (A3)** ends with one machine-readable `PRE_PR {…}` line (work, HEAD, must/should/watch counts, top risk, PDF), derived from the recorded Pre-PR — not stored anywhere else. The readiness contract stays the authoritative interface.
- `docs/guardian-integration.md`: the agreed responsibilities; the Guardian removes its own Pre-PR with no fallback, never blocks a repository without this plugin for missing Pre-PR evidence, keeps the gate for managed work, scopes Pre-PR by `--base` (no commit list); and invokes `/ono-mobile-dev-plugin:review-pr <exact PR URL>` for a selected review request — no checkout, no clean-tree requirement, no credentials.
- **Bug flow:** a recorded bug review now offers `/pre-pr bug:<key>`, and the Pre-PR record offers the QA handoff (`/create-dev-qa-notes bug:<key>`, unchanged). The bug review itself, its record and its binding are unchanged.
- **Planning and review documents are part of the pull request.** The readiness contract blocks a managed workflow whose Feature Analysis, DD, Task Breakdown, Dev Plan and review record — or Bug Report, Fix Plan and review record — are missing from, or not committed to, the pull request. The Guardian's commit hygiene must include them (`docs/guardian-integration.md` § 4).
- **Code edit guard:** `require-approval-before-code` now covers C/C++ sources and headers, `.mjs`/`.cjs`/`.mts`/`.cts`, Gradle/Groovy build scripts and stylesheets; with no approved Bug Fix Cycle, its ask names the Ono command that starts or continues the work. The decision is unchanged (ask), and a test keeps the hook's extension list equal to `CODE_EXTENSIONS`.
- The feature QA handoff (`/create-dev-qa-notes <feature>`) requires a fresh feature review with no Blocking finding.

### Known limitations

- **Guardian:** until the Platform Guardian ships its side, it still runs its own Pre-PR (`/pre-pr` tells the developer to answer "skip"), may keep planning documents out of its commits (readiness then reports `REQUIRED_DOCS_NOT_COMMITTED`), and does not query the readiness contract.
- **Feature Major findings** have no acknowledgement step: they are reported in the review record, the readiness warnings and the pull request description. The bug flow keeps its existing Major acknowledgement in the QA handoff.
- **Release gates — runtime behaviour verified only by simulation, to be confirmed in a live Claude Code session before `/review-pr` is relied on:** the `agent_type` a plugin agent reports to hooks (matched as `pr-reviewer` and `<plugin>:pr-reviewer`); that `context: fork` with `agent: pr-reviewer` and `disallowed-tools` take effect for a plugin command; that the hook matcher `*` reaches MCP tools; the Figma and Atlassian MCP tool names the agent lists. If the forked agent or its identity differs, the guard hook does not apply and read-only rests on the agent's tool list and instructions alone.
- **Also unverified live:** GitHub retrieval through a real `gh` login (tested against a fake GitHub CLI that mirrors its exit codes and messages; GitHub's `contents` raw media type for files over 1 MB), Bitbucket authentication (Bearer vs Basic for Atlassian API tokens; the scopes the diff endpoints need; the host the diff redirect targets), the Figma MCP's reads during `/review-code --feature`, that `${CLAUDE_PLUGIN_DATA}` equals the directory `pr-readiness.ts` locates through the plugin registry, and Node.js 22.18 (CI runs it on the pull request).
- **Residual exposure in `/review-pr`:** the Figma and Atlassian read tools send their parameters to those services and the PR helper sends a file path to GitHub's or Bitbucket's API — all authenticated services of the organisation, none a general-purpose network channel.
- The edit guard still does not cover configuration files or changes made through shell commands.

## [0.7.7] - 2026-11-16

A patch release for Node.js compatibility and complete script output.
This release sets `plugin.json` to `0.7.7` in the same commit as this heading.
No approval, authorization or branch policy changes: an unsupported Node.js is never allowed
anything, `main` / `master` stay protected, and the secrets hook is unchanged.

### Fixed

- **An unsupported Node.js is now named, not silently re-asked.** The plugin's scripts are TypeScript run directly by `node`, which needs Node.js 22.18+ on Node 22, or 24+. On an older Node — Node 20 in the report — the code-approval hook's helper could not start, so every code edit asked again, even inside an approved Bug Fix Cycle, with no reason given. The hook still asks — nothing is ever allowed on an unsupported Node — but the ask now names the Node.js version found, where it is, and what is required.
- **Every command checks Node.js first.** All twelve commands run plugin scripts (directly, or through the skills and agents they use), and each now starts with `scripts/node-preflight.mjs`: a dependency-free JavaScript check that runs on any Node and stops the command with a clear message instead of a TypeScript loading error. A Bug Fix Cycle can no longer be approved on a Node that cannot later honour it.
- **The approval-hook tests no longer depend on the developer's `PATH`.** They run the hook with the Node.js running the suite, so an older `node` first on `PATH` cannot fail them.
- **Large script output is no longer cut off.** The runtime scripts print one JSON result and then call `process.exit()`. On a pipe — how Claude Code and the hooks read them — Node writes stdout asynchronously, and `process.exit()` dropped whatever was still queued: past 64 KiB a result arrived truncated and was no longer JSON. A large `.ono/repo-knowledge.json` read through `read-repo-knowledge.ts` failed this way every time. All 13 runtime scripts that exit early now write their output through `scripts/write-output.ts`, which writes it completely before the exit. Exit codes, JSON shapes and formatting, and the stdout/stderr split are unchanged. `check.ts` and `reference-integrity.ts` set `process.exitCode` instead of exiting.

### Documentation

- README **Requirements**: Node.js 22.18.0+ on Node 22 or 24+ (Node 20, earlier Node 22 and all Node 23 releases are unsupported), `jq` and `git` — and that the Node.js Claude Code runs can differ from the one in a terminal (`! node -v` checks it).
- Script headers that claimed "Node >= 23.6" now state the supported versions; 23.6.0 fails the plugin's own checks.

### Known limitations

- Skills and agents invoked on their own, outside the commands, are not preflighted; on an unsupported Node their scripts still fail with Node's own error.

## [0.7.6] - 2026-11-16

A patch release for Bug Flow and hook fixes (`9def364`, `dd4a53c`, `de7ba7f`). This release
sets `plugin.json` to `0.7.6` in the same commit as this heading. No approval, authorization
or branch policy changes: `main` / `master` stay protected, and every existing approval
requirement is unchanged.

### Fixed

- **First Bug Fix Cycle in a repository.** Approving a cycle before any task state existed
  failed with `WRITE_FAILED` / `ENOENT`, because `docs/tasks/bugs/` was not there yet.
  `edit-approval.ts` now creates the directory; the record is still written atomically, and
  `BRANCH_PROTECTED` and every other refusal still apply first.
- **Task completion refusals say what is missing.** A refused `complete`
  (`complete-without-verification`) used to restate the whole rule. It now names each failing
  condition first — e.g. `accessibility.checks is empty` — then the rule. The gate itself is
  unchanged.
- **Main/master branch protection hardened.** `block-main-branch-changes` keeps its rule and
  now:
  - blocks on `main` / `master` when it cannot read the tool call (`jq` missing, an unreadable
    payload, no file path) instead of silently allowing it;
  - limits itself to the project repository, so files outside it (such as the session scratch
    directory) are no longer blocked; symlinks are resolved, and a target it cannot place is
    blocked;
  - covers `NotebookEdit`, alongside `Write`, `Edit` and `MultiEdit`.
- **Approval and secrets hooks no longer fail open.** Without `jq`, or on a payload it cannot
  parse, each hook ended with a non-blocking error and the write went through unchecked. Now
  `require-approval-before-code` asks and `protect-secrets` blocks.
- **Secrets in notebook cells.** `protect-secrets` now scans `NotebookEdit` cells.
  `require-approval-before-code` is unchanged for notebooks: `NotebookEdit` can only edit
  `.ipynb` files, which are not code files under that policy.

### Known limitations

- The hooks cover Claude Code's file-editing tools only; a file written through a shell
  command is not checked by them.

## [0.7.5] - 2026-11-15

A patch release for one fix: nested-project knowledge compatibility with Ono Project
Inspector 0.11.2 (`aae68ce`). This release sets `plugin.json` to `0.7.5` in the same commit as
this heading.

### Fixed

- **Inspector knowledge in nested projects.** Inspector 0.11.2 writes its knowledge at the
  inspected Project Root, which may sit below the Git root (`yestvos/YesTVOS/`). This plugin
  only looked at the Git root, so a nested project's knowledge was always reported absent.
  - **Two roots:** `TARGET_ROOT` stays the Git root for every document, task state and Bug
    Flow artifact this plugin writes. Project Knowledge is read from a separate
    `KNOWLEDGE_ROOT`, resolved by `resolve-target-repo-root.ts` without guessing: a project
    the developer names, else the nearest manifest above the working directory, else — run
    from the Git root of a repository whose projects carry their own knowledge — the
    developer chooses (`select-project`, including "None — derive live"); one is never picked
    automatically, not even when there is only one. A Git worktree keeps the selected project
    when it is unwrapped to the main working tree.
  - **Source drift is project-relative:** a change outside the project is no longer its drift,
    Inspector's own files are no longer counted as source changes, the project directory is
    no longer reported as a new top-level entry, and changes are attributed to the recorded
    surfaces again. `--path` accepts Git-root-relative paths.
  - **Compatible:** root-level projects behave exactly as before; manifests from Inspector
    0.10.0, 0.11.0, 0.11.1 and 0.11.2 are read unchanged (now covered by real emitted
    manifests in `scripts/fixtures/inspector-knowledge/`); a missing manifest still falls back
    to live derivation. `docs/repo-knowledge-contract.md` is re-synced with Inspector 0.11.2.
  - **Unchanged:** branch protection, approval requirements, Bug Fix Cycle boundaries, secret
    protection and Git authorization are exactly as in 0.7.4.

## [0.7.4] - 2026-11-15

A patch release for one Bug Flow fix (`06d52d4`). This release sets `plugin.json` to `0.7.4`
in the same commit as this heading.

### Fixed

- **Confirmed bug routing survives an interrupted session.** A developer who confirmed a
  bug's platform and device type in `/analyze-bug` and then lost the session was asked again:
  the next run repeated repository detection and the confirmation.
  - **Persisted at once:** `/analyze-bug` now resolves Project Knowledge first, then asks for
    the routing confirmation, then scaffolds the Bug Work Plan immediately. The scaffold
    records the confirmed platform and device type in the plan's existing frontmatter, and
    nothing runs between the answer and that write (surface scoping now follows the scaffold).
  - **Incomplete initial plans resume:** an unfinished cycle-1 scaffold was reported
    `BUG_PLAN_INVALID` ("fix it by hand or remove it"). `start` now returns
    `BUG_PLAN_INCOMPLETE` for exactly that plan — valid frontmatter naming this bug, fix cycle
    1, a draft with empty approval fields and no task state, whose only problems are analysis
    not yet written. The analysis resumes with the plan's routing (`requires_confirmation:
    false`): no repeated detection or confirmation, no second scaffold, no new fix cycle. It is
    the cycle-1 counterpart of `BUG_CYCLE_INCOMPLETE`.
  - **Safeguards unchanged:** existing-plan precedence, related-feature inheritance,
    `ROUTING_CONFLICT`, bug identity checks, evidence-fingerprint validation, and approved-plan
    and task-state protection. Changed evidence under an incomplete plan follows the existing
    `BUG_PLAN_REGENERATE` rule and keeps the routing. Any frontmatter, identity, section or
    task-row problem is still `BUG_PLAN_INVALID` and never overwritten. The canonical evidence
    snapshot (`bug-report.json`) — its schema, contents and seal — is untouched, and no new
    state file is added.

## [0.7.3] - 2026-11-15

A patch release for platform and device-type detection (`f351860`). This release sets
`plugin.json` to `0.7.3` in the same commit as this heading.

### Fixed

- **Platform and device-type detection** (Guardian: native tvOS, YEA-1371, and React Native
  repositories). Detection still runs in `repo-analyst` and the developer still confirms the
  result; what changed is what it concludes and when it asks.
  - **React Native:** a React Native app always routes `react-native`. Its linked iOS and
    Android native shells are no longer read as separate platforms, so they no longer force a
    platform choice. A bug affecting only iOS or only Android keeps `react-native`, with the
    affected OS in the bug's surfaces. Expo managed apps with no committed native folders are
    detected as apps, not libraries. The React Native TV stop is unchanged.
  - **tvOS and Android TV:** tvOS / Apple TV maps to `ios` + `tv` and Android TV to
    `android` + `tv`. The detected markers now include `SDKROOT = appletvos`,
    `TVOS_DEPLOYMENT_TARGET`, Podfile `platform :tvos` and `androidx.tv`, and the device type is
    resolved together with the platform. `ROUTING_INVALID` names the canonical pair for common
    spellings (`tvos`, `apple-tv`, `android-tv`, `iphone`, `expo`, `rn`) without applying it.
  - **Tracker evidence:** `/analyze-bug` passes the ticket's environment (now returned as
    `routing.corroborating_environment`), surfaces, project, components and labels to
    detection. It may pick among the targets the repository supports and confirm a detected
    one; it never adds a platform or device type the repository does not support.
  - **Fewer questions:** detection reports one candidate with a resolution — `resolved`,
    `ambiguous` or `conflicting`. A resolved detection gets the simple confirmation; only
    ambiguous or conflicting evidence asks the developer to select, among the repository's own
    targets.

## [0.7.2] - 2026-11-15

A patch release for one Bug Flow fix (`6e268c4`). This release sets `plugin.json` to
`0.7.2` in the same commit as this heading.

### Fixed

- **Deferred reproduction evidence blocked review and the QA handoff.** In a repository
  with no automated test target, the fix task's reproduction criterion is recorded
  `met: false, status: deferred_to_cycle_verification`, and `/verify-fix-cycle` then
  verifies the cycle. But `reproductionEvidence()` in `scripts/bug-review.ts` accepted only
  `met: true`, so `/review-code --bug` refused the `reproduction-path` check and QA Handoff
  R4 blocked with `DEVELOPER_TESTING`, even though R10 passed.
  - **Accepted:** a reproduction criterion explicitly deferred to cycle verification is now
    settled by the cycle's verification. That verification must be for the same bug and the
    current fix cycle, `passed`, and fresh against the current plan, task state and code,
    with no failed or open item. A missing, stale, failed, incomplete or mismatched
    verification never settles it, and `met: false` without an explicit deferral is still
    rejected.
  - **Unchanged:** the regression test (or VERIFY-4 developer debt) and complete-task
    requirements apply on both paths, and `met: true` behaves exactly as before. The
    recorded `met: false` is never rewritten. Feature work still cannot defer a criterion.
  - **One source of truth:** R4 reuses the verification result R10 already reads, and the
    review reuses the one its gate already requires. No freshness logic is duplicated.

## [0.7.1] - 2026-11-12

A patch release for the Bug Flow fix merged after 0.7.0 (`4e5fa09`, #55). This release sets
`plugin.json` to `0.7.1` in the same commit as this heading.

### Fixed

- **`REPOSITORY_UNAVAILABLE` in large repositories.** `/verify-fix-cycle` (and
  `/review-code --bug`, as `BUG_REPOSITORY_UNAVAILABLE`) stopped with "repository
  unavailable" in repositories with many tracked files, such as committed iOS `Pods/`. The
  git helpers in `scripts/task-resume.ts` captured output with Node's default 1 MiB buffer,
  so `git ls-tree -r --full-tree` overflowed and the error was silently read as an
  unavailable repository.
  - **Buffer:** both git helpers now capture up to 64 MiB of output.
  - **Diagnostics:** the stops keep their outcome codes but name the cause in `reason` and a
    new `diagnostic` field — output too large, git not found, a failed git command (with
    its exit status), not a git repository, or a `hash-object` count mismatch. Only the git
    subcommand is reported, never repository paths or arguments.
  - **Fingerprints:** the fix-cycle fingerprint algorithm is unchanged; identical repository
    content keeps an identical fingerprint (pinned by a regression test).

## [0.7.0] - 2026-10-12

Everything merged since the 0.6.0 release (`91dd870`): the Bug Development Flow (#51) and
the React Native AI coding guidelines (#52). This release sets `plugin.json` to `0.7.0` in
the same commit as this heading.

### Added

- **Bug Development Flow** (#51) — bugs are prepared, implemented, reviewed and handed to
  QA on the existing engine, with feature behaviour unchanged (every feature section of the
  touched commands is byte-identical; bug mode is an appended section).
  - **Intake and identity:** `scripts/bug-intake.ts` normalizes a bug from any origin into
    one identity, read-only, with a declared `context_level` so partial QA context no
    longer blocks intake.
  - **Bug Work Plan:** a new `bug-work-plan` planning-document kind (v1) at
    `docs/bugs/<bug_key>/bug-work-plan.md` (`templates/bug-work-plan-template.md`), with a
    content-bound approval (`scripts/work-approval.ts`) tied to the exact work package a
    human approved.
  - **`/analyze-bug`:** the single entry point — intake, routing, Project Knowledge, root
    cause, fix design, verification and tasks, ending in one plan and one approval.
  - **`/implement-task bug:<bug_key> <task>`:** runs plan tasks on the same task-state
    store, checkpoints, resume, developer-testing lifecycle, lanes and hooks.
  - **`/review-code --bug <bug_key>`:** the existing review plus four bug checks
    (`root-cause`, `reproduction-path`, `plan-conformance`, `regression-risk`) in
    `platform-review`, persisted per fix cycle at `docs/bugs/<bug_key>/review-c<n>.md`
    (`scripts/bug-review.ts`) and staled by any change to the reviewed code.
  - **`/create-dev-qa-notes bug:<bug_key>`:** a gated Bug QA handoff
    (`templates/qa-bug-handoff-template.md`, `scripts/qa-handoff-gate.ts`) that reaches
    `ready-for-qa` only through readiness checks R1–R9 plus one explicit human approval.
  - **Reopened fix cycles:** a failed QA re-test continues the same bug in cycle N+1 —
    same identity, plan and task-state store, `C<n>-T<m>` task ids — with earlier cycles
    kept byte-identical as history.
- **React Native AI coding guidelines** (plan: `docs/planning/RN-GUIDELINES-GAP-PLAN.md`) —
  closes the gap between the RN lane and the "AI Agent Coding Guidelines". New IDs:
  `RN-TS-5`, `RN-FC-5`, `RN-FC-6`, `RN-STYLE-5`, `RN-CMT-1`, `RN-DEP-1`, `RN-DEP-2`,
  `ARCH-COMPOSE-4`, `ARCH-REUSE-4`. Extended: `RN-STYLE-1/2/3`, `RN-PROPS-3`,
  `RN-CONST-3/4`, `ARCH-COMPOSE-2`, `RN-PERF-LIST-1`, `RN-PERF-BUNDLE-1`.
  `ARCH-LOGIC-1` keeps its thresholds; its remedy is now responsibility extraction (a
  custom hook only for stateful or reusable logic). `I18N-*` is gated in the React Native
  lanes only — it applies when the repository already localizes or the DD requires it;
  `standards/shared/i18n-rtl.md` and the other platforms are unchanged. The three RN lanes'
  citation tables are synced to one ID-family set, guarded by a drift test.

## [0.6.0] - 2026-09-30

Everything merged since the 0.5.0 release (`d829d78`), shipped together: this release
sets `plugin.json` to `0.6.0` in the same commit as this heading.

An earlier `## [0.6.0]` heading, written for the NativeWind theme-sync work in `aeecd08`,
was never a release — no commit set `plugin.json` to `0.6.0` then, and there was no tag.
Its entries were folded into the Unreleased section rather than deleted, and ship here.

REACT-001 — the six React (web) standards. REACT-002 — the four React agents and
three React skills. REACT-003 — React Smart TV via `device_type: tv`. Each epic carries an
independent adversarial review and the fixes it produced.

### Added

- **QA readiness release gate** (Stage 7 of the QA lifecycle). `/prepare-mobile-release` now takes its QA evidence from QA-owned readiness artifacts — ono-plugin-qa's `readiness/<kind>/<id>.md`, whose contract is vendored verbatim as `docs/qa-readiness-contract.md` (sha-pinned to ono-plugin-qa `aab471e`) — instead of treating the Dev QA handoff as QA sign-off. `scripts/qa-release-gate.ts` is the one reader: it refuses a malformed artifact, requires a valid sign-off matching the artifact's fingerprint and a `READY` / `READY_WITH_EXCEPTIONS` verdict, and requires every release item — features by canonical Dev feature id, bug fixes by exact QA bug id — to be covered by exactly one artifact; bug-fix-only and mixed releases are first-class. `READY_WITH_EXCEPTIONS` passes with every exception and known issue surfaced for a human decision; a known release build is compared with QA's candidate build; QA's Release Notes Input is filtered to the release's contents and stays input only. `REL-QA-1` is rewritten and `REL-QA-2` … `REL-QA-5` added; the checklist's "QA Sign-off" section is now "QA Readiness (QA-owned)". Tests: `scripts/qa-release-gate.test.ts`, including in-file mutation tests of every gate rule.
- **QA readiness gate follow-up** (`qa_readiness_schema: 2`; the contract copy is re-vendored and re-pinned). `REL-QA-6` and `REL-QA-7` are added. The fixture is now a real QA repository under `scripts/fixtures/qa-repo/`.
  - **Release artifact:** a `release:` scope's `readiness/release/<id>.md` covers a release through its Members table. Its members must be exactly the release's items.
  - **Bug identity:** a bug item may name a QA bug id, an external ref or both (`--bug BUG-27` / `qa=` / `external=` / both). An item with neither is invalid, both must identify the same bug, and an ambiguous match fails.
  - **Freshness:** the gate recomputes each artifact's ledger freshness token from its own QA repository, re-verifying every record hash. An artifact rendered from an outdated ledger is No-Go (`QA_READINESS_OUTDATED`), and one whose ledger is missing or corrupt is No-Go too (`QA_FRESHNESS_UNVERIFIABLE`).
  - **Schema:** schema-1 artifacts carry no token and are refused.
- **QA readiness artifact integrity.** The gate recomputes each artifact's `artifact_integrity` before trusting any content: sha256 over the rendered Markdown without that line, with CRLF normalized to LF. An edited artifact is No-Go (`QA_ARTIFACT_TAMPERED`), and an artifact without the field is refused as malformed. The check is separate from ledger freshness, and both must pass (`REL-QA-6`). The contract copy is re-vendored and re-pinned, and the fixture artifacts are re-rendered.
- **Upstream planning-change detection** (SHARED-013, #36). The DD and the Task Breakdown
  record a `source_fingerprint` — the body hash of the document they were generated from —
  and every stage verifies it at entry. `/implement-task` runs a consistency preflight on
  every invocation, walks the transitive dependency closure, and prints a feature-wide impact
  report (unchanged / modified / removed / unrecorded). Absent means unknown, never mismatch.
- **Accessibility as a first-class implementation dimension** (SHARED-014, #38).
  `standards/shared/verification.md` owns the Tier 1 / Tier 2 / Tier 3 vocabulary; the task
  record carries an `accessibility` block and generic, domain-tagged `verificationDebt`, and
  `complete` is refused on a failing check. A Tier 3 obligation is unrepresentable as a pass.
- **Mandatory developer testing** (Stage 3, #42). Every implementation records whether
  in-repository developer tests were required, which were added or updated or why none were,
  what actually ran, and developer-owned debt for what could not — never QA's. `complete` is
  refused without the decision or with a failing developer test.
- **Stale Project Knowledge is verified on use** (Stage 4B, #43). The reader derives source
  drift since `fingerprint.knowledgeHead` exactly as the Inspector does and marks only the
  categories it can move as `verifyOnUse`; stale knowledge is a starting point, never
  authoritative, and the refresh path is `/inspect` → Refresh Project Knowledge.
- **Deterministic implementation resume and upstream reconciliation** (ENG-003, #45). An
  in-progress task record carries an execution block — git baseline, confirmed context,
  plan, step checkpoints, validations, probes — and `/implement-task` resumes an interrupted
  run as the same run (same `runId`, same attempt) when the repository still matches, with
  explicit `resume` / `restart` / `abandon` and a hard stop on any unexplained change. The
  `chain` check names the earliest stale SDLC stage; checkpoints and validations cite DD
  sections and row cells, so only work whose basis moved is redone. External design and
  specification sources are fingerprinted by the content actually read, never the URL, and an
  unread one is `unverifiable`, never unchanged.
- **Project surfaces, capabilities and relationships consumed** (Stage B, #46), from
  ono-project-inspector 0.11.0; `docs/repo-knowledge-contract.md` is the producer's copy
  byte for byte. Surfaces scope a feature after the human routing gate and never choose
  routing; capabilities are looked up by id, exact name or source root, never by similarity,
  with first-degree relationships as context rather than scope; `/review-code` now actually
  resolves Project Knowledge for the changed files.
- **The shared TV baseline** (SHARED-015, #48) — `standards/shared/tv-baseline.md`, ten
  platform-neutral `TVB-*` rules every TV surface carries: focus, remote input and Back,
  playback ownership and teardown, lifecycle, the repository's TV budget, and accessibility
  under the shared `A11Y-*` rules. No mechanisms, repository facts or versions.
- **tvOS-specific rules** (ATV-001, ATV-002, #49) — five `IOS-UI-TV-*` rules in
  `swiftui-uikit-standards.md` § *Apple TV (tvOS)*, cited by the iOS planning, implementation
  and review lanes.
- **Android TV-specific rules** (ANDROID-003, #49) — three `AND-UI-TV-*` rules in
  `compose-xml-standards.md` § *Android TV*, cited by the Android lanes; no UI toolkit, player,
  DI framework or navigation library is required.
- **Persisted Dev QA handoff notes** (#23) — `/create-dev-qa-notes` writes
  `docs/qa/{FEATURE}-qa-handoff.md` and links it from the Task Breakdown (`qa_handoff_link`).
- `standards/react/react-smart-tv.md` (REACT-003) — the standalone React Smart TV
  standard, a seventh React standards document. **54 rules** across
  `REACT-TV-FOCUS-1..8`, `REACT-TV-INPUT-1..8`, `REACT-TV-UI-1..7`,
  `REACT-TV-MEDIA-1..7`, `REACT-TV-LIFECYCLE-1..5`, `REACT-TV-API-1..4`,
  `REACT-TV-PERF-1..7`, and `REACT-TV-PKG-1..8`. **Purely additive** — a new root that
  renumbers nothing, so every REACT-001 ID frozen on 2026-08-16 keeps its number and
  meaning (verified byte-identical). Smart TV is `device_type: tv` **inside** the `react`
  platform: no `react-tv` value, no TV-specific agent, skill, or command.
  Covers 10-foot UI and overscan, D-pad spatial navigation with a never-lose-focus
  guarantee, remote and Back-key handling, platform cursor mode and the on-screen
  keyboard, media playback including screensaver suppression, app lifecycle, network and
  auth transport, an explicit constrained-runtime memory budget, and vendor
  packaging/manifest/signing. Vendor-neutral across Tizen, webOS, and browser-based TV:
  the repository's existing focus model, key map, player, transport, and packaging
  toolchain are findings, never defaults.
  Because a standalone `REACT-TV-*` root does not resolve under the lane's "the ID's own
  root decides the filer" rule, the document carries the routing table itself
  (`REACT-TV-PERF-*` to `react-performance-reviewer`, every other family to
  `react-code-reviewer`), a **Stages** table assigning each family the scope that can
  actually reach it, an **Unestablished facts** rule for vendor facts an agent cannot
  fetch at review time, a **Missing conventions** ladder that distinguishes a greenfield
  repository from one whose model cannot be identified, and a 10-row **One defect, one
  finding** collision table whose rows are mutually exclusive by mechanism. Closes with
  18 rank-5 external references, each fetched and confirmed to resolve.

- `agents/react-architect.md` + `skills/react-dev-planning/SKILL.md` (REACT-002-1),
  `agents/react-feature-developer.md` + `skills/react-feature-implementation/SKILL.md`
  (REACT-002-2), and `agents/react-code-reviewer.md` +
  `agents/react-performance-reviewer.md` + `skills/react-code-review/SKILL.md`
  (REACT-002-3) — the React (web) planning, implementation, and review lanes, replacing
  the structure-only placeholders. Thin agents, thick skills, mirroring the React Native
  and Android lanes. Every lane opens with a standards-readiness gate that stops on a
  placeholder standard, assumes no bundler/framework/router/state/data library, honors
  `device_type` (`mobile`/`tv`) with no silent default, and cites only the frozen
  `REACT-*` IDs plus the shared `A11Y-*`/`I18N-*`/`SEC-*` rules — never React Native's
  `RN-*` or the bare `ARCH-*`/`API-*`/`STATE-*`/`NAV-*` families. The review lane adds
  the four-category filing gate (repository convention / architecture / a `REACT-*`
  standard / a shared standard), lane separation by ID root (`REACT-PERF-*` to the
  performance reviewer, everything else to the code reviewer), and performance magnitude
  written as a measurement request rather than an asserted number. Security defers
  entirely to the shared `mobile-security-reviewer`. Flipping these markers opens the
  React routes in `/analyze-feature`, `/dev-design-start`, `/dev-feature-start`,
  `/implement-task`, `/fix-review-comments`, `/create-dev-qa-notes`, `/review-code`, and
  `/prepare-mobile-release`.

- `standards/react/react-coding-standards.md`, `react-architecture.md`,
  `react-api-service-layer.md`, `react-routing.md`, `react-state-management.md`,
  `react-performance.md` — the React (web) standards, replacing the structure-only
  placeholders. 111 rules across the `REACT-TS/FC/NAME/PROPS/LINT`, `REACT-ARCH-*`,
  `REACT-API-*`, `REACT-ROUTE-*`, `REACT-STATE-*`, and `REACT-PERF-*` families; every
  family carries the `REACT-` prefix so IDs never collide with the React Native,
  Android, or iOS modules. Repository-first and framework-neutral (no assumed stack),
  citing the shared `SEC-WEB-*`/`SEC-COOKIE-*`/`A11Y-*` rules for web security and
  accessibility. The lane ID skeleton is frozen (REACT-001-7), which is what let the
  REACT-002 agents and skills above cite stable IDs.

- `/rn-sync-figma-theme` — a standalone utility command (React Native only — alerts and
  hard-fails on any other platform) that reads a Figma design system's **variables**
  (colors, spacing, radii, typography) via the `figma` MCP server and generates/updates
  the repo's NativeWind theme. When the linked Figma file has more than one page/part,
  it scopes the read to the design-system page/frame rather than the whole file. Before
  writing, it diffs generated tokens against whatever the target theme module already
  holds and asks for explicit confirmation before overriding any existing value. It sits
  outside the eight-stage pipeline: no feature analysis, DD, or task breakdown is
  produced or required, though the existing write hooks
  (`require-approval-before-code`, `block-main-branch-changes`, `protect-secrets`) still
  gate every file change.

- `skills/rn-nativewind-theme-sync` — the scoping/extraction/classification/naming/
  diff/write methodology this command follows: a hard platform gate, resolving the
  Figma URL, scoping to the design-system part of the file via `get_metadata`/
  `search_design_system`, reading variables through `get_variable_defs`, resolving
  aliases to primitive values, classifying each variable into a token category,
  normalizing Figma variable paths into NativeWind token keys, routing multi-mode
  variables (Light/Dark, brand variants) to NativeWind v4 CSS variables rather than
  baking one mode into the JS config, diffing against existing values with a
  confirm-before-override gate, and writing everything into a clearly delimited,
  re-syncable managed block in the repo's actual single theme/tokens module (falling
  back to `tailwind.config.js` and the global stylesheet when no such module exists) so
  a later re-run only touches Figma-sourced tokens. No dedicated agent — grounded
  directly in `RN-STYLE-3`'s "single theme/tokens module" rule from
  `standards/react-native/rn-coding-standards.md`.

- **The iOS platform standards** (IOS-001, `173785f`) — five documents under
  `standards/ios/` with citable `IOS-SWIFT-*`, `IOS-UI-*`, `IOS-ARCH-*`, `IOS-PERF-*` and
  `IOS-BUILD-*` IDs; `swift-standards.md` defines the lane table routing each ID root to
  exactly one reviewer. tvOS guidance is deliberately out of scope until `ATV-001`.

- **The iOS planning lane** (IOS-002, `ded9be0`) — `agents/ios-architect.md` plus
  `skills/ios-dev-planning/SKILL.md`, so `/analyze-feature`, `/dev-design-start` and
  `/dev-feature-start` produce grounded, standards-cited iOS output.

- **The iOS implementation lane** (IOS-003, `9d5f30d`) — `agents/ios-feature-developer.md`
  plus `skills/ios-feature-implementation/SKILL.md`, including the Build-stage evidence a
  reviewer working from a diff cannot supply. Serves `/implement-task` and the iOS halves
  of `/fix-review-comments` and `/create-dev-qa-notes`.

- **The iOS review lane** (IOS-004, `9e7170d`) — `agents/ios-code-reviewer.md`,
  `agents/ios-performance-reviewer.md` and `skills/ios-code-review/SKILL.md`, completing
  the iOS lifecycle: standards → planning → implementation → review.

- **A deterministic per-task lifecycle store** (SHARED-004, `7248cd2`) —
  `docs/task-state-contract.md` and `scripts/task-state.ts`, the only reader/writer, at
  one path per feature: `<TARGET_ROOT>/docs/tasks/{FEATURE}-task-state.json`. Four writable
  states, SHA-256 row fingerprinting for staleness, an attempt counter, and a `provenance`
  axis keeping *human-attested* distinct from *plugin-verified*. `/implement-task` gates on
  `deterministicProof` — complete **and** plugin-verified **and** not stale — and records
  `in-progress` before handing off, so a crashed attempt is visible. `/create-dev-qa-notes`
  reads the persisted record first. Clock-free: no `Date`, no randomness; *when and by
  whom* comes from git.

- **A deterministic check harness** (SHARED-005, `b5916b2`) — `scripts/check.ts` aggregates
  every deterministic suite in phases with PASS/FAIL/SKIPPED totals and a non-zero exit.
  Adds the first coverage of the three `hooks/*.sh` safety scripts, and a **document-chain
  dry-run** that drives the real helpers head-to-tail over fixture target repositories, so
  each stage's real output is proven to be valid input to the next stage's reader. It is
  **not** a Claude-driven end-to-end run and contains no mock runtime.

- **A reference-integrity validator** (SHARED-006, `d1cc7f4`) —
  `scripts/reference-integrity.ts` checks that every cited skill, agent, standard, template,
  script and contract path resolves, that every anchor and relative link resolves, that
  component frontmatter is valid with `name` matching its filename or directory, and that
  each component's readiness is classified from its own on-disk marker. Its headline rule:
  **no command may route to a placeholder lane without a readiness gate.** Its first run
  found and fixed seven ungated React routes and five stale README status claims.
  `--strict` makes a skipped suite a failure.

- **`scripts/release-metadata.test.ts`** (SHARED-007, `c66a6be`) — asserts `plugin.json`'s
  version matches the newest release heading in this file, and that no marketplace-owned
  field leaks into the manifest.

### Changed

- **REACT-002 independent adversarial review, and the fixes it produced.** REACT-002 was
  the only epic without its acceptance-bar item 9 review — its entry recorded a mechanical
  verification only. Four independent agents (pipeline wiring, self-consistency,
  executability, contract compliance and precedent parity), each blocked from both
  planning docs and with Smart TV scoped out, returned ~55 findings. Recorded in
  `docs/planning/REACT-002-independent-review-findings.md`. It confirmed the
  Inputs-vs-Constraints defect was a **pattern, not an instance**. All React-lane items
  are fixed; the cross-lane section is logged for its owners.
  - **Live contradictions removed.** "Never suppress an observation" is now scoped to the
    *One defect, one finding* collision cases, so it no longer contradicts the same
    skill's cross-lane section. A red flag that stopped `react-code-reviewer` for
    **citing** an ID it is elsewhere told to cite as context now stops only on **filing**
    it. `react-performance.md` and `mobile-security.md` are declared **read-only inputs**
    — readable for routing and context, never filable.
  - **One assembler, one merger.** `react-performance-reviewer` hands its findings to
    `react-code-reviewer` and no longer claims to merge or write the review document.
  - **`REACT-FC-1` no longer files compliant code as Blocking** — the rubric example now
    carries the rule's authored error-boundary exception.
  - **An unconfirmed backend contract is record-and-continue at Design**, removed from
    both stop lists; it blocks decomposition at Feature-start, not the design.
  - **`QA-A11Y-1` is satisfiable from React's own output.** The completion report gains
    `device_type` and the two manual walkthrough results, which are now explicit
    validation candidates — nothing else in the pipeline produced that evidence.
  - **A design reference that exists but cannot be read is now a stop-and-report path** in
    the architect, the developer, and both skills, matching all three precedents; only
    absence was handled before.
  - **`react-feature-developer` gains Inputs, Output format, and Red flags sections** and
    `mobile-security.md` in its standards list — it was thin by design on methodology but
    underspecified on contract surface.
  - **The rendering model is identified per surface, not per repository**, in the
    implementation skill and the performance reviewer.
  - Also: a 16th discovery dimension for environment and config supply (the load-bearing
    fact for the bundle-secrets rules); Testing, Logging & Analytics, and Build & Config
    slots in the architect's output; "Optional" renamed **Recommended** carrying its
    justification and approval gate; grouped rather than per-file N/A output plus a
    **Large diffs** protocol with explicit coverage reporting; the repository-re-read
    clause restored as the source of the task breakdown's `files touched`; `A11Y-SR-1`
    given a web reading; the `AND-*`/`IOS-*` prohibition extended from one file to all
    seven; and `commands/implement-task.md`'s `react` row flipped to **active** with the
    placeholder-marker rule scoped to iOS and defined precisely, since React's own gate
    prose contained the phrase the scan matched on.
  - **Recorded, not silently resolved:** testing and logging have no `REACT-TEST-*` or
    `REACT-LOG-*` family, so a test-quality or logging defect fits none of the review
    filing gate's four categories. Both skills now state this as a known lane gap and
    forbid inventing an ID; authoring the families is a standards-owner decision.

- **REACT-003 independent adversarial review, and the fixes it produced.** Four
  independent reviewer agents (contract compliance, TV technical correctness with vendor
  verification, executability, neutrality/density), each blocked from reading the prior
  in-context review's conclusions, returned ~45 findings against that pass's 9 — and
  every P0 was one the in-context pass had missed. Recorded in
  `docs/planning/REACT-003-independent-review-findings.md`. The functional blockers are
  now fixed:
  - **The TV standard was uncitable by the agents that owned it.** Both reviewers' and
    the developer's Inputs lists omitted `react-smart-tv.md` while their constraints
    forbade citing standards not listed there — `react-performance-reviewer` said
    outright "No other `standards/react/*` file is an input". All three Inputs lists now
    include it, scoped to an established TV surface.
  - **`REACT-TV-PKG-5`/`-6` came back to the React lane.** Routing them to the shared
    `mobile-security-reviewer` left a committed signing certificate filable by nobody,
    because that lane has zero TV awareness. They are filed by `react-code-reviewer`
    citing `SEC-SECRETS-*` as supporting rules, and the divergence is recorded. (The
    REACT-002 review below later found this fix had not reached
    `react-code-review/SKILL.md`, which still routed them to the security lane; that is
    now corrected too.)
  - **The false release-stage claim is gone.** The document previously asserted
    `/prepare-mobile-release` was `REACT-TV-PKG-*`'s real enforcement point; the release
    chain has no TV awareness and invokes only the performance reviewer for React. The
    family is now reachable at Diff when packaging config is in scope, and the release
    gap is stated as a cross-lane item rather than assumed to work.
  - **The collision table's rows are now mutually exclusive by mechanism**, with a
    precedence line and three added rows; `react-code-reviewer` is named as the agent
    that executes the dedup, since it assembles the document.
  - **TV rows added to the review skill's triage and rule-selection tables**, without
    which a TV file exited review before the `device_type` section was reached, and a
    vendor manifest in a diff was skipped as "config-only".
  - **A greenfield path** for a repository with no TV surface yet, distinguished from one
    whose model cannot be identified — previously the first TV feature in any repository
    could not be planned, with the skill and its red flags contradicting each other.
  - **`REACT-TV-API-*` wired into planning and implementation** (a transport discovery
    item, and the unqualified "prefer `httpOnly` cookies" guidance now conditional on TV).
  - Factual corrections: `tizen:allow-origin` **does not exist** (the real mechanism is
    W3C WARP `<access origin>` plus the internet privilege); a manifest memory
    declaration is a **minimum to launch**, not a budget to match; a TV platform **can**
    present an on-screen cursor with mouse events, so the D-pad is the only *guaranteed*
    input rather than the only one — with new rules for cursor-mode transitions
    (`REACT-TV-INPUT-7`), the platform IME (`REACT-TV-INPUT-8`), and screensaver
    suppression during playback (`REACT-TV-MEDIA-7`); graphics resolution is per-model
    and manifest-declared; TLS version bears on connectivity, not on `Secure` cookies;
    and the colour-alone requirement is authored in `REACT-TV-UI-5`'s own text rather
    than under a borrowed `A11Y-ROLES-3`, which contains no colour rule.
  - Density: the five base-document branches were cut from ~2,165 to ~1,562 words, the
    review skill's `device_type` section from 619 to ~290, and the standard's own prose
    trimmed — while three rules and four governance sections were *added* to fix the
    blockers above, so words-per-rule fell only from 134 to 118.

- `standards/react/react-api-service-layer.md` — gains a Smart TV branch (added after the
  adversarial review, outside 003-2's original four documents) qualifying the two premises
  of this document that are browser premises: `REACT-API-BASEQ-2`'s cookie-first auth
  transport and `REACT-API-BASEQ-5`'s CORS model. Neither frozen rule's text changed;
  the branch routes to `REACT-TV-API-1..4`, which own establishing the transport and the
  cross-origin model from vendor documentation for the actual target and app type.

- `standards/react/react-coding-standards.md`, `react-architecture.md`, `react-routing.md`,
  `react-performance.md` (REACT-003-2) — each gains an additive
  `## Smart TV context (device_type: tv)` branch routing every TV obligation to the
  `REACT-TV-*` rule that owns it. **The branches author no rules**, so a TV finding is
  filed once under its owner and never duplicated into a base document, and each repeats
  the applicability gate (no TV surface → the section is N/A). Verified additive: every
  frozen REACT-001 rule ID across all six base documents is byte-identical to the
  previous commit — 111 rules, nothing renumbered, dropped, or added to a frozen family.
  The branches record where a base rule's *premise* weakens on TV rather than glossing
  it: a packaged app's URLs are generally not shareable, so `REACT-ROUTE-URL-5` and
  `REACT-ROUTE-STABILITY-2` rest on reload-survival instead and a shareability-based
  finding must not be raised; `REACT-ROUTE-STABILITY-3`, `REACT-ROUTE-SSR-*`,
  `REACT-ARCH-BOUNDARY-*`, `REACT-PERF-HYDRATION-1`, and `REACT-NAME-6` are normally
  N/A on a packaged app and are recorded Not Applicable with a reason rather than passed;
  `REACT-PERF-CWV-1` is reinterpreted rather than deleted, with key-press responsiveness
  replacing INP's pointer model. `react-coding-standards.md` additionally states the
  lane-level `device_type` contract (enum `mobile`/`tv`, no `mixed`, no silent default,
  TV is a context signal and not a platform) and records that adding a root is the only
  sanctioned way to extend the lane after an ID freeze — correcting its own now-false
  claim that six React standards are authored.

- `agents/react-architect.md`, `react-feature-developer.md`, `react-code-reviewer.md`,
  `react-performance-reviewer.md`, `skills/react-dev-planning/SKILL.md`,
  `react-feature-implementation/SKILL.md`, `react-code-review/SKILL.md` (REACT-003-3) —
  the `device_type` contract now states that Smart TV is authored and citable. All 17
  lines that told an agent `REACT-TV-*` was unauthored and not citable are replaced with
  the positive contract: on `device_type: tv`, cite `REACT-TV-*` **in addition to** the
  base `REACT-*` rules, which all still apply. Each standards-readiness gate now counts
  **seven** `standards/react/*` files and covers `react-smart-tv.md`. The two review
  agents and the code-review skill carry the `REACT-TV-*` routing table, since a
  standalone TV root has no owner under the lane's "the ID's own root decides the filer"
  rule: `REACT-TV-PERF-*` to `react-performance-reviewer`, every other TV family to
  `react-code-reviewer`, with `REACT-TV-UI-6` and `REACT-TV-MEDIA-3` called out by name
  as code-reviewer-owned despite being performance-adjacent. Because review has no
  confirmed `device_type`, both reviewers must establish the TV surface from evidence
  before citing any TV rule — a TV dependency in `package.json` does not make a reviewed
  file a TV file — and where no TV surface is established the TV rules are Not
  Applicable rather than passed or violated.

- `README.md` — the React standards, skills, and agents are no longer described as
  placeholders; the React (web) summary now states that the platform is complete end to
  end, including Smart TV support via `device_type: tv`.

- **Metadata ownership between this plugin and its marketplace** (SHARED-007, `c66a6be`) —
  `.claude-plugin/plugin.json` is the authoritative source for this plugin's version, and
  the `ono-plugin-marketplace` entry now declares none. Claude Code always uses the
  `plugin.json` value **without warning**, so a marketplace copy could only mask the truth
  — and had: the marketplace listed 0.2.0 against an actual 0.5.0. README documents the
  ownership split under *Metadata ownership*.

- **Repository-knowledge orchestration** (SHARED-010, `911d47c`) —
  `/analyze-feature` step 3 now states the rule *every authored lane reuses canonical
  repository knowledge; the lanes differ only in which layer does the reusing*, with one
  bullet per lane: React Native reused at `repo-analyst`, iOS and Android reused at the
  architect through `repo-knowledge-consumer`, React deferred **because its lane is not
  authored** (`REACT-002`). It previously grouped all three non-RN lanes under a rationale
  that was false for a placeholder, and read as though canonical reuse were
  React-Native-only. No architect, dev-planning skill, `repo-analyst` or
  `repo-knowledge-consumer` changed — only the command's description was stale.

- **One role agent per stage over one platform lane** (#40). `feature-architect`,
  `feature-implementer`, `code-reviewer` and `performance-reviewer` apply the shared
  `platform-planning`, `platform-implementation` and `platform-review` methodologies against
  exactly one resolved platform lane; the per-platform architect, developer and reviewer agents
  are removed. Dev Planning ownership was normalized first (#25), and the React Native
  implementation architecture aligned (#24).
- **Project Knowledge ownership completed** (ENG-001, #47). React Native's `ARCH-*`
  conformance now runs only when the confirmed platform is `react-native` — iOS, Android and
  React report it `N/A` and are judged by their own lane; planning-lane discovery is
  knowledge-first with the checklists as the fallback; `device_type: tv` no longer skips
  accessibility; volatile platform claims now say to verify against the target SDK.
- **The completed React lane reflected across docs, gates and tests** (#35).

### Removed

- **The unwired DD subsystem** (#39) — the adaptive multi-stage DD orchestration and
  consolidation added in #18 and #20, which was never wired into a command.
- **`dd-complexity-assessment`** (ENG-006, #44) — inert: it changed no behaviour and nothing
  read its band.

### Unchanged (deliberately)

- The eight-stage pipeline, every human approval gate, and all three safety hooks.

## [0.5.0] - 2026-08-12

SHARED-011 — the legacy planning-document migration framework. Implements
[`docs/planning/SHARED-011-legacy-document-migration-design.md`](docs/planning/SHARED-011-legacy-document-migration-design.md).

Three further items shipped in this window and were missing from this entry until DOC-001
backfilled them: the web and native security extensions (SHARED-003, `feb691b`) and the
Android planning and review lanes (ANDROID-001, `9177aaa`; ANDROID-002, `b3e4a3f`).
ANDROID-004 has no entry of its own because it had no separate work — its whole scope was
removing text that claimed the Android standards were placeholders, which those two
commits removed as they authored the skills.

### Added

- `scripts/migrate-planning-doc.ts` — detects which frontmatter contract version a
  planning document was written against and applies the sequential chain of migrations
  up to the current version, rewriting **only** the frontmatter. The body is held as an
  opaque byte slice and asserted byte-identical before writing; `feature`, `status`,
  `author`, and `date` are structurally unwritable, so **approval survives migration by
  construction**. Ambiguous values are never guessed — they return `needs-input` with
  every question batched into one result and the file left byte-untouched. **Always
  exits 0 with valid JSON**; callers branch on `status`. Canonical invocation is
  `node --no-warnings scripts/migrate-planning-doc.ts <path> --kind <kind>`.

- `skills/planning-doc-migration` — the loader, and the single compatibility layer for
  planning-document frontmatter. Commands load a document through it and then read
  exactly one shape; no command carries its own legacy-tolerance rules any more.

- `docs/planning-doc-contract.md` — the versioned frontmatter contract per document
  kind, the Feature Analysis version history recovered from this repository's own git
  history (`c77c75d` → `6c56ec5` → `c90c78c` → `2cadba7`), the operation rules, and the
  frozen-step discipline for adding a version later.

- `scripts/migrate-planning-doc.test.ts` + `scripts/fixtures/planning-docs/` — 174
  assertions over on-disk golden fixtures, covering every migration path, both
  frontmatter encodings, CRLF, body-byte preservation, idempotency, the true no-op, all
  refusal paths, and drift between the script, the contract document, and
  `repo-knowledge-consumer`'s canonical values.

- `doc_schema_version` in all four planning templates, so every document generated from
  0.5.0 onward is self-describing. Stamped at generation; upgraded only by the framework.

- **Web and native security extensions** (SHARED-003) — `standards/shared/mobile-security.md`
  gained `[web only]` rule families for React web and embedded web content: `SEC-WEB-*`
  (XSS, CSP, CSRF, redirects, CORS, third-party scripts) and `SEC-COOKIE-*` (browser
  session handling), alongside native platform detail on the existing rules.
  `/review-security` instructs its reviewer to apply the `[web only]` rules for React
  rather than silently skipping the surface, so the one shared security reviewer covers
  every platform from one checklist.

- **The Android planning lane** (ANDROID-001) — `agents/android-architect.md` and
  `skills/android-dev-planning/SKILL.md` authored (+403 lines): a repository-first
  methodology that discovers the repo's actual implementation model before proposing
  anything, supplies Android vocabulary and `AND-*` citations for a DD's Technical
  Implementation Approach and Impacted Modules, and handles `device_type` `mobile` and
  `tv` in one agent and one skill. It assumes no UI toolkit, architecture, or library.

- **The Android review lane** (ANDROID-002) — `agents/android-code-reviewer.md`,
  `agents/android-performance-reviewer.md`, and `skills/android-code-review/SKILL.md`
  authored (+317 lines), so `/review-code` and the Android perf sign-off in
  `/prepare-mobile-release` file concrete `AND-*` violations from the reviewed change
  rather than modernization suggestions.

### Changed

- `/dev-design-start` loads the feature analysis through `planning-doc-migration` before
  reading any field, and **its hand-written "accept a feature analysis written before
  these fields existed" paragraph is deleted** — that tolerance covered exactly one of
  the three historical transitions and was invisible to every other consumer. A
  migration is now reported in one line and the workflow continues automatically.

- `/analyze-feature`, `/dev-feature-start`, and their skills stamp `doc_schema_version`
  at generation.

### Deviations from the approved design (both recorded in the contract document)

- **No `migrated_at` field and no `--now` flag.** The design's §8.11 metadata block
  listed a migration timestamp; it had no consumer, was fully redundant with git and
  with `migration_inputs`, and was the only reason the framework would need a clock. It
  was dropped so the framework is deterministic and clock-free — a property a test now
  enforces. The merged design document is left unamended as the historical record.

- **A `fill` operation** was added to the design's operation set: giving a value to an
  existing key that has none. The templates ship keys as `field: # explanation`, so an
  `add`-only framework would reject documents that retained them. No human decision is
  overwritten, because there is no value.

### Unchanged (deliberately)

- **A current document takes a true no-op path** — stamped at the current version, the
  framework returns before any chain logic runs: no parse, no write, no message.

- **Migration never runs during generation**, only on load, so there are never two
  writers on one document.

- `/dev-feature-start` and `/implement-task` are **not** wired to the loader yet. Their
  document kinds have no authored migration chain, so wiring would call a no-op;
  `/implement-task`'s existing gates already stop loudly on a missing `device_type`.
  Tracked in the contract document's Consumers table.

- End-to-end confirmation against a real legacy feature analysis requires a live
  `/dev-design-start` run and **has not yet been performed** — same posture as 0.4.0's
  manual-verification note.

- The eight-stage pipeline, every approval gate, all three safety hooks, all
  `standards/**`, and the six commands outside the four touched above.

## [0.4.0] - 2026-07-28

Repository-knowledge consumption (SHARED-009), plus three shared-layer changes that
shipped in the same window and were missing from this entry until DOC-001 backfilled
them: the mobile-vs-TV context signal (SHARED-001, `6c56ec5`), the platform-neutral
rewrite of the shared standards (SHARED-002, `f39ed74`), and the single-confirmed-platform
and design-reference gates (SHARED-008, `c90c78c`).

### Added

- **`device_type` — the mobile-vs-TV context signal** (SHARED-001). Exactly one of
  `mobile` or `tv`, with no `mixed` value. **TV is a context inside a platform, never a
  fifth platform**: `repo-analyst` resolves it from packaging and framework markers
  (Step 6.5), `/analyze-feature` has the developer confirm it alongside the platform, and
  all four planning templates carry it in frontmatter so every later stage reads it
  instead of re-detecting. When a repository holds both a mobile and a TV target and the
  workflow's target is undeterminable, the resolution **stops and asks** rather than
  defaulting to `mobile`. `/implement-task` refuses a task row with no `device_type` —
  there is no silent default.

- `scripts/read-repo-knowledge.ts` — deterministic reader for the repository-knowledge
  manifest `ono-project-inspector` publishes at `.ono/repo-knowledge.json`. Computes
  freshness (git HEAD plus per-document SHA-256) and applies the degradation matrix,
  reporting which knowledge categories may be reused and which must still be derived
  live. **Always exits 0 with valid JSON**, including when the manifest is absent,
  malformed, or written by a newer contract version — so a missing manifest can never
  fail a command. Canonical invocation is `node --no-warnings scripts/read-repo-knowledge.ts`;
  the flag suppresses Node's experimental-type-stripping warning so a caller that
  merges stderr into stdout still gets valid JSON.

- `skills/repo-knowledge-consumer` — the single component in this plugin that
  understands the manifest format. Defines the resolution procedure and the
  `Repo Knowledge Reference` block that generated documents record.

- `docs/repo-knowledge-contract.md` — the contract schema and this plugin's obligations
  as a consumer, pinned to schema v1 and duplicated verbatim in the producer.

- `scripts/read-repo-knowledge.test.ts` — a test per degradation-matrix row.

### Changed

- `repo-analyst` resolves canonical repository knowledge before detecting anything, and
  no longer re-derives the neutral stack inventory (navigation, state management, data
  fetching, test runner, monorepo tooling, lint/format) when `docs/project/patterns.md`
  already records it. Its findings summary now leads with a Repository Knowledge section
  and labels every stack finding `[reused: <path>#<anchor>]` or `[derived live]`.

- `/analyze-feature` resolves repository knowledge as its first step, and the feature
  analysis **cites** repository knowledge instead of embedding `repo-analyst`'s findings
  verbatim. `templates/feature-analysis-template.md`'s `## Repo Conventions Detected`
  section becomes `## Repo Knowledge Reference` plus `## Repo Context`, with six new
  `repo_knowledge_*` frontmatter fields. Repository facts pasted into an approved
  document went stale the moment the repository changed, while three downstream stages
  were instructed to trust them.

- `/dev-design-start` re-resolves current knowledge and reads the approved documents
  first; `dev-design-start`'s Step 3.4 source inspection is now confined to gaps and to
  the feature-specific detail no repository-wide document can contain. The DD carries the
  same six frontmatter fields plus a `## 0. Repo Knowledge Reference` section.

- `rn-architect` consults `docs/project/components.md` before proposing new screens,
  components, or hooks, and states for each element whether it is reusing an existing one
  (by path) or introducing a new one (and why nothing existing fits).

- **The shared standards became platform-neutral** (SHARED-002) —
  `standards/shared/mobile-security.md`, `accessibility.md`, and `i18n-rtl.md` were
  rewritten so each rule states a platform-neutral requirement with **labelled**
  React Native / iOS / Android / React examples, rather than React Native prop and library
  names presented as if they were the requirement itself. A rule that only ever showed an
  RN example was unusable evidence for an iOS or Android reviewer.

- **A single confirmed platform, and a design reference of any supported type**
  (SHARED-008). Two changes across the feature flow. First, `/analyze-feature` now
  **presents the detected platform and device type and requires human confirmation** —
  always, even at high confidence — and the confirmed context resolves to exactly one
  platform and one device type, carried in frontmatter thereafter; no stage re-detects,
  and there is no `mixed` authoritative platform. Second, **Figma is no longer required**:
  a design reference is mandatory only when a feature introduces or changes user-facing
  UI, and any supported type satisfies it — a Figma link, a specification document,
  exported mockups, or an existing screen to mirror. Behaviour-preserving work
  (migrations, refactors, dependency upgrades, infrastructure, performance) records
  `design_reference_status: not_required` and is asked for nothing. The four
  `design_reference_*`/`figma_link` fields are carried by every template and every
  architect and feature-developer agent.

### Unchanged (deliberately)

- **Behavior with no `.ono/repo-knowledge.json` is designed to be identical to 0.3.0** —
  the reader always exits 0 with `available: false`, and both changed commands fall back
  to full live derivation, adding only one informational line. The deterministic layer is
  covered by tests and by a fixture check against a never-inspected repository.
  End-to-end confirmation requires a live `/analyze-feature` run, which is tracked as a
  required manual verification step and has not yet been performed.

- Platform detection, the single-platform confirmation gate, and `device_type` resolution
  run in full on every feature. `platformHints` is advisory only and never authoritative.

- Folder-structure conformance against the platform's `ARCH-*` standards is still derived
  live on every run — `docs/project/patterns.md` describes what the conventions are, not
  whether they comply with Ono's standards.

- The eight-stage pipeline, every approval gate, all three safety hooks, all templates
  outside the two above, all `standards/**`, and the seven commands outside
  `/analyze-feature` and `/dev-design-start`.

## [0.3.0] - 2026-07-07

### Added

- A dedicated **Design** stage: `/dev-design-start` + the `dev-design-start`
  skill turn an approved feature analysis into a Detailed Design (DD),
  written to the new `templates/dd-template.md`. The skill carries the
  `platform` and `figma_link` frontmatter forward (never re-detecting),
  routes the DD's Technical Implementation Approach through the matching
  platform architect + `*-dev-planning` companion skill, and keeps its
  consistency/gap-analysis discipline and existing-file strategy
  (Overwrite/Update/Preserve/Version) so a DD is never blindly overwritten.

- A dedicated **Feature-start** stage: `/dev-feature-start` + the
  `dev-feature-start` skill turn an approved DD into
  `templates/task-breakdown-template.md` plus a thin feature plan, verifying
  the DD's Definition of Ready before decomposing.

### Changed

- Split the former single planning stage (`/create-dev-plan`) into the two
  gated stages above, growing the pipeline from seven to eight stages
  (Analyze → Design → Feature start → Implement → Review → Fix → QA handoff
  → Release). Each stage still reads the previous stage's approved template
  output.

- Repurposed `templates/dev-plan-template.md` into the thin **feature plan**
  emitted by `/dev-feature-start` — frontmatter (`dd_link`, `figma_link`,
  `platform`), Overview, Task Breakdown, Sequencing & Dependencies, and the
  Rollback Plan (deliberately kept here rather than in the DD).

- Repointed the `rn-/ios-/android-/react-dev-planning` companion skills at
  `/dev-design-start` and `/dev-feature-start`.

### Removed

- The `/create-dev-plan` command and the `mobile-dev-planning` skill, whose
  role is fully replaced by the two new stages above. The plugin now exposes
  only the new SDLC lifecycle, with no backward-compatible alias.

## [0.2.0] - 2026-07-07

### Changed

- Evolved the plugin from a React-Native-only workflow into a mobile-division
  plugin: platform detection (React Native, native iOS, native Android,
  React web, or a mix) now runs before every command, with shared process
  loaded always and platform-specific standards/skills/agents loaded only
  for the platform(s) actually touched.

- Renamed the plugin from `ono-react-native-dev-plugin` to
  `ono-mobile-dev-plugin` to reflect the broader scope. `plugin.json`'s
  `name` and this repository were both renamed to match.

- Restructured `standards/` into `shared/`, `react-native/`, `ios/`,
  `android/`, and `react/` subfolders. `agents/` and `skills/` stay flat
  with prefix-based naming (`rn-`/`ios-`/`android-`/`react-`, unprefixed for
  shared), since Claude Code's plugin loader doesn't support a second
  nesting level for those component types.

- All 8 commands (`/analyze-feature`, `/create-dev-plan`, `/implement-task`,
  `/review-code`, `/review-security`, `/fix-review-comments`,
  `/create-dev-qa-notes`, `/prepare-mobile-release`) are now platform-aware:
  they detect/read the platform and route to the matching platform's
  skill/agent, merging output across platforms for mixed-repo work.

- Folded the `rn-debugger` agent's methodology into the shared
  `mobile-debugging` skill; `/fix-review-comments` now delegates the actual
  fix to whichever platform's feature-developer agent owns the finding.

### Added

- New shared standards: `standards/shared/release-readiness.md` and
  `qa-handoff.md`, extracted from prior skill prose into citable
  `REL-*`/`QA-*` IDs. New `standards/react-native/rn-performance.md`,
  extracted from `rn-performance-reviewer`'s prior inline instructions.

- Structure-only placeholder standards, skills, and agents for the iOS,
  Android, and React (web) platforms, mirroring the React Native module's
  shape, ready to be authored.

- A `platform` field/column across `templates/feature-analysis-template.md`,
  `dev-plan-template.md`, and `task-breakdown-template.md`; platform-tagged
  findings in `code-review-template.md`; platform-specific subsections in
  `qa-handoff-template.md` and `release-checklist-template.md`.

### Fixed

- `hooks/require-approval-before-code.sh` now also matches `.kts` (Kotlin
  build-script) files.

## [0.1.0] - 2026-07-05

### Added

- Initial React Native SDLC plugin: `/analyze-feature`, `/create-dev-plan`,
  `/implement-task`, `/review-code`, `/review-security`,
  `/fix-review-comments`, `/create-dev-qa-notes`, and
  `/prepare-mobile-release` commands, backed by matching skills
  (`rn-repo-analysis`, `rn-dev-planning`, `rn-feature-implementation`,
  `rn-code-review`, `rn-security-review`, `rn-debugging`,
  `rn-testing-and-qa-handoff`, `rn-release-readiness`), agents
  (`repo-analyst`, `rn-architect`, `rn-feature-developer`,
  `rn-code-reviewer`, `rn-performance-reviewer`, `rn-security-reviewer`,
  `rn-debugger`, `rn-release-engineer`), eight standards documents, seven
  pipeline templates, and three safety hooks (`protect-secrets`,
  `require-approval-before-code`, `block-main-branch-changes`).