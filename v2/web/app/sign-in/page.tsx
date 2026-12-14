import { devSignInEnabled, signInChoices } from "@/lib/auth";
import { roleLabel } from "@/lib/domain/model";
import { initials } from "@/lib/format";
import { signIn } from "../actions";
import { Empty } from "../ui/parts";

export const dynamic = "force-dynamic";

export default async function SignIn() {
  if (!devSignInEnabled()) {
    return (
      <main className="signin">
        <Empty lede="Sign-in isn’t set up here" line="Dev sign-in is turned off on this server." />
      </main>
    );
  }
  const choices = await signInChoices();
  return (
    <main className="signin">
      <h1>Dev sign-in</h1>
      <p className="muted">Choose someone from the sample firm. Only admins can open the dashboard.</p>
      {choices.length === 0 && <Empty lede="No one to sign in as" line="Seed the database first: npm run db:seed." />}
      <div>
        {choices.map((c) => (
          <form key={c.id} action={signIn.bind(null, c.id)}>
            <button type="submit" className="app-row">
              <span className="avatar">{initials(c.name)}</span>
              <span className="app-row-text">
                <span className="app-row-name">{c.name}</span>
                <span className="app-row-detail">
                  {c.title} · {roleLabel(c.role)} · {c.org}
                </span>
              </span>
            </button>
          </form>
        ))}
      </div>
    </main>
  );
}
