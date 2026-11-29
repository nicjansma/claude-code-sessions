import { NextResponse } from "next/server";
import { getAppStats } from "@/lib/db/queries";
import { machineParam } from "@/lib/machine-param";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request): Promise<Response> {
  return NextResponse.json({ stats: getAppStats(machineParam(req)) });
}
