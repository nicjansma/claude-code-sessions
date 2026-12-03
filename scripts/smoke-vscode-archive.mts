// Smoke test: VS Code state.vscdb hiddenSessionIds → archived filter.
// Run with HOME and CLAUDE_MACHINES_DIR pointing at throwaway dirs, e.g.
//   HOME=$(mktemp -d) CLAUDE_MACHINES_DIR=$(mktemp -d) npx tsx scripts/smoke-vscode-archive.mts
import Database from "better-sqlite3";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.env.CLAUDE_MACHINES_DIR!;
if (!root || !process.env.HOME?.startsWith("/tmp")) throw new Error("use throwaway HOME + CLAUDE_MACHINES_DIR");

const proj = join(root, "laptop", "-work-proj");
mkdirSync(proj, { recursive: true });
const ids = ["11111111-aaaa", "22222222-bbbb", "33333333-cccc"];
for (const id of ids) {
  writeFileSync(
    join(proj, `${id}.jsonl`),
    [
      { type: "user", timestamp: "2026-01-01T00:00:00Z", cwd: "/work/proj", message: { role: "user", content: `hi ${id}` } },
      { type: "assistant", timestamp: "2026-01-01T00:00:01Z", message: { model: "m", content: [{ type: "text", text: "ok" }] } },
    ].map((l) => JSON.stringify(l)).join("\n") + "\n",
  );
}

// Fake VS Code global state DB, WAL mode, last write left un-checkpointed in -wal.
const vscdb = join(root, "laptop", "state.vscdb");
const v = new Database(vscdb);
v.pragma("journal_mode = WAL");
v.pragma("wal_autocheckpoint = 0");
v.exec("CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)");
const put = v.prepare("INSERT INTO ItemTable VALUES (?, ?)");
put.run("anthropic.claude-code", JSON.stringify({ hiddenSessionIds: [ids[0]], other: 1 }));
put.run("anthropic.claude-code", JSON.stringify({ hiddenSessionIds: [ids[0], ids[1], "not-indexed"] }));
// (not closed → -wal file stays with the latest value)

const { runBackfill } = await import("../src/lib/indexer/backfill");
const { syncVscodeArchived } = await import("../src/lib/indexer/vscode-archive");
const { listSessions, countArchivedSessions } = await import("../src/lib/db/queries");
await runBackfill(() => {});

let fail = 0;
const check = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${JSON.stringify(got)}`);
};
const idsOf = (archived?: boolean) => listSessions({ archived }).map((s) => s.id).sort();

check("first sync changes table", syncVscodeArchived(), true);
check("second sync is a no-op", syncVscodeArchived(), false);
check("archived only", idsOf(true), [ids[0], ids[1]]);
check("not archived", idsOf(false), [ids[2]]);
check("all", idsOf(undefined).length, 3);
check("row flag", listSessions({}).find((s) => s.id === ids[1])?.archived, true);
check("archived count", countArchivedSessions(), 2);

// Unarchive in "VS Code"
put.run("anthropic.claude-code", JSON.stringify({ hiddenSessionIds: [ids[1]] }));
await new Promise((r) => setTimeout(r, 20)); // ensure mtime moves
check("sync after unarchive", syncVscodeArchived(), true);
check("archived only after unarchive", idsOf(true), [ids[1]]);
v.close();
process.exit(fail ? 1 : 0);
