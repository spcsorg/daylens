import { getSetup } from "@/lib/data";
import { addDays, isoWeekday } from "@/lib/domain/time";
import { openSetup, today } from "@/lib/session";
import { startLink } from "@/lib/web-config";
import { ShareStep } from "./ShareStep";

export default async function SetupShare() {
  const data = await getSetup(await openSetup());
  const now = await today(data.timeZone);
  let next = addDays(now, 1);
  while (!data.workingDays.includes(isoWeekday(next))) next = addDays(next, 1);
  return <ShareStep data={data} today={now} suggested={next} link={startLink()} />;
}
