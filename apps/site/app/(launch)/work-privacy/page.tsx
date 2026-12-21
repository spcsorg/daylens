import type { Metadata } from "next";
import { route } from "../../_v2/base";
import { docMetadata } from "../_launch/doc";
import { Footer, Nav } from "../_launch/Chrome";

const UPDATED = "December 21, 2026";

export const metadata: Metadata = docMetadata(
  "/work-privacy",
  "Daylens for work: privacy policy",
  "What the Daylens work app records, what goes to your firm's server, who can see it, and how long it is kept.",
);

const SECTIONS = [
  ["who-this-covers", "Who this covers"],
  ["what-the-desktop-app-records-on-your-computer", "What the desktop app records on your computer"],
  ["what-goes-to-your-firm", "What goes to your firm"],
  ["what-your-firm-can-see", "What your firm can see"],
  ["ai", "AI"],
  ["sign-in", "Sign-in"],
  ["other-services", "Other services"],
  ["how-long-it-s-kept", "How long it's kept"],
  ["security", "Security"],
  ["your-choices-and-rights", "Your choices and rights"],
  ["changes", "Changes"],
  ["contact", "Contact"],
] as const;

export default function Page() {
  return (
    <>
      <Nav />
      <main id="main" className="lx-doc">
        <header className="lx-doc-head">
          <h1>Daylens for work: privacy policy</h1>
          <p>
            What Daylens records on a work computer, what your firm&rsquo;s server holds, and who can see it.
          </p>
          <p className="lx-doc-meta">
            Last updated {UPDATED}. This policy covers Daylens for work: the desktop app on Windows and macOS, the work dashboard and the services behind them. The personal app has its <a href={route("/privacy")}>own policy</a>.
          </p>
        </header>

        <nav className="lx-toc" aria-label="On this page">
          <p>On this page</p>
          <ol>
            {SECTIONS.map(([id, label]) => (
              <li key={id}>
                <a href={`#${id}`}>{label}</a>
              </li>
            ))}
          </ol>
        </nav>

        <article className="lx-prose">
          <h2 id="who-this-covers">Who this covers</h2>
          <p>This policy is for people whose employer or firm uses Daylens for work (Daylens Enterprise): the people who install the desktop app and sign in with a work email, and the owners, admins and approvers who use the Daylens dashboard on the web.</p>
          <p>Your firm decides to use Daylens, chooses its settings and decides who can see what. For the information your firm&rsquo;s Daylens server holds, your firm is responsible for how it is used, and Christian Tonny, who runs Daylens, runs the service for it. Firms are expected to tell their staff that they use Daylens. Questions about your firm&rsquo;s use go to your firm first; you can also reach us at <a href="mailto:hello@christian-tonny.dev">hello@christian-tonny.dev</a>.</p>
          <p>The personal Daylens app has its own policy at <a href="https://christian-tonny.dev/daylens/privacy">christian-tonny.dev/daylens/privacy</a>.</p>
          <h2 id="what-the-desktop-app-records-on-your-computer">What the desktop app records on your computer</h2>
          <p>While it runs, the app records on your computer:</p>
          <ul>
            <li>which app is in front and its window titles, and on a Mac the path of the file a window shows, when the app reports one;</li>
            <li>the page in normal browser windows, with its title and its address, after tracking codes, tokens and most other parameters are removed;</li>
            <li>when the computer is idle, locked or asleep;</li>
            <li>when Claude Code and Codex sessions ran, in which project folder and branch, and when a message was submitted, unless you turn that off. Never what was said.</li>
          </ul>
          <p>It never records keystrokes or anything you type, file contents, or pages and titles in private or incognito windows. It records nothing in an app or site you exclude, or while you pause it. It doesn&rsquo;t record the screen or audio.</p>
          <p>This record stays in a database on your computer. Daylens doesn&rsquo;t encrypt it; your computer&rsquo;s disk encryption (FileVault or BitLocker), if it&rsquo;s on, protects it at rest. On a Mac only your account can open it. On Windows, local administrators, such as your firm&rsquo;s IT, and any program running as you can read it.</p>
          <h2 id="what-goes-to-your-firm">What goes to your firm</h2>
          <p>While you&rsquo;re signed in to your work account, the app sends your firm&rsquo;s Daylens server:</p>
          <ul>
            <li>a random device ID, your operating system and the app&rsquo;s version;</li>
            <li>your work blocks. Each block has its start and end times, an activity type (work, idle or away) and a general label such as &ldquo;Meeting&rdquo;. It can include the app name, the client and project it was matched to, and how confident that match was;</li>
            <li>titles and notes you edit yourself. Only the fields you change are sent.</li>
          </ul>
          <p>Window titles, page titles, web addresses, browsing history, file paths and AI-written text that you haven&rsquo;t edited are not sent to your firm. Some of them go to the AI you choose, if you choose one (see AI below).</p>
          <p>The app syncs at startup, on wake, after changes and every 15 minutes. If you delete work on your computer, or keep less of it there, the change reaches your firm&rsquo;s copy at the next successful sync, and the server keeps only a marker so an old upload can&rsquo;t bring it back. Timesheets you already sent are separate and stay. Signing out stops uploads; changes not yet sent wait on your computer.</p>
          <h2 id="what-your-firm-can-see">What your firm can see</h2>
          <p>On the dashboard, your firm&rsquo;s owners and admins can see what is synced for the people in their scope. An admin may cover the whole firm or chosen teams. They see:</p>
          <ul>
            <li>your hours by day, week and month, by client and project, how much was billable, time inside and outside core hours, and idle time;</li>
            <li>your work blocks, with the details listed above;</li>
            <li>your weekly timesheet, which you review and send, and whether it was approved or sent back, with any comment;</li>
            <li>who is active now and on which project, your first and last activity of the day, and the apps you used most;</li>
            <li>leave recorded for you, and days with no activity;</li>
            <li>an audit log of changes made in Daylens: who changed what, and when.</li>
          </ul>
          <p>They can also download these as exports. Approvers see the timesheets of the people they approve, with your tracked hours for each day of that week. You see your own week and timesheet in My week.</p>
          <h2 id="ai">AI</h2>
          <ul>
            <li><strong>On your computer:</strong> hourly summaries and Ask in the desktop app use the AI you choose in Account: Claude or ChatGPT through your own subscription, your own Anthropic API key, or No AI. It goes directly to that provider, under its own terms:
              <ul>
                <li>for each hour&rsquo;s summary: that hour&rsquo;s window and page titles, web addresses, app names and times, agent sessions and their projects, the previous hour&rsquo;s text and your corrections from nearby hours;</li>
                <li>for Ask: your question, the earlier conversation, and excerpts from your record for the days or hours it asks about.</li>
              </ul>
              With Claude Code, Claude Code adds your Claude account&rsquo;s email address, which goes only to Anthropic. Nothing is sent with No AI. Account lists the last 50 sends the AI answered, and when.
            </li>
            <li><strong>On the dashboard:</strong> Ask in Reports works its answers out from the report&rsquo;s own numbers, without sending anything to an AI provider. Each question an admin asks is logged with its answer, up to a daily limit; the firm&rsquo;s owners and the admin who asked can read it.</li>
            <li><strong>Summaries on the dashboard:</strong> a person&rsquo;s day or week, the weekly digest and a client summary are written from the firm&rsquo;s numbers. An AI rewrite of them is off unless a firm&rsquo;s deployment turns it on, and it is off for the Andersen pilot. If it is on, the server sends people&rsquo;s first names, client and project names, hours and timesheet descriptions to Anthropic, and we say so in the firm&rsquo;s agreement.</li>
          </ul>
          <h2 id="sign-in">Sign-in</h2>
          <p>Work sign-in uses a one-time code sent to your work email, through Clerk, our sign-in provider. Clerk holds your work email and session. Your firm&rsquo;s server checks on every request that you&rsquo;re still an active member. A person your firm deactivates loses access, and their desktop&rsquo;s next sync, within 15 minutes while it&rsquo;s on and online, is refused.</p>
          <h2 id="other-services">Other services</h2>
          <div className="lx-table">
            <table>
              <thead>
                <tr>
                  <th scope="col">Service</th>
                  <th scope="col">What it receives</th>
                  <th scope="col">When</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Clerk</td>
                  <td>Your work email, sign-in codes and session</td>
                  <td>When your firm adds you, at sign-in, and each time the app or dashboard checks your session</td>
                </tr>
                <tr>
                  <td>Railway (the dashboard, in Amsterdam, Netherlands) and Neon (the database, in Frankfurt, Germany)</td>
                  <td>Everything your firm&rsquo;s server stores, described above</td>
                  <td>While your firm uses Daylens</td>
                </tr>
                <tr>
                  <td>Your firm&rsquo;s Odoo</td>
                  <td>For each approved timesheet line: date, hours, description, project and employee, plus your work email and the project codes used to find them in Odoo</td>
                  <td>When an admin sends an approved week to Odoo, if your firm connected Odoo</td>
                </tr>
                <tr>
                  <td>PostHog</td>
                  <td>Product milestones and Ask token counts and cost, with temporary random IDs, and the connection&rsquo;s IP address. No names, accounts, work records, questions, answers or addresses</td>
                  <td>We turn it on or off for each firm&rsquo;s deployment and say so in the firm&rsquo;s agreement. It is on for the Andersen pilot, in PostHog&rsquo;s EU region, with the connection&rsquo;s address discarded</td>
                </tr>
                <tr>
                  <td>Sentry</td>
                  <td>A fixed failure category, severity, a random ID, the time, the app version and why a process exited, and the connection&rsquo;s IP address. No error text or work content</td>
                  <td>We turn it on or off for each firm&rsquo;s deployment and say so in the firm&rsquo;s agreement. It is on for the Andersen pilot, with Sentry set not to store the connection&rsquo;s address</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p>We don&rsquo;t sell your information, and we don&rsquo;t use it for advertising.</p>
          <h2 id="how-long-it-s-kept">How long it&rsquo;s kept</h2>
          <ul>
            <li>Work blocks, daily totals, timesheets never sent, and questions asked in Reports with their answers: your firm&rsquo;s activity setting, 13 months by default.</li>
            <li>Timesheets that were sent: your firm&rsquo;s timesheet setting, 7 years by default.</li>
            <li>Your name, work email, title, role and teams, your firm&rsquo;s clients and projects, recorded leave, devices, deletion markers and the rest of the audit log: as long as your firm uses Daylens, including after you&rsquo;re deactivated.</li>
            <li>On your computer: as long as you choose in Settings. You can also delete an app&rsquo;s or a site&rsquo;s activity from your record.</li>
          </ul>
          <p>Your firm&rsquo;s owners set the activity and timesheet limits in the dashboard&rsquo;s Settings. Older data is deleted by a daily clean-up on the server.</p>
          <p>When a firm asks, its data is deleted from the live database and its people&rsquo;s sign-in accounts are removed. Backups are deleted within 7 days, so after that a deleted firm&rsquo;s data is gone from them too.</p>
          <h2 id="security">Security</h2>
          <p>Each firm&rsquo;s data is kept apart. Every read on the server is filtered to the signed-in person&rsquo;s firm and scope, and the database checks the same rules again. Your firm&rsquo;s Odoo API key is stored encrypted and can&rsquo;t be read back by any page. Everything is sent over HTTPS, and the database host encrypts what it stores.</p>
          <h2 id="your-choices-and-rights">Your choices and rights</h2>
          <ul>
            <li>Pause recording, exclude apps and sites, choose how long your computer keeps its record, and delete an app&rsquo;s or a site&rsquo;s activity in the desktop app.</li>
            <li>Sign out to stop sending anything to your firm.</li>
            <li>To see, correct or delete what your firm holds, ask your firm. Rwanda&rsquo;s Law No 058/2021 on the protection of personal data and privacy gives you rights over your personal data, such as to see it, correct it and have it deleted. Write to <a href="mailto:hello@christian-tonny.dev">hello@christian-tonny.dev</a> and we will answer within one month. If you are not satisfied, you can complain to Rwanda&rsquo;s National Cyber Security Authority.</li>
          </ul>
          <h2 id="changes">Changes</h2>
          <p>We&rsquo;ll update this page when Daylens changes what it records or sends, and change the date at the top. For a change that matters, we email your firm&rsquo;s owners before it applies, and they are expected to tell their staff.</p>
          <h2 id="contact">Contact</h2>
          <p>Christian Tonny, Kigali, Rwanda. <a href="mailto:hello@christian-tonny.dev">hello@christian-tonny.dev</a>.</p>
        </article>
      </main>
      <Footer />
    </>
  );
}
