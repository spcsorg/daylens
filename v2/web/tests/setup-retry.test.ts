import { Children, isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OdooTab } from "@/app/(admin)/settings/SettingsScreen";
import { SetupStep } from "@/app/setup/SetupFrame";
import { ShareStep } from "@/app/setup/share/ShareStep";
import { PaperCalendar } from "@/app/setup/share/PaperCalendar";
import { CopyLink, Download } from "@/app/start/Start";
import { installerLink } from "@/app/start/actions";
import { CopyButton } from "@/app/ui/CopyButton";
import { ExportButtons } from "@/app/ui/ExportButtons";
import type { Setup } from "@/lib/data/setup";

const { finish, firstDay, notify, push } = vi.hoisted(() => ({ finish: vi.fn(), firstDay: vi.fn(), notify: vi.fn(), push: vi.fn() }));
vi.mock("@/app/setup/actions", () => ({ finish, firstDay }));
const { saveOdooConnection } = vi.hoisted(() => ({ saveOdooConnection: vi.fn() }));
vi.mock("@/app/(admin)/settings/actions", () => ({ saveOdooConnection }));
vi.mock("@/app/start/actions", () => ({ installerLink: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/setup/clients", useRouter: () => ({ push }) }));
vi.mock("@/app/ui/controls", () => ({ useToast: () => [null, notify], ToastView: () => null }));

// Drive the handlers without a browser, keeping state between renders.
let index = 0;
let busy = false;
let pending: Promise<void>;
const state: unknown[] = [];
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useRef: () => ({ current: null }),
  useEffect: () => {},
  useId: () => "menu",
  useContext: () => "firm",
  useTransition: () => [busy, (run: () => Promise<void>) => {
    busy = true;
    pending = run().finally(() => { busy = false; });
    return pending;
  }],
  useState: (initial: unknown) => {
    const i = index++;
    if (!(i in state)) state[i] = initial;
    return [state[i], (v: unknown) => { state[i] = typeof v === "function" ? v(state[i]) : v; }];
  },
}));

type Control = {
  "aria-label"?: string;
  children?: ReactNode;
  onClick: () => Promise<void>;
  onCopy: () => void;
  onCopied: () => void;
  onPick: (day: string) => void;
  onSubmit: (event: { preventDefault: () => void }) => void;
  onChange: (event: { target: { value: string } }) => void;
  value: string;
};
function control(render: () => ReactNode, type: string | typeof CopyButton | typeof PaperCalendar, label?: string) {
  index = 0;
  function find(node: ReactNode): Control | undefined {
    if (!isValidElement<Control>(node)) return;
    if (node.type === type && (!label || node.props.children === label || node.props["aria-label"] === label)) return node.props;
    return Children.toArray(node.props.children).map(find).find(Boolean);
  }
  return find(render())!;
}

beforeEach(() => {
  state.length = 0;
  vi.clearAllMocks();
});

afterEach(() => { vi.unstubAllGlobals(); });

it("shows an Odoo failure without field errors and lets the owner retry", async () => {
  saveOdooConnection.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ ok: true });
  const odoo = { url: "https://example.org", database: "test", login: "office@example.org" };
  const render = () => OdooTab({ odoo, canEdit: true });
  control(render, "input", "Odoo database").onChange({ target: { value: "office" } });
  const submit = () => {
    control(render, "form").onSubmit({ preventDefault: vi.fn() });
    return pending;
  };
  await submit();
  expect(notify).toHaveBeenCalledWith({ error: true, text: "Couldn’t save: Daylens didn’t answer. Try again." });
  expect(control(render, "input", "Odoo database").value).toBe("office");
  await submit();
  expect(notify).toHaveBeenLastCalledWith({ text: "Saved. Odoo accepted the connection" });
});

it("keeps server error pages out of export notices and still explains a signed-out retry", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(new Response("<html>Bad gateway</html>", { status: 502, headers: { "Content-Type": "text/html" } }))
    .mockResolvedValueOnce(new Response("Couldn’t export: you’re signed out. Sign in again.", { status: 401 })));
  const render = () => ExportButtons({ table: "people", params: {} });
  await control(render, "button", "CSV").onClick();
  expect(notify).toHaveBeenLastCalledWith({ error: true, text: "Couldn’t export: the file didn’t build. Try again." });
  await control(render, "button", "CSV").onClick();
  expect(notify).toHaveBeenLastCalledWith({ error: true, text: "Couldn’t export: you’re signed out. Sign in again." });
});

it("offers manual copying on Start when there is no clipboard API", async () => {
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("window", { location: { origin: "https://example.org" } });
  await control(CopyLink, "button").onClick();
  expect(control(CopyLink, "button").children).toBe("Copy the address above");
});

it("allows Continue after copying the fallback text by hand", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("blocked")) } });
  const onCopied = vi.fn();
  const render = () => CopyButton({ text: "https://example.org/start", children: "Copy link", onCopied });
  await control(render, "button").onClick();
  expect(onCopied).not.toHaveBeenCalled();
  control(render, "textarea").onCopy();
  expect(onCopied).toHaveBeenCalledOnce();
});

it("retries finishing the step without adding the same clients twice", async () => {
  finish.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ ok: true });
  const save = vi.fn().mockResolvedValue(true);
  const render = () => SetupStep({ title: "Clients", children: null, go: { save } });
  await control(render, "button", "Continue").onClick();
  expect(notify).toHaveBeenCalledWith({ error: true, text: expect.stringContaining("Check your connection") });
  expect(push).not.toHaveBeenCalled();
  await control(render, "button", "Continue").onClick();
  expect(save).toHaveBeenCalledOnce();
  expect(push).toHaveBeenCalledWith("/setup/people");
});

it("waits for the first day to save and restores the exact invitation on failure", async () => {
  firstDay.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ ok: true });
  const today = "2031-03-03";
  const render = () => ShareStep({ data: { firstDay: today, you: "Lake" } as Setup, today, suggested: today, link: "https://example.org/start" });
  const calendar = () => control(render, PaperCalendar);
  const message = "Start Monday 3 March. Meet Tuesday 4 March.";
  control(render, "textarea").onChange({ target: { value: message } });
  calendar().onPick("2031-03-04");
  expect(calendar().onPick).toBeUndefined();
  await pending;
  expect(notify).toHaveBeenCalledWith({ error: true, text: expect.stringContaining("Check your connection") });
  expect(calendar().value).toBe(today);
  expect(control(render, "textarea").value).toBe(message);
  calendar().onPick("2031-03-04");
  await pending;
  expect(firstDay).toHaveBeenCalledTimes(2);
  expect(calendar().value).toBe("2031-03-04");
});

it("reconfirms the displayed first day after a lost reply before finishing", async () => {
  const today = "2031-03-03";
  const render = () => ShareStep({ data: { firstDay: today, you: "Lake" } as Setup, today, suggested: today, link: "https://example.org/start" });
  firstDay.mockRejectedValueOnce(new Error("reply lost")).mockResolvedValueOnce({ ok: true });
  finish.mockResolvedValueOnce({ ok: true });
  control(render, CopyButton, "Copy link").onCopied();
  control(render, PaperCalendar).onPick("2031-03-04");
  await pending;
  await control(render, "button", "Continue").onClick();
  expect(firstDay).toHaveBeenLastCalledWith(today);
  expect(finish).toHaveBeenCalledWith("share");
});

it("gets the Mac archive and shows Mac setup steps", async () => {
  const assign = vi.fn();
  vi.stubGlobal("window", { location: { assign } });
  vi.mocked(installerLink).mockResolvedValueOnce("https://downloads.example/fixture.zip");
  const render = () => Download({ email: "river@fixture.example", firm: "Meadow", ask: null, platform: "darwin" });
  await control(render, "button", "Download for Mac").onClick();
  expect(installerLink).toHaveBeenCalledWith("darwin");
  expect(assign).toHaveBeenCalledWith("https://downloads.example/fixture.zip");
  expect(control(render, "b", "Applications")).toBeDefined();
  expect(control(render, "b", "Run anyway")).toBeUndefined();
});
