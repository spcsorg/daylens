import type { Metadata } from "next";
import { route } from "../../_v2/base";
import { docMetadata } from "../_launch/doc";
import { CONTACT_EMAIL, GITHUB_URL } from "../_launch/site";
import { Footer, Nav } from "../_launch/Chrome";

const UPDATED = "December 27, 2026";

export const metadata: Metadata = docMetadata(
  "/privacy",
  "Daylens privacy policy",
  "What Daylens records, where it is stored, what leaves your computer and when, and how you control it. Covers the Daylens desktop app, its browser extension and this website.",
);

const SECTIONS = [
  ["short", "The short version"],
  ["beta", "In the beta"],
  ["records", "What Daylens records"],
  ["never", "What Daylens never records"],
  ["stored", "Where it is stored"],
  ["leaves", "What leaves your computer, and when"],
  ["controls", "Your controls"],
  ["extension", "The browser extension"],
  ["website", "This website and the waitlist"],
  ["security", "How it is kept safe"],
  ["sharing", "Who we share data with"],
  ["rights", "Your rights"],
  ["children", "Children"],
  ["changes", "Changes to this policy"],
  ["contact", "Contact"],
] as const;

export default function PrivacyPage() {
  return (
    <>
      <Nav />
      <main id="main" className="lx-doc">
        <header className="lx-doc-head">
          <h1>Privacy policy</h1>
          <p>
            Your full history stays on your computer. If you use Enterprise, your firm also receives matched
            client work and timesheet entries. Here’s what leaves your computer and when.
          </p>
          <p className="lx-doc-meta">
            Last updated {UPDATED}. This policy covers Daylens 2: the desktop app for Windows and macOS, the Daylens
            browser extension, and this website.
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
          <h2 id="short">The short version</h2>
          <div className="lx-table">
            <table>
              <thead>
                <tr>
                  <th scope="col">What</th>
                  <th scope="col">Where it goes</th>
                  <th scope="col">Can you turn it off?</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Your history: apps, window titles, pages, commits, times</td>
                  <td>Stays on your computer</td>
                  <td>Pause, exclude or delete any of it</td>
                </tr>
                <tr>
                  <td>Enterprise sign-in, folder choices, client work and timesheets</td>
                  <td>Your firm’s server. Clerk handles sign-in.</td>
                  <td>Skip folder choices, pause recording or keep a session private</td>
                </tr>
                <tr>
                  <td>An hour being written by AI (with a little context from the hours around it), or a question in Ask</td>
                  <td>Your chosen AI provider. Firm-hosted Enterprise Chat goes through your firm’s server to Anthropic.</td>
                  <td>Yes. Choose no AI</td>
                </tr>
                <tr>
                  <td>What a connected assistant reads</td>
                  <td>That assistant, and its own AI service</td>
                  <td>Yes. Don&rsquo;t connect it, or disconnect it</td>
                </tr>
                <tr>
                  <td>Crash reports and usage</td>
                  <td>Us, through Sentry and PostHog</td>
                  <td>Yes, in setup or Settings › Recording &amp; privacy</td>
                </tr>
                <tr>
                  <td>Account, plan, usage counts and payments</td>
                  <td>Us, and the payment provider you pay through</td>
                  <td>Only if you sign in or buy a plan</td>
                </tr>
                <tr>
                  <td>Your waitlist email</td>
                  <td>Us, through Resend, the service that sends our email</td>
                  <td>Ask us to remove it</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p>We don&rsquo;t sell your data, and we don&rsquo;t use it for advertising.</p>

          <h2 id="beta">In the beta</h2>
          <p>This page describes Daylens as it will be. The beta differs in these ways:</p>
          <ul>
            <li>
              <strong>Not signed on Windows.</strong> Windows asks you to choose More info, then Run anyway, the first
              time. Updates come from GitHub releases, and Daylens checks each one before it installs.
            </li>
            <li>
              <strong>No Daylens AI or billing in the personal beta.</strong> AI runs on your Claude or ChatGPT subscription, through Claude Code or Codex
              installed on your computer, on your own Anthropic API key, or not at all.
            </li>
            <li>
              <strong>No commits, calendar events, screenshots or audio yet.</strong> The beta records none of them.
            </li>
            <li>
              <strong>The browser extension isn&rsquo;t in the stores yet.</strong> Without it, pages come from your
              browsers&rsquo; history.
            </li>
            <li>
              <strong>The record isn&rsquo;t encrypted by Daylens.</strong> It&rsquo;s a database in your user
              account. Any program running as you can open it, and on Windows so can the computer&rsquo;s administrators.
              Turn on FileVault on a Mac, or BitLocker or device encryption on Windows, to encrypt it at rest.
            </li>
          </ul>

          <h2 id="records">What Daylens records</h2>
          <p>Daylens records on your computer, so that you and the AI you choose can find anything you saw:</p>
          <ul>
            <li>Which app is in front, and the titles of its windows.</li>
            <li>
              The pages you open in your browsers: their addresses and titles, read from your browsers&rsquo; history
              on your computer from the start of the day you install Daylens, and from the Daylens browser extension
              if you add it.
            </li>
            <li>Your own commits in the code folders on your computer: their message and time.</li>
            <li>When your computer is idle, locked or asleep.</li>
            <li>The time, and your time zone, for each of these.</li>
          </ul>
          <p>
            Claude Code and Codex sessions, unless you turn this off when you set up Daylens: when each session ran,
            its project folder and branch, and when you sent a message. Never what was said.
          </p>
          <p>Only if you allow it:</p>
          <ul>
            <li>Your calendar events.</li>
            <li>
              Screenshots, with their text read on your computer, and audio, transcribed on your computer. Both are off
              until you turn them on in Settings, and never capture private windows, excluded apps or sites, or paused
              time.
            </li>
          </ul>
          <p>
            From this record, Daylens describes each hour and builds a search index, both on your computer. Anything you correct, and anything you tell Daylens about an hour, is stored with it.
          </p>

          <h2 id="never">What Daylens never records</h2>
          <ul>
            <li>Keystrokes, or anything you type.</li>
            <li>Screenshots or audio, unless you turn them on.</li>
            <li>The contents of your files.</li>
            <li>Pages and titles from private and incognito browser windows.</li>
            <li>Anything in an app or site you&rsquo;ve excluded.</li>
          </ul>
          <p>
            When Daylens can&rsquo;t confirm that a browser window is a normal one, it records only that you used the
            browser, with no page or title. Daylens doesn&rsquo;t record guest browser profiles.
          </p>

          <h2 id="stored">Where it is stored</h2>
          <p>
            Daylens stores the full record in a database on your computer, inside your user account. Personal Daylens
            doesn’t upload it for backup or sync. Enterprise keeps a separate record for each work account and
            sends the work described below to your firm’s server.
          </p>
          <p>
            If you turn on day notes, Daylens also saves each finished day as a readable file in a folder you choose.
            If you export, the export is saved where you put it.
          </p>
          <p>
            API keys and sign-in tokens are kept in your operating system&rsquo;s secure storage, never in the
            database or in logs.
          </p>

          <h2 id="leaves">What leaves your computer, and when</h2>

          <h3>When you join a firm in Enterprise</h3>
          <p>
            Clerk checks your work email. Your firm’s server checks that your verified email and Clerk account
            match an active member. You can sign in with an email code in the app or use your browser.
          </p>
          <p>
            To return from the browser, Daylens opens a temporary connection on your computer. Your firm’s server
            stores your account, member and firm IDs, a hash of a one-use code, a check that ties it to your app
            and the expiry time. The code lasts one minute. The server removes this record on use or during its
            next cleanup after expiry. The app then uses a Clerk sign-in ticket that also lasts one minute.
          </p>
          <p>
            Daylens asks for the departments and clients assigned to you. If you choose folders, your firm’s server
            saves those IDs to put your usual clients first, even before you press Start Daylens. You can skip this
            or change your choices in Settings › Account. They don’t change your access or what work is sent.
          </p>
          <h3>When you start Daylens in Enterprise</h3>
          <p>
            Recording starts when you press Start Daylens. If you choose to import personal history when switching
            editions, earlier work that matches a client can also sync to the firm. Daylens shows the dates and counts
            for your approval. Your original history stays in place. The app sends a device ID, operating system, app version
            and last check-in to your firm. Work sync sends time matched to a client, the client and project,
            time in each app, a task from a fixed list, how sure Daylens is of the match and changes you make to entries.
            Daylens checks for private activity like banking, films and medical appointments on your computer before syncing.
            It can miss things. Check your day and keep anything private before it syncs. Captured window titles, file names and
            web addresses stay out of work sync.
          </p>
          <p>
            Saving or sending a timesheet shares its hours, projects, tasks and descriptions with your firm.
            If you request a change, reviewers see your reason until they send the week back. You can also
            authorize Claude separately to request a change to your own week through Daylens.
          </p>
          <p>
            Your firm can exclude apps for everyone. You can see these rules in Settings › Recording &amp; privacy.
            Your computer checks them at sign-in and sync, and keeps using the last list while offline.
            Earlier hours stay in place.
          </p>
          <p>
            You can pause recording or keep a session private in Today. The next sync withdraws that session
            from the firm’s activity record. It doesn’t rewrite a timesheet you already sent. Who can see your
            work depends on the access your firm gives each person. HR can manage staff accounts and see names, work
            email addresses, whether someone has joined and sent their week, and the total hours they sent.
            Settings › Account explains what your firm sees.
          </p>

          <h3>When you use firm-hosted Chat in Enterprise</h3>
          <p>
            If your firm offers both options, Daylens uses your signed-in Claude Code account or asks before using
            firm-hosted Chat. Changing accounts starts a separate conversation.
            Your firm&rsquo;s server passes the conversation and relevant activity to Anthropic. This may include times,
            app names, window titles, web addresses, file names and details of coding sessions. The server records
            who used Chat, when, the model, token counts and cost. It keeps no questions or replies.
          </p>

          <h3>When AI writes an hour or answers a question in personal Daylens</h3>
          <p>
            If AI is on, Daylens sends the record of an hour (titles, addresses, app names and times, plus screen text
            and transcripts if you turned them on) to write that hour, with a little context from the hours around it:
            the previous hour&rsquo;s title and summary, the threads still open from earlier hours, and any corrections
            you made to nearby hours. To answer a question you ask, it sends the question, the chat so far and the relevant hours. Screenshots and audio
            themselves never leave your computer. Nothing else is sent. Where it goes depends on your choice:
          </p>
          <ul>
            <li>
              <strong>Daylens AI</strong> (not in the beta yet). Our service checks your plan and gives Daylens a short-lived token for one
              request. Daylens then sends the request straight from your computer to the AI model provider, so what
              you send never touches our servers. We record only what the request was for (writing an hour or
              answering in Ask), what it cost and which plan it counted against.
            </li>
            <li>
              <strong>Your own key.</strong> Daylens sends the request straight from your computer to the provider
              you chose, under your agreement with them. It never touches our servers.
            </li>
            <li>
              <strong>An AI tool on your computer.</strong> Daylens runs a command-line AI tool you have installed (Claude Code or Codex),
              which sends the request to its own provider under your subscription. It never touches our servers.
            </li>
            <li>
              <strong>No AI.</strong> Nothing is sent. Hours stay as recorded facts and search still works.
            </li>
          </ul>

          <h3>When an assistant reads your days</h3>
          <p>
            You can connect AI assistants on your computer to Daylens. They read your days through a server that runs
            only on your computer. An assistant can pause recording and keep an app or site out on its own; anything
            else it asks to change, such as a correction or a deletion, waits for your yes in Daylens. What an assistant reads can be sent to
            that assistant&rsquo;s own AI service, under its own terms, and Daylens can&rsquo;t recall it afterwards.
            Daylens tells you this when you connect one, logs every read in Settings, and lets you disconnect any
            assistant at any time.
          </p>

          <h3>Crash reports and usage</h3>
          <p>
            Daylens can tell us when part of it fails, and count a few moments: installed, setup finished, first hour
            and first day recorded, first chat answered, updated, and each day it is used. We use this to fix problems and see whether
            Daylens is useful. The switch starts on, and nothing is sent until you&rsquo;ve seen it in setup and gone on. You can turn it off
            at any time in Settings › Recording &amp; privacy.
          </p>
          <p>
            Each report is a fixed name with the time, the app version and your operating system. A failure adds a reason
            from a fixed list, and an update adds the version before. It never includes
            anything from your history, your questions or answers, your account or the text of an error. There is no ID
            for you or your computer. Crash reports go to Sentry and counts go to PostHog. Like any website, they can see
            the internet address a report comes from. We don&rsquo;t keep it with the report.
          </p>

          <h3>Your account, plan and payments</h3>
          <p>
            You can use Daylens without paying. If you sign in or buy a plan, our billing service stores your account,
            your plan, your AI usage counts and your payment records. It never receives your history, prompts or
            answers.
          </p>
          <ul>
            <li>
              <strong>Card payments</strong> happen in Polar&rsquo;s hosted checkout. Your card number is entered
              there and never passes through Daylens.
            </li>
            <li>
              <strong>Mobile money</strong> payments go through Flutterwave, which sends a request to your phone that
              you approve with your PIN.
            </li>
          </ul>
          <p>
            Polar and Flutterwave process your payment details under their own privacy policies. They tell us whether
            a payment succeeded, failed, expired or was cancelled.
          </p>

          <h3>Updates</h3>
          <p>
            On Windows, the Microsoft Store installs Daylens and its updates. On macOS, Daylens checks for updates and
            downloads them. In the beta, Daylens does this on both, from GitHub. These requests carry the app version and
            platform, not your history.
          </p>

          <h2 id="controls">Your controls</h2>
          <ul>
            <li>
              <strong>Pause</strong> for an hour, until tomorrow, or until you resume, from the tray or menu bar menu
              or Settings. Nothing is recorded while paused.
            </li>
            <li>
              <strong>Exclusions.</strong> Leave out any app or site. Exclusions apply before anything is stored, so an
              excluded app or site leaves only a gap marked &ldquo;excluded&rdquo;. Password managers and banking are
              excluded from the start.
            </li>
            <li>
              <strong>Private windows</strong> are always skipped. There is no setting that records them.
            </li>
            <li>
              <strong>Retention.</strong> Choose how long your history is kept.
            </li>
            <li>
              <strong>Delete</strong> the last ten minutes, an hour, a day, a range, or everything. Deleting reaches
              every copy on your computer: the record, the written hours, the search index, answers in Ask that used
              it, and day notes. Deleted material is never imported again.
            </li>
            <li>
              <strong>Remove a source.</strong> Remove one page or file from a day, and optionally never record that
              site again.
            </li>
            <li>
              <strong>AI.</strong> Switch between Daylens AI, your own key, an AI tool on your computer, or none. In the
              beta: your Claude or ChatGPT subscription, your own key, or none.
            </li>
            <li>
              <strong>Assistants.</strong> See what each one read, and disconnect any of them.
            </li>
            <li>
              <strong>Crash reports and usage.</strong> Turn them off in Settings › Recording &amp; privacy.
            </li>
          </ul>

          <h2 id="extension">The browser extension</h2>
          <p>
            The Daylens browser extension is optional, and is for Chrome, Edge and Firefox. It isn&rsquo;t in their stores yet. It lets Daylens
            know exactly which page you were on, so your hours and search show the right pages.
          </p>
          <h3>What it collects</h3>
          <ul>
            <li>
              The address and title of the tab you&rsquo;re looking at, in the browser window that has focus, when it
              changes.
            </li>
            <li>When you switch tabs or windows, and when focus moves away from the browser.</li>
          </ul>
          <p>
            This is browsing activity (web history). The extension doesn&rsquo;t read page contents, form fields,
            passwords, cookies or your browser history, and it has no access to the pages themselves.
          </p>
          <h3>Where it goes</h3>
          <p>
            Only to the Daylens app on the same computer. On macOS and Linux it uses the browser&rsquo;s native
            messaging. On Windows it connects to Daylens on your computer (<code>127.0.0.1</code>) after you pair the
            browser once, and both sides prove they hold the pairing secret before anything is sent. The extension
            never sends data to us or to anyone else.
          </p>
          <h3>Private windows</h3>
          <p>
            The extension is not allowed to run in private or incognito windows, so it never sees them.
          </p>
          <h3>Permissions</h3>
          <ul>
            <li>
              <code>tabs</code>: to read the address and title of the focused tab.
            </li>
            <li>
              <code>nativeMessaging</code>: to talk to the Daylens app on your computer.
            </li>
            <li>
              <code>alarms</code>: to reconnect to Daylens after the browser suspends the extension.
            </li>
            <li>
              Access to <code>127.0.0.1</code>, only where a browser needs it for the Windows connection.
            </li>
          </ul>
          <h3>Your controls</h3>
          <p>
            The extension&rsquo;s popup shows whether it&rsquo;s connected and lets you pause it for that browser.
            Remove the extension at any time. What it reported is part of your history in Daylens, so every Daylens
            control above applies to it. On Firefox, the extension asks for your consent to share browsing activity
            with Daylens before it starts.
          </p>
          <p>
            The use of information received from the extension adheres to the Chrome Web Store User Data Policy,
            including the Limited Use requirements. It is used only to show your own history to you in Daylens. It is
            not sold, not used for advertising or creditworthiness, and not read by people.
          </p>

          <h2 id="website">This website and the waitlist</h2>
          <p>
            The public pages of this website don&rsquo;t use analytics or advertising cookies. Our hosting provider
            keeps standard request logs, such as IP address, browser and the page requested, to run and protect the
            site.
          </p>
          <p>
            If you join the waitlist, we store your email address, when you joined, which of our links brought you
            (such as christian-tonny.dev/daylens/ig, or none) and, if you pick one, which computer you use, with Resend,
            the service we use to send email. The page keeps that link in your browser tab until you close it. We use it only to invite you to the beta and to write to you about it. To stop abuse, the
            form counts sign-ups from each network address for one minute; those counts, which include the IP
            address, are kept only in the server&rsquo;s memory. We keep your waitlist email until you ask us to
            remove it.
          </p>

          <h2 id="security">How it is kept safe</h2>
          <ul>
            <li>
              Your history stays on your computer, in your user account. Anyone who can sign in to that account can
              read it, so turn on your computer&rsquo;s disk encryption to protect it if the computer is lost.
            </li>
            <li>API keys and sign-in tokens live in your operating system&rsquo;s secure storage.</li>
            <li>
              Text Daylens captures, such as page titles, is treated as untrusted. The AI that writes your hours has no
              tools and can take no actions, and what it writes is checked before it is stored.
            </li>
            <li>
              Releases are signed: by the Microsoft Store on Windows, and with a notarized Developer ID on macOS. The
              beta isn&rsquo;t signed on Windows yet. Updates are verified before they install.
            </li>
            <li>Card numbers are entered only in the payment provider&rsquo;s checkout.</li>
            <li>
              Daylens is open source under the MIT license, so anyone can check what it does:{" "}
              <a href={GITHUB_URL}>{GITHUB_URL.replace("https://", "")}</a>.
            </li>
          </ul>

          <h2 id="sharing">Who we share data with</h2>
          <p>We share data only with the services that run Daylens for you:</p>
          <ul>
            <li>The AI model provider behind Daylens AI, for the requests described above, when you use Daylens AI.</li>
            <li>Polar and Flutterwave, for payments you make.</li>
            <li>Sentry, for crash reports, and PostHog, for usage, unless you turn them off.</li>
            <li>Clerk for Enterprise sign-in and your firm’s server for your work account.</li>
            <li>Resend, which stores waitlist emails and sends our email.</li>
            <li>The services that host our website, waitlist and billing service.</li>
          </ul>
          <p>
            We may disclose information if the law requires it. Your history isn&rsquo;t on our servers, so we
            can&rsquo;t hand it over.
          </p>

          <h2 id="rights">Your rights</h2>
          <p>
            Your history is on your computer, so you can see, export and delete it yourself at any time. For anything
            we hold (your account, plan, payment records and waitlist email), you can ask to see it, correct it,
            export it or delete it by emailing <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>. We keep billing
            records for as long as your account exists, and longer only where tax or payment law requires it.
          </p>

          <h2 id="children">Children</h2>
          <p>
            Daylens is not meant for children under 13, or under the minimum age for this kind of service where you
            live. We don&rsquo;t knowingly collect information from them. If you think a child has given us their
            information, email us and we&rsquo;ll delete it.
          </p>

          <h2 id="changes">Changes to this policy</h2>
          <p>
            When this policy changes, we update the date at the top of this page. We describe material changes in the{" "}
            <a href={route("/devlog")}>devlog</a> before they take effect.
          </p>

          <h2 id="contact">Contact</h2>
          <p>
            Questions about privacy, or a request about your data: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
          </p>
        </article>
      </main>
      <Footer />
    </>
  );
}
