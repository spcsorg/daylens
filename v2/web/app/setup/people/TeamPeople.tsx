import type { TeamSetup } from "@/lib/data/team-setup";
import { Avatar } from "../../ui/Avatar";
import { SheetHead } from "../Sheet";
import { SetupStep } from "../SetupFrame";

/** Who is in a director's team. Moving someone is the owner's. */
export function TeamPeople({ data }: { data: TeamSetup }) {
  const others = data.people.filter((p) => !p.you).length;
  return (
    <SetupStep title={others ? `Your ${others === 1 ? "one person is" : `${others} people are`} here` : "No people yet"}>
      {data.people.length > 0 && (
        <section>
          <SheetHead>{data.team}</SheetHead>
          <div className="setup-sheet">
            {data.people.map((p) => (
              <div key={p.id} className="sheet-item">
                <div className="setup-row">
                  <Avatar id={p.id} name={p.name} />
                  <span className="sheet-name"><b>{p.name}</b><small>{p.email}</small></span>
                  {(p.you || p.role) && <span className="sheet-value">{p.you ? "You" : p.role}</span>}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </SetupStep>
  );
}
