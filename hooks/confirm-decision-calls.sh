#!/usr/bin/env bash
# PreToolUse(Bash) hook, 0.9.7 R1: one native confirmation per material decision.
# The decision itself is made by hooks/lib/decision-call-guard.mjs (ask on a decision helper call,
# with what it decides; deny any indirect form of one; allow the plugin's routine helper calls).
# Fail closed: when the guard can't run, a command that names a decision helper is asked.
set -uo pipefail
payload="$(cat)"
# A Windows path may use backslashes only (0.9.7 R4): split at the last / or \.
case "${BASH_SOURCE[0]}" in */*|*\\*) hook_dir="${BASH_SOURCE[0]%[/\\]*}" ;; *) hook_dir="." ;; esac
root="${CLAUDE_PLUGIN_ROOT:-$hook_dir/..}"
if out="$(printf '%s' "$payload" | node "$hook_dir/lib/decision-call-guard.mjs" hook "$root" 2>/dev/null)" && [ -n "$out" ]; then
  printf '%s\n' "$out"
  exit 0
fi
case "$payload" in
  *work-approval*|*edit-approval*|*bug-transition*|*bug-verification*|*qa-handoff-gate*|*lifecycle-lock*|*feature-questions*)
    printf '%s\n' '{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "ask", "permissionDecisionReason": "The Dev Plugin could not check this command, and it names a decision helper: confirm only if you just chose this decision."}}' ;;
esac
exit 0
