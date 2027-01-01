import { TEAM_STEPS, type SetupStep } from "@/lib/domain/model";

/** The steps with a page, in order. */
export const STEPS = ["firm", "clients", "people", "access", "share"] as const satisfies readonly SetupStep[];
export type Step = (typeof STEPS)[number];

/** Where the sun is at each step, from morning at 0 to evening at 1. */
export const SUN: Record<Step | "ready", number> = { firm: 0, clients: 0.15, people: 0.3, access: 0.5, ready: 0.7, share: 0.85 };

/** The owner's steps end on the dashboard, and a director's own at the download. */
export const FLOW = { firm: { steps: STEPS, end: "/overview" }, team: { steps: TEAM_STEPS, end: "/start" } } as const satisfies Record<string, { steps: readonly Step[]; end: string }>;
export type Flow = keyof typeof FLOW;

export const stepHref = (step: Step | undefined, by: -1 | 1, steps: readonly Step[] = STEPS) => {
  const to = steps[steps.indexOf(step!) + by];
  return to ? `/setup/${to}` : null;
};
