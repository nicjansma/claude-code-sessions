// Smoke test: archived.json sidecar → SessionAggregate.archived, and path parsing.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildSessionAggregate } from "../src/lib/jsonl/aggregate";

const dir = mkdtempSync(join(tmpdir(), "ccs-archived-"));
const line = (o: object) => JSON.stringify(o);
const user = (ts: string, content: unknown) =>
  line({ type: "user", timestamp: ts, cwd: "/x", message: { role: "user", content } });
const asst = (ts: string) =>
  line({ type: "assistant", timestamp: ts, message: { model: "m", content: [{ type: "text", text: "ok" }] } });

function session(id: string, lines: string[], archive?: object, subagents = false) {
  const f = join(dir, `${id}.jsonl`);
  writeFileSync(f, lines.join("\n") + "\n");
  if (archive || subagents) mkdirSync(join(dir, id), { recursive: true });
  if (archive) writeFileSync(join(dir, id, "archived.json"), JSON.stringify(archive));
  if (subagents) mkdirSync(join(dir, id, "subagents"));
  return f;
}

const base = [user("2026-01-01T00:00:00Z", "hello"), asst("2026-01-01T00:00:05Z")];
const cases: [string, string, boolean, boolean][] = [
  ["no sidecar", session("a", base), false, false],
  ["archived", session("b", base, { archived: true, at: "2026-01-02T00:00:00Z" }), true, false],
  ["archived:false", session("c", base, { archived: false, at: "2026-01-02T00:00:00Z" }), false, false],
  ["prompt after archive", session("d", [...base, user("2026-01-03T00:00:00Z", "again")], { archived: true, at: "2026-01-02T00:00:00Z" }), false, false],
  ["tool_result after archive", session("e", [...base, user("2026-01-03T00:00:00Z", [{ type: "tool_result", tool_use_id: "x", content: "r" }])], { archived: true, at: "2026-01-02T00:00:00Z" }), true, false],
  ["garbage sidecar", session("f", base, { nope: 1 } as object), false, false],
  ["subagents dir", session("g", base, undefined, true), false, true],
];

let fail = 0;
for (const [name, f, wantArchived, wantSub] of cases) {
  const agg = await buildSessionAggregate(f);
  const ok = agg?.archived === wantArchived && agg?.hasSubagents === wantSub;
  if (!ok) fail++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: archived=${agg?.archived} archivedAt=${agg?.archivedAt} hasSubagents=${agg?.hasSubagents}`);
}

// Path parsing (single-machine mode, so set watch root via env before import)
const { parseSessionPath } = await import("../src/lib/paths");
const root = process.env.CLAUDE_MACHINES_DIR;
if (root) {
  const m = "nic-dev-desk";
  for (const [p, want] of [
    [`${root}/${m}/proj/abc.jsonl`, "complete"],
    [`${root}/${m}/proj/abc/archived.json`, "sidecar"],
    [`${root}/${m}/proj/abc/tool-results`, "null"],
    [`${root}/${m}/proj/abc/subagents/x.jsonl`, "null"],
  ] as const) {
    const r = parseSessionPath(p);
    const got = r == null ? "null" : r.complete ? "complete" : r.archiveSidecar ? "sidecar" : "partial";
    if (got !== want) fail++;
    console.log(`${got === want ? "PASS" : "FAIL"} parse ${p.slice(root.length)} → ${got}`);
  }
}

rmSync(dir, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
