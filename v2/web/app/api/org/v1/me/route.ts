import { me } from "@/lib/org/http";

export const GET = (req: Request) => me(req);
