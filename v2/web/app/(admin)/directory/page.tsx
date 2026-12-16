import { devSignInEnabled } from "@/lib/web-config";
import { getDirectory } from "@/lib/data";
import { requireSession } from "@/lib/session";
import { DirectoryScreen } from "./DirectoryScreen";

export default async function DirectoryPage() {
  return <DirectoryScreen sample={devSignInEnabled()} data={await getDirectory(await requireSession())} />;
}
