import { askKey } from "@/lib/ask/claude";
import { loadMe } from "@/lib/session";
import { AskScreen } from "./AskScreen";

export default async function AskPage() {
  const me = await loadMe();
  return <AskScreen org={me.org.shortName} scope={me.member.scope} setUp={askKey() !== null} />;
}
