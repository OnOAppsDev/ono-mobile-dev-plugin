---
description: Write QA handoff notes for a completed feature — or, with bug:<bug_key>, a gated Bug QA handoff handed to QA through one explicit approval.
argument-hint: [feature-name | bug:<bug_key> [--qa-repo=<path> | --report=<path>]]
---

**Node.js preflight — first, before any plugin script.** Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/node-preflight.mjs"`. If it exits non-zero, stop: show the developer its `message` verbatim and run nothing else — this command's helper scripts cannot run on that Node.js (README § Requirements).

Write QA handoff notes for the completed feature named in `$ARGUMENTS`, and write them to disk under the target repository.

## 1. Resolve the feature identity from `$ARGUMENTS`

Treat `$ARGUMENTS` as the feature name/slug. If it is missing or too vague to identify exactly one feature, **stop and ask** — do not guess.

## 2. Resolve one authoritative repository root (via the helper)

Run the plugin's deterministic helper — do not reimplement worktree logic here:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/resolve-target-repo-root.ts" "<candidate>"
```

(`bun` works too.) `${CLAUDE_PLUGIN_ROOT}` is substituted inline in this command's text at load time, so it expands to the installed plugin's absolute root before you run the command. `<candidate>` is the developer-supplied repo path if given, otherwise the current working directory. Read the JSON on stdout:

- Exit `0` and `ok: true` → use `targetRoot` as the single repository-root authority for the rest of this command (`TARGET_ROOT`).
- Exit `1` (path not found), exit `3`, `ok: false`, or `targetIsWorktree: true` → **stop and report.** Never write a handoff into a `.claude/worktrees/…` path.

Do not trust ambient CWD as the root on its own — the helper's `targetRoot` is authoritative.

## 2a. Handoff readiness (feature handoff)

Before anything is gathered or written, check the handoff's readiness (0.9.6, DEV-16 B4b; `docs/feature-approval-contract.md` § Feature QA handoff):

```
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/feature-qa-handoff.ts" check --root "<TARGET_ROOT>" --feature "<feature>" [--doc "<Task Breakdown path>"]
```

It is read-only, always exits 0, and needs no QA Plugin. It checks the approved planning chain, a fresh internal review without Blocking findings, every task complete, the open questions needed by the QA handoff, and — once the handoff exists — its identity, its QA contract sections and the accepted question risks it must name. Branch on `next`:

| `next` | Do |
|---|---|
| `blocked` | **Stop.** Report each blocker in one line with its `route`. When the result carries `next_command`, offer it under the Continue rule (`docs/command-handoff.md`) and chain only on an explicit yes. With several Task Breakdowns, pass the one meant as `--doc`. |
| `write` | No handoff yet: continue with step 3. |
| `approve` | The handoff exists and can be approved: go to step 10. When its approval is `approval_stale` (the plan set, the review, the task state or the accepted risks changed), first update the handoff from the current records (steps 3–7, strategy `Update`), then go to step 10. |
| `done` | The handoff is `ready-for-qa` and current. Go to step 11 (deliver): it is idempotent, so a delivered branch is only reported. |

List the review's Major findings (`majors`, each with its `id`) and every accepted question risk (`accepted_questions`, with its assumption) under the handoff's Known Limitations. The Majors are acknowledged one by one in the approval (step 10); the accepted risks are named so QA knows them.

This adds nothing to bug work: the Bug handoff below keeps its own checks (R1–R10) and approval exactly as they are.

## 3. Locate the Task Breakdown and read its frontmatter

Locate this feature's **Task Breakdown** under `TARGET_ROOT` (where the repo keeps design docs — check `docs/` conventions and the repo root; the breakdown is the generated feature artifact, never `templates/task-breakdown-template.md`). If you cannot locate exactly one Task Breakdown for the feature, **stop and ask the user for its path** — do not guess filenames.

Read its frontmatter for the values this handoff carries: `feature`, `platform`, `device_type`, `dd_link`. Carry them **verbatim** — the platform is confirmed upstream and is never re-detected here. Confirm `dd_link` resolves to a file inside `TARGET_ROOT`; if it does not, report it and continue with the link recorded as-is rather than inventing a path.

## 4. Gather what was implemented

**Read the persisted implementation record first.** `/implement-task` records what each task actually produced through the task-state store, so this no longer depends on a session transcript:

```
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/task-state.ts" read \
  --root "<TARGET_ROOT>" --feature "<feature>" --breakdown "<absolute Task Breakdown path>"
```

It always exits 0 and prints one JSON object; branch on `status`. See `docs/task-state-contract.md`. For every task recorded `complete`, the record carries `filesChanged`, `standardIds`, `validation` and `acceptanceCriteria` — that is the source for the handoff's screens/flows, the applied `I18N-*`/`A11Y-*` IDs, and the edge cases actually exercised. Note any task that is not `complete`, or whose completion is `stale`, under Known Limitations rather than describing it as delivered.

**Read the accessibility dimension from the same records — never reconstruct it.** Each task carries `accessibilityStatus`, `accessibility` and `verificationDebt`:

- `accessibilityStatus: "applicable"` → the task recorded cited rules and mechanical checks. Report the cited IDs and the checks' results.
- `accessibilityStatus: "notApplicable"` → report the recorded reason verbatim (a `tv` device type, or a surface with no accessibility relevance). Do not re-argue the decision.
- `accessibilityStatus: "notRecorded"` → the task predates the accessibility contract, or never recorded it. Say exactly that. **This is never reported as "not applicable" and never as a pass** — nothing is known, and a handoff that implies otherwise is worse than one that admits the gap.
- `accessibility.noMechanicalCheck` (0.9.5) → the implementer found no mechanical accessibility check for the change. Say so in Pending Verification with its `reason` verbatim and the cited rules; every one of them is in `qaVerificationDebt`. It is never a pass.
- `qaVerificationDebt` → every entry is verification the plugin could not perform and QA now owns. Carry each into the handoff's Pending Verification section with its `domain`, `ruleId`, `requiredVerification`, `whyNotAutomatable` and `owner`. Entries are `pending` by construction; the plugin never records them discharged.
- `developerVerificationDebt` → developer tests that could not be written or run (`domain: "developer-testing"`, `VERIFY-4`). That obligation stays with the developer: it is **never listed as owed to QA** and never goes in Pending Verification. Note it under Known Limitations as outstanding developer verification. Read the two lists from the store rather than filtering `verificationDebt` yourself.

These come from the persisted store, so they survive a lost session. Do not ask `feature-implementer` to re-derive accessibility evidence that the store already carries, and do not infer a VoiceOver or TalkBack pass from a recorded mechanical check — `VERIFY-2` forbids it.

**Then fill the gaps from `feature-implementer`.** The task breakdown carries exactly one confirmed platform, so invoke the agent with the shared `platform-implementation` methodology and that platform's lane for anything the record does not hold — narrative summary, screens/flows in user-facing language, and the build/install instructions.

| Breakdown `platform` | Agent | Shared methodology | Platform lane | Status |
|---|---|---|---|---|
| `react-native` | `feature-implementer` | `platform-implementation` | `rn-feature-implementation` | active |
| `ios` | `feature-implementer` | `platform-implementation` | `ios-feature-implementation` | active |
| `android` | `feature-implementer` | `platform-implementation` | `android-feature-implementation` | active |
| `react` | `feature-implementer` | `platform-implementation` | `react-feature-implementation` | active |

**Exactly one platform lane is ever loaded.** The agent and the shared methodology are
platform-independent; the lane resolved from the finding's platform is the only source of
platform content, and no other platform's lane or standards may be loaded.

**Readiness gate (any platform).** Before invoking, check the **resolved platform lane** for the placeholder marker — a frontmatter `description` ending "not yet authored, currently a structure-only placeholder" **and** a `## Status: Not yet authored` heading. Match on those markers only, never on the phrase appearing in ordinary prose (an authored skill may legitimately mention "structure-only placeholder" when telling an agent to stop if a *standards* file is one). If present, **stop with: "Platform QA-handoff methodology for `<platform>` is not yet authored"** — do not invoke a placeholder lane and do not write build/install instructions for a lane whose methodology does not exist. The gate is on the lane, not the agent: `feature-implementer` and `platform-implementation` are platform-independent and always authored, so a lane's readiness is the only thing that can gate a route. (When a lane is later authored and the marker is gone, the route opens automatically.) **No lane is gated today** — `react-native`, `ios`, `android` and `react` are all authored. The gate is retained because it is the invariant, not a note about any one platform: a lane added or reverted to placeholder state is caught here automatically, with no edit to this command.

If the store reports nothing recorded **and** no record of what was implemented can be found from the agent, **say so explicitly and write nothing** — a handoff of guessed test steps is worse than no handoff.

## 5. Write the handoff content

Apply the shared `mobile-testing-and-qa-handoff` skill methodology via `feature-implementer`, and have it populate `templates/qa-handoff-template.md` in full — including the i18n/RTL and accessibility check sections (citing the actual `I18N-*`/`A11Y-*` standard IDs applied during implementation, per `standards/shared/qa-handoff.md`'s `QA-A11Y-1`) and the platform-specific Build / Install / Testing Instructions section, one subsection per platform the feature touches.

Populate the frontmatter from step 3: `feature`, `platform`, `device_type`, `dd_link`, `task_breakdown_link` (the breakdown resolved in step 3), `status: draft`, `generated_by: create-dev-qa-notes`, `date`. Always write `status: draft`, and never any `approved_*` or `acknowledged_majors` field — `ready-for-qa` comes only from the approval in step 10. Do not add a `doc_schema_version`; the QA handoff is not one of the versioned kinds in `docs/planning-doc-contract.md`.

**Write it as delimited frontmatter** — the file opens with `---`, the block closes at the next line that is exactly `---`, and `# QA Handoff` follows it. Not a fenced ` ```yaml ` block: these fields exist to be read by tooling, and a fence is document content. This is the `delimited` encoding `docs/planning-doc-contract.md` resolves first when both forms could match.

## 6. Decide the existing-file strategy

The target path is `TARGET_ROOT/docs/qa/{FEATURE-NAME}-qa-handoff.md`. If a handoff already exists there for this feature, ask the developer how to handle it — `Overwrite` / `Update` (merge the new findings into the existing notes) / `Preserve` (write to a new filename) / `Version` (rename the existing file, e.g. append `-v1`, before writing). **Never blindly overwrite an existing QA handoff** — it may already be in QA's hands.

## 7. Write the file

Create `TARGET_ROOT/docs/qa/` if it does not exist, and write the completed document to the path chosen in step 6, per `QA-FILE-1`. Verify the resolved path is inside `TARGET_ROOT` before writing — any path that escapes it or resolves under `.claude/worktrees/…` → stop and report.

## 8. Record the handoff in the Task Breakdown

The Task Breakdown is the canonical index of every artifact produced for the feature, so a later command finds this handoff by following a link rather than by guessing at path conventions or searching the filesystem. Set `qa_handoff_link` in the breakdown's frontmatter to the path actually written in step 7 — repository-relative, and the real filename if step 6 chose `Preserve` or `Version`:

```yaml
qa_handoff_link: docs/qa/{FEATURE-NAME}-qa-handoff.md
```

Add the field after `dev_plan_link` if it is absent; update its value in place if it is already there. Per `QA-LINK-1`:

- **Touch that one line only.** Leave every other line of the breakdown byte-identical, including its `doc_schema_version` — recording a produced artifact is not a schema change, and `qa_handoff_link` is an additive field outside the versioned contract (`docs/planning-doc-contract.md` § Known limitations).
- **Never rewrite `feature`, `status`, `author`, or `date`** — the same keys the migration framework protects. Writing this link neither confers nor revokes approval.
- If the breakdown cannot be written (missing, read-only, ambiguous frontmatter), **report that the link was not recorded and name the path the handoff was written to.** The handoff itself already exists on disk; do not delete or roll it back.

## 9. Report

Report the absolute path written, the existing-file strategy applied, and whether `qa_handoff_link` was recorded in the Task Breakdown. The handoff is `status: draft`; continue with step 10.

## 10. Approve the handoff (feature) — the ready decision

Run the readiness check of step 2a again. If `next` is `blocked`, stop and report as there. If it is `approve`, present the ready decision in a few lines: the handoff path, the review counts, each Major finding the approval acknowledges, one by one, and the accepted question risks QA is told of. Add the line: `Delivery on approval: one commit, push of <branch>, draft PR to <base>. Merge and release are not included.`

**Then make the decision call at once** (0.9.7 R3, `docs/command-handoff.md` § Approving a feature planning document): run `approval_request.command` exactly as given, as its own Bash command, with `<your name>` replaced by the git identity `<user.name> <user.email>` — one simple command, every path literal, one `--ack-major` per Major finding. No chat question, no typed name: the developer answers Claude Code's own permission prompt, and **the developer's Yes is the ready decision**. **No** records nothing: stop and say the flow resumes here. The helper takes the feature lock, re-checks every precondition, and writes `status: ready-for-qa`, `approved_by`, `approved_fingerprint`, `approved_upstream` and `acknowledged_majors`. Report a refusal verbatim, with its route.

Never edit `status` or any `approved_*` field by hand: a hand-set `ready-for-qa` verifies as not approved. Any later change to the handoff, the plan set, the review, the task state or the accepted risks makes the approval stale (`feature-qa-handoff.ts verify`).

## 11. Deliver (feature) — as authorised in advance

0.9.7 R3 (REQ-097-DEL). After a current ready decision, the same delivery as bug work: one commit, the push, a draft PR. Merge and release are never done here.
1. **Readiness before the commit.** Run `node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/pr-readiness.ts" check --root "<TARGET_ROOT>" --contract 1 --work feature:<feature> [--base "<base>"]`. Take the paths to commit from `documents.required` and the reviewed code it lists, and nothing else: no unrelated file, and never a secret.
2. **One commit.** Run `git add -- <those paths>`, then `git commit -m "feat(<feature>): <one-line summary>"`, optionally with more `-m "<paragraph>"` (a body or a `Co-Authored-By:` trailer). A literal `$` is written `\$` inside double quotes. Never use `--amend`, `--no-verify` or `-a`, nor `-F` or a command substitution. If the branch already carries that commit and nothing is left to commit, skip to step 3.
3. **Readiness after the commit.** Run the same `check` again. Push only on `ready_for_pr: true`. Otherwise report each `blockers[].message` and stop (the commit stays local).
4. **Push:** `git push -u origin <branch>`. Never force, never another branch, never a tag.
5. **Draft PR:** write `pr_metadata.description_markdown` to a file outside the repository, then `gh pr create --draft --base "<base>" --title "feat(<feature>): <summary>" --body-file "<file>"`. When `gh` is unavailable, or the remote is not a GitHub repository, show the description and the compare link instead; the developer opens it. When a pull request already exists for the branch, report it.

Platform Guardian 0.9.4 and later adds no prompt for this authorised delivery; it still runs its own refusals first (protected branch, secrets, documents left out). An older Guardian asks once each for the commit and the push. A push whose destination is protected, redirected by git configuration or can't be determined is refused (`docs/guardian-integration.md` § 12). The plugin's `confirm-decision-calls` hook lets exactly these forms through without another prompt only after a current ready decision: the feature QA handoff `ready-for-qa` and current (`feature-qa-handoff.ts check` → `done`). The push and the draft PR also need `ready_for_pr: true`.

**Report, in at most 8 lines:** the PR (or its compare link), the handoff path and status, tests, review, and `qa_next_action`. Use exactly these lines and nothing else — no headings, no sub-bullets, no list of uncommitted files: `PR:` the link · `Changed:` one sentence · `Tests:` the runs and results · `Review:` the counts · `Not verified:` one line, the detail stays in the handoff · `Next:` the QA next action, and at most two `Note:` lines for what the developer must know. **8 lines in total, never more**: anything longer goes into the QA handoff, and the note points to it (R1-F3). QA runs it with the QA team's own plugin (`qa_next_action_owner: "qa"`); this plugin never registers a build, never merges and never releases.

## Bug handoff (`bug:<bug_key>`)

**Decision calls** (`docs/command-handoff.md` § *Bug Flow decision calls*): run each decision call below exactly as written, as its own Bash command — the script named by `${CLAUDE_PLUGIN_ROOT}` (or the absolute path it stands for), never through a shell variable, wrapper, script, `eval` or substitution, and never joined to another decision.

Without a `bug:` prefix, nothing in this section applies: the feature handoff above is the whole command, unchanged. With `bug:<bug_key>`, §2 still resolves `TARGET_ROOT`, and this section replaces §1 and §3–§9. The handoff is `docs/qa/bug-<bug_key>-qa-handoff.md` (`templates/qa-bug-handoff-template.md`, contract in `docs/bug-work-plan-contract.md` § *QA handoff*). It is generated and approved only through `scripts/qa-handoff-gate.ts`.

1. **The evidence source.** The readiness check resolves the bug's canonical evidence snapshot, `docs/bugs/<bug_key>/bug-report.json`, by itself — and a QA bug's live state through the QA repository it records — so no source is passed. `--qa-repo=<path>` or `--report=<path>` is only an explicit override. Ask for one, once, only when R2 reports `BUG_EVIDENCE_SOURCE_REQUIRED`; never guess it.
2. **Check readiness (R1–R9):**

   ```
   node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/qa-handoff-gate.ts" check bug:<bug_key> --root "<TARGET_ROOT>" [--qa-repo "<path>" | --report "<path>"]
   ```

   Show each check's result in one line. Branch on `next`:
   - `blocked`: **stop.** Report every blocker with its `route`, for example `/analyze-bug` for a stale or reopened bug, `/implement-task` for an incomplete task, `/verify-fix-cycle` when the cycle's consolidated developer verification (R10) is missing, stale, incomplete or failed, or `/review-code --bug` for a missing, stale or blocking review. When the result carries `next_command` (the first blocker's route, with nothing left to fill in), offer it in one short message — `Handoff blocked: <blocker>. Next: <what it does>. Continue?` — and chain only on an explicit yes. Then invoke the Skill tool with `skill` set to `next_command.skill` and `args` set to `next_command.args`, verbatim; never a bare command name. If that invocation is unavailable or fails, show `next_command.display` as the command to run, and never guess another. A route with a placeholder, such as `/analyze-bug <bug-ref>`, is only reported. The next command re-runs every one of its own gates, and chaining never replaces an approval (`docs/command-handoff.md`).
   - `done`: the handoff is already `ready-for-qa` and current. Report it and the QA next action, then stop. Nothing is regenerated.
   - `generate`: go to step 3.
   - `approve`: go to step 4.

   A partial QA context (QA ownership state unavailable) is a warning to show, not a blocker.
3. **Generate the draft.** Write the build/install/testing instructions through `feature-implementer` with the shared `platform-implementation` methodology and the plan's platform lane. Use the same lane table and readiness gate as §4, and the `mobile-testing-and-qa-handoff` methodology for the instructions. Save them to a file outside `TARGET_ROOT`, using `###` headings only, one subsection per platform. Then run:

   ```
   node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/qa-handoff-gate.ts" generate bug:<bug_key> --root "<TARGET_ROOT>" [--qa-repo "<path>" | --report "<path>"] --date <YYYY-MM-DD> --build-instructions "<file>"
   ```

   It writes every other section deterministically: bug summary, fix claim, reproduction scenario (verbatim from the plan), developer verification (the automated evidence from task state and the cycle's consolidated verification result, its surfaces and its artifact — never per-task "how to verify" steps), regression scope, known limitations, and QA-owned pending verification. Inputs that changed regenerate the handoff as a draft, and any earlier approval no longer holds. It never overwrites a file at that path that is not this bug's handoff.
4. **Present the ready decision in a few lines** (`docs/command-handoff.md` § Autonomous Bug Flow). Show:
   - the bug and its fix cycle; for cycle n ≥ 2, *first*: the failed prior fix, why it was insufficient, and the cycle's verification delta (the handoff is always the current cycle's; an earlier cycle's approval never carries over);
   - tests and verification (automated, or by the developer), and developer-owned VERIFY-4 debt;
   - the review result, and **each Major finding** in one line (id, location, rule) — its full text is in the review record;
   - the QA verification debt and the QA next action (`qa_next_action`). When the bug has no QA bug id, say plainly that QA must create or bind a QA bug before `/register-build --fixes`. Both are QA's steps (`qa_next_action_owner: "qa"`), run with the QA team's own plugin: the developer runs neither, does not need that plugin, and this plugin never registers a build;
   - and, last: **On Yes: hand to QA, then one commit, push of `<branch>`, draft PR to `<base>`. Merge and release are not included.**
5. **Make the decision call at once**, with one `--ack-major` per Major finding listed. Major findings are acknowledged explicitly, one by one, never implicitly. `--by` is the git identity, never asked:

   ```
   node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/qa-handoff-gate.ts" approve bug:<bug_key> --root "<TARGET_ROOT>" [--qa-repo "<path>" | --report "<path>"] --by "<user.name> <user.email>" --ack-major <id> …
   ```

   Claude Code's prompt for this call lists the Majors it accepts; **the developer's Yes is the ready decision.** The helper re-checks R1–R9, then records `status: ready-for-qa`, `approved_by`, `acknowledged_majors` and `approved_fingerprint`; the fingerprint binds the handoff body, its input fingerprint and the acknowledgements. Report a refusal verbatim.

   **No** (not run): the handoff stays a draft, nothing is delivered. Rerunning `/create-dev-qa-notes bug:<bug_key>` returns to this step without regenerating it.
6. **Deliver**, as authorised: one commit, the push, a draft PR. Merge and release are never done here.
   1. **Readiness before the commit.** Run `node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/pr-readiness.ts" check --root "<TARGET_ROOT>" --contract 1 --work bug:<bug_key> [--base "<base>"]`. Take the paths to commit from `documents.required` and the reviewed code it lists, and nothing else: no unrelated file, and never a secret.
   2. **One commit.** Run `git add -- <those paths>`, then `git commit -m "fix(<bug_key>): <one-line summary>"`, optionally with more `-m "<paragraph>"` (a body or a `Co-Authored-By:` trailer). A literal `$` is written `\$` inside double quotes. Never use `--amend`, `--no-verify` or `-a`, nor `-F` or a command substitution.
   3. **Readiness after the commit.** Run the same `check` again. Push only on `ready_for_pr: true`. Otherwise report each `blockers[].message` and stop (the commit stays local).
   4. **Push:** `git push -u origin <branch>`. Never force, never another branch, never a tag.
   5. **Draft PR:** write `pr_metadata.description_markdown` to a file outside the repository, then `gh pr create --draft --base "<base>" --title "fix(<bug_key>): <summary>" --body-file "<file>"`. When `gh` is unavailable, show the description and the compare link instead; the developer opens it.

   Platform Guardian 0.9.4 and later adds no prompt for this authorised delivery; it still runs its own refusals first (protected branch, secrets, documents left out). An older Guardian asks once each for the commit and the push. A push whose destination is protected, redirected by git configuration or can't be determined is refused (`docs/guardian-integration.md` § 12). The plugin's `confirm-decision-calls` hook lets exactly these forms through without another prompt only after a current ready decision: QA handoff `ready-for-qa` and current. The push and the draft PR also need `ready_for_pr: true`.
7. **Report, in at most 8 lines:** the PR (or its compare link), the handoff path and status, tests, review, and the QA next action: for example `/register-build <build-id> --fixes bug:<qa_bug_id> --surfaces …`, run by QA with the QA team's own plugin once CI produces the build. Use exactly these lines and nothing else — no headings, no sub-bullets, no list of uncommitted files: `PR:` the link · `Changed:` one sentence · `Tests:` the runs and results · `Review:` the counts · `Not verified:` one line, the detail stays in the handoff · `Next:` the QA next action, and at most two `Note:` lines for what the developer must know. **8 lines in total, never more**: anything longer goes into the QA handoff, and the note points to it (R1-F3).

   Never edit `status` or any `approved_*` field by hand. This command never registers a build, never writes task state, the plan or the review record, never merges and never releases.
