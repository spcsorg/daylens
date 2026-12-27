import { randomUUID } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { GET } from "@/app/photos/[id]/route";
import { Avatar, Photos } from "@/app/ui/Avatar";
import { currentSession } from "@/lib/auth";
import { getPhoto, getPhotos, loadPhotos } from "@/lib/data/photos";
import { appDb, asAdmin } from "@/lib/db/client";
import { seededDatabase } from "./db";

vi.mock("@/lib/auth", () => ({ currentSession: vi.fn() }));
vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));

let env: Awaited<ReturnType<typeof seededDatabase>>;
const other = { org: randomUUID(), owner: randomUUID() };
const owner = "Paul Mwangi", employee = "Grace Mukamana", colleague = "Diane Ingabire", gone = "Mercy Atieno";
const member = (name: string) => env.tables.members.find((m) => m.name === name)!;
const as = (name: string) => ({ memberId: member(name).id });
const firm = () => env.tables.orgs[0]!.name;
const picture = (n: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n]);
const row = (name: string, bytes: Buffer) => ({ email: ` ${member(name).email.toUpperCase()} `, photo: bytes.toString("base64") });
const count = async () => (await env.pool.query("select count(*)::int as n from photos")).rows[0].n;

beforeAll(async () => {
  env = await seededDatabase();
  vi.mocked(appDb).mockReturnValue(env.db);
  await env.pool.query("insert into orgs (id, name, short_name, domains, policy, retention) select $1, 'Zebra Partners', 'Zebra', '{zebra.example}', policy, retention from orgs where id = $2", [other.org, env.tables.orgs[0]!.id]);
  await env.pool.query("insert into members (id, org_id, email, name, title, role, status) values ($1, $2, 'owner@zebra.example', 'Zebra Owner', '', 'owner', 'active')", [other.owner, other.org]);
  await env.pool.query("update members set status = 'deactivated' where id = $1", [member(gone).id]);
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

it("counts first, then saves JPEGs for people at the firm and leaves everything else out", async () => {
  const rows = [
    row(employee, picture(1)), row(colleague, picture(2)), row(gone, picture(3)),
    row(owner, Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")),
    row(owner, Buffer.concat([picture(4), Buffer.alloc(100_000)])),
    { email: "owner@zebra.example", photo: picture(5).toString("base64") },
  ];
  const counted = await loadPhotos(env.db, firm(), rows);
  expect(counted).toMatchObject({ photos: 2, notPhotos: 2, strangers: 2 });
  expect(await count()).toBe(0);
  expect(await loadPhotos(env.db, firm(), rows, { apply: true })).toEqual(counted);
  expect(await count()).toBe(2);
  await expect(loadPhotos(env.db, firm(), rows.slice(3), { apply: true })).rejects.toMatchObject({ fields: { photos: expect.stringContaining("nothing changed") } });
  expect(await count()).toBe(2);
  await expect(loadPhotos(env.db, "No such firm", rows, { apply: true })).rejects.toThrow();
  const { rows: log } = await env.pool.query("select detail, actor_id from audit_log where action = 'org.photos_loaded'");
  expect(log).toEqual([{ detail: `2 of ${counted.people} people`, actor_id: null }]);
});

it("shows a photo to everyone at the firm and to nobody else", async () => {
  expect(await getPhoto(as(employee), member(colleague).id)).toEqual(picture(2));
  expect(Object.keys(await getPhotos(as(owner))).sort()).toEqual([member(employee).id, member(colleague).id].sort());
  expect(await getPhoto({ memberId: other.owner }, member(colleague).id)).toBeNull();
  expect(await getPhotos({ memberId: other.owner })).toEqual({});
  expect(await getPhotos(as(gone))).toEqual({});
  expect(await getPhoto(as(employee), "not-an-id")).toBeNull();
  for (const write of [sql`delete from photos`, sql`update photos set jpeg = ''`, sql`insert into photos (member_id, org_id, jpeg) values (${member(owner).id}, ${member(owner).orgId}, '')`]) {
    await expect(asAdmin(env.db, member(owner).id, (tx) => tx.execute(write))).rejects.toMatchObject({ cause: { code: "42501" } });
  }
});

it("answers only someone signed in, and leaves no photo behind in the browser", async () => {
  const get = (id: string) => GET(new Request(`https://work.example.com/photos/${id}`), { params: Promise.resolve({ id }) });
  vi.mocked(currentSession).mockResolvedValue(null);
  expect((await get(member(colleague).id)).status).toBe(401);
  vi.mocked(currentSession).mockResolvedValue(as(employee));
  expect((await get(member(owner).id)).status).toBe(404);
  const found = await get(member(colleague).id);
  expect(found.headers.get("content-type")).toBe("image/jpeg");
  expect(found.headers.get("cache-control")).toBe("private, no-store");
  expect(Buffer.from(await found.arrayBuffer())).toEqual(picture(2));
});

it("replaces every photo the firm has, and only that firm's", async () => {
  await loadPhotos(env.db, "Zebra Partners", [{ email: "owner@zebra.example", photo: picture(6).toString("base64") }], { apply: true });
  await loadPhotos(env.db, firm(), [row(colleague, picture(7))], { apply: true });
  expect(Object.keys(await getPhotos(as(owner)))).toEqual([member(colleague).id]);
  expect(await getPhoto(as(owner), member(colleague).id)).toEqual(picture(7));
  expect(Object.keys(await getPhotos({ memberId: other.owner }))).toEqual([other.owner]);
});

it("draws the photo where there is one, and initials where there isn't", () => {
  const draw = (saved: Record<string, number>) => renderToStaticMarkup(createElement(Photos, { saved }, createElement(Avatar, { id: "a", name: "Grace Mukamana", className: "lg" })));
  expect(draw({ a: 5 })).toBe('<span class="avatar lg"><img src="/photos/a?v=5" alt="" loading="lazy"/></span>');
  expect(draw({ b: 5 })).toBe('<span class="avatar lg">GM</span>');
  expect(renderToStaticMarkup(createElement(Avatar, { id: "a", name: "Grace Mukamana" }))).toBe('<span class="avatar">GM</span>');
});
