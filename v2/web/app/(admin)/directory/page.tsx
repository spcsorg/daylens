import { devSignInEnabled, startLink } from "@/lib/web-config";
import { getDirectory } from "@/lib/data";
import { openPage, requireSession } from "@/lib/session";
import { DirectoryScreen } from "./DirectoryScreen";

export default async function DirectoryPage({ searchParams }: { searchParams: Promise<{ invite?: string }> }) {
  const { invite } = await searchParams;
  await openPage("/directory");
  return <DirectoryScreen sample={devSignInEnabled()} inviting={invite === "1"} link={startLink()} data={await getDirectory(await requireSession())} />;
}
