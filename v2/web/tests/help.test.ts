import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import Help from "@/app/help/page";

// Someone reads this before they have an account, so it can't ask who they are.
vi.mock("@/lib/session", () => { throw new Error("Help needs no session"); });
vi.mock("@/app/start/actions", () => ({ installerLink: async () => null }));

it("answers each question it lists, for anyone with the address", () => {
  const html = renderToStaticMarkup(Help());
  const asked = [...html.matchAll(/<a href="#([^"]+)">([^<]+)<\/a>/g)];
  expect(asked.length).toBeGreaterThan(9);
  for (const [, id, ask] of asked) expect(html).toMatch(new RegExp(`<section id="${id}"><h2>${ask!.replace("?", "\\?")}</h2><p>`));
});
