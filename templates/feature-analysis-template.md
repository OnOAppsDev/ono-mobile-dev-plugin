# Feature Analysis Template

```yaml
doc_schema_version: 3 # the frontmatter contract version this document was written against. Set by /analyze-feature at generation; upgraded only by scripts/migrate-planning-doc.ts. See docs/planning-doc-contract.md — never edit by hand.
feature: # feature name
source_link: # repository-relative path or URL of the source specification this analysis was written from (spec, PRD or story), or null when the request was given inline — ENG-003
source_fingerprint: # sha256: of the source specification's CONTENT when this analysis was generated — a repository file's raw bytes, or an external document's evidence (scripts/task-state.ts source-fingerprint) — ENG-003, extending SHARED-013. Written by /analyze-feature; verified by /implement-task's upstream chain check. Absent or null (a legacy analysis, or an inline request) means unknown, never mismatch
dd_link: # link to the Detailed Design doc, if one exists
design_reference_status: pending # pending | provided | not_required — `provided` = a design reference exists (MANDATORY for any feature with new or changed user-facing UI); `not_required` = valid ONLY when the feature introduces no new or changed user-facing UI. /analyze-feature must resolve this away from `pending`.
design_reference_type: # figma | document | screenshots | existing_ui | other — the kind of design reference provided. `none` when design_reference_status is not_required.
design_reference: # the non-Figma design reference — URL, file path, document location, or a precise existing-screen/component reference. null when the type is `figma` (the link lives in figma_link) or when no reference is required.
figma_link: # optional — the Figma URL when design_reference_type is `figma`, otherwise null. Figma is one supported reference type, not a requirement.
design_reference_fingerprint: # sha256: of the four design-reference fields plus the design CONTENT consumed — a local file or folder's bytes, or for Figma and other external references the evidence of the read (get_metadata + get_design_context for the linked node) — ENG-003. Written by /analyze-feature (scripts/task-state.ts design-fingerprint); verified by /implement-task's upstream chain check. Absent means unknown, never mismatch; an external design that cannot be re-read is unverifiable, never unchanged
platform: # react-native | ios | android | react — exactly one confirmed platform. Resolved from repo-analyst after user confirmation; must never be mixed.
device_type: # mobile | tv — the mobile-vs-TV target for this feature, resolved by repo-analyst; ask the human if ambiguous. No "mixed" — resolve to exactly one.
surface: # the Project Knowledge surface id the developer confirmed this feature targets (/analyze-feature step 2a), or null when the repository declares none. Scopes conventions and code; never routing
capability: # the Project Knowledge capability id the request was located as (/analyze-feature step 3a), or null when it was not found — deterministic identity only, never similarity
# repo_knowledge_* fields: exact values and encoding are defined by the repo-knowledge-consumer skill's Step 6 (skills/repo-knowledge-consumer/SKILL.md) — do not guess from the prose below. In particular: absent values are the bare YAML keyword `null` (never the string "null", never empty), and repo_knowledge_reused/repo_knowledge_derived mirror the reader's usableCategories/deriveLive verbatim — no summarizing, reordering, or abbreviating.
repo_knowledge_status: # available | unavailable — whether .ono/repo-knowledge.json was resolved when this analysis was written
repo_knowledge_schema: # the repository-knowledge contract schema version, or null when unavailable
repo_knowledge_fingerprint: # fingerprint.gitHead from the manifest, or null — lets a later reader tell whether the cited knowledge has moved
repo_knowledge_freshness: # fresh | stale-head | stale-artifacts | unknown | null
repo_knowledge_reused: # categories reused from canonical knowledge, or none
repo_knowledge_derived: # categories derived live for this feature, or none
author: # the relevant platform architect / human author
status: proposed # proposed | approved — set to approved only by the approval helper, with the two keys below (0.9.6)
approved_by: null # written only by the approval helper (work-approval.ts approve), from the developer's answer to the Feature Flow's approval question — never by hand. docs/feature-approval-contract.md
approved_fingerprint: null # the content fingerprint the developer approved; written with approved_by — never by hand. Any change to the approved content makes it stale
date: # YYYY-MM-DD
```

<!-- 2-4 sentences: what was asked for, in plain language. -->
## Feature Request

<!--
Where this feature's repository context came from. Produced by the repo-knowledge-consumer skill (Step 6 block shape). When canonical knowledge was unavailable, this section says so and everything below is a point-in-time observation instead of a citation.
-->
## Repo Knowledge Reference

<!--
repo-analyst's findings. CITE reused knowledge, EMBED only what was derived live — repository facts pasted verbatim into this document go stale the moment the repository changes, and three downstream stages are instructed to trust this document without re-deriving.

repo-analyst also produces a Repository Knowledge section (whether canonical knowledge was available and which categories were reused vs. derived live for this feature); that is already recorded above in `## Repo Knowledge Reference`, so do not duplicate it here.

Required sections, always present even when the answer is "not detected":
- Platform Detection — raw signals, candidate platform(s), confidence. ALWAYS derived live, so always embedded.
- Device Type — resolved mobile|tv and confidence. ALWAYS derived live, so always embedded.
- Stack Detection — Navigation, State Management, Data Fetching, Testing, Monorepo/Workspace, Lint/Format (react-native), or the lightweight existence-check findings (ios/android/react). Tag EVERY entry either `[reused: docs/project/patterns.md#anchor]` or `[derived live]`.
- Standards Conformance — react-native only: folder structure vs React Native's ARCH-* expectations, ALWAYS derived live, so always embedded. For ios/android/react write "N/A — assessed by the <platform> planning lane".
-->
## Repo Context

<!--
Project Knowledge Context — what the repository already knows about the change surface, resolved through the repo-knowledge-consumer skill (Steps 3b and 3c). Cite, never paste. Omit a line that does not apply; when the repository declares no surfaces and the capability was not found, write "Not found in Project Knowledge — change surface discovered live." and nothing else.
- Surface — the confirmed `surface`, its build selector and source roots, and the convention overrides that apply (`docs/project/patterns.md#<override-anchor>`).
- Capability — the `capability` id, `docs/project/capabilities.md#capability-<id>`, and the source evidence it was located by.
- Related capabilities — ONLY the direct relationships relevant to understanding this feature, one line each: relationship id, the neighbour's anchor, and why it is relevant here. Context, not scope: listing one never adds it to this feature.
- Verified against current source — for each relationship re-checked because it was stale: `verified` with the current `[evidence: <path>]`, or `derived live` when its source edge no longer holds.
- Likely change surface — the source roots and entry points the feature is expected to touch.
-->
## Project Knowledge Context

<!-- The relevant platform architect's proposed approach: Screens/Views / State & Data / Navigation-Routing / Folder Placement. Cite each platform's standard IDs (ARCH-*/NAV-* for react-native, etc.) each part follows. Grounded strictly in the conventions detected above, not assumed defaults. Exactly one confirmed platform applies (react-native, ios, android, or react), so this is always a single flat section authored by that one platform's architect — never split into per-platform subsections. -->
## Proposed Technical Approach

<!-- Anything uncertain, any assumption that needs a human decision before /dev-design-start turns this into a Detailed Design. Do not silently resolve these. -->
## Open Questions & Risks

<!-- Approval is the developer's answer to the Feature Flow's approval question; the approval helper records it (status, approved_by, approved_fingerprint) — nobody edits those by hand. /dev-design-start reads only an approved feature analysis. -->
## Approval
