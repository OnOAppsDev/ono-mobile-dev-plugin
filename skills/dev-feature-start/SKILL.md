---
name: dev-feature-start
description: Shared methodology for turning an approved Detailed Design (DD) into a development task breakdown and a thin feature plan, across any platform. Used by /dev-feature-start alongside the platform-specific dev-planning skill (rn-/ios-/android-/react-dev-planning) for task vocabulary and standard IDs. It consumes an approved DD (from /dev-design-start) and produces the task breakdown /implement-task runs from. It NEVER modifies source code.
---

## Methodology

Turn an approved DD into discrete, implementable tasks — the task-generation stage that sits between design (`/dev-design-start`) and implementation (`/implement-task`). This skill **never** modifies source code.

1. **Locate the approved DD (input gate).** Resolve the feature name to its `templates/dd-template.md` from a prior `/dev-design-start` run.

   **Load it through the `planning-doc-migration` skill (`--kind dd`) before reading any field.** That skill is the single compatibility layer for planning-document frontmatter — a DD written against an older contract is migrated in place (frontmatter only, body untouched) and you read exactly one shape. Never carry your own legacy-shape tolerance here and never hand-edit a DD to make it load. On any status other than `current` or `migrated`, stop and report it verbatim.

   **Then confirm the DD is approved** — the command's gate (`/dev-feature-start` step 1): a verified, content-bound approval from `feature-flow.ts status`, never just `status: approved`. Do not generate tasks against an unapproved, stale or legacy-unconfirmed design. Migration never changes approval, so a successfully migrated but unapproved DD still stops here.

   The DD Package field the loader guarantees is present, `dd_generation`, is **not a decomposition input** — it is always `single`. Decompose from §19/§20/§25/§26 exactly as before, and never branch on it.

2. **Read the `platform` frontmatter field** to know which platform-specific dev-planning skill to consult — always exactly one, since the DD carries exactly one confirmed platform — and read the four design-reference fields (`design_reference_status`, `design_reference_type`, `design_reference`, `figma_link`) to carry forward unchanged. **Do not re-run platform detection** — the DD carries the platform decided at Analyze time — and do not re-ask for design input.

3. **Verify the DD's Definition of Ready (§26).** Before decomposing, confirm §26's checklist is satisfied and that §24 Open Questions and §22 Risks contain nothing that would block delivery. If unresolved blockers remain, stop and surface them rather than generating tasks against an unstable design.

4. **Decompose the DD into discrete tasks** in `templates/task-breakdown-template.md`, driven by the DD's Technical Implementation Approach (§19) and Impacted Modules (§20). Each task must carry a `platform` value (always filled — even for a single-platform feature, so `/implement-task` never has to guess) and concrete, checkable acceptance criteria — sourced from the DD's Acceptance Criteria Mapping (§25). Avoid vague criteria like "works correctly." The DD carries exactly one confirmed platform, so **every row carries that same single platform** — there is no `mixed` feature whose rows span platforms.

   **Populate the task breakdown's frontmatter** so `/implement-task` can resolve the upstream documents deterministically from links rather than guessing filenames. Set: `doc_schema_version` to the task-breakdown kind's current version per `docs/planning-doc-contract.md` (stamped at generation, **never copied from the DD**, whose version describes a different document kind); `feature` (matching the DD and Dev Plan); `feature_analysis_link` → the approved feature analysis path (carried from the DD's `feature_analysis_link`); `dd_link` → the approved DD path; `dev_plan_link` → the Dev Plan path written in step 7; `platform`, `device_type`, and all four design-reference fields carried from the DD; `status: draft`; `date`. Every link must point to the actual generated feature artifact in the target repository (e.g. `docs/biometric-login-DD.md`), never to a plugin template under `templates/`. Leave `qa_handoff_link` **empty** — that artifact does not exist yet, and `/create-dev-qa-notes` fills it once the feature is implemented (`QA-LINK-1`).

   **What a good task is — apply this as the decomposition rule, not just advice.** A task should represent a single logical implementation unit, sized for one `/implement-task` run. Each task should:

   - **Touch one responsibility** whenever possible.
   - Be **independently reviewable** (a reviewer can judge it without the rest of the breakdown in hand).
   - Be **independently testable** (its acceptance criteria can be verified on their own).
   - Be **independently revertible** (it can be rolled back without unwinding unrelated work).
   - **Minimize cross-task dependencies** — keep the `depends-on` graph as shallow as the design allows.

   **Size by cohesion, not by count (0.9.10).** There is no target number of tasks. Split a candidate task only when the parts differ in responsibility, risk or verification — not merely because it touches several lines or functions of the same component. Merge candidates that change the same file or component for one user-visible behaviour and would be verified by the same scenario: two rows that edit the same `Player.js` routine for one flow are one task. A row whose only acceptance criterion is "it compiles" or that cannot be verified on its own belongs inside the task it serves. Keep apart, as their own tasks, anything security-sensitive, a data or contract migration, and a change another platform or team depends on.

   **Group the tasks into Execution Blocks (0.9.10)** — after the task table, an optional `## Execution Blocks` section (`templates/task-breakdown-template.md`; `docs/planning-doc-contract.md` § *Execution Blocks*). A block is a set of tasks that share components and a user flow, are verified by one scenario, and are implemented in one `/implement-task <feature> B<n>` run — the instructions loaded once, the tasks one at a time in dependency order, each with its own record and its own acceptance criteria. Group:

   - by **shared files and components** first (tasks editing the same module belong together), then by **one user flow or verification scenario**, then by **dependency chain** (a task and the tasks only it unblocks);
   - so that a block stays reviewable in one sitting — when a block would span unrelated flows, it is two blocks;
   - with a **risk** per block: `high` (security, payments, data migration, playback/ads integrity, crash-prone native code, or anything QA flagged), `normal`, or `trivial` (copy, styling, config with test coverage). A `high` block is kept small and its tasks verify their functional criteria inside each task, early; a `normal` or `trivial` block defers criteria only a person can check to its one consolidated verification (`/verify-block`); a `trivial` block with passing automated checks is verified automatically.

   A task that changes a file of an earlier block re-opens that block's verification before delivery (the block is verified again once every task is done), so keep rows that share a file in one block where their risk allows. Leave a task out of every block when it stands alone (a different flow, a different risk, or one task with nothing to share). Blocks never wait on each other in a cycle, and a task belongs to one block at most — planning approval refuses either (`EXECUTION_BLOCKS_INVALID`). More than 15 tasks with more than 15 of them in no block is reported to the developer at approval as a review signal (`BREAKDOWN_LARGE_UNGROUPED`), never a limit. The blocks are approved with the plan, in the same one decision — no separate approval.

5. **Delegate platform vocabulary and standard-ID citations** to the matching platform-specific dev-planning skill (`rn-/ios-/android-/react-dev-planning`) via the matching architect — so each task's description and acceptance criteria use the right platform terms and cite the right standard IDs.

6. **Record dependencies between tasks** in the `depends-on` column so `/implement-task` can be run in a valid order, including cross-platform dependencies (e.g. a React-web task depending on a backend contract an RN task also depends on).

7. **Write the thin feature plan** in `templates/dev-plan-template.md`: frontmatter (`doc_schema_version` → the dev-plan kind's current version per `docs/planning-doc-contract.md`, stamped at generation, `dd_link` → the approved DD path, `platform`, `device_type`, and all four design-reference fields carried from the DD, `status: draft`), a plain-language Overview, the Task Breakdown (embed or link the table), Sequencing & Dependencies, and a **Rollback Plan** (how this ships-broken change gets reverted — feature flag, revert commit, migration reversal). Rollback lives here by design, not in the DD.

8. **Leave `status: draft`** and the approval fields `null` in both the feature plan and the task breakdown. They are approved together, as one set, by the developer's answer to the Feature Flow's approval question — the approval helper writes both (`docs/command-handoff.md` § Approving a feature planning document). `/implement-task` must not run against a plan set that is not approved. Never set `status` or an approval field yourself.
