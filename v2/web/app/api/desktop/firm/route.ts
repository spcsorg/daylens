import { getFirm } from "@/lib/desktop-firm";
import { answerDesktop } from "@/lib/desktop-route";

export function GET(request: Request) {
  return answerDesktop(request, getFirm);
}
