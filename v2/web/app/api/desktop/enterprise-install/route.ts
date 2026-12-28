import { installable } from "@/lib/installer";

const headers = { "Cache-Control": "no-store" };

// Ten asks in ten minutes from one address. The address is kept in memory only, to count.
const LIMIT = 10;
const WINDOW_MS = 10 * 60_000;
const asked = new Map<string, number[]>();

function tooMany(address: string, now = Date.now()) {
  if (asked.size > 10_000) asked.clear();
  const recent = (asked.get(address) ?? []).filter((at) => now - at < WINDOW_MS);
  recent.push(now);
  asked.set(address, recent);
  return recent.length > LIMIT;
}

/**
 * The current Daylens Enterprise, for personal Daylens to install. Nobody signs in: the app holds no firm data and only
 * a work email the firm added can use it. Off unless DAYLENS_ENTERPRISE_INSTALL is 1, and only a signed release is given.
 */
export async function GET(request: Request) {
  if (process.env.DAYLENS_ENTERPRISE_INSTALL !== "1") return Response.json({}, { status: 404, headers });
  const platform = new URL(request.url).searchParams.get("platform");
  if (platform !== "win32" && platform !== "darwin") return Response.json({}, { status: 404, headers });
  const address = request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ?? "";
  if (tooMany(address)) return Response.json({ error: "busy" }, { status: 429, headers });
  try {
    const release = await installable(platform);
    return release ? Response.json(release, { headers }) : Response.json({}, { status: 404, headers });
  } catch {
    return Response.json({ error: "unavailable" }, { status: 503, headers });
  }
}
