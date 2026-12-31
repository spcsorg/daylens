import { expect, it } from "vitest";
import { firmFaults, type FirmFile } from "@/lib/data/firm-file";
import { firmLinks, linkCounts } from "@/lib/data/firm-links";

const file: FirmFile = {
  name: "Acme", domains: ["acme.example"], timeZone: "UTC",
  owner: { name: "Owner", email: "owner@acme.example", reportsTo: "lead@acme.example" },
  people: [{ name: "Lead", email: "lead@acme.example" }],
  clients: [{ name: "A", projects: ["Books"] }, { name: "B", projects: ["Books"] }],
  projectAssignments: [
    { client: "A", project: "Books", assignedPeople: [" OWNER@acme.example "] },
    { client: "B", project: " books ", assignedPeople: ["owner@acme.example"] },
  ],
};

it("matches trimmed names within a client and includes the owner", () => {
  expect(firmFaults(file)).toEqual([]);
  expect(linkCounts(firmLinks(file, []))).toEqual({ reportingLines: 1, assignments: 2 });
  expect(firmFaults({ ...file, projectAssignments: null })).toEqual(["projectAssignments: needs a list"]);
});

it("rejects unknown, ambiguous, duplicate and circular references without printing data", () => {
  const faults = firmFaults({
    ...file,
    people: [{ ...file.people![0], reportsTo: "owner@acme.example" }, { name: "X", email: "x@acme.example", reportsTo: "private@acme.example" }],
    clients: [{ name: "A", projects: ["Books", " books "] }],
    projectAssignments: [...file.projectAssignments!, file.projectAssignments![0], { client: "A", project: "Books", assignedPeople: ["private@acme.example"] }],
  });
  expect(faults).toEqual([
    "people[0].reportsTo: circular reporting line", "people[1].reportsTo: unknown manager",
    "clients[0].projects[1]: duplicate project", "projectAssignments[1]: unknown client or project",
    "projectAssignments[2].assignedPeople[0]: duplicate assignment", "projectAssignments[3].assignedPeople[0]: unknown person",
  ]);
  expect(firmFaults({ ...file, owner: { ...file.owner, reportsTo: file.owner.email } })).toEqual(["owner.reportsTo: circular reporting line"]);
});

it("keeps proposed assignments and managers out of the import until confirmed", () => {
  const proposed = {
    ...file, owner: { name: "Owner", email: file.owner.email, suggestedManager: "lead@acme.example" },
    projectAssignments: undefined, reviewOnly: { projectAssignments: file.projectAssignments },
  };
  expect(firmFaults(proposed)).toEqual([]);
  expect(firmLinks(proposed, [])).toEqual({ reports: [], placements: [] });
});
