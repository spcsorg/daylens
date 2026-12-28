import { Children, isValidElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { SetupStep } from "@/app/setup/SetupFrame";
import { ShareStep } from "@/app/setup/share/ShareStep";
import { PaperCalendar } from "@/app/setup/share/PaperCalendar";
import { CopyButton } from "@/app/ui/CopyButton";
import type { Setup } from "@/lib/data/setup";

const { finish, firstDay, notify, push } = vi.hoisted(() => ({ finish: vi.fn(), firstDay: vi.fn(), notify: vi.fn(), push: vi.fn() }));
vi.mock("@/app/setup/actions", () => ({ finish, firstDay }));
vi.mock("next/navigation", () => ({ usePathname: () => "/setup/clients", useRouter: () => ({ push }) }));
vi.mock("@/app/ui/controls", () => ({ useToast: () => [null, notify], ToastView: () => null }));

// Drive the handlers without a browser, keeping state between renders.
let index = 0;
let pending: Promise<void>;
const state: unknown[] = [];
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useRef: () => ({ current: null }),
  useTransition: () => [false, (run: () => Promise<void>) => (pending = run())],
  useState: (initial: unknown) => {
    const i = index++;
    if (!(i in state)) state[i] = initial;
    return [state[i], (v: unknown) => { state[i] = typeof v === "function" ? v(state[i]) : v; }];
  },
}));

type Control = { children?: ReactNode; onClick: () => Promise<void>; onCopy: () => void; onPick: (day: string) => void; value: string };
function control(render: () => ReactNode, type: string | typeof PaperCalendar, label?: string) {
  index = 0;
  function find(node: ReactNode): Control | undefined {
    if (!isValidElement<Control>(node)) return;
    if (node.type === type && (!label || node.props.children === label)) return node.props;
    return Children.toArray(node.props.children).map(find).find(Boolean);
  }
  return find(render())!;
}

beforeEach(() => {
  state.length = 0;
  vi.clearAllMocks();
});

it("allows Continue after copying the fallback text by hand", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("blocked")) } });
  try {
    const onCopied = vi.fn();
    const render = () => CopyButton({ text: "https://example.org/start", children: "Copy link", onCopied });
    await control(render, "button").onClick();
    expect(onCopied).not.toHaveBeenCalled();
    control(render, "textarea").onCopy();
    expect(onCopied).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("retries finishing the step without adding the same clients twice", async () => {
  finish.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ ok: true });
  const save = vi.fn().mockResolvedValue(true);
  const render = () => SetupStep({ title: "Clients", children: null, card: null, go: { save } });
  await control(render, "button", "Continue").onClick();
  expect(notify).toHaveBeenCalledWith({ error: true, text: expect.stringContaining("Check your connection") });
  expect(push).not.toHaveBeenCalled();
  await control(render, "button", "Continue").onClick();
  expect(save).toHaveBeenCalledOnce();
  expect(push).toHaveBeenCalledWith("/setup/people");
});

it("restores the first day after a dropped request and accepts a retry", async () => {
  firstDay.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ ok: true });
  const today = "2031-03-03";
  const calendar = () => control(() => ShareStep({ data: { firstDay: today, you: "Lake" } as Setup, today, suggested: today, link: "https://example.org/start" }), PaperCalendar);
  calendar().onPick("2031-03-04");
  await pending;
  expect(notify).toHaveBeenCalledWith({ error: true, text: expect.stringContaining("Check your connection") });
  expect(calendar().value).toBe(today);
  calendar().onPick("2031-03-04");
  await pending;
  expect(firstDay).toHaveBeenCalledTimes(2);
  expect(calendar().value).toBe("2031-03-04");
});
