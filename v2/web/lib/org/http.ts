import { appDb, type Db } from "../db/client";
import { exchange, getMe, getTimesheet, heartbeat, invalid, OrgError, putBlocks, putTimesheet, signOutDevice, takeBack } from "./api";

/** The org API's HTTP layer: JSON in, JSON out, every failure as { error, message } with its status. Route files pass no db; tests pass theirs. */

const MAX_BODY = 2_000_000;
const HEADERS = { "Cache-Control": "no-store" };

async function respond(work: (db: Db) => Promise<unknown>, db?: Db): Promise<Response> {
  try {
    const body = await work(db ?? appDb());
    return body === undefined ? new Response(null, { status: 204, headers: HEADERS }) : Response.json(body, { headers: HEADERS });
  } catch (e) {
    if (e instanceof OrgError) return Response.json({ error: e.code, message: e.message, ...(e.fields && { fields: e.fields }) }, { status: e.status, headers: HEADERS });
    console.error(e);
    return Response.json({ error: "unavailable", message: "Your firm’s Daylens server couldn’t do that just now. Daylens will try again shortly." }, { status: 503, headers: HEADERS });
  }
}

async function json(req: Request): Promise<unknown> {
  const tooBig = new OrgError(413, "too_many", "That upload is too big. Send fewer blocks at a time.");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) throw tooBig;
  const text = await req.text();
  if (text.length > MAX_BODY) throw tooBig;
  try {
    return JSON.parse(text);
  } catch {
    throw invalid({ body: "That request wasn’t JSON." });
  }
}

const auth = (req: Request) => req.headers.get("authorization");

export const token = (req: Request, db?: Db) => respond(async (d) => exchange(d, await json(req)), db);
export const signOut = (req: Request, db?: Db) => respond((d) => signOutDevice(d, auth(req)), db);
export const me = (req: Request, db?: Db) => respond((d) => getMe(d, auth(req)), db);
export const beat = (req: Request, db?: Db) => respond(async (d) => heartbeat(d, auth(req), await json(req)), db);
export const blocks = (req: Request, db?: Db) => respond(async (d) => putBlocks(d, auth(req), await json(req)), db);
export const readSheet = (req: Request, week: string, db?: Db) => respond((d) => getTimesheet(d, auth(req), week), db);
export const saveSheet = (req: Request, week: string, db?: Db) => respond(async (d) => putTimesheet(d, auth(req), week, await json(req)), db);
export const takeSheetBack = (req: Request, week: string, db?: Db) => respond(async (d) => takeBack(d, auth(req), week, await json(req)), db);
