import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Summary } from "@/app/ui/Summary";

it("says the summary couldn't load and keeps the database's error, with its IDs and dates, out of the server log", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const failed = new Error('select from daily_rollups where member_id = "6f1c2a9e-0000-4000-8000-000000000001" and date = 2026-11-17');
  const loading = Summary({ load: () => Promise.reject(failed) }) as ReactElement<{ children: ReactElement<object, (p: object) => Promise<ReactElement>> }>;
  const loaded = loading.props.children;
  const shown = renderToStaticMarkup(await loaded.type(loaded.props));
  expect(shown).toContain("The summary couldn’t load. Reload the page to try again.");
  expect(log).not.toHaveBeenCalled();
  log.mockRestore();
});
