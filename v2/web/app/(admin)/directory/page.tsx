import { getDirectory } from "@/lib/data";
import { requireSession } from "@/lib/session";
import { DirectoryScreen } from "./DirectoryScreen";

export default async function DirectoryPage() {
  return <DirectoryScreen data={await getDirectory(await requireSession())} />;
}
