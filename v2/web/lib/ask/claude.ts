import Anthropic from "@anthropic-ai/sdk";

// The desktop app's Ask model and effort (v2/retrieval/anthropicApi.ts), so both answer alike; a test keeps them equal.
export const ASK_MODEL = "claude-opus-5-5";
export const ASK_EFFORT = "low";
// Micro-dollars per token for ASK_MODEL, as v2/engine/backends.ts prices it.
export const ASK_RATE = { input: 4, output: 20 };

export type Call = { id: string; name: string; input: unknown };
export type Turn = { text: string; calls: Call[]; content: Anthropic.ContentBlockParam[]; inputTokens: number; outputTokens: number };
export type TurnRequest = { system: string; tools: Anthropic.Tool[]; messages: Anthropic.MessageParam[]; schema: Record<string, unknown> };

/** One round with the model: the text so far as it streams, then the whole turn. Tests stand a scripted one in. */
export interface AskModel {
  turn(req: TurnRequest, onText: (soFar: string) => void, signal?: AbortSignal): Promise<Turn>;
}

/** A failure the admin sees as it is worded. */
export class AskFailure extends Error {}

export function askKey(): string | null {
  return process.env.ANTHROPIC_API_KEY?.trim() || null;
}

function problem(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return "Claude refused the firm’s Anthropic API key, so Ask can’t answer. Whoever runs the dashboard needs to check ANTHROPIC_API_KEY.";
  }
  if (e instanceof Anthropic.RateLimitError) return "Claude is taking too many questions right now. Try again in a minute.";
  if (e instanceof Anthropic.APIError && /credit balance/i.test(e.message)) {
    return "The firm’s Anthropic account is out of credit, so Claude can’t answer. Whoever runs the dashboard can top it up.";
  }
  return "Couldn’t reach Claude. Try again.";
}

export function claude(apiKey: string): AskModel {
  const client = new Anthropic({ apiKey, timeout: 60_000 });
  return {
    async turn(req, onText, signal) {
      let text = "";
      let m: Anthropic.Message;
      try {
        const stream = client.messages.stream(
          {
            model: ASK_MODEL,
            max_tokens: 8000,
            system: req.system,
            tools: req.tools,
            messages: req.messages,
            output_config: { effort: ASK_EFFORT, format: { type: "json_schema", schema: req.schema } },
          },
          { signal },
        );
        stream.on("text", (t) => onText((text += t)));
        m = await stream.finalMessage();
      } catch (e) {
        throw new AskFailure(problem(e));
      }
      if (m.stop_reason === "refusal") throw new AskFailure("Claude declined to answer that.");
      if (m.stop_reason === "max_tokens") throw new AskFailure("The answer ran too long. Try a narrower question.");
      const u = m.usage;
      return {
        text: m.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""),
        calls: m.content.flatMap((b) => (b.type === "tool_use" ? [{ id: b.id, name: b.name, input: b.input }] : [])),
        content: m.content as Anthropic.ContentBlockParam[],
        inputTokens: u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
        outputTokens: u.output_tokens,
      };
    },
  };
}
