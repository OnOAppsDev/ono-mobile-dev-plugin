---
description: Continue the current Ono work item from where it stands, or start a new one.
argument-hint: [bug:<bug_key> | <feature> | <bug reference or feature request>]
---

**Node.js preflight — first, before any plugin script.** Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/node-preflight.mjs"`. If it exits non-zero, stop: show the developer its `message` verbatim and run nothing else — this command's helper scripts cannot run on that Node.js (README § Requirements).

One entry point (0.9.7 R2, reassessment row 1). This command is **thin**: it decides nothing itself. It reads the existing status helpers and runs the one command they name. That command re-runs every one of its own gates, so `/ono` never skips or implies an approval.

1. **Resolve the repository root** exactly as the other commands do (`scripts/resolve-target-repo-root.ts`), giving `<TARGET_ROOT>`.
2. **Pick the work item from `$ARGUMENTS`**:
   - `bug:<bug_key>` → run `node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/bug-implementation.ts" status bug:<bug_key> --root "<TARGET_ROOT>"`.
   - A feature name (letters, digits, `.`, `_`, `-`) → run `node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/feature-flow.ts" status --root "<TARGET_ROOT>" --feature "<feature>" --data "${CLAUDE_PLUGIN_DATA}"`.
   - A bug reference (an issue key, a ticket link, `--external=…`) → invoke `/analyze-bug` with `$ARGUMENTS`.
   - A feature request in words → invoke `/analyze-feature` with `$ARGUMENTS`.
   - Nothing → ask in one line which work item to continue, or what to start. This is the only question this command asks.
3. **Run what the status names.**
   - When it carries a `next_command`, invoke the Skill tool with `next_command.skill` and `next_command.args` verbatim, at once. Fall back to `next_command.display`.
   - When it waits on a decision (`awaiting-approval`, the bug status's approval step), follow the named command's own decision rules (`docs/command-handoff.md` § Approving a feature planning document, § Bug Flow decision calls).
   - When it stops (`questions-blocking`, `dependencies-blocked`, a refusal), report its `message` verbatim and stop.
   - Never compose a command the helper didn't name, and never guess a skill name.

Inside the work item, the flow then continues on its own (`docs/command-handoff.md` § Autonomous Bug Flow, § Autonomous Feature Flow) until the next material decision.
