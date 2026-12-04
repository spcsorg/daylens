import { signOut } from "@/lib/org/http";

export const DELETE = (req: Request) => signOut(req);
