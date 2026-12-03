import { readFileSync } from "node:fs";
import { archiveSidecarPath } from "@/lib/paths";

/**
 * Archive state written by Claude Code (VS Code extension / desktop) when a
 * session is archived: `<project>/<id>/archived.json` = `{ archived, at }`.
 * Returns the archive time in ms, or null if the session isn't archived.
 */
export function readArchivedAt(sessionFile: string): number | null {
  let raw: string;
  try {
    raw = readFileSync(archiveSidecarPath(sessionFile), "utf8");
  } catch {
    return null;
  }
  try {
    const data = JSON.parse(raw) as { archived?: unknown; at?: unknown };
    if (data.archived !== true || typeof data.at !== "string") return null;
    const at = Date.parse(data.at);
    return Number.isNaN(at) ? null : at;
  } catch {
    return null;
  }
}

/**
 * Mirrors Claude Code's rule: an archived session is un-archived by any human
 * prompt sent after the archive time, even if the sidecar wasn't rewritten.
 */
export function isArchived(archivedAt: number | null, lastHumanPromptTs: number | null): boolean {
  if (archivedAt == null) return false;
  return lastHumanPromptTs == null || lastHumanPromptTs <= archivedAt;
}
