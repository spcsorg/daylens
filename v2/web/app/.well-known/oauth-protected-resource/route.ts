import { webOrigin } from "@/lib/web-config";

/** Tells Claude where to sign in for the address it was given (RFC 9728). */
export function GET() {
  const origin = webOrigin();
  if (!origin) return Response.json({ error: "Claude isn’t set up here." }, { status: 404 });
  return Response.json({ resource: `${origin}/mcp`, authorization_servers: [origin], bearer_methods_supported: ["header"], resource_name: "Daylens" });
}
