import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { SetupFrame } from "@/app/setup/SetupFrame";
import { FirmStep } from "@/app/setup/firm/FirmStep";
import { Photos } from "@/app/ui/Avatar";
import type { Setup } from "@/lib/data/setup";

vi.mock("next/navigation", () => ({ usePathname: () => "/setup/firm", useRouter: () => ({}) }));
vi.mock("@/app/setup/actions", () => ({}));

it("keeps the sun accessible without advertising it, and shows the team's saved photo", () => {
  const data = {
    name: "Lake & Linden", firm: "Lake",
    teams: [{ id: "tax", name: "Tax", people: 1, clients: 0 }],
    seen: [{ id: "lio", name: "Lio Vale", teamIds: ["tax"] }],
  } as Setup;
  const children = createElement(Photos, { saved: { lio: 3 } }, createElement(FirmStep, { data }));
  const html = renderToStaticMarkup(createElement(SetupFrame, null, children));
  expect(html).toContain('role="slider"');
  expect(html).toContain('aria-label="Sun, morning to evening"');
  expect(html).not.toMatch(/drag the sun/i);
  expect(html).toContain('/photos/lio?v=3');
  expect(html).not.toMatch(/working days|due day|time zone|core hours/i);
});
