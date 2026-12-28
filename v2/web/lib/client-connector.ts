import type { Session } from "./data/access";
import { getClaude } from "./data/claude";
import { webOrigin } from "./web-config";

export async function clientConnector(session: Session) {
  const origin = webOrigin();
  if (session.visit || !origin?.startsWith("https://")) return;
  const { connected, waiting } = await getClaude(session);
  return { memberId: session.memberId, address: `${origin}/mcp`, connected, waiting };
}
