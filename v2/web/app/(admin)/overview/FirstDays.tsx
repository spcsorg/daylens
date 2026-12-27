import Link from "next/link";
import type { Started } from "@/lib/data/started";
import { initials } from "@/lib/format";
import { Avatar } from "../../ui/Avatar";
import { CopyButton } from "../../ui/CopyButton";
import { Icon } from "../../ui/Icon";

const STEP = {
  firm: { name: "Your firm", action: "Check your firm", href: "/setup/firm" },
  clients: { name: "Clients", action: "Check clients", href: "/setup/clients" },
  people: { name: "People", action: "Check people", href: "/setup/people" },
  access: { name: "Who sees whom", action: "Check who sees whom", href: "/setup/access" },
  share: { name: "Share the link", action: "Share the link", href: "/setup/share" },
};
const COUNT = ["Nothing", "One thing", "Two things", "Three things", "Four things", "Five things"];
const first = (name: string) => name.split(" ")[0]!;
const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

type Group = Started["left"][number];

/** Words for a team's lead to pass on, or for the reader's own people. */
export function nudge({ you, lead, people }: Pick<Group, "you" | "lead" | "people">, link: string) {
  if (you) return `Hi, Daylens is ready for you. On your work computer, open ${link} and sign in with your work email.`;
  return `Hi ${first(lead)}, ${list(people.map(first))} ${people.length === 1 ? "hasn’t" : "haven’t"} started Daylens yet. Could you send this link? ${link}`;
}

export function NotStarted({ left, link }: { left: Group[]; link: string }) {
  return (
    <ul className="first-days">
      {left.map((g) => (
        <li key={g.key}>
          <span className="avatar" aria-hidden="true">{initials(g.lead)}</span>
          <div className="grow">
            <b>{g.you ? "You" : g.lead}{g.team && `, ${g.team}`} · {g.people.length} left</b>
            <small>{g.people.join(", ")}</small>
          </div>
          <CopyButton text={nudge(g, link)}>{g.you ? "Copy message" : `Copy message for ${first(g.lead)}`}</CopyButton>
        </li>
      ))}
    </ul>
  );
}

/** For an owner whose staff started before setup was finished: the way back to it, above the usual page. */
export function SetupLeft({ steps }: { steps: Started["steps"] }) {
  if (!steps.length) return null;
  return <div className="setup-left-over"><span>{COUNT[steps.length]} left to set up.</span><Link className="btn small secondary" href="/setup">Carry on</Link></div>;
}

/** The Firm page until the first hours arrive: what's left to set up, then who has started. */
export function FirstDays({ start, link, firm }: { start: Started; link: string; firm: boolean }) {
  const { steps, begun, total, left } = start;
  if (steps.length) return (
    <>
      <div className="lead"><p>{COUNT[steps.length]} left before your team can start.</p></div>
      <ul className="first-days first-steps">
        {(["firm", "clients", "people", "access", "share"] as const).map((x) => {
          const open = steps.includes(x);
          return (
            <li key={x} data-done={!open}>
              <span className="first-tick">{!open && <Icon name="check" size={12} />}</span>
              <span className="grow">{STEP[x].name}</span>
              {open && <Link className={`btn small ${x === steps[0] ? "primary" : "secondary"}`} href={STEP[x].href}>{STEP[x].action}</Link>}
            </li>
          );
        })}
      </ul>
    </>
  );
  if (!begun.length) return (
    <div className="lead">
      <p>{firm ? "Your firm is ready. Nobody has started yet." : "Nobody in your team has started yet."}</p>
      <span className="muted">Hours show up here within 15 minutes of someone starting.</span>
      <CopyButton text={link} className="btn small primary">Copy link</CopyButton>
    </div>
  );
  return (
    <>
      <div className="lead"><p>{begun.length} of {total} people {begun.length === 1 ? "has" : "have"} started.</p></div>
      <NotStarted left={left} link={link} />
      <div className="first-begun">Started {begun.slice(0, 24).map((p) => <Avatar key={p.id} id={p.id} name={p.name} title={p.name} />)}{begun.length > 24 && <span className="avatar more">+{begun.length - 24}</span>}</div>
    </>
  );
}
