import { getAnalytics } from "@/lib/db/queries";
import { machineParam } from "@/lib/machine-param";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const analytics = getAnalytics(machineParam(req));
  return Response.json({ analytics });
}
