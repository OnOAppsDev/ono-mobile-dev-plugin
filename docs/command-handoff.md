# Command handoff — the next command and how it is continued

A Bug Flow helper that knows what comes next returns it as data, in one shape, built only by `scripts/next-command.ts`:

```json
{ "skill": "ono-mobile-dev-plugin:implement-task", "args": "bug:YET-1052 T1", "display": "/implement-task bug:YET-1052 T1" }
```

- `skill` is the command fully qualified with the plugin's name, read from `.claude-plugin/plugin.json`. A plugin command is invoked through the Skill tool only by this qualified name; the bare name (`implement-task`) is not a skill Claude Code knows, which is what failed with "Args from unknown skill".
- `args` are the command's arguments, exactly — never rebuilt, reordered or extended. A Bug command never carries an evidence source (`--report`, `--qa-repo`): once `/analyze-bug` persisted the canonical evidence snapshot, every later command resolves it.
- `display` is the slash command a developer can copy and run.

Which helper returns it:

| Helper | Field | Next command |
|---|---|---|
| `analyze-bug.ts start` → `BUG_PLAN_APPROVED` | `next_command` | `implement-task bug:<key> <first unfinished task>`; once the cycle's tasks are done, `verify-fix-cycle bug:<key>`, then `review-code --bug <key>` once that passed |
| `bug-implementation.ts status` | `next_command` | the cycle's next unfinished task; then `verify-fix-cycle bug:<key>`; then `review-code --bug <key>` |
| `bug-review.ts context` → `BUG_TASK_STATE_MISSING` | `next_command` | `implement-task bug:<key> <first task of the cycle>` |
| `bug-review.ts context` → `BUG_VERIFICATION_REQUIRED` | `next_command` | `verify-fix-cycle bug:<key>` |
| `bug-verification.ts check` | `next_command` | `review-code --bug <key>` once passed; `verify-fix-cycle bug:<key>` while missing, stale or incomplete; the failed task when an item failed in implementation |
| `bug-review.ts record` → `BUG_REVIEW_RECORDED` | `next_command` | `pre-pr bug:<key>` (0.8.0 — the Pre-PR regression checklist; its record then offers `create-dev-qa-notes bug:<key>`) |
| `qa-handoff-gate.ts check` → `HANDOFF_BLOCKED` | `next_command` | the first blocker's route, when it needs no placeholder filled |

Feature Flow (0.8.0) and the steps both flows now share:

| Helper | Field | Next command |
|---|---|---|
| `feature-flow.ts status` | `next_command` | `dev-design-start <feature>` · `dev-feature-start <feature>` · `implement-task <feature> <next unfinished task>` · `review-code --feature <feature>` · `fix-review-comments <record>` · `pre-pr feature:<feature>` — or none, with `waiting_on` naming the human approval (`<path>:<line>` of `status:`) and `after_approval` the command that follows it |
| `feature-review.ts record` → `FEATURE_REVIEW_RECORDED` | `next_command` | `pre-pr feature:<feature>`; `fix-review-comments <record>` when a Blocking finding was recorded |
| `feature-review.ts context` → `FEATURE_TESTING_REQUIRED` | `next_command` | `implement-task <feature> <first unfinished task>` |
| `pre-pr.ts gate` → a blocker | `next_command` | `review-code --bug <key>` / `--feature <feature>`, `verify-fix-cycle bug:<key>`, or `fix-review-comments <record>` |
| `pre-pr.ts record` → `PRE_PR_RECORDED` | `next_command` | `create-dev-qa-notes bug:<key>` for bug work; none for a feature — the work is ready for a pull request, which the Platform Guardian opens |

A feature stage waiting on a human approval has no `next_command`: it carries an `approval_request` (§ Approving a feature planning document) and names what follows in `after_approval`, whose own gate re-reads the verified approval.

A route that still has a placeholder (`/analyze-bug <bug-ref>`) is never turned into a next command: the developer supplies it.

The same module builds subagent types: `bug-implementation.ts gate` returns `delegate.subagent_type` (`<plugin>:feature-implementer`) and `analyze-bug.ts start` returns `planner.subagent_type` (`<plugin>:feature-architect`) whenever plan content is to be written.

## Continuing

1. **Offer it in one short message** — what finished, what is next, `Continue?`. For example:

   ```
   Bug plan approved.
   Next: implement Cycle 1 (T1).
   Continue?
   ```

2. **Chain only on an explicit yes.** Silence, an unrelated reply, or an approval given for something else is not a yes.
3. **Invoke the Skill tool** with `skill` = `next_command.skill` and `args` = `next_command.args`, verbatim. Never a bare command name, never args rebuilt from memory, and the developer never retypes anything.
4. **Fallback.** If the Skill tool is unavailable or the invocation fails, show `next_command.display` as the command to run. Never guess another skill name or another form.

Chaining is a convenience, never an approval. The invoked command re-runs every one of its own gates and preconditions — approval, evidence, task state, branch — exactly as if the developer had typed it. A human approval gate (plan approval, QA handoff approval, a commit) is never skipped or implied by continuing.

## Approving a feature planning document

0.9.6 (DEV-16 B2). A Feature Analysis, a Detailed Design, and the Dev Plan and Task Breakdown (approved together, as one set) are approved for exactly the content the developer reviewed — `docs/feature-approval-contract.md`. When `feature-flow.ts status` returns `awaiting-approval`, it carries `approval_request`; every Feature Flow command handles it the same way:

1. **Ask the question, verbatim.** Show `approval_request.question` in one message, after one line on what was written. It names the documents and the one answer that approves. Never rephrase it, never answer it for the developer, never ask it twice for the same content.
2. **Record an approval only on that answer.** Only a reply that is `approval_request.answer` with the developer's own name — `Approve, as <name>`, or `Reconfirm, as <name>` for a document approved before 0.9.6 — is an approval. "Yes", "ok", "continue", "looks good", a thumbs-up, or an answer to another question is **not**: respond to it and leave the documents unapproved. The approver is the name the developer gave; never infer it.
3. **Run the request's command — exactly that call.** Run `approval_request.command` as its own Bash command, replacing only `<your name>` with the name from the answer. Do not put the script path or any argument into a shell variable, a wrapper, a script, `eval` or a substitution, and do not join it to another decision: the Platform Guardian reads this call to show the developer exactly which decision, by whom, on what — and asks them to confirm it. If `approval_request.command` is `null`, do not compose one: follow `migrate_first` or `command_unavailable`.
4. **Migrate first when asked.** When `approval_request.migrate_first` lists documents, load each through the `planning-doc-migration` skill (frontmatter only — migration never approves), then run `feature-flow.ts status` again and use the new request: its fingerprint is the migrated content's.
5. **A refusal is reported, never worked around.** If the helper refuses (`FINGERPRINT_MISMATCH` — the content changed since the question was asked; `UPSTREAM_NOT_APPROVED`; a lock outcome), report it verbatim, run `feature-flow.ts status` again and ask its fresh question. Never edit `status`, `approved_by` or `approved_fingerprint` by hand, and never tell anyone to.
6. **Then continue as usual.** After the approval is recorded, run `feature-flow.ts status` again and offer its next step under § Continuing.

`approval-invalid` means the documents cannot be approved as they are (`approval.reasons`): report the message verbatim and offer its `next_command`, which regenerates or corrects them.

**What the answer does not cover.** The Guardian's confirmation, the answer and the recorded fingerprint all concern one decision on one content. A later change to that content, to a bound field or to the upstream document makes the approval stale, and the flow asks again; re-approving unchanged content changes nothing downstream.

