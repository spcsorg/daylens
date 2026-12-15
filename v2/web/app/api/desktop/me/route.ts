import { authenticateDesktop } from "@/lib/work-email";

export async function GET(request: Request) {
  const result = await authenticateDesktop(request);
  return Response.json(result.status === 200 ? result.member : { error: "Sign-in failed." }, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
}
