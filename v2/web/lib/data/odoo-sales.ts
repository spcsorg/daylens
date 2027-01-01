import { eq } from "drizzle-orm";
import { appDb, type Db } from "../db/client";
import * as s from "../db/schema";
import type { Session } from "./access";
import { asWriter, audit, ValidationError } from "./catalog";
import { apiKey, connect, fields, m2o, withOdooLock, type Call } from "./odoo";
import { requireOwner } from "./settings";

type Link = [number, string];
type Sale = { order_id: Link; order_partner_id: Link; project_id: Link | false; task_id: Link | false };
type Task = { id: number; project_id: Link | false; name: string };
type Project = { id: number; name: string };
const stop = (form: string): never => { throw new ValidationError({ form }); };
const text = (name: string) => name.trim().slice(0, 120);
const conflict = () => stop("An Odoo project or client matches more than one record. Check its client and code before importing.");
const tasksFor = (call: Call, field: string, ids: number[]) => ids.length
  ? call("project.task", "search_read", [[[field, "in", ids]]], { fields: ["project_id", "name"] }) as Promise<Task[]> : [];

async function readSales(call: Call) {
  const lines = await call("sale.order.line", "search_read", [[["state", "in", ["sale", "done"]]]], {
    fields: ["order_id", "order_partner_id", "project_id", "task_id"],
  }) as Sale[];
  const linked = await tasksFor(call, "id", lines.flatMap((line) => line.task_id ? [line.task_id[0]] : []));
  const byProject = new Map<number, Sale>();
  const orders = new Set<number>();
  const orderIds = new Map<number, Set<number>>();
  for (const line of lines) {
    orders.add(line.order_id[0]);
    const task = linked.find((t) => t.id === m2o(line.task_id));
    const project = line.project_id || task?.project_id;
    if (!project) continue;
    if (task?.project_id && project[0] !== task.project_id[0]) conflict();
    const old = byProject.get(project[0]);
    if (old && old.order_partner_id[0] !== line.order_partner_id[0]) conflict();
    byProject.set(project[0], line);
    const ordersForProject = orderIds.get(project[0]) ?? new Set<number>();
    ordersForProject.add(line.order_id[0]);
    orderIds.set(project[0], ordersForProject);
  }
  const ids = [...byProject.keys()];
  const projects = ids.length ? await call("project.project", "search_read", [[["id", "in", ids]]], { fields: ["name"] }) as Project[] : [];
  const tasks = await tasksFor(call, "project_id", projects.map((p) => p.id));
  return { projects, tasks, byProject, orderIds, orders: orders.size };
}

export function importSales(session: Session, db: Db = appDb()) {
  return withOdooLock(session, db, async () => {
    const { orgId, conn } = await asWriter(session, db, async (tx, _t, access) => {
      requireOwner(access);
      const [conn] = await tx.select(fields).from(s.odooConnections).where(eq(s.odooConnections.orgId, access.org.id));
      return { orgId: access.org.id, conn };
    });
    const key = await apiKey(db, orgId);
    if (!conn || !key) return stop("Connect Odoo in Settings first.");
    const { call } = await connect({ ...conn, apiKey: key });
    const data = await readSales(call);
    return asWriter(session, db, async (tx, t, access) => {
      requireOwner(access);
      if (access.org.id !== orgId) return stop("The firm changed. Sign in again.");
      const clients = await tx.select().from(s.clients).where(eq(s.clients.orgId, orgId));
      const knownTasks = await tx.select().from(s.projectTasks).where(eq(s.projectTasks.orgId, orgId));
      const mapped = new Map<number, string>();
      for (const project of t.projects) {
        if (!project.odooId) continue;
        if (mapped.has(project.odooId)) conflict();
        mapped.set(project.odooId, project.id);
        const partner = data.byProject.get(project.odooId)?.order_partner_id[0];
        if (!partner) continue;
        const client = clients.find((c) => c.id === project.clientId);
        if (!client) return conflict();
        if (client.odooPartnerId === partner) continue;
        if (client.odooPartnerId || clients.some((c) => c.odooPartnerId === partner)) conflict();
        await tx.update(s.clients).set({ odooPartnerId: partner }).where(eq(s.clients.id, client.id));
        client.odooPartnerId = partner;
      }
      let projects = 0, tasks = 0;
      const imported = new Set<number>();
      for (const project of data.projects) {
        const line = data.byProject.get(project.id)!;
        const [partner, title] = line.order_partner_id;
        let client = clients.find((c) => c.odooPartnerId === partner);
        if (!client) {
          const code = `ODOO-C${partner}`;
          if (clients.some((c) => c.code.toUpperCase() === code)) conflict();
          [client] = await tx.insert(s.clients).values({
            orgId, odooPartnerId: partner, name: text(title), code, billable: true, private: true, aliases: [], domains: [],
          }).returning();
          clients.push(client!);
        }
        if (client!.archivedAt) continue;
        let destination = mapped.get(project.id);
        if (destination) {
          const existing = t.projects.find((p) => p.id === destination)!;
          if (existing.clientId !== client!.id) conflict();
          if (existing.odooName !== String(project.name)) await tx.update(s.projects).set({ odooName: String(project.name) }).where(eq(s.projects.id, existing.id));
          if (existing.archivedAt) continue;
        } else {
          const code = `ODOO-P${project.id}`;
          if (t.projects.some((p) => p.code.toUpperCase() === code)) conflict();
          const [created] = await tx.insert(s.projects).values({
            orgId, clientId: client!.id, odooId: project.id, name: text(project.name), odooName: String(project.name), code, billable: true, keywords: [],
          }).returning();
          destination = created!.id;
          projects++;
        }
        for (const order of data.orderIds.get(project.id)!) imported.add(order);
        for (const task of data.tasks.filter((task) => m2o(task.project_id) === project.id)) {
          const old = knownTasks.find((k) => k.odooId === task.id);
          if (old && old.projectId !== destination) return stop("A task moved to another project in Odoo. Check its project before importing.");
          if (old) continue;
          let name = text(task.name);
          for (let attempt = 1; knownTasks.some((k) => k.projectId === destination && k.name.toLowerCase() === name.toLowerCase()); attempt++) {
            const suffix = attempt === 1 ? ` (#${task.id})` : ` (#${task.id}-${attempt})`;
            name = text(task.name).slice(0, 120 - suffix.length) + suffix;
          }
          const [created] = await tx.insert(s.projectTasks).values({ orgId, projectId: destination, name, odooId: task.id }).returning();
          knownTasks.push(created!);
          tasks++;
        }
      }
      const skipped = data.orders - imported.size;
      await audit(tx, access, "org.odoo_sales", `org:${orgId}`, `${projects} projects, ${tasks} tasks, ${skipped} orders without active projects`);
      return { projects, tasks, skipped };
    }, "clients");
  });
}
