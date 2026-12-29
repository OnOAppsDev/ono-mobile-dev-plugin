/**
 * implement-task-text.ts — test support (0.9.10, D10).
 *
 * `/implement-task`'s bug-work section (§1a) lives in docs/implement-task/bug-work.md, which a `bug:` run
 * reads in full and a feature run never loads. The Bug Flow contract suites assert against the instructions
 * a bug run actually has: commands/implement-task.md with its §1a pointer replaced by that file's §1a.
 */

import { readFileSync } from "fs";
import { join } from "path";

const ROOT = join(import.meta.dirname, "..");
export const BUG_WORK_DOC = "docs/implement-task/bug-work.md";

/** The instructions a `bug:` run of /implement-task reads: the command with §1a inlined. */
export function implementTaskText(root = ROOT): string {
  const cmd = readFileSync(join(root, "commands/implement-task.md"), "utf-8");
  const doc = readFileSync(join(root, BUG_WORK_DOC), "utf-8");
  const sec = doc.slice(doc.indexOf("## 1a. Bug work"));
  const start = cmd.indexOf("## 1a. Bug work");
  const end = cmd.indexOf("\n## 2. ", start);
  if (start < 0 || end < 0 || !sec.startsWith("## 1a.")) throw new Error("implement-task-text: §1a pointer or bug-work doc not found");
  return cmd.slice(0, start) + sec.replace(/\n*$/, "\n") + cmd.slice(end);
}
