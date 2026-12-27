import { expect, it } from "vitest";
import writeXlsxFile from "write-excel-file/node";
import type { SetupPerson } from "@/lib/data/setup";
import { cells, clientProblems, clientsFrom, peopleFrom, peopleProblems, readFile, type DraftClient } from "@/lib/domain/lists";

const teams = [{ id: "a", name: "Audit" }, { id: "t", name: "Tax" }];
const firm = { teams, clients: [], archived: [] };
const marlow: DraftClient = { id: "1", name: "Marlow Bakery", code: "MAR", billable: true, private: false, own: false, teamIds: ["a"], projects: [{ id: "p", name: "2026 audit" }] };
const box = (text: string, teamId: string | null = "a") => ({ teamId, rows: cells(text) });
const short = ({ rows }: { rows: DraftClient[] }) => rows.map((c) => [c.name, c.code, c.teamIds.join(), ...c.projects.map((p) => p.name)]);

it("reads a client and its projects from each line, under the box's team", () => {
  const out = clientsFrom([box("1. Marlow Bakery, 2026 audit\n• Hollin Estates, Ltd, Year-end audit, Tax\n\n"), box("marlow bakery, VAT review", "t")], firm);
  expect(short(out)).toEqual([["Marlow Bakery", "MAR", "a,t", "2026 audit", "VAT review"], ["Hollin Estates, Ltd", "HOL", "a", "Year-end audit", "Tax"]]);
  expect(out.found).toBe(3);
});

it("reads quoted cells, and a quote that never closes", () => {
  expect(cells('"Smith, Jones & Co",Audit\r\n"Say ""hi""",Tax')).toEqual([["Smith, Jones & Co", "Audit"], ['Say "hi"', "Tax"]]);
  expect(cells('"Marlow Bakery\nOakmere Hotels')).toEqual([["Marlow Bakery"], ["Oakmere Hotels"]]);
});

it("reads columns by their titles wherever they are, and team names as headings", () => {
  const titled = clientsFrom([box("Client list 2026\nTeam\tCode\tClient name\tProject\tBillable\nTax\tDF 1\tDunmore Freight\tCustoms advice\tNo", null)], firm);
  expect(short(titled)).toEqual([["Dunmore Freight", "DF-1", "t", "Customs advice"]]);
  expect(titled.rows[0]!.billable).toBe(false);
  expect(short(clientsFrom([box("Audit\nOakmere Hotels\nTax\nFenwick Textiles\nPelham Dairy, Audit", null)], firm)))
    .toEqual([["Oakmere Hotels", "OAK", "a"], ["Fenwick Textiles", "FEN", "t"], ["Pelham Dairy", "PEL", "a"]]);
});

it("makes codes nothing else has, and gives a removed client its own back", () => {
  const out = clientsFrom([box("Marsh Farms\nMarlow Bakery\nTamsin Foods")], { ...firm, clients: [{ ...marlow, name: "Marina Hotels" }], archived: [{ name: "Tamsin Foods", code: "TF" }] });
  expect(out.rows.map((c) => c.code)).toEqual(["MAR2", "MAR3", "TF"]);
  expect(clientProblems(out.rows, { ...firm, clients: [{ ...marlow, name: "Marina Hotels" }], archived: [{ name: "Tamsin Foods", code: "TF" }] })).toEqual({});
});

it("adds only what's new to a client the firm has", () => {
  const has = { ...firm, clients: [marlow] };
  expect(clientsFrom([box("Marlow Bakery, 2026 Audit")], has)).toEqual({ rows: [], found: 1, here: 1 });
  const { rows } = clientsFrom([box("Marlow Bakery, VAT review", "t")], has);
  expect(rows).toMatchObject([{ here: true, code: "MAR", teamIds: ["a", "t"], projects: [{ name: "VAT review" }] }]);
  expect(clientProblems(rows, has)).toEqual({});
});

it("says what each line needs before it can be added", () => {
  const { rows } = clientsFrom([box("Client,Code,Project\nMarlow Bakery,MAR,2026 audit\nLarkspur Schools,MAR,Grant audit\n,,VAT review", null)], firm);
  expect(Object.values(clientProblems(rows, firm))).toEqual([{ field: "code", text: "Two clients have the code MAR. Change one." }, { field: "name", text: "This line has no client name." }]);
});

const people = { teams, domains: ["calderwood.example"], emails: ["ines@calderwood.example"] };
const who = ({ rows }: { rows: SetupPerson[] }) => rows.map((p) => [p.name, p.email, p.teamId, p.role]);

it("reads people from lines, columns and an email's addresses", () => {
  expect(who(peopleFrom([box("Clara Nshuti, Clara@calderwood.example, Audit, Director\nBruno Keza bruno@calderwood.example", null)], people)))
    .toEqual([["Clara Nshuti", "clara@calderwood.example", "a", "director"], ["Bruno Keza", "bruno@calderwood.example", null, "staff"]]);
  expect(who(peopleFrom([box("Clara Nshuti <clara@calderwood.example>; Bruno Keza <bruno@calderwood.example>", null)], people)).map((x) => x[0])).toEqual(["Clara Nshuti", "Bruno Keza"]);
  expect(who(peopleFrom([box("First name,Surname,Work email,Department\nGrace,Uwera,grace@calderwood.example,Tax", null)], people))).toEqual([["Grace Uwera", "grace@calderwood.example", "t", "staff"]]);
});

it("says what each person needs before they can be added", () => {
  const { rows, here } = peopleFrom([box("Ines Mukamana, ines@calderwood.example\nLeon Bizimana\nBruno Keza, bruno@mail.example\nSandrine Teta, st@calderwood.example\nPeter Ganza, st@calderwood.example\nDavid Mugabo, david@calderwood.example, Director", null)], people);
  expect(here).toBe(1);
  const problems = peopleProblems(rows, people);
  expect(rows.map((p) => problems[p.id]?.text)).toEqual(["Leon Bizimana needs a work email.", "Use a work email that ends in calderwood.example.", undefined, "This work email is already here.", "Pick their team first."]);
});

it("reads an Excel file's sheets by team, and refuses what isn't a list", async () => {
  const row = (...values: string[]) => values.map((value) => ({ value }));
  const book = await writeXlsxFile([
    { data: [row("Read this first")], sheet: "Notes" },
    { data: [row("Client", "Project"), row("Marlow Bakery", "2026 audit")], sheet: "Audit" },
    { data: [row("Fenwick Textiles", "Transfer pricing")], sheet: "Tax" },
  ]).toBuffer();
  const sheets = await readFile(new File([new Uint8Array(book)], "clients.xlsx"), teams);
  expect(short(clientsFrom(sheets, firm))).toEqual([["Marlow Bakery", "MAR", "a", "2026 audit"], ["Fenwick Textiles", "FEN", "t", "Transfer pricing"]]);
  expect(short(clientsFrom(await readFile(new File([new Uint8Array([0x43, 0x61, 0x66, 0xe9])], "clients.csv"), teams), firm))).toEqual([["Café", "CAF", ""]]);
  await expect(readFile(new File(["%PDF"], "clients.pdf"), teams)).rejects.toThrow();
});
