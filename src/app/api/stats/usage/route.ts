import { getTokenUsageByPeriod } from "@/lib/db/queries";
import { machineParam } from "@/lib/machine-param";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const periods = getTokenUsageByPeriod(machineParam(req));
  return Response.json({ periods });
}
