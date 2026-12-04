import { readSheet, saveSheet } from "@/lib/org/http";

type Ctx = { params: Promise<{ weekStart: string }> };

export const GET = async (req: Request, { params }: Ctx) => readSheet(req, (await params).weekStart);
export const PUT = async (req: Request, { params }: Ctx) => saveSheet(req, (await params).weekStart);
