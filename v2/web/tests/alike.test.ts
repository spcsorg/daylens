import { expect, it } from "vitest";
import { alike, finds, nameKey, within } from "@/lib/domain/alike";

const NAMES = ["Balaton Estates Ltd", "Balton Traders Rwanda Ltd", "Bolten Logistics", "Kigali Estates Ltd", "Harbour Foods Ltd", "M.T.K. Rwanda Plc", "Umuravumba Coffee", "Lakeside Breweries", "Silver Oak Hotels SARL", "Société Ibirunga"];
const first = (q: string) => NAMES.map((name) => ({ name, fit: finds(q, name) })).sort((a, b) => b.fit - a.fit)[0]!;

it("finds a client whose name is spelled another way, the right one first", () => {
  for (const [q, name] of [
    ["Bolton Estates", "Balaton Estates Ltd"], ["bolton e", "Balaton Estates Ltd"], ["Balton", "Balton Traders Rwanda Ltd"], ["harbor foods", "Harbour Foods Ltd"],
    ["mtk", "M.T.K. Rwanda Plc"], ["umuravunba cofee", "Umuravumba Coffee"], ["lake side brewery", "Lakeside Breweries"], ["Silveroak", "Silver Oak Hotels SARL"], ["societe ibirunga", "Société Ibirunga"],
  ] as const) {
    expect(first(q).name, q).toBe(name);
    expect(first(q).fit, q).toBeGreaterThan(0.75);
  }
});

it("finds nothing for a name that isn't there", () => {
  for (const q of ["Mara Tea", "Quillfeather", "", "&"]) expect(first(q).fit, q).toBeLessThan(0.5);
});

it("tells the same name from a close one", () => {
  expect(nameKey("SOCIETE IBIRUNGA LTD")).toBe(nameKey("Société Ibirunga"));
  expect(nameKey("Balaton Estates")).not.toBe(nameKey("Balton Estates"));
  expect(alike("Bolton Estates", "Balaton Estates Ltd")).toBeGreaterThan(0.8);
  expect(alike("Meridian Foods", "Meridian Motors")).toBeLessThan(0.6);
  expect(alike("Bolton", "Balaton Estates Ltd")).toBeLessThan(0.6);
});

it("finds a whole name inside a longer one, but not in words anyone uses", () => {
  for (const [part, name] of [["Acme", "Acme Rwanda"], ["Vantor Ltd", "Vantor Group"], ["Pelman", "Pellman Services Ltd"]] as const) expect(within(part, name), name).toBe(true);
  for (const [part, name] of [["Sun", "Sunrise Bakery"], ["Global Trading", "Vantor Global Trading"], ["Acme Foods", "Acme Motors"]] as const) expect(within(part, name), name).toBe(false);
});
