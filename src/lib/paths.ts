import { homedir } from "node:os";
import { join, dirname, relative, sep, isAbsolute, delimiter } from "node:path";
import { mkdirSync, readdirSync, existsSync } from "node:fs";

/** Root of Claude Code's user data. */
export const CLAUDE_HOME = join(homedir(), ".claude");

/** Root folder where Claude Code stores per-project JSONL sessions. */
export const CLAUDE_PROJECTS = join(CLAUDE_HOME, "projects");

/**
 * Optional multi-machine mode. When set, each immediate subdirectory of this
 * folder is one machine (the subdirectory name becomes the machine name) and
 * ~/.claude/projects is NOT read. Two layouts are accepted per machine:
 *   <dir>/<machine>/projects/<encoded-cwd>/*.jsonl   (a synced ~/.claude)
 *   <dir>/<machine>/<encoded-cwd>/*.jsonl            (a synced ~/.claude/projects)
 * A machine folder containing a `projects/` directory uses the first layout.
 */
export const CLAUDE_MACHINES_DIR: string | null =
  process.env.CLAUDE_MACHINES_DIR?.trim() || null;

/** Machine name used for sessions in single-machine (default) mode. */
export const LOCAL_MACHINE = "local";

export interface ProjectsSource {
  machine: string;
  /** Absolute path to a `projects/` folder containing `<encoded-cwd>/*.jsonl`. */
  projectsDir: string;
}

/**
 * Every `projects/` folder to index. Re-evaluated on each call so a machine
 * folder that appears after startup is picked up by the next reconcile pass.
 */
export function listProjectSources(): ProjectsSource[] {
  if (!CLAUDE_MACHINES_DIR) {
    return [{ machine: LOCAL_MACHINE, projectsDir: CLAUDE_PROJECTS }];
  }
  let names: string[];
  try {
    names = readdirSync(CLAUDE_MACHINES_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
  const root = CLAUDE_MACHINES_DIR;
  return names.map((machine) => ({
    machine,
    projectsDir: hasNestedProjects(machine) ? join(root, machine, "projects") : join(root, machine),
  }));
}

/** True when <machines dir>/<machine>/projects exists (synced ~/.claude layout). */
function hasNestedProjects(machine: string): boolean {
  return CLAUDE_MACHINES_DIR != null && existsSync(join(CLAUDE_MACHINES_DIR, machine, "projects"));
}

/** Root directory the file watcher should observe. */
export function watchRoot(): string {
  return CLAUDE_MACHINES_DIR ?? CLAUDE_PROJECTS;
}

/**
 * Parse a path under watchRoot() into its parts, or null if it isn't (or
 * can't lead to) a top-level session JSONL. Shape:
 *   single-machine: <encoded-cwd>/<id>.jsonl
 *   multi-machine:  <machine>/projects/<encoded-cwd>/<id>.jsonl
 *               or  <machine>/<encoded-cwd>/<id>.jsonl
 */
export function parseSessionPath(absPath: string): {
  machine: string;
  segments: string[];
  complete: boolean;
  /** Path is a session's `<id>/archived.json` sidecar (see archiveSidecarPath). */
  archiveSidecar: boolean;
} | null {
  const rel = relative(watchRoot(), absPath);
  if (rel === "") return { machine: "", segments: [], complete: false, archiveSidecar: false };
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  const segs = rel.split(sep);
  let machine = LOCAL_MACHINE;
  // Number of leading segments before the <encoded-cwd> folder.
  let base = 0;
  if (CLAUDE_MACHINES_DIR) {
    if (segs[0].startsWith(".")) return null;
    machine = segs[0];
    if (segs.length === 1) return { machine, segments: segs, complete: false, archiveSidecar: false };
    if (hasNestedProjects(segs[0])) {
      if (segs[1] !== "projects") return null;
      base = 2;
    } else {
      base = 1;
    }
  }
  // Below <encoded-cwd>: either <id>.jsonl, or the <id>/ sidecar folder whose
  // only interesting child is archived.json (subagents/, tool-results/ etc.
  // are pruned).
  const depth = segs.length - base;
  if (depth > 3) return null;
  if (depth === 3 && segs[segs.length - 1] !== ARCHIVE_SIDECAR) return null;
  const complete = depth === 2 && segs[segs.length - 1].endsWith(".jsonl");
  return { machine, segments: segs, complete, archiveSidecar: depth === 3 };
}

/** File Claude Code writes next to a session when it's archived in the UI. */
export const ARCHIVE_SIDECAR = "archived.json";

/** `<project>/<id>.jsonl` → `<project>/<id>/archived.json` */
export function archiveSidecarPath(sessionFile: string): string {
  return join(sessionFile.replace(/\.jsonl$/, ""), ARCHIVE_SIDECAR);
}

/** `<project>/<id>/archived.json` → `<project>/<id>.jsonl` */
export function sessionFileForArchiveSidecar(sidecar: string): string {
  return `${dirname(sidecar)}.jsonl`;
}

/** Machine name a session file belongs to. */
export function machineForFile(absPath: string): string {
  const parsed = parseSessionPath(absPath);
  return parsed?.machine || LOCAL_MACHINE;
}

/**
 * VS Code global-state DBs (state.vscdb) to read the Claude Code extension's
 * archived-session list from. VS Code stores it on the machine running the
 * VS Code UI (even for Remote-SSH), so it has to be synced in:
 *   - multi-machine: any `*.vscdb` file directly inside a machine folder,
 *     e.g. $CLAUDE_MACHINES_DIR/<machine>/state.vscdb
 *   - single-machine: this machine's VS Code / VS Code Insiders install
 *   - plus any paths in $VSCODE_STATE_DBS (separated by the OS path delimiter)
 */
export function listVscodeStateDbs(): string[] {
  const out: string[] = [];
  if (CLAUDE_MACHINES_DIR) {
    for (const { machine } of listProjectSources()) {
      const dir = join(CLAUDE_MACHINES_DIR, machine);
      try {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          if (e.isFile() && e.name.endsWith(".vscdb")) out.push(join(dir, e.name));
        }
      } catch {
        /* machine folder vanished */
      }
    }
  } else {
    const userDirs =
      process.platform === "darwin"
        ? [join(homedir(), "Library", "Application Support")]
        : process.platform === "win32"
          ? [process.env.APPDATA ?? join(homedir(), "AppData", "Roaming")]
          : [process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config")];
    for (const base of userDirs) {
      for (const app of ["Code", "Code - Insiders"]) {
        const p = join(base, app, "User", "globalStorage", "state.vscdb");
        if (existsSync(p)) out.push(p);
      }
    }
  }
  for (const p of (process.env.VSCODE_STATE_DBS ?? "").split(delimiter)) {
    if (p.trim() && !out.includes(p.trim())) out.push(p.trim());
  }
  return out;
}

/** Our app's data directory. */
export const APP_HOME = join(homedir(), ".claude-code-sessions");
export const APP_DB_PATH = join(APP_HOME, "index.db");
export const APP_MODELS_DIR = join(APP_HOME, "models");
export const APP_LOGS_DIR = join(APP_HOME, "logs");

/** launchd plist path. */
export const LAUNCHD_LABEL = "com.claude-code-sessions";
export const LAUNCHD_PLIST_PATH = join(
  homedir(),
  "Library",
  "LaunchAgents",
  `${LAUNCHD_LABEL}.plist`,
);

export function ensureAppDirs(): void {
  for (const dir of [APP_HOME, APP_MODELS_DIR, APP_LOGS_DIR]) {
    mkdirSync(dir, { recursive: true });
  }
}
