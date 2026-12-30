import type { Me } from "./data/queries";

/** The dashboard pages someone's access opens, for the sidebar and each page's own check. The data module refuses the rest again. */
export function pages(me: Pick<Me, "can" | "sees" | "leads"> & { support?: boolean; roster?: boolean }): string[] {
  const { people, totals } = me.sees;
  return Object.entries({
    "/overview": people,
    "/roster": me.roster && !me.support,
    "/totals": totals,
    "/my-week": !me.support,
    "/attendance": people || me.can.leave,
    "/people": people,
    "/directory": people,
    "/team": me.leads,
    "/timesheets": people && me.can.approve,
    "/reports": people,
    "/intelligence": people,
    "/clients": !me.roster || people,
    // Without anyone's days to see, it shows only their own Claude.
    "/settings": people || me.can.add,
  }).flatMap(([href, open]) => (open ? [href] : []));
}
