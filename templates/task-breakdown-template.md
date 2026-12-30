# Task Breakdown Template

```yaml
doc_schema_version: 1 # the frontmatter contract version this document was written against. Set by /dev-feature-start at generation; upgraded only by scripts/migrate-planning-doc.ts. See docs/planning-doc-contract.md — never edit by hand.
feature: # feature name/slug — must match the DD and Dev Plan for this feature
feature_analysis_link: # path to the approved feature analysis (the generated feature file, NOT templates/feature-analysis-template.md)
source_fingerprint: # sha256: of the approved DD BODY (frontmatter excluded) at the moment this breakdown was generated — SHARED-013. Written by /dev-feature-start; verified by /implement-task. A mismatch means the DD changed after these rows were derived: stop and re-enter at /dev-feature-start. Absent (legacy document) means unknown, never mismatch
dd_link: # path to the approved DD (the generated {FEATURE-NAME}-DD.md, NOT templates/dd-template.md)
dev_plan_link: # path to the approved Dev Plan (the generated feature plan file, NOT templates/dev-plan-template.md)
qa_handoff_link: # path to the QA handoff doc (docs/qa/{FEATURE-NAME}-qa-handoff.md). Left EMPTY at generation and filled by /create-dev-qa-notes once the feature is implemented — /dev-feature-start never invents a value here. See QA-LINK-1 in standards/shared/qa-handoff.md.
design_reference_status: # provided | not_required — carried over from the DD / Dev Plan. /implement-task reads this before implementing UI tasks.
design_reference_type: # figma | document | screenshots | existing_ui | other | none — carried over from the DD / Dev Plan
design_reference: # the non-Figma design reference (URL, file path, document location, or precise existing-screen/component reference) — carried over from the DD / Dev Plan. null when the type is `figma` or `none`.
figma_link: # the Figma URL when design_reference_type is `figma`, otherwise null — carried over from the DD / Dev Plan
platform: # react-native | ios | android | react — exactly one confirmed platform, carried over from the DD, not re-detected. Never mixed; every row carries this same platform.
device_type: # mobile | tv — carried over from the DD, not re-detected. No "mixed". Applies to the whole breakdown; a task-level device-type split is out of scope here (handle later as an explicit task-level requirement).
status: draft # draft | approved — approved together with the Dev Plan, as one set, only by the approval helper (0.9.6); /implement-task refuses to run against a breakdown that is not approved
approved_by: null # written only by the approval helper (work-approval.ts approve), from the developer's answer to the Feature Flow's approval question — never by hand. docs/feature-approval-contract.md
approved_fingerprint: null # the content fingerprint the developer approved; written with approved_by — never by hand. Any change to the approved content makes it stale
date: # YYYY-MM-DD
```

<!--
Produced by /dev-feature-start from an APPROVED Detailed Design (templates/dd-template.md), alongside the thin Dev Plan (templates/dev-plan-template.md).
The frontmatter above makes this breakdown self-describing: /implement-task resolves the Feature Analysis, DD, and Dev Plan from these link fields rather than guessing filenames. Every link MUST point to the actual generated feature artifact in the target repository (e.g. docs/biometric-login-DD.md), never to a plugin template under templates/. Fill every link — /implement-task stops if a required link is missing.
Both context values are carried over from the DD, never re-derived here:
- `platform` is exactly one of react-native | ios | android | react, and every row carries that same value. There is no `mixed` platform — /analyze-feature confirmed a single platform with the user, so /implement-task routes to exactly one platform's agent + skill.
- The four design-reference fields record the design input decided at /analyze-feature time, and /implement-task reads them before implementing a UI-touching task. A design reference is required only when the work introduces or changes user-facing UI, and is mandatory when it does — /implement-task stops and asks if a UI task has neither `figma_link` nor `design_reference`. `design_reference_status: not_required` is valid only for work that changes no user-facing UI. Figma is one supported reference type, not a requirement.
-->

<!-- One row per task. A task is one cohesive unit — one responsibility, sized by cohesion and risk, never to reach a number of rows (skills/dev-feature-start/SKILL.md) — with acceptance criteria concrete enough to verify without re-reading the whole dev plan. `platform` is always filled, so /implement-task never has to guess which platform skill/agent to route to. Each row carries exactly ONE platform — the same single confirmed platform the DD carries, since a feature never spans platforms. -->

<!-- depends-on (0.9.9): task ids separated by commas, or ranges of the same prefix in ascending order (`T39–T50`, `T39-T50`); `—`, `none` or `N/A` for none. One row per task id. Anything else — `TBD`, `T1/T2`, `T39..T50`, words — is refused at approval and stops the task, never dropped silently. -->

| id | description | platform | files touched | depends-on | size | acceptance criteria |
|---|---|---|---|---|---|---|
| T1 | Short imperative description of the task | react-native | `src/features/example/exampleSlice.ts` | — | S / M / L | Concrete, checkable condition(s) that mean this task is done |

<!--
Execution Blocks (0.9.10, optional — docs/planning-doc-contract.md § Execution Blocks). Group tasks that share files or components, one user flow and one verification scenario. A block is implemented in one `/implement-task <feature> B<n>` run (tasks one at a time, in dependency order, each with its own record and criteria) and verified once (`/verify-block feature:<feature>/B<n>`).
- block: B1, B2, … · tasks: task ids or ranges (`T3–T6`); a task belongs to one block at most; tasks in no block run singly, as before.
- rationale: why these tasks belong together (shared component, one flow). · verification scenario: the one end-to-end check that covers them.
- risk: high (checked early, inside each task — nothing deferred) | normal | trivial (verified automatically when its tests pass).
Blocks that wait on each other in a cycle, an unknown task or a task in two blocks are refused at planning approval. Remove the section when no tasks are grouped.
-->

## Execution Blocks

| block | tasks | rationale | verification scenario | risk |
|---|---|---|---|---|
| B1 | T1 | One sentence: the shared component or flow | One end-to-end check covering the block's tasks | normal |
