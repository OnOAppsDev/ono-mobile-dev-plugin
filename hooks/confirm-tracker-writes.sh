#!/usr/bin/env bash
# PreToolUse(Jira / Atlassian MCP) hook, 0.9.9 (FR-S3): every tracker write is the developer's own
# decision, shown in full and bound to exactly what is sent; reads get no decision.
# The decision is made by hooks/lib/tracker-write-guard.mjs. Fail closed: when the guard can't run,
# any tool that is not a read is denied.
set -uo pipefail
payload="$(cat)"
case "${BASH_SOURCE[0]}" in */*|*\\*) hook_dir="${BASH_SOURCE[0]%[/\\]*}" ;; *) hook_dir="." ;; esac
root="${CLAUDE_PLUGIN_ROOT:-$hook_dir/..}"
if out="$(printf '%s' "$payload" | node "$hook_dir/lib/tracker-write-guard.mjs" hook "$root" 2>/dev/null)" && [ -n "$out" ]; then
  printf '%s\n' "$out"
  exit 0
fi
# Review 0.9.9: the tool name is read only when the payload names exactly one; anything else is refused.
names="$(printf '%s' "$payload" | grep -o '"tool_name"[[:space:]]*:[[:space:]]*"[^"]*"' || true)"
count="$(printf '%s\n' "$names" | grep -c '"tool_name"' || true)"
tool=""
[ "$count" = 1 ] && tool="$(printf '%s' "$names" | sed 's/.*"\([^"]*\)"$/\1/')"
op="${tool##*__}"
[ -n "$tool" ] && case "$op" in
  get*|search*|lookup*|list*|fetch*|read*|atlassianUserInfo*|getAccessibleAtlassianResources*|authenticate*|complete_authentication*) exit 0 ;;
esac
printf '%s\n' '{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": "The Dev Plugin could not check this Jira / Atlassian write (Node.js did not run), so it was refused (fail closed). Nothing was sent."}}'
exit 0
