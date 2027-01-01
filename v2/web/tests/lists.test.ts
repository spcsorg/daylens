import { expect, it } from "vitest";
import writeXlsxFile from "write-excel-file/node";
import type { SetupPerson } from "@/lib/data/setup";
import { cells, clientProblems, clientsFrom, peopleFrom, peopleProblems, readFile, type DraftClient } from "@/lib/domain/lists";

const teams = [{ id: "a", name: "Accounting" }, { id: "t", name: "Tax" }];
const firm = { teams, clients: [], archived: [] };
const marlow: DraftClient = { id: "1", name: "Marlow Bakery", code: "MAR", billable: true, private: false, own: false, teamIds: ["a"], projects: [{ id: "p", name: "2026 audit" }] };
const box = (text: string, teamId: string | null = "a") => ({ teamId, rows: cells(text) });
const short = ({ rows }: { rows: DraftClient[] }) => rows.map((c) => [c.name, c.code, c.teamIds.join(), ...c.projects.map((p) => p.name)]);

it("reads a client and its projects from each line, under the box's team", () => {
  const out = clientsFrom([box("1. Marlow Bakery, 2026 audit\n• Hollin Estates, Ltd, Year-end audit, Tax\n\n"), box("marlow bakery, VAT review", "t")], firm);
  expect(short(out)).toEqual([["Marlow Bakery", "MAR1", "a,t", "2026 audit", "VAT review"], ["Hollin Estates, Ltd", "HOL1", "a", "Year-end audit", "Tax"]]);
  expect(out.found).toBe(3);
});

it("reads quoted cells, and a quote that never closes", () => {
  expect(cells('"Smith, Jones & Co",Accounting\r\n"Say ""hi""",Tax')).toEqual([["Smith, Jones & Co", "Accounting"], ['Say "hi"', "Tax"]]);
  expect(cells('"Marlow Bakery\nOakmere Hotels')).toEqual([["Marlow Bakery"], ["Oakmere Hotels"]]);
});

it("reads columns by their titles wherever they are, and team names as headings", () => {
  const titled = clientsFrom([box("Client list 2026\nTeam\tCode\tClient name\tProject\tBillable\nTax\tDF 1\tDunmore Freight\tCustoms advice\tNo", null)], firm);
  expect(short(titled)).toEqual([["Dunmore Freight", "DF-1", "t", "Customs advice"]]);
  expect(titled.rows[0]!.billable).toBe(false);
  expect(short(clientsFrom([box("Accounting\nOakmere Hotels\nTax\nFenwick Textiles\nPelham Dairy, Accounting", null)], firm)))
    .toEqual([["Oakmere Hotels", "OAK1", "a"], ["Fenwick Textiles", "FEN1", "t"], ["Pelham Dairy", "PEL1", "a"]]);
});

it("makes codes nothing else has, and gives a removed client its own back", () => {
  const out = clientsFrom([box("Marsh Farms\nMarlow Bakery\nTamsin Foods")], { ...firm, clients: [{ ...marlow, name: "Marina Hotels" }], archived: [{ name: "Tamsin Foods", code: "TF" }] });
  expect(out.rows.map((c) => c.code)).toEqual(["MAR1", "MAR2", "TF"]);
  expect(clientsFrom([box("Andover Group\nTheale Foods")], firm).rows.map((c) => c.code)).toEqual(["AND1", "THE1"]);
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

it("stops at a team it doesn't know, instead of leaving the client under none or under the sheet's", () => {
  const { rows } = clientsFrom([box("Client,Team\nDunmore Freight,Taxx\nPelham Dairy,Tax\nPelham Dairy,Adut")], firm);
  expect(short({ rows })).toEqual([["Dunmore Freight", "DUN1", ""], ["Pelham Dairy", "PEL1", "t"]]);
  expect(Object.values(clientProblems(rows, firm))).toEqual([{ field: "team", text: "“Taxx” isn’t one of your teams. Pick one." }, { field: "team", text: "“Adut” isn’t one of your teams. Pick one." }]);
  const has = { ...firm, clients: [marlow] };
  const known = clientsFrom([box("Client,Team\nMarlow Bakery,Adut", null)], has).rows;
  expect(clientProblems(known, has)[known[0]!.id]?.field).toBe("team");
});

it("keeps lines that disagree about a client apart, for someone to settle", () => {
  const list = (text: string, has = firm as Parameters<typeof clientsFrom>[1]) => {
    const { rows } = clientsFrom([box(text, null)], has);
    const problems = clientProblems(rows, has);
    return rows.map((c) => [c.code, c.private, problems[c.id]?.text]);
  };
  const twice = "Oakmere Hotels is on this list twice.";
  expect(list("Client,Code\nOakmere Hotels,OAK\nOakmere Hotels,OKH")).toEqual([["OAK", false, twice], ["OKH", false, twice]]);
  for (const order of ["Yes\nOakmere Hotels,No", "No\nOakmere Hotels,Yes"]) expect(list(`Client,Private\nOakmere Hotels,${order}`).map((x) => x[2])).toEqual([twice, twice]);
  expect(list("Client,Code,Project\nOakmere Hotels,,Audit 2026\nOakmere Hotels,OKH,VAT review")).toEqual([["OKH", false, undefined]]);
  const has = { ...firm, clients: [marlow] };
  expect(list("Client,Code\nMarlow Bakery,XYZ", has)).toEqual([["XYZ", false, "Marlow Bakery is already here, with the code MAR."]]);
  expect(list("Client,Code,Private\nMarlow Bakery,MAR,Yes", has)).toEqual([["MAR", true, "Marlow Bakery is already here, and it isn’t private."]]);
});

it("brings a removed client back as it was, unless the list says otherwise", () => {
  const has = { ...firm, archived: [{ name: "Tamsin Foods", code: "TF", private: true, billable: false }] };
  expect(clientsFrom([box("Tamsin Foods")], has).rows).toMatchObject([{ code: "TF", private: true, billable: false }]);
  expect(clientsFrom([box("Client,Private,Billable\nTamsin Foods,No,Yes")], has).rows).toMatchObject([{ private: false, billable: true }]);
  for (const nothing of ["N/A", "-", "none", ""]) expect(clientsFrom([box(`Client,Private\nTamsin Foods,${nothing}`)], has).rows).toMatchObject([{ private: true }]);
});

it("tells a client called like a team from a heading, when the list has a column for clients", () => {
  expect(short(clientsFrom([box("Client,Project\nOakmere Hotels,Audit 2026\nTax,\nPelham Dairy,VAT review", null)], firm)).map((x) => [x[0], x[2]])).toEqual([["Oakmere Hotels", ""], ["Tax", ""], ["Pelham Dairy", ""]]);
  expect(short(clientsFrom([box("Client,Project\nAccounting,\nOakmere Hotels,Audit 2026\nTax,\nPelham Dairy,VAT review", null)], firm)).map((x) => [x[0], x[2]])).toEqual([["Oakmere Hotels", "a"], ["Pelham Dairy", "t"]]);
  expect(short(clientsFrom([box("Client,Team\nTax,Accounting\nAccounting,", null)], firm)).map((x) => [x[0], x[2]])).toEqual([["Tax", "a"], ["Accounting", ""]]);
});

const people = { teams, domains: ["calderwood.example"], emails: ["ines@calderwood.example"], deactivatedEmails: [] };
const who = ({ rows }: { rows: SetupPerson[] }) => rows.map((p) => [p.name, p.email, p.teamId, p.role]);

it("reads people from lines, columns and an email's addresses", () => {
  expect(who(peopleFrom([box("Clara Nshuti, Clara@calderwood.example, Accounting, Director\nBruno Keza bruno@calderwood.example", null)], people)))
    .toEqual([["Clara Nshuti", "clara@calderwood.example", "a", "director"], ["Bruno Keza", "bruno@calderwood.example", null, "staff"]]);
  expect(who(peopleFrom([box("Clara Nshuti <clara@calderwood.example>; Bruno Keza <bruno@calderwood.example>", null)], people)).map((x) => x[0])).toEqual(["Clara Nshuti", "Bruno Keza"]);
  expect(who(peopleFrom([box("First name,Surname,Work email,Department\nGrace,Uwera,grace@calderwood.example,Tax", null)], people))).toEqual([["Grace Uwera", "grace@calderwood.example", "t", "staff"]]);
});

it("doesn't give a team called Admin the Admin role", () => {
  const firm = { ...people, teams: [...teams, { id: "office", name: "Admin" }] };
  const list = box("Linn Vale, linn@calderwood.example, Admin\nCal Reed, cal@calderwood.example, Admin, Approver", null);
  expect(who(peopleFrom([list], firm))).toEqual([
    ["Linn Vale", "linn@calderwood.example", "office", "staff"],
    ["Cal Reed", "cal@calderwood.example", "office", "approver"],
  ]);
});

it("keeps apostrophes in work emails when matching repeated addresses", () => {
  const list = box("Pip Row,  'O'ROW@Calderwood.example'  , Tax\nPip Row <o'row@calderwood.example>", null);
  expect(who(peopleFrom([list], people))).toEqual([["Pip Row", "o'row@calderwood.example", "t", "staff"]]);
});

it("matches a quoted address in a work email column to the same directory entry", () => {
  const list = box("Name,Work email\nPip Row, 'O'ROW@Calderwood.example' ", null);
  expect(peopleFrom([list], { ...people, emails: ["o'row@calderwood.example"] })).toEqual({ rows: [], found: 1, here: 1 });
});

it("says what each person needs before they can be added", () => {
  const { rows, here } = peopleFrom([box("Ines Mukamana, ines@calderwood.example\nLeon Bizimana\nBruno Keza, bruno@mail.example\nSandrine Teta, st@calderwood.example\nPeter Ganza, st@calderwood.example\nDavid Mugabo, david@calderwood.example, Director", null)], people);
  expect(here).toBe(1);
  const problems = peopleProblems(rows, people);
  expect(rows.map((p) => problems[p.id]?.text)).toEqual(["Leon Bizimana needs a work email.", "Use a work email that ends in calderwood.example.", "This work email is on this list twice.", "This work email is on this list twice.", "Pick their team first."]);
});

it("stops at a person's unknown team, and at two lines that disagree about them", () => {
  const list = (text: string) => {
    const { rows } = peopleFrom([box(text, null)], people);
    const problems = peopleProblems(rows, people);
    return rows.map((p) => [p.name, p.teamId, problems[p.id]?.text]);
  };
  const unknown = "“Taxx” isn’t one of your teams. Pick one.";
  expect(list("Name,Work email,Team\nGrace Uwera,grace@calderwood.example,Taxx")).toEqual([["Grace Uwera", null, unknown]]);
  expect(list("Grace Uwera, grace@calderwood.example, Taxx")).toEqual([["Grace Uwera", null, unknown]]);
  const grace = "Grace Uwera, grace@calderwood.example";
  expect(list(`${grace}, Tax\n${grace}, Tax\n${grace}`)).toEqual([["Grace Uwera", "t", undefined]]);
  const twice = "This work email is on this list twice.";
  expect(list(`${grace}, Tax\n${grace}, Accounting`).map((x) => x[2])).toEqual([twice, twice]);
  expect(list(`${grace}, Tax, Admin\n${grace}, Tax, Staff`).map((x) => x[2])).toEqual([twice, twice]);
});

it("reads an Excel file's sheets by team, and refuses what isn't a list", async () => {
  const row = (...values: string[]) => values.map((value) => ({ value }));
  const book = await writeXlsxFile([
    { data: [row("Read this first")], sheet: "Notes" },
    { data: [row("Client", "Project"), row("Marlow Bakery", "2026 audit")], sheet: "Accounting" },
    { data: [row("Fenwick Textiles", "Transfer pricing")], sheet: "Tax" },
  ]).toBuffer();
  const sheets = await readFile(new File([new Uint8Array(book)], "clients.xlsx"), teams);
  expect(short(clientsFrom(sheets, firm))).toEqual([["Marlow Bakery", "MAR1", "a", "2026 audit"], ["Fenwick Textiles", "FEN1", "t", "Transfer pricing"]]);
  expect(short(clientsFrom(await readFile(new File([new Uint8Array([0x43, 0x61, 0x66, 0xe9])], "clients.csv"), teams), firm))).toEqual([["Café", "CAF1", ""]]);
  await expect(readFile(new File(["%PDF"], "clients.pdf"), teams)).rejects.toThrow();
});
