import Database from "better-sqlite3";
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { getDb } from "@/lib/db/client";
import { listVscodeStateDbs } from "@/lib/paths";

/** globalState key holding the extension's archived session IDs. */
const HIDDEN_KEY = "hiddenSessionIds";
const EXTENSION_ID = "anthropic.claude-code";

const GLOBAL_KEY = "__ccVscodeArchiveSig__";

/** Fingerprint of every state DB (and its -wal) so unchanged files skip the re-read. */
function signature(paths: string[]): string {
  return paths
    .map((p) => {
      const parts = [p];
      for (const f of [p, `${p}-wal`]) {
        try {
          const st = statSync(f);
          parts.push(`${Math.floor(st.mtimeMs)}:${st.size}`);
        } catch {
          parts.push("-");
        }
      }
      return parts.join("|");
    })
    .join("\n");
}

/**
 * Read the Claude Code extension's archived session IDs from a VS Code
 * state.vscdb. The DB is copied to a temp dir first: the source may be on a
 * read-only mount or being written by VS Code / a sync job, and copying the
 * -wal alongside lets SQLite replay changes not yet checkpointed.
 */
export function readHiddenSessionIds(dbPath: string): string[] {
  const tmp = mkdtempSync(join(tmpdir(), "ccs-vscdb-"));
  try {
    const copy = join(tmp, basename(dbPath));
    copyFileSync(dbPath, copy);
    if (existsSync(`${dbPath}-wal`)) copyFileSync(`${dbPath}-wal`, `${copy}-wal`);
    const db = new Database(copy, { fileMustExist: true });
    try {
      // globalState is one JSON blob per extension, keyed by extension ID.
      const row = db
        .prepare<[string], { value: string | Buffer }>(
          "SELECT value FROM ItemTable WHERE lower(key) = ?",
        )
        .get(EXTENSION_ID);
      if (!row) return [];
      const state = JSON.parse(String(row.value)) as Record<string, unknown>;
      const ids = state[HIDDEN_KEY];
      return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
    } finally {
      db.close();
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Mirror every configured state.vscdb's archived list into `vscode_archived`.
 * A session counts as archived if any synced VS Code install archived it.
 * Returns true when the table changed. Cheap to call often: files are only
 * re-read when their mtime/size changes (or `force`).
 */
export function syncVscodeArchived(force = false): boolean {
  const g = globalThis as unknown as Record<string, string | undefined>;
  const paths = listVscodeStateDbs();
  const sig = signature(paths);
  if (!force && g[GLOBAL_KEY] === sig) return false;

  const rows = new Map<string, string>();
  for (const p of paths) {
    try {
      for (const id of readHiddenSessionIds(p)) if (!rows.has(id)) rows.set(id, p);
    } catch (err) {
      // Mid-sync partial copy, not a VS Code DB, etc. Leave the signature
      // unset so the next poll retries, and keep the previous table contents.
      console.warn(`[vscode-archive] failed to read ${p}:`, err);
      g[GLOBAL_KEY] = undefined;
      return false;
    }
  }
  g[GLOBAL_KEY] = sig;

  const db = getDb();
  const current = db
    .prepare<[], { session_id: string; source: string }>("SELECT session_id, source FROM vscode_archived")
    .all();
  if (current.length === rows.size && current.every((r) => rows.get(r.session_id) === r.source)) {
    return false;
  }
  const insert = db.prepare<[string, string]>(
    "INSERT INTO vscode_archived (session_id, source) VALUES (?, ?)",
  );
  db.transaction(() => {
    db.exec("DELETE FROM vscode_archived");
    for (const [id, source] of rows) insert.run(id, source);
  })();
  return true;
}
