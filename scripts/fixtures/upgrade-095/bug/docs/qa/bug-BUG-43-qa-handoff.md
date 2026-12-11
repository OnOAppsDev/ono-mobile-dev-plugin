---
work_type: bug
bug_key: BUG-43
qa_bug_id: BUG-43
external_ref: PAY-1182
fix_cycle: 1
platform: android
device_type: mobile
surfaces: [android]
bug_work_plan_link: docs/bugs/BUG-43/bug-work-plan.md
review_link: docs/bugs/BUG-43/review-c1.md
handoff_input_fingerprint: sha256:a71cdad93975c336bae3e853f50676a72049da1be6d32b2d433435085d8e7a57
status: ready-for-qa
generated_by: create-dev-qa-notes
date: 2026-10-06
acknowledged_majors: [M-e5f064d36b8a]
approved_by: dana
approved_fingerprint: sha256:d198a538d5d7973bdf5c632c94ac0c62dd21a1354f3b17141546f1d915ab804f
---

# QA Bug Handoff — BUG-43

## Bug Summary

- **Bug:** BUG-43 — Checkout total ignores coupon (origin `qa-standalone`)
- **Root cause (as approved):** [evidence: app/src/main/java/com/acme/checkout/CheckoutTotals.kt] `total()` sums line prices before the coupon is applied; the discounted subtotal is computed but never read.
- **Fix:** compute the total from the discounted subtotal in `CheckoutTotals.total()`.

## Fix Claim

- **QA bug:** `BUG-43`
- **External reference:** PAY-1182
- **Fix cycle:** 1
- **Affected surfaces:** android
- **Reviewed code:** HEAD `89ad68b9f21a1042e83512abacca3e10a8c93e0a` when reviewed; content `sha256:5ae48a9deaaa944cffc966c4e688861ad6fd2669a2d7c98efd31637965c7f8cd` — the build QA tests must contain exactly this code
- **QA action once a build exists:** `/register-build <build-id> --fixes bug:BUG-43 --surfaces android` QA runs this with the QA team's own plugin; the developer runs nothing here and does not need that plugin — the Dev Plugin never registers builds.
- Dev never registers the build: builds come from CI or the release process, and QA registers them.

## Reproduction Scenario

Carried verbatim from the approved Bug Work Plan (`docs/bugs/BUG-43/bug-work-plan.md#reproduction-evidence`):

- [evidence: qa-ledger/scopes/bug/BUG-43.jsonl] Reproduced by QA on build `and-201`, surface `android`, device Pixel.
- Steps: add an item to the cart; apply coupon SAVE10; open checkout.

- **Observed:** [evidence: qa-ledger/scopes/bug/BUG-43.jsonl] Total shows the full price.
- **Expected:** [evidence: qa-ledger/scopes/bug/BUG-43.jsonl] Total shows the 10% discount.

- **Found in build:** and-201
- **Affected surfaces:** android

## Build / Install / Testing Instructions

### android

Install the internal build from the CI artifact for this branch, then open Checkout.

## Developer Verification

From task state (`docs/tasks/bugs/BUG-43.task-state.json`), fix cycle 1:

- `T1` — complete (deterministic proof): developer tests required; ran `./gradlew test --tests CheckoutTotalsTest` — pass
- `T2` — complete (deterministic proof): developer tests required; regression `./gradlew test --tests CheckoutTotalsTest` failed before the fix and passes after; reproduction path: The reported reproduction path no longer fails: with SAVE10 applied, checkout shows the discounted total — met; ran `./gradlew test --tests CheckoutTotalsTest` — pass

Consolidated developer verification (`docs/bugs/BUG-43/verification-c1.md`), the whole cycle at once:

- Consolidated manual verification: passed — 1 item check(s) passed, verified by dana
- Surfaces verified: android
- Automated checks: `./gradlew test --tests CheckoutTotalsTest` — pass

- Review: `docs/bugs/BUG-43/review-c1.md` — 0 blocking, 1 major, 1 minor, 1 nit

Major findings, each acknowledged explicitly by the approver (`acknowledged_majors`):

- `M-e5f064d36b8a` `[android] app/src/main/java/com/acme/checkout/CheckoutTotals.kt:1` — [AND-ARCH-3] Totals logic lives in the view model — Move it into the use case

## Regression Scope

Advisory to QA — the approved plan's Blast Radius, verbatim, with its first-degree context. No Project Knowledge was queried for this section.

- [inference] Only the checkout total; the cart badge reads a separate subtotal.

- **Capability:** not located
- **Related feature:** checkout-coupons

## Known Limitations

- **Out of scope (Fix Design non-goals):** coupon validation, cart badge, tax rounding.
- **Outstanding developer verification (VERIFY-4):** none

## Pending Verification (owed to QA)

None recorded.
