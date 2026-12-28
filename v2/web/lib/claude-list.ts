import type { WaitingClient } from "./data/waiting";

const MESSAGE = "Look at the clients I serve, from the reports I review or have sent and the people I email. Make a list of 10 to 20 clients. Show me the list and wait for me to say which ones are right. Then send those to Daylens.";
export const claudeChat = `https://claude.ai/new?${new URLSearchParams({ q: MESSAGE })}`;

export const connectClaude = (address: string) => `https://claude.ai/customize/connectors?${new URLSearchParams({ modal: "add-custom-connector", connectorName: "Daylens", connectorUrl: address })}`;

export type WaitFor = "checking" | "connecting" | "waiting";
export type Result = "connect" | "chat" | "failed" | "timeout" | WaitingClient[];

/** Check on return from Claude. Keep checking while both windows are visible, until there's a list to review. */
export function waitForClaude(step: WaitFor, read: () => Promise<{ connected: boolean; rows: WaitingClient[] }>, show: (result: Result) => void) {
  let timer: ReturnType<typeof setTimeout>;
  let busy = false;
  let stopped = false;
  const until = Date.now() + 5 * 60_000;
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", check);
  };
  async function check() {
    if (document.hidden || busy || stopped) return;
    clearTimeout(timer);
    busy = true;
    try {
      const { rows, connected } = await read();
      if (stopped) return;
      if (rows.length) show(rows);
      else if (connected && step !== "waiting") show("chat");
      else if (!connected && step !== "connecting") show("connect");
      else if (Date.now() >= until) show("timeout");
      else {
        timer = setTimeout(check, 5000);
        return;
      }
    } catch {
      if (stopped) return;
      show("failed");
    } finally {
      busy = false;
    }
    stop();
  }
  document.addEventListener("visibilitychange", check);
  void check();
  return stop;
}
