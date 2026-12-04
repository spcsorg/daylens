import { takeSheetBack } from "@/lib/org/http";

type Ctx = { params: Promise<{ weekStart: string }> };

export const POST = async (req: Request, { params }: Ctx) => takeSheetBack(req, (await params).weekStart);
