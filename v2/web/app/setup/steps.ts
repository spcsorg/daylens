import type { SetupStep } from "@/lib/domain/model";

/** The steps with a page, in order. */
export const STEPS = ["firm", "clients", "people", "access", "share"] as const satisfies readonly SetupStep[];
export type Step = (typeof STEPS)[number];

/** Where the sun is at each step, from morning at 0 to evening at 1. */
export const SUN: Record<Step | "ready", number> = { firm: 0, clients: 0.15, people: 0.3, access: 0.5, ready: 0.7, share: 0.85 };

export const stepHref = (step: Step | undefined, by: -1 | 1) => {
  const to = STEPS[STEPS.indexOf(step!) + by];
  return to ? `/setup/${to}` : null;
};
