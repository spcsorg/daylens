import type { Metadata } from "next";
import { docMetadata } from "../_launch/doc";
import { Footer, Nav } from "../_launch/Chrome";

const UPDATED = "December 21, 2026";

export const metadata: Metadata = docMetadata(
  "/terms",
  "Daylens terms of use",
  "The terms for using the Daylens personal app and Daylens for work.",
);

const SECTIONS = [
  ["what-daylens-is", "What Daylens is"],
  ["beta", "Beta"],
  ["your-account", "Your account"],
  ["your-content", "Your content"],
  ["ai", "AI"],
  ["using-daylens-fairly", "Using Daylens fairly"],
  ["our-software", "Our software"],
  ["changes-and-ending", "Changes and ending"],
  ["no-warranty", "No warranty"],
  ["liability", "Liability"],
  ["law", "Law"],
  ["contact", "Contact"],
] as const;

export default function Page() {
  return (
    <>
      <Nav />
      <main id="main" className="lx-doc">
        <header className="lx-doc-head">
          <h1>Daylens terms of use</h1>
          <p>
            The terms for using Daylens, the personal app and Daylens for work.
          </p>
          <p className="lx-doc-meta">
            Last updated {UPDATED}. These terms cover the Daylens apps and the service we run.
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
          <p>These terms are between you and Christian Tonny, Kigali, Rwanda (&ldquo;we&rdquo;). By installing or using Daylens you agree to them. If you use Daylens through your employer or firm, your firm&rsquo;s agreement with us also applies, and where the two differ, it wins.</p>
          <h2 id="what-daylens-is">What Daylens is</h2>
          <p>Daylens is an app for your computer that records what you work on, so you can find anything you saw and see where your time went. It comes in two forms:</p>
          <ul>
            <li><strong>Daylens</strong>, the personal app. Your record stays on your computer.</li>
            <li><strong>Daylens for work</strong>, for firms. The desktop app also sends work blocks to your firm&rsquo;s Daylens server, and the firm&rsquo;s owners and admins use a dashboard on the web for hours, timesheets, leave and reports.</li>
          </ul>
          <p>What each one records and sends is set out in the <a href="https://christian-tonny.dev/daylens/privacy">privacy policy</a>, and for work use in the <a href="https://christian-tonny.dev/daylens/work-privacy">work privacy policy</a>.</p>
          <h2 id="beta">Beta</h2>
          <p>Daylens is in beta. Features change, some aren&rsquo;t finished, and things can break. Keep anything you can&rsquo;t afford to lose somewhere else as well. The beta is free for firms in the pilot, at least until the general launch planned for 26 January 2027. There is no billing in the beta, and we&rsquo;ll give you 30 days&rsquo; notice before anything costs money.</p>
          <h2 id="your-account">Your account</h2>
          <ul>
            <li>The personal app needs no account.</li>
            <li>A work account uses your work email and a one-time code. Keep access to that email to yourself. Your firm can add, change or remove your access at any time.</li>
          </ul>
          <h2 id="your-content">Your content</h2>
          <p>What Daylens records about your work is yours, or your firm&rsquo;s under your agreement with them. We don&rsquo;t claim ownership of it.</p>
          <ul>
            <li>The personal app keeps your record on your computer. We don&rsquo;t receive it.</li>
            <li>With a work account, your firm&rsquo;s Daylens server holds what the work privacy policy describes, so that your firm can use it. We use it only to run the service for your firm.</li>
          </ul>
          <h2 id="ai">AI</h2>
          <p>Daylens can use an AI to write hourly summaries and answer questions. You choose which: Claude or ChatGPT through your own subscription, your own Anthropic API key, or no AI.</p>
          <ul>
            <li>The AI you choose receives what the privacy policy describes, directly from your computer, under that provider&rsquo;s own terms and your agreement with them.</li>
            <li>AI-written summaries and answers can be wrong. Check anything that matters, such as hours you bill a client or report to your firm.</li>
            <li>Assistants you connect to the personal app (such as Claude or Codex) can read your record. The work app doesn&rsquo;t connect assistants. What they do with it is governed by their own terms.</li>
          </ul>
          <h2 id="using-daylens-fairly">Using Daylens fairly</h2>
          <p>Don&rsquo;t use Daylens to:</p>
          <ul>
            <li>record other people without the notice or consent the law requires;</li>
            <li>break the law, or anyone else&rsquo;s rights;</li>
            <li>get around its privacy protections (such as private windows, exclusions and pause), test or attack its security without our written permission, or access another firm&rsquo;s data;</li>
            <li>reverse engineer it, except where the law allows.</li>
          </ul>
          <p><strong>Firms:</strong> if you use Daylens for work, you must tell your staff that you use it and what it records, and have a lawful basis to do so where you operate.</p>
          <h2 id="our-software">Our software</h2>
          <p>Daylens&rsquo;s source code is published under the MIT License, which lets you use, copy and change the code on its terms. These terms cover the apps and the service we run: the builds we publish, the work dashboard and its servers. The builds carry nothing beyond the MIT License. The hosted service is provided under these terms and your firm&rsquo;s agreement.</p>
          <h2 id="changes-and-ending">Changes and ending</h2>
          <ul>
            <li>We may change Daylens and these terms. When we change the terms in a way that matters, we&rsquo;ll post them here with a new date before they apply, and tell work accounts by email. If you don&rsquo;t agree, stop using Daylens.</li>
            <li>You can stop at any time. Uninstalling the personal app removes the app; delete your record first in Settings if you want it gone. Signing out of a work account stops sending anything to your firm.</li>
            <li>We may suspend or end access if you break these terms or to protect other people or the service.</li>
            <li>When a firm stops using Daylens, its data on the server is deleted on request, apart from backups until they expire.</li>
          </ul>
          <h2 id="no-warranty">No warranty</h2>
          <p>Daylens is provided as it is, without warranties of any kind, to the extent the law allows. We don&rsquo;t promise it will be uninterrupted, error-free, or that its records, summaries or totals will be complete or correct.</p>
          <h2 id="liability">Liability</h2>
          <p>To the extent the law allows, we aren&rsquo;t liable for indirect or consequential losses, or for lost data, profits or business, arising from your use of Daylens. Our total liability for any claim is limited to what your firm paid us for Daylens in the 12 months before it, or USD 100 if it paid nothing. Nothing in these terms limits liability that can&rsquo;t be limited by law.</p>
          <h2 id="law">Law</h2>
          <p>These terms are governed by the laws of Rwanda, and the courts of Kigali decide any dispute about them.</p>
          <h2 id="contact">Contact</h2>
          <p>Christian Tonny, Kigali, Rwanda. <a href="mailto:hello@christian-tonny.dev">hello@christian-tonny.dev</a>.</p>
        </article>
      </main>
      <Footer />
    </>
  );
}
