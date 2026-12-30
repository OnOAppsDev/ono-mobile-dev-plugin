---
description: Break an approved Detailed Design (DD) into a development task breakdown.
argument-hint: [feature-name]
---

**Node.js preflight — first, before any plugin script.** Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/node-preflight.mjs"`. If it exits non-zero, stop: show the developer its `message` verbatim and run nothing else — this command's helper scripts cannot run on that Node.js (README § Requirements).

**Tool discipline** (`docs/command-handoff.md` § Autonomous Feature Flow): write documents with the Write tool and read files with Read, Grep and Glob; run each helper call as its own Bash command in its simple form — never a heredoc, a shell variable, `| head` or a second command, and never inline code (`node -e`, `python -c`): reason from the code, or run the repository's own tests — so the flow raises no needless prompt. Subagent prompts carry the same rule.

Break an approved Detailed Design (DD) into a development task breakdown and a thin feature plan.

1. Take `$ARGUMENTS` as the feature name and locate its `templates/dd-template.md` from a prior `/dev-design-start` run.

   **Load it through the `planning-doc-migration` skill (`--kind dd`) before reading anything from it.** That skill is the single compatibility layer for planning-document frontmatter: a DD written against an older contract is migrated in place (frontmatter only, body untouched) and you read exactly one shape. Do not carry your own tolerance for older shapes here, and never hand-edit a DD's frontmatter to make it load. If the skill reports any status other than `current` or `migrated`, stop and report it verbatim.

   A DD written before the DD Package contract existed migrates silently and deterministically — it gains `dd_generation: single` and `dd_complexity_band: unassessed`, nothing else. **`dd_generation` is always `single` today; never branch on it.**

   Then confirm the DD is **approved** — a verified, content-bound approval, never just `status: approved`: run `feature-flow.ts status` (below) and continue only when its stage is past the DD — or is `breakdown-missing` with `planning_approval: "deferred"`: first-time drafts, approved later with the plan as one decision (0.9.7 R2). If it is `awaiting-approval` for the DD (or, upstream, for the analysis), handle its `approval_request` exactly as `docs/command-handoff.md` § Approving a feature planning document says, and continue only once the approval is recorded. **Migration never changes approval**, so a DD that migrates successfully still needs its approval.

   If the stage is `questions-blocking`, open questions must be answered before the Design is broken into tasks: handle it as `docs/command-handoff.md` § Feature open questions (step 6) says, and do not write the breakdown.
2. Read the `platform`, `device_type`, `design_reference_status`, `design_reference_type`, `design_reference`, and `figma_link` fields from the approved DD — do not re-run platform or device-type detection, and do not re-ask for design input the DD already carries.
2a. **Consistency preflight — has the DD moved since this breakdown was generated?** If a Task Breakdown already exists for this feature, compute the DD's body fingerprint and compare it to the breakdown's recorded `source_fingerprint`:

   ```
   node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/task-state.ts" fingerprint --file "<absolute DD path>"
   ```

   Also verify the DD's own `source_fingerprint` against the feature analysis it cites (approved, or the draft it is approved with). If **that** mismatches, the DD itself is built on a superseded analysis: **stop** and say **"The feature analysis changed after this DD was generated. Re-approve the amended analysis, then run `/dev-design-start`."** Absent on either document means unknown — report it in one line and continue; it is never a mismatch.

2b. **Show the deterministic impact report before rewriting any row.** Read the feature's lifecycle state and classify every recorded task by comparing the current rows against the stored `rowFingerprint` values:

   ```
   node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/task-state.ts" read \
     --root "<TARGET_ROOT>" --feature "<feature>" --breakdown "<absolute Task Breakdown path>"
   ```

   Report four buckets — **Unchanged**, **Modified**, **Removed**, **Unrecorded** — and show them **before** step 5 writes anything, so the developer regenerates with the consequences visible rather than blind. This comparison is deterministic: it is set arithmetic over hashes already on disk. Do **not** attempt to diff a freshly regenerated breakdown against the old one — decomposing a DD into rows is model work and two runs are not byte-comparable, so such a diff would report noise as signal.

2c. **If a Task Breakdown or Dev Plan already exists for this feature**, ask how to handle it — `Overwrite` / `Update` (merge new rows, keep recorded ones intact) / `Preserve` (write to a new filename) / `Version` (rename the existing file, e.g. append its date) — the same four options `/dev-design-start` offers for a DD. Never silently overwrite an approved breakdown that has recorded task work against it.

3. Verify the DD's Definition of Ready for Development (§26) is satisfied and that no blocking Open Questions (§24) or Risks (§22) remain. If unresolved blockers exist, stop and surface them — do not generate tasks against an unstable design.
3a. **Read the answers for planning and the breakdown.** Read the feature's open questions, as `docs/command-handoff.md` § Feature open questions (Before writing a document) says, with `impact` `plan`: each answer is written into the Dev Plan or Task Breakdown where its decision is described, with its token; each accepted risk covering `breakdown` is recorded as the assumption it was accepted on. A question raised while breaking the work down is recorded the same way (steps 1–2), with the stage it is needed before — `task:<id>` when only one task depends on it.
4. Apply the `dev-feature-start` skill methodology (shared mechanics) via the `feature-architect` agent, which runs the shared `platform-planning` methodology against exactly one resolved planning lane, to decompose the DD into tasks. The DD carries exactly one confirmed platform (never `mixed`); route on it and never re-detect it. Every task row is tagged with that same platform.

   | DD `platform` | Agent | Shared methodology | Planning lane | Status |
   |---|---|---|---|---|
   | `react-native` | `feature-architect` | `platform-planning` | `rn-dev-planning` | active |
   | `ios` | `feature-architect` | `platform-planning` | `ios-dev-planning` | active |
   | `android` | `feature-architect` | `platform-planning` | `android-dev-planning` | active |
   | `react` | `feature-architect` | `platform-planning` | `react-dev-planning` | active |

   **Several platforms in scope (0.9.7 R3).** The breakdown groups its rows by platform. Every row still carries exactly one `platform`, the lead platform's or one listed in the analysis's `## Platforms in scope`, and the row is decomposed by an architect run with that platform's lane. Cross-platform order goes in `depends-on`. Every sensitive file the DD names appears explicitly in the `files touched` of the task that changes it, never as a directory. When the DD marks the work security-sensitive, the breakdown carries the line `Security-sensitive: yes` above its task table; the feature review then requires the security pass.

   **Exactly one planning lane is ever loaded.** The agent and the shared methodology are
   platform-independent; the lane resolved from the confirmed platform is the only source of
   platform content, and no other platform's lane or standards may be loaded.

   - **Readiness gate (any platform).** Before invoking, check the **resolved planning lane** for the placeholder marker — a frontmatter `description` ending "not yet authored, currently a structure-only placeholder" **and** a `## Status: Not yet authored` heading. Match on those markers only, never on the phrase appearing in ordinary prose (an authored skill may legitimately mention "structure-only placeholder" when telling an agent to stop if a *standards* file is one). If present, **stop with: "Platform task-breakdown methodology for `<platform>` is not yet authored"** — do not invoke a placeholder lane and do not emit task rows for a lane whose methodology does not exist. The gate is on the lane, not the agent: `feature-architect` and `platform-planning` are platform-independent and always authored, so a lane's readiness is the only thing that can gate a route. (When a lane is later authored and the marker is gone, the route opens automatically.) **No lane is gated today** — `react-native`, `ios`, `android` and `react` are all authored. The gate is retained because it is the invariant, not a note about any one platform: a lane added or reverted to placeholder state is caught here automatically, with no edit to this command.
5. Decompose the DD's Technical Implementation Approach (§19) and Impacted Modules (§20) into `templates/task-breakdown-template.md` rows — each task one cohesive unit sized by responsibility, risk and verification (never to reach a number of rows), grouped into `## Execution Blocks` where tasks share files, a flow and a verification scenario (`skills/dev-feature-start/SKILL.md` step 4; `docs/planning-doc-contract.md` § *Execution Blocks*), each with an explicit `platform` value (exactly one platform per row), `depends-on` dependencies, and explicit acceptance criteria sourced from the DD's Acceptance Criteria Mapping (§25). Populate the task breakdown's frontmatter (`doc_schema_version` set to the task-breakdown kind's current version per `docs/planning-doc-contract.md` — stamped at generation, never copied from the DD, **`source_fingerprint` — the DD's body fingerprint at this moment, so `/implement-task` can detect a later DD change**, `feature`, `feature_analysis_link`, `dd_link`, `dev_plan_link`, `design_reference_status`, `design_reference_type`, `design_reference`, `figma_link`, `platform`, `device_type`, `status: draft`, `date`) with links to the actual generated feature artifacts — not plugin templates — so `/implement-task` can resolve the upstream documents deterministically. `device_type` (`mobile`/`tv`) is carried at the breakdown level for the whole feature — do not add a per-row device-type column in this step.
6. Populate the thin feature plan in `templates/dev-plan-template.md` in full, including its frontmatter (`doc_schema_version` set to the dev-plan kind's current version per `docs/planning-doc-contract.md` — stamped at generation, `dd_link`, the four design-reference fields, `platform` and `device_type` carried over from the DD, `author`, `status: draft`, `date`) and its Overview, Task Breakdown, Sequencing & Dependencies, and Rollback Plan sections.
7. Leave `status: draft` and the approval fields `null` in both the feature plan's and the task breakdown's frontmatter — do not mark either `approved`. The developer approves the two together, as one set — with the analysis and the DD when they are still drafts, as one planning decision (0.9.7 R2) — in Claude Code's own permission prompt (below), before `/implement-task` work begins.

**Continue — without asking; never approve.** Once the task breakdown and Dev Plan is written, ask where the feature stands now:

```
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/feature-flow.ts" status --root "<TARGET_ROOT>" --feature "<feature>" --doc "<the task breakdown and Dev Plan just written>"
```

It is read-only, always exits 0 and prints one JSON object. Act on `stage`:

- `awaiting-approval` → the developer's planning decision — `docs/command-handoff.md` § Approving a feature planning document: present what was written in a few lines (for `planning_approval: "set"`, the documents, the tasks and the files each touches), then make the decision call at once — run `approval_request.command` exactly, as its own Bash command, with only `<your name>` replaced by the git identity `<user.name> <user.email>`; never through a shell variable or wrapper. No chat question, no typed name: the developer answers Claude Code's own permission prompt, and **No** records nothing — stop and say the flow resumes at this approval. When the approval is recorded, run `feature-flow.ts status` again and run its next step at once (`/implement-task <feature> T1`, or `/implement-task <feature> B1` when T1 is in a block). An `EXECUTION_BLOCKS_INVALID` refusal approved nothing: correct the section and present the plan again. A `warnings` entry (`BREAKDOWN_LARGE_UNGROUPED`) is already inside the approval question: no extra question. If `approval_request.migrate_first` is present, migrate those documents first. Never set, flip or suggest editing `status` or the approval fields yourself: continuing is never an approval.
- `approval-invalid` → report `message` and `approval.reasons` verbatim and offer its `next_command`; nothing can be approved until the documents are corrected.
- any other stage with a `next_command` → run it **at once, without asking** (`docs/command-handoff.md` § Autonomous Feature Flow) — in particular `design-missing` and `breakdown-missing` with `planning_approval: "deferred"`, where the documents just written are approved later with the plan, as one decision. Invoke the Skill tool with `next_command.skill` and `next_command.args` verbatim, with one line on what finished; fall back to `next_command.display`.
- `questions-blocking` → open questions stop the flow — `docs/command-handoff.md` § Feature open questions (step 6): report `message` verbatim and offer no next step; once the questions are resolved, run `feature-flow.ts status` again.
- `AMBIGUOUS` (more than one document of a stage names this feature) → list `candidates` and ask which one is meant; never pick one.
