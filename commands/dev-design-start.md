---
description: Turn an approved feature analysis into a Detailed Design (DD) document.
argument-hint: [feature-name]
---

**Node.js preflight — first, before any plugin script.** Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/node-preflight.mjs"`. If it exits non-zero, stop: show the developer its `message` verbatim and run nothing else — this command's helper scripts cannot run on that Node.js (README § Requirements).

**Tool discipline** (`docs/command-handoff.md` § Autonomous Feature Flow): write documents with the Write tool and read files with Read, Grep and Glob; run each helper call as its own Bash command in its simple form — never a heredoc, a shell variable, `| head` or a second command, and never inline code (`node -e`, `python -c`): reason from the code, or run the repository's own tests — so the flow raises no needless prompt. Subagent prompts carry the same rule.

Turn an approved feature analysis into a Detailed Design (DD).

1. Take `$ARGUMENTS` as the feature name and locate its `templates/feature-analysis-template.md` from a prior `/analyze-feature` run.

   **Load it through the `planning-doc-migration` skill (`--kind feature-analysis`) before reading anything from it.** That skill is the single compatibility layer for planning-document frontmatter: it detects an analysis written against an older contract, migrates its frontmatter in place, and hands you exactly one shape to read. Do not carry your own tolerance for older shapes here, and never hand-edit an analysis's frontmatter to make it load. If the skill reports `needs-input`, answer its batched questions with the developer before continuing; if it reports any other non-`current`/`migrated` status, stop and report it verbatim.

   Then confirm the analysis is **approved** — a verified, content-bound approval, never just `status: approved`: run `feature-flow.ts status` (below) and continue only when its stage is past the analysis — or is `design-missing` with `planning_approval: "deferred"`: a first-time draft analysis, approved later with the DD and the plan as one decision (0.9.7 R2). If it is `awaiting-approval` for the analysis (not approved yet; approved before 0.9.6 and awaiting reconfirmation; or changed since its approval), handle its `approval_request` exactly as `docs/command-handoff.md` § Approving a feature planning document says, and continue only once the approval is recorded. **Migration never changes approval**: a legacy analysis that migrates successfully still needs its approval, or its reconfirmation.

   If the stage is `questions-blocking`, open questions must be answered before the Design is written: handle it as `docs/command-handoff.md` § Feature open questions (step 6) says, and do not write the DD.
2. Read the `platform`, `device_type`, `design_reference_status`, `design_reference_type`, `design_reference`, and `figma_link` fields from the approved feature analysis — do not re-run platform or device-type detection, and **never re-ask for design input that `/analyze-feature` already recorded.** After step 1 these fields are always present in their current shape.

   Also read the analysis's `surface` and `capability` fields and its `## Project Knowledge Context` section — the confirmed surface and the capability context `/analyze-feature` resolved — and carry them into the design rather than rediscovering them. Read the six `repo_knowledge_*` fields and the analysis's repository-context section, then re-resolve current knowledge with the `repo-knowledge-consumer` skill so the DD is built against what the repository knows **now**, not only what it knew when the analysis was approved. If the fingerprint has moved since, note it in one line and continue — the consumer skill has already routed affected categories to live derivation or to verify-on-use.

   **When step 1 reported a migration, record it in the DD's §23 Assumptions:** the version the analysis was migrated from; that any field listed in its `migration_inputs` was supplied by a human at migration time rather than at approval time; and — for an analysis migrated from below v3 — that its `## Repo Conventions Detected` section is an embedded point-in-time observation rather than a citation, since the framework never rewrites bodies. Prefer canonical knowledge over that embedded snapshot where the two disagree, and note the disagreement there too.
2a. **Consistency preflight — has the feature analysis moved since this DD was generated?** If a DD already exists for this feature, compute the analysis's body fingerprint and compare it to the DD's recorded `source_fingerprint`:

   ```
   node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/task-state.ts" fingerprint --file "<absolute feature analysis path>"
   ```

   A mismatch means the analysis changed after this DD was built. That is the expected entry point for an upstream change, not an error — report it and continue into the re-entry choice below. Absent means unknown, never mismatch. If the analysis itself needs amending first, say so and name the recovery: **"Amend and re-approve the feature analysis, then run `/analyze-feature` if it must be regenerated."**

2b. **Before the re-entry choice, surface what already exists downstream.** If a Task Breakdown exists for this feature, read its lifecycle state and report the one-line summary — how many tasks are recorded, how many are `complete`, how many would become `Modified` or `Removed`:

   ```
   node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/task-state.ts" read \
     --root "<TARGET_ROOT>" --feature "<feature>" --breakdown "<absolute Task Breakdown path>"
   ```

   The skill's Step 2 then asks whether to `Overwrite` / `Update` / `Preserve` / `Version` the existing DD. That decision is materially different when eight tasks are already implemented, so it must not be made blind.

2c. **Read the answers for the Design.** Read the feature's open questions, as `docs/command-handoff.md` § Feature open questions (Before writing a document) says, with `impact` `dd`: each answer is written into the DD where its decision is described, with its token; each accepted risk covering `design` is recorded as the assumption it was accepted on. Pass them to the skill in step 5. A question raised while designing is recorded the same way (steps 1–2).

3. Apply the `dev-design-start` skill methodology (shared mechanics) via the `feature-architect` agent, which runs the shared `platform-planning` methodology against exactly one resolved planning lane, to build the DD's Technical Implementation Approach and Impacted Modules. The platform was already confirmed by the user during `/analyze-feature` and is carried in the approved feature analysis's frontmatter — read it from there and route on it. Never re-detect the platform here, and never split the feature across multiple platforms. What follows for the document's shape is the skill's Step 6.

   | Frontmatter `platform` | Agent | Shared methodology | Planning lane | Status |
   |---|---|---|---|---|
   | `react-native` | `feature-architect` | `platform-planning` | `rn-dev-planning` | active |
   | `ios` | `feature-architect` | `platform-planning` | `ios-dev-planning` | active |
   | `android` | `feature-architect` | `platform-planning` | `android-dev-planning` | active |
   | `react` | `feature-architect` | `platform-planning` | `react-dev-planning` | active |

   **Several platforms in scope (0.9.7 R3).** When the analysis has a `## Platforms in scope` section, run the `feature-architect` once per platform — the lead platform first, then each listed one. Each run loads exactly that platform's planning lane and writes that platform's part of the DD's Technical Implementation Approach and Impacted Modules, under one subsection per platform. The cross-platform contract (the shared interface, data and error model, the order of delivery) is written once, by the lead run. Such a DD is always `Comprehensive` (`skills/dev-design-start/SKILL.md` Step 2). It names every **sensitive file** the integration touches (manifests, entitlements, permissions, native bridges, dependency manifests, SDK configuration and keys) and marks the work `Security-sensitive: yes` when it handles credentials, personal data, permissions or a native bridge.

   **Exactly one planning lane is ever loaded.** The agent and the shared methodology are
   platform-independent; the lane resolved from the confirmed platform is the only source of
   platform content, and no other platform's lane or standards may be loaded.

   - **Readiness gate (any platform).** Before invoking, check the **resolved planning lane** for the placeholder marker — a frontmatter `description` ending "not yet authored, currently a structure-only placeholder" **and** a `## Status: Not yet authored` heading. Match on those markers only, never on the phrase appearing in ordinary prose (an authored skill may legitimately mention "structure-only placeholder" when telling an agent to stop if a *standards* file is one). If present, **stop with: "Platform design methodology for `<platform>` is not yet authored"** — do not invoke a placeholder lane, do not substitute the shared methodology alone for the missing platform vocabulary, and do not author it here. The gate is on the lane, not the agent: `feature-architect` and `platform-planning` are platform-independent and always authored, so a lane's readiness is the only thing that can gate a route. (When a lane is later authored and the marker is gone, the route opens automatically.) **No lane is gated today** — `react-native`, `ios`, `android` and `react` are all authored. The gate is retained because it is the invariant, not a note about any one platform: a lane added or reverted to placeholder state is caught here automatically, with no edit to this command.
4. **Use the design information the feature analysis already recorded — never ask for it again.** Apply exactly one branch:

   - `figma_link` is set (`design_reference_type: figma`) → read the design through the Figma MCP.
   - `design_reference` is set (type `document` / `screenshots` / `existing_ui` / `other`) → read and use that reference through the appropriate available mechanism: the file/URL for a document or exported mockups, the named screen's actual implementation in this repo for `existing_ui`.
   - `design_reference_status: not_required` → continue and generate the DD with no design input. This is the expected path for technical migrations, refactors, dependency upgrades, infrastructure work, performance improvements, and other behavior-preserving changes.
   - The feature analysis indicates new or changed user-facing UI but carries neither `figma_link` nor `design_reference` (for example `design_reference_status: pending`, or a `not_required` that contradicts the UI changes described) → **stop and ask for a design reference, then wait.** Do not generate any part of the DD, and do not accept "there is no design" as an answer — a design reference is mandatory for UI work.

   If a provided design reference cannot be accessed — Figma MCP failure (auth, invalid URL, MCP unavailable, timeout), or a recorded non-Figma reference that cannot be found or read — **stop with the exact error and do not generate any part of the DD.** A `not_required` feature having no reference is never such an error.
5. Have the skill populate `templates/dd-template.md`. The skill owns the whole of how that document is written, and this command does not restate any of it: **Step 2** owns the detail level and the existing-file strategy, and **Step 6** owns the section rules, the `N/A — [reason]` discipline, the §5–§18 scope call, the §19 and §20 resolution rules, and the complete frontmatter field list.

   Pass it the two values this command produced, and let Step 6 place them:

   - the **`source_fingerprint`** of the approved feature analysis's body, so `/dev-feature-start` can later detect that the analysis moved, and
   - the six `repo_knowledge_*` values from **this run's** resolution in step 2 — never copied from the feature analysis.
   - the answers and accepted risks from step 2c, each answer with its token exactly as the helper returned it.
6. **The skill's Step 7 contraction pass must have run before the DD is handed over — it is mandatory, not optional.** Step 7 owns what it removes and the one-line report it produces; this command's only obligation is not to accept a DD that skipped it.
7. Leave `status: draft` and the approval fields `null` in the DD's frontmatter — do not mark it `approved`. This is a design, not a task list. It is not approved on its own (0.9.7 R2): `/dev-feature-start` turns it into a task breakdown at once, and the developer approves it with the analysis and the plan, as one decision.

**Continue — without asking; never approve.** Once the DD is written, ask where the feature stands now:

```
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/feature-flow.ts" status --root "<TARGET_ROOT>" --feature "<feature>" --doc "<the DD just written>"
```

It is read-only, always exits 0 and prints one JSON object. Act on `stage`:

- `awaiting-approval` → the developer's planning decision — `docs/command-handoff.md` § Approving a feature planning document: present what was written in a few lines (for `planning_approval: "set"`, the documents, the tasks and the files each touches), then make the decision call at once — run `approval_request.command` exactly, as its own Bash command, with only `<your name>` replaced by the git identity `<user.name> <user.email>`; never through a shell variable or wrapper. No chat question, no typed name: the developer answers Claude Code's own permission prompt, and **No** records nothing — stop and say the flow resumes at this approval. When the approval is recorded, run `feature-flow.ts status` again and run its next step at once (`/dev-feature-start <feature>`). If `approval_request.migrate_first` is present, migrate those documents first. Never set, flip or suggest editing `status` or the approval fields yourself: continuing is never an approval.
- `approval-invalid` → report `message` and `approval.reasons` verbatim and offer its `next_command`; nothing can be approved until the documents are corrected.
- any other stage with a `next_command` → run it **at once, without asking** (`docs/command-handoff.md` § Autonomous Feature Flow) — in particular `design-missing` and `breakdown-missing` with `planning_approval: "deferred"`, where the documents just written are approved later with the plan, as one decision. Invoke the Skill tool with `next_command.skill` and `next_command.args` verbatim, with one line on what finished; fall back to `next_command.display`.
- `questions-blocking` → open questions stop the flow — `docs/command-handoff.md` § Feature open questions (step 6): report `message` verbatim and offer no next step; once the questions are resolved, run `feature-flow.ts status` again.
- `AMBIGUOUS` (more than one document of a stage names this feature) → list `candidates` and ask which one is meant; never pick one.
