import { homedir } from "node:os";
import { join, relative, sep, isAbsolute } from "node:path";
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
export function parseSessionPath(
  absPath: string,
): { machine: string; segments: string[]; complete: boolean } | null {
  const rel = relative(watchRoot(), absPath);
  if (rel === "") return { machine: "", segments: [], complete: false };
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  const segs = rel.split(sep);
  if (CLAUDE_MACHINES_DIR) {
    if (segs[0].startsWith(".")) return null;
    if (segs.length === 1) return { machine: segs[0], segments: segs, complete: false };
    if (hasNestedProjects(segs[0])) {
      if (segs[1] !== "projects" || segs.length > 4) return null;
      const complete = segs.length === 4 && segs[3].endsWith(".jsonl");
      return { machine: segs[0], segments: segs, complete };
    }
    if (segs.length > 3) return null;
    const complete = segs.length === 3 && segs[2].endsWith(".jsonl");
    return { machine: segs[0], segments: segs, complete };
  }
  if (segs.length > 2) return null;
  const complete = segs.length === 2 && segs[1].endsWith(".jsonl");
  return { machine: LOCAL_MACHINE, segments: segs, complete };
}

/** Machine name a session file belongs to. */
export function machineForFile(absPath: string): string {
  const parsed = parseSessionPath(absPath);
  return parsed?.machine || LOCAL_MACHINE;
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
