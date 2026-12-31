/** Claude's own page for adding a connector, with Daylens filled in. It then works in Claude on the web, the phone, the app and Claude Code. */
export const addToClaude = (origin: string) =>
  `https://claude.ai/customize/connectors?${new URLSearchParams({ modal: "add-custom-connector", connectorName: "Daylens", connectorUrl: `${origin}/mcp` })}`;
