# Bug Work Plan Contract

**Owner:** `ono-mobile-dev-plugin`
**Kind:** `bug-work-plan`, version 1 (see [`planning-doc-contract.md`](planning-doc-contract.md#bug-work-plan))
**Template:** [`templates/bug-work-plan-template.md`](../templates/bug-work-plan-template.md)
**Validator:** [`scripts/bug-work-plan.ts`](../scripts/bug-work-plan.ts) (`validate <path>`; always exits 0 and prints JSON)

There is one planning document per bug, in the target repository:

```
docs/bugs/<bug_key>/bug-work-plan.md
```

`<bug_key>` is bug intake's canonical key (`scripts/bug-intake.ts`). A key that is not
path-safe never becomes a path.

This document is the bug counterpart of the feature chain's analysis, design and task
breakdown, folded into one artifact. A plan is approved through
[`scripts/work-approval.ts`](../scripts/work-approval.ts) ([Approval](#approval)). Nothing
generates or implements a plan yet, and task-state does not read one.

## Frontmatter

Identity lives here and is never duplicated as a body section.

| Field | Value | Notes |
|---|---|---|
| `doc_schema_version` | `1` | Stamped at generation. The plan is born stamped (planning-doc contract). |
| `work_type` | `bug` | Names the kind. Anything else is refused. |
| `bug_key` | safe key | Required, and follows the intake rule: `qa_bug_id`, else `external_ref`, else `DEV-<8 hex>`. |
| `qa_bug_id` | key or `null` | Required for `qa-*` origins, `null` for every other origin. |
| `external_ref` | key or `null` | Required for `external`. A key, never a URL. |
| `origin` | `qa-execution` \| `qa-standalone` \| `external` \| `production` \| `dev-review` \| `dev-testing` | From bug intake. |
| `found_in_build` | id or `null` | `null` when unknown. |
| `platform` | `react-native` \| `ios` \| `android` \| `react` | Exactly one. Every task row carries it. |
| `device_type` | `mobile` \| `tv` | |
| `surfaces` | `[id, …]` or `[]` | `[]` when unknown. |
| `capability` | id or `null` | |
| `related_feature` | Dev feature id or `null` | Never inferred. |
| `bug_evidence_fingerprint` | `sha256:<64 hex>` | Bug intake's evidence fingerprint, copied verbatim. |
| `fix_cycle` | positive integer, default `1` | The latest cycle in the plan: `1` plus the number of `### Cycle n` entries. |
| `repo_knowledge_*` | as defined by the repo-knowledge-consumer skill | Not validated here. |
| `author`, `date` | | Not validated here. |
| `status` | `draft` \| `approved` | Default `draft`. |
| `approved_by`, `approved_fingerprint`, `approved_cycle` | `null` until approved | Written only by `work-approval.ts approve`. Their meaning is defined under [Approval](#approval); the structural validator checks syntax only (`approved_fingerprint` is `null` or `sha256:<64 hex>`; `approved_cycle` is `null` or a positive integer). |

Nullable identity is **explicit**. Every key above except `fix_cycle`, `repo_knowledge_*`,
`author` and `date` must be present, and a field that does not apply is written as the
bare `null`, never omitted.

## Body: the fixed sections

Exactly these level-2 sections, once each, in this order. Any other level-1 or level-2
heading is refused.

| # | Section | Anchor |
|---|---|---|
| 1 | Reproduction Evidence | `#reproduction-evidence` |
| 2 | Observed vs Expected | `#observed-vs-expected` |
| 3 | Affected Capability & Surfaces | `#affected-capability--surfaces` |
| 4 | Root Cause | `#root-cause` |
| 5 | Blast Radius | `#blast-radius` |
| 6 | Fix Design | `#fix-design` |
| 7 | Verification Strategy | `#verification-strategy` |
| 8 | Tasks | `#tasks` |
| 9 | Fix Cycles | `#fix-cycles` (each cycle is `#cycle-<n>`) |
| 10 | Repo Knowledge Reference | `#repo-knowledge-reference` |
| 11 | Open Questions | `#open-questions` |

**Evidence discipline.** Facts carry the planning lanes' existing labels:
`[evidence: <path>]`, `[reused: <path>#<anchor>]`, `[inference]` and `[unknown]`. This is
the same framework, not a new one. The validator checks structure, not prose.

**Fix Design** must state, each as a labelled line with content:
- `**Root-cause fix:**`
- `**Minimal change surface:**`
- `**Affected files / areas:**`
- `**Non-goals:**`
- `**No unrelated refactoring:**`
- `**Risks:**`

**Verification Strategy** must state:
- `**Reproduction path:**`
- `**Developer Testing:**`
- `**Regression test:**` (or why one is not feasible)
- `**Affected surfaces:**`
- `**QA re-test:**`
- `**Verification debt:**` (as `standards/shared/verification.md` defines it)

Nothing is executed here.

Labelled lines are used rather than subheadings on purpose. A subheading such as
`### Risks` repeated in a later cycle would collide on its anchor, so section anchors
would no longer be unique.

## Tasks: cycle 1

The Tasks section holds exactly one table in the **Task Breakdown's row schema, unchanged**
(`templates/task-breakdown-template.md`):

```
| id | description | platform | files touched | depends-on | size | acceptance criteria |
```

Rules:
- There is at least one row.
- Every row carries the plan's `platform`.
- `depends-on` names tasks of the same or an earlier cycle.
- Row fingerprints are task-state's own `fingerprintRow`.

**Cycle 1 ids are `T1`, `T2`, …**, the normal Task Breakdown format. That is safe:
- task-state's id rule (`[A-Za-z]+[0-9]+`) and `parseBreakdown` read these rows exactly as
  they read a feature breakdown's;
- task state is keyed per work item, so a bug's `T1` never meets a feature's `T1`.

## Fix Cycles: append-only

Cycle 1 is the Tasks section. Fix Cycles starts with no further cycles. When QA re-tests a
fix and it fails, and the reopen is **verified**, `/analyze-bug` appends the next cycle as
`### Cycle <n>` (Bug Development Flow, Step 8). Cycles are numbered consecutively from 2, and
earlier cycles are never edited:

```md
### Cycle 2

- **Failed build:** atv-202
- **Failed surfaces:** android-tv
- **Failed re-test evidence:** [evidence: qa-ledger/runs/<run>.jsonl] `<run>` — fail on atv-202 / android-tv / Shield (<at>)
- **QA notes:** Still frozen after resume from Home; evidence: `videos/BUG-44-atv-202.mp4`
- **Previous fix claim:** atv-202 — failed (the cycle 1 fix)
- **Why the previous fix was insufficient:** [inference] …
- **Fix-design delta:** what changes compared with the previous fix
- **New risks:** …
- **Changed non-goals:** none
- **Changed affected files / areas:** …
- **Verification delta:** C2-T1 makes the failed re-test path on android-tv mandatory acceptance evidence

| id | description | platform | files touched | depends-on | size | acceptance criteria |
|---|---|---|---|---|---|---|
| C2-T1 | … | android | … | — | S | … |
| C2-T2 | … | android | … | C2-T1, T2 | S | The reported reproduction path no longer fails: … |
```

- **Every label is required** with content (`CYCLE_LABEL`).
  - The first five are written from QA's re-test by `analyze-bug.ts append-cycle`.
  - The analysis writes the rest. `Why the previous fix was insufficient` is the cycle's root-cause note.
  - No tool could produce a cycle before Step 8, so this list was tightened within bug-work-plan@1.
- **Cycle tasks** are `C<n>-T<m>` and use the same row schema. task-state's one task-id rule accepts them. Dependencies may name the same or an earlier cycle's tasks, never a later one (`TASK_DEPENDENCY`), and ids never collide (`TASK_DUPLICATE`).
- **`fix_cycle`** names the latest cycle. A gap or a duplicate cycle is `CYCLE_SEQUENCE`.
- **Changed evidence.** When the reopen comes with changed evidence, `append-cycle` first refreshes Reproduction Evidence, Observed vs Expected and the evidence frontmatter, marked `*Refreshed for Cycle <n>*`. The previous text is kept, quoted, under the new cycle's `**Evidence change:**`.
- **History is protected.**
  - `append-cycle` refuses (`HISTORY_CHANGED`) if any earlier cycle, or (unchanged evidence) the shared analysis, would move.
  - The approval is not rewritten: it reads `approval_stale` (`APPROVAL_CYCLE_MISMATCH`) until one new approval binds the plan to the new `fix_cycle`.

## Fingerprints and anchors

Both reuse the planning-document machinery as is. No parser change was needed.

- **Body:** `fingerprintBody()` (`scripts/migrate-planning-doc.ts`). It covers the body
  only, so any edit to Root Cause, Fix Design, Tasks or a cycle changes it. The approval
  step will bind to this value.
- **Sections:** `sectionFingerprints()` (`scripts/task-resume.ts`). It gives one
  fingerprint per heading anchor, so a basis can cite `bug-work-plan.md#root-cause`,
  `#fix-design`, `#tasks` or `#cycle-2`.
  - An edit to Cycle 2 moves `#cycle-2` and `#fix-cycles`, but not `#tasks`.
  - An edit to Root Cause does not move `#fix-design`.
  - Code fences are skipped, so the example cycle in the template is never an anchor.
- **Frontmatter is excluded**, exactly as for every planning document. `status`,
  `approved_*` and `doc_schema_version` changes never move the body fingerprint.
  - That includes `bug_evidence_fingerprint` and the other identity fields.
  - That is why approval does not bind to the body fingerprint alone (see below).

## Approval

A plan is approved for exactly the work package a human approved. The package is:
- the body;
- the text above the frontmatter block;
- the bug identity and evidence fields implementation trusts;
- the current fix cycle.

The helper is [`scripts/work-approval.ts`](../scripts/work-approval.ts). It always exits 0
and prints JSON.

```
node --no-warnings scripts/work-approval.ts verify  <path>
node --no-warnings scripts/work-approval.ts approve <path> --by <identity> --fingerprint <approval_fingerprint>
```

**`--fingerprint` is required (0.9.5).** It is the `approval_fingerprint` `verify` reported for the
content shown to the approver. If the plan's content, identity or cycle differs in any way, nothing
is approved (`FINGERPRINT_MISMATCH`); an invocation without it — an older caller — is refused with
`FINGERPRINT_REQUIRED`, which names the current fingerprint. There is no bypass. Existing approved
plans are unaffected: the algorithm is unchanged, so every recorded approval verifies exactly as
before; only the *act* of approving needs the fingerprint.

### The approval fingerprint

```
approval_fingerprint = "sha256:" + hex(sha256(canonical({
  algorithm: "work-approval/bug-work-plan/v1",
  body:      fingerprintBody(plan),               // sha256 of the body bytes, as is
  leading:   "sha256:" + hex(sha256(leading)),    // the bytes above the frontmatter block
  fields: {
    bug_key, qa_bug_id, external_ref, origin, found_in_build,
    platform, device_type, surfaces, capability, related_feature,
    bug_evidence_fingerprint, fix_cycle
  }
})))
```

- `canonical` is the JSON form the release gate and bug intake already use
  (`scripts/qa-release-gate.ts`): keys sorted recursively, and no whitespace.
- Field values are the validator's typed values:
  - `null` stays `null`;
  - `fix_cycle` is an integer (1 when absent);
  - `surfaces` is a de-duplicated, sorted list. It is a set here, exactly as in the bug
    evidence fingerprint, so reordering it changes nothing.
- A structurally invalid plan has no approval fingerprint, and is never approved.
- `algorithm` names this exact rule. A future change takes a new id, so it can never
  collide with an approval recorded under this one.

**What is outside the approval, and why.** Frontmatter values that are not listed above are
not bound:
- **YAML comments.** They are not values.
- **`doc_schema_version`.** The migration framework owns it. A shape migration must not
  look like a content change, which is the same reason it is excluded from `fingerprintBody`.
- **`repo_knowledge_*`.** These re-resolve on every run and have their own freshness
  fingerprint.
- **`author` and `date`.** These are generation metadata that implementation never acts
  on. Binding wall-clock data would make an approval's validity depend on time.
- **`status` and the `approved_*` fields.** They record the approval itself.

These are the exclusions the existing `fingerprintBody` / `source_fingerprint` convention
already makes. Everything else is bound, so implementation cannot read anything an
approval does not cover:
- every body byte, including HTML comments inside the body, because body bytes are hashed
  as they are with no normalization;
- the title line above the frontmatter.

### Verification

`verify` is read-only and reports exactly one status:

| Status | When | Codes |
|---|---|---|
| `invalid` | The plan is not structurally valid. | `PLAN_INVALID`, plus the validator's `errors` |
| `draft` | `status` is not `approved`. | `NOT_APPROVED` |
| `invalid` | `status: approved`, but the approval is incomplete. This covers a hand-written or partial approval. | `APPROVER_MISSING`, `APPROVAL_FINGERPRINT_MISSING`, `APPROVAL_CYCLE_MISSING` |
| `approval_stale` | The approval is complete but no longer matches: the content, identity or cycle changed. | `APPROVAL_FINGERPRINT_MISMATCH`, `APPROVAL_CYCLE_MISMATCH` |
| `approved` | All four rules hold. | none |

The four rules for a valid approval:
1. `status: approved`;
2. `approved_by` is not empty;
3. `approved_fingerprint` equals the recomputed approval fingerprint — of the plan as it is, or of
   the same text written entirely with LF or entirely with CRLF line endings (line endings, below);
4. `approved_cycle` equals `fix_cycle`.

**Line endings (0.9.6, DEV-46; verification-time compatibility):**
- **The approval fingerprint is unchanged.** It is still computed over the exact bytes, and the
  pinned literals (`approval-literals.test.ts`, LF and CRLF) still hold. Approving still requires the
  exact fingerprint of the content presented.
- **Verifying tolerates a line-ending conversion only.** Git's `core.autocrlf` rewrites every line of
  a checked-out plan, so a plan approved on macOS reads with CRLF on Windows, and one approved on
  Windows reads with LF elsewhere. A recorded fingerprint still verifies when it is the fingerprint of
  the current plan written all-LF or all-CRLF (at most two extra candidates, both the current text).
  Such a verdict carries `line_endings: "converted"`.
- **Nothing else is equivalent.** Any other byte (a space, a blank line, a tab, a lone CR, the Unicode
  form), a forged fingerprint, a missing approver and a cycle mismatch are rejected exactly as before.
- **The same rule** applies wherever a recorded value is checked against the plan or a record read
  now: approved-content snapshots and their recovery from Git, the approved-history check, a
  `history-unverified` decision, the review record's and the verification's plan binding, the QA
  handoff's input and approval fingerprints. The review record is read line by line at LF or CRLF; the
  verification artifact must be exactly its rendering, in LF or all-CRLF — never a mix.
- **No record is rewritten or reissued.** A repository-level `.gitattributes` (`*.md text eol=lf`) is
  optional operational guidance; the plugin does not need it.

Every verdict also returns the current `approval_fingerprint` and the `recorded` approval,
so a caller can show what moved.

**Behavior after an edit:**
- A malformed `approved_fingerprint` makes the plan structurally `invalid`.
- An edit after approval leaves `status: approved` on disk. Verification never rewrites a
  stale plan back to `draft`, and never repairs it. The caller decides how to present it,
  and a human re-approves.

### Cycle binding

`approved_cycle` must equal `fix_cycle`, and `fix_cycle` is also inside the fingerprint.
When a new cycle is appended (`fix_cycle` 1 → 2):
- the cycle-1 approval becomes `approval_stale`, because both the fingerprint and the cycle
  differ;
- `approved_cycle: 1` cannot approve cycle 2, even with a fingerprint recomputed for the
  new content;
- cycle 2 needs one new approval, recorded as `approved_cycle: 2`.

### Approving

`approve --by <identity>`:
- Needs an explicit human identity. The approver is never inferred.
  - An identity must be plain: a letter or digit first, then letters, digits, spaces and
    `. _ @ + -`, at most 100 characters.
  - These are refused: `#`, `:`, a line break, and placeholders such as `null`.
- Refuses a structurally invalid plan.
- Writes exactly four frontmatter values, keeping each line's comment:
  - `status: approved`
  - `approved_by: <identity>`
  - `approved_fingerprint: <approval fingerprint>`
  - `approved_cycle: <fix_cycle>`
- Before the atomic write (temp file, fsync, rename), it asserts:
  - the body and the text above the frontmatter are byte-identical;
  - the frontmatter block reassembles byte-faithfully;
  - each approval field appears exactly once;
  - the result verifies as `approved`.
  If any check fails, nothing is written.

**Idempotent.** If the plan is already validly approved, by the same approver, for the
same fingerprint and cycle, `approve` writes nothing (`changed: false`).

**Re-approval.** If content changed after approval, `approve` records the new valid state
and reports the replaced approval as `previous`. A different approver on unchanged
content is a new approval act and is recorded the same way.

No `doc_schema_version` change was needed: v1 already reserved these fields, and their
syntax is unchanged.

## Generation (`/analyze-bug`)

`commands/analyze-bug.md` creates the plan. Its deterministic half is
[`scripts/analyze-bug.ts`](../scripts/analyze-bug.ts):

| Subcommand | What it does |
|---|---|
| `start` | Read-only. Runs bug intake and reads any existing plan, then names exactly one outcome. |
| `scaffold` | Writes the draft's deterministic half. |
| `check` | Applies the generation rules below on top of `validateBugWorkPlan`. |

**Outcomes of `start`:**

| Outcome | Meaning |
|---|---|
| `BUG_PLAN_NEW` | No plan exists. Create the cycle-1 plan. |
| `BUG_PLAN_AWAITING_APPROVAL` | A current draft exists, or the plan was edited after approval with no task state. Present it for approval; do not regenerate. |
| `BUG_PLAN_APPROVED` | The plan is approved and current. The next action is `/implement-task bug:<bug_key> T1`. |
| `BUG_PLAN_INCOMPLETE` | The cycle-1 scaffold of an interrupted run: valid frontmatter naming this bug, `fix_cycle: 1`, a draft with empty approval fields and no task state, whose only problems are analysis not yet written (a Fix Design or Verification Strategy label without content, or no task rows). Resume the analysis with the routing its frontmatter records (`requires_confirmation: false`); never scaffold or ask again. Evidence drift under it is `BUG_PLAN_REGENERATE`, keeping that routing. |
| `BUG_PLAN_REGENERATE` | The evidence or identity drifted under an unapproved draft with no task state. Regenerate the draft in place. |
| `BUG_PLAN_STALE` | The evidence or the plan changed under a cycle already handed to QA, or QA and the plan disagree about a failed build. Stop; QA's re-test decides. (0.9.5: under a plan in implementation and not handed off, drift is `BUG_REPLAN_REQUIRED` and edits are `APPROVED_CONTENT_CHANGED`.) |
| `BUG_PLAN_INVALID` | Never overwritten. Any frontmatter, identity, section-structure or task-row problem — anything beyond an unfinished cycle-1 analysis — is invalid. |
| `BUG_REOPENED` | QA reopened the bug, and there is no plan to continue. Reported, with intake's reopened evidence. Nothing is created. |
| `BUG_CYCLE_NEW` | A verified (full-context) reopen of the current cycle's handed-off fix. Proceed to `append-cycle`, with `next_cycle`, `evidence_class` (`unchanged` or `changed`) and `drift`. |
| `BUG_CYCLE_INCOMPLETE` | An appended cycle whose judgement labels or task table are not written yet. Resume its analysis; never append again. |
| `BUG_REOPEN_UNMATCHED` | The current cycle was never handed to QA (no `ready-for-qa` handoff names it), so this reopen does not follow this plan's fix. |
| `BUG_REOPEN_UNVERIFIED` | The current cycle was handed off and QA's state is unavailable (partial context). A new cycle needs a verified reopen. |
| `BUG_CYCLE_HANDED_OFF` | The current cycle is complete and handed to QA. Nothing to do until QA re-tests. |
| `BUG_QA_DENIED` | QA's verified denial. |
| `BUG_INSUFFICIENT_EVIDENCE` | Intake has no reliable evidence. |
| `BUG_REPLAN_REQUIRED` (0.9.5) | A material replan of a plan already in implementation, not handed to QA: a failed verification naming `replan`, evidence drift, a reactivation, or after `accept-unverified-history`. A developer fix cycle, decided by a human ([Developer fix cycles](#developer-fix-cycles-095)). |
| `REPLAN_ACTIVE_RUN` (0.9.5) | A replan is needed and a task of the cycle is in progress; abandon or finish it first. |
| `APPROVED_CONTENT_CHANGED` (0.9.5) | The approved plan was edited after approval and a new cycle would freeze it as history ([Approved-history integrity](#approved-history-integrity-095)). |
| `BUG_CLOSED` · `SUPERSEDED_TERMINAL` (0.9.5) | The bug is cancelled / abandoned, or superseded ([Lifecycle record](#lifecycle-record-095)). |
| `BUG_DISPOSITION_INVALID` · `BUG_DISPOSITION_MISSING` (0.9.5) | The lifecycle record does not verify, or it existed and is gone. Fails closed. |

Drift is measured on `bug_evidence_fingerprint`, `qa_bug_id`, `external_ref` and `origin`.

When intake later moves from partial to full context, QA's derived `found_in_build` becomes
known. That changes the evidence fingerprint, and the plan is then reported as drifted.

**Routing** is decided in this precedence, never by an agent's assertion:
1. **The existing plan** (`existing-plan`) — carried as recorded, for every later run, regeneration and fix cycle.
2. **The related feature's one approved Task Breakdown** with a valid platform and device type — as a human confirmed it.
3. **`repo-single-target`** (0.9.0) — only for a bug with **no related feature**: the helper itself proves, from validated Project Knowledge, that the repository supports exactly one routing pair and that the ticket's evidence does not contradict it (`docs/repo-knowledge-contract.md` § Consumer exception — the single-target routing exception: eligibility, the exact mapping table, React Native and ticket rules). Nothing is asked; the command shows one line. Anything that cannot be established falls through to 4. Since 0.9.2 it is **routing freshness**, not general freshness, that decides: ordinary source drift since the inspection keeps the routing (general freshness still recommends a refresh), while any routing-relevant change — build or target configuration, or a file a build script explicitly applies or reads, committed, staged, unstaged or untracked — or an assessment that cannot be completed (including a build input a script names but that cannot be resolved inside the repository) falls through to 4.
4. **The developer** — everything else, as before.

- **Routing freshness — 0.9.3 additions** (`scripts/read-repo-knowledge.ts`):
  - **Android resources only.** A `res/` folder makes only Android's resource types ordinary — XML and the ordinary media and source types. Any other file in a `res/` folder (`ios/res/Targets.plist`, an unrecognised type) is judged by its type, like anywhere else, so it is routing-relevant. A non-XML, non-media file in an Android `res/raw/` folder is therefore routing-relevant too.
  - **Expo config plugins.** A local config plugin named by `app.json` / `app.config.json` (`expo.plugins` or `plugins`: a relative path, or the first element of `[path, options]`), a string-literal relative entry of a `plugins: [ … ]` array in `app.config.[cm][jt]s`, and any relative module that file imports or requires are build inputs: their change, addition or deletion is routing-relevant. Literal text only — never an evaluation. A plugin outside the repository, or an `app.json` that does not parse, is UNKNOWN.
  - **Build configuration that Git ignores.** An `#include`d `.xcconfig`, an `apply from` Gradle script or an Expo config plugin that a configuration names, that exists, and that Git ignores never appears in `git status`, and the knowledge records no copy of it. Routing freshness is UNKNOWN, naming the file, and the developer confirms.
  - **The bundle's output name (DEV-15).** A file reference that is the whole argument of `finalBundleFile.set(…)` — AGP `FinalizeBundleTask`'s output, the signed `.aab` it writes — and calls nothing inside is an output, never an input, so naming the AAB (`finalBundleFile.set(new File(current.parentFile, aabName))`) keeps automatic routing. Only that AGP output property: any other `.set(…)` (including AGP's input `intermediaryBundleFile`), a nested call inside the reference, anything after it, or the expression split over two lines is judged as before (unresolved → UNKNOWN). Editing the build script is still a routing-relevant change.
  - **Limitations.**
    - A file a build script only *reads* (`rootProject.file('local.properties')`) is data, not configuration: when it is ignored, its changes are not seen.
    - An ignored configuration reference that does not exist now cannot be told from one that never existed. If it existed at inspection and was deleted since, that is not seen.
    - A config plugin passed as an identifier (`plugins: [withTv]`) is seen only through the module it is imported from; one built by code (a computed path) is not seen.
    - No file contents are fingerprinted.
- An unfinished cycle-1 scaffold (`BUG_PLAN_INCOMPLETE`) is an existing plan: its routing is carried, never confirmed or decided again. `/analyze-bug` scaffolds immediately after the routing is confirmed (or decided by rules 2–3), so it is recorded at once.
- **Persistence.** The pair is the existing frontmatter `platform` / `device_type`. How it was decided is the plan's routing line (Affected Capability & Surfaces): `confirmed by the developer`, `inherited from …`, or `resolved from Project Knowledge (\`repo-single-target\`): … surfaces … knowledge at <commit>`. `start` reports it for an existing plan as `routing.recorded` (`source`: `developer` · `feature` · `repo-single-target`), and the one approval summary names the platform, the device type and the source. No new frontmatter field.
- **Correction (`reroute`) — scaffold first (0.9.2).** The automatic routing is always recorded by `scaffold` first; before that `reroute` refuses with `REROUTE_NO_DRAFT`, and `scaffold` with a different value refuses with `ROUTING_CONFLICT` (no override). Then, only a routing the helper selected (`repo-single-target`), only on an unapproved cycle-1 draft — status `draft`, approval fields empty, no task state, no Bug Fix Cycle approval: the developer's explicit, canonical pair replaces it, the draft is scaffolded again in place (its analysis and its six `repo_knowledge_*` fields were written for the other platform lane; `/analyze-bug` refills those fields and re-scopes the surface before the analysis continues), and the routing line records `confirmed by the developer — correcting …`. The one approval binds the corrected routing. Refused (`REROUTE_NOT_ALLOWED`) for an approved or once-approved plan, a later cycle, a developer-confirmed or inherited routing; `ROUTING_INVALID` / `ROUTING_REQUIRED` / `REROUTE_UNCHANGED` as named.
- Otherwise (rule 4) a human confirms it once (`ROUTING_REQUIRED`), from `repo-analyst`'s detection: a
  `resolved` detection gets a simple confirmation, an `ambiguous` or `conflicting` one a selection
  among the repository's targets (`agents/repo-analyst.md` Step 5a).
- QA surfaces and the ticket's environment (`routing.corroborating_surfaces`,
  `routing.corroborating_environment`) are corroboration only: they may pick among the targets the
  repository supports and never add one. Under rule 3 they can only agree or keep the
  confirmation: a contradiction, or anything not recognised, falls through to rule 4. The
  environment is read word by word (0.9.2): deployment-environment words (`Production`, `Staging`, …)
  and strict version numbers are neutral and never block; a surface id or a target name in it is
  evidence like any other.
- Only canonical values are accepted (`ROUTING_INVALID`); a common name such as `tvos` or
  `android-tv` is refused with the canonical pair it means (`ios` + `tv`, `android` + `tv`), never
  applied silently.
- **The capability QA bound** wins over a Project Knowledge lookup (`CAPABILITY_CONFLICT`).

**Generation rules (`check`).** Each rule, with the code reported when it fails:

| Code | Rule |
|---|---|
| `SECTION_EMPTY` | Every fixed section has content outside HTML comments. |
| `EVIDENCE_LABELS` | Root Cause labels its claims `[evidence: …]`, `[reused: …]`, `[inference]` or `[unknown]`. A labelled `[inference]` is how an unreproducible-locally root cause is recorded. |
| `REPRO_CRITERION` | Some cycle-1 task's **first** acceptance criterion begins "The reported reproduction path no longer fails". |
| `REGRESSION_PLAN` | The Regression test label names an existing cycle-1 task (`T<n>`), or begins `Not feasible:` with the reason. |
| `PARTIAL_WARNINGS` | In partial context, Reproduction Evidence keeps every intake warning code. |
| `PLAN_STALE` | The plan still matches intake. |

## Implementation (`/implement-task bug:<bug_key> <task-id>`)

An approved plan's tasks run on the existing implementation engine (`commands/implement-task.md` §1a). The plan is the sole planning document.

Before every task, [`scripts/bug-implementation.ts`](../scripts/bug-implementation.ts) `gate` requires:
- a valid plan at fix cycle 1;
- a valid approval for that cycle;
- no drift between the plan and the bug evidence intake reads now (`evidenceDrift`, shared with `/analyze-bug`);
- no QA denial and no reopen since approval.

A change of QA context with the same evidence is not drift, for example when `found_in_build` is known on one side only.

Task state for the bug is `docs/tasks/bugs/<bug_key>.task-state.json`, with work id `bug:<bug_key>` (`docs/task-state-contract.md` § *Bug work*). Checkpoints can cite `plan#<anchor>` sections.

`status` reports the cycle's progress. Once every cycle-1 task is proven complete, it reports `/review-code --bug <bug_key>`.

## Cycle approval (code edits, once per fix cycle)

Plan approval says *what* to do; the cycle approval says the developer is ready for the code of the current fix cycle to be written, once, instead of approving every edit. It is written only by `scripts/edit-approval.ts approve`, after an explicit yes from a named developer, to `docs/tasks/bugs/<bug_key>.cycle-approval.json` — beside the task-state store and, like it, a store artifact. Task state stays per task.

| Field | Meaning |
|---|---|
| `work_id`, `bug_key` | The bug |
| `fix_cycle` | The cycle approved; a cycle-1 approval never covers cycle 2 |
| `approved_plan_fingerprint` | The plan's `approved_fingerprint` when the cycle was approved |
| `branch` | The branch it was approved on; never `main`/`master` |
| `approved_scope` | The scope derived from the plan (below) |
| `expansions` | Files added one at a time after a developer approved each, with the task, the reason and the approver |
| `status` | `active` or `revoked` |
| `record_fingerprint` | Seals the record; a hand edit invalidates it |

There is no timestamp. **Scope:** the current cycle's `files touched`, the Fix Design's affected files (and the cycle's changed affected files), and each scoped source file's conventional test file (Kotlin/Java `src/main/` → `src/test/` and `src/androidTest/` `<Name>Test`; TS/JS `<name>.test|spec.<ext>` and `__tests__/`; Swift `<Top>Tests/…/<Name>Tests.swift`). A directory is in scope only when the plan names it explicitly and it is at least three segments deep; a path a non-goal names never is — in the `**Non-goals:**` / `**Changed non-goals:**` line or any bullet nested under it (0.9.5, DEV-26.1), and only as a backticked repository path: prose never excludes anything. It overrides every other source, including a recorded expansion.

**Reading the plan for enforcement (0.9.6, DEV-47).** The scope, the review's and implementation's plan context (`planContext`) and `/analyze-bug`'s plan check read the plan in its LF form (CRLF as LF — nothing else), so an otherwise identical CRLF plan (a Windows `core.autocrlf` checkout) derives the same scope, the same non-goals and the same `[inference]` flag; the plan's bytes are never changed. When a section or label the validator requires for the current cycle cannot be read by the scope reader — the Fix Design, its `**Non-goals:**`, the cycle's `### Cycle <n>` block or its `**Changed non-goals:**` (since DEV-47.2, for example a required label that appears only inside an HTML comment, which the validator reads and the scope never does) — the scope is `PLAN_UNREADABLE`: the cycle cannot be approved, the hook asks on every code edit under an existing approval, and closed-work ownership treats that bug's scope as covering nothing. Required scope data that cannot be read is never an empty non-goal list. A `**Non-goals:** none.` value reads as before. A Root Cause that cannot be read counts as `[inference]` (no definite review verdict). The task-resume basis (whole documents, their sections, a local source specification and a local design file) still holds when the only change is a line-ending conversion; any other change still moves it.

**One heading grammar (0.9.6, DEV-47.2).** The validator and every reader of a plan section — the code-edit scope, the implementation and review context, `/analyze-bug`'s plan check and cycle append, and the task rows — find sections through `scripts/plan-sections.ts`:

- **Heading line:** `#{1,6}`, whitespace, then the text; trailing whitespace and a closing run of `#` are not part of the text, so `## Fix Design `, `## Fix Design ##`, `##  Fix Design` and `##<tab>Fix Design` are all "Fix Design". Matching is exact and case-sensitive.
- **Code fences:** no heading is read inside a ``` or ~~~ fence.
- **Extent:** a section runs to the next level-1 or level-2 heading; a `### Cycle <n>` block runs to the next level-3 heading inside `## Fix Cycles`.
- **Uniqueness:** a section or cycle block that is missing or appears more than once is not read — never the first or last copy. The validator already rejects such a plan.

A heading the validator accepts is therefore read by every reader, and one it rejects is read by none. A 0.9.5 cycle approval recorded on a heading variant (whose scope 0.9.5 derived without the non-goals) no longer matches the scope derived now: it is `INVALID_APPROVAL` and the cycle is approved again; it never keeps the 0.9.5 scope.

**The plan type is the validator's (0.9.6, scope integrity).** Every reader that holds a validated Bug Work Plan — the code-edit scope, the implementation and review context and the QA handoff check — reads the task rows of `## Tasks` and `## Fix Cycles` only, and never re-decides the plan type from another parse of its frontmatter. A table elsewhere in the plan is never a task source, whatever bytes the frontmatter carries.

**HTML comments never hide or add scope data (0.9.6, B-S2-1).** The validator reads the plan with its HTML comments in place; the scope reads it with them removed. When the two readings name different paths — a current-cycle task row's files touched, the Fix Design's `**Non-goals:**` or `**Affected files / areas:**`, or the cycle's changed ones — the scope is `PLAN_UNREADABLE` (fail closed: no approval, every edit asks). A comment-prefixed decoy row or a decoy Fix Design before a commented-out real one is therefore never followed. Comments that hold only prose, like the template's, read the same both ways. Known limitation (0.9.7): the section grammar closes a `~~~` fence with a backtick fence, which CommonMark does not; the validator and every reader agree on it, so what is enforced is what was validated, but a rendered view can differ.

**Appending a fix cycle to a CRLF plan (0.9.6, DEV-47.1).** `append-cycle` reads an all-CRLF body (a `core.autocrlf` checkout) in its LF form and writes the result back all-CRLF, so the appended plan reads exactly as the same plan appended on LF and every earlier line keeps its bytes (history immutability is still checked on the file's own bytes). A body mixing LF and CRLF is not converted.

**Cycle approval compatibility (0.9.6, DEV-42).** On Windows, 0.9.4 wrote the derived test-file entries of a cycle approval with `\` (`app\src\test\…\NameTest.kt`), and 0.9.5 derives them with `/`. Such a record would never match its unchanged scope again. The candidate keeps it valid through one comparison-time rule:
- **Order.** The rule applies only after the record's seal has verified against its stored bytes. A record changed after sealing is `INVALID_APPROVAL`, and no compatibility applies.
- **What is normalised.** Only entries of kind `test` whose path holds `\` are normalised (`\` → `/`). File and directory entries come from plan text and are compared exactly as stored.
- **What is dropped.** A normalised test entry whose path is also a stored non-test entry is dropped. 0.9.5 never derives a test entry for a path already in scope, so the result is only ever narrower than the record.
- **The final comparison.** The result, re-sorted, must equal the derived scope exactly: path, kind and source. A real addition or removal, a test entry that differs by more than its separators, or a changed kind or source stays `INVALID_APPROVAL`, and the cycle is approved again.
- **No rewrite.** The record is never rewritten, and no approval is re-issued: the approver and the seal stay the original ones.
- **One rule everywhere.** `status`, `check` and the code-edit hook all go through this comparison.
- **Reporting.** A record matched this way is reported as `compat` in `edit-approval.ts status` (`compat: {rule: "legacy-windows-test-separators", since: "0.9.4", normalized, dropped}`; `null` otherwise) and in an allowing `check`.
- **Tests.** U1–U6 in `scripts/edit-approval-compat.test.ts` are the upgrade gates. U5 runs the real 0.9.4 scripts, from release `e2c07a9`, on the Windows runner.

*Known limitation (DEV-43, deferred to 0.9.7):* every backticked token in a task's `files touched` cell is read as a path, and so is any Fix Design affected-files token containing `/` or `.`, so prose such as `` (the `.item` rule) `` adds `.item` to the scope, as in 0.9.5. It never widens an allowed code edit, because the hook decides only for code files. Backtick only repository paths there.

*Known gap (backlog):* `**Affected files / areas:**` is still read from its own line only, so files listed in nested bullets there are not in scope — the safe direction (the hook asks); widening it is a separate decision.

`edit-approval.ts check` — the `require-approval-before-code` hook's only source of an `allow` — returns `APPROVED` only when the record is intact and active, the branch matches, `fix_cycle` matches, the plan is still approved with the recorded fingerprint, the derived scope equals the recorded one, a task of the cycle is in progress, no feature task is in progress, only one bug has a task in progress, and the file is in scope or an approved expansion. Otherwise it returns `NO_ACTIVE_APPROVAL`, `INVALID_APPROVAL`, `WRONG_BRANCH`, `CYCLE_CHANGED`, `PLAN_APPROVAL_STALE`, `PLAN_CHANGED`, `CYCLE_COMPLETE`, `WORK_NOT_IN_PROGRESS`, `FEATURE_WORK_ACTIVE`, `MULTIPLE_ACTIVE_WORK` or `OUT_OF_SCOPE`, and the hook asks. Every one of those is derived from the files on each call, so the approval lapses on its own; a completed cycle's approval is consumed. It never grants a commit, a push, a merge, or a write the branch and secret hooks block.

## Bug evidence snapshot (`docs/bugs/<bug_key>/bug-report.json`)

**Source model.** A bug's evidence comes from outside the plugin once and is normalized once:

```
external bug source  →  canonical evidence snapshot  →  Bug Work Plan  →  implementation, verification, review, QA handoff
```

| Layer | What it is | Who owns it | Changes when |
|---|---|---|---|
| Source evidence | the QA ledger, a JSON report, a Word/PDF/Markdown export, hand-prepared evidence — later a tracker such as Jira | outside the plugin | its owner edits it |
| Canonical evidence snapshot | `docs/bugs/<bug_key>/bug-report.json` — the normalized evidence, its fingerprint and provenance | `scripts/bug-evidence.ts`, written by `/analyze-bug` | `/analyze-bug` accepts new evidence |
| Live QA state | assigned, reopened, fix delivered, closed — QA's ledger | QA | QA acts |
| Bug Work Plan | the approved analysis and tasks, recording `bug_evidence_fingerprint` | `/analyze-bug` + one human approval | a re-plan or a new fix cycle |
| Fix-cycle state | task state, cycle approval, verification, review, handoff | each step's helper | the work progresses |

**Contents** (`schema: bug-evidence-snapshot/v1`): `bug_key`; `identity` — `qa_bug_id`, `external_ref`, `origin`, `found_in_build`, `surfaces`, `capability`, `related_feature`; `evidence` — `title`, `description`, `steps`, `expected`, `actual`, `environment`; `bug_evidence_fingerprint` (bug-intake's own `evidenceFingerprint`, recomputed, never copied); `provenance` — `source_type` (`qa-ledger`, `json-report`, `document`, `manual`), `source_ref` (repository-relative for the QA ledger, the file name for a file — never an absolute local path), `source_fingerprint` (SHA-256 of the source's bytes, provenance only) and, for a QA bug, `qa_repo_hint` (the QA repository relative to the repository root); `snapshot_fingerprint` — SHA-256 over the canonical JSON (keys sorted, no whitespace) of every other field. QA's state is never stored: it stays live.

**External ticket URL** (0.9.5, DEV-30). An external or Dev-discovered report may carry `external_url` — the ticket's own link, copied verbatim, never built from `external_ref`. It must be an absolute http(s) URL without whitespace or credentials (else `INVALID_EXTERNAL_URL`, nothing persisted). It is kept as `provenance.external_url`: sealed with the snapshot, but outside `identity` and outside `bug_evidence_fingerprint`, so it never changes the bug key or whether the plan's evidence is current. PR readiness links it as the bug's source (`provenance.external_url`); the QA handoff shows it beside the external reference. Without it, the key alone is shown, as before. A snapshot already written without it keeps its provenance (same evidence is never rewritten) — the URL is recorded when the snapshot is first written or its evidence changes. QA bugs carry none: QA's ledger is the source.

**Normalization.** Every source goes through `scripts/bug-intake.ts` — `lookupQaBug` for QA, `normalizeBug` for everything else; a document is first extracted once into the JSON report shape, and an incomplete extraction is asked about once before anything is persisted. Two representations that normalize to the same title, steps, expected, actual, surfaces (as a set) and found-in build have the same `bug_evidence_fingerprint`, whatever their formatting, field order, export metadata or bytes; only `source_fingerprint` differs, and it decides nothing.

**Writing it.** `analyze-bug.ts persist-evidence` after a successful `start`, and `scaffold` / `append-cycle` together with the plan they write. Atomic (a temp file renamed into place). Same evidence: `UNCHANGED`, never rewritten — the first provenance is kept, because a second source with identical semantics adds no evidence and rewriting would only churn the file. New evidence: `REPLACED` only when no plan exists yet or the plan already records it (a regenerated draft, an appended cycle with refreshed evidence); otherwise `NEW_EVIDENCE`, and the snapshot is kept until `/analyze-bug`'s existing reconciliation (stale, regenerate, new cycle) accepts it. An identity conflict never writes. A QA reopen with unchanged evidence never rewrites it; fix cycles and their history are never touched.

**Reading it.** Every helper that needs the bug's evidence resolves the snapshot by default — `/analyze-bug` re-entry (the reference alone), `/implement-task`'s gate, the QA handoff's R2; `/review-code --bug` shows it; `/verify-fix-cycle` needs no source. A QA bug is still read live through the QA repository at `qa_repo_hint` when it is there (current state, current evidence, the existing drift rule); when it is not, the snapshot's evidence is used at partial context, and no QA state is assumed. On every read the schema, the identity (the file's key and the key bug-intake derives), the required evidence, the evidence fingerprint and the seal are checked; any failure is `invalid` (`BUG_EVIDENCE_SNAPSHOT_INVALID`) and never trusted. `--qa-repo` / `--report` remain an explicit override: compared, never written over the snapshot. Chained commands carry no source argument (`bug:<bug_key> <task>`).

**Privacy and the repository — committed.** The snapshot is committed with the plan, like every other Bug Flow artifact under `docs/bugs/<bug_key>/` and the task state under `docs/tasks/`. This follows the plugin's existing convention rather than adding a new class of data: the Bug Work Plan already carries the reproduction evidence and Observed vs Expected verbatim, and the QA handoff carries them to QA; the snapshot holds the same normalized fields, plus the title, description and environment. Keeping it local would break exactly what it is for — another developer, another machine or a resumed session would have to find and convert the source again. What keeps it safe is what it excludes: only normalized fields, never the source document, attachments, raw bytes or absolute local paths; and, as `standards/shared/mobile-security.md` already requires of anything committed (`SEC-SECRETS-*`, `SEC-LOG-1`), no credentials, tokens or personal data — strip customer PII from the evidence before `/analyze-bug` persists it, exactly as before writing it into the plan. A repository whose bugs cannot be committed in any form should not run the Bug Flow in it.

**Future trackers.** A Jira (or any tracker) connector is an adapter in front of this boundary: it reads the issue, normalizes it through `normalizeBug`, sets `source_type`, `source_ref` (the issue key) and a deterministic `source_fingerprint` (the issue's revision), and persists the same snapshot. Nothing downstream changes, and nothing downstream knows which tracker it came from.

## Expected result, premises and discoveries (0.9.9)

**The expected result's basis (FR-A1–A5, C1–C3).**
- Every report declares `expected_basis`, with `expected_source`:
  - `stated`: the ticket states it. An external ticket also gives `source_text`, which must contain it.
  - `developer`: a named developer stated it.
  - `clarified`: QA or the owner answered.
  - `unknown`: none is stated, and `expected` is empty.
  - `ambiguous`: the wording allows more than one behaviour.
- A report without a basis is refused (`EXPECTED_BASIS_REQUIRED`), and so is a `stated` result missing from the ticket's text (`EXPECTED_NOT_IN_SOURCE`).
- The snapshot records the basis and source, sealed with the rest. A snapshot written before 0.9.9 has neither and reads as `legacy`: provenance not recorded, never verified. A report can't claim `legacy`.
- **A plan becomes approved only on verified provenance (RC clarification).** Approving a plan that is new or changed since its approval needs a valid snapshot whose basis is recorded:
  - missing → the decision guard denies the approval for a plan never approved through the helper (no `approvals/` copy), so it's never offered;
  - invalid → `EVIDENCE_SNAPSHOT_REQUIRED`;
  - `legacy` → `EXPECTED_PROVENANCE_REQUIRED`: read the same evidence again with its basis (`PROVENANCE_ADDED`, fingerprint unchanged), then approve;
  - `unknown` / `ambiguous` → `EXPECTED_UNRESOLVED`.

  `start` reports a draft in that state as `BUG_EXPECTED_PROVENANCE_REQUIRED` / `BUG_EVIDENCE_SNAPSHOT_REQUIRED` (proceed `reread-evidence`). A plan already approved, and its cycles, continue as before; a cycle approval with no snapshot still shows `Expected: NOT VERIFIED`.
- **Trust boundary (stated).** The helper records are local files. An agent that deliberately forges a plan's approval record, or a sealed snapshot that claims `stated` with invented source text, is not detected by the plugin. What it still meets is the native prompt, which shows the expected result and its claimed source. This boundary is the same one as every plugin approval since 0.9.5.
- The basis is part of the evidence fingerprint only when it isn't `stated`/`legacy`, so a stated ticket fingerprints exactly as before.
- **The plan:** Observed vs Expected carries the basis. An open expected behaviour is `[unknown]`, and Open Questions then holds `**Behaviour decision (blocking):**` with at least two indented candidates. The same decision is required when Root Cause calls deliberate-looking code the defect.
- **Approval:** while the basis is `unknown` or `ambiguous` (in the snapshot or in the plan), `check`, `work-approval.ts approve` and `edit-approval.ts approve` refuse with `EXPECTED_UNRESOLVED`, and `start` reports `BUG_EXPECTED_UNRESOLVED`. The way out is the clarification (`scripts/bug-clarification.ts`): the answer is new evidence (`clarified`), and the draft is regenerated.
- The native decision prompt shows `Expected: … (basis: …)`.

**Premises (C4).** `docs/bugs/<bug_key>/plan-premises.json` holds the sha256 of each file in the plan's scope (absent recorded as `null`) and HEAD, bound to the plan body.
- `check` records them the first time it sees each version of the plan, and compares them on every later check.
- The approval refuses `PLAN_PREMISE_CHANGED`. This is before implementation only.

**Evidence paths (C5).** An `[evidence: …]` path that is absolute, temporary or outside the repository is `EVIDENCE_PATH_INVALID`. A repository path that doesn't exist (yet) is the warning `EVIDENCE_PATH_MISSING`. A new plan cites the canonical snapshot, never the `--report` file.

**Legacy resume (C6).** A valid plan with no snapshot and no source resumes from its own recorded evidence (`evidence_snapshot: missing (legacy)`). Nothing is persisted from it.

**Build strings (C7).** `found_in_build` takes tracker build strings (`1.8.14 (24413)` → `1.8.14-24413`, the original kept). A string it can't record is the warning `BUILD_VERSION_FORMAT`, never insufficient evidence.

**Discoveries (FR-B).** `docs/bugs/<bug_key>/discoveries.json` (or `docs/reviews/<feature>/discoveries.json`) is written only by `scripts/discoveries.ts`, outside the plan.
- The classification is derived from central-branch evidence that the helper verifies: `pre_existing`, `regression` or `unclassified`.
- Verification accepts `pre_existing` only with its pre-existing discovery, and it doesn't block. A `blocked` item may cite a discovery.
- pr-readiness requires the record once it exists. The bug QA handoff (Known Limitations) and the PR description list it.

## Consolidated verification (`/verify-fix-cycle bug:<bug_key>`)

Verification is split by what can prove it. **Per task, automatically:** each task runs every deterministic check it can — build, compile, lint, unit and integration tests, its regression test — and an automated failure blocks the task, exactly as before. **Per fix cycle, manually:** a criterion only a person can verify is recorded `deferred_to_cycle_verification` (`docs/task-state-contract.md` § *Bug work*) and nothing manual is asked per task. Once every task of the cycle is complete, `scripts/bug-verification.ts generate` writes one checklist, `docs/bugs/<bug_key>/verification-c<fix_cycle>.md`:

- **What it is built from** — only what was already recorded: the reported reproduction path (always the first item, `V1`), Observed vs Expected, the Verification Strategy, the deferred criteria of the cycle's tasks (identical criteria merged with every task that carries them; distinct ones never dropped), approved scope expansions, the automated results and regression evidence from task state, and VERIFY-4 debt. A reopened cycle (n ≥ 2) adds QA's failed re-test — on the surfaces it failed on — and the cycle's verification delta. No new test is invented.
- **Surfaces** — the plan's affected surfaces, plus any a failed re-test names. Every item is verified on every surface it lists; one surface never stands for another.
- **Results** — `record` merges one result per item and surface: `pass`, `fail`, `blocked` or `not_run`, with notes and evidence. A `fail` names where it goes back to: `implementation` (a task of the cycle) or `replan` (`/analyze-bug`). Outstanding VERIFY-4 developer debt must be accepted explicitly (`--accept-debt`). Results are kept across sessions; a fresh checklist is resumed, never restarted.
- **Status** — `passed` only when every item passed on every surface and any developer debt was accepted; `failed` when any item failed; `incomplete` while any is blocked, not run or pending.
- **Freshness** — the checklist binds the bug, its fix cycle, the plan's approval fingerprint, the raw task state and the code content (everything but the bug's documents and the plugin's stores). Any of them moving makes it `stale` (`CYCLE_CHANGED`, `PLAN_CHANGED`, `PLAN_NOT_APPROVED`, `TASK_STATE_CHANGED`, `CODE_CHANGED`); `generate` then replaces it with a new run. No timestamp decides validity. Its state is embedded in the artifact and the rest rendered from it, so a hand edit makes it `invalid`.
- **Cycles** — each cycle has its own artifact; cycle n's never satisfies cycle n + 1, and earlier ones stay as history. A failed verification never creates a fix cycle: a new QA fix cycle comes only from a verified QA reopen, and a developer fix cycle only from a developer's explicit replan decision ([Developer fix cycles](#developer-fix-cycles-095)) — a `replan` failure is answered by `/analyze-bug`'s `BUG_REPLAN_REQUIRED`, never by a loop back to verification.
- **Gates** — `/review-code --bug` refuses without a fresh, passed verification (`BUG_VERIFICATION_REQUIRED`), and the QA handoff blocks on it (R10). A fix task's reproduction criterion recorded `deferred_to_cycle_verification` is settled by that same verification — this bug's, this cycle's, fresh and passed — for the review's `reproduction-path` check and R4; it stays `met: false` in task state, and a missing, stale, failed, incomplete or mismatched verification never settles it. The handoff's Developer Verification shows the automated evidence, the consolidated result, the surfaces verified, the regression evidence and VERIFY-4 debt — never per-task verification steps. Recording the review leaves the verification fresh: review records live under `docs/bugs/`, outside the code it binds.

The human gates are: approve the Bug Work Plan, approve the fix cycle's implementation (`scripts/edit-approval.ts`), verify the cycle, hand it to QA. Commits stay the developer's own action.

## Review record (`/review-code --bug <bug_key>`)

The existing review runs over the bug fix and is persisted as one record per fix cycle: `docs/bugs/<bug_key>/review-c<fix_cycle>.md`, written by [`scripts/bug-review.ts`](../scripts/bug-review.ts) `record`.
- It is evidence of the latest review of the cycle, replaced by a newer one. It is not the source of truth for the review, and it approves nothing.
- It is written atomically, never touches task state, and is never committed by the plugin.

**Frontmatter (`---` delimited).**

| Field | Value |
|---|---|
| `review_schema` | `1` |
| `work_type` | `bug` |
| `bug_key`, `fix_cycle` | the bug and the cycle reviewed |
| `reviewed_head` | HEAD when reviewed (informational) |
| `reviewed_tree_fingerprint` | the reviewed code: sha256 over every file's git blob id, HEAD overlaid with the working tree, excluding `docs/bugs/` and the task-state store |
| `bug_work_plan_fingerprint` | the plan's approval fingerprint |
| `task_state_fingerprint` | sha256 of the canonical bug task-state file |
| `findings_fingerprint` | see below |
| `blocking_count`, `major_count`, `minor_count`, `nit_count` | the review template's four severities |
| `reviewed_by`, `generated_at` | supplied by the caller; part of no fingerprint |

**Body sections.** Review Summary, Blocking Findings, Major Findings, Other Findings (Minor, Nit), Bug-specific Checks, Verification Evidence (from task state), Scope Deviations (the `BUG-CHECK-SCOPE` findings). Every finding uses the review template's form: `` `[platform] file:line` — [standard ID] description — remediation ``.

**`findings_fingerprint`.** sha256 over the canonical JSON of two things:
- the findings, normalized (whitespace collapsed) and put in canonical order: severity, then path, line, rule, platform, text. Ordering is therefore not significant, and duplicates count, since the findings are a multiset.
- the four checks, by id.

Nothing about who reviewed or when enters it.

**Freshness.** `bug-review.ts verify` reports `fresh` only when all of these hold:
- the record's cycle is the plan's;
- the plan is still approved, with the same approval fingerprint;
- the task state is unchanged;
- the reviewed code is unchanged.

Otherwise it reports `stale`, with reason codes `REVIEW_CYCLE_MISMATCH`, `REVIEW_PLAN_NOT_APPROVED`, `REVIEW_PLAN_CHANGED`, `REVIEW_TASK_STATE_CHANGED` and `REVIEW_CODE_CHANGED`. A record whose findings, checks or counts no longer match its `findings_fingerprint` is `invalid`. With no record for the plan's current cycle it is `missing`, so a cycle-1 review never stands for cycle 2.

The code is bound by its content, not by HEAD alone:
- an uncommitted edit makes the record stale;
- committing exactly the reviewed content keeps it fresh, reported as `head_moved`.

## QA handoff (`/create-dev-qa-notes bug:<bug_key>`)

A bug fix is handed to QA as `docs/qa/bug-<bug_key>-qa-handoff.md`, from `templates/qa-bug-handoff-template.md`. It is generated, checked and approved only by [`scripts/qa-handoff-gate.ts`](../scripts/qa-handoff-gate.ts). Feature handoffs are unchanged. A file at that path that is not this bug's handoff (`work_type: bug`, this `bug_key`) is never overwritten.

**Frontmatter (`---` delimited).** `work_type: bug`, `bug_key`, `qa_bug_id`, `external_ref`, `fix_cycle`, `platform`, `device_type`, `surfaces`, `bug_work_plan_link`, `review_link`, `handoff_input_fingerprint`, `status` (`draft` | `ready-for-qa`), `generated_by`, `date`, `acknowledged_majors`, `approved_by`, `approved_fingerprint`. There are no feature fields.

**Sections, in order.**
1. Bug Summary
2. Fix Claim: QA id, external ref, fix cycle, surfaces, the reviewed code identity, and the exact `/register-build <build-id> --fixes bug:<qa_bug_id> --surfaces …` for QA. Without a QA id, an explicit "QA must create or bind a QA bug first". Dev never registers a build. 0.9.5 (DEV-28): both steps are QA's, run with the QA team's own plugin; the handoff and R9 say so, `check` adds `qa_next_action_owner: "qa"`, and `qa_next_action` is unchanged. Developers do not need the QA Plugin.
3. Reproduction Scenario: the plan's Reproduction Evidence and Observed vs Expected, verbatim.
4. Build / Install / Testing Instructions: from the platform lane.
5. Developer Verification: from task state only. Includes the review result and each Major finding by id.
6. Regression Scope: the plan's Blast Radius, advisory. No Project Knowledge is queried.
7. Known Limitations: non-goals, and developer-owned VERIFY-4 debt.
8. Pending Verification (owed to QA): QA-owned debt only, in the five-column contract.

**Readiness.**

| Check | Rule | Fails as |
|---|---|---|
| R1 | The plan is valid, approved for its current fix cycle. | block |
| R2 | The bug evidence is current under `/implement-task`'s bug gate. A reopened bug, a QA denial or drift routes to `/analyze-bug`. A partial QA context with current evidence passes, with a warning. | block |
| R3 | Every current-cycle task is complete with deterministic proof. | block |
| R4 | Every task has a developer-testing decision and no failing run. The fix task shows the reproduction path met — or deferred to cycle verification and covered by this bug's fresh, passed verification for the current fix cycle (the same result R10 reads) — with a regression test (failed before, passes after) or VERIFY-4 developer debt. | block |
| R5 | `review-c<fix_cycle>.md` verifies `fresh`. | block |
| R6 | The review has no blocking findings. | block |
| R7 | Each Major finding is acknowledged explicitly at approval, by its id (`M-<12 hex>` of the normalized finding). | approval refused without every acknowledgement |
| R8 | The handoff was generated from the current inputs (`handoff_input_fingerprint`). | regenerate as draft |
| R9 | QA bug identity. A missing QA id is not a blocker, but the QA next step says it must be created or bound first. | info |

**Handoff-input fingerprint.** sha256 over the canonical JSON of:
- the bug key and fix cycle;
- the plan's approval fingerprint;
- the canonical task state;
- the review record's `findings_fingerprint`, `reviewed_tree_fingerprint` and its own plan and task-state bindings (never its reviewer or time).

**Approval.** It needs an explicit, plain human identity and one acknowledgement per Major finding. It writes only:
- `status: ready-for-qa`;
- `approved_by`;
- `acknowledged_majors`;
- `approved_fingerprint` = sha256(canonical({algorithm `qa-handoff/bug/v1`, sha256 of the body, `handoff_input_fingerprint`, the sorted acknowledgements})).

**`verify`.** The handoff is `ready-for-qa` only while all of these hold; otherwise it is `stale`. A hand-written `ready-for-qa` is never valid.
- the fingerprint matches;
- the inputs are current;
- the acknowledgements cover the current Major findings;
- the frontmatter identity still matches the plan and review.

**Re-entry.**
- A current draft returns to approval.
- A current, valid `ready-for-qa` is reused untouched.
- Changed inputs regenerate a draft.

A bug handoff is written outside the reviewed code, so generating one never makes its review stale.

## Fix cycles across the flow

The same bug, plan and task-state store carry every cycle.

| Stage | How it handles fix cycles |
|---|---|
| `/implement-task bug:<key> C<n>-T<m>` | The gate accepts only the current cycle's tasks. An earlier cycle's task is `BUG_TASK_NOT_CURRENT`; a cycle that does not exist yet is `BUG_TASK_FUTURE_CYCLE`. A QA reopen passes only when the plan's latest cycle answers that very failed build (`QA_REOPEN_RECONCILED`). |
| `status` | Counts the current cycle's tasks; earlier cycles are `history`. |
| Resume | Basis references include `plan#cycle-<n>`. A Cycle 2 edit invalidates only work citing it; Cycle 1's completed rows are untouched. |
| `/review-code --bug` | Always reviews the current cycle and writes `review-c<n>.md`. A cycle-1 record is `missing` for cycle 2. |
| `/create-dev-qa-notes bug:<key>` | Always hands off the current cycle. `fix_cycle`, `review_link` and the input fingerprint move with it, so a previous cycle's `ready-for-qa` is `stale`. A later cycle's handoff carries the failed prior fix, QA's failed re-test and the verification delta. It tells QA to register the **new** build with `--fixes bug:<qa_bug_id>`; QA's lifecycle supersedes the failed claim, and Dev records none of it. |

## Developer fix cycles (0.9.5)

DEV-21. A material change to a plan whose implementation began — the root cause was wrong, the
Fix Design must change, new evidence invalidates it, tasks must be added or removed — is a **new
fix cycle of the same plan**, opened by a developer's explicit decision, before any hand-off to
QA. An implementation-only correction (the approved plan holds; the code is wrong) stays in the
cycle: the task is re-attempted, with a same-cycle correction approval for that task when the
cycle was complete (`edit-approval.ts approve --task <id>`). A revision before any task of the
cycle started is no cycle at all: the plan is revised in place and approved again.

| Case | Route | New cycle |
|---|---|---|
| Revise an unapproved draft | edit, `check`, approve | no |
| Revise an approved plan before any task state | edit → `BUG_PLAN_AWAITING_APPROVAL` → `check` → approve again (the earlier approval never covers the revision) | no |
| Material replan after task state | `BUG_REPLAN_REQUIRED` → `bug-transition.ts replan` → developer cycle n+1 → approve | yes |
| Implementation-only correction | re-attempt the task (same-cycle correction approval when the cycle was complete) | no |
| Replan after a failed verification | `replan --trigger verification` | yes |
| QA reopen after hand-off | `BUG_CYCLE_NEW` → `append-cycle` (QA cycle) | yes |

A developer cycle carries every cycle label. The five QA labels take fixed developer values —
`**Failed build:** none — developer replan (not handed to QA)`, `**Failed surfaces:** none`, the
failed verification artifact (or `none — <trigger>`) as re-test evidence, `**QA notes:** none`,
`**Previous fix claim:** cycle <n> — not handed to QA` — plus `**Replan decided by:** <name> —
<trigger>: <reason> (decision <token>)`. The validator classifies each cycle as `qa` or `developer`
(`CYCLE_LABEL` when the two are mixed). Its fixed `Failed build` never equals a build id, so QA
reopen matching — `start`'s `answered` and the implementation gate's `QA_REOPEN_RECONCILED` — only
ever compares QA cycles. A developer replan is refused after the cycle was handed to QA
(`REPLAN_AFTER_HANDOFF`): QA's re-test decides then. The QA handoff of a cycle that followed a
developer cycle says the previous cycle was replaced before QA, and never claims a failed QA build
for it. The QA Plugin reads no `fix_cycle`, so developer cycles change nothing for it.

## Approved-history integrity (0.9.5)

Appending a cycle freezes the plan's current content as history (`HISTORY_CHANGED` keeps it
frozen). Since 0.9.5 that content must **be** the approved content — on the developer path and on
the existing QA-reopen path alike:

| Situation | Result |
|---|---|
| Evidence drift, approved content unchanged | proceeds; the changed evidence is refreshed and the old evidence quoted, as before |
| Approved plan edited materially | `APPROVED_CONTENT_CHANGED` — nothing is appended |
| Approval metadata corrupt | `BUG_PLAN_INVALID` — repaired by hand |
| Recoverable approved content | `restore-approved`: the current bytes are preserved first under `docs/bugs/<bug_key>/unapproved/<sha12>.md`, then the approved content is restored (compare-before-write) |
| Unrecoverable approved content | `accept-unverified-history` records the limitation; the next cycle states `**History integrity:** unverified …`; nothing is reconstructed, and no later approval makes the edited history approved |
| Explicitly authorised new content | always in the new cycle (or an in-place revision before any task state) |

**Approved-content snapshots.** `work-approval.ts approve` writes the exact approved bytes to
`docs/bugs/<bug_key>/approvals/<approval fingerprint hex>.md` before it replaces the plan
(content-addressed: identical content is written once; an interrupted approval leaves an unused
snapshot that nothing trusts). A snapshot is used only when it is a regular file at exactly that
path inside the repository and its recomputed approval fingerprint equals the recorded approval.
Where no snapshot exists (approvals before 0.9.5), the approved content is searched in git
(`git log --all` / `git show`, verified the same way). A stored fingerprint alone is never treated
as content.

**At approval, from fix cycle 2 on**, `approve` compares cycle 1's tasks and every earlier
`### Cycle k` with the approved content of the approval it replaces (`HISTORY_CHANGED`), or — when
that content cannot be recovered — with the sections recorded by an explicit `history-unverified`
decision (`HISTORY_UNVERIFIABLE` without one).

## Lifecycle record (0.9.5)

DEV-22. `docs/bugs/<bug_key>/bug-disposition.json` is an append-only chain of human-authorised
lifecycle events, written only by `scripts/bug-transition.ts` under the bug's lock:

```
{ schema: 1, bug_key, events: [ { seq, type, prev, state, params, token, by, reason, fp } ] }
```

`fp` is the sha256 of the canonical event without `fp`; `prev` chains it to the previous event;
`token` is the transition token the decision was given for. Event types: `closed` (`kind`:
`cancelled` · `abandoned` · `superseded`), `reactivated`, `transferred`, `residual-released`,
`history-unverified`, `approved-restored`. A broken chain, a foreign key, an unknown event or an
illegal order (closing a closed bug, reactivating a superseded one, …) is `invalid` and every gate
fails closed. **No record means active** — every bug before 0.9.5 behaves exactly as before. The
chain detects corruption and inconsistent history; it does not prove that a human, rather than a
tool, made a decision.

**A record that disappears.** The first event also writes `lifecycle_record: <first event fp>` into
the plan's frontmatter (not an approval-bound field: the approval fingerprint never moves). The
record is `missing` — fail closed, never active — when it is absent but its existence is
established by that marker, by HEAD's tree or by the index. A record that is present but is not
the one the marker names is `invalid`. **Not detectable:** a record never committed, lost together
with a plan whose marker was never committed or was removed with it (for example on another
machine). Lifecycle is per branch: on a branch where the bug was never closed it is active there.

**Reactivation** of a cancelled or abandoned bug needs no new ticket. If the closed event recorded
an approval, every gate requires a fix cycle greater than the cycle it was reactivated at, approved
afresh: the earlier approval and task records stay history and never count as current completion.
A never-approved draft continues as a draft (no cycle). A superseded bug stays closed
(`SUPERSEDED_TERMINAL`); its work continues in the superseding bug. A QA reopen of a closed bug is
reported, never an automatic reactivation; QA-originated semantics and QA reopen matching are
unchanged.

## Lifecycle transitions (0.9.5)

`scripts/bug-transition.ts preview <transition> bug:<key> --root <dir> [params]` is read-only and
returns the material state, the consequences and a `token` — sha256 over all of it. `apply …
--expect <token> --by <name> --reason <text>` recomputes the token under the lock of every bug
involved; any difference is `STATE_CHANGED` and nothing is written (a new preview and a new decision
are needed — never an automatic retry). Applying a decision whose commit point is already on disk
completes its follow-ups and reports `ALREADY_APPLIED`.

| Transition | Token inputs beyond the common ones¹ | Commit point · follow-ups |
|---|---|---|
| `replan` | `start`'s outcome, triggers, drift, intake evidence; trigger; the failed verification's artifact | the plan write (`### Cycle n+1`) · the evidence snapshot (re-run reconciles it) |
| `close` / `supersede` | derived kind; claim set; target key, plan and record head | the record event · revoke the cycle approval, set the plan marker |
| `reactivate` | close event; whether a new cycle is required; cycle | the record event |
| `transfer` | receiver plan, record head and task state; incorporation; file blobs (base, HEAD, index); merge base | the source record event (the receiver is never written) |
| `attest` | active bug's approval, cycle and scope; path; merge base; blobs; the diff | the source record event |
| `restore-approved` | recorded approval; source (snapshot or commit); recovered bytes | preserved copy → record event → plan restored |
| `accept-unverified-history` | recorded approval; body fingerprint | the record event |

¹ Common to every token: the transition, the bug key, the record's status and head, the plan's
bytes, validity, cycle and approval, and the bytes of the task-state store, the cycle approval,
the current cycle's verification and review records, the QA handoff and the evidence snapshot.

When files disagree after an interruption, the authoritative state is: the record over the cycle
approval (a closed bug is refused by `edit-approval.ts check` even if the revoke never ran); the
plan over the evidence snapshot (a pending refresh shows as drift and fails closed); the plan's
approval fields over snapshots; task state over verification and review records (which go stale).

**Rollback of the record.** A record that is present must extend its copies in HEAD and in the
index: an earlier valid prefix put back in place of a longer committed or staged chain is `invalid`
(this is what would otherwise silently reactivate closed work). A chain never committed or staged
can be rolled back undetected. The self-hashed chain proves neither human provenance nor the
absence of every rollback. **Recovery routes:** `invalid` / `missing` — restore the record from git
(`git checkout HEAD -- <record>`, or the commit `git log --all -- <record>` names). A marker with no
record anywhere (the plugin itself writes the record before the marker, so this is not its own
interrupted state) is repaired by a human only: confirm no copy exists in any branch, then remove
the `lifecycle_record` line by hand — the plugin never does it.

**Transfer** is never a shortcut around approval: the receiving bug's approved current cycle must
state `**Incorporated from bug:<key>:** <behaviour> — files: … — tasks: …` (the validator checks
that each named task lists each file), and the transfer is valid only while that approval and cycle
are unchanged, those tasks are complete with deterministic proof, and the receiver's verification
is fresh and passed — including the `incorporated` checklist item the verification generates for
each `Incorporated from` line of the current cycle — and its review fresh. A valid transfer is
classified before the "recorded content" rule, since transferred work usually *is* the closed
bug's recorded content. Incorporating work into a plan already in implementation
is a material change, so it goes through a developer cycle. Transfer into feature work is not
supported.

## Closed work at the commit and pull-request boundaries (0.9.5)

`scripts/bug-claims.ts`. A closed bug's **claim set** is every file its task records changed,
checkpointed, expected or planned, and its cycle approval's scope and expansions; a store or record
that cannot be read, a task with no file record, or a claimed directory makes it `unknown` — every
changed code file is then claimed. Each claimed file is classified against the merge base at a
boundary — `index` (a commit), `head` (a pull request), `worktree`:

| Class | Rule | Effect |
|---|---|---|
| `REMOVED` | identical to the merge base | clean |
| `KNOWN_REMAINING` | byte-for-byte a version the closed bug recorded (a checkpoint hash), or outside every active bug's approved cycle scope | blocks; never attestable |
| `TRANSFERRED` | a valid transfer covers it | clean |
| `RELEASED` | a valid attestation covers exactly this content | clean |
| `AMBIGUOUS` | differs, matches no recorded version, inside an active bug's approved scope | blocks until reverted, transferred or attested |
| `UNINSPECTABLE` | git cannot read it | blocks; never attestable |

`pr-readiness.ts check --boundary staged` reports `CLOSED_WORK_STAGED` (and `ready_for_commit`) and
`CLOSED_WORK_RECORD_NOT_COMMITTED` when a closed bug's current record is not staged with its plan;
the default (committed / pull request) reports `CLOSED_WORK_IN_PR`, `CLOSED_WORK_OWNERSHIP_UNKNOWN`
and `CLOSED_WORK_RECORD_NOT_COMMITTED` as blockers, `CLOSED_WORK_UNCOMMITTED` and
`CLOSED_WORK_HISTORY` as warnings. A closed bug is never a work candidate. Nothing is staged,
unstaged, reverted or deleted.

**The attestation** (`attest`) is a human decision about an ambiguous residual diff — never
mechanical proof of line-level ownership. It needs the exact diff shown, an active bug whose
approved scope covers the file, a name and a reason; it binds the close event, the active bug's
approval, cycle and scope, the merge base and both blobs, and lapses when any of them changes. It
never overrides a mechanically established blocker, and never replaces the active bug's approval,
verification, review or Pre-PR.

## Consistency lock (0.9.5)

Every helper that changes a bug's lifecycle state runs under that bug's lock,
`<git common dir>/ono-locks/bug-<key>.lock` (`scripts/lifecycle-lock.ts`): shared by worktrees,
never in the working tree, never committed. When the git common directory cannot be established
(not a git repository, git unavailable, a broken `.git`), every lifecycle write is refused
(`LOCK_UNAVAILABLE`) — no weaker lock namespace is ever substituted; the Bug Flow needs a git
repository (verification, review and readiness already did). Participants: `bug-transition.ts apply`; `work-approval.ts approve`;
`analyze-bug.ts scaffold`, `reroute`, `append-cycle`, `persist-evidence`; `edit-approval.ts approve`,
`expand`, `revoke`; every `task-state.ts` write, checkpoint and abandon for bug work;
`bug-verification.ts generate` / `record`; `bug-review.ts record`; `qa-handoff-gate.ts generate` /
`approve`. Read-only helpers and the per-edit hook check never lock. Two-bug operations take both
locks in sorted (ASCII-folded) key order, all before acting; a busy lock is `LOCK_BUSY` after a
bounded wait, so nothing deadlocks.

The lock is created atomically with its owner record (`{token, pid, host, platform, pid_ns, op}`,
hard-linked into place; an exclusive create where links are unsupported, in which case an empty
lock is an unknown owner, held). It is released only by its token. **There is no automatic
takeover.** `lifecycle-lock.ts recover bug:<key> --expect <sha256 of the lock bytes>` removes a
lock only under an exclusive recovery guard, when the bytes are the ones inspected and the owner
record names this host, platform and PID namespace with a pid that does not exist — so it never
removes a newly acquired lock. A live pid (including a reused one), another host, platform or PID
namespace, or malformed metadata is reported with the manual procedure: confirm no helper runs for
the bug anywhere that shares the repository's `.git`, then delete the lock file by hand. Writes are
compare-before-write with unique temp names, fsync and a bounded Windows rename retry. **Limits:**
writes outside the helpers (an editor, the Write tool, Bash, git) do not take the lock — a change
between the final re-read and the rename can be lost; directories are not fsynced.

## Same-cycle correction approval (0.9.5)

`edit-approval.ts approve bug:<key> --by <name> --task <id>`. When every task of the current cycle is
complete, the cycle's code-edit approval is consumed; a verification failure routed back to
`implementation` names one task to correct. The correction approval:
- is refused while the cycle is not complete (`CORRECTION_NOT_NEEDED` — the normal approval covers it);
- names one task of the current cycle (`TASK_NOT_CURRENT`) and records `correction_of: {task, run_id}`
  — the completed run it reopens — beside the usual bindings (plan approval fingerprint, cycle,
  branch, derived scope, seal);
- authorises that task only: starting any other task is refused by task-state
  (`CORRECTION_TASK_ONLY`), no edit is allowed while another task is in progress, and it cannot be
  expanded for another task;
- is consumed when the corrected task completes again (a new run id), lapses like any cycle
  approval when the plan, cycle, branch or lifecycle changes, and is refused for closed work;
- changes the task state, so the cycle's verification and review go stale and are redone.
It needs the same explicit, named human answer as the cycle approval (instruction-level).

## Retention (0.9.5 minimum for lifecycle correctness)

The plugin never deletes or prunes the lifecycle record, approved-content snapshots or preserved
unapproved copies. For lifecycle correctness, a bug's lifecycle record and the snapshot of its
current approval are committed with its other documents (`pr-readiness` requires them when they
exist, and a closed bug's record when its plan is committed). Long-term storage, archival, pruning
and Git policy are DEV-32's.

## Validation results

`validateBugWorkPlan(buf)` returns:
- `ok` and `errors[]` (`{code, message}`);
- the typed `frontmatter`;
- `sections` (heading and anchor), `tasks` (id, cycle, row fingerprint, depends-on,
  platform) and `cycles`;
- `body_fingerprint` and `section_fingerprints`.

Error codes:

| Area | Codes |
|---|---|
| Frontmatter | `NO_FRONTMATTER`, `SCHEMA_VERSION`, `WORK_TYPE`, `MISSING_FIELD`, `INVALID_FIELD`, `IDENTITY_MISMATCH` |
| Body layout | `SECTION_MISSING`, `SECTION_DUPLICATE`, `SECTION_ORDER`, `SECTION_UNEXPECTED`, `ANCHOR_COLLISION`, `LABEL_MISSING` |
| Tasks | `TASK_TABLE`, `TASK_ID`, `TASK_DUPLICATE`, `TASK_PLATFORM`, `TASK_DEPENDENCY` |
| Cycles | `CYCLE_SEQUENCE`, `CYCLE_LABEL`, `FIX_CYCLE_MISMATCH` |

The `DEV-<8 hex>` key is checked for form only. Recomputing it needs the bug evidence, which
bug intake owns.
