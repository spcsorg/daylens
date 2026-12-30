import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

type Line = { id: number; date: string; unit_amount: number; name: string; project_id: number; task_id?: number; employee_id: number };
type Domain = (string | [string, string, unknown])[];
export type MockLeave = {
  id: number; employee_id: number; holiday_status_id: number; request_date_from: string; request_date_to: string; state: string; name?: string;
  request_unit_half?: boolean; request_unit_hours?: boolean;
};

/** A stand-in for Odoo's JSON-RPC endpoint with only what the push and the leave sync use, shaped as Odoo 18 answers. */
export function mockOdoo(login: { database: string; login: string; apiKey: string }) {
  const odoo = {
    url: "",
    accounts: [] as { id: number; code: string }[],
    projects: [] as { id: number; account_id: number; name?: string }[],
    tasks: [] as { id: number; project_id: number; name: string }[],
    sales: [] as { id: number; order_id: number; order_partner_id: number; project_id: number; task_id: number; state: string }[],
    employees: [] as { id: number; work_email: string; active?: boolean }[],
    lines: new Map<number, Line>(),
    externalIds: new Map<number, string>(),
    loseLineReply: 0,
    lineReply: null as null | { method: string; result: unknown },
    leave: [] as MockLeave[],
    /** Runs once, while a search for leave is being answered. */
    during: null as null | (() => Promise<unknown>),
    leaveTypes: [] as { id: number; name: string }[],
    /** Whether the user is a Time Off officer. Odoo answers anyone else with their own leave and no error. */
    officer: true,
    /** Before Odoo 18, has_group is asked of the model instead of a user record. */
    older: false,
    /** The fields the last search for leave asked for. */
    leaveFields: [] as string[],
    refuse: null as null | { model: string; method: string; name: string; message: string },
    calls: [] as string[],
    next: 1,
  };
  const test = (row: Record<string, unknown>, [field, op, value]: [string, string, unknown]) =>
    op === "in" ? (value as unknown[]).includes(row[field]) : op === "=ilike" ? String(row[field]).toLowerCase() === String(value).toLowerCase()
      : op === ">=" ? String(row[field]) >= String(value) : row[field] === value;
  /** Odoo's prefix notation: "&" and "|" take the next two terms, and terms left over are all required. */
  const matches = (row: Record<string, unknown>, domain: Domain) => {
    const rest = [...domain];
    const term = (): boolean => {
      const x = rest.shift()!;
      if (Array.isArray(x)) return test(row, x);
      const [a, b] = [term(), term()];
      return x === "|" ? a || b : a && b;
    };
    let all = true;
    while (rest.length) all = term() && all;
    return all;
  };
  const LINKS = ["project_id", "order_id", "order_partner_id", "task_id", "account_id", "employee_id", "holiday_status_id"];
  const pick = (row: Record<string, unknown>, fields: string[]) => Object.fromEntries(["id", ...fields].map((f) => [f, LINKS.includes(f) ? [row[f], "Linked"] : row[f] ?? false]));

  function execute(model: string, method: string, args: unknown[], kwargs: Record<string, unknown>): unknown {
    odoo.calls.push(`${model}.${method}`);
    if (odoo.refuse && odoo.refuse.model === model && odoo.refuse.method === method) {
      if (method === "load") return { ids: false, messages: [{ type: "error", message: odoo.refuse.message }] };
      throw odoo.refuse;
    }
    const fields = (kwargs.fields as string[]) ?? ["id"];
    if (model === "res.users" && method === "has_group") {
      if (args.length !== (odoo.older ? 1 : 2)) throw { name: "builtins.TypeError", message: "has_group() got the wrong arguments" };
      return odoo.officer && args.at(-1) === "hr_holidays.group_hr_holidays_user";
    }
    if (model === "hr.leave") {
      odoo.leaveFields = fields;
      return odoo.leave.filter((row) => odoo.officer && matches(row, args[0] as Domain)).map((row) => pick(row, fields));
    }
    if (method === "search_read") {
      const table = { "sale.order.line": odoo.sales, "project.task": odoo.tasks, "account.analytic.account": odoo.accounts, "project.project": odoo.projects, "hr.employee": odoo.employees, "hr.leave.type": odoo.leaveTypes }[model];
      if (!table) throw new Error("unknown model " + model);
      // Odoo leaves archived records out of a search unless the context asks for them.
      const archivedToo = (kwargs.context as { active_test?: boolean } | undefined)?.active_test === false;
      return table.map((row) => ({ active: true, ...row })).filter((row) => (row.active || archivedToo) && matches(row, args[0] as Domain)).map((row) => pick(row, fields));
    }
    if (model === "project.project" && method === "fields_get") return { account_id: { type: "many2one" }, name: { type: "char" } };
    if (model !== "account.analytic.line") throw new Error("unknown call");
    if (odoo.lineReply?.method === method) return odoo.lineReply.result;
    if (method === "load") {
      const [columns, rows] = args as [string[], string[][]];
      const ids = rows.map((row) => {
        const val = Object.fromEntries(columns.map((field, i) => [field, row[i]!]));
        const external = val.id!;
        const project_id = Number(val["project_id/.id"]);
        const employee_id = Number(val["employee_id/.id"]);
        if (!external || !odoo.projects.some((p) => p.id === project_id) || !odoo.employees.some((e) => e.id === employee_id && e.active !== false)) {
          throw new Error("Invalid import");
        }
        const id = [...odoo.lines.keys()].find((id) => odoo.externalIds.get(id) === external) ?? odoo.next++;
        odoo.externalIds.set(id, external);
        odoo.lines.set(id, { id, date: val.date!, unit_amount: Number(val.unit_amount), name: val.name!, project_id, employee_id, ...(val["task_id/.id"] ? { task_id: Number(val["task_id/.id"]) } : {}) });
        return id;
      });
      return { ids, messages: [] };
    }
    if (method === "get_external_id") return Object.fromEntries((args[0] as number[]).map((id) => [id, odoo.externalIds.get(id) ?? ""]));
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
    if (method === "search") return [...odoo.lines.values()].filter((line) => matches(line, args[0] as Domain)).map((line) => line.id);
    throw new Error("unknown method " + method);
  }

  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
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
      if (model === "hr.leave" && odoo.during) {
        const { during } = odoo;
        odoo.during = null;
        await during();
      }
      try {
        const result = execute(model, method, args, kwargs ?? {});
        if (model === "account.analytic.line" && (method === "create" || method === "load") && odoo.loseLineReply > 0 && --odoo.loseLineReply === 0) {
          return res.destroy();
        }
        reply({ result });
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
