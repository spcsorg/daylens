import type { SetupStep } from "@/lib/domain/model";

/** The steps with a page, in order. */
export const STEPS = ["clients", "people"] as const satisfies readonly SetupStep[];
export type Step = (typeof STEPS)[number];

/** Where the sun is on each step's sky. */
export const SKY: Record<Step, number> = { clients: 1, people: 2 };

export const stepHref = (step: Step | undefined, by: -1 | 1) => {
  const to = STEPS[STEPS.indexOf(step!) + by];
  return to ? `/setup/${to}` : null;
};
