import { currentSession } from "@/lib/auth";
import { getPhoto } from "@/lib/data/photos";

/** A colleague's photo, for someone signed in at the same firm. Never kept by the browser, which someone else may use next. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await currentSession();
  if (!session) return new Response(null, { status: 401, headers: { "Cache-Control": "no-store" } });
  const photo = await getPhoto(session, (await params).id);
  if (!photo) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(new Uint8Array(photo), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}
