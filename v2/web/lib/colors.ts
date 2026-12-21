export type Tone = "1" | "2" | "3" | "4" | "internal";

/**
 * Each billable client keeps one of four tones (--ent-tint-N, --ent-mark-N), in a fixed order that repeats; internal clients
 * share the internal tone. Clients have no creation time stored, so the order is by code, which holds until a client is added or recoded.
 */
export function clientTones(clients: { id: string; code: string; billable: boolean }[]): (clientId: string | undefined) => Tone {
  const order = clients.filter((c) => c.billable).sort((a, b) => a.code.localeCompare(b.code, "en", { sensitivity: "base" })).map((c) => c.id);
  return (id) => {
    const i = id ? order.indexOf(id) : -1;
    return i < 0 ? "internal" : (String((i % 4) + 1) as Tone);
  };
}
