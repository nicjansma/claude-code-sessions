// Smoke test for multi-machine mode. Run with an isolated HOME so the real
// index is untouched, e.g.:
//   HOME=/tmp/ccs-test CLAUDE_MACHINES_DIR=/tmp/ccs-test/machines npx tsx scripts/smoke-machines.mts
import { runBackfill } from "../src/lib/indexer/backfill";
import { getDb } from "../src/lib/db/client";
import {
  listMachineCounts,
  listProjects,
  listSessions,
  getAppStats,
  keywordSearch,
  getAnalytics,
} from "../src/lib/db/queries";
import { listProjectSources, parseSessionPath } from "../src/lib/paths";

getDb();
console.log("Sources:", listProjectSources());
await runBackfill(() => {});
const machines = listMachineCounts();
console.log("Machines:", machines);
for (const m of [null, ...machines.map((x) => x.machine)]) {
  const sessions = listSessions({ machine: m, limit: 500 });
  const bad = sessions.filter((s) => m && s.machine !== m).length;
  const stats = getAppStats(m);
  const projects = listProjects(m);
  const a = getAnalytics(m);
  console.log(
    `[${m ?? "ALL"}] sessions=${sessions.length} wrongMachine=${bad} stats.total=${stats.totalSessions}` +
      ` projects=${projects.length} (sum ${projects.reduce((x, p) => x + p.sessionCount, 0)})` +
      ` analytics.total=${a.sessionStats.totalSessions} search("the")=${keywordSearch("the", 100, m).length}`,
  );
}
const root = process.env.CLAUDE_MACHINES_DIR!;
for (const rel of ["m1/x/a.jsonl", "m1/x/sub/a.jsonl", "m2/projects/x/a.jsonl", "m2/todos/a.jsonl", "m2/projects/x/s/subagents/a.jsonl", ".git/x/a.jsonl"]) {
  console.log("parse", rel, JSON.stringify(parseSessionPath(`${root}/${rel}`)));
}
