---
review_schema: 1
work_type: bug
bug_key: BUG-43
fix_cycle: 1
reviewed_head: 89ad68b9f21a1042e83512abacca3e10a8c93e0a
reviewed_tree_fingerprint: sha256:5ae48a9deaaa944cffc966c4e688861ad6fd2669a2d7c98efd31637965c7f8cd
bug_work_plan_fingerprint: sha256:16fe8b9b96c97281dac6a4cc67a39096078f4161cd08e06ff722ae7ba77e41a4
task_state_fingerprint: sha256:b6437313ee532b2b68306c5af2076d024068f88d0f35f0158f20f2a121df8c73
findings_fingerprint: sha256:cff783f3a70cb9f29018e678bf63ca167e08561ac81cc1ea241cc700b93018c3
blocking_count: 0
major_count: 1
minor_count: 1
nit_count: 1
reviewed_by: code-reviewer (android)
generated_at: 2026-10-06T12:00:00Z
---

# Bug Review — BUG-43, fix cycle 1

## Review Summary

Reviewed fix cycle 1 of BUG-43 at `89ad68b9f21a1042e83512abacca3e10a8c93e0a`: 0 blocking, 1 major, 1 minor, 1 nit. This record is review evidence; it does not approve a QA handoff.

## Blocking Findings

None.

## Major Findings

- `[android] app/src/main/java/com/acme/checkout/CheckoutTotals.kt:1` — [AND-ARCH-3] Totals logic lives in the view model — Move it into the use case

## Other Findings

### Minor

- `[android] app/src/test/java/com/acme/checkout/CheckoutTotalsTest.kt:2` — [AND-TEST-2] Test name does not state the outcome — Rename the test

### Nit

- `[android] app/src/main/java/com/acme/checkout/CheckoutTotals.kt:1` — [AND-STYLE-1] Expression body — Use a block body

## Bug-specific Checks

| Check | Status | Note |
|---|---|---|
| root-cause | pass | The total reads the discounted subtotal |
| reproduction-path | pass | Regression test failed before and passes after |
| plan-conformance | pass | Within the minimal change surface |
| regression-risk | pass | Only the checkout total |

## Verification Evidence

- `T1` (complete): ran `./gradlew test --tests CheckoutTotalsTest` — pass
- `T2` (complete): regression `./gradlew test --tests CheckoutTotalsTest` failed before the fix and passes after; ran `./gradlew test --tests CheckoutTotalsTest` — pass

## Scope Deviations

None.
