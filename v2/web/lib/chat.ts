import "server-only";
import { CLAUDE_FIRST } from "../../app/shared/firm";
import { and, eq, gte, sql } from "drizzle-orm";
import { claude, type ChatProvider } from "./chat-claude";
import { AccessError, type Session } from "./data/access";
import { asWriter, audit, ValidationError } from "./data/catalog";
import { appDb, type Db, type Tx } from "./db/client";
import { chatCalls, chatCaps, members, orgs } from "./db/schema";
import { addDays, dayStart, localDate } from "./domain/time";
import { period } from "./period";
import { serverFailure } from "./serverFailures";

/**
 * Chat in Daylens Enterprise: one call to the AI. The app runs the lookups on the person's own computer and sends what they
 * found; this passes it on and streams the answer back. Off unless the server has a key and the owner has selected hosted Chat with a cap
 * (db:chat-cap). Nothing that was asked or answered is stored or logged, only who, when, which model, tokens and cost.
 */

/** The AI a firm's Chat uses. Claude is the only one so far. */
const provider = (): ChatProvider | null => claude();

const TIMEOUT_MS = 180_000;
/** The largest request, in bytes. */
export const LARGEST_CHAT = 400_000;

/** The month a cap covers, by the firm's own calendar. */
function month(now: number, timeZone: string) {
  const { from, to } = period("month", undefined, localDate(now, timeZone));
  return { from: new Date(dayStart(from, timeZone)), resets: new Date(dayStart(addDays(to, 1), timeZone)) };
}

const MICRO_PER_CENT = 10_000;
const spent = (tx: Tx | Db, orgId: string, from: Date, memberId?: string) =>
  tx.select({ n: sql<number>`coalesce(sum(${chatCalls.cost}), 0)::float8` }).from(chatCalls)
    .where(and(eq(chatCalls.orgId, orgId), gte(chatCalls.at, from), memberId ? eq(chatCalls.memberId, memberId) : undefined))
    .then((rows) => rows[0]!.n);

async function capOf(tx: Tx | Db, session: Session) {
  const [row] = await tx.select({ orgId: members.orgId, firmCents: chatCaps.firmCents, personCents: chatCaps.personCents, policy: orgs.policy })
    .from(members).innerJoin(orgs, eq(orgs.id, members.orgId)).innerJoin(chatCaps, eq(chatCaps.orgId, members.orgId))
    .where(and(eq(members.id, session.memberId), eq(members.status, "active")));
  return row && row.firmCents > 0 && row.personCents > 0 ? row : null;
}

/** Whether this server has an AI of its own to answer with. */
export const chatKeyed = () => !!provider();

/** Whether Chat can answer this person through Daylens at all, whatever is left of this month's cap. */
export async function chatAvailable(session: Session, db: Db = appDb()): Promise<boolean> {
  return !!provider() && !!(await capOf(db, session));
}

type HostedChoice = "hosted" | "claude-first";

export async function chatOn(session: Session, db: Db = appDb(), expected?: HostedChoice): Promise<boolean> {
  if (!provider()) return false;
  const choice = (await capOf(db, session))?.policy.ai;
  return (choice === "hosted" || choice === "claude-first") && (!expected || choice === expected);
}

type Reserved = { id: string } | { over: "person" | "firm"; resets: Date } | null;

/** Sets aside the most a call can cost. One at a time for a firm, so calls made together can't pass a cap between them. */
function reserve(db: Db, session: Session, choice: HostedChoice, model: string, most: number): Promise<Reserved> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from chat_caps where org_id = (select org_id from members where id = ${session.memberId}) for update`);
    const cap = await capOf(tx, session);
    if (cap?.policy.ai !== choice) return null;
    // Read after the wait for the lock, so a call that waited past midnight counts in the month it goes out.
    const now = Date.now();
    const { from, resets } = month(now, cap.policy.timeZone);
    if (await spent(tx, cap.orgId, from, session.memberId) + most > cap.personCents * MICRO_PER_CENT) return { over: "person" as const, resets };
    if (await spent(tx, cap.orgId, from) + most > cap.firmCents * MICRO_PER_CENT) return { over: "firm" as const, resets };
    const [call] = await tx.insert(chatCalls).values({ orgId: cap.orgId, memberId: session.memberId, at: new Date(now), model, cost: most }).returning({ id: chatCalls.id });
    return { id: call!.id };
  });
}

const headers = { "Cache-Control": "no-store" };
const no = (status: number, body: object) => Response.json(body, { status, headers });

/** The request provably never left: no name, no route or nobody listening. Any other failure may have been charged. */
const UNSENT = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);
const neverSent = (e: unknown) => UNSENT.has(((e as Error)?.cause as { code?: string } | undefined)?.code ?? "");

/** One call for one person, streamed as the AI sends it, or a refusal the app can show. */
export async function answerChat(session: Session, body: unknown, db: Db = appDb()): Promise<Response> {
  const ai = provider();
  const choice = (body as { model?: unknown } | null)?.model === CLAUDE_FIRST ? "claude-first" : "hosted";
  if (!ai || (await capOf(db, session))?.policy.ai !== choice) return no(403, { error: "off" });
  const call = ai.call(body);
  if (!call) return no(400, { error: "invalid" });
  const reserved = await reserve(db, session, choice, ai.model, call.most);
  if (!reserved) return no(403, { error: "off" });
  if ("over" in reserved) {
    const whose = reserved.over === "person" ? "You’ve used your Chat for this month" : "Your firm has used its Chat for this month";
    return no(402, { error: "cap", scope: reserved.over, resets_ms: reserved.resets.getTime(), message: `${whose}. It starts again next month.` });
  }
  const row = eq(chatCalls.id, reserved.id);
  // Only for a call that certainly wasn't charged. In doubt, it keeps what was set aside.
  const release = () => db.delete(chatCalls).where(row).catch(() => serverFailure("AiFailed"));

  let answer: Response;
  try {
    answer = await call.send(AbortSignal.timeout(TIMEOUT_MS));
  } catch (e) {
    serverFailure("AiFailed");
    if (neverSent(e)) await release();
    return no(502, { error: "failed" });
  }
  if (!answer.ok || !answer.body) {
    void answer.body?.cancel().catch(() => {});
    // Only known refusals. A proxy can return 499 after the provider has already started work.
    if ([400, 401, 402, 403, 404, 413, 429, 529].includes(answer.status)) await release();
    serverFailure("AiFailed");
    return answer.status === 429 || answer.status === 529 ? no(503, { error: "busy" }) : no(502, { error: "failed" });
  }

  const answered = call.answer();
  const from = answer.body;
  let watching = true;
  const settle = async () => {
    const used = answered.used();
    if (used) await db.update(chatCalls).set(used).where(row).catch(() => serverFailure("AiFailed"));
  };
  return new Response(new ReadableStream<Uint8Array>({
    async start(out) {
      // Read to the end even after the person stops it, since only the end says what the answer cost.
      try {
        for await (const part of from as unknown as AsyncIterable<Uint8Array>) {
          const shown = answered.add(part);
          if (watching) out.enqueue(shown);
        }
        await settle();
        if (watching) out.close();
      } catch {
        await settle();
        if (watching) out.error(new Error("The answer broke off"));
      }
    },
    cancel() {
      watching = false;
    },
  }), { headers: { ...headers, "Content-Type": "text/event-stream" } });
}

export type ChatUse = { org: string; firmCents: number; personCents: number; spentCents: number; calls: number };

/** Each firm's caps and what its Chat has cost this month, for the operator. */
export async function chatUse(db: Db, now = Date.now()): Promise<ChatUse[]> {
  const rows = await db.select({ id: orgs.id, org: orgs.name, policy: orgs.policy, firmCents: chatCaps.firmCents, personCents: chatCaps.personCents })
    .from(orgs).leftJoin(chatCaps, eq(chatCaps.orgId, orgs.id)).orderBy(orgs.name);
  return Promise.all(rows.map(async ({ id, org, policy, firmCents, personCents }) => {
    const { from } = month(now, policy.timeZone);
    const calls = await db.$count(chatCalls, and(eq(chatCalls.orgId, id), gte(chatCalls.at, from)));
    return { org, firmCents: firmCents ?? 0, personCents: personCents ?? 0, spentCents: Math.ceil(await spent(db, id, from) / MICRO_PER_CENT), calls };
  }));
}

function capInCents(firm: number, person: number) {
  const cents = [firm, person].map((dollars) => Math.round(dollars * 100));
  if (cents.some((n) => !Number.isSafeInteger(n) || n < 0 || n > 1_000_000)) throw new ValidationError({ cap: "Give each limit in US dollars, from 0 to 10,000." });
  const [firmCents, personCents] = cents as [number, number];
  if (firmCents && personCents > firmCents) throw new ValidationError({ cap: "One person’s limit can’t be more than the firm’s." });
  return { firmCents, personCents };
}

/** The same from Settings › Usage, by the firm's owner. The signed-in person's own connection can't read or write caps, so who they are is settled first. */
export async function saveChatCap(session: Session, { firm, person }: { firm: number; person: number }, db: Db = appDb()) {
  const cap = capInCents(firm, person);
  await asWriter(session, db, async (tx, _, access) => {
    if (access.member.role !== "owner" || access.member.support) throw new AccessError("Only the firm’s owner can change what Chat may cost.");
    // On the server's own connection, and first: a save that fails leaves no word of a change.
    await db.insert(chatCaps).values({ orgId: access.org.id, ...cap }).onConflictDoUpdate({ target: chatCaps.orgId, set: cap });
    await audit(tx, access, "org.chat_cap_changed", `org:${access.org.id}`, `$${firm} a month, $${person} each`);
  });
}

/** Sets what a firm and each of its people may spend in a month. Zero for either turns Chat off. */
export async function setChatCap(db: Db, { name, firm, person }: { name: string; firm: number; person: number }, apply = true) {
  const { firmCents, personCents } = capInCents(firm, person);
  const found = await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.name, name));
  if (found.length !== 1) throw new ValidationError({ name: found.length ? `${found.length} firms are named “${name}”. Rename one first.` : `No firm is named “${name}”.` });
  if (!apply) return;
  await db.insert(chatCaps).values({ orgId: found[0]!.id, firmCents, personCents }).onConflictDoUpdate({ target: chatCaps.orgId, set: { firmCents, personCents } });
}
