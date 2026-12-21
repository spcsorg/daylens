import { devSignInEnabled } from "@/lib/web-config";
import { getDirectory } from "@/lib/data";
import { requireSession } from "@/lib/session";
import { DirectoryScreen } from "./DirectoryScreen";

export default async function DirectoryPage({ searchParams }: { searchParams: Promise<{ invite?: string }> }) {
  const { invite } = await searchParams;
  return <DirectoryScreen sample={devSignInEnabled()} inviting={invite === "1"} data={await getDirectory(await requireSession())} />;
}
