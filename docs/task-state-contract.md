# Task State Contract

**Schema version: 1**
**Owner:** `ono-mobile-dev-plugin`
**Helper:** [`scripts/task-state.ts`](../scripts/task-state.ts) — evidence computed by [`scripts/task-resume.ts`](../scripts/task-resume.ts)
**Sole lifecycle writer:** `commands/implement-task.md`
**Checkpoint appender (active run only):** `skills/platform-implementation/SKILL.md` — see [Ownership](#ownership-eng-003)

This file declares the deterministic per-task lifecycle store SHARED-004 introduces, so
`/implement-task` can verify machine-side whether a task is already complete, whether its
dependencies are complete, and whether it is blocked — instead of asking a human every time.

> **When this file changes, change `scripts/task-state.ts` in the same commit.** The version
> table below is parsed by `task-state.test.ts` and compared against the script's
> `CURRENT_SCHEMA_VERSION`, so the two cannot drift silently — the same discipline
> `docs/planning-doc-contract.md` and `docs/repo-knowledge-contract.md` apply.

## The file

`<TARGET_ROOT>/docs/tasks/{FEATURE-NAME}-task-state.json` — committed to Git, repository-local,
machine-generated.

**Discovery is that path and nothing else.** There is no link field on any planning document: the
Task Breakdown is a human-approved artifact and is never mutated for discovery. One feature, one
file. A second discovery mechanism would be a second source of truth.

## Current versions

| Artifact | Current version |
|---|---|
| task state | 1 |

## Guarantees the helper makes

1. **Deterministic.** Identical inputs produce a byte-identical file. No clock is read and no
   randomness is used — `task-state.test.ts` asserts the source contains no `Date`, `Date.now` or
   `Math.random`, and `task-resume.test.ts` asserts neither helper reads a file timestamp.
   "When did this happen, and by whom" is answered by Git, exactly as
   `docs/planning-doc-contract.md` § *Clock-free by construction* decided for migrations. Git is
   read — never written — only to capture and verify tree state (ENG-003); every other input the
   caller supplies.
2. **Always exits 0 and always prints one JSON object.** Callers branch on `status`, never on the
   exit code — the same posture as `scripts/read-repo-knowledge.ts`.
3. **Atomic.** Writes go to a sibling temp file, are fsync'd, then renamed. A crash leaves either
   the old file or the new one, never a truncated one. There is no `.bak`: Git is the undo.
4. **One parser.** No command, skill or agent reads or writes this file directly. `task-resume.ts`
   computes evidence and never touches the file either.
5. **Never fatal.** An absent, malformed, invalid or too-new file degrades to `unknown` for every
   task, and the caller falls back to asking a human. It never blocks a command.
6. **Dependencies are never stored.** The `depends-on` graph lives only in the Task Breakdown. The
   helper reads it from there when a breakdown path is supplied, and never persists it.

## Lifecycle states

Four written states. Absence of a record is the fifth, implicit state: **the task was never
started**, and nothing is written for it.

| State | Written when |
|---|---|
| `in-progress` | `/implement-task` is about to hand off to the platform agent — or is resuming that same run (ENG-003) |
| `complete` | `/implement-task` section 10 verification **passed** |
| `blocked` | a blocker or unproven dependency stopped the run |
| `failed` | the run reached the agent but section 10 verification failed |

Two further verdicts are **derived at read time and never stored**:

| Verdict | Meaning |
|---|---|
| `stale` | the recorded `rowFingerprint` no longer matches the task row in the breakdown |
| `unknown` | no file, no record for this task id, or the file could not be trusted |

## Trust levels: `provenance`

Every record carries a `provenance`, and it is the axis that keeps two different kinds of claim
distinguishable:

| Provenance | Meaning | Written by |
|---|---|---|
| `plugin-verified` | the record was produced by `/implement-task` through this helper | the helper — **the only value it ever writes** |
| `human-attested` | a human asserted the state by editing the file | never written by the helper; recognised on read |

**A human attestation is not deterministic proof.** The reader exposes:

```
deterministicProof = state === "complete" && provenance === "plugin-verified" && stale === false
```

Only `deterministicProof: true` satisfies `/implement-task` section 6's deterministic branch. A
`human-attested` completion is surfaced as an attestation that still requires the human
confirmation section 6 has always asked for. The two never silently collapse into one another.

## Attempt counter

`attempt` is a per-task integer stored in the file, and `runId` is derived from it as
`{taskId}-attempt-{attempt}`. It increments on every `in-progress` write that starts a run
(mode `start` or `restart`) and is carried unchanged onto that run's terminal write, so repeated
runs of the same task are distinguishable (`T2-attempt-1`, `T2-attempt-2`) without a timestamp or
a random component. A `resume` is the same run and never increments it.

## Schema

```jsonc
{
  "taskStateSchemaVersion": 1,
  "feature": "biometric-login",
  "producedBy": { "plugin": "ono-mobile-dev-plugin", "version": "0.9.10" },
  "tasks": {
    "T1": {
      "state": "complete",
      "provenance": "plugin-verified",
      "attempt": 1,
      "runId": "T1-attempt-1",
      "rowFingerprint": "sha256:9c1d...",
      "platform": "react-native",
      "head": "a1b2c3d",
      "filesChanged": ["src/features/auth/useBiometrics.ts"],
      "standardIds": ["RN-TS-1", "API-ERR-1"],
      "validation": [{ "command": "tsc --noEmit", "result": "pass" }],
      "acceptanceCriteria": [{ "criterion": "Face ID unlocks the app", "met": true }],
      "deviations": [],
      "blockers": []
    }
  }
}
```

| Field | Meaning |
|---|---|
| `taskStateSchemaVersion` | contract version. A reader supporting max N treats `> N` as untrusted |
| `feature` | the feature slug. A mismatch against the caller's feature is refused, never applied |
| `producedBy` | which plugin and version wrote the file |
| `tasks.<taskId>` | one record per task id, keyed exactly as the Task Breakdown's `id` column |
| `rowFingerprint` | `sha256:` plus the hex digest of the normalized task row (see below) |
| `head` | the Git HEAD the caller supplied, or `null`. The commit the working tree was **based on**, not necessarily the commit containing the work |
| `filesChanged`, `standardIds`, `validation`, `acceptanceCriteria`, `deviations`, `blockers` | the section 10 completion report, made durable. This is what `/create-dev-qa-notes` reads instead of relying on a session transcript |

## Row fingerprint normalization

Exactly this, so two writers cannot disagree:

1. Take the raw Markdown table line for the task.
2. Trim leading and trailing whitespace.
3. Remove one leading `|` and one trailing `|` if present.
4. Split on `|`.
5. Trim each cell, then collapse every internal whitespace run to a single space.
6. Join the cells with a single space.
7. SHA-256 the UTF-8 bytes; prefix the hex digest with `sha256:`.

Header rows and the `|---|` separator are not tasks and are skipped. A row whose first cell does
not match `^[A-Za-z]+[0-9]+$` is not a task row.

## Reader output

| Field | Meaning |
|---|---|
| `available` | `false` for every non-`ok` status |
| `status` | `ok` / `absent` / `unparseable` / `invalid` / `schema-too-new` / `feature-mismatch` |
| `path` | the resolved state-file path |
| `schema` | the file's `taskStateSchemaVersion`, or `null` |
| `tasks.<id>` | `state`, `provenance`, `attempt`, `runId`, `stale`, `deterministicProof`, `dependsOn`, `head`, `platform`, `blockers`, `filesChanged`, `standardIds`, `accessibilityStatus`, `accessibility`, `verificationDebt`, `qaVerificationDebt`, `developerVerificationDebt`, `developerTestingStatus`, `developerTesting`, `execution` |
| `summary` | one line for the developer |
| `detail` | parser error text, on `unparseable` |

`execution` is `null` for a record written before ENG-003 — never an empty run.

`stale` is `null` when no breakdown was supplied — staleness cannot be judged without the current
row. `dependsOn` is `null` for the same reason, and is read from the breakdown, never from the
store.

## Writer preconditions

The helper refuses a write rather than recording something untrue:

Every refusal is a `WriteResult` with `status: "refused"` and one of these `reason` values; a
failed atomic write is `status: "unreadable"` with `write-failed`. `task-resume.test.ts` asserts
this table, the `WriteResult.reason` union and the reasons the code emits are the same set.

| Refusal | Condition |
|---|---|
| `complete-without-verification` | `--state complete` without `acceptanceCriteria` (all `met: true`) and at least one `validation` entry, or with a failing Tier 1/2 check or developer test. **A terminal `complete` may only be written after section 10 verification succeeds.** The summary names every condition that failed (e.g. `accessibility.checks is empty`) before restating the rule |
| `complete-without-developer-testing` | `--state complete` without the `developerTesting` decision |
| `complete-with-stale-validation` | `--state complete` citing a validation the run recorded whose covered files or planning basis moved after it ran, or whose recorded result differs from the one reported (ENG-003) |
| `invalid-accessibility` | a malformed `accessibility` block or `verificationDebt` entry, in any state |
| `invalid-developer-testing` | a malformed `developerTesting` block, in any state |
| `invalid-checkpoint` | a `checkpoint` of an unknown kind (a lifecycle state is never a kind), with a malformed payload, a path outside the root, or a basis reference that does not resolve |
| `active-run-exists` | a plain `in-progress` (mode `start`) over an active run that has an execution block — resume or restart must be chosen |
| `resume-inconsistent` | `--mode resume` when there is no checkpointed run, or the resume verdict is not `resume` |
| `no-active-run` | a `checkpoint` or `abandon` for a task that is not `in-progress` |
| `run-mismatch` | a `checkpoint` or `abandon` naming a runId other than the active one |
| `feature-mismatch` | the existing file's `feature` differs from the caller's |
| `schema-too-new` | the existing file's version exceeds the supported maximum |
| `invalid-state` | `--state` is not one of the four |
| `unparseable` | the existing file, or `--payload`, is not valid JSON |
| `write-failed` | the atomic write failed; the previous file is unchanged (`status: "unreadable"`) |

The helper never writes `provenance: human-attested`.

## Accessibility and verification debt (SHARED-014)

Two additive record fields. Both are **optional**: a record written before SHARED-014
carries neither, and the reader reports that state distinctly rather than guessing.

`accessibility` — the recorded accessibility decision for the task:

| Field | Meaning |
| --- | --- |
| `applicable` | Whether the mobile accessibility flow applied to this task. |
| `reason` | Required when `applicable` is `false`; why it did not apply (e.g. a build script that touches no surface assistive technology perceives). `device_type: tv` is never by itself a reason — TV applies the shared rules through their TV clauses. |
| `deviceType` | The confirmed device type the decision was made under. |
| `standardIds` | The accessibility rules cited — shared `A11Y-*` plus the lane's platform IDs. |
| `checks` | Tier 1 and Tier 2 checks only, each `{ ruleId, tier, result, evidence? }`. |

`verificationDebt` — an array of obligations the plugin could not discharge, each
`{ domain, ruleId, requiredVerification, whyNotAutomatable, owner, status }`. The field is
**domain-tagged and generic**: SHARED-014 populates only `domain: "accessibility"`, and
performance or device-capability domains can use the same field without a migration.

**Three readings that are never collapsed.** The reader reports `accessibilityStatus`:

- `notRecorded` — the block is absent. Nothing is known. This is **not** "not applicable"
  and **not** a pass; a legacy record must never look like one that cleared accessibility.
- `applicable` — the flow applied; `standardIds` and `checks` carry the evidence.
- `notApplicable` — a positive recorded decision, with a reason.

**Writer preconditions.** The writer refuses, in any state, a `verificationDebt` entry
missing a required field or carrying a `status` other than `pending`; an `applicable: false`
block with no reason or that cites rules anyway; a check outside Tier 1/2; and any Tier 1/2
check against a manual-only rule (`A11Y-SR-1`) per `VERIFY-2`. For `complete` specifically,
an applicable block must cite at least one rule, record at least one check, and contain no
failing check — or, in place of checks (0.9.5, DEV-29), carry
`noMechanicalCheck: { reason }`: `checks` empty, a specific reason (what was inspected and why
none of it applies; a placeholder or a reason under 20 characters is refused), a pending
accessibility `verificationDebt` entry with `owner: "qa"` for **every** cited standard ID, and
no failed validation in the same report. The declaration with any check, on a non-applicable
block, or with incomplete coverage is refused. The helper cannot prove the absence of tooling;
the declaration makes the implementer's statement explicit and hands every cited rule to QA.
`MANUAL_ONLY_RULE_IDS` (no Tier 1/2 check may be recorded against them) is `A11Y-SR-1` and
`REACT-TV-UI-7` — listed for what their standards say, never for a repository's missing tooling. **Outstanding verification debt never blocks `complete`** — the plugin proved
nothing either way, and blocking would tie completion to device availability.

The plugin only ever writes `status: "pending"`, and the record has no field in which a
plugin-recorded discharge could be expressed. Evidence produced by a human stays
human-attested; it never becomes `plugin-verified`.

## Developer testing (Stage 3)

One additive record field, `developerTesting` — the mandatory developer-testing decision
(`skills/platform-implementation/SKILL.md` §7a). Developer testing means tests in the code
repository (unit, component, repository integration), never QA automation.

| Field | Meaning |
| --- | --- |
| `framework` | The in-repo developer test framework detected, or `null` when there is none. |
| `required` | Whether developer tests were required for this change. |
| `testsChanged` | Test files added or updated. |
| `justification` | Required when `required` is `false`, or when a framework exists and `testsChanged` is empty. |
| `runs` | Developer tests that actually ran, each `{ command, result }` with `result` `pass` or `fail`. |
| `notRunReason` | Required when tests are required and `runs` is empty. |

**Writer preconditions.** `complete` without the block is refused as
`complete-without-developer-testing`. In any state, `invalid-developer-testing` refuses a
missing justification; a run result other than `pass`/`fail`; a run whose command and
result do not also appear in `validation` (a result cannot be recorded for a test the
report never ran); required-but-unrun tests without a `notRunReason` and a
`developer-testing` debt entry; and any `developer-testing` debt whose `owner` is not
`developer` (`VERIFY-4`). A failing run blocks `complete`. Developer-testing debt, like all
debt, does not.

**Reader.** `developerTestingStatus` is `notRecorded` (block absent — a legacy record; never
read as "not required"), `required` or `notRequired`. Debt is split by owner:
`qaVerificationDebt` (`owner: "qa"`) is what a QA handoff lists as owed to QA;
`developerVerificationDebt` (`owner: "developer"`) is never presented as owed to QA.
`verificationDebt` still carries every entry, unchanged.


## Execution record and deterministic resume (ENG-003)

An `in-progress` record carries an additive, optional `execution` block: the evidence that
lets an interrupted run be resumed as **the same run** — same `runId`, same `attempt` —
rather than re-derived. Like SHARED-014 and Stage 3, it is additive within schema 1: a
record written before it has no block, and the reader returns `execution: null`.

Every hash in the block is computed by the helper from bytes on disk — never supplied by
the caller, never derived from a timestamp. A file's modification time can move without its
content moving; the content is what the work was built against.

| Field | Meaning |
|---|---|
| `runId` | binds the block to one run |
| `baseline` | `{ gitAvailable, head, branch, dirty }` at run start. `dirty` lists every modified or untracked file that already existed, with its content hash — the developer's work, never the task's |
| `context` | the confirmed `platform` and `deviceType`, the §5b `accessibility` decision and any design-reference `designAttestation` — re-read on resume, never recomputed |
| `upstream` | the fingerprints the run was built against: `requirements`, `design`, `analysis`, `dd`, `breakdown`, `row` |
| `expectedFiles` | the row's "files touched" at run start |
| `plan` | `{ expectedFiles, steps: [{ id, description, files, basis }] }` — the §4 plan |
| `checkpoints` | completed steps: `{ seq, stepId, stepFingerprint, files: [{path, hash}], basis }` |
| `validations` | commands that actually ran: `{ seq, kind, command, result, exitCode, covers: [{path, hash}], basis, evidence, summary? }` — `evidence` is `null` or `{ path, hash }` with a non-null hash (0.9.5; see § *Validation evidence*) |
| `probes` | toolchain probes: `{ seq, name, command, output, outputFingerprint }` |
| `developerTesting` | the §7a decision `{ seq, developerTesting, verificationDebt }`, recorded before the terminal write |
| `review` | self-review progress `{ seq, completed, findings, covers }` |
| `seq` | a per-run monotonic counter — ordering without a clock |
| `resumes` | how many times the run was resumed |
| `restartedFrom` | the runId an explicit restart replaced, or `null` |
| `outcome` | `null` while active; the terminal state, or `abandoned`, afterwards. The block is kept on the terminal record as audit evidence |

### Basis references

A step or validation records the planning inputs it was built on as **basis references**,
each with its hash at the time. A reference that does not resolve when written is refused.

| Reference | Hash of |
|---|---|
| `row`, `row:<column>` | the task row, or one of its cells (`row:acceptance criteria`, `row:files touched`, …) |
| `dd`, `dd#<anchor>` | the DD body, or one section — a heading and everything under it until the next heading at the same or a higher level |
| `analysis`, `analysis#<anchor>` | the feature analysis body, or one section |
| `breakdown` | the Task Breakdown body |
| `requirements`, `design` | the source specification, and the design-reference fingerprint |
| `probe:<name>` | the latest recorded output of that probe |

Anchors are GitHub-style heading slugs (`### 19.2 Screen` → `dd#192-screen`). Section
granularity is what makes reconciliation selective: an edit to §19.2 moves `dd#192-screen`
and its parent `dd#19-…`, never its sibling `dd#191-…`.

### Checkpoints

`checkpoint --run <runId> --kind <kind>` appends to the active run. It **never changes
`state`**, is refused for any run that is not the active `in-progress` one, and a lifecycle
state is not a kind.

| Kind | Records |
|---|---|
| `context` | `deviceType`, the `accessibility` applicability decision, `designAttestation` |
| `plan` | the plan's `expectedFiles` and ordered `steps`, each with its `files` and `basis`. A re-plan replaces the plan; a step whose definition changed no longer matches its checkpoint |
| `step` | a completed step: the hash of every file it wrote and of every basis reference it cites |
| `validation` | a command that ran, its `pass`/`fail`, the hashes of the files it `covers` (default: every task-owned file) and its `basis` (default: the basis of the steps whose files it covers, plus `row:acceptance criteria`), an optional `evidence` file and an optional informational `summary` (§ *Validation evidence*) |
| `probe` | a toolchain probe's output, fingerprinted |
| `developer-testing` | the developer-testing decision, validated exactly as the terminal write validates it, against the run's recorded validations |
| `review` | self-review items completed and findings, with a snapshot of task-owned files |

Each answers, from hashes alone: what was completed, what file state existed then, what ran
against that state, and — through the resume verdict — what the next unfinished step is.

### The resume verdict

`resume --task <id>` is read-only. It evaluates the recorded run against the repository and
the current documents, in this precedence order:

| Verdict | When | What `/implement-task` does |
|---|---|---|
| `hard-stop` | the repository no longer matches the run and the difference is not the run's own work (below) | stops with every mismatch |
| `restart` | the record has no execution block (legacy), or the platform or `device_type` changed — the one upstream change that genuinely invalidates everything written | starts a new attempt |
| `reconcile-upstream` | a planning stage is stale (see [the upstream chain](#the-upstream-chain-and-the-earliest-stale-stage)) | reruns the earliest stale stage |
| `resume` | consistent | continues the same run from `nextStep` |
| `no-active-run` | the task is not `in-progress` | the ordinary §6 branches |

**Mismatches** — each named with its exact path and hashes:

| `kind` | Condition |
|---|---|
| `branch` | the branch differs from the baseline |
| `head` | HEAD moved to a commit that is not a descendant of the baseline, or whose commits touch anything other than upstream artifacts and this store |
| `git` | the run began in a git repository and git state can no longer be read |
| `preexisting-changed` | a file that was already dirty at run start, and is not task-owned, has changed |
| `outside-scope` | a file neither task-owned, pre-existing nor an upstream artifact has changed |

Upstream artifacts — the Task Breakdown, DD, feature analysis, Dev Plan, source specification
and a local design-reference file — are never scope mismatches: their changes are judged by
the chain verdict. This store is never a mismatch either.

**File classes** (Part E). Task-owned files are those named by the row, the plan, a
checkpoint or the developer-testing decision:

| Class | Meaning |
|---|---|
| `matches-checkpoint` | identical to the last checkpoint that wrote it — completed work, never redone |
| `changed-after-checkpoint` | differs from its last checkpoint: partial work of a later unfinished step that owns it, or — when none does — the checkpointed step is invalidated and resumed from |
| `expected-untouched` | task-owned, never checkpointed, identical to the baseline |
| `partial` | task-owned, never checkpointed, differs from the baseline — work in flight when the run stopped |
| `preexisting-unchanged` | the developer's pre-existing dirty or untracked file, exactly as it was |
| `outside-scope` | an unexplained change — always a `hard-stop` |

**Checkpoint validity** (Part C). A step's checkpoint is valid while its definition matches
the current plan, every basis reference still hashes the same, and its files still match —
or were changed only by a later unfinished step that owns them. `checkpoints.valid` and
`checkpoints.invalidated` (with the exact reason) list each step. `nextStep` is the first plan
step not validly completed; after the last step it is `validation`, `developer-testing`,
`review` and finally `report`. With no plan recorded it is `plan` — existing edits are
preserved, and the current code is authoritative.

**Validation carry-forward** (Part D). A recorded validation is reusable only while every
file it `covers` and every reference in its `basis` still hash the same, and its `evidence`
file (if any) is still the same bytes at the same safe location (§ *Validation evidence*). The latest run of each command is judged; the verdict splits them
into `carried` and `rerun`, each rerun with its exact reason. A developer-testing run stays
valid only while a carried validation backs it. Nothing is re-run blindly, and no old result
is trusted blindly: `complete` citing a validation that no longer holds is refused
(`complete-with-stale-validation`).

### Validation evidence

0.9.5 (DEV-23). One rule, in `scripts/validation-evidence.ts`, judges a validation's `evidence`
when the checkpoint is recorded and every time the validation is credited (resume, `complete`).
Before 0.9.5 the checkpoint checked only the shape of the path and completion checked that the
file existed, so a description such as `"exit 0, 0 errors"` was accepted (`hash: null`) and
refused later as "evidence … is gone".

| Field | Meaning |
|---|---|
| `result`, `exitCode` | the reported outcome of the command. Recorded, never mechanically proven |
| `summary` | optional, informational: a string, one line, at most 500 characters. Never evidence, never part of freshness or `deterministicProof`, never changes a result |
| `evidence` | optional: the path of an existing regular file the command wrote. Content-bound when recorded |
| accessibility `checks[].evidence` | a separate free-text field (§ accessibility), unchanged |

**At the checkpoint**, `evidence` must be a non-empty string that names, inside the repository
lexically and physically, an existing regular file that can be read; the stored path is its
physical repository-relative path with forward slashes, and the stored hash is the sha256 of its
bytes — never null. Refused, with `reason: invalid-checkpoint`, `field: "evidence"`, a `problem`
code and a recovery route, and with nothing written:

| `problem` | The value |
|---|---|
| `EVIDENCE_NOT_STRING` · `EVIDENCE_EMPTY` | is not a string, or is empty or whitespace |
| `EVIDENCE_UNSAFE_PATH` | contains NUL, is a Windows drive-relative (`C:x`), UNC or device path (`\\server\x`, `\\?\x`, `//x`); on Windows also an alternate data stream (`x:y`), a reserved device name (`NUL`, `COM1.log`) or a component ending in a dot or a space |
| `EVIDENCE_OUTSIDE_REPOSITORY` | resolves outside the repository, lexically or physically (a session scratch directory) |
| `EVIDENCE_LINKED` | passes through a symbolic link or junction anywhere on the way, inside the repository or out |
| `EVIDENCE_MISSING` | names no existing file — including free text |
| `EVIDENCE_NOT_A_FILE` | is a directory, pipe, socket or device |
| `EVIDENCE_UNREADABLE` | cannot be read |
| `EVIDENCE_OUT_OF_SCOPE_CHANGE` | in a run whose baseline was captured in git: a file git reports as changed (untracked and not ignored, or tracked and modified) that the task does not own, that is not an upstream artifact or the store, and that was not already dirty and byte-identical when the run began — exactly what the resume verdict would report as `outside-scope` or `preexisting-changed`. Ignored reports and unchanged tracked files are accepted |
| `EVIDENCE_GIT_UNINSPECTABLE` | in a git run, `git status` failed: the file is never assumed ignored |

A run that began outside git keeps its earlier behaviour: no git rule applies (resume cannot
enumerate out-of-scope changes there either). An invalid `summary` is refused the same way with
`field: "summary"`. The recovery is an immediate retry of the same checkpoint — without
`evidence`, with the text in `summary`, or with a log the command already wrote. Nothing attaches
evidence to a checkpoint already recorded.

**When credited**, the recorded evidence is re-inspected with the same rule and must have the same
content hash. Otherwise the validation is not carried and `complete` citing it is refused, with
the exact reason: `evidence <p> changed after it was recorded`, `was deleted or moved after it was
recorded`, `is no longer a regular file`, `can no longer be read`, `no longer resolves safely`
(a link appeared on the way, or it now resolves elsewhere), or `the recorded evidence is
malformed`. A fresh validation checkpoint is the only way forward.

**Legacy records.** A record whose evidence is exactly `{ path, hash: null }` was written before
0.9.5, when a path that named no file was accepted. It never bound any content, so it is credited
as **no evidence**: the validation stands on its covers, basis and result alone — as one recorded
without evidence always has — a file created at that path later is never looked at, and the
verdict carries a warning (`validations.warnings` on resume, `warnings` on the written
`complete`). The record is never rewritten. Anything else that is not a valid
`{ path, sha256:<64 hex> }` — a missing `hash` key, a malformed hash, a string, an empty path — is
malformed and not credited. A legacy record with a real hash is integrity-checked like a new one;
legacy directory evidence (accepted before 0.9.5) is no longer credited and its validation reruns
once. Records carry no per-checkpoint writer version, so a `hash: null` cannot be proven to be
pre-0.9.5; since crediting it as no evidence grants nothing that omitting evidence does not, this
is not an integrity bypass.

**Completed tasks.** `deterministicProof` is unchanged: a valid `complete` stays proof if its log
is deleted later. A resumed, restarted or reopened run follows the carry-forward rule above.

**Limitations.** The checks and the read are separate filesystem operations; a file or link
swapped between them by another process is caught at the next resume or completion, not at that
instant. Evidence retention beyond the run is out of scope (DEV-32).

### The upstream chain and the earliest stale stage

`chain --breakdown <path>` checks each planning stage against the stage above it, using the
fingerprints each stage recorded at generation. It extends SHARED-013's `source_fingerprint`
— it is not a second invalidation framework:

| Stage | Rerun with | Stale when |
|---|---|---|
| `feature-analysis` | `/analyze-feature` | its `source_fingerprint` no longer matches the content of the specification at `source_link`, or its `design_reference_fingerprint` no longer matches the design content — for an external source, as re-read now ([External sources](#external-sources-content-not-urls)) |
| `dd` | `/dev-design-start` | its `source_fingerprint` no longer matches the feature analysis body, or its design-reference fields differ from the analysis's |
| `task-breakdown` | `/dev-feature-start` | its `source_fingerprint` no longer matches the DD body, or its design-reference fields differ from the DD's |

The **earliest stale stage** is the first one that is stale. Every stage below it is
`pending-upstream` — not stale: whether it must be rerun depends on whether regenerating the
stage above actually changes that stage's body. A feature analysis regenerated with a
byte-identical body leaves the DD's fingerprint matching, so the DD and breakdown stay current
and are not rerun. Absent fingerprints (legacy documents, an inline feature request with no
`source_link`) are `unknown`, never a mismatch. Only content is compared: a changed `date:`
or a newer file timestamp invalidates nothing.

A check whose external source was not read in this invocation is **`unverifiable`** — never
`current` (nothing was compared), never `stale` (nothing was shown to change). A stage with
one is `unverifiable` rather than current; the chain lists every such check in
`unverifiable`, and `/implement-task` falls back to the attestation gate for it.

The implementation stage is judged by the resume verdict: once the chain is current again,
checkpoints and validations whose basis references moved are invalidated, and everything
else is kept.

### External sources: content, not URLs

A Figma design, or a specification hosted outside the repository, can change behind an
unchanged link — and the Figma MCP exposes no version, revision or content hash. Hashing the
URL would report such a change as "unchanged", so an external source is fingerprinted by the
**content the workflow actually read**, through one generic mechanism for both:

| Source | Fingerprinted from |
|---|---|
| a repository file or folder (spec, mockups, design document) | its bytes — no evidence needed, exactly as before |
| an external URL (a Figma link, a hosted spec) | the **evidence** of the read: `{ source, parts: [{ name, content }] }`, saved by the reading step outside the repository and passed as `--design-evidence` / `--source-evidence` |
| a named in-repo screen (`existing_ui`), or no reference | the design-reference fields alone |

- **The parts are fixed per kind of source**, so two reads compare like with like: a Figma
  source is exactly `get_metadata` (the node tree) and `get_design_context` (styles, text,
  layout) for the linked node — the reads the design step already performs; any other source
  is exactly `content`, its raw retrieved text. Any other set is refused. Screenshots are not
  evidence: a rendering is not a stable byte stream.
- **The evidence must be of the referenced source.** A Figma source is identified by file key
  and node, so a re-shared link to the same node (`?m=dev`, `?t=…`) is the same source and a
  different node is not; evidence read from another source is refused.
- **One canonicalization, and only content counts.** Line endings, trailing whitespace and the
  query strings of URLs inside the content (per-request asset signatures) are normalized.
  Every other field of the evidence — a retrieval time, a `lastModified` — is ignored, so no
  timestamp can make a source look changed or unchanged.
- **Unread is unverifiable, never unchanged.** Without usable evidence an external source has
  no fingerprint. Its chain checks are `unverifiable`; the basis references `design` and
  `requirements` cannot be cited by a new checkpoint; completed work citing them is listed in
  the verdict's `checkpoints.unverified` and validations built on them in
  `validations.unverified` — neither redone nor treated as verified; `unverified` names the
  inputs to re-read; and `complete` citing such a validation is refused. The attestation gate
  (`context.designAttestation`) remains the fallback, and an attestation is never verification.

### Lifecycle operations

| Operation | Command | Effect |
|---|---|---|
| **start** | `write --state in-progress` (mode `start`, the default) | a new attempt with a fresh execution block. Refused over an active checkpointed run (`active-run-exists`), so an interruption is never silently discarded |
| **`resume`** | `write --state in-progress --mode resume` | the same run: `attempt` and `runId` unchanged, all evidence kept, `resumes + 1`. The helper re-evaluates the verdict itself and refuses unless it is `resume` |
| **`restart`** | `write --state in-progress --mode restart` | a new attempt chosen explicitly over the active one: fresh execution, `restartedFrom` set. The current tree becomes the new baseline |
| **`abandon`** | `abandon --run <runId> --reason <text>` | records the run `failed` with `blockers: ["abandoned: …"]` and `execution.outcome: "abandoned"`, keeping its number. The working tree is never touched; the result lists the task-owned files that differ from the baseline, so reverting any is a separate, confirmed decision |

The terminal writes — `complete`, `failed`, `blocked` — are unchanged. They keep the run's
number, and they keep its execution block as evidence.

### Ownership (ENG-003)

| Who | May write |
|---|---|
| `commands/implement-task.md` | **every lifecycle write** — `in-progress` in any mode, `complete`, `failed`, `blocked`, `abandon`. It is the sole lifecycle writer |
| `skills/platform-implementation/SKILL.md`, executed by `feature-implementer` for the run the command started | **append** `checkpoint`s to that active run, and nothing else |
| any other skill, agent or command | nothing |

The helper enforces what it can structurally — a checkpoint can never carry a state, cannot
target a finished run and cannot target another run. Which component calls it is the rule
above.

## Bug work

Bug Development Flow, Step 5. `/implement-task bug:<bug_key> <task-id>` runs on this store, with the same schema and semantics. There is no separate bug state engine.

| | Feature work | Bug work |
|---|---|---|
| Work id (`--feature`, the file's `feature`) | the feature slug | `bug:<bug_key>`: the explicit prefix and a path-safe key, never inferred from a name. The CLI refuses an unsafe one as `invalid`. |
| Breakdown (`--breakdown`) | the Task Breakdown | the approved Bug Work Plan, `docs/bugs/<bug_key>/bug-work-plan.md` |
| Task rows | every table row of the breakdown | the rows of the plan's `## Tasks` section (cycle 1: `T<n>`) and of each `### Cycle <n>` under `## Fix Cycles` (`C<n>-T<m>`), HTML comments removed, read by the same `parseBreakdown` and fingerprinted by the same `fingerprintRow`. Every cycle's tasks share the one store; only the current cycle's tasks are current work |
| State file | `docs/tasks/<feature>-task-state.json` | `docs/tasks/bugs/<bug_key>.task-state.json` |

**The two state files cannot collide.** Every feature file name ends `-task-state.json`, and every bug file name ends `.task-state.json`, so no feature slug can name a bug's file. Both are store artifacts, never task work.

Unchanged for bug work:
- runs, attempts, `runId`, `start` / `resume` / `restart` / `abandon`;
- checkpoints and the resume verdict;
- dependencies and `deterministicProof`;
- accessibility, `developerTesting` and `verificationDebt`.

**Basis references.** A Bug Work Plan adds:
- `plan`: the plan's body fingerprint;
- `plan#<anchor>`: one per section, such as `plan#root-cause`, `plan#fix-design`, `plan#verification-strategy` and `plan#tasks`;
- `evidence`: the plan's recorded `bug_evidence_fingerprint`.

A run on a plan records `plan` and `evidence` in its `upstream`. A plan change therefore invalidates only checkpoints and validations whose basis cites what moved. A frontmatter change outside the body (author, date, `repo_knowledge_*`) invalidates nothing.

**The chain.** A Bug Work Plan has no feature chain. Before every bug task, `scripts/bug-implementation.ts gate` checks three things:
- the plan's approval;
- its fix cycle;
- the bug evidence, re-read through intake.

The `chain` verdict for a plan names that gate and never reports a stale feature stage.

**Deferred criteria (bug work only).** An acceptance criterion carries an optional `status`: `passed` (the same as `met: true`), `failed` (blocks `complete`), or `deferred_to_cycle_verification`, recorded `{ "criterion", "met": false, "status": "deferred_to_cycle_verification" }`. A deferred criterion is neither met nor failed: the task may complete, and the cycle's consolidated verification (`scripts/bug-verification.ts`, `docs/bug-work-plan-contract.md` § *Consolidated verification*) verifies it once for the whole cycle. A deferred criterion can never also be met. Feature work defers only inside an Execution Block (0.9.10, below); a feature with no Execution Blocks section still needs every criterion `met: true` (`complete-without-verification`), exactly as before. Automated checks are unchanged — validation entries are required and a failing developer test blocks, for bug work as for feature work.

**Bug completion (`invalid-bug-completion`).** On top of every `complete` rule above:
- The plan row's acceptance criteria are recorded verbatim and settled: met, or — for a criterion only a person can verify — deferred to the fix cycle's consolidated verification.
- When the row's first criterion is "The reported reproduction path no longer fails" (the fix task), the record also needs:
  - `developerTesting.required: true`;
  - `developerTesting.regression`, either:
    - `{ "command", "failedBefore": true, "passesAfter": true }`, where the command is one of the passing `developerTesting.runs`; or
    - `{ "notFeasibleReason" }`, plus a `VERIFY-4` developer-testing debt owned by `developer`.

**Execution Blocks (0.9.10).** A feature's Task Breakdown may group tasks into Execution Blocks (`docs/planning-doc-contract.md` § *Execution Blocks*). Each task keeps its own record, attempt and criteria; nothing new is stored.
- **Deferral (`deferral-not-allowed`).** A task of a `normal` or `trivial` block may record a criterion only a person can verify `{ "criterion", "met": false, "status": "deferred_to_block_verification" }`; the block's one consolidated verification (`bug-verification.ts … feature:<feature>/B<n>`) checks it. A task of a `high` block, a task in no block, and `deferred_to_cycle_verification` (bug work's) are refused.
- **Block completion (`invalid-block-completion`).** A block task records its row's acceptance criteria verbatim, each met or (where allowed) deferred — so the block's checklist lists exactly the row's text and no criterion is dropped.
- **Derived status.** A complete task with deferred criteria is *implemented*; it is *verified* once its block's verification is fresh and passed (`feature-flow.ts` reports both). A task with no deferred criterion, or a single task, is verified when complete.
- **Dependencies.** An implemented task satisfies a dependent in its own block only; any other dependent needs it verified (`dependencyVerdict` reason `unverified`, refused `DEPENDENCIES_NOT_PROVEN` with the route `/verify-block`).

## Bug work: direct invocation (0.9.5)

The CLI re-checks bug work itself, so a direct invocation cannot bypass `/implement-task`'s bug gate
(`scripts/bug-task-gate.ts`, loaded at run time — the library functions and feature work are unchanged):

| Write | Precondition |
|---|---|
| `write --state in-progress` (start · restart · resume), `write --state complete` | the full bug gate (`bug-implementation.ts gate`: lifecycle — not closed, record valid and present, a reactivation has its new cycle; plan valid and approved for its current cycle; evidence current; QA's verified state where available; the task is one of the current cycle's) and a valid code-edit approval for the cycle (`edit-approval.ts`) |
| `checkpoint` | the lifecycle only — evidence of work already done is never refused because a plan went stale mid-run; completion decides whether it counts |
| `write --state failed` · `blocked`, `abandon` | none — stopping or recovering work never needs a current approval |

Every bug write runs under the bug's lifecycle lock (`docs/bug-work-plan-contract.md` § *Consistency lock*); a refusal is `status: refused` with the gate's outcome as `reason`.

## Feature work: direct invocation (0.9.6, DEV-16 B3a)

The CLI checks feature work itself, the same way it checks bug work, so a direct invocation can't start, resume or complete a task whose planning isn't approved and current. This is done by `scripts/feature-task-gate.ts`, loaded at run time. The library functions are unchanged, and bug work still goes through `bug-task-gate.ts`.

| Write | Precondition |
|---|---|
| `write --state in-progress` (start, restart, resume) and `write --state complete` | 1. `--breakdown` is the feature's own Task Breakdown: the same file the feature resolves to, kind `task-breakdown`, `feature` exactly the run's slug. Otherwise the refusal is `FEATURE_PLAN_MISMATCH`.<br>2. Planning is approved and current, as `feature-flow.ts status` decides it: the flow is at `implementation`, `dependencies-blocked`, `review-required`, `review-blocking`, `pre-pr-required` or `ready-for-pr`. Otherwise the refusal is `PLANNING_NOT_APPROVED`, and it carries the flow's stage, message and next command.<br>3. The task's question gate passes: `feature-questions.ts` at `task:<id>`, with sign-off strictness. Otherwise the refusal is `QUESTIONS_BLOCKING_TASK`, and it carries the gate's reasons. |
| `checkpoint` | No precondition beyond the helper's own checks. Evidence of work already done is never refused because a plan went stale or a question was raised mid-run; completion decides whether it counts. |
| `write --state failed` or `blocked`, and `abandon` | None. Stopping or recovering work never needs a current approval, and is never refused for a question. |

**How step 2 is decided.** It uses the content-bound approvals (`docs/feature-approval-contract.md`) of the Feature Analysis, the Detailed Design and the Dev Plan / Task Breakdown set, with their transitive upstream. B2's regenerate-first order comes before any re-approval: a breakdown generated from a Design that changed since is regenerated first. The stage's own open questions are included.
- **No `status` field is ever read as approval.**
- **Legacy approvals** (`legacy_unbound`) and partial or invalid ones refuse. The route is the flow's: reconfirm, approve or regenerate.
- **A line-ending-only conversion is not a planning change.** The fingerprints are LF-canonical.

**How step 3 is decided.** An open `implementation` question blocks every task; a `task:<id>` question blocks only that task; an earlier stage's open question blocks too.
- **Accepted risks:** one satisfies the gate only while the question is unchanged and its scope covers the task.
- **Answers:** an answer with impact on a planning document must be in it with its current token (`QUESTION_NOT_INCORPORATED`, `QUESTION_BINDING_STALE`).
- **The questions file:** an unmanaged, unfiled, invalid or missing-but-tracked file refuses.
- **The same check, read-only:** `feature-task-gate.ts check --root <dir> --feature <slug> --task <id> --breakdown <path>` gives the whole verdict (planning and questions) that the next start would get. `feature-questions.ts gate --stage task:<id>` refuses with `STAGE_TASK` and points to it, never giving a partial verdict.

**Locking.** Every feature write (start, restart, resume, complete, checkpoint, failed, blocked, abandon) runs under the feature's lifecycle lock (`docs/feature-approval-contract.md` § *Feature lock*). The precondition is evaluated inside it, immediately before the write.
- A concurrent session gets `LOCK_BUSY` and nothing is written.
- A question recorded at the same moment can't interleave, because the questions helper takes the same lock.

**The resume verdict.** `task-state.ts resume` (read-only) carries `implementation_gate`: `{ allowed, reason, summary }`, the verdict the next authorising write would get. It is informational and never authorises.

**Not claimed.** This gate doesn't stop a direct code edit: the code-edit hook is a separate boundary, and it never reads questions (D-q4). In-process calls to the library functions aren't gated, exactly as for bugs.

## Dependency integrity (0.9.9)

The `depends-on` cell is read completely (`readDependsOn`). Each part is one of:
- a task id;
- a range with one prefix in ascending order (`T39–T50`, written with a hyphen, en dash or em dash, spaced or not, and at most 500 ids), which is expanded;
- a reported problem: an unreadable part, a reversed, mixed-prefix, fix-cycle or overlong range.

A declared dependency is never dropped silently.

| Where | Rule |
|---|---|
| Planning approval (`feature-plan`, the planning set) | `TASK_DEPENDENCY_INVALID` for an unreadable part, an id with no row, a self-dependency or a cycle (`breakdownDependencyProblems`). Nothing is approved |
| `write --state in-progress` (start · restart) and `write --state complete`, feature and bug | `dependencyVerdict`: `walkDependencies` over the closure, plus unreadable parts. Refused as `DEPENDENCIES_NOT_PROVEN` or `DEPENDENCY_DECLARATION_INVALID`, with `dependency_problems`. A resume is judged at completion |
| `feature-flow.ts status` | The next task is the first whose verdict is clean. Otherwise `dependencies-blocked`, with `dependency_problems` and `/dev-feature-start` when a declaration is invalid |
| Bug Work Plan validation | The same reader. An unreadable part is kept, so `TASK_DEPENDENCY` refuses it |

**Attestation.** A dependency a person records by hand as `complete`, `provenance: human-attested` and non-stale satisfies the ordering. It is listed in `attested`, never treated as verification, and the helper never writes it.

**Plans approved before 0.9.9.**
- They are never rewritten, and their approvals and row fingerprints are unchanged.
- A range they hold now expands.
- An unreadable part stops only the task that declares it, or any task whose closure reaches it, with the exact part and the route.

## Feature work: the code-edit hook (0.9.6, DEV-16 B3b)

`hooks/require-approval-before-code.sh` asks `scripts/edit-approval.ts check` about every `Write`, `Edit` or `MultiEdit` of a code file. Its feature branch, `scripts/feature-edit-gate.ts`, runs only when no bug task is in progress; with bug work in progress, bug behaviour is unchanged. It is read-only and never takes a lock. **It never allows a feature edit:** the per-edit human permission (`ask`) stays the normal path.

**`execution.planning.breakdown` (in the run's execution block).**

| | |
|---|---|
| Value | The run's Task Breakdown: its **real** path (every link followed), relative to the repository's real root, `/`-separated. For example `docs/login/login-task-breakdown.md`. |
| Owner | `task-state.ts`, at every authorising **feature** write (start, restart, resume, complete), under the feature lock and after the B3a gate accepted that breakdown. Bug work never carries it. `checkpoint`, `failed`, `blocked` and `abandon` don't change it. |
| Reading | Validated every time, never trusted for being recorded (`feature-execution.ts`). Identity is by real path and file identity, so another letter case or a short name of the **same** file is the same breakdown; any other file is not. |
| Absent | A run started before B3b, or a record with no execution block: legacy. The hook doesn't identify it, and its next authorising write (for example `--mode resume`) records the field. No history is invented. |
| Compatibility | No schema bump. The 0.9.5 `task-state.ts read` and `resume` give identical verdicts with and without the field (`feature-edit-gate.test.ts` F30). |

**Identified run.** Exactly one feature has tasks in progress under the file's roots, and one of its runs began on the current branch (`execution.baseline.branch`) and records the field.

| # | Situation | Hook |
|---|---|---|
| 1 | Planning approved and current | `ask`, with a note saying whether the file is in the task's files touched |
| 2, 4 | Planning not approved and current: missing, stale, partial, invalid, legacy, a consistency assessment still required, or a regeneration pending. Decided by `feature-planning.ts`, the Feature Flow's own decision. | **`deny`** `FEATURE_PLAN_NOT_APPROVED` |
| 9 | The recorded breakdown doesn't exist, was moved, isn't a task breakdown, names another feature, isn't the breakdown the feature resolves to (a copy), or can't be read | **`deny`** `FEATURE_PLAN_MISSING` |
| 11 | The recorded value is malformed: not a string, empty, absolute (POSIX or Windows), `\`-separated, a `.` or `..` segment, `planning` without `breakdown`, or a link that resolves outside the repository | **`deny`** `FEATURE_EXECUTION_INVALID` (never treated as absent) |
| 3, 5, 6, 7, 10, 12 | Not identified: an abandoned run left in progress while still approved; runs only from another branch, or a detached HEAD; several features in progress; legacy runs; an unreadable task-state file | `ask`, with a note |
| 8 | Bug work in progress | Unchanged bug behaviour |
| 13 | The helper can't run (no Node.js, an error before a run is identified) | `ask`. Once a run is identified, any failure to read required data is a **`deny`**, never a routine ask. |
| 15 | A non-code file (planning documents included) or another tool | Not seen by this hook |

**Recovery (every refusal names it).** `/implement-task <feature> <task>` shows the resume verdict and asks for the approval, consistency assessment or regeneration needed. Alternatively, abandon the run (`task-state.ts abandon`), which needs no approval. Planning documents stay editable throughout (row 15), so regeneration and assessments are always possible. Approval metadata is never edited by hand, and recovery never grants permission.

**Boundaries.**

| Concern | Enforced by |
|---|---|
| Direct code edit | This hook: approval only |
| Task lifecycle | The B3a CLI gate: approval, questions and breakdown identity |
| Question blockers | The B3a gate and `/implement-task` §7c, never this hook (D-q4: it doesn't read the questions file) |
| Whether an edit belongs to the task | The person answering the `ask` (the note helps) |

Not seen: Bash, `NotebookEdit`, external editors and in-process library calls. Those are caught later by the CLI gates, review, Pre-PR and readiness.

## Known limitations

- **No run exclusivity.** `in-progress` is an advisory marker, not a lock: two runs against the same
  task are not prevented, only made visible afterwards. (Each write itself is serialised — bug work under
  the bug's lock since 0.9.5, feature work under the feature's lock since 0.9.6 B3a.)
- **Merge conflicts.** One file per feature limits the blast radius, but two branches implementing
  different tasks of the same feature will conflict on it. Resolve by keeping both task records.
- **`human-attested` is trusted as written.** The reader cannot tell an honest manual entry from a
  mistaken one — the same trust model as a human flipping a document's `status: approved`. What it
  guarantees is that such an entry is never mistaken for deterministic proof.
- **External evidence is only as stable as the read.** The Figma parts are the MCP's own
  output; if that output ever varies for an unchanged design beyond what the canonicalization
  normalizes, the fingerprint changes and the analysis is reported stale — the safe direction:
  a spurious rerun, never a missed change.
- **Outside git, scope cannot be enumerated.** A run that began outside a git repository still
  verifies its task-owned files by hash, but changes elsewhere cannot be listed; the verdict
  says so.
- **A basis is only as fine as the headings.** A DD with one undivided section invalidates every
  step citing it on any edit — correct, but coarser than a well-sectioned DD.
- **Probes are re-run, not trusted across machines.** A validation that cites `probe:<name>` is
  invalidated when a later probe of that name records different output.
