import type Database from "better-sqlite3";
import { getDb, VEC_DIMENSION } from "@/lib/db/client";
import type {
  SessionAggregate,
  SessionRow,
  ProjectRow,
  AppStats,
} from "@/lib/types";
import { computeContextPct } from "@/lib/models/context-windows";
import { displayNameForPath } from "@/lib/indexer/encode-path";

interface SessionDbRow {
  id: string;
  project_id: number;
  machine: string;
  file_path: string;
  cwd: string | null;
  git_branch: string | null;
  first_ts: number | null;
  last_ts: number | null;
  message_count: number;
  user_message_count: number;
  models: string;
  primary_model: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_create_tokens: number;
  cache_read_tokens: number;
  last_input_tokens: number | null;
  last_cache_create_tokens: number | null;
  last_cache_read_tokens: number | null;
  first_user_prompt: string | null;
  last_user_prompt: string | null;
  gist: string | null;
  has_subagents: number;
  archived: number;
  archived_at: number | null;
  project_name: string;
  project_path: string;
}

function rowToSession(row: SessionDbRow): SessionRow {
  const ctx = computeContextPct(row.primary_model, {
    lastInputTokens: row.last_input_tokens,
    lastCacheCreateTokens: row.last_cache_create_tokens,
    lastCacheReadTokens: row.last_cache_read_tokens,
  });
  let models: string[] = [];
  try {
    models = JSON.parse(row.models) as string[];
  } catch {
    models = [];
  }
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
    projectPath: row.project_path,
    machine: row.machine,
    cwd: row.cwd,
    gitBranch: row.git_branch,
    firstTs: row.first_ts,
    lastTs: row.last_ts,
    messageCount: row.message_count,
    userMessageCount: row.user_message_count,
    primaryModel: row.primary_model,
    models,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cacheCreateTokens: row.cache_create_tokens,
    cacheReadTokens: row.cache_read_tokens,
    lastInputTokens: row.last_input_tokens,
    lastCacheCreateTokens: row.last_cache_create_tokens,
    lastCacheReadTokens: row.last_cache_read_tokens,
    firstUserPrompt: row.first_user_prompt,
    lastUserPrompt: row.last_user_prompt,
    gist: row.gist,
    hasSubagents: row.has_subagents === 1,
    archived: row.archived === 1,
    archivedAt: row.archived_at,
    contextPct: ctx.pct,
    contextTokens: ctx.used,
    contextWindow: ctx.window,
  };
}

/**
 * Archived = Claude Code's <id>/archived.json sidecar (sessions.archived) or
 * the VS Code extension's archived list (vscode_archived, see vscode-archive.ts).
 */
const ARCHIVED_SQL = `(s.archived = 1 OR s.id IN (SELECT session_id FROM vscode_archived))`;

const SESSION_COLUMNS = `
  s.id, s.project_id, s.machine, s.file_path, s.cwd, s.git_branch,
  s.first_ts, s.last_ts, s.message_count, s.user_message_count,
  s.models, s.primary_model,
  s.input_tokens, s.output_tokens, s.cache_create_tokens, s.cache_read_tokens,
  s.last_input_tokens, s.last_cache_create_tokens, s.last_cache_read_tokens,
  s.first_user_prompt, s.last_user_prompt, s.gist, s.has_subagents,
  ${ARCHIVED_SQL} AS archived, s.archived_at,
  p.display_name AS project_name, p.decoded_path AS project_path
`;

/**
 * SQL fragment restricting rows to one machine. Always paired with a
 * `machine` bind param (null = all machines) so statements keep one shape.
 */
function machineSql(alias?: string): string {
  const col = alias ? `${alias}.machine` : "machine";
  return `(@machine IS NULL OR ${col} = @machine)`;
}

// ---------- Project upsert ----------

export function upsertProject(
  db: Database.Database,
  encodedPath: string,
  decodedPath: string,
): number {
  const existing = db
    .prepare<{ encoded: string }, { id: number }>(
      "SELECT id FROM projects WHERE encoded_path = @encoded",
    )
    .get({ encoded: encodedPath });
  if (existing) return existing.id;
  const stmt = db.prepare<[string, string, string]>(
    "INSERT INTO projects (encoded_path, decoded_path, display_name) VALUES (?, ?, ?)",
  );
  const info = stmt.run(encodedPath, decodedPath, displayNameForPath(decodedPath));
  return Number(info.lastInsertRowid);
}

// ---------- Session upsert ----------

const UPSERT_SESSION_SQL = `
  INSERT INTO sessions (
    id, project_id, machine, file_path, cwd, git_branch, version,
    first_ts, last_ts, message_count, user_message_count,
    models, primary_model,
    input_tokens, output_tokens, cache_create_tokens, cache_read_tokens,
    last_input_tokens, last_cache_create_tokens, last_cache_read_tokens,
    first_user_prompt, last_user_prompt, gist, duration_ms,
    has_subagents, archived, archived_at,
    updated_at
  ) VALUES (
    @id, @project_id, @machine, @file_path, @cwd, @git_branch, @version,
    @first_ts, @last_ts, @message_count, @user_message_count,
    @models, @primary_model,
    @input_tokens, @output_tokens, @cache_create_tokens, @cache_read_tokens,
    @last_input_tokens, @last_cache_create_tokens, @last_cache_read_tokens,
    @first_user_prompt, @last_user_prompt, @gist, @duration_ms,
    @has_subagents, @archived, @archived_at,
    strftime('%s','now') * 1000
  )
  ON CONFLICT(id) DO UPDATE SET
    project_id = excluded.project_id,
    machine = excluded.machine,
    file_path = excluded.file_path,
    cwd = excluded.cwd,
    git_branch = excluded.git_branch,
    version = excluded.version,
    first_ts = excluded.first_ts,
    last_ts = excluded.last_ts,
    message_count = excluded.message_count,
    user_message_count = excluded.user_message_count,
    models = excluded.models,
    primary_model = excluded.primary_model,
    input_tokens = excluded.input_tokens,
    output_tokens = excluded.output_tokens,
    cache_create_tokens = excluded.cache_create_tokens,
    cache_read_tokens = excluded.cache_read_tokens,
    last_input_tokens = excluded.last_input_tokens,
    last_cache_create_tokens = excluded.last_cache_create_tokens,
    last_cache_read_tokens = excluded.last_cache_read_tokens,
    first_user_prompt = excluded.first_user_prompt,
    last_user_prompt = excluded.last_user_prompt,
    gist = excluded.gist,
    duration_ms = excluded.duration_ms,
    has_subagents = excluded.has_subagents,
    archived = excluded.archived,
    archived_at = excluded.archived_at,
    deleted_at = NULL,
    updated_at = excluded.updated_at
`;

const UPSERT_FTS_SQL = `
  INSERT INTO sessions_fts (session_id, gist, first_user_prompt, last_user_prompt, cwd, git_branch)
  VALUES (?, ?, ?, ?, ?, ?)
`;
const DELETE_FTS_SQL = `DELETE FROM sessions_fts WHERE session_id = ?`;

const UPSERT_MESSAGES_FTS_SQL = `
  INSERT INTO messages_fts (session_id, content) VALUES (?, ?)
`;
const DELETE_MESSAGES_FTS_SQL = `DELETE FROM messages_fts WHERE session_id = ?`;

export function upsertSession(
  db: Database.Database,
  agg: SessionAggregate,
  projectId: number,
  machine: string,
): void {
  db.prepare(UPSERT_SESSION_SQL).run({
    id: agg.sessionId,
    project_id: projectId,
    machine,
    file_path: agg.filePath,
    cwd: agg.cwd,
    git_branch: agg.gitBranch,
    version: agg.version,
    first_ts: agg.firstTs,
    last_ts: agg.lastTs,
    message_count: agg.messageCount,
    user_message_count: agg.userMessageCount,
    models: JSON.stringify(agg.models),
    primary_model: agg.primaryModel,
    input_tokens: agg.inputTokens,
    output_tokens: agg.outputTokens,
    cache_create_tokens: agg.cacheCreateTokens,
    cache_read_tokens: agg.cacheReadTokens,
    last_input_tokens: agg.lastInputTokens,
    last_cache_create_tokens: agg.lastCacheCreateTokens,
    last_cache_read_tokens: agg.lastCacheReadTokens,
    first_user_prompt: agg.firstUserPrompt,
    last_user_prompt: agg.lastUserPrompt,
    gist: agg.gist,
    duration_ms: agg.durationMs,
    has_subagents: agg.hasSubagents ? 1 : 0,
    archived: agg.archived ? 1 : 0,
    archived_at: agg.archivedAt,
  });

  // Rebuild FTS row
  db.prepare(DELETE_FTS_SQL).run(agg.sessionId);
  db.prepare(UPSERT_FTS_SQL).run(
    agg.sessionId,
    agg.gist ?? "",
    agg.firstUserPrompt ?? "",
    agg.lastUserPrompt ?? "",
    agg.cwd ?? "",
    agg.gitBranch ?? "",
  );

  // Rebuild full-message FTS row
  db.prepare(DELETE_MESSAGES_FTS_SQL).run(agg.sessionId);
  if (agg.allMessageText) {
    db.prepare(UPSERT_MESSAGES_FTS_SQL).run(agg.sessionId, agg.allMessageText);
  }
}

// ---------- Project session count recompute ----------

export function refreshProjectStats(db: Database.Database, projectId: number): void {
  db.prepare(
    `UPDATE projects SET
       session_count = (SELECT COUNT(*) FROM sessions WHERE project_id = @pid AND deleted_at IS NULL),
       last_active_at = (SELECT MAX(last_ts) FROM sessions WHERE project_id = @pid AND deleted_at IS NULL)
     WHERE id = @pid`,
  ).run({ pid: projectId });
}

// ---------- Prune sessions whose JSONL is gone ----------

/**
 * Soft-delete sessions (and drop index_state rows) whose file path is not in
 * `present`. Used after a full backfill to clear out deleted files and paths
 * left over from a previous source configuration.
 */
export function pruneMissingFiles(db: Database.Database, present: Set<string>): number {
  const live = db
    .prepare<[], { file_path: string; project_id: number }>(
      "SELECT file_path, project_id FROM sessions WHERE deleted_at IS NULL",
    )
    .all()
    .filter((r) => !present.has(r.file_path));
  const stale = db
    .prepare<[], { file_path: string }>("SELECT file_path FROM index_state")
    .all()
    .filter((r) => !present.has(r.file_path));
  if (live.length === 0 && stale.length === 0) return 0;

  const markDeleted = db.prepare<[string]>(
    "UPDATE sessions SET deleted_at = strftime('%s','now') * 1000 WHERE file_path = ?",
  );
  const dropState = db.prepare<[string]>("DELETE FROM index_state WHERE file_path = ?");
  db.transaction(() => {
    for (const r of live) markDeleted.run(r.file_path);
    for (const r of stale) dropState.run(r.file_path);
    for (const pid of new Set(live.map((r) => r.project_id))) refreshProjectStats(db, pid);
  })();
  return live.length;
}

// ---------- Machines ----------

export interface MachineCountRow {
  machine: string;
  sessionCount: number;
  lastActiveAt: number | null;
}

export function listMachineCounts(): MachineCountRow[] {
  return getDb()
    .prepare<[], { machine: string; n: number; last_ts: number | null }>(
      `SELECT machine, COUNT(*) AS n, MAX(last_ts) AS last_ts
       FROM sessions WHERE deleted_at IS NULL
       GROUP BY machine ORDER BY machine`,
    )
    .all()
    .map((r) => ({ machine: r.machine, sessionCount: r.n, lastActiveAt: r.last_ts }));
}

// ---------- List + filter sessions ----------

export interface ListSessionOpts {
  projectId?: number;
  /** Restrict to one machine; omit/null for all machines. */
  machine?: string | null;
  dateFrom?: number;
  dateTo?: number;
  model?: string;
  hasGitBranch?: boolean;
  hasSubagents?: boolean;
  /** true = only archived, false = only non-archived, undefined = both. */
  archived?: boolean;
  limit?: number;
  offset?: number;
}

export function listSessions(opts: ListSessionOpts = {}): SessionRow[] {
  const db = getDb();
  const clauses: string[] = ["s.deleted_at IS NULL"];
  const params: Record<string, unknown> = {};
  if (opts.machine) {
    clauses.push("s.machine = @machine");
    params.machine = opts.machine;
  }
  if (opts.projectId != null) {
    clauses.push("s.project_id = @projectId");
    params.projectId = opts.projectId;
  }
  if (opts.dateFrom != null) {
    clauses.push("s.last_ts >= @dateFrom");
    params.dateFrom = opts.dateFrom;
  }
  if (opts.dateTo != null) {
    clauses.push("s.last_ts <= @dateTo");
    params.dateTo = opts.dateTo;
  }
  if (opts.model) {
    clauses.push("s.primary_model = @model");
    params.model = opts.model;
  }
  if (opts.hasGitBranch === true) {
    clauses.push("s.git_branch IS NOT NULL AND s.git_branch != ''");
  }
  if (opts.hasSubagents === true) {
    clauses.push("s.has_subagents = 1");
  }
  if (opts.archived != null) {
    clauses.push(opts.archived ? ARCHIVED_SQL : `NOT ${ARCHIVED_SQL}`);
  }
  params.limit = opts.limit ?? 100;
  params.offset = opts.offset ?? 0;

  const sql = `
    SELECT ${SESSION_COLUMNS}
    FROM sessions s
    JOIN projects p ON p.id = s.project_id
    WHERE ${clauses.join(" AND ")}
    ORDER BY s.last_ts DESC
    LIMIT @limit OFFSET @offset
  `;
  const rows = db.prepare<Record<string, unknown>, SessionDbRow>(sql).all(params);
  return rows.map(rowToSession);
}

export function getSession(id: string): SessionRow | null {
  const db = getDb();
  const row = db
    .prepare<{ id: string }, SessionDbRow>(
      `SELECT ${SESSION_COLUMNS}
       FROM sessions s JOIN projects p ON p.id = s.project_id
       WHERE s.id = @id AND s.deleted_at IS NULL`,
    )
    .get({ id });
  return row ? rowToSession(row) : null;
}

// ---------- Projects ----------

/**
 * Projects with session counts. Projects are shared across machines (keyed by
 * encoded cwd), so counts are computed from sessions to honor the machine
 * filter. With a machine filter, projects with no sessions there are omitted.
 */
export function listProjects(machine: string | null = null): ProjectRow[] {
  const db = getDb();
  const rows = db
    .prepare<
      { machine: string | null },
      {
        id: number;
        encoded_path: string;
        decoded_path: string;
        display_name: string;
        session_count: number;
        last_active_at: number | null;
      }
    >(
      `SELECT p.id, p.encoded_path, p.decoded_path, p.display_name,
              COUNT(s.id) AS session_count, MAX(s.last_ts) AS last_active_at
       FROM projects p
       LEFT JOIN sessions s
         ON s.project_id = p.id AND s.deleted_at IS NULL AND ${machineSql("s")}
       GROUP BY p.id
       HAVING @machine IS NULL OR COUNT(s.id) > 0
       ORDER BY last_active_at DESC NULLS LAST`,
    )
    .all({ machine });
  return rows.map((r) => ({
    id: r.id,
    encodedPath: r.encoded_path,
    decodedPath: r.decoded_path,
    displayName: r.display_name,
    sessionCount: r.session_count,
    lastActiveAt: r.last_active_at,
  }));
}

// ---------- Stats ----------

export function getAppStats(machine: string | null = null): AppStats {
  const db = getDb();
  const m = { machine };
  const totals = db
    .prepare<
      { machine: string | null },
      {
        total_sessions: number;
        total_input: number;
        total_output: number;
        total_cache_read: number;
        total_cache_create: number;
        earliest_ts: number | null;
      }
    >(
      `SELECT
         COUNT(*) AS total_sessions,
         COALESCE(SUM(input_tokens),0) AS total_input,
         COALESCE(SUM(output_tokens),0) AS total_output,
         COALESCE(SUM(cache_read_tokens),0) AS total_cache_read,
         COALESCE(SUM(cache_create_tokens),0) AS total_cache_create,
         MIN(first_ts) AS earliest_ts
       FROM sessions WHERE deleted_at IS NULL AND ${machineSql()}`,
    )
    .get(m) ?? {
    total_sessions: 0,
    total_input: 0,
    total_output: 0,
    total_cache_read: 0,
    total_cache_create: 0,
    earliest_ts: null,
  };

  const projectCount = db
    .prepare<{ machine: string | null }, { n: number }>(
      machine
        ? `SELECT COUNT(DISTINCT project_id) AS n FROM sessions
           WHERE deleted_at IS NULL AND machine = @machine`
        : "SELECT COUNT(*) AS n FROM projects WHERE @machine IS NULL",
    )
    .get(m)?.n ?? 0;

  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const active24 = db
    .prepare<{ cutoff: number; machine: string | null }, { n: number }>(
      `SELECT COUNT(*) AS n FROM sessions
       WHERE last_ts >= @cutoff AND deleted_at IS NULL AND ${machineSql()}`,
    )
    .get({ cutoff, machine })?.n ?? 0;

  const mostActive = db
    .prepare<
      { machine: string | null },
      { display_name: string; n: number }
    >(
      `SELECT p.display_name, COUNT(*) AS n
       FROM sessions s JOIN projects p ON p.id = s.project_id
       WHERE s.deleted_at IS NULL AND ${machineSql("s")}
       GROUP BY p.id
       ORDER BY n DESC LIMIT 1`,
    )
    .get(m);

  // Approximate avg context % — pick the last usage of each session relative to opus default
  const avgRow = db
    .prepare<{ machine: string | null }, { avg_used: number | null }>(
      `SELECT AVG(
         COALESCE(last_input_tokens,0) +
         COALESCE(last_cache_create_tokens,0) +
         COALESCE(last_cache_read_tokens,0)
       ) AS avg_used
       FROM sessions
       WHERE deleted_at IS NULL AND last_input_tokens IS NOT NULL AND ${machineSql()}`,
    )
    .get(m);
  const avgContextPct =
    avgRow?.avg_used != null ? Math.min(100, (avgRow.avg_used / 200_000) * 100) : null;

  return {
    totalSessions: totals.total_sessions,
    totalProjects: projectCount,
    totalInputTokens: totals.total_input,
    totalOutputTokens: totals.total_output,
    totalCacheReadTokens: totals.total_cache_read,
    totalCacheCreateTokens: totals.total_cache_create,
    activeLast24h: active24,
    mostActiveProject: mostActive ? { name: mostActive.display_name, count: mostActive.n } : null,
    avgContextPct,
    earliestSessionTs: totals.earliest_ts ?? null,
  };
}

// ---------- Token usage by time period ----------

export function getTokenUsageByPeriod(
  machine: string | null = null,
): import("@/lib/types").TokenPeriodStats[] {
  const db = getDb();
  const now = Date.now();
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();

  const startOfYesterday = new Date(startOfToday);
  startOfYesterday.setDate(startOfYesterday.getDate() - 1);
  const yesterdayMs = startOfYesterday.getTime();

  const startOfMonth = new Date(startOfToday);
  startOfMonth.setDate(1);
  const monthMs = startOfMonth.getTime();

  const past30Ms = now - 30 * 24 * 60 * 60 * 1000;
  const past7Ms = now - 7 * 24 * 60 * 60 * 1000;

  const periods = [
    { label: "Today", from: todayMs, to: now },
    { label: "Yesterday", from: yesterdayMs, to: todayMs },
    { label: "Past 7 days", from: past7Ms, to: now },
    { label: "Month to date", from: monthMs, to: now },
    { label: "Past 30 days", from: past30Ms, to: now },
  ];

  const stmt = db.prepare<
    { from_ts: number; to_ts: number; machine: string | null },
    {
      input_tokens: number;
      output_tokens: number;
      cache_read_tokens: number;
      cache_create_tokens: number;
      session_count: number;
    }
  >(
    `SELECT
       COALESCE(SUM(input_tokens), 0) AS input_tokens,
       COALESCE(SUM(output_tokens), 0) AS output_tokens,
       COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
       COALESCE(SUM(cache_create_tokens), 0) AS cache_create_tokens,
       COUNT(*) AS session_count
     FROM sessions
     WHERE deleted_at IS NULL AND ${machineSql()}
       AND last_ts >= @from_ts AND last_ts < @to_ts`,
  );

  return periods.map((p) => {
    const row = stmt.get({ from_ts: p.from, to_ts: p.to, machine }) ?? {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_create_tokens: 0,
      session_count: 0,
    };
    return {
      label: p.label,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      cacheReadTokens: row.cache_read_tokens,
      cacheCreateTokens: row.cache_create_tokens,
      sessionCount: row.session_count,
    };
  });
}

// ---------- Keyword search (FTS5) ----------

export function keywordSearch(
  query: string,
  limit = 50,
  machine: string | null = null,
): SessionRow[] {
  const db = getDb();
  const cleaned = sanitizeFtsQuery(query);
  if (!cleaned) return [];
  // Search both indexes and pick the better (lower) rank per session. The
  // sessions_fts rank uses BM25 weights that already favor the gist + prompts;
  // hits that come only from messages_fts get a constant penalty so a
  // first/last prompt match still outranks a mid-conversation match.
  const MESSAGES_RANK_PENALTY = 2.0;
  const sql = `
    WITH hits AS (
      SELECT session_id,
             bm25(sessions_fts, 10.0, 5.0, 5.0, 1.0, 1.0) AS rank
      FROM sessions_fts
      WHERE sessions_fts MATCH @q
      UNION ALL
      SELECT session_id,
             bm25(messages_fts) + ${MESSAGES_RANK_PENALTY} AS rank
      FROM messages_fts
      WHERE messages_fts MATCH @q
    )
    SELECT ${SESSION_COLUMNS}, MIN(h.rank) AS rank
    FROM hits h
    JOIN sessions s ON s.id = h.session_id
    JOIN projects p ON p.id = s.project_id
    WHERE s.deleted_at IS NULL AND ${machineSql("s")}
    GROUP BY s.id
    ORDER BY rank
    LIMIT @limit
  `;
  const rows = db
    .prepare<
      { q: string; limit: number; machine: string | null },
      SessionDbRow & { rank: number }
    >(sql)
    .all({ q: cleaned, limit, machine });
  return rows.map(rowToSession);
}

function sanitizeFtsQuery(query: string): string {
  // FTS5's unicode tokenizer splits indexed content on punctuation, so we mirror
  // that here: treat every non-alphanumeric character as a token separator. This
  // keeps letters/numbers (including non-ASCII, e.g. "café") and discards FTS5
  // operators and punctuation. Previously only a handful of chars were stripped,
  // so input like "foo,bar" / "a:b" / "x.y" reached FTS5 as a bareword token and
  // threw "fts5: syntax error near ...".
  const cleaned = query.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  if (!cleaned) return "";
  // Wrap each token as a prefix match so partial words still hit (e.g. "auth" -> "auth*")
  return cleaned
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => `${t}*`)
    .join(" ");
}

// ---------- Semantic search (sqlite-vec) ----------

export function semanticSearch(
  embedding: Float32Array,
  limit = 50,
  machine: string | null = null,
): SessionRow[] {
  const db = getDb();
  // KNN runs before the machine filter, so over-fetch neighbours when
  // filtering to keep roughly `limit` results.
  const k = machine ? Math.min(1000, limit * 5) : limit;
  try {
    const sql = `
      SELECT ${SESSION_COLUMNS}, v.distance
      FROM sessions_vec v
      JOIN sessions s ON s.id = v.session_id
      JOIN projects p ON p.id = s.project_id
      WHERE v.embedding MATCH ? AND k = ?
        AND s.deleted_at IS NULL AND (? IS NULL OR s.machine = ?)
      ORDER BY v.distance
      LIMIT ?
    `;
    const rows = db
      .prepare<
        [Buffer, number, string | null, string | null, number],
        SessionDbRow & { distance: number }
      >(sql)
      .all(Buffer.from(embedding.buffer), k, machine, machine, limit);
    return rows.map(rowToSession);
  } catch (err) {
    console.warn("[semanticSearch] failed, vec table may be unavailable:", err);
    return [];
  }
}

// ---------- Index state ----------

export interface IndexStateRow {
  file_path: string;
  inode: number | null;
  size_bytes: number | null;
  byte_offset: number;
  tentative_offset: number | null;
  mtime_ms: number | null;
  last_indexed_at: number | null;
  error: string | null;
}

export function getIndexState(filePath: string): IndexStateRow | undefined {
  const db = getDb();
  return db
    .prepare<{ path: string }, IndexStateRow>(
      "SELECT * FROM index_state WHERE file_path = @path",
    )
    .get({ path: filePath });
}

export function upsertIndexState(row: IndexStateRow): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO index_state (file_path, inode, size_bytes, byte_offset, tentative_offset, mtime_ms, last_indexed_at, error)
     VALUES (@file_path, @inode, @size_bytes, @byte_offset, @tentative_offset, @mtime_ms, @last_indexed_at, @error)
     ON CONFLICT(file_path) DO UPDATE SET
       inode = excluded.inode,
       size_bytes = excluded.size_bytes,
       byte_offset = excluded.byte_offset,
       tentative_offset = excluded.tentative_offset,
       mtime_ms = excluded.mtime_ms,
       last_indexed_at = excluded.last_indexed_at,
       error = excluded.error`,
  ).run(row);
}

export function countIndexedFiles(): number {
  return (
    getDb()
      .prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM index_state WHERE error IS NULL")
      .get()?.n ?? 0
  );
}

/** Archived sessions across all machines (drives live UI refresh). */
export function countArchivedSessions(): number {
  return (
    getDb()
      .prepare<[], { n: number }>(
        `SELECT COUNT(*) AS n FROM sessions s WHERE s.deleted_at IS NULL AND ${ARCHIVED_SQL}`,
      )
      .get()?.n ?? 0
  );
}

export function countSessions(): number {
  return (
    getDb()
      .prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM sessions WHERE deleted_at IS NULL")
      .get()?.n ?? 0
  );
}

// ---------- app_meta helpers ----------

export function getMeta(key: string): string | null {
  return (
    getDb()
      .prepare<{ key: string }, { value: string }>("SELECT value FROM app_meta WHERE key = @key")
      .get({ key })?.value ?? null
  );
}
export function setMeta(key: string, value: string): void {
  getDb()
    .prepare<[string, string]>("INSERT OR REPLACE INTO app_meta VALUES (?, ?)")
    .run(key, value);
}

// ---------- Analytics ----------

const PRICING = {
  input: 15,        // $15/M
  output: 75,       // $75/M
  cacheRead: 1.5,   // $1.50/M
  cacheWrite: 18.75, // $18.75/M
};

function estimateCostFromTokens(input: number, output: number, cacheRead: number, cacheCreate: number): number {
  return (
    (input / 1_000_000) * PRICING.input +
    (output / 1_000_000) * PRICING.output +
    (cacheRead / 1_000_000) * PRICING.cacheRead +
    (cacheCreate / 1_000_000) * PRICING.cacheWrite
  );
}

export function getAnalytics(
  machine: string | null = null,
): import("@/lib/types").AnalyticsData {
  const db = getDb();
  const m = { machine };
  const ms = machineSql();
  const mss = machineSql("s");

  // --- Overview ---
  const totals = db.prepare<{ machine: string | null }, {
    total_sessions: number;
    total_input: number;
    total_output: number;
    total_cache_read: number;
    total_cache_create: number;
    earliest_ts: number | null;
    latest_ts: number | null;
    total_duration: number | null;
    avg_duration: number | null;
    median_duration: number | null;
    avg_messages: number;
    avg_user_messages: number;
  }>(`
    SELECT
      COUNT(*) AS total_sessions,
      COALESCE(SUM(input_tokens), 0) AS total_input,
      COALESCE(SUM(output_tokens), 0) AS total_output,
      COALESCE(SUM(cache_read_tokens), 0) AS total_cache_read,
      COALESCE(SUM(cache_create_tokens), 0) AS total_cache_create,
      MIN(first_ts) AS earliest_ts,
      MAX(last_ts) AS latest_ts,
      SUM(duration_ms) AS total_duration,
      AVG(CASE WHEN duration_ms > 0 THEN duration_ms END) AS avg_duration,
      0 AS median_duration,
      AVG(message_count) AS avg_messages,
      AVG(user_message_count) AS avg_user_messages
    FROM sessions WHERE deleted_at IS NULL AND ${ms}
  `).get(m)!;

  // Median duration (separate query)
  const medianRow = db.prepare<{ machine: string | null }, { median: number | null }>(`
    SELECT duration_ms AS median FROM sessions
    WHERE deleted_at IS NULL AND duration_ms > 0 AND ${ms}
    ORDER BY duration_ms
    LIMIT 1 OFFSET (
      SELECT COUNT(*) / 2 FROM sessions WHERE deleted_at IS NULL AND duration_ms > 0 AND ${ms}
    )
  `).get(m);

  const totalTokens = totals.total_input + totals.total_output + totals.total_cache_read;
  const totalCost = estimateCostFromTokens(totals.total_input, totals.total_output, totals.total_cache_read, totals.total_cache_create);

  // Active days (distinct dates with sessions)
  const activeDaysRow = db.prepare<{ machine: string | null }, { days: number }>(`
    SELECT COUNT(DISTINCT date(first_ts / 1000, 'unixepoch', 'localtime')) AS days
    FROM sessions WHERE deleted_at IS NULL AND first_ts IS NOT NULL AND ${ms}
  `).get(m);
  const activeDays = activeDaysRow?.days ?? 1;

  const avgDailyTokens = activeDays > 0 ? totalTokens / activeDays : 0;
  const avgDailyCost = activeDays > 0 ? totalCost / activeDays : 0;
  const avgDailySessions = activeDays > 0 ? totals.total_sessions / activeDays : 0;

  // --- Token periods (reuse existing) ---
  const tokenPeriods = getTokenUsageByPeriod(machine);

  // --- Longest session ---
  const longestRow = db.prepare<{ machine: string | null }, { id: string; duration_ms: number; gist: string | null; project_name: string }>(`
    SELECT s.id, s.duration_ms, s.gist, p.display_name AS project_name
    FROM sessions s JOIN projects p ON p.id = s.project_id
    WHERE s.deleted_at IS NULL AND s.duration_ms IS NOT NULL AND ${mss}
    ORDER BY s.duration_ms DESC LIMIT 1
  `).get(m);

  // --- Avg tokens per session ---
  const avgTokensPerSession = totals.total_sessions > 0
    ? totalTokens / totals.total_sessions : 0;

  // --- Activity patterns ---
  const dayOfWeekRows = db.prepare<{ machine: string | null }, { dow: number; sessions: number; tokens: number }>(`
    SELECT
      CAST(strftime('%w', first_ts / 1000, 'unixepoch', 'localtime') AS INTEGER) AS dow,
      COUNT(*) AS sessions,
      COALESCE(SUM(input_tokens + output_tokens + cache_read_tokens), 0) AS tokens
    FROM sessions
    WHERE deleted_at IS NULL AND first_ts IS NOT NULL AND ${ms}
    GROUP BY dow ORDER BY dow
  `).all(m);

  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const byDayOfWeek = dayNames.map((day, i) => {
    const row = dayOfWeekRows.find((r) => r.dow === i);
    return { day, sessions: row?.sessions ?? 0, tokens: row?.tokens ?? 0 };
  });

  const hourOfDayRows = db.prepare<{ machine: string | null }, { hour: number; sessions: number; tokens: number }>(`
    SELECT
      CAST(strftime('%H', first_ts / 1000, 'unixepoch', 'localtime') AS INTEGER) AS hour,
      COUNT(*) AS sessions,
      COALESCE(SUM(input_tokens + output_tokens + cache_read_tokens), 0) AS tokens
    FROM sessions
    WHERE deleted_at IS NULL AND first_ts IS NOT NULL AND ${ms}
    GROUP BY hour ORDER BY hour
  `).all(m);

  const byHourOfDay = Array.from({ length: 24 }, (_, i) => {
    const row = hourOfDayRows.find((r) => r.hour === i);
    return { hour: i, sessions: row?.sessions ?? 0, tokens: row?.tokens ?? 0 };
  });

  // --- Model distribution ---
  const modelRows = db.prepare<{ machine: string | null }, {
    model: string; sessions: number;
    total_input: number; total_output: number;
    total_cache_read: number; total_cache_create: number;
  }>(`
    SELECT primary_model AS model, COUNT(*) AS sessions,
      COALESCE(SUM(input_tokens), 0) AS total_input,
      COALESCE(SUM(output_tokens), 0) AS total_output,
      COALESCE(SUM(cache_read_tokens), 0) AS total_cache_read,
      COALESCE(SUM(cache_create_tokens), 0) AS total_cache_create
    FROM sessions
    WHERE deleted_at IS NULL AND primary_model IS NOT NULL AND ${ms}
    GROUP BY primary_model ORDER BY sessions DESC
  `).all(m);

  const modelDistribution = modelRows.map((r) => ({
    model: r.model,
    sessions: r.sessions,
    totalTokens: r.total_input + r.total_output + r.total_cache_read,
    cost: estimateCostFromTokens(r.total_input, r.total_output, r.total_cache_read, r.total_cache_create),
  }));

  // --- Project leaderboard ---
  const projectRows = db.prepare<{ machine: string | null }, {
    name: string; sessions: number;
    total_input: number; total_output: number;
    total_cache_read: number; total_cache_create: number;
    avg_duration: number | null;
  }>(`
    SELECT p.display_name AS name, COUNT(*) AS sessions,
      COALESCE(SUM(s.input_tokens), 0) AS total_input,
      COALESCE(SUM(s.output_tokens), 0) AS total_output,
      COALESCE(SUM(s.cache_read_tokens), 0) AS total_cache_read,
      COALESCE(SUM(s.cache_create_tokens), 0) AS total_cache_create,
      AVG(CASE WHEN s.duration_ms > 0 THEN s.duration_ms END) AS avg_duration
    FROM sessions s JOIN projects p ON p.id = s.project_id
    WHERE s.deleted_at IS NULL AND ${mss}
    GROUP BY p.id ORDER BY sessions DESC
    LIMIT 15
  `).all(m);

  const projectLeaderboard = projectRows.map((r) => ({
    name: r.name,
    sessions: r.sessions,
    totalTokens: r.total_input + r.total_output + r.total_cache_read,
    cost: estimateCostFromTokens(r.total_input, r.total_output, r.total_cache_read, r.total_cache_create),
    avgDurationMs: r.avg_duration,
  }));

  // --- Cache efficiency ---
  const cacheHitRate = (totals.total_cache_read + totals.total_input) > 0
    ? totals.total_cache_read / (totals.total_cache_read + totals.total_input) : 0;
  // Estimated savings: cache reads cost $1.50/M instead of $15/M input rate
  const estimatedSavings = (totals.total_cache_read / 1_000_000) * (PRICING.input - PRICING.cacheRead);

  return {
    overview: {
      totalCost,
      avgDailyTokens,
      avgDailyCost,
      avgDailySessions,
      activeDays,
      totalTokens,
    },
    tokenPeriods,
    sessionStats: {
      totalSessions: totals.total_sessions,
      avgDurationMs: totals.avg_duration,
      medianDurationMs: medianRow?.median ?? null,
      longestSession: longestRow ? {
        id: longestRow.id,
        durationMs: longestRow.duration_ms,
        gist: longestRow.gist,
        projectName: longestRow.project_name,
      } : null,
      avgMessagesPerSession: totals.avg_messages,
      avgUserMessagesPerSession: totals.avg_user_messages,
      avgTokensPerSession,
    },
    activity: { byDayOfWeek, byHourOfDay },
    modelDistribution,
    projectLeaderboard,
    cacheEfficiency: {
      totalCacheRead: totals.total_cache_read,
      totalCacheCreate: totals.total_cache_create,
      totalInput: totals.total_input,
      cacheHitRate,
      estimatedSavings,
    },
  };
}

// ---------- Session liveness ----------

export interface LivenessRow {
  sessionId: string;
  pid: number | null;
  firstSeenAlive: number;
  lastSeenAlive: number;
}

export function upsertLiveness(sessionId: string, pid: number | null, ts: number): void {
  getDb()
    .prepare(
      `INSERT INTO session_liveness (session_id, pid, first_seen_alive, last_seen_alive)
       VALUES (@session_id, @pid, @ts, @ts)
       ON CONFLICT(session_id) DO UPDATE SET
         pid = excluded.pid,
         last_seen_alive = excluded.last_seen_alive`,
    )
    .run({ session_id: sessionId, pid, ts });
}

/** All liveness rows with last_seen_alive >= since, ordered newest first. */
export function getLivenessSince(since: number): LivenessRow[] {
  const rows = getDb()
    .prepare<
      { since: number },
      { session_id: string; pid: number | null; first_seen_alive: number; last_seen_alive: number }
    >(
      `SELECT session_id, pid, first_seen_alive, last_seen_alive
       FROM session_liveness
       WHERE last_seen_alive >= @since
       ORDER BY last_seen_alive DESC`,
    )
    .all({ since });
  return rows.map((r) => ({
    sessionId: r.session_id,
    pid: r.pid,
    firstSeenAlive: r.first_seen_alive,
    lastSeenAlive: r.last_seen_alive,
  }));
}

/** Fetch session rows by ID list, preserving input order. */
export function getSessionsByIds(ids: string[]): SessionRow[] {
  if (ids.length === 0) return [];
  const db = getDb();
  const placeholders = ids.map(() => "?").join(",");
  const rows = db
    .prepare<string[], SessionDbRow>(
      `SELECT ${SESSION_COLUMNS}
       FROM sessions s JOIN projects p ON p.id = s.project_id
       WHERE s.id IN (${placeholders}) AND s.deleted_at IS NULL`,
    )
    .all(...ids);
  const byId = new Map(rows.map((r) => [r.id, rowToSession(r)]));
  return ids.map((id) => byId.get(id)).filter((s): s is SessionRow => s != null);
}

// Silence unused-import warning when VEC_DIMENSION isn't referenced in this file.
void VEC_DIMENSION;
