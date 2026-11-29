/** Read the optional `?machine=` filter from a request URL (null = all machines). */
export function machineParam(req: Request): string | null {
  const v = new URL(req.url).searchParams.get("machine")?.trim();
  return v ? v : null;
}
