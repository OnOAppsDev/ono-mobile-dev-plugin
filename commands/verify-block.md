---
description: Verify a feature's Execution Block once, as a whole — one consolidated checklist after every task of the block is implemented and its automated checks passed (feature:<feature>/B<n>).
argument-hint: feature:<feature>/B<n>
---

**Node.js preflight — first, before any plugin script.** Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/node-preflight.mjs"`. If it exits non-zero, stop: show the developer its `message` verbatim and run nothing else — this command's helper scripts cannot run on that Node.js (README § Requirements).

Verify the **Execution Block** named in `$ARGUMENTS` (`feature:<feature>/B<n>`) in one session (0.9.10). Every task of the block already ran its automated checks inside `/implement-task`; what remains is the block's verification scenario and the criteria its tasks deferred to it — the whole block at once, never task by task. It is the Bug Flow's consolidated fix-cycle verification, applied to a block: the same helper, the same results, the same one decision call, the same staleness rules (`docs/planning-doc-contract.md` § *Execution Blocks*). Never re-derive the checklist, its results or its freshness in prose.

This command verifies; it never changes code, task state or the plan, and never commits.

## 1. Resolve

`$ARGUMENTS` must be `feature:<feature>/B<n>`; otherwise stop and ask for it. Resolve `TARGET_ROOT` exactly as `/implement-task` §2 does. Quote the work id in every command — it is one shell word.

## 2. Generate, or resume, the checklist

```
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/bug-verification.ts" generate "feature:<feature>/B<n>" --root "<TARGET_ROOT>"
```

| `outcome` | Do |
|---|---|
| `VERIFICATION_GENERATED` | A new checklist. Continue. |
| `VERIFICATION_CURRENT` | Fresh: resume it. Recorded results stay; only open items are walked. |
| `VERIFICATION_REGENERATED` | The earlier one was stale (`stale_reasons`). Say so in one line, then continue. |
| `BLOCK_INCOMPLETE` | **Stop.** A task of the block is open; offer `next_command` (the block's run). |
| `PLAN_NOT_APPROVED` · `BREAKDOWN_MISSING` · `BLOCK_UNKNOWN` | **Stop** and give the `route`. |
| `AUTOMATED_TESTING_FAILED` · anything else | **Stop** and report `reason`. |

## 3. Automated evidence first

Without asking anyone, run:

```
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/bug-verification.ts" automated "feature:<feature>/B<n>" --root "<TARGET_ROOT>"
```

- `VERIFICATION_AUTOMATED` or `VERIFICATION_CURRENT` — a **trivial** block with nothing deferred, no debt and passing automated checks and developer tests for every task: verified, no walk and no question. Go to §5 `passed`.
- `MANUAL_VERIFICATION_REQUIRED` · `VERIFICATION_DEBT` · `AUTOMATED_EVIDENCE_MISSING` — a person walks it (§4). A normal or high-risk block's scenario is always walked. Without asking whether to start, show what is needed: `Automated checks:` one line per command and result, then `Manual verification needed (<B<n>>):` one line per open item.
- Anything else — stop and report `reason` verbatim.

## 4. Walk the checklist in one session

Walk the open items surface by surface, as the artifact groups them — each item on every surface listed under it; one surface never stands for another — in plain steps from the item's title and details, with no implementation details unless asked. At the end, ask for all results in one go: for each item and surface `pass`, `fail`, `blocked` or `not_run`, with notes and evidence where there are any; when the artifact lists VERIFY-4 developer debt, ask whether the developer accepts it explicitly. Write them as a JSON array — `[{"id":"V1","surface":"<surface>","result":"pass","notes":"…","evidence":"…"}]`, with `"route"` and `"task"` on a failure. For a `fail`, ask where it goes back to: `implementation` with the block's task to fix (the approved design holds and the code is wrong) or `replan` (the design or the breakdown is wrong). **Decision calls** (`docs/command-handoff.md` § *Bug Flow decision calls*): run each decision call below exactly as written, as its own Bash command — the script named by `${CLAUDE_PLUGIN_ROOT}` (or the absolute path it stands for), never through a shell variable, wrapper, script, `eval` or substitution, and never joined to another decision.

Record the results with the one decision call:

```
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/bug-verification.ts" record "feature:<feature>/B<n>" --root "<TARGET_ROOT>" --results "<results json>" --by "<git user.name> <<git user.email>>" [--accept-debt]
```

The results file is written outside `TARGET_ROOT`; `--by` is the repository's git identity, never asked. Claude Code's prompt for this call is the developer's one confirmation of the results. Report a refusal verbatim; never edit the artifact by hand. Another bug found while walking: `docs/command-handoff.md` § Found another bug? (work `feature:<feature>`).

## 5. Report and continue

- **`passed`** — `✓ <B<n>> verified (<automated | by the developer>)`. Then run `node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/feature-flow.ts" status --root "<TARGET_ROOT>" --feature <feature>` and continue with its `next_command` without asking (the next block's run, the next task, or the review), invoking the Skill tool with `next_command.skill` and `next_command.args` verbatim (fall back to `next_command.display`) — every next command re-runs its own gates.
- **`failed`** — do not continue. Report the failed item, surface and notes. An `implementation` failure offers `next_command` (the named task, re-implemented as a new attempt) and waits for the developer; a `replan` failure gives the `route` (`/dev-feature-start <feature>`): the breakdown changes and is approved again.
- **`incomplete`** — report what is open; rerunning this command resumes it.
