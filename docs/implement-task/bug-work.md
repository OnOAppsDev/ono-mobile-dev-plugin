# /implement-task — bug work (`bug:<bug_key>`)

<!-- 0.9.10 (D10): the bug-work part of commands/implement-task.md, loaded only for a `bug:` run, so a feature run never reads it. The section numbers it cites are commands/implement-task.md's. -->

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
