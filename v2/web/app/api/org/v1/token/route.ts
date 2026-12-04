import { token } from "@/lib/org/http";

export const POST = (req: Request) => token(req);
