import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AssignDialog } from "@/app/(admin)/clients/ClientsScreen";
import type { Catalog, CatalogProject } from "@/lib/data/queries";

describe("Assigning a project", () => {
  it("starts with no dates, so a new firm's earlier work can go on that week's timesheet", () => {
    const project = { id: "p1", name: "Spring pricing review", assignments: [] } as unknown as CatalogProject;
    const data = { assignable: { teams: [{ id: "t1", name: "Accounting" }], members: [{ id: "m1", name: "Aline Keza" }] } } as unknown as Catalog;
    const html = renderToStaticMarkup(createElement(AssignDialog, { project, data, onClose: () => {}, notify: () => {} }));
    const dates = [...html.matchAll(/<input type="date"[^>]*>/g)].map(([tag]) => /value="([^"]*)"/.exec(tag)?.[1] ?? "");
    expect(dates).toEqual(["", ""]);
  });
});
