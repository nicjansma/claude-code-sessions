import { NextResponse } from "next/server";
import { listMachineCounts } from "@/lib/db/queries";
import { CLAUDE_MACHINES_DIR, listProjectSources } from "@/lib/paths";
import type { MachineInfo, MachinesResponse } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(): Promise<Response> {
  // Union of configured source folders (so an empty/new machine still shows)
  // and machines that have indexed sessions.
  const byName = new Map<string, MachineInfo>();
  for (const src of listProjectSources()) {
    byName.set(src.machine, { name: src.machine, sessionCount: 0, lastActiveAt: null });
  }
  for (const row of listMachineCounts()) {
    byName.set(row.machine, {
      name: row.machine,
      sessionCount: row.sessionCount,
      lastActiveAt: row.lastActiveAt,
    });
  }
  const body: MachinesResponse = {
    multiMachine: CLAUDE_MACHINES_DIR != null,
    machines: Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name)),
  };
  return NextResponse.json(body);
}
