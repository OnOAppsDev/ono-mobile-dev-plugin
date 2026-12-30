# Planning Document Contract

**Owner:** `ono-mobile-dev-plugin`
**Framework:** [`scripts/migrate-planning-doc.ts`](../scripts/migrate-planning-doc.ts)
**Loader:** [`skills/planning-doc-migration/SKILL.md`](../skills/planning-doc-migration/SKILL.md)
**Approved design:** [`docs/planning/SHARED-011-legacy-document-migration-design.md`](planning/SHARED-011-legacy-document-migration-design.md)

This file is the human-owned half of SHARED-011. It declares what each planning
document's frontmatter must look like, how a document written against an older
version is brought forward, and the rules for adding a version later.

> **When this file changes, change `scripts/migrate-planning-doc.ts` in the same
> commit.** The version table below is parsed by `migrate-planning-doc.test.ts`
> and compared against the script's `CURRENT_SCHEMA_VERSION`, so the two cannot
> drift silently — the same discipline `docs/repo-knowledge-contract.md` applies
> to the repository-knowledge contract.

## Current versions

| Document kind | Current version |
|---|---|
| `feature-analysis` | 3 |
| `dd` | 2 |
| `dev-plan` | 1 |
| `task-breakdown` | 1 |
| `bug-work-plan` | 1 |

Every generated planning document carries `doc_schema_version` in its
frontmatter. Generating commands stamp it at creation; the migration framework
stamps it at the end of a successful chain. Nothing else writes it.

`dev-plan` and `task-breakdown` are declared **v1 = "the shape as of plugin
0.5.0"**. No migration chain is authored for them, so an unstamped document of
those kinds is *assumed* current — exactly the behavior that existed before
SHARED-011. See [Known limitations](#known-limitations).

`bug-work-plan` is different: it is **born stamped**. Its v1 is its first shape, so no
legacy copy exists — see [Bug Work Plan](#bug-work-plan).

## Bug Work Plan

`bug-work-plan` is the planning document for one bug, at
`docs/bugs/<bug_key>/bug-work-plan.md` in the target repository. Its full contract is
[`docs/bug-work-plan-contract.md`](bug-work-plan-contract.md), and
[`scripts/bug-work-plan.ts`](../scripts/bug-work-plan.ts) validates its shape. This
framework does exactly three things for it:

| Rule | Behavior |
|---|---|
| **Born stamped** | Stamped at `1` is `current`; stamped above is `schema-too-new`. A copy that is **unstamped, or stamped below 1, is `unsupported`**. It is never detected, never assumed current and never migrated, because there is no earlier version, and a migration could only invent one. There are no markers and an empty chain. |
| **Positive kind check** | A document requested as `bug-work-plan` must carry `work_type: bug`, otherwise it is a `kind-mismatch`. |
| **Exclusive markers** | `bug_key` and `bug_evidence_fingerprint` belong only to `bug-work-plan`, so a bug plan requested as any feature kind is a `kind-mismatch`. |

The four feature kinds are untouched. When `bug-work-plan` gains a v2, append a
`{ from: 1, to: 2 }` step as for any other kind. Bug identity (`bug_key`, `qa_bug_id`,
`external_ref`, `origin`) and the reserved `approved_*` fields then belong with the
protected keys. No step may write them.

## Execution Blocks

0.9.10 (Feature Execution and Validation Optimization). A Task Breakdown may end with one optional
`## Execution Blocks` section. It is **body content**, not frontmatter: it needs no schema version, no
migration, and no new approval. It is part of what the one planning approval binds (a change to it after
approval makes the plan stale, like any other body change).

| block | tasks | rationale | verification scenario | risk |
|---|---|---|---|---|
| `B<n>`, unique | task ids or same-prefix ranges; a task in one block at most | why they belong together | the one end-to-end check covering them | `high` · `normal` · `trivial` |

- **Reader.** [`scripts/execution-blocks.ts`](../scripts/execution-blocks.ts) is the only reader (pure). Task
  rows are read from the breakdown **without** this section (`taskRowsText`), so `B1` rows are never tasks. A
  breakdown without the section reads byte for byte as before, so every existing fingerprint, approval
  and task record is unchanged. Existing approved plans are never rewritten to add blocks: their tasks run
  singly, exactly as before; blocks arrive with the next regeneration through `/dev-feature-start`.
- **Validation at planning approval** (`feature-approval.ts`, `feature-planning.ts`, next to the 0.9.9
  dependency check). Refused as `EXECUTION_BLOCKS_INVALID`, approving nothing:
  - two sections, or a section with no block;
  - a missing column, a block id that isn't `B<n>` or repeats;
  - a task with no row, or a task in two blocks;
  - an unreadable tasks part;
  - an empty rationale or scenario, or an unknown risk;
  - blocks waiting on each other through any chain of dependencies (a deadlock no verification could
    break).
- **Review signal.** `BREAKDOWN_LARGE_UNGROUPED`: more than 15 tasks with more than 15 of them in no block.
  It is shown in the approval question and returned as `warnings`, and is never a refusal.
- **Execution.** `/implement-task <feature> B<n>` runs the block's remaining tasks one at a time, in
  dependency order, in one run. Every task keeps its own record, attempt, scope and criteria
  (`docs/task-state-contract.md` § *Execution Blocks*). The edit gate allows the union of the block's
  rows' files.
- **Verification.** `/verify-block feature:<feature>/B<n>`, through
  `bug-verification.ts generate|check|automated|record|verify` (the Bug Flow's consolidated verification
  and its one decision call; [`scripts/block-verification.ts`](../scripts/block-verification.ts)). The
  artifact is `docs/reviews/<feature>/verification-B<n>.md`. It is bound to:
  - the block's own task rows (not the whole plan, so re-approving an unrelated change keeps it
    verified), while the plan must stay approved (`PLAN_NOT_APPROVED`);
  - the block row;
  - the block's task records;
  - the content of the block's files.

  Every block item checks the feature's own work, so it passes or fails and is never `pre_existing`.
  A malformed artifact is `invalid` and `generate` replaces it.
- **Gates.** The Feature Flow stops at `block-verification-required` as soon as a block is implemented.
  The review (`FEATURE_BLOCK_VERIFICATION_REQUIRED`), the QA handoff (H5) and PR readiness
  (`BLOCK_VERIFICATION_REQUIRED`) need every block verified and fresh: implemented is not verified.
- **Replans.** A complete task whose deferred criteria no block verifies any more (it left its block,
  its block became high-risk, or the section was removed) is implemented, not verified. The flow sends
  it back for a new attempt (`--mode restart`) that checks those criteria inside the task. The review
  (`FEATURE_DEFERRED_CRITERIA_UNVERIFIED`), the QA handoff and PR readiness
  (`DEFERRED_CRITERIA_UNVERIFIED`) refuse until then.

## Feature Analysis version history

Recovered from this repository's own git history; each row is a real contract
change that shipped.

| v | Commit | What changed | Marker |
|---|---|---|---|
| 0 | `c77c75d` | `feature`, `dd_link`, `figma_link`, `author`, `status`, `date`. Body section `## Repo Conventions Detected`. | `feature` + `status` |
| 1 | `6c56ec5` | Adds `platform` (**`mixed` permitted**) and `device_type`. | `platform` + `device_type` |
| 2 | `c90c78c` | Replaces figma-only design input with `design_reference_status`, `design_reference_type`, `design_reference`, `figma_link`. Forbids `platform: mixed`. | all three `design_reference_*` |
| 3 | `2cadba7` | Adds the six `repo_knowledge_*` fields. Body section splits into `## Repo Knowledge Reference` + `## Repo Context`. | `repo_knowledge_status` |

## Detailed Design version history

| v | Introduced | What changed | Marker |
|---|---|---|---|
| 1 | plugin 0.5.0 | The DD shape as of SHARED-011: `§1–§26` plus the frontmatter carried from the feature analysis. Stamped, but no chain existed. | none — the fallback |
| 2 | plugin 0.6.0 | Adds `dd_generation` and `dd_complexity_band`, the DD Package contract's frontmatter half (Adaptive Multi-Stage DD, Slice A). | `dd_generation` |

### What v2 adds, and what it deliberately does not

```yaml
dd_generation: single          # single | partitioned — how this DD was produced
dd_complexity_band: unassessed # reserved: unassessed (historical: low | medium | high)
```

**A DD Package is one canonical DD file that is the sole authoritative
interface.** There is no manifest file and no package directory: the canonical
DD *is* the entry point, exactly as before, and the package metadata rides in
its existing frontmatter. That is deliberate — discovery and versioning already
belong to this contract, and a manifest would be a second mechanism for both.

`dd_generation: partitioned` is **reserved and unreachable.** Partitioned
generation is not implemented and no component of it exists: the orchestrator,
consolidator and partition specification that once scaffolded it were removed as
unwired dead code, having never been routed to. The design that described them is
kept only as a record, in
[`docs/planning/ADAPTIVE_MULTI_STAGE_DD_GENERATION_DESIGN.md`](planning/ADAPTIVE_MULTI_STAGE_DD_GENERATION_DESIGN.md).
Nothing writes `partitioned`, and every DD this plugin produces is `single`. A
reader must therefore treat `single` as the only value it will encounter, and
must not branch on the field. The value stays in the enum so that implementing
partitioned generation later would not require a schema bump — it is a reserved
contract value, never a supported mode.

`dd_complexity_band` is retained for backward compatibility as a **reserved
field.** New DDs write `unassessed`. The complexity assessment that once wrote a
measured band no longer exists: it was removed (ENG-006) because it changed no
behavior and nothing read its result. DDs written while it existed may carry
`low`, `medium` or `high`, and those values remain valid — they are historical
measurements, never rewritten and never migrated. No workflow may branch on
`dd_complexity_band`, whatever value it holds. Keeping the field avoids a schema
bump that would buy nothing.

A field for the partition inventory is intentionally **not** part of v2. It has
no producer and no consumer until partitioned generation exists, and a field
nothing writes is scaffolding, not a contract.

## Version detection

A `doc_schema_version` stamp always wins. An unstamped document is resolved by
the marker ladder above: **the detected version is the highest version whose
marker set is fully present and non-blank.** Unknown and extra fields never
participate, which is what gives forward tolerance. A stamp above the current
version is refused (`schema-too-new`), never downgraded.

**Rule when adding a version:** choose a marker set that approximates the
condition that version's migration step treats as "already done" — ideally a
field the step always writes. That is what lets an **unstamped** document
written against an older contract be detected one version lower and completed
by the chain.

### What self-healing does and does not cover

The guarantee is real but bounded, and the bounds are deliberate rather than
oversights:

| Situation | Behavior |
|---|---|
| **Unstamped**, marker set for version N not satisfied | Detected below N; the chain runs and completes the document. **This is the self-heal case.** |
| **Stamped** at N, some of N's fields missing or blank | Reports `current`. The stamp short-circuits before detection, so **the document is not repaired.** |
| **Unstamped**, satisfies N's marker but lacks other fields N's step writes | Detected at N and skipped, so those fields stay missing. |

Neither uncovered case is reachable from anything this plugin produces: every
generator writes a version's fields together, and the migration step writes them
in one operation. They are hand-edit states.

**Do not widen a marker to chase them.** Widening cannot fix the stamped case at
all — which is the more likely partial state — and it would desynchronise the
chains: `feature-analysis` v3 has exactly the same shape (one marker field,
`repo_knowledge_status`; six fields written). A marker's job is to *discriminate
between versions*, not to validate a document. If a document ever needs
validating, that is a separate mechanism, not a marker.

Framework metadata (`doc_schema_version`, `migrated_from_version`,
`migrated_by`, `migration_inputs`) never participates in detection. **Adding the
stamp is not a version change.**

## Migration metadata

A migrated document carries exactly these four fields, and no others:

```yaml
doc_schema_version: 3
migrated_from_version: 0
migrated_by: ono-mobile-dev-plugin 0.9.10
migration_inputs: device_type=human@migration, platform=human@migration
```

`migrated_from_version` and `migrated_by` appear only when a chain actually ran
(a stamp-only write records neither). `migration_inputs` appears only when a
human answered something, and exists so a reviewer can see which values were
supplied *after* the document was approved rather than before it.

Only the most recent run is recorded. These documents are committed to git, so
full history already exists somewhere better, and an unbounded array inside a
reviewed document is noise.

**One consequence to know about.** `migration_inputs` is written only when a
human answered something, so it is not cleared by a later fully-deterministic
migration. A document migrated once with human input and again without it keeps
the earlier `migration_inputs` while `migrated_from_version` describes the newer
run — the two fields then describe different migrations. Unreachable today
(only the `feature-analysis` chain asks anything), and it becomes reachable the
first time a second chained version ships for a kind whose chain asks. Read
`migration_inputs` as "a human supplied these values at some migration", not as
"…during the migration `migrated_from_version` names."

### Clock-free by construction

**There is no `migrated_at` field, and the framework never reads a clock.**

This is an implementation-level decision taken after the design was approved. It
supersedes the five-field metadata block shown in SHARED-011 §8.11; the design
document itself is left unamended as the historical approved record.

The reasoning:

- **No consumer.** No command, skill, or test reads a migration timestamp. Every
  provenance question already has an owner: *what shape now* →
  `doc_schema_version`; *what shape before* → `migrated_from_version`; *by what
  code* → `migrated_by`; *what was supplied after approval* →
  `migration_inputs`; *when, and by whom* → git.
- **It was the only source of non-determinism.** A timestamp made the migration
  a function of the wall clock rather than of its input, and forced a `--now`
  escape hatch into the CLI, into every fixture comparison, and into this
  document — an escape hatch existing solely to neutralize one field.
- **It contradicted the design's own purity claim** (SHARED-011 §5, property 3:
  steps are pure functions with no repository, filesystem, or network state).
- **It was lossy anyway.** A later chain overwrites it, discarding the earlier
  migration's date. A lossy audit field that requires a determinism escape hatch
  is the worst of both.

`migrate-planning-doc.test.ts` asserts the source contains no `Date`,
`Math.random`, `--now`, or `migrated_at`, so this cannot regress.

## What a migration may and may not do

### Operations

A step declares typed operations; the runner validates every one before applying
any. A rejected operation aborts the **whole** migration and writes nothing.

| Op | Declared by | Meaning | Precondition |
|---|---|---|---|
| `set` → `add` | step or runner | Introduce a field | The field is absent |
| `set` → `fill` | step or runner | Give a value to an existing empty field | The field exists with **no value** |
| `set` → `stamp` | **runner only** | Advance a framework-metadata field the runner owns | `fromStep` is false **and** the field is in `FRAMEWORK_METADATA_KEYS` |
| `rename` | step | Carry a value to a new key | Source exists; target absent or empty |
| `resolve` | step | Replace a value the new version forbids | Field is in the step's `resolvable` map **and** its current value is in that field's declared `invalidValues` |

`fill` exists because the templates ship keys with explanations and no value
(`figma_link: # optional — the Figma URL …`), and a generated document may
retain them. Filling an empty slot is add-only semantics — no human decision is
being overwritten, because there is no value. Position and trailing comment are
preserved.

`stamp` exists because advancing an already-stamped document necessarily
overwrites `doc_schema_version` — migrating a DD from v1 to v2 must rewrite
`1` to `2` — and a document migrated a second time must likewise rewrite
`migrated_from_version` and `migrated_by`. Before `stamp` existed the runner
attempted this through `fill`, which rejected, so **any stamped document could
not be migrated forward at all.** That was unreachable while `feature-analysis`
was the only kind with a chain (its legacy documents predate stamping, so the
stamp was always an `add`), and it surfaced the moment `dd` gained one.

### The two overwrite paths

**A migration may never overwrite an existing value except through one of
exactly two declared paths.** Everything else is rejected, and a `set` whose
value already matches is a silent no-op.

| Path | Who | What it may overwrite | Guard |
|---|---|---|---|
| `resolve` | a migration **step** | A document field whose current value the new version forbids | The field must be pre-declared in that step's `resolvable` map, and its current value must be in that field's declared `invalidValues` set. In practice: `platform: mixed`. |
| `stamp` | the **runner** only | Only `doc_schema_version`, `migrated_from_version`, `migrated_by`, `migration_inputs` | `fromStep` must be false **and** the field must be in `FRAMEWORK_METADATA_KEYS`. Both conditions, always. |

The two paths cannot reach each other's territory. A step fails `stamp`'s
`fromStep` condition, so it can never advance framework metadata. The runner
fails `resolve`'s declaration requirement and, for any non-framework field,
`stamp`'s membership condition — so it can never rewrite document content. And
`PROTECTED_KEYS` (`feature`, `status`, `author`, `date`) is checked *above* both
paths, unconditionally, so neither party can touch approval or identity.

The stamped field name is always a literal in the source; nothing derives it
from the document, so document content cannot select what gets overwritten.
`migrate-planning-doc.test.ts` pins all of this: the runner may advance the
stamp and `migrated_by`; a step attempting the same is rejected; the runner
writing `status` is rejected; and the runner overwriting a populated
non-framework field is rejected.

### Protected keys

`feature`, `status`, `author`, `date` can never be written by any operation.
0.9.6 (DEV-16 B2) adds the approval-binding keys — `approved_by`, `approved_fingerprint`,
`approved_cycle` — and every field a feature approval binds that no migration step owns:
`source_link`, `source_fingerprint`, `design_reference_fingerprint`, `surface`, `capability`,
`feature_analysis_link`, `dd_link`, `dev_plan_link` (`docs/feature-approval-contract.md`). The six
bound fields existing steps own (`platform`, `device_type`, the four design-reference fields) stay
writable by those steps under the rules above — fill a blank, never overwrite; `resolve` only a
declared invalid value — and any such write changes the content a feature approval binds, so that
approval goes stale (intended).
This is a runtime check in the runner, not a convention, and
`migrate-planning-doc.test.ts` feeds it a deliberately misbehaving step to prove
it — and the same check rejects the **runner**, so protected keys are unwritable
by either party. Framework metadata keys are unwritable *by a step*; only the
runner sets them, and only it may advance them, via `stamp`.

**Approval therefore survives by construction.** A migrated document keeps its
`status` and approval fields byte-for-byte, migration never confers or revokes
approval, and no consumer treats migration metadata as approval-relevant. The
consumer's approval gate runs *after* the load and — from 0.9.6 — reads the
verified, content-bound approval (`docs/feature-approval-contract.md`), so a legacy
`proposed` analysis migrates successfully and is still rejected by
`/dev-design-start`, and a legacy hand-approved one still needs its reconfirmation.
Migration is not an approval bypass. A bound approval exists only on a document at
the current version, so a document below it is migrated before it is approved.

### Body

**Frontmatter only. The body is never rewritten.** It is held as an opaque
Buffer slice, never parsed for rewriting, and asserted byte-identical before the
file is written. Headings, whitespace, evidence, links, timestamps, and
generated content are physically incapable of changing.

One consequence, deliberate: the v2→v3 body change (`## Repo Conventions
Detected` → `## Repo Knowledge Reference` + `## Repo Context`) is **not**
performed. A migrated legacy analysis is frontmatter-valid and body-legacy. The
loader reports this, and `/dev-design-start` records it in the DD's §23
Assumptions. Consumers read the legacy heading tolerantly.

The body *is* read — read-only — for one narrowly scoped inference; see below.

## Inference rules

These rules govern **document fields** — the ones a migration step fills.
Framework metadata is not inferred and is covered by
[The two overwrite paths](#the-two-overwrite-paths) instead.

Every field resolves to exactly one of three outcomes. There is no fourth
"best guess."

| Outcome | Meaning |
|---|---|
| **carry** | A value is already present. Never overwritten by a step — only `resolve` may, under its declared guard. |
| **derive** | Document-internal evidence is conclusive. |
| **ask** | `needs-input`. Nothing is written until answered. |

**SHARED-011 is a planning-document compatibility layer, not a repository
re-analysis flow.** The migrator's entire evidence universe is the bytes of the
document being migrated. It never invokes `repo-analyst`, never reads
`.ono/repo-knowledge.json`, and never inspects source — because a migration
whose output depends on repository state is not a function of its input, and
because repository state today is not the state the human approved against.

| Field | Rule |
|---|---|
| `platform` (absent) | **ask** — options `react-native` / `react` / `ios` / `android`. `mixed` is not offered even though v1 permitted it; offering it would only force a second question, and the result is a narrower but entirely legal v1. |
| `platform: mixed` | **resolve** via **ask**, same four options. Fires only when the value is exactly `mixed`. |
| `device_type` | **carry** if present. **derive** only from an explicitly *labelled* device line in the body resolving to exactly one value (`Device Type: tv`, `**Device type:** mobile`). Otherwise **ask**. |
| `design_reference_*` | **derive** when `figma_link` holds a real link (`provided` / `figma` / `null`), or when an existing status implies the rest. Otherwise **ask** — v0/v1 could not distinguish `not_required` from a UI feature whose reference was never recorded, and the two drive different `/dev-design-start` branches. |
| `figma_link` | Carried byte-verbatim when meaningful. Added or filled as `null` when absent or empty. |
| `repo_knowledge_*` | Fully deterministic; see below. Never resolved from the repository. |

### Why `device_type` is never inferred from repository signals

Beyond reproducibility and anachronism: **this organisation's Android TV surface
uses a custom in-house framework**, so the conventional signals (Leanback,
`androidx.tv`, Compose for TV) are absent or actively misleading. A keyword
heuristic over the document or the repository would not be *uncertain* — it
would be confidently wrong, and it would write that wrong value into an approved
document. Prose mentioning "TV" is explicitly not evidence.

### The v2→v3 `repo_knowledge_*` values

When `repo_knowledge_status` is blank or absent, the step writes exactly:

```yaml
repo_knowledge_status: unavailable
repo_knowledge_schema: null
repo_knowledge_fingerprint: null
repo_knowledge_freshness: null
repo_knowledge_reused: none
repo_knowledge_derived: stack, commands, structure, inventory, conventions, integrations, auditTopics
```

These are not a convenient default — they are the block
`skills/repo-knowledge-consumer/SKILL.md` already specifies for the unavailable
case, and they are *semantically* correct: that block means "all repository
context in this document was derived live at authoring time and is a
point-in-time observation," which is precisely what a pre-v3 analysis contains
(the v0 template described its section as "repo-analyst's structured findings,
verbatim"). `migrate-planning-doc.test.ts` parses those six values out of the
consumer skill and compares them, so a change there breaks the build.

Two details worth recording:

1. `unknown` is a valid **freshness** verdict but **not** a valid
   `repo_knowledge_status` — the status enum is exactly
   `available | unavailable`.
2. The consumer skill's block also carries a body section whose prose
   interpolates a `reason` from the reader's enum (`absent`, `unparseable`,
   `invalid`, `schema-too-new`, `worktree`, `root-not-found`). **None of those
   means "authored before the contract existed."** Since the migrator writes no
   body, this creates no invalid frontmatter — but it is a real gap in that
   contract and is tracked in the SHARED-011 design's Open Decisions.

If `repo_knowledge_status` already holds a value, the step writes nothing: the
document already asserts a knowledge state, and compatibility is not repair. Any
blank siblings stay blank and are inert, because `/dev-design-start` re-resolves
knowledge from its own run and never copies these values forward.

## Frontmatter encodings

Two forms are supported, and a document keeps whichever it uses.

| Encoding | Recognized as |
|---|---|
| `delimited` | The file begins with `---`; the block ends at the next line that is exactly `---`. A UTF-8 BOM before it is preserved. |
| `fenced-yaml` | The first ` ```yaml ` (or ` ```yml `) fence appearing **before the first level-2 heading outside an HTML comment**, closed by a bare ` ``` `. |

Delimited wins when both could match, so a `---` document whose body contains a
` ```yaml ` block is never mis-split. The HTML-comment guard is required, not
decorative: `templates/dev-plan-template.md` puts its fence at line 11, behind a
multi-line comment. Anything else is refused (`unsupported`) rather than guessed.

Within the block, parsing is **line-oriented, not a YAML round-trip** — this
repository ships no dependencies, and a serializer round-trip would silently
discard the templates' explanatory comments. Untouched lines are re-emitted
byte-verbatim; only added, filled, or resolved lines are regenerated. An inline
comment is recognized only at a whitespace-preceded `#`, so
`docs/patterns.md#anchor` and a Figma URL carrying a `#fragment` survive intact.

## Failure and reporting

The helper **always exits 0 and always prints one JSON object.** Callers branch
on `status`, never on the exit code — the same posture as
`scripts/read-repo-knowledge.ts`, and deliberately unlike
`scripts/resolve-target-repo-root.ts`, because a caller here must distinguish
ten outcomes.

| Status | Meaning | Writes? |
|---|---|---|
| `current` | Stamped at the current version. True no-op — no chain, no serialization, no message. | No |
| `migrated` | Chain applied and written. | Yes |
| `would-migrate` | `--check`: everything except the write. | No |
| `needs-input` | Ambiguous values remain. All questions batched into one result. | No |
| `unsupported` | No recognizable frontmatter, or no version detectable. | No |
| `schema-too-new` | Stamped above the current version. | No |
| `kind-mismatch` | The document carries a marker exclusive to another kind. | No |
| `rejected` | A step **or the runner** violated an operation rule, or the body-hash assertion failed. | No |
| `unreadable` | Missing file, unreadable path, bad `--answers`, a failed write, or the document changed by someone else between the read and the write (that change is kept). | No |
| `locked` | 0.9.6: writing a feature planning document takes the feature's lifecycle lock (`lifecycle-lock.ts`, namespace `feature`), and it could not be taken — `LOCK_BUSY` (another plugin helper is changing this feature) or `LOCK_UNAVAILABLE` (not a Git repository). `--check` and the bug kind take no lock. | No |

Nothing is written until every check passes, and the write itself is atomic and
compared (0.9.6: `atomic-file.ts writeAtomic` — a unique temp file, fsynced, renamed
over the original only if it still holds exactly the bytes read, with the bounded
Windows retry), so a crash leaves either the old file or the new one — never a
truncated one — and a concurrent change is never overwritten. There is no `.bak`:
git is the undo. An editor writing between the final compare and the rename is not
covered.

## Adding a version later

The point of the framework. To take Feature Analysis from v3 to v4:

1. Update `templates/feature-analysis-template.md` and add a v4 row to the
   history table above, with its marker.
2. Bump `CURRENT_SCHEMA_VERSION["feature-analysis"]` and the version table here.
3. **Append** one `{ from: 3, to: 4 }` entry to the chain.
4. Add a fixture pair, plus a `needs-input` fixture if the new field can be
   ambiguous.
5. `/analyze-feature` stamps `4`.

**Released migration steps are frozen.** Never edit a shipped step to
accommodate a later contract change — that is the next step's job. Editing one
silently changes every document that already passed through it. This rule is
enforced in review, not by the runtime, and it is the single most important
discipline in the design.

No command file changes. No skill changes. No existing migration edited.

## Consumers

Exactly these components load a planning document through the loader skill.
Keep this list current — it is how a reviewer knows the compatibility layer is
still single.

| Consumer | Document kind | Wired? |
|---|---|---|
| `/dev-design-start` | `feature-analysis` | Yes |
| `/dev-feature-start` | `dd` | **Yes** — wired when `dd` gained a chain at v2 |
| `/implement-task` | all four | Deferred — see below |
| — | `bug-work-plan` | None yet. The kind is recognized, and nothing loads it until the bug flow's command exists. |

> **Not a planning document (0.9.6, DEV-41 B2q).** `docs/<slug>-open-questions.md` (`doc_kind: feature-questions`) is a feature's open-questions file: never approvable, never migrated by this framework, never read as a planning document. See `docs/feature-questions-contract.md`.

## `source_fingerprint` — upstream-change detection

> **Line endings (0.9.6, DEV-46).** The value is still the sha256 of the exact body bytes when it is
> written. When it is checked — the Design against the analysis, the breakdown against the Design, a
> local source specification, the internal review's bound documents — a recorded value also matches
> the same body written all-LF or all-CRLF, so a Git line-ending conversion (core.autocrlf) never asks
> for a regeneration. Any other change still does. No recorded value is rewritten.

SHARED-013. Answers one question mechanically: **was this document generated from the
version of its upstream document that is on disk now?**

| Document | Field records the body fingerprint of | Written by | Verified by |
|---|---|---|---|
| `feature-analysis` | the source specification at `source_link` — a repository file's **raw bytes**, or an external document's **content evidence**, since it is not a planning document (ENG-003) | `/analyze-feature` | `/implement-task` (upstream chain) |
| `dd` | the approved feature analysis | `/dev-design-start` | `/dev-feature-start` |
| `task-breakdown` | the approved DD | `/dev-feature-start` | `/implement-task` |

ENG-003 extends the same mechanism to the chain's root rather than adding a second one. The
feature analysis also carries `design_reference_fingerprint` — the four design-reference
fields plus the design content consumed (a local file's bytes, or the evidence of a Figma or
other external read) — so a design change is detected at the stage that consumed it, even
behind an unchanged URL. `/implement-task` checks every link in one pass
(`task-state.ts chain`) and names the **earliest stale stage**; see
`docs/task-state-contract.md` § *The upstream chain and the earliest stale stage*. All three
fields are additive and outside the version chain, exactly as below.

`dev-plan` deliberately **does not** carry the field. It has no independent generation
point — `/dev-feature-start` step 6 writes it in the same run that writes the breakdown,
from the same DD read — so the two cannot diverge, and there is no command that could
verify a fingerprint on it. A field with no verifier would be decoration.

**Value.** `sha256:` plus the hex digest of the upstream document's **body**, computed by
`fingerprintBody()` in `scripts/migrate-planning-doc.ts`, which reuses `splitDocument()`
so there is exactly one definition of where frontmatter ends. The bytes are hashed as
they are — there is no second normalization algorithm to keep in step with `normalizeRow`.

**Frontmatter is excluded, all of it.** Not a convenience:

- `status` flips `draft` → `approved` *after* a downstream document may already exist.
  Including it would make every approval look like a content change.
- `doc_schema_version`, `migrated_from_version`, `migrated_by`, `migration_inputs` are
  written by the migration framework; including them would make a *shape* migration
  masquerade as a *content* change.
- `repo_knowledge_*` re-resolve on every run and have their own freshness fingerprint.

This also makes the value **provably migration-stable**: `migratePlanningDoc` already
asserts the body is byte-identical before writing, so a migration cannot move it.

The cost of that choice, stated plainly: a change confined to frontmatter is invisible
here. Those fields have their own gates — `status` the approval gate,
`doc_schema_version` this framework, and the four design-reference fields a direct
verbatim comparison between the downstream copy and its upstream original.

**Verification outcomes.** Equal → continue. Different → **stop**, name both values, and
name the one command that re-enters the pipeline. **Absent → `unknown`, reported in one
line, never `mismatch`.**

**Additive, and outside the version chain** — the same class as `qa_handoff_link` below.
No `doc_schema_version` was bumped for it, no migration step was authored, and none
should be: a legacy document has no recoverable true value, so a migration could only
fabricate provenance. `dd` stays at 2 and `task-breakdown` at 1. The field is written by a
command at generation, extra fields never participate in version detection, and untouched
frontmatter lines are re-emitted byte-verbatim, so neither overwrite path is involved.

## Known limitations

Recorded so a later author does not discover them the hard way.

- **`dev-plan` and `task-breakdown` still have no authored chain.** They stamp v1
  and are assumed current. When one of those contracts next changes, its detector
  markers must be recovered retroactively from git history the way the Feature
  Analysis table above was, and the pre-0.5.0 variants in the wild must be
  tolerated by its v1→v2 step.
- **`qa_handoff_link` on the task breakdown is additive and deliberately outside
  the version chain.** `/create-dev-qa-notes` writes it into an already-approved
  breakdown after the QA handoff is generated (`QA-LINK-1` in
  `standards/shared/qa-handoff.md`), and does **not** bump
  `doc_schema_version`. That is safe by construction: extra fields never
  participate in detection, untouched lines are re-emitted byte-verbatim, and the
  field is written by a command rather than by a migration step, so neither
  overwrite path is involved. It is recorded here so a later author does not read
  a `task-breakdown` v1 document carrying an unlisted key as drift. If
  `task-breakdown` ever gains a v2 for other reasons, fold this field into that
  version's shape then — do not author a version for it alone, since nothing
  needs migrating: a breakdown without the key simply has no handoff yet.
- **`/implement-task` is still not wired to the loader**, even though `dd` now has
  a chain. It resolves the DD, the dev plan, the task breakdown and the feature
  analysis from frontmatter links and reads fields that exist in every version;
  `dd` v2 is purely additive, so an unmigrated v1 DD reaching `/implement-task`
  behaves exactly as before. Wiring it is worthwhile but is not required for
  correctness, and it would pull three unchained kinds into the loader for no
  present benefit.
- **A v1 DD is migrated the first time `/dev-feature-start` loads it**, which
  writes to a document a human already approved. That is the framework's normal
  behavior — frontmatter only, body byte-identical, `status` untouched — but it
  is the first time it happens to a DD rather than a feature analysis, so expect
  a two-line frontmatter diff on older features.
- **`feature-analysis` and `dev-plan` are not distinguishable from each other**
  by frontmatter alone — both carry `dd_link` and neither carries a field the
  other lacks. Kind-mismatch detection is therefore a *negative* check only: it
  refuses a document carrying a field that belongs to exactly one other kind —
  `detail_level` → DD, `dev_plan_link` → task breakdown. It cannot catch a dev
  plan passed as a feature analysis. This costs nothing today because
  `dev-plan`'s chain is empty.

  Note which fields are **not** on that list. `feature_analysis_link` looks like
  a DD marker but the task breakdown carries it too, so treating it as exclusive
  wrongly refuses a valid task breakdown. Only add a field here after checking
  every template for it; `migrate-planning-doc.test.ts` loads every shipped
  planning template through the framework to catch exactly that mistake.
- **Fixtures live on disk**, unlike `read-repo-knowledge.test.ts`'s temp-directory
  fixtures. Deliberate: these documents are compared byte-for-byte and contain
  ` ```yaml ` fences, CRLF endings, and trailing whitespace, none of which
  survives a TypeScript template literal without escaping every backtick — which
  is precisely the corruption the tests exist to catch.
