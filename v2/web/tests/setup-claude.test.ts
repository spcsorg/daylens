import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { CheckScreen } from "@/app/(admin)/clients/check/CheckScreen";
import { claudeList } from "@/app/(admin)/clients/check/actions";
import { ClientsStep } from "@/app/setup/clients/ClientsStep";
import { claudeChat, connectClaude, waitForClaude } from "@/lib/claude-list";
import { getClaude } from "@/lib/data/claude";
import type { Setup } from "@/lib/data/setup";
import { getWaiting } from "@/lib/data/waiting";
import { requireSession } from "@/lib/session";

vi.mock("next/navigation", () => ({ usePathname: () => "/setup/clients", useRouter: () => ({}) }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/data/claude", () => ({ getClaude: vi.fn() }));
vi.mock("@/lib/data/waiting", () => ({ getWaiting: vi.fn() }));

it("offers Claude alongside upload only when setup has a connector", () => {
  const data = { firm: "Elm", you: "Lio", clients: [], archived: [], teams: [] } as unknown as Setup;
  const claude = { address: "https://work.example/mcp", memberId: "owner" };
  expect(renderToStaticMarkup(createElement(ClientsStep, { data, claude }))).toMatch(/Upload a document.*Open in Claude/);
  expect(renderToStaticMarkup(createElement(ClientsStep, { data }))).not.toContain("Open in Claude");
  expect(new URL(connectClaude(claude.address)).searchParams.get("connectorUrl")).toBe(claude.address);
  expect(new URL(claudeChat).searchParams.get("q")).toMatch(/Show me the list and wait.*send those to Daylens/);
});

it("checks the owner's connection, waits for their list and shows what Add would do", async () => {
  const session = { memberId: "owner" };
  const status = { firm: "Elm", email: "lio@elm.example", connected: false, waiting: 0 };
  const rows = [{ id: "row", name: "Elm Bakery", isNew: true, project: "Audit", teamIds: ["t"], team: "Accounts" }];
  vi.mocked(requireSession).mockResolvedValue(session);
  vi.mocked(getClaude).mockResolvedValueOnce(status).mockResolvedValueOnce({ ...status, connected: true })
    .mockResolvedValueOnce({ ...status, connected: true }).mockResolvedValueOnce({ ...status, connected: true, waiting: 1 });
  vi.mocked(getWaiting).mockResolvedValue(rows);

  const read = () => claudeList("owner");
  const show = vi.fn();
  vi.useFakeTimers();
  vi.stubGlobal("document", new EventTarget());
  try {
    waitForClaude("checking", read, show);
    await vi.advanceTimersByTimeAsync(0);
    expect(show).toHaveBeenLastCalledWith("connect");
    waitForClaude("connecting", read, show);
    await vi.advanceTimersByTimeAsync(0);
    expect(show).toHaveBeenLastCalledWith("chat");
    expect(getWaiting).not.toHaveBeenCalled();
    waitForClaude("waiting", read, show);
    await vi.advanceTimersByTimeAsync(5000);
    expect(show).toHaveBeenLastCalledWith(rows);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(getClaude).toHaveBeenCalledTimes(4);
    expect(getWaiting).toHaveBeenCalledWith(session);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
  const html = renderToStaticMarkup(createElement(CheckScreen, { rows, onClose: () => {} }));
  expect(html).toMatch(/role="dialog".*Check the list.*Elm Bakery.*Audit.*Accounts.*Add 1/);

  vi.mocked(requireSession).mockResolvedValue({ memberId: "someone-else" });
  await expect(claudeList("owner")).rejects.toThrow();
  expect(getWaiting).toHaveBeenCalledTimes(1);
});
