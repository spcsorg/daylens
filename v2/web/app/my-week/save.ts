import type { WeekInput } from "@/lib/data/my-week";
import { matchesWeek } from "../../../app/shared/firm";
import { checkWeek, saveWeek } from "./actions";

export async function saveOrCheck(memberId: string, input: WeekInput, checkOnly: boolean) {
  if (!checkOnly) {
    const error = await saveWeek(input, memberId).catch(() => undefined);
    if (error === null) return { confirmed: true };
    if (error) return { error };
  }
  // The write may have committed. Only read from here, even on a second connection failure.
  const week = await checkWeek(memberId, input.weekStart).catch(() => null);
  if (!week || week.weekStart !== input.weekStart) return { unknown: true };
  return { week, confirmed: matchesWeek(input, week) };
}
