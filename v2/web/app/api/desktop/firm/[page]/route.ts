import { readBody } from "@/lib/body";
import { readFirmPage, RequestError, writeFirm } from "@/lib/desktop-firm";
import { answerDesktop } from "@/lib/desktop-route";

type Props = { params: Promise<{ page: string }> };

// The longest week that can be saved: 672 lines, each with 2,000 characters that JSON can write in six bytes.
const LARGEST = 9_000_000;

export async function GET(request: Request, { params }: Props) {
  const { page } = await params;
  return answerDesktop(request, (session) => readFirmPage(session, page, new URL(request.url).searchParams));
}

export async function POST(request: Request, { params }: Props) {
  const { page } = await params;
  return answerDesktop(request, async (session) => {
    const text = await readBody(request, LARGEST);
    if (text === null) throw new RequestError("body");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new RequestError("body");
    }
    return writeFirm(session, page, body);
  });
}
