import chokidar, { type FSWatcher } from "chokidar";
import { statSync } from "node:fs";
import { getDb } from "@/lib/db/client";
import { indexFile, walkClaudeProjects } from "@/lib/indexer/incremental";
import { parseSessionPath, sessionFileForArchiveSidecar, watchRoot } from "@/lib/paths";
import { getIndexState, refreshProjectStats } from "@/lib/db/queries";
import { syncVscodeArchived } from "@/lib/indexer/vscode-archive";

/** How often to check synced VS Code state DBs for archive changes. */
const VSCODE_ARCHIVE_POLL_MS = 15_000;

/**
 * Live filesystem watcher. Debounces per-path so a rapid append burst is
 * collapsed into a single re-index. Runs a periodic reconciliation pass to
 * catch FSEvents drops.
 */
export class SessionsWatcher {
  private watcher: FSWatcher | null = null;
  private debounceTimers = new Map<string, NodeJS.Timeout>();
  private reconcileTimer: NodeJS.Timeout | null = null;
  private vscodeArchiveTimer: NodeJS.Timeout | null = null;
  private onChangeListeners: Set<(filePath: string) => void> = new Set();

  start(): void {
    if (this.watcher) return;
    // chokidar v4 has no glob support, so watch the root directory and prune
    // anything that isn't on the path to a top-level session JSONL or its
    // <id>/archived.json sidecar (this skips subagents/ and tool-results/).
    this.watcher = chokidar.watch(watchRoot(), {
      persistent: true,
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 400, pollInterval: 100 },
      ignored: (path, stats) => {
        const parsed = parseSessionPath(path);
        if (!parsed) return true;
        // Once we know it's a file, only session JSONLs are interesting.
        return stats?.isFile() === true && !parsed.complete && !parsed.archiveSidecar;
      },
    });

    const isSession = (p: string) => parseSessionPath(p)?.complete === true;
    // Archiving/unarchiving only touches the sidecar, so re-index its session
    // (indexFile reads the sidecar and recomputes the archived flag).
    const onSidecar = (p: string) => {
      if (parseSessionPath(p)?.archiveSidecar) this.enqueue(sessionFileForArchiveSidecar(p));
    };
    this.watcher
      .on("add", (p) => (isSession(p) ? this.enqueue(p) : onSidecar(p)))
      .on("change", (p) => (isSession(p) ? this.enqueue(p) : onSidecar(p)))
      .on("unlink", (p) => (isSession(p) ? this.handleDelete(p) : onSidecar(p)))
      .on("error", (err) => console.warn("[watcher] error:", err));

    // Reconciliation every 5 minutes — FSEvents can drop events under load
    this.reconcileTimer = setInterval(() => this.reconcile(), 5 * 60 * 1000);

    // VS Code's archive list lives in state.vscdb files outside the projects
    // tree (and often on a network share), so poll their mtimes instead of
    // watching them.
    this.syncVscodeArchive();
    this.vscodeArchiveTimer = setInterval(() => this.syncVscodeArchive(), VSCODE_ARCHIVE_POLL_MS);
  }

  private syncVscodeArchive(): void {
    try {
      if (syncVscodeArchived()) {
        for (const fn of this.onChangeListeners) fn("vscode-archive");
      }
    } catch (err) {
      console.warn("[watcher] VS Code archive sync failed:", err);
    }
  }

  stop(): void {
    if (this.watcher) {
      void this.watcher.close();
      this.watcher = null;
    }
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = null;
    }
    if (this.vscodeArchiveTimer) {
      clearInterval(this.vscodeArchiveTimer);
      this.vscodeArchiveTimer = null;
    }
    for (const t of this.debounceTimers.values()) clearTimeout(t);
    this.debounceTimers.clear();
  }

  onChange(fn: (filePath: string) => void): () => void {
    this.onChangeListeners.add(fn);
    return () => this.onChangeListeners.delete(fn);
  }

  private enqueue(filePath: string): void {
    const existing = this.debounceTimers.get(filePath);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.debounceTimers.delete(filePath);
      void this.process(filePath);
    }, 500);
    this.debounceTimers.set(filePath, timer);
  }

  private async process(filePath: string): Promise<void> {
    try {
      await indexFile(getDb(), filePath);
      for (const fn of this.onChangeListeners) fn(filePath);
    } catch (err) {
      console.warn(`[watcher] process failed for ${filePath}:`, err);
    }
  }

  private handleDelete(filePath: string): void {
    const db = getDb();
    try {
      const row = db
        .prepare<[string], { project_id: number }>(
          "SELECT project_id FROM sessions WHERE file_path = ?",
        )
        .get(filePath);
      db.prepare(
        "UPDATE sessions SET deleted_at = strftime('%s','now') * 1000 WHERE file_path = ?",
      ).run(filePath);
      db.prepare("DELETE FROM index_state WHERE file_path = ?").run(filePath);
      if (row) refreshProjectStats(db, row.project_id);
      for (const fn of this.onChangeListeners) fn(filePath);
    } catch (err) {
      console.warn(`[watcher] delete failed for ${filePath}:`, err);
    }
  }

  /** Sweep the filesystem and re-index any file whose mtime has drifted from index_state. */
  private async reconcile(): Promise<void> {
    const db = getDb();
    try {
      const files = walkClaudeProjects();
      for (const path of files) {
        let stat;
        try {
          stat = statSync(path);
        } catch {
          continue;
        }
        const mtimeMs = Math.floor(stat.mtimeMs);
        const state = getIndexState(path);
        if (!state || state.mtime_ms !== mtimeMs || state.size_bytes !== stat.size) {
          await indexFile(db, path);
          for (const fn of this.onChangeListeners) fn(path);
        }
      }
    } catch (err) {
      console.warn("[watcher] reconcile failed:", err);
    }
  }
}
