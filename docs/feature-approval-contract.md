# Feature approval contract (0.9.6, DEV-16)

How a Feature Flow planning document is approved for exactly the content a human approved, and how that approval is verified. Implemented by `scripts/feature-approval.ts`, reached through `scripts/work-approval.ts --kind <feature kind>`.

The bug kind (`bug-work-plan`) is defined in [`bug-work-plan-contract.md`](bug-work-plan-contract.md) § Approval and is unchanged. Its fingerprint is pinned as 0.9.5 literals by `scripts/approval-literals.test.ts`.

> **Status in 0.9.6 so far: B1, the foundation.**
> - This contract and the helper exist; the Feature Flow commands don't use them yet.
> - Until DEV-16 B2, `feature-flow.ts` and the other consumers still read `status: approved`, and the commands still ask a human to set it.
> - B2 switches every consumer to the verification below. B3a adds the implementation gate and consolidated legacy reconfirmation. B4b brings `feature-qa-handoff`.

## Kinds

| Kind | Documents | Upstream (bound by content) | Approved value |
|---|---|---|---|
| `feature-analysis` | the Feature Analysis | none. The source specification is bound through `source_link` and `source_fingerprint` | `approved` |
| `dd` | the Detailed Design | the Feature Analysis named by `feature_analysis_link` | `approved` |
| `feature-plan` | **a set:** the Dev Plan and the Task Breakdown, named by the breakdown's `dev_plan_link` | the Design named by the breakdown's `dd_link`. The plan's `dd_link` must name the same document | `approved` |
| `feature-qa-handoff` | the feature QA handoff | the plan set (with the review and task-state evidence) | `ready-for-qa`. **Registered; refused (`KIND_NOT_AVAILABLE`) until DEV-16 B4b** |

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
- **`body`:** the sha256 of the bytes after the frontmatter block.
- **`leading`:** the sha256 of the bytes above it.
- **`fields`:** the bound frontmatter values below, as read (`null` when absent).
- **`upstream`:** the upstream's **content fingerprint**, or `null` for the Feature Analysis.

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

## Limits (stated, not solved)

- **Detection, not recovery:** fingerprint-only approval detects a change but can't restore earlier approved content. Feature snapshots, restoration and retention are DEV-32.
- **External editors:** compare-before-write and the lock narrow the race between plugin helpers only. An editor or shell command writing between the final compare and the rename can still be overwritten. The directory isn't fsynced, so a power loss can lose the rename (the previous content remains).
- **pid reuse** can give a false `LOCK_BUSY`. Recovery needs a human whenever the owner can't be proven gone.
- **Library calls aren't gated:** a library caller that imports `approveFeature` directly bypasses the CLI's lock, as for bugs.
