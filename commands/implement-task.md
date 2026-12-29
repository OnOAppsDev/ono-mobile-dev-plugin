---
description: Implement a single approved task from a feature's task breakdown, or from a bug's approved Bug Work Plan (bug:<bug_key>).
argument-hint: [feature | bug:<bug_key>] [task-id | B<n>] [--restart | --abandon] [--qa-repo=<path> | --report=<path>]
---

**Node.js preflight — first, before any plugin script.** Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/node-preflight.mjs"`. If it exits non-zero, stop: show the developer its `message` verbatim and run nothing else — this command's helper scripts cannot run on that Node.js (README § Requirements).

**Pre-PR dependency notice — once, right after the Node.js preflight; never a stop.** Run `node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/pre-pr.ts" deps`. It is read-only and bounded: it runs `--version` on the Python candidates and looks for a browser file — it installs, writes and launches nothing. On `PRE_PR_DEPENDENCIES_DISCOVERED` say nothing. On `PRE_PR_DEPENDENCIES_MISSING` show one short warning per entry of `notices` (the `dependency`, what was `found`, `why` and `fix`), then: "This command continues. `/pre-pr` uses this only for its optional PDF; without it the checklist is still recorded. Recheck with `<recheck>`." On any other result, or if the command fails, warn in one line that the Pre-PR dependencies could not be checked and that `/pre-pr` checks them again. In every case continue with this command — nothing below depends on the result.

Orchestrate the implementation of **exactly one** approved task. This command is an orchestrator only: it resolves and verifies the full implementation context, enforces the approval/readiness gates, routes to the correct platform, and hands the resolved context to that platform's feature-implementation skill. It contains **no platform coding methodology** — the platform skill owns how the code is written; the `require-approval-before-code`, `block-main-branch-changes`, and `protect-secrets` hooks gate the writes.

Do not invoke any implementation agent until every step below has passed. If any step fails, **stop, state the exact missing/failed condition, and do not edit code.**

## 1. Resolve the task identity from `$ARGUMENTS`

Parse `$ARGUMENTS` as `[feature] [task-id]` (e.g. `biometric-login T3`).

- A **task id is required** and must be explicit (e.g. `T3`). Do not accept a vague feature description as a substitute for a task id.
- A **feature identifier is required** to disambiguate — task ids are not globally unique (every feature's breakdown starts at `T1`).
- If the task id is missing, or the feature is missing/ambiguous, or the pair cannot identify exactly one task, **stop and ask the user for `[feature] [task-id]`.** Do not guess.
- An optional **lifecycle flag** may follow: `--restart` (discard the active run and start a new attempt) or `--abandon` (end the active run as `failed`). Without one, an interrupted run is **resumed automatically** when §6 verifies it — the developer is never asked to choose. Both flags act only on an `in-progress` task; see §6.
- **An Execution Block (0.9.10).** `<feature> B<n>` (e.g. `iris-dai B2`) names an Execution Block of the feature's approved breakdown: follow §1b — its tasks run in this one run, one at a time.
- **Work type.** No `bug:` prefix means feature work, exactly as before: every section below applies unchanged. `bug:<bug_key>` (e.g. `bug:BUG-43 T1`) means bug work: follow §1a, which says what replaces §3–§5a for it. Bug work is only ever the explicit `bug:` prefix — it is never inferred from a feature or task name.

## 1b. Execution Block runs (`<feature> B<n>`, 0.9.10)

A block is a set of approved tasks that share components and one verification scenario (`docs/planning-doc-contract.md` § *Execution Blocks*). It runs in **this one invocation**: these instructions are loaded once, and each task of the block goes through §2–§10 exactly as a single task does — its own gates, its own `in-progress` and `complete` records, its own acceptance criteria and its own developer tests. Nothing about a task's checks is skipped; what is saved is the repeated orchestration between tasks.

1. Resolve `TARGET_ROOT` and the breakdown (§2–§4) once, then read the block, read-only:

   ```
   node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/execution-blocks.ts" order --breakdown "<absolute Task Breakdown path>" --block B<n>
   ```

   `order` is the block's tasks in dependency order; `risk` and `defers` say how manual criteria are handled (step 3). `BLOCK_UNKNOWN` → stop and list `blocks`.
2. Take the first task of `order` that is not complete, and run §5–§10 for it. §5–§5b (approval, consistency, accessibility) are decided once per run and re-checked per task only where their helper is per task (the task gate and §6 run for every task). When the task is recorded `complete`, run `feature-flow.ts status` (as §10 says). If its `next_block` is still `B<n>`, continue at once with its `next_task` — no question, no new invocation. Otherwise the block is done or stopped: follow `next_command` exactly as §10 does (`block-verification-required` → `/verify-block feature:<feature>/B<n>`).
3. **Manual criteria.** In a `normal` or `trivial` block (`defers: true`), a criterion only a person can verify (a visual check against the design, a device-only behaviour) is recorded `{ "criterion", "met": false, "status": "deferred_to_block_verification" }`: the block's one verification checks it. Everything automated still runs in the task, and a failing automated check still blocks it. In a `high` block (`defers: false`) nothing is deferred: each criterion is verified inside its task, early, as for a single task. A block task records its row's acceptance criteria **verbatim** (`invalid-block-completion` otherwise).
4. A refusal, a blocker or a failure stops the block at that task, exactly as it stops a single task (§7c, §10). Rerunning `/implement-task <feature> B<n>` resumes it: completed tasks are skipped and an interrupted run is resumed by §6.

## 1a. Bug work (`bug:<bug_key>`)

Bug work runs on this command's engine — the same task-row parser, task-state store, checkpoints, resume, developer-testing lifecycle, platform lanes and hooks. Only what differs is stated here.

**The plan.** The approved Bug Work Plan at `docs/bugs/<bug_key>/bug-work-plan.md` (`docs/bug-work-plan-contract.md`) is the **sole planning document**: no Feature Analysis, DD, Dev Plan or Task Breakdown is resolved or required. Its tasks are those of its **current fix cycle** (`fix_cycle`): in cycle 1 the `## Tasks` rows `T1`, `T2`, …; in cycle n ≥ 2 the rows `C<n>-T1`, `C<n>-T2`, … of `### Cycle <n>`. Earlier cycles' tasks are history.

**The evidence source.** The bug evidence is re-checked on every invocation, from the bug's canonical evidence snapshot, `docs/bugs/<bug_key>/bug-report.json`, which `/analyze-bug` persisted once (`docs/bug-work-plan-contract.md` § *Bug evidence snapshot*). Pass no source: the gate resolves it, reads a QA bug's live state through the QA repository the snapshot records when it is available (partial context when not), and shows one line — `✓ Bug evidence current`. `--qa-repo=<path>` or `--report=<path>` is only an explicit override, for recovery; it is compared with the plan, never written into the snapshot. Ask for a source only when the gate says `BUG_EVIDENCE_SOURCE_REQUIRED` (no snapshot yet) — once — and never search for or guess it; `BUG_EVIDENCE_SNAPSHOT_INVALID` stops and routes to `/analyze-bug`.

**The gate — replaces §3, §4, the document gates of §5, and §5a.** After §2 resolves `TARGET_ROOT`, run:

```
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/bug-implementation.ts" gate bug:<bug_key> <task-id> \
  --root "<TARGET_ROOT>" [--qa-repo "<path>" | --report "<path>"]
```

It validates the plan, verifies its content-bound approval for the current fix cycle through `scripts/work-approval.ts`, re-reads the bug through `scripts/bug-intake.ts`, and compares the evidence with what the plan was approved for. It always exits 0 and prints one JSON object; act on `outcome`:

| `outcome` | Do |
|---|---|
| `BUG_READY` | Continue. Show `warnings` (a partial QA context, a context transition) in one line each. |
| `BUG_PLAN_MISSING` · `BUG_PLAN_INVALID` | **Stop.** The bug is prepared through `/analyze-bug <bug-ref>`. |
| `BUG_PLAN_NOT_APPROVED` · `BUG_APPROVAL_STALE` · `BUG_APPROVAL_INVALID` | **Stop** and give the `route` — `/analyze-bug` resumes at approval. This command never re-approves a plan and never edits `status` or any `approved_*` field. |
| `BUG_EVIDENCE_STALE` | **Stop.** The bug evidence changed since approval (`drift`); re-plan through the `route`. A change of QA context alone with the same evidence is not drift and passes. |
| `BUG_QA_DENIED` | **Stop.** QA's verified state no longer hands the bug to Dev; report intake's `reason`. |
| `BUG_REOPENED` | **Stop.** QA re-tested a fix and it failed, and no cycle of the plan answers that failure yet: the next fix cycle is planned through `/analyze-bug` — never created here. (When the latest cycle answers it, the gate passes with `QA_REOPEN_RECONCILED`.) |
| `BUG_TASK_NOT_CURRENT` | **Stop.** The task belongs to an earlier fix cycle, which is history; implement the current cycle's tasks. |
| `BUG_TASK_FUTURE_CYCLE` · `BUG_TASK_UNSUPPORTED` | **Stop.** The task's cycle does not exist yet, or the id is not `T<n>` / `C<n>-T<m>`. |
| `BUG_EVIDENCE_SNAPSHOT_INVALID` | **Stop.** The canonical evidence snapshot failed its integrity check and is never trusted; re-run `/analyze-bug` with the original source. |
| `BUG_TASK_UNKNOWN` · `BUG_EVIDENCE_SOURCE_REQUIRED` · `BUG_INSUFFICIENT_EVIDENCE` · `BUG_WORK_ID_INVALID` | **Stop** and report `reason`. |
| `BUG_CLOSED` · `BUG_DISPOSITION_INVALID` · `BUG_DISPOSITION_MISSING` | **Stop.** The bug is cancelled, abandoned or superseded, or its lifecycle record does not verify or is gone (`docs/bug-work-plan-contract.md` § *Lifecycle record*). Nothing is implemented; continuing a closed bug is an explicit reactivation through `/analyze-bug`. |
| `BUG_REPLAN_REQUIRED` | **Stop.** The bug was reactivated and its plan had been approved: a new fix cycle is planned and approved through `/analyze-bug` first. |

From §5, the gates that are not about feature documents still apply unchanged: the task row exists and is not complete or blocked, its dependencies are proven (§6), `platform` is valid on the row, `device_type` comes from the plan, and the branch is not `main`/`master`. A bug plan carries no design reference: the reproduction and the expected behaviour it records are the reference.

**The rest of this command, with two substitutions.** §5b, §6, §6a, §7, §7a, §9 and §10 apply as written, where every `<feature>` is `bug:<bug_key>` and every `<absolute Task Breakdown path>` is the absolute Bug Work Plan path — for example `--feature "bug:<bug_key>" --breakdown "<absolute plan path>"`. The store keeps the bug at `docs/tasks/bugs/<bug_key>.task-state.json`, apart from every feature (`docs/task-state-contract.md` § *Bug work*). Where §6 names `/dev-feature-start` to repair the task graph, a bug's plan is repaired through `/analyze-bug`. Checkpoints may cite the plan's sections as basis — `plan#root-cause`, `plan#fix-design`, `plan#verification-strategy`, `plan#tasks` — plus `evidence`, so a later plan change invalidates only the work built on what moved.

**Decision calls** (`docs/command-handoff.md` § *Bug Flow decision calls*): run each decision call below exactly as written, as its own Bash command — the script named by `${CLAUDE_PLUGIN_ROOT}` (or the absolute path it stands for), never through a shell variable, wrapper, script, `eval` or substitution, and never joined to another decision.

**Cycle approval — once per fix cycle.** Code edits are approved for the whole current fix cycle at once, not per file or per task (`docs/bug-work-plan-contract.md` § *Cycle approval*). After the gate passes, and before the task's first edit, read:

```
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/edit-approval.ts" status bug:<bug_key> --root "<TARGET_ROOT>"
```

- **`reusable: true`** — this bug's current cycle is already approved, for this approved plan and this branch. Continue without asking again: this is how the next task, and a resumed or restarted run, reuse it.
- **Anything else** (`NO_ACTIVE_APPROVAL`, `PLAN_CHANGED`, `PLAN_APPROVAL_STALE`, `CYCLE_CHANGED`, `WRONG_BRANCH`, `INVALID_APPROVAL`) — a new approval is needed. Read the scope the plan allows:

  ```
  node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/edit-approval.ts" scope bug:<bug_key> --root "<TARGET_ROOT>"
  ```

  Then present it in a few lines — the cycle, its tasks, the planned scope (`scope[].path`), the non-goals — and make the decision call at once (`docs/command-handoff.md` § Bug Flow decision calls). `--by` is the git identity, never asked:

  ```
  node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/edit-approval.ts" approve bug:<bug_key> --root "<TARGET_ROOT>" --by "<user.name> <user.email>"
  ```

  Claude Code's prompt for this call is the developer's one confirmation. Report a refusal verbatim. If the developer chose No, stop before any edit.

  **A same-cycle correction** (0.9.5): when every task of the cycle is complete and a verification failure routed back to `implementation` names a task, `status` is `CYCLE_COMPLETE`. Present that task's correction (`Correct <task-id> in Fix Cycle <n>`) and make the same decision call with `--task <task-id>` (one native confirmation) — the approval then covers that task's new run only. Anything material is a replan, never a correction.

From then on, the `require-approval-before-code` hook lets an in-scope code edit through without asking again, as long as `edit-approval.ts check` says so: same bug, same fix cycle, the same approved plan, the same branch, a task of the cycle in progress, the file inside the approved scope. Anything else asks, as before. The approval stops being valid by itself when the plan changes or its approval goes stale, the cycle moves, the branch changes, the work is abandoned, or the cycle is complete — nobody revokes it by hand. Never write `docs/tasks/bugs/<bug_key>.cycle-approval.json` yourself. **The cycle approval does not grant a commit, a push, a merge or a write on `main`/`master`:** it only spares the per-edit question for in-scope code files.

**An out-of-scope file.** The subagent receives the approved scope and must stop **before** editing any code file outside it, returning a scope-expansion blocker instead: the requested file, why it is needed, the task that needs it, and whether it contradicts a non-goal. Show those four, then:
- If it contradicts a non-goal or the approved Fix Design, do not offer an expansion — route back to `/analyze-bug` to re-plan.
- Otherwise make the expansion's decision call at once; Claude Code's prompt for it is the developer's one confirmation (No: stop, and report the blocker). Then run the task again:

  ```
  node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/edit-approval.ts" expand bug:<bug_key> --root "<TARGET_ROOT>" --file "<path>" --task <task-id> --reason "<why>" --by "<user.name> <user.email>"
  ```

  It refuses a path a non-goal names (`NON_GOAL_CONFLICT`, route `/analyze-bug`). It never rewrites the plan, and nothing widens the scope silently. If an out-of-scope edit reaches the hook anyway, the hook asks and says it is out of scope.

**Direct helper enforcement (0.9.5).** `scripts/task-state.ts` itself re-checks bug work: a `write` that starts, resumes, restarts or completes a bug task is refused unless this same gate passes and the cycle's code-edit approval is valid, and every bug write runs under the bug's lifecycle lock. Stopping work — `failed`, `blocked`, `--abandon` — is never refused for lack of a current approval.

**§8 for bug work — a subagent, never this conversation.** The implementer is the existing `feature-implementer` agent with the shared `platform-implementation` methodology and the row's platform lane — there is no bug agent and no bug lane. Run it through the Agent tool with `subagent_type` set to the gate's `delegate.subagent_type`, verbatim: the task is implemented in that subagent, and you never write code in this conversation. Its prompt carries `TARGET_ROOT`, the absolute plan path, the task id and row, `platform`, `device_type`, the dependency and approval status, the `runId`, any resume verdict, and from the gate: the bug identity, the reproduction evidence, Observed vs Expected, Root Cause, Fix Design, its **non-goals**, the Verification Strategy, the affected surfaces and capability, the Repo Knowledge Reference, the partial-context `warnings`, and `expectations`. The non-goals are **hard scope limits**, and there is no unrelated refactoring: if the fix cannot be made without crossing one, the subagent stops and recommends re-planning through `/analyze-bug` (§9). The prompt also carries the approved scope from `edit-approval.ts scope` (plus any recorded expansions) and the out-of-scope rule above. It tells it to work quietly and to return only the structured completion report of §10 — task id, outcome, files changed, validation and developer-testing runs with their results, acceptance criteria, deviations and blockers — with no narration and no code. Every Bug Flow subagent prompt carries the **tool discipline** of `docs/command-handoff.md` § Autonomous Bug Flow (Read/Grep/Glob to read files and Write/Edit to change them, one shell command per Bash call, no inline code — `node -e`, `python -c` or an interpreter heredoc such as `python3 - <<EOF` — and no scratch files outside the repository).

### Output policy (bug work)

This conversation orchestrates; the developer sees progress, not process. While the command runs, show only:

```
✓ Preconditions passed
▸ Implementing T1…
✓ T1 complete
▸ Running developer tests…
✓ Tests passed
```

Across an approved cycle, the same lines per task, ending in one cycle line:

```
▸ Implementing Cycle 1…
✓ T1
✓ T2
✓ T3
✓ Cycle implementation complete
✓ Automated Developer Testing complete
▸ Cycle <n> manual verification required
```

- **Allowed:** the current stage, the task id, a blocker that needs the developer (with its `reason` or `route`), and completion or failure.
- **Do not narrate** file reads, searches, helper calls or your plan. Never echo helper JSON or helper output, never paste code unless the developer asks, and never show your reasoning. A failed gate is one line: the outcome and its `reason`.
- **Permission prompts are not this command's output.** Claude Code shows them when the `require-approval-before-code` hook asks before a code file is written; they are the hook's approval policy, left exactly as it is. Approve them as usual; nothing here suppresses or answers them.

**The final report**, once, after §10: tasks completed, files changed, automated tests run, which passed or failed, developer debt and blockers, and the next action.

**§10 for bug work.** Acceptance criteria are the plan row's, recorded verbatim — never weakened or rewritten. Every criterion that can be proven automatically (a build, a compile, lint, a unit or integration test, the regression test) is proven in the task and recorded met; an automated failure still blocks the task. A criterion only a person can verify — on a device, visually, by hand — is recorded `{"criterion": "…", "met": false, "status": "deferred_to_cycle_verification"}`: never met merely because the implementation finished, and verified once for the whole cycle by `/verify-fix-cycle` (`docs/bug-work-plan-contract.md` § *Consolidated verification*). No manual verification is shown, requested or asked after a task — not "how to verify T1", not "how to verify T2". The fix task (its first criterion is that the reported reproduction path no longer fails) also records `developerTesting.regression`: the regression test that failed before the fix and passes after it, or — when one cannot be authored — `notFeasibleReason` with a `VERIFY-4` developer-testing debt owned by the developer. The helper refuses anything else as `invalid-bug-completion`. After recording the outcome, read the cycle's progress:

```
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/bug-implementation.ts" status bug:<bug_key> --root "<TARGET_ROOT>"
```

The final report's next action is the status's `next_command`: the cycle's next task; once `all_complete` is true, the cycle's consolidated verification (`/verify-fix-cycle bug:<bug_key>`) — or `/review-code --bug <bug_key>` if that already passed and is still fresh.

**Continue without asking** (`docs/command-handoff.md` § Autonomous Bug Flow). While this cycle's approval holds (`edit-approval.ts status` → `reusable: true`), invoke `next_command` at once with one line on what finished (`✓ T1 complete — T2`). The cycle approval already covers every task of the cycle, and the next task still passes this whole gate. Once `all_complete` is true, the cycle's verification follows at once (`✓ Cycle <n> implemented — verifying`), with no question, even though the cycle's edit approval is now consumed: verification, review, Pre-PR and QA notes edit no code, and the developer's authorise decision already covered them up to the ready decision. Only when a task remains and no cycle approval holds is `next_command` offered and left to the developer. Invoke the Skill tool with `skill` set to `next_command.skill` and `args` set to `next_command.args`, verbatim; never a bare command name, and the developer never retypes it. If that invocation is unavailable or fails, show `next_command.display` as the command to run, and never guess another. The next command re-runs every one of its own gates, so chaining never replaces an approval (`docs/command-handoff.md`). A completed cycle's edit approval is consumed: later code edits ask again.

**Commits.** This command never creates a git commit — for bug work exactly as for feature work. It changes code, task state and checkpoints, runs validation and developer tests, and prepares the work for a commit. A bug's one commit is made at ready, after the developer's ready decision (`commands/create-dev-qa-notes.md` § Deliver), and the `require-approval-before-code`, `block-main-branch-changes` and `protect-secrets` hooks apply unchanged.

## 2. Resolve one authoritative repository root (via the helper)

Run the plugin's deterministic helper — do not reimplement worktree logic here:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/resolve-target-repo-root.ts" "<candidate>"
```

(`bun` works too.) `${CLAUDE_PLUGIN_ROOT}` is substituted inline in this command's text at load time (per the Claude Code plugins reference), so it expands to the installed plugin's absolute root before you run the command — it is **not** read from the shell environment, and does not require the user's shell to export it. The helper itself takes an explicit path argument and depends on no environment variable. `<candidate>` is the developer-supplied repo path if given, otherwise the current working directory. Read the JSON on stdout:

- Exit `0` and `ok: true` → use `targetRoot` as the single repository-root authority for the rest of this command (`TARGET_ROOT`).
- Exit `1` (path not found), exit `3`, `ok: false`, or `targetIsWorktree: true` → **stop and report.** Never treat a `.claude/worktrees/…` path as the target.
- If `unwrapped: true`, tell the user the command is targeting the main working tree, not the Claude agent worktree it was launched from.

Do not trust ambient CWD as the root on its own — the helper's `targetRoot` is authoritative.

## 3. Locate the Task Breakdown for the feature

Using the feature identifier from step 1, locate that feature's **Task Breakdown** file under `TARGET_ROOT` (where the repo keeps design docs — check `docs/` conventions and the repo root; the breakdown is the generated feature artifact, never `templates/task-breakdown-template.md`). If you cannot locate exactly one Task Breakdown for the feature, **stop and ask the user for its path** — do not guess filenames.

## 4. Resolve the upstream documents from frontmatter (no filename guessing)

Read the Task Breakdown's frontmatter and resolve the linked documents:

- `feature_analysis_link` → the approved **Feature Analysis**
- `dd_link` → the approved **Detailed Design (DD)**
- `dev_plan_link` → the approved **Dev Plan**
- the **Task Breakdown** itself (this file)

Then:

- Resolve each link to an absolute path and confirm the file exists. If a required link field is missing or its target does not exist, **stop and report which one** — resolve through the frontmatter links, do not reconstruct filenames.
- **Verify every resolved path is inside `TARGET_ROOT`.** Any path that escapes `TARGET_ROOT` or resolves under `.claude/worktrees/…` → stop and report.
- **Verify feature identity is consistent across documents:** the `feature` in the breakdown matches the DD and Dev Plan; the DD's `feature_analysis_link` points at the same Feature Analysis; the Dev Plan's `dd_link` points at the same DD. On any cross-feature mismatch → stop and report the mismatch.

## 5. Approval & readiness gates

Confirm **all** of the following before going further. On any failure, stop, name the exact condition, and do not invoke an implementation agent:

- **The feature's planning is approved and current, and the task's questions don't block it** (0.9.6, DEV-16 B3a and DEV-41). Ask the gate, never a document's `status`:

  ```
  node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/feature-task-gate.ts" check --root "<TARGET_ROOT>" --feature "<feature>" --task "<task-id>" --breakdown "<absolute Task Breakdown path>"
  ```

  `allowed: true` passes. Otherwise stop, report `summary` verbatim, and follow the `reason`:
  - **`PLANNING_NOT_APPROVED`:** the refusal's `flow_stage` and `route` name the way forward:
    - `awaiting-approval`: a person's approval or reconfirmation, recorded through the approval helper (`docs/command-handoff.md` § Approving a feature planning document);
    - `upstream-stale`: regenerate first;
    - `approval-invalid`: correct or regenerate;
    - `questions-blocking`: a planning question;
    - `*-missing`: write the document.
  - **`QUESTIONS_BLOCKING_TASK`:** follow `docs/command-handoff.md` § Feature open questions:
    - an answer from a named person;
    - a person's risk acceptance or withdrawal;
    - an answer that changes a document is incorporated with its token, and the document approved again.

    An `implementation` question blocks every task; a `task:<id>` question blocks only that task.
  - **`FEATURE_PLAN_MISMATCH`:** the breakdown is not the feature's own approved one. Resolve it again (§3), never another file.

  An approval is never inferred from a document's `status`, an earlier chat statement, or a gate that passed earlier. A DD marked dry-run only also stops here.
- The selected task row exists in the breakdown.
- The selected task is **not already complete** and is **not blocked**, per the task-state read in step 6.
- Every `depends-on` task is complete — see step 6.
- No unresolved blocker referenced by the task remains.
- `platform` is present and valid on the row.
- `device_type` is present and valid — exactly `mobile` or `tv` — resolved from the selected task row if it carries one, otherwise from the Task Breakdown frontmatter. If it is **missing/empty**, is an **invalid value** (anything other than `mobile`/`tv`, including `mixed`), or conflicts between the row and the frontmatter, **stop and report the exact condition** — never default to `mobile` and never re-detect it here.
- For UI-touching work, a **design reference** is available (breakdown/Dev Plan/DD): either `figma_link` (`design_reference_type: figma`) or `design_reference` (type `document` / `screenshots` / `existing_ui` / `other`). If the task touches UI and neither is present → **stop and ask for a design reference.** Figma specifically is not required — any recorded reference type satisfies this check. `design_reference_status: not_required` is only valid for a task that changes no user-facing UI; if a UI-touching task carries it, stop and report the contradiction.
- Branch is **not** `main`/`master` (the `block-main-branch-changes` hook enforces this on write; check it up front too) and repository policy allows edits.

**The helper enforces §5 itself (0.9.6, B3a).** A feature `write` that starts, resumes, restarts or completes a task is refused for:
- `PLANNING_NOT_APPROVED`, `QUESTIONS_BLOCKING_TASK` or `FEATURE_PLAN_MISMATCH`: the same verdict as `feature-task-gate.ts check`;
- `LOCK_BUSY`: another session is writing this feature.

Report a refusal verbatim. Never retry it with another breakdown, and never edit a `status` to get past it. Checkpoints, `failed`, `blocked` and `abandon` are never refused for approval or question reasons.

## 5a. Consistency preflight (runs on every invocation)

Before any of the checks below, confirm this breakdown was derived from the DD that is on disk **now**. This runs on every invocation, so a change made between two task runs is caught at the next one — there is no background monitor and none is needed. It uses documents you already read, so it costs no extra work.

**Upstream fingerprint.** Compute the DD's body fingerprint and compare it to the `source_fingerprint` recorded in the Task Breakdown's frontmatter:

```
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/task-state.ts" fingerprint --file "<absolute DD path>"
```

- **Equal** → continue.
- **Different** → **do not implement against this breakdown.** Every row in it, including the one you were asked to implement, was derived from a DD that has since changed, so no row's validity is known. Report both values and say: **"The DD changed after this breakdown was generated. Re-approve the DD, then run `/dev-feature-start` to regenerate the breakdown."** The full chain check below confirms whether this is the earliest stale stage, and reconciles it rather than leaving the developer to.
- **Absent** on the breakdown (a document written before SHARED-013) → report `source_fingerprint: unknown` in one line and continue. **Absent is never a mismatch.**

**Design reference.** Compare the four design-reference fields carried in the Task Breakdown against the same four in the DD. They are contractually carried byte-verbatim, so any difference means the reference was re-pointed after the breakdown was generated. On a difference, **do not implement** and say: **"The design reference changed after this breakdown was generated. Run `/dev-design-start` to rebuild the DD against the current reference."** — then reconcile through the full chain check below, which names the earliest stage to rerun.

**External sources are judged by their content, not their URL.** A Figma design — or a hosted specification — can change behind an unchanged link, and the Figma MCP exposes no version or content hash, so the fingerprint `/analyze-feature` stamped is of the content it actually read. For a UI-touching task with an external design reference, **re-read the linked node now** with the same two reads (`get_metadata` and `get_design_context`) — the design read the implementation needs anyway — and save them as the design evidence file, outside `TARGET_ROOT` (`commands/analyze-feature.md` step 6 defines the shape). Do the same for an external `source_link`. Pass the files as `--design-evidence` / `--source-evidence` to every `chain`, `resume`, `write` and `checkpoint` call in this run, and hand their paths to the agent in §8.

**When an external source cannot be read** (MCP unavailable, authentication, timeout), its checks come back `unverifiable` — never `current`, never `stale`. Fall back to the attestation gate: ask the developer to confirm the reference is still what was planned against, and record the answer as the run's `designAttestation` — an attestation, never verification. Work that cites the unread source is neither redone nor treated as verified (`unverified` in the resume verdict), and a validation built on it cannot back a `complete`: if the source is still unreadable when the task is otherwise done, record `blocked` naming it. On a **resumed** run the recorded attestation is re-read, not asked again.

**Full upstream chain (ENG-003).** The two checks above guard the last link. Then check the whole chain — source specification, design reference, feature analysis, DD and Task Breakdown — through the helper:

```
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/task-state.ts" chain \
  --root "<TARGET_ROOT>" --breakdown "<absolute Task Breakdown path>"
```

Each stage is compared with the stage above it using the fingerprints it recorded at generation (`docs/task-state-contract.md` § *The upstream chain and the earliest stale stage*). Show the returned `summary` in one line. When `earliestStale` is set, **reconcile instead of stopping blind**:

1. **Rerun only the earliest stale stage** — the `command` the verdict names (`/analyze-feature`, `/dev-design-start` or `/dev-feature-start`) — for this feature, now. Never rerun a stage above it, and never rerun every stage by reflex.
2. **The regenerated document is a draft; approval stays a human act.** Pause and ask the developer to review and re-approve it — the plugin never flips `status`, and §5's gates are not bypassed. This pause is the approval gate working, not a failure.
3. **Re-run `chain` after each re-approval** and rerun the next stage only if the verdict now marks it stale. Stages reported `pending-upstream` wait for the stage above them; if regenerating it left their input byte-identical, they come back `current` and are **not** rerun.
4. Once the chain is current, continue to §6: implementation already written is reconciled there, checkpoint by checkpoint — never discarded wholesale.

Hard stop only when the reconciliation cannot proceed deterministically — the stage command itself stops (for example it needs a design reference nobody has supplied), or the chain is stale in a way no single command resolves — and name the stage command that must be run: `/analyze-feature`, `/dev-design-start` or `/dev-feature-start`.

## 5b. Accessibility applicability (decide once, from the confirmed context)

Decide here whether the accessibility flow applies to this task, and carry the
decision into steps 8 and 10. On a **resumed** run, the decision is already recorded in the
run's `context` — re-read it from the resume verdict; never decide it a second time. `device_type` was resolved in step 5 — **never re-detect it
here, and never default it.** The same decision applies to both device types: the shared
accessibility standard covers any screen, and its rules state their own TV clauses. **Never
skip accessibility, or record it not applicable, merely because `device_type` is `tv`.**

- **The flow applies whenever the task touches an accessibility-relevant surface.** That is
  broader than "renders a screen". It includes shared UI primitives, design tokens,
  theming, navigation and focus infrastructure, list and collection containers, and any
  component other screens compose. A task that changes a primitive every screen uses is
  accessibility-relevant even though it renders nothing by itself. **Do not equate
  "non-UI" with "not applicable" by reflex** — ask whether the change can alter what
  assistive technology perceives anywhere downstream.
- **`device_type: tv` → the flow applies, through each rule's TV clause.** Apply the
  shared `A11Y-*` rules as their TV clauses state them — `A11Y-TOUCH-1` and
  `A11Y-TOUCH-2` require a reliably focusable element with a clearly visible focus state and
  enough separation for D-pad movement, not a touch-target size — and keep the focus-driven
  rules (`A11Y-FOCUS-*`) fully applicable: they matter more on a focus-driven surface, not
  less. A rule whose mechanism is touch-only and which states no TV clause is not cited as
  met on a TV surface. For React Smart TV, cite the applicable `REACT-TV-*` rules alongside
  the shared ones. Verification with the TV platform's own screen reader has no headless
  mechanism: record it as Tier 3 `verificationDebt` with `owner: "qa"`, exactly as for a
  mobile screen reader.
- **Genuinely not accessibility-relevant** (a build script, a networking helper, a pure
  data transform) → `applicable: false` with a reason saying so, on either device type.
  Never omit the block. A silent skip is the failure mode this rule exists to prevent: the
  decision must appear in the record.

When the flow applies, the platform lane's accessibility rules apply alongside the shared
ones: `AND-UI-A11Y-*` (Android), `RN-A11Y-*` (React Native), `IOS-UI-A11Y-*` (iOS). The
shared standard states the requirement; the platform standard states how it is met. On
TV this is exactly `TVB-A11Y-1` of the shared TV baseline (`standards/shared/tv-baseline.md`),
which adds no separate accessibility model; beyond it, the shared TV clauses and `REACT-TV-*`,
no stable TV accessibility rule exists — cite none.

## 6. Task state and dependency completeness (read the store, then decide)

Read the feature's lifecycle state through the plugin's helper — do not read or write the state file directly, and do not reimplement its rules:

```
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/task-state.ts" read \
  --root "<TARGET_ROOT>" --feature "<feature>" --breakdown "<absolute Task Breakdown path>"
```

It always exits 0 and always prints one JSON object; branch on `status`, never on the exit code. See `docs/task-state-contract.md` for the schema, the four states, the two trust levels and the staleness rule. Show the developer the returned `summary` in one line.

**The selected task.** If its state is:

- **`complete` with `deterministicProof: true`** → **stop and report that it is already complete**, naming its `runId`. Proceed only if the developer explicitly overrides.
- **`complete` but `stale: true`** → **stop and report that the task row changed since it was completed.** The recorded work no longer describes this row; the developer decides whether to re-implement.
- **`in-progress`** → a previous run was interrupted. **Evaluate it deterministically — never hand the decision to the developer:**

  ```
  node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/task-state.ts" resume \
    --root "<TARGET_ROOT>" --feature "<feature>" --task "<task-id>" --breakdown "<absolute Task Breakdown path>"
  ```

  The verdict compares the recorded baseline, checkpoints and validations with the repository and the current documents, by hash (`docs/task-state-contract.md` § *The resume verdict*). Show its `summary` in one line, then branch on `status`:

  | `status` | Action |
  |---|---|
  | `resume` | **Resume automatically**, as the same run. If the verdict lists `unverified` inputs, the external source was not read: re-read it and evaluate again, or take the attestation fallback in §5a first. Then: §7a writes `--mode resume` (same `runId`, same `attempt`), and §8 hands the verdict to the agent so it continues from `nextStep`, keeps every `matches-checkpoint` file, finishes each `partial` file, re-runs only `validations.rerun` and re-reads the saved `context` instead of recomputing it |
  | `reconcile-upstream` | the chain check above found a stale stage — reconcile it there first, then evaluate again |
  | `restart` | nothing recorded can be verified (a legacy record), or the platform or `device_type` changed. Say which in one line and start a new attempt: §7a writes `--mode restart`. The current tree is the new baseline |
  | `hard-stop` | **hard stop** and report every entry in `mismatches` verbatim — the exact path, the recorded hash and the current one, or the HEAD/branch difference. The repository changed in a way the run cannot account for. Continue only when the developer tells you what happened: then `/implement-task <feature> <task-id> --restart` builds on the tree as it now is, or `/implement-task <feature> <task-id> --abandon` ends the run |

  **`--restart`** on an `in-progress` task skips the verdict and writes `--mode restart`. **`--abandon`** ends the run through the helper and stops — it never touches the working tree:

  ```
  node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/task-state.ts" abandon \
    --root "<TARGET_ROOT>" --feature "<feature>" --task "<task-id>" --run "<runId>" \
    --reason "<the developer's reason>" --breakdown "<absolute Task Breakdown path>"
  ```

  Report `taskOwnedChanges` — the task's edits still in the tree. Reverting any of them is a separate action the developer must confirm; never revert them as part of abandoning.
- **`blocked` or `failed`** → report the prior outcome and its `blockers`, then continue only if the condition that caused it is resolved.
- **`unknown`** → nothing was recorded; continue.

**Each task in the selected task's `depends-on`** — the graph comes from the Task Breakdown row, never from the store:

- **`deterministicProof: true`** → the dependency is proven. This is the only machine proof; it means a `plugin-verified`, non-stale `complete`.
- **Anything else** — `unknown`, `in-progress`, `blocked`, `failed`, a `stale` completion, or a `human-attested` completion — is **not** proof. **Stop and ask the user for explicit evidence or confirmation** (e.g. merged commits/PRs), exactly as this step always did.
- A `human-attested` record is surfaced as an attestation, never as verification. Do **not** treat it as equivalent to a task that passed step 10.
- Do **not** silently assume a dependency is complete, and do **not** implement dependency tasks yourself.

**Walk the whole transitive closure, not just the direct `depends-on` list.** Consider `T1 → T3 → T7`: if T1's row changes, T3's own row is untouched, so T3 still reports `deterministicProof: true` and a direct-only check would let T7 proceed on a foundation that moved. Follow `dependsOn` from the requested task through every level.

For each problem found, **hard stop and report the exact dependency path** — `T7 → T3 → T1 (stale: row changed)` — never a bare "a dependency is not proven":

| What the walk finds | Recovery command to name |
|---|---|
| a task in the closure is **stale** (its row changed) | `/implement-task <that task>` |
| a task in the closure was **removed** from the breakdown | `/dev-feature-start` — the dependency graph itself is wrong |
| a task in the closure is **in-progress** | `/implement-task <that task>` — it resumes automatically; or `--abandon` it |
| a `depends-on` names a task with **no row** | `/dev-feature-start` — the graph references a task that does not exist |
| a **dependency cycle** (`T3 → T5 → T3`) | `/dev-feature-start` — proof is undecidable inside a cycle and an approved breakdown should not contain one |

Detect cycles defensively rather than following the graph indefinitely; report the repeated task in the path.

**Enforced by the helper (0.9.9).** `task-state.ts write` refuses a `start`, a `restart` and a `complete` whose dependency closure isn't proven, for feature and bug work alike. It uses the same walk, and its refusal carries `dependency_problems` with each exact path:
- `DEPENDENCIES_NOT_PROVEN` — a dependency is unknown, in progress, blocked, failed or stale. Implement it first. For work done outside the plugin, a **person** records that dependency in the task-state file as a `complete` with `provenance: "human-attested"`. That is accepted for ordering only, listed as an attestation, and never verification; you never write it yourself.
- `DEPENDENCY_DECLARATION_INVALID` — a `depends-on` part is unreadable, or it names a task with no row, or forms a cycle. Report the part verbatim and route to `/dev-feature-start` (for a bug, `/analyze-bug`). A cell holds task ids, or ranges such as `T39–T50`; nothing else is ever dropped silently.

`feature-flow.ts status` never offers such a task. It reports `dependencies-blocked` with the same diagnostics.

## 6a. Feature-wide impact report (always printed, blocks only what it must)

The store read above already returns **every** task in the feature, not just the one requested. Classify all of them and show the result before implementing:

| Bucket | Meaning |
|---|---|
| **Unchanged** | recorded, row fingerprint still matches — prior work valid, still dependency proof |
| **Modified** | recorded, row fingerprint differs — the recorded work no longer describes the row |
| **Removed** | recorded, no row in the breakdown — the record is kept, and is never proof |
| **Unrecorded** | a row with no record — nothing to invalidate |

Then state the recommended actions, ordered: the upstream mismatch first if there is one, then each blocking item in the requested task's closure with the command that resolves it, then the tasks that need no action.

**A stale or removed task outside the requested task's transitive closure is reported, never blocking.** Implementing an unrelated task is safe, and stopping for it would teach the developer to override every stop — including the ones that matter. Say plainly which tasks are affected and which are not.

Never say "safe to continue" while an upstream fingerprint mismatch is unresolved: in that state nothing is known to be safe.

When the store is `absent`, `unparseable`, `invalid`, `schema-too-new` or `feature-mismatch`, every task reads `unknown` and this step behaves exactly as it did before the store existed — say so in one line and fall back to asking. **A missing store never blocks the command.**

## 7. Platform routing (read from the task row; never re-detect)

Read the `platform` value from the selected task row — do **not** re-run platform detection. Route:

| Row `platform` | Agent | Shared methodology | Platform lane | Status |
|---|---|---|---|---|
| `react-native` | `feature-implementer` | `platform-implementation` | `rn-feature-implementation` | active |
| `android` | `feature-implementer` | `platform-implementation` | `android-feature-implementation` | active |
| `ios` | `feature-implementer` | `platform-implementation` | `ios-feature-implementation` | active |
| `react` | `feature-implementer` | `platform-implementation` | `react-feature-implementation` | active |

**Exactly one platform lane is ever loaded.** The agent and the shared methodology are
platform-independent; the lane resolved from the row's `platform` is the only source of
platform content, and no other platform's lane or standards may be loaded.

- **Readiness gate (any platform):** before invoking, check the **resolved platform lane** for the placeholder marker — a frontmatter `description` ending "not yet authored, currently a structure-only placeholder" **and** a `## Status: Not yet authored` heading. Match on those markers only, never on the phrase appearing in ordinary prose (an authored skill may legitimately mention "structure-only placeholder" when telling an agent to stop if a *standards* file is one). If present, **stop with: "Platform implementation methodology for `<platform>` is not yet authored"** — do not pretend the route is production-ready and do not author it here. The gate is on the lane, not the agent: `feature-implementer` and `platform-implementation` are platform-independent and always authored, so a lane's readiness is the only thing that can gate a route. All four lanes currently pass it.
- **A row's platform must be in the feature's scope (0.9.7 R3).** It is the breakdown's `platform` (the lead) or one listed in the analysis's `## Platforms in scope`. Any other platform: stop, and route the change through planning (`/dev-feature-start`). A platform is never added at implementation.
- **Multiple platforms on one row:** the task model is single-platform-per-row. If a row lists more than one platform, **stop and require it to be split into one task per platform** at `/dev-feature-start`. Do not invent a cross-platform lead agent, and do not invoke unrelated platform agents.

## 7a. Record `in-progress` before handing off

Immediately before invoking the agent, record the attempt through the helper, with the mode §6 decided — `start` for a task with no active run, `resume` or `restart` for an interrupted one:

```
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/task-state.ts" write \
  --root "<TARGET_ROOT>" --feature "<feature>" --task "<task-id>" --state in-progress \
  --mode <start|resume|restart> \
  --breakdown "<absolute Task Breakdown path>" --head "<git HEAD sha>" \
  --payload '{"platform":"<platform>"}'
```

This is what makes an interrupted run recoverable by the next one. `start` and `restart` advance the attempt counter, stamp the `runId` (`<task-id>-attempt-N`) and capture the run's **baseline** — HEAD, branch, and every pre-existing dirty or untracked file with its hash — plus the upstream fingerprints the run is built against. `resume` keeps the `runId` and `attempt` and every recorded checkpoint; the helper re-verifies the run itself and refuses (`resume-inconsistent`) if the repository no longer matches. A plain `start` over an active checkpointed run is refused (`active-run-exists`), so an interruption is never silently discarded.

Right after a `start` or `restart`, record the §5b accessibility decision and any design-reference attestation as the run's `context` checkpoint (below), so a resume re-reads them instead of deciding again.

**Write lifecycle state only through this helper.** Never hand-edit the state file, and never record lifecycle state from a platform skill or agent — the command owns lifecycle, the skill owns implementation. The one write the shared implementation methodology may make is to **append checkpoints to the active run** (`skills/platform-implementation/SKILL.md` § *Checkpoints*):

```
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/task-state.ts" checkpoint \
  --root "<TARGET_ROOT>" --feature "<feature>" --task "<task-id>" --run "<runId>" \
  --kind <context|plan|step|validation|probe|developer-testing|review> \
  --breakdown "<absolute Task Breakdown path>" --payload '<json>'
```

A checkpoint can never set a lifecycle state, and is refused for any run other than the active one.

**A validation checkpoint's `evidence` is a file, never a description** (0.9.5, DEV-23). It is optional; when given it must name an existing regular file inside the repository that the command wrote — an ignored build or test report — and the helper hashes it on the spot. Free text, a missing file, a directory, a path outside the repository (a session scratch directory), a path through a symbolic link or junction, or a new file git neither tracks nor ignores is refused at the checkpoint (`invalid-checkpoint`, with `field: "evidence"` and a `problem` code) and nothing is recorded: the agent retries that same checkpoint at once without `evidence` — describing the result in the optional one-line `summary` — or with a log the command already wrote. It never reruns a command only to fix the field. `summary` is informational only: it is never evidence, never proof that a command ran, and never changes a result. Later, a validation is credited only while its evidence file is unchanged; one whose log changed or vanished must be rerun. A record written before 0.9.5 whose evidence has no hash (`hash: null`) is read as having no evidence, with a warning, and is never rewritten.

## 7c. A new blocker found during implementation (feature work)

When the work uncovers a question that must be answered before the task can be finished correctly — a product decision, a missing contract, a design gap — it is a blocker. Don't guess the answer.

1. **Record it** through the helper (`docs/command-handoff.md` § Feature open questions, step 1):
   - `--needed-before task:<task-id>` when only this task depends on it;
   - `task:<id>,<id>` for the tasks it names;
   - `implementation` when every remaining task depends on it, **or when it is unclear which tasks do**.
2. **Stop the affected work.** Record the active run as `blocked`, with the question in `blockers`. Progress, checkpoints and code are kept. The helper refuses to resume or complete the task while the question blocks it.
3. **Explain it to the developer.** Give the question, why it blocks, and what is needed: an answer from a named person, or (their decision only) a risk acceptance or withdrawal. Never accept a risk, clear `mandatory` or answer on their behalf.
4. **Continue other work only when it is genuinely unaffected and authorised.** Continue another task only if:
   - the question is recorded for named tasks (`task:<id>`, not `implementation`); and
   - the developer confirms in the chat that the next task doesn't depend on it.

   That task still goes through every gate (§5, §6). When in doubt, record `implementation` and stop.
5. **When the question is resolved**, resume the task (`--mode resume`). The gate re-checks its questions, and the approval of any document the answer changed, at that moment.

**Found another bug during this task?** Follow `docs/command-handoff.md` § Found another bug?. It never widens this task: record it, ticket it with one confirmation, and continue the task.

## 7d. When the code-edit hook refuses an edit (feature work)

During a feature task the code-edit hook can **deny** an edit (`docs/task-state-contract.md` § Feature work: the code-edit hook):
- `FEATURE_PLAN_NOT_APPROVED`: planning isn't approved and current;
- `FEATURE_PLAN_MISSING`: the run's recorded breakdown can't be confirmed;
- `FEATURE_EXECUTION_INVALID`: the recorded value is malformed.

A deny is a hard stop, not a prompt to work around. Stop editing code. Report the refusal verbatim, then follow its recovery: run `/implement-task <feature> <task-id>` again, which re-checks §5 and offers the approval, assessment or regeneration needed, or abandon the run. Never edit task state or approval metadata to get past it. Planning documents remain editable.

Otherwise each code edit is still asked of the developer. The hook never allows a feature edit on its own.

## 8. Pass explicit resolved context to the selected agent + skill

Invoke the `feature-implementer` agent with the shared `platform-implementation` methodology and the resolved platform lane, passing these resolved, verified values as authoritative inputs (the skill must not search ambiently or guess filenames):

- absolute `TARGET_ROOT` (repository root)
- the **tool discipline** of `docs/command-handoff.md` § Autonomous Feature Flow (Read/Grep/Glob to read files and Write/Edit to change them, one shell command per Bash call, no inline code — `node -e`, `python -c` or an interpreter heredoc such as `python3 - <<EOF` — and no scratch files outside the repository)
- absolute **Feature Analysis** path
- absolute **DD** path
- absolute **Dev Plan** path
- absolute **Task Breakdown** path
- selected **task id**
- selected **task row content**
- **platform**
- **device_type** (`mobile` or `tv`) — the resolved mobile-vs-TV context signal from step 5; passed through as authoritative context. It does **not** change platform routing (§7): a `tv` task runs on the same agent, the same shared methodology and the same platform lane as a `mobile` task.
- the **design reference** — `design_reference_status`, `design_reference_type`, `design_reference`, and `figma_link` as recorded upstream
- **dependency status** (from step 6)
- **approval status** (from step 5)
- **unresolved-blocker status**
- the active **`runId`** from §7a, which every checkpoint names
- the **design and source evidence files** from §5a, when the design reference or the specification is external — checkpoints citing `design` or `requirements` pass them
- on a resumed run, the **resume verdict** from §6 — `nextStep`, `checkpoints.valid` and `checkpoints.invalidated`, `files`, `partialFiles`, `validations.carried` and `validations.rerun`, `developerTesting` and the saved `context`. It is authoritative: completed work it lists is not redone, and decisions it carries are not recomputed

Pass the actual document **paths**, preserving the source-of-truth hierarchy — do not collapse them into a single generated summary that omits the source documents:

- **Feature Analysis** — business objective, platform context, repository findings.
- **DD** — architecture, technical approach, API contracts, impacted modules, approved decisions.
- **Dev Plan** — sequencing, dependencies, rollout, rollback.
- **Task Breakdown** — the task inventory.
- **Selected task row** — current implementation scope and acceptance criteria (the completion contract).

## 9. Scope: exactly one task

Implement only the selected task — or, in a block run (§1b), the block's tasks one at a time, each within its own scope. Do **not** auto-continue to a task outside the block, implement dependency tasks, expand the task, change approved API contracts/business rules, edit the DD/plan silently, or resolve blockers. If the task cannot be completed within its approved scope, **stop, report the conflict, and recommend a new task or a DD amendment** rather than absorbing the extra work.

## 10. Completion handling (report; do not mutate status)

After the platform skill finishes, require its structured completion report and confirm it covers:

- each acceptance criterion checked individually,
- validation commands run and their exact results,
- files changed,
- applied standard IDs,
- deviations and blockers,
- the **accessibility outcome** decided in step 5b — the applicability decision and, where
  it applies, the rules cited, the mechanical checks run with their tier and result, and
  the manual verification that remains outstanding,
- the **developer-testing outcome** (`skills/platform-implementation/SKILL.md` §7a) — the
  framework detected, whether developer tests were required, the tests added or updated or
  the justification for none, the developer tests that actually ran with their real
  results, and the developer-owned debt for anything that could not be written or run,
- confirmation that no unrelated scope was added,
- confirmation that the writes landed inside `TARGET_ROOT` (not in `.claude/worktrees/…`).

**Then record the outcome — this is the one lifecycle write the command owns.** SHARED-004's task-state store is the approved task-status mechanism, and `scripts/task-state.ts` is the only way to write it. **Still never edit the Task Breakdown to flip a task's status**; the breakdown is a human-approved artifact and is not a lifecycle store.

- **All of the above satisfied** → record `complete`, passing the report as the payload:

  ```
  node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/task-state.ts" write \
    --root "<TARGET_ROOT>" --feature "<feature>" --task "<task-id>" --state complete \
    --breakdown "<absolute Task Breakdown path>" --head "<git HEAD sha>" \
    --payload '{"platform":"…","filesChanged":[…],"standardIds":[…],"validation":[{"command":"…","result":"pass"}],"acceptanceCriteria":[{"criterion":"…","met":true}],"developerTesting":{…},"deviations":[],"blockers":[]}'
  ```

  **A terminal `complete` may only be written after the verification above succeeds.** The helper enforces this structurally: it refuses `complete` unless every acceptance criterion is recorded and met (or, in a normal or trivial Execution Block, deferred to the block's verification — §1b) and at least one validation entry is present, returning `refused: complete-without-verification`. If it refuses, report that verbatim and record `failed` instead.

  **Every validation the report cites must still hold.** On a resumed run, a result carried forward is valid only while its covered files and planning basis are unchanged; anything in `validations.rerun` must have been re-run and checkpointed. A validation whose evidence file changed, was deleted or no longer resolves safely is in `validations.rerun` with that exact reason; legacy evidence that was never content-bound appears in `validations.warnings` and is credited as no evidence. The helper refuses `complete` citing a recorded validation that no longer holds (`refused: complete-with-stale-validation`) — re-run it rather than restating the old result.

**Accessibility and verification debt.** `standards/shared/verification.md` owns the
Tier 1 / Tier 2 / Tier 3 vocabulary; do not restate it here or in a platform skill.

- **Tier 1 and Tier 2 checks** — what the plugin actually ran and read a result from — go
  in `accessibility.checks`. A **failing** Tier 1/2 check blocks `complete`: record
  `failed`.
- **Tier 3 requirements** — a VoiceOver or TalkBack walkthrough, whether a label is
  *meaningful*, whether an announcement is actually heard, focus restoration after a modal
  dismiss, carousel behaviour with a screen reader active — have **no headless mechanism**
  and are never recorded as checks. Each becomes a `verificationDebt` entry with
  `domain: "accessibility"`, the rule it serves, the verification required, why the plugin
  cannot perform it, and `owner: "qa"`. **Outstanding debt does not block `complete`** —
  making it block would tie completion to device availability rather than to the state of
  the code.
- **Never present automated evidence as screen-reader proof.** A green audit means no
  detected defect on the surfaces the run reached. It is not evidence that VoiceOver or
  TalkBack was run, and `A11Y-SR-1` can never be satisfied by a Tier 1 or Tier 2 check
  (`VERIFY-2`). The helper refuses this structurally rather than trusting the report.

The payload carries both fields; keep the shape exactly as below (the helper validates it
and refuses a malformed block whatever the state):

```json
{
  "accessibility": {
    "applicable": true,
    "reason": null,
    "deviceType": "mobile",
    "standardIds": ["A11Y-ROLES-1", "A11Y-COLLECTION-1", "AND-UI-A11Y-7"],
    "checks": [
      { "ruleId": "A11Y-ROLES-1", "tier": 1, "result": "pass", "evidence": "<what was run>" }
    ]
  },
  "verificationDebt": [
    {
      "domain": "accessibility",
      "ruleId": "A11Y-SR-1",
      "requiredVerification": "TalkBack walkthrough of the changed flow",
      "whyNotAutomatable": "TalkBack cannot be driven headlessly; announcement audibility is not observable in an instrumented run",
      "owner": "qa",
      "status": "pending"
    }
  ]
}
```

An accessibility check's `evidence` is free text — what was run — and is unchanged by DEV-23; it is a different field from a validation checkpoint's `evidence`, which is a file path (§7a).

**Developer testing.** The payload of every terminal write carries the `developerTesting`
decision. The helper refuses `complete` without it (`refused:
complete-without-developer-testing`), and refuses a malformed one in any state
(`invalid-developer-testing`):

- **Not required**, or a framework exists but **no test was added or updated** → a
  `justification` is required.
- Each entry in `runs` is a developer test that **actually ran**, with result `pass` or
  `fail`, and must also appear with the same result in `validation`. A failing run blocks
  `complete`: record `failed`.
- **Required but not run** (or not writable) → a `notRunReason` and a `verificationDebt`
  entry with `domain: "developer-testing"`, `ruleId: "VERIFY-4"` and `owner: "developer"`.
  That debt is the developer's, never QA's; like all debt it does not block `complete`.

```json
{
  "developerTesting": {
    "framework": "<detected in-repo test framework, or null>",
    "required": true,
    "testsChanged": ["<test file added or updated>"],
    "justification": null,
    "runs": [{ "command": "<narrowest test command actually run>", "result": "pass" }],
    "notRunReason": null
  },
  "verificationDebt": [
    {
      "domain": "developer-testing",
      "ruleId": "VERIFY-4",
      "requiredVerification": "<the developer tests still to write or run>",
      "whyNotAutomatable": "<why they could not be written or run here>",
      "owner": "developer",
      "status": "pending"
    }
  ]
}
```

The debt entry appears only when required tests did not run; the example shows both
shapes together.

Choose validation commands from the repository's own tooling. Do **not** assume or
introduce a particular automation framework; if the repository has no mechanical
accessibility check, say so and record the requirement as debt rather than inventing a
tool to satisfy it.

**No mechanical accessibility check (0.9.5, DEV-29).** First inspect what the repository
actually has — its lint configuration and plugins, static analysers, automated accessibility
audits, UI or snapshot tests that assert roles, labels or focus. If one of them applies to the
change, run it and record it as a check; the declaration below never replaces a check that
exists. Only when none applies, record the accessibility block with `checks: []` and

```json
"noMechanicalCheck": { "reason": "<what was inspected, and why none of it reaches this change>" }
```

together with a pending, `owner: "qa"` accessibility `verificationDebt` entry for **every**
cited standard ID. The helper refuses the declaration with a placeholder reason, with any check
recorded, with a failed validation, or with a cited rule left without QA-owned debt; it does not
— and cannot — prove that no tool exists, so the reason must be specific and true. **Never record
an unrelated or stand-in check** (a `git diff`, a grep that a file is unchanged) as accessibility
evidence: it misrepresents what was proven (`VERIFY-2`). The QA handoff carries the reason and
every owed rule.

- **Verification failed** → record `failed` with the failing criteria and validation results in `blockers`.
- **A blocker or unproven dependency stopped the run** → record `blocked` with the blocker text.

The recorded `filesChanged`, `standardIds`, `validation`, `acceptanceCriteria`, `accessibility`, `developerTesting` and `verificationDebt` are what `/create-dev-qa-notes` later reads, so a QA handoff — including the list of accessibility verification still owed — no longer depends on a session transcript.

Do not report success if any acceptance criterion failed, required validation failed, a dependency is unproven, a blocker remains, the implementation deviates from the DD without approval, or changes exist only inside a worktree. **Approval is unaffected: recording lifecycle state neither confers nor revokes any document's `status`.**

**Next step (feature work).** After recording the outcome, ask where the feature stands:

```
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/feature-flow.ts" status --root "<TARGET_ROOT>" --feature "<feature>" --doc "<absolute Task Breakdown path>" --data "${CLAUDE_PLUGIN_DATA}"
```

It is read-only and always exits 0. The final report's next action is its `next_command`: the next unfinished task whose dependencies are complete (an interrupted or failed one is offered again), then — once every task is complete — the internal review, `/review-code --feature <feature>`, then the Pre-PR regression checklist, `/pre-pr feature:<feature>`. **Continue without asking** (0.9.7 R2, `docs/command-handoff.md` § Autonomous Feature Flow): the developer's planning approval covers every task of the approved plan, so run `next_command` at once with one line on what finished (`✓ T1 complete — T2`), invoking the Skill tool with `next_command.skill` and `next_command.args` verbatim, or showing `next_command.display` when that is unavailable. The same holds for the review and the Pre-PR checklist once every task is complete. Stop instead, and report one decision, on a task that failed twice the same way, an environment error, a blocker, or any stage that is not a next command (an approval, open questions). The per-task completion report goes into the task state; the chat gets that one line, and a summary of at most 8 lines at the end. Check the report's acceptance criteria against the repository's own test command and the files, never with inline code (`node -e`): inline code is asked, and the flow should raise no needless prompt. Continuing is never an approval: the next command re-runs every one of its own gates.

## Responsibility boundary

This command orchestrates (task-id resolution, repo-root resolution via the helper, document-path resolution, approval/dependency/blocker checks, upstream-chain reconciliation, the resume verdict, platform routing, hook gating, invoking the correct agent+skill, passing resolved context, and recording lifecycle state through `scripts/task-state.ts` — it is the only lifecycle writer: start, resume, restart, abandon, complete, failed, blocked). The shared implementation methodology may only append checkpoints to the run this command started. It does **not** contain Android/iOS/RN/React coding methodology, architecture guidance, review methodology, or the implementation logic itself — those live in the platform feature-implementation skills.
