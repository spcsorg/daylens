import type { Metadata } from "next";
import Link from "next/link";
import { EdgeWarning, WindowsWarning } from "../start/Start";
import { Picture } from "./Picture";
import "../start/start.css";
import "./help.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Daylens Help", robots: { index: false } };

const QUESTIONS = [
  {
    id: "what", ask: "What is Daylens?",
    answer: <>
      <p>Daylens fills in your timesheet while you work. It notes which app you’re using and for how long, and puts the time you spend on a client on your timesheet. At the end of the week you check it and send it for approval.</p>
    </>,
  },
  {
    id: "install", ask: "How do I install it, and why does Windows warn me?",
    answer: <>
      <p>Windows warns you because Daylens doesn’t have a publisher’s certificate yet, so Windows doesn’t recognise it. Go on only if the file came from the link your firm sent you.</p>
      <ol>
        <li>On your work computer, open that link. Sign in with your work email and the 6-digit code we send you, then choose <b>Download for Windows</b>.</li>
        <li>
          Edge may hold the file back. Point to it in <b>Downloads</b> and follow the marks.
          <EdgeWarning />
        </li>
        <li>
          Open the file. If Windows says it protected your PC, choose <b>More info</b>, then <b>Run anyway</b>.
          <WindowsWarning />
        </li>
        <li>Daylens opens. Sign in with the same email and go on to <b>Start Daylens</b>. It records nothing before that.</li>
      </ol>
      <p>You need Windows 11, but not an administrator. If there’s no <b>Run anyway</b>, your firm’s IT has to allow Daylens first.</p>
    </>,
  },
  {
    id: "records", ask: "What does Daylens record?",
    answer: <>
      <p>The app in front of you, the title of its window, and for how long. A title can be the name of a file or the subject of an email. In Edge, Chrome and other browsers, it records only that the browser was open, not the page.</p>
      <p>It never records what you type, what’s inside your files and emails, your screen, sound or camera, or anything on your phone.</p>
      <p>Daylens records whenever it’s running, evenings and weekends too, until you pause it.</p>
      <p>The record stays on your computer. Someone with administrator access to that computer, like your firm’s IT, could open it. Daylens itself is told only that it was used or that it crashed, with no names and nothing about your work.</p>
    </>,
  },
  {
    id: "sees", ask: "Who sees what I do?",
    answer: <>
      <p>Your firm sees only the time Daylens matched to a client, and what you put on your timesheet. It gets each day after midnight, or sooner if you send it.</p>
      <dl>
        <div><dt>Your director, admins and the owner</dt><dd>Your client work, day by day: when it started and ended, the client, the project, the app, and the kind of work, like a document or a meeting.</dd></div>
        <div><dt>Your approver</dt><dd>Your week once you’ve sent it: your entries, your notes, and the time Daylens recorded for clients each day.</dd></div>
        <div><dt>HR</dt><dd>Your name and work email, whether you’ve joined, whether you’ve sent your week, and its total hours.</dd></div>
        <div><dt>Everyone else at your firm</dt><dd>Nothing.</dd></div>
        <div><dt>Daylens support</dt><dd>What the owner sees, when they open your firm’s dashboard to help. Your firm’s log shows each visit.</dd></div>
      </dl>
      <p>None of them see window titles, file names, email subjects, or time that matched no client.</p>
    </>,
  },
  {
    id: "private", ask: "How do I keep something private?",
    answer: <>
      <p>In <b>Today</b>, open that part of your day and choose <b>Keep private</b>, for all of it or for one thing in it. Do it before midnight, and before you send your week, and your firm never gets it.</p>
      <Picture name="private" alt="Part of a day in Daylens. Each thing matched to a client shows the client’s name, and Keep private is at the top." />
      <p>Look for anything personal that names a client, like a dinner at a hotel you work for. Daylens takes it for work.</p>
      <p>After midnight, <b>Keep private</b> takes the time back from your firm, but someone may have seen it. Entries on a week you’ve saved or sent stay there.</p>
    </>,
  },
  {
    id: "clients", ask: "How does my time get to the right client?",
    answer: <>
      <p>Daylens looks for the client’s name in the window’s title. Work on “Orchard Hotels payroll.xlsx” goes to Orchard Hotels, so put the client’s name in your file names.</p>
      <p>If you have one project for that client, the time goes on it. If you have more, you choose which.</p>
      <p>Daylens can’t tell which client a website is for. Add that time yourself.</p>
    </>,
  },
  {
    id: "fix", ask: "Something in my week is wrong. How do I fix it?",
    answer: <>
      <p>Open <b>My timesheet</b> and change the project, what you did or the hours. Use <b>+</b> to add something and <b>✕</b> to take it off.</p>
      <p>Time that matched no client is under each day, and only you can see it. If it was work, choose <b>Add to timesheet</b>.</p>
      <p>If a project isn’t in the list, choose <b>Request a project</b>.</p>
    </>,
  },
  {
    id: "friday", ask: "What do I do on Friday?",
    answer: <>
      <p>When you’ve finished work, open <b>My timesheet</b>, read through each day and choose <b>Send for approval</b>.</p>
      <Picture name="timesheet" alt="A week in My timesheet, with the client and project, what was done and the hours for each day, and Send for approval at the bottom." />
      <p>If something you worked on isn’t there yet, Daylens adds it and asks you to check it. Every entry needs a project. Then send again.</p>
      <p>You can’t change a week once it’s sent. If you forget to send it, Daylens reminds you on Monday, and you can still send it then.</p>
    </>,
  },
  {
    id: "sent-back", ask: "My week was sent back. What now?",
    answer: <>
      <p>Open <b>My timesheet</b> and go to that week. Your approver’s note is at the top. Fix what it says and choose <b>Send again</b>.</p>
      <p>Daylens doesn’t email you when a week is sent back, so look again a day or two after you send it.</p>
      <p>If you spot a mistake yourself after sending, choose <b>Request a change</b>. You can edit the week once it’s sent back.</p>
    </>,
  },
  {
    id: "approve", ask: "I approve weeks. What do I do?",
    answer: <>
      <p>Open <b>Approvals</b> and choose someone’s week. Compare what they entered with what Daylens recorded, then choose <b>Approve</b>, or <b>Send back</b> with a note saying what to fix.</p>
      <p>It’s normal for someone to enter more than Daylens recorded. Meetings away from the computer, and work on websites, are there only because they added them.</p>
    </>,
  },
  {
    id: "offline", ask: "Does it work without internet?",
    answer: <>
      <p>Yes. Daylens keeps recording, and your firm gets the time when you’re back online. You need internet to sign in, and to open and send your timesheet.</p>
    </>,
  },
  {
    id: "claude", ask: "What can Claude read?",
    answer: <>
      <p>Nothing, unless you connect it. Then Claude can see what you can see on your firm’s dashboard: your weeks, with the clients, hours and notes. It can’t change, send or approve hours.</p>
      <p>The same goes for your director. If they connect Claude, it can see the hours they can see, and that includes yours.</p>
      <p>If your firm has turned on <b>Chat</b> in Daylens, asking it a question is different. Claude gets what it needs from the record on your computer, and that can include window titles. They stay off your firm’s dashboard.</p>
    </>,
  },
  {
    id: "pause", ask: "How do I pause it or remove it?",
    answer: <>
      <p>To pause, click the Daylens icon near the clock and choose how long. Your firm isn’t told.</p>
      <p>To remove it, open Windows <b>Settings</b>, then <b>Apps</b>, <b>Installed apps</b>, and uninstall Daylens Enterprise. The record stays on your computer, so delete it first in Daylens: <b>Settings</b>, <b>Recording &amp; privacy</b>, <b>Delete history</b>, <b>Everything</b>.</p>
      <p>Deleting it also takes back the time your firm already has, the next time Daylens is online. Weeks you’ve saved or sent stay.</p>
    </>,
  },
];

/** Anyone with the address can read this, signed in or not, so nothing on it is about a firm or a person. */
export default function Help() {
  return (
    <div className="help">
      <header><Link href="/start"><span className="rail-logo" aria-hidden="true" />Daylens</Link></header>
      <main>
        <h1>Help</h1>
        <nav aria-label="Questions">
          <ul>{QUESTIONS.map((q) => <li key={q.id}><a href={"#" + q.id}>{q.ask}</a></li>)}</ul>
        </nav>
        <div>
          {QUESTIONS.map((q) => <section key={q.id} id={q.id}><h2>{q.ask}</h2>{q.answer}</section>)}
          <footer>Anything else? Ask the person who sent you the link.</footer>
        </div>
      </main>
    </div>
  );
}
