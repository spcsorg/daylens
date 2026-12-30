import { expect, it, vi } from "vitest";
import { allow } from "@/app/oauth/authorize/actions";
import { requestChange, disconnectRequests } from "@/app/my-week/actions";
import { allowClaude, changeConnection } from "@/lib/data/claude";
import { requestWeekChange } from "@/lib/data/week-changes";

vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(path); } }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ memberId: "new-member" }) }));
vi.mock("@/lib/web-config", () => ({ webOrigin: () => "https://work.example" }));
vi.mock("@/lib/data/week-changes", () => ({ requestWeekChange: vi.fn() }));
vi.mock("@/lib/data/claude", async (original) => ({
  ...await original<typeof import("@/lib/data/claude")>(), allowClaude: vi.fn(), changeConnection: vi.fn(),
}));

const params = {
  client_id: "claude", redirect_uri: "https://claude.ai/api/mcp/auth_callback",
  response_type: "code", code_challenge_method: "S256", code_challenge: "a".repeat(43), state: "keep-me",
};

it.each(["changes", "clients"] as const)("shows consent again for %s if the member changed in another tab", async (purpose) => {
  await expect(allow(params, "previous-member", purpose)).rejects.toThrow("/oauth/authorize?" + new URLSearchParams(params));
  expect(allowClaude).not.toHaveBeenCalled();
});

it("leaves a newly signed-in person's week and connector untouched by another member's open tab", async () => {
  expect(await requestChange("previous-member", "2031-03-03", 2, "Correct a meeting")).toContain("account changed");
  await expect(disconnectRequests("previous-member")).rejects.toThrow("account changed");
  expect(requestWeekChange).not.toHaveBeenCalled();
  expect(changeConnection).not.toHaveBeenCalled();
});
