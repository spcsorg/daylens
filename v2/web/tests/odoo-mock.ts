import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

type Line = { id: number; date: string; unit_amount: number; name: string; project_id: number; employee_id: number };
type Domain = (string | [string, string, unknown])[];

/** A stand-in for Odoo's JSON-RPC endpoint with only what the push uses, shaped as Odoo 18 answers. */
export function mockOdoo(login: { database: string; login: string; apiKey: string }) {
  const odoo = {
    url: "",
    accounts: [] as { id: number; code: string }[],
    projects: [] as { id: number; account_id: number }[],
    employees: [] as { id: number; work_email: string; active?: boolean }[],
    lines: new Map<number, Line>(),
    refuse: null as null | { model: string; method: string; name: string; message: string },
    calls: [] as string[],
    next: 1,
  };
  const leaves = (domain: Domain) => domain.filter((x): x is [string, string, unknown] => Array.isArray(x));
  const matches = (row: Record<string, unknown>, domain: Domain) => leaves(domain).some(([field, op, value]) =>
    op === "in" ? (value as unknown[]).includes(row[field]) : op === "=ilike" ? String(row[field]).toLowerCase() === String(value).toLowerCase() : row[field] === value);
  const pick = (row: Record<string, unknown>, fields: string[]) => Object.fromEntries(fields.map((f) => [f, f === "account_id" ? [row[f], "Account"] : row[f]]));

  function execute(model: string, method: string, args: unknown[], kwargs: Record<string, unknown>): unknown {
    odoo.calls.push(`${model}.${method}`);
    if (odoo.refuse && odoo.refuse.model === model && odoo.refuse.method === method) throw odoo.refuse;
    const fields = (kwargs.fields as string[]) ?? ["id"];
    if (method === "search_read") {
      const table = { "account.analytic.account": odoo.accounts, "project.project": odoo.projects, "hr.employee": odoo.employees }[model];
      if (!table) throw new Error("unknown model " + model);
      // Odoo leaves archived records out of a search unless the context asks for them.
      const archivedToo = (kwargs.context as { active_test?: boolean } | undefined)?.active_test === false;
      return table.map((row) => ({ active: true, ...row })).filter((row) => (row.active || archivedToo) && matches(row, args[0] as Domain)).map((row) => pick(row, fields));
    }
    if (model === "project.project" && method === "fields_get") return { account_id: { type: "many2one" }, name: { type: "char" } };
    if (model !== "account.analytic.line") throw new Error("unknown call");
    if (method === "create") {
      const id = odoo.next++;
      odoo.lines.set(id, { id, ...(args[0] as Omit<Line, "id">) });
      return id;
    }
    if (method === "write") {
      for (const id of args[0] as number[]) odoo.lines.set(id, { ...odoo.lines.get(id)!, ...(args[1] as Partial<Line>) });
      return true;
    }
    if (method === "unlink") {
      for (const id of args[0] as number[]) odoo.lines.delete(id);
      return true;
    }
    if (method === "search") return [...odoo.lines.keys()].filter((id) => matches({ id }, args[0] as Domain));
    throw new Error("unknown method " + method);
  }

  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const { id, params } = JSON.parse(body);
      const reply = (payload: object) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...payload }));
      if (req.url !== "/jsonrpc") return res.writeHead(404).end();
      const known = (db: string, uid: unknown, key: string) => db === login.database && uid === 2 && key === login.apiKey;
      if (params.service === "common" && params.method === "authenticate") {
        const [db, user, key] = params.args;
        return reply({ result: db === login.database && user === login.login && key === login.apiKey ? 2 : false });
      }
      const [db, uid, key, model, method, args, kwargs] = params.args;
      if (params.service !== "object" || params.method !== "execute_kw" || !known(db, uid, key)) {
        return reply({ error: { code: 100, message: "Odoo Session Expired", data: { name: "odoo.http.SessionExpiredException", message: "Session expired" } } });
      }
      try {
        reply({ result: execute(model, method, args, kwargs ?? {}) });
      } catch (e) {
        const { name, message } = e as { name: string; message: string };
        reply({ error: { code: 200, message: "Odoo Server Error", data: { name, message } } });
      }
    });
  });
  return {
    odoo,
    start: () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => {
      odoo.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    })),
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
