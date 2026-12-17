# Feature approval contract (0.9.6, DEV-16)

How a Feature Flow planning document is approved for exactly the content a human approved, and how that approval is verified. Implemented by `scripts/feature-approval.ts`, reached through `scripts/work-approval.ts --kind <feature kind>`.

The bug kind (`bug-work-plan`) is defined in [`bug-work-plan-contract.md`](bug-work-plan-contract.md) § Approval and is unchanged. Its fingerprint is pinned as 0.9.5 literals by `scripts/approval-literals.test.ts`.

> **Status in 0.9.6 so far: B1 (the foundation) and B2 (the planning approval chain).**
> - **Planning approval is content-bound:** every consumer (`feature-flow.ts`, `feature-review.ts`, `pr-readiness.ts`, and `pre-pr.ts` through them) reads it through the `feature-docs.ts` seam, never `status: approved`.
> - **The commands ask, the helper records:** the commands ask the developer one explicit question and record the answer through the helper (`docs/command-handoff.md` § Approving a feature planning document).
> - **Open questions (B2q):** approval also refuses on the feature's open questions for that stage (`QUESTIONS_BLOCKING`, `QUESTION_NOT_INCORPORATED`, `QUESTION_BINDING_STALE`, `QUESTION_ACCEPTANCE_STALE`, `QUESTIONS_UNMANAGED`, `QUESTIONS_UNFILED`, `QUESTIONS_INVALID`, `QUESTIONS_MISSING`), and the approval request carries `questions[]` and `questions_gate` (`docs/feature-questions-contract.md`). The fingerprint is unchanged.
> - **The implementation gate (B3a):** task start, restart, resume and completion refuse unless the planning chain is approved and current through this verification (`docs/task-state-contract.md` § *Feature work: direct invocation*); `/implement-task` asks the flow, never `status`.
> - **Document consistency (B3a):** after a material upstream change, a downstream approval needs an assessment for the current upstream version (§ Document consistency).
> - **The code-edit hook (B3b):** during an identified feature run it denies code edits while planning isn't approved and current (`docs/task-state-contract.md` § *Feature work: the code-edit hook*).
> - **Review binding (B4a):** the feature review record binds each planning document's content fingerprint (§ Review binding).
> - **The QA handoff (B4b):** `ready-for-qa` only through one approval, after an approved chain, a fresh review without Blocking findings, every task complete, one acknowledgement per Major finding and the questions gate at `qa-handoff`; bound to the handoff, the plan set and the evidence (§ Feature QA handoff).
> - **Not in 0.9.6 scope:** consolidated reconfirmation is optional and deferred; per-document reconfirmation exists.

## Kinds

| Kind | Documents | Upstream (bound by content) | Approved value |
|---|---|---|---|
| `feature-analysis` | the Feature Analysis | none. The source specification is bound through `source_link` and `source_fingerprint` | `approved` |
| `dd` | the Detailed Design | the Feature Analysis named by `feature_analysis_link` | `approved` |
| `feature-plan` | **a set:** the Dev Plan and the Task Breakdown, named by the breakdown's `dev_plan_link` | the Design named by the breakdown's `dd_link`. The plan's `dd_link` must name the same document | `approved` |
| `feature-qa-handoff` | the feature QA handoff (`docs/qa/<feature>-qa-handoff.md`, or the breakdown's `qa_handoff_link`) | the plan set named by `task_breakdown_link`, plus the evidence of § Feature QA handoff | `ready-for-qa` (B4b) |

For `feature-plan`, the path given is the Task Breakdown.

## Content fingerprint

**Single document:**

```
payload = { algorithm, body, leading, fields, upstream }
```

**Plan set:**

```
payload = { algorithm, members: { "dev-plan": { body, leading, fields }, "task-breakdown": { body, leading, fields } }, upstream }
fingerprint = "sha256:" + sha256(canonical JSON of payload)    (keys sorted recursively, no whitespace)
```

- **`algorithm`:** `work-approval/<kind>/v1`. A document approved as one kind never verifies as another.
- **`body`:** the sha256 of the bytes after the frontmatter block, read with line endings canonicalised (below).
- **`leading`:** the sha256 of the bytes above it, read the same way.
- **`fields`:** the bound frontmatter values below, as read (`null` when absent).
- **`upstream`:** the upstream's **content fingerprint**, or `null` for the Feature Analysis.

**Line endings (amended 0.9.6, before release — Windows CI remediation):**
- Before `body` and `leading` are hashed, **every CRLF pair becomes LF** (`canonicalLineEndings`). An LF and a CRLF copy of the same document have one fingerprint, so an approval given on Windows (a `core.autocrlf` checkout) holds on macOS and Linux, and the other way round.
- **That is the only equivalence.** A lone CR, trailing spaces, tabs, blank lines, a missing final line ending and the Unicode form (NFC/NFD) all still count; nothing is trimmed or normalised otherwise. Frontmatter `fields` were already read per line, independent of the line ending.
- **Only the content fingerprint reads canonicalised bytes.** The approval write's byte-identity assertions, compare-before-write (`writeAtomic` with `expect`), atomic replacement and rollback all compare the raw bytes, as before; an approval keeps the document's own line endings.
- **Unchanged contracts:** the Bug Work Plan approval fingerprint (byte-exact; pinned in `approval-literals.test.ts`, including its CRLF literal), the SHARED-013 `source_fingerprint` / `fingerprintBody`, and every other fingerprint.
- **The algorithm stays `work-approval/<kind>/v1`.** The content-bound feature approval was never released before this amendment. Every LF document's fingerprint is unchanged, so fixture pins and LF approvals made on the development branch stay valid; a development-branch approval made on CRLF bytes before the amendment now verifies `approval_stale` (fail closed) and is re-approved — no record is rewritten.

**Properties:**
- **The approval fingerprint is the content fingerprint.** It contains no status, approver, date, approval key, snapshot or storage path.
- **Binding is transitive.** A material change to the Feature Analysis changes the Design's fingerprint and so the plan set's.
- **Re-approval never cascades.** Re-approving identical content, by anyone, changes nothing downstream.

**Bound (material) fields:**

| Document | Fields |
|---|---|
| Feature Analysis | `feature`, `source_link`, `source_fingerprint`, `design_reference_status`, `design_reference_type`, `design_reference`, `figma_link`, `design_reference_fingerprint`, `platform`, `device_type`, `surface`, `capability` |
| Detailed Design | `feature`, `feature_analysis_link`, `source_fingerprint`, the four design-reference fields, `platform`, `device_type` |
| Dev Plan | `feature`, `dd_link`, the four design-reference fields, `platform`, `device_type` |
| Task Breakdown | `feature`, `feature_analysis_link`, `source_fingerprint`, `dd_link`, `dev_plan_link`, the four design-reference fields, `platform`, `device_type` |

**Excluded on purpose:**

| Field | Why excluding it is safe |
|---|---|
| `author`, `date`, `generated_by` | descriptive |
| `status` and the approval keys | the approval itself; binding them would make every re-approval cascade |
| `doc_schema_version` and migration metadata | written only by the migration runner; any material value a migration writes lands in a bound field |
| the analysis's `dd_link`, the breakdown's `qa_handoff_link` | forward links filled in by later stages |
| the Design's `detail_level`, `dd_generation`, `dd_complexity_band` | generation parameters; their effect is in the bound body |
| the six `repo_knowledge_*` fields | provenance of the manifest, which an Inspector refresh moves; the knowledge used is in the bound body's Repo Knowledge Reference |

## Verification

`work-approval.ts verify <path> --kind <kind> [--root <dir>]` is read-only. The root defaults to the document's Git top level.

**Per document, in order:**

| # | Condition | Status |
|---|---|---|
| 1 | Not structurally its kind (frontmatter, kind shape, feature slug), or the upstream is missing, outside the repository, not the upstream kind, or for another feature | `invalid` (`KIND_MISMATCH`, `UPSTREAM_MISSING`, `UPSTREAM_INVALID`, `UPSTREAM_FEATURE_MISMATCH`, `SET_*`, …) |
| 2 | `status` isn't the approved value | `draft` |
| 3 | Approved value, and **none** of `approved_by`, `approved_fingerprint`, `approved_cycle` present | `legacy_unbound`: written before 0.9.6 or set by hand. Never approved; needs reconfirmation (B3a) |
| 4 | Approved value with any of them present: the bound contract | |
| | `approved_by` or `approved_fingerprint` missing or empty | `invalid` `APPROVAL_INCOMPLETE` (never legacy) |
| | `approved_by` not a plain identity; `approved_fingerprint` not `sha256:<64 hex>` | `invalid` `APPROVER_INVALID`, `APPROVAL_FINGERPRINT_MALFORMED` |
| | `approved_cycle` carrying any value. Feature approvals have no cycles; only absent or `null` is valid | `invalid` `APPROVAL_CYCLE_UNEXPECTED` |
| | `approved_fingerprint` ≠ the current content fingerprint | `approval_stale` |
| | otherwise | `approved` |

**The plan set:**
- **Approved** only when both documents are bound to the set's current fingerprint by the same approver.
- **`partial`** when one is bound to it and the other isn't, or both are but by two approvers. An approval was interrupted. It is **never approved**, and approving again with the same `--fingerprint` completes it.
- **`legacy_unbound`** when both are legacy.
- **`approval_stale`** when they are bound to an older fingerprint.

A verification reports the approval state of the documents asked about. Whether the upstream is approved is checked when approving (below) and, from B2 on, by every consumer of the chain.

## Approving

```
work-approval.ts approve <path> --kind <kind> --by <identity> --fingerprint <approval_fingerprint> [--root <dir>]
```

**Refused, writing nothing, when:**
- the approver isn't a plain identity (`APPROVER_REQUIRED`, `APPROVER_INVALID`);
- the kind is unknown or not available yet;
- a document isn't structurally its kind;
- a document isn't at the current `doc_schema_version` (`SCHEMA_NOT_CURRENT`; migrate first with the planning-doc-migration skill);
- `--fingerprint` is missing, malformed or not the current content's (`FINGERPRINT_REQUIRED`, `FINGERPRINT_INVALID`, `FINGERPRINT_MISMATCH`);
- the upstream isn't `approved` (`UPSTREAM_NOT_APPROVED`, naming reconfirmation when it is `legacy_unbound`).

**What it writes:**
- only `status`, `approved_by` and `approved_fingerprint`;
- a missing key is inserted directly after `status:`, in the document's own line ending;
- an `approved_cycle` key that is present is set to `null`;
- every line keeps its comment;
- the body and the text above the frontmatter are asserted byte-identical.

**Idempotent:** the same approver and the same content is a no-op (`changed: false`).

**Writes are atomic and compared:**
- each document is replaced through `atomic-file.ts writeAtomic`, over exactly the bytes verified, with the bounded Windows retry on `EPERM`, `EBUSY` and `EACCES`;
- a document changed since it was read is `CONTENT_CHANGED`, and the other change is kept.

**Order for the set:** the Dev Plan first, then the Task Breakdown. If the breakdown can't be written:
- the Dev Plan is restored **only if** it still holds exactly the bytes this run wrote (`rollback: RESTORED`);
- otherwise both are left as they are and **`ROLLBACK_CONFLICT_PRESERVED`** names the file. There is never a blind rollback over someone else's change;
- the set then verifies as `partial` or `stale`, which fails closed.

## Approval request (B2)

`feature-flow.ts status` returns `awaiting-approval` with `approval_request` whenever a stage waits on a human (`feature-approval.ts approvalRequest`):

| Field | Meaning |
|---|---|
| `kind`, `feature`, `documents[]` (`role`, `path`, `where`) | What is approved; `where` is the `status:` line, where the recorded approval is visible |
| `approval_status` | `draft`, `approval_stale`, `legacy_unbound`, `partial`, or `invalid` (approval fields not written by an approval) |
| `mode` | `approve` (draft), `re-approve` (stale, or hand-edited approval fields), `reconfirm` (legacy_unbound), `complete` (a partial plan set) |
| `question` | The exact text the command shows, verbatim. It names the documents and the one answer that approves; "yes", "ok" or "continue" don't |
| `answer` | `Approve, as <your name>` or, for `reconfirm`, `Reconfirm, as <your name>` |
| `approval_fingerprint` | The content fingerprint the question was asked about |
| `command` | The approval as **one literal call**: `node --no-warnings "<absolute path>/scripts/work-approval.ts" approve "<absolute document path>" --kind <kind> --by "<your name>" --fingerprint <approval_fingerprint>`. `/` separators, double-quoted paths, no shell variable, substitution or second command, so the Platform Guardian can read exactly which decision, by whom, on what. Only `<your name>` is filled in, from the answer |
| `migrate_first` | Documents below the current `doc_schema_version`: migrate them first (`command` is then `null`), then ask again |
| `command_unavailable` | A path holds a character that can't be written into a literal command safely. The approval isn't offered |

**Stages:**
- A document that can't be approved as it is (structurally invalid, upstream missing or foreign) is the stage `approval-invalid`, with the reasons and the command that regenerates it.
- An approved document has no request.

**DEV-41 seam:** B2q adds the questions a stage depends on to this object. Nothing here computes them.

**Legacy approvals after the upgrade:** documents approved by hand before 0.9.6 are `legacy_unbound`.
- Their content, task progress and approval history are kept unchanged.
- They are never converted into content-bound approvals automatically.
- The flow asks for one reconfirmation per document (per set for the plan): `Reconfirm, as <your name>`.
- An older-schema document is migrated first, through the planning-doc-migration skill (frontmatter only).

## Feature lock

- **When it's taken:** the CLI takes the feature's lifecycle lock for an approval. Library functions assume the caller holds it.
- **The key:**

  ```
  featureLockKey(slug) = "f" + first 32 hex digits of sha256(ASCII-fold(slug))
  lock file           = <git common dir>/ono-locks/feature-f<32 hex>.lock
  ```

  - Every feature slug (up to 128 characters) names one key, and the same feature in another case shares it.
  - The `feature` namespace accepts only that hashed form.
  - The bug namespace, its key rule and its files are unchanged.
- **The owner record's `op`** names `feature:<slug>`.
- **Outcomes:** never an unlocked write.

  | Outcome | When |
  |---|---|
  | `LOCK_BUSY` | after about 2 s, naming the owner and the routes below |
  | `LOCK_NESTED` | this process already holds the lock (immediately, a programming error) |
  | `LOCK_UNAVAILABLE` | no Git common directory: **Feature Flow approval needs a Git repository** |
  | `LOCK_KEY_INVALID` | the name isn't a feature slug |

- **Status and recovery:** `lifecycle-lock.ts status feature:<slug> --root <dir>` and `lifecycle-lock.ts recover feature:<slug> --root <dir> --expect <lock_bytes_sha256>`. These follow the same rules as for bugs:
  - recovery is explicit only;
  - it removes a lock only when its owner provably no longer exists on this host;
  - otherwise it prints the manual procedure.

## Document consistency (B3a)

A new upstream approval isn't proof that a downstream document still fits its upstream. After a material upstream change, a downstream document (the Detailed Design, or the Dev Plan and Task Breakdown) is approved again only once it carries an assessment for exactly the current upstream version. Implemented in `feature-approval.ts` (`consistencyCheck`), as one more precondition of `approve` and one more part of the approval request. It is not a separate approval.

**`approved_upstream` (an approval-binding key).**
- **Value:** `sha256:<64 hex>`, written by `approve` together with `approved_by` and `approved_fingerprint`, on the Detailed Design and on both plan-set members (the same value on both).
- **Meaning:** the upstream's content fingerprint when the approval was written. That fingerprint covers the upstream's body, leading text, bound fields and its own upstream; it is LF-canonical.
- **Never in a content payload**, so it can't make a fingerprint depend on itself.
- **Never written by a migration** (`PROTECTED_KEYS`).
- **Integrity:**

  | Condition | Reason code |
  |---|---|
  | Malformed | `APPROVAL_UPSTREAM_MALFORMED` |
  | Set on a Feature Analysis | `APPROVAL_UPSTREAM_UNEXPECTED` |
  | On a current approval, not equal to the current upstream fingerprint | `APPROVAL_UPSTREAM_MISMATCH` |

  Each of these is invalid, never approved, and repaired by a re-approval.

**The assessment (in the downstream body):**

```
<!-- ono:consistency feature-analysis|dd sha256:<U> sha256:<D> -->
**Consistency assessment (revised|unchanged):** <rationale, at least three words>
```

The marker is a line by itself, in canonical spacing. At most one blank line may separate it from the label.
- **`U`:** the upstream's current content fingerprint.
- **`D`:** the **assessed-content fingerprint**, added by B3a integrity correction B (2026-12-15).
  - `D = fingerprintPayload({algorithm: "work-approval/consistency-assessed/v1", kind, members})`, over **every** member of the downstream kind: the Detailed Design, or both the Dev Plan and the Task Breakdown.
  - Each member contributes its approval payload: the LF-canonical body hash, the LF-canonical leading-text hash, and its bound fields.
  - In the member that carries the block, the body leaves out exactly that block's lines: the preceding blank line (if any), the marker, at most one blank line, and the **single** label line.
  - Rationale continuation lines and every other byte stay in. `D` never includes itself, so there is no circularity.
- **Getting the marker:** `work-approval.ts consistency <path> --kind dd|feature-plan` (read-only) returns it for the content as it is now.
  - **Replacement:** when one block already names the current `U`, `D` is computed with that block left out, so replacing only the marker line converges.
- **Placement:** for the plan set, in either member. Markers for earlier upstream versions may stay as history. Exactly one block may name the current `U`.
- **Binding:** `U` binds the upstream version, and `D` binds the exact downstream content the assessment was recorded against.
  - The person's approval still covers every byte, the block included.
  - A later substantive downstream change, in either plan-set member, makes the assessment outdated. A later upstream change makes it stale. An LF/CRLF conversion changes neither.

**When it is required (deterministic).** At approval of `dd` or `feature-plan`, an assessment is required when the most recent content-bound approval of the document meets all three conditions:
- it exists (taken from the working-tree record, or else from the committed (HEAD) version, so a regenerated document still counts);
- it is not current;
- its `approved_upstream` isn't the current upstream fingerprint, **or equals it without proof**. That includes:
  - a value that is absent (a record from before this amendment);
  - a value that is untrusted because the committed record shows the same approval with another value;
  - a value that isn't **proven at HEAD** (B3a integrity correction A, 2026-12-15).

  **Proven at HEAD** means: the committed (HEAD) bytes of every member, bound to the recorded `approved_upstream`, reproduce the record's `approved_fingerprint`.
  - The trust comes from that hash equality, not from Git.
  - A forged value would need a hash collision.
  - A missing blob, a moved document or any error counts as not proven, so the assessment is required. Nothing is ever waived.

When required, `approve` refuses, writing nothing, for any of these:

| Reason code | Meaning |
|---|---|
| `CONSISTENCY_ASSESSMENT_REQUIRED` | No marker |
| `CONSISTENCY_ASSESSMENT_STALE` | Markers only for other upstream versions |
| `CONSISTENCY_ASSESSMENT_MISMATCH` | A marker naming another upstream kind |
| `CONSISTENCY_ASSESSMENT_AMBIGUOUS` | More than one marker names the current upstream version |
| `CONSISTENCY_ASSESSMENT_OUTDATED` | The marker's `D` isn't the current assessed content: the content changed after the assessment. Review it, then replace the marker line with the helper's |
| `CONSISTENCY_MARKER_MALFORMED` | A `<!-- ono:consistency … -->` line that isn't exactly the format above, including the earlier single-fingerprint form |
| `CONSISTENCY_RATIONALE_MISSING` | No label line, or a rationale under three words |

`feature-flow.ts status` then shows stage `consistency-assessment-required`, which carries the marker and has no approval question, and the task gate refuses. Once the assessment is recorded, the approval question states the outcome, quotes the rationale, and says that the plugin checked only that it exists, names the current upstream and was recorded against this exact content. Whether it is right is the approver's judgement.

**Not required:**
- an initial approval;
- a legacy (status-only) reconfirmation, where no content-bound relationship existed to assess;
- a downstream-only revision of an approval that is proven at HEAD (an unproven one, for example an approval not committed before the revision, needs an assessment);
- a line-ending-only conversion.

**Regenerate-first comes first and is unchanged.** The one adjustment: the SHARED-013 comparison of a breakdown's `source_fingerprint` with its Design's body sets aside **exactly one** added assessment block (`consistency-blocks.ts`; narrowed by the B3a corrective amendment, 2026-12-15). The block qualifies only when it is exactly:
- `<!-- ono:consistency feature-analysis <the Feature Analysis's current content fingerprint> sha256:<D> -->` in canonical spacing, alone on its line (`D` is checked at approval, not here);
- at most one blank line;
- **one** `**Consistency assessment (revised|unchanged):** <rationale of at least three words>` line;
- then a blank line or the end of the file.

Anything else is a change, and the breakdown is regenerated first: a malformed, stale, wrong-kind, duplicate or second-mentioned marker; a multi-line rationale (still valid for approval); or any content inside or next to the block.

The exception decides regeneration only. The approval fingerprint still covers every byte, the assessment included. Structural validity is not semantic correctness: the single rationale line is free text, covered by the Design's approval and quoted in full in its approval question when the assessment was required.

**Legacy and upgrade:**
- **Released 0.9.5 documents** are `legacy_unbound` and reconfirmed per document.
- **Content-bound approvals from before this amendment** (no `approved_upstream`) stay approved while current, and are never rewritten or invalidated. Once stale, their upstream relationship is unknown, so an explicit assessment is required. Nothing is invented.

**Not claimed:**
- that a marker proves the assessment is correct;
- that manipulating the *whole* approval record is detected. Replacing `approved_fingerprint`, or deleting a committed record so that the next approval reads as initial, is outside what content binding can detect, as with any hand-written approval.
  - A forged `approved_upstream` alongside a genuine `approved_fingerprint` is detected, committed or not (correction A).
  - The approval itself always needs the person's decision.
- that a structurally valid assessment is semantically right. `D` shows which content it was recorded against, not that its judgement holds.

## Review binding (B4a)

The feature review record (`docs/reviews/<feature>/review.md`, written by `feature-review.ts record`; `/review-code --feature`) is not an approval. It binds what was reviewed: the pull request's code, the design reference, the scoped tasks' state, and each planning document.

**What binds each document** (`review_schema: 2`): `fa_fingerprint`, `dd_fingerprint`, `tb_fingerprint` and `dev_plan_fingerprint` are each that document's own **content fingerprint**, `documentContentFingerprint`:

```
fingerprintPayload({algorithm: "feature-review/document-content/v1", role, body, leading, fields})
```

Here `body`, `leading` and `fields` are the approval's member payload: the LF body, the LF leading text, and the role's `BOUND_FIELDS`.
- **Never included:** approval keys, `status` and the approver.
- **Not included:** the upstream. Each document is bound by its own value.

**How the review responds:**

| Change | Review |
|---|---|
| Body, leading text or a bound field of any planning document | stale, `REVIEW_SPEC_CHANGED`, naming the document |
| A document no longer approved | stale, `REVIEW_SPEC_NOT_APPROVED` |
| Re-approval of the same content, by anyone | fresh |
| An unbound frontmatter field; an LF/CRLF-only conversion | fresh |
| A record with `review_schema: 1` (written before 0.9.6) | stale, **`REVIEW_REBIND_REQUIRED`**: review again. It is never accepted, and nothing in it is reused |
| A record for another feature | invalid, `REVIEW_RECORD_INVALID` |

**Lock:** `record` runs under the feature lock at the CLI (§ Feature lock).

**Recovery:** run `/review-code --feature <feature>` again. The Feature Flow, `/pre-pr` and PR readiness route a stale review there.

## Feature QA handoff (B4b)

The handoff is written by `/create-dev-qa-notes <feature>` as a draft. It reaches `ready-for-qa` only through `work-approval.ts approve <handoff> --kind feature-qa-handoff --by <identity> --fingerprint <fp> [--ack-major <id>]...`, under the feature lock — the literal command `feature-qa-handoff.ts check` returns as `approval_request.command`. `feature-qa-handoff.ts` is read-only: it supplies the kind's evidence and preconditions to this module (`registerKindHooks`) and reports readiness; without it loaded the kind never verifies (`KIND_HOOKS_UNAVAILABLE`, fail closed). It reads no QA repository and needs no QA Plugin. The bug handoff (`qa-handoff-gate.ts`) is separate and unchanged.

**Fingerprint:** `{algorithm: "work-approval/feature-qa-handoff/v1", body, leading, fields, upstream, evidence}`.
- `fields`: `feature`, `platform`, `device_type`, `dd_link`, `task_breakdown_link`. Excluded: `generated_by`, `date`, `status` and the approval keys.
- `upstream`: the plan set's content fingerprint.
- `evidence`: the review record's `findings_fingerprint` and `scope_fingerprint` (the reviewed code), the task state (sha256 of the canonical store), the Major finding ids (`M-<12 hex>` of each finding's content), and the accepted question risks needed by the handoff (`Q<n>@sha256(reason)`).
- **The reviewed code, not the current code (known limitation, 0.9.7).** The handoff binds the review record's `scope_fingerprint`. A code change after the approval leaves the handoff `ready-for-qa` until the review is recorded again; the review itself becomes stale, so PR readiness blocks with `REVIEW_STALE` until the code is reviewed again.
- `acknowledged_majors` is bound through the evidence: on a current approval it must be exactly the Major ids, or the approval is `invalid` (`HANDOFF_ACK_MISMATCH`).

**Preconditions** (each refuses on its own, nothing written):

| | Requirement | Refusal |
|---|---|---|
| H1 | Feature Analysis, Detailed Design and plan set approved and current | `PLAN_NOT_APPROVED` (and `UPSTREAM_NOT_APPROVED` for the plan set) |
| H2 | the handoff's `feature`, `platform`, `device_type`, `dd_link` are the Task Breakdown's | `HANDOFF_IDENTITY_MISMATCH` |
| H3 | a fresh internal review | `REVIEW_STALE` · `REVIEW_MISSING` · `REVIEW_INVALID` |
| H4 | no Blocking finding | `BLOCKING_FINDINGS` |
| H5 | every task of the breakdown complete with deterministic proof | `TASKS_INCOMPLETE` · `TASKS_MISSING` |
| H6 | the questions gate at `qa-handoff`, sign-off strictness (DEV-41) | `QUESTIONS_BLOCKING`, `QUESTION_NOT_INCORPORATED`, `QUESTIONS_UNMANAGED`, `QUESTIONS_UNFILED`, … |
| H7 | every QA contract section of `templates/qa-handoff-template.md` | `HANDOFF_SECTIONS_MISSING` |
| H8 | every accepted question risk needed by the handoff named in it, for QA | `ACCEPTED_QUESTIONS_NOT_LISTED` |
| H9 | one `--ack-major` per Major finding — none missing, none extra | `MAJOR_ACK_REQUIRED` · `INVALID_ACK` |

**Verification:** as for every kind (§ Verification), with `ready-for-qa` as the approved value. A handoff set to `ready-for-qa` by hand, with no approval keys, is `legacy_unbound` (reconfirm it); with keys that an approval did not write, `invalid` or `approval_stale`. Any change to the handoff's body or bound fields, the plan set, the review's findings or reviewed code, the task state, the Major findings or the accepted risks makes it `approval_stale`. No consistency assessment applies to the handoff (its evidence is bound instead).

**QA Plugin compatibility:** the approval adds frontmatter only; the file still opens with frontmatter, then `# QA Handoff`, then the sections QA Plugin 0.7.0's `/check-qa-coverage` reads (re-checked read-only, 16 Dec 2026).

**Readiness (DEV-41):** PR readiness blocks feature work with `QUESTIONS_BLOCKING` when the questions gate at `qa-handoff` (sign-off strictness) refuses; questions needed only before `release` are a warning (`docs/pr-readiness-contract.md`).

## Limits (stated, not solved)

- **Detection, not recovery:** fingerprint-only approval detects a change but can't restore earlier approved content. Feature snapshots, restoration and retention are DEV-32.
- **External editors:** compare-before-write and the lock narrow the race between plugin helpers only. An editor or shell command writing between the final compare and the rename can still be overwritten. The directory isn't fsynced, so a power loss can lose the rename (the previous content remains).
- **pid reuse** can give a false `LOCK_BUSY`. Recovery needs a human whenever the owner can't be proven gone.
- **Library calls aren't gated:** a library caller that imports `approveFeature` directly bypasses the CLI's lock, as for bugs.
