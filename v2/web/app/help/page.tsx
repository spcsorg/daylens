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
      <p>Daylens is the app your firm uses to fill in timesheets. While you work, it notes which app you’re using and for how long, and puts the time you spend on a client on your timesheet. At the end of the week you check it and send it for approval.</p>
      <p>Your firm can see your client time from the next day, before you send your week. The rest doesn’t go on your firm’s dashboard.</p>
    </>,
  },
  {
    id: "install", ask: "How do I install it, and why does Windows warn me?",
    answer: <>
      <p>Windows warns you because Daylens doesn’t have a publisher’s certificate yet, so Windows doesn’t recognise it. Go on only if the link came from your firm. If you’re not sure, ask them first.</p>
      <ol>
        <li>On your work computer, open the link. Sign in with your work email and the 6-digit code Daylens emails you, then choose <b>Download for Windows</b>.</li>
        <li>
          Edge may hold the file back. Point to it in <b>Downloads</b>, then press the outlined buttons in this order.
          <EdgeWarning />
        </li>
        <li>
          Open the file. If Windows says it protected your PC, choose <b>More info</b>, then <b>Run anyway</b>.
          <WindowsWarning />
        </li>
        <li>Daylens opens. Sign in with the same email and go on to <b>Start Daylens</b>. It records nothing before that.</li>
      </ol>
      <p>On Windows, you need Windows 11, but you don’t need to be an administrator. If there’s no <b>Run anyway</b>, your firm’s IT has to allow Daylens first.</p>
      <p>On a Mac, choose <b>Download for Mac</b>, move Daylens Enterprise to <b>Applications</b>, then open it and sign in.</p>
    </>,
  },
  {
    id: "records", ask: "What does Daylens record?",
    answer: <>
      <p>The app in front of you, the title of its window, and for how long. A title can be the name of a file or the subject of an email.</p>
      <p>On Windows, it doesn’t record which pages you open in Edge, Chrome and other browsers, only that you were using the browser. On a Mac, it records their titles and addresses too.</p>
      <p>It never records what you type, what’s inside your files and emails, your screen, sound or camera, or anything on your phone.</p>
      <p>It starts when you sign in to your computer and records evenings and weekends too, until you pause it.</p>
      <p>If you don’t touch the keyboard or mouse for two minutes, that time doesn’t count, even if you’re reading or on a call. If it was work, add it to your timesheet yourself.</p>
      <p>If you use Claude Code or Codex, it also records when, and in which folder.</p>
      <p>The record stays on your computer, apart from what <b>Chat</b> reads to answer you. What your firm gets is kept on Daylens’s servers. Apart from that and <b>Chat</b>, Daylens hears only that the app was used or that it crashed.</p>
    </>,
  },
  {
    id: "sees", ask: "Who sees what I do?",
    answer: <>
      <p>Your firm sees the time Daylens matched to a client, and any week you save or send. It gets each day after midnight, or sooner if you send it.</p>
      <dl>
        <div><dt>Your director, admins and the owner</dt><dd>Your client work, day by day: when it started and ended, the client, the project, the app, and the kind of work, like a document or a meeting. Also each week you save or send, with its hours and notes.</dd></div>
        <div><dt>Your approver</dt><dd>Your week once you’ve sent it: your entries, your notes, and the time Daylens recorded for clients each day.</dd></div>
        <div><dt>HR</dt><dd>Your name and work email, whether you’ve joined, whether you’ve sent your week, and its total hours.</dd></div>
        <div><dt>Your firm’s IT</dt><dd>Nothing on the dashboard. But anyone with administrator access to your computer can open the whole record on it, including window titles and what you keep private.</dd></div>
        <div><dt>Everyone else at your firm</dt><dd>Nothing with your name on it. Some can see a team’s total hours.</dd></div>
        <div><dt>Daylens support</dt><dd>The same as the owner, when they open your firm’s dashboard to help. Your firm’s log shows each visit.</dd></div>
      </dl>
      <p>Nobody sees window titles, file names, email subjects or time that matched no client on the dashboard, unless you add it to your timesheet.</p>
    </>,
  },
  {
    id: "private", ask: "How do I keep something private?",
    answer: <>
      <p>In <b>Today</b>, open that part of your day, point to the thing and choose <b>Keep private</b>. Do it before midnight, and before you choose <b>Send now</b> or <b>Send for approval</b>, and your firm never gets it.</p>
      <Picture name="private" alt="Part of a day in Daylens. Pointing to one thing shows Keep private beside its client." />
      <p>Look for anything personal that names a client, like dinner at a hotel that’s one of your clients. Daylens takes it for work.</p>
      <p>After midnight, <b>Keep private</b> takes the time back, but someone at your firm may have seen it. It doesn’t change a week you’ve already saved or sent.</p>
      <p>If you’re given a new client, earlier time that names it goes to your firm too.</p>
    </>,
  },
  {
    id: "clients", ask: "How does my time get to the right client?",
    answer: <>
      <p>Daylens looks for your clients’ names in window titles. Work on “Orchard Hotels payroll.xlsx” goes to Orchard Hotels, so put the client’s whole name in your file names.</p>
      <p>If you have one project for that client, the time goes on it. If you have more, you choose which.</p>
      <p>It doesn’t look for clients whose name is one word, because those words turn up outside work too. On Windows, it can’t tell which client a website is for either. Add time for both yourself.</p>
    </>,
  },
  {
    id: "fix", ask: "Something in my week is wrong. How do I fix it?",
    answer: <>
      <p>Open <b>My timesheet</b> and change the project, what you did or the hours. Use <b>+</b> to add an entry and <b>✕</b> to take one off.</p>
      <p>Time that matched no client is under each day, and your firm doesn’t get it. If it was work, choose <b>Add to timesheet</b>, then choose the project and change the hours if only some of it was.</p>
      <p>If a project isn’t in the list, choose <b>Request a project</b>.</p>
    </>,
  },
  {
    id: "friday", ask: "What do I do on Friday?",
    answer: <>
      <p>When you’ve finished work, open <b>My timesheet</b>, read through each day and choose <b>Send for approval</b>.</p>
      <Picture name="timesheet" alt="The bottom of My timesheet, with Add to timesheet under a day and Send for approval in the corner." />
      <p>Today’s client time goes too, even if it isn’t on your timesheet yet, so keep anything private first.</p>
      <p>If an entry has no project, or other client time is missing, Daylens stops and shows you. Fix it, then choose <b>Send for approval</b> again. Very short pieces can be left out.</p>
      <p>Not finished? <b>Save</b> keeps your changes. Your director, admins and the owner can see a saved week.</p>
      <p>If you forget to send it, a notification reminds you on Monday, and you can still send it then. Once it’s sent, you can’t change it yourself.</p>
    </>,
  },
  {
    id: "sent-back", ask: "My week was sent back. What now?",
    answer: <>
      <p>Open <b>My timesheet</b> and go to that week. Your approver’s note is at the top. Fix what it says and choose <b>Send again</b>.</p>
      <p>Daylens doesn’t email you when a week is sent back. Look at the week until it says <b>Approved</b>.</p>
      <p>If you spot a mistake yourself after sending, choose <b>Request a change</b>. You can edit the week once it’s sent back.</p>
    </>,
  },
  {
    id: "approve", ask: "I approve weeks. What do I do?",
    answer: <>
      <p>Open <b>Approvals</b> and choose someone’s week. Compare what they entered with what Daylens recorded, then choose <b>Approve</b>, or <b>Send back</b> with a note saying what to fix.</p>
      <p>It’s normal for someone to enter more than Daylens recorded. Meetings, long reading, and on Windows work on websites, are often there only because they added them.</p>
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
      <p>Claude can read your firm’s dashboard only when someone connects it, and then only what that person can see. If you connect it, that’s your own weeks, with the clients, hours and notes, and other people’s hours if you can see those. If your director does, it includes yours.</p>
      <p>It can’t change, send or approve hours. If you say yes, it can ask for a week you’ve sent to be sent back.</p>
      <p><b>Chat</b> in Daylens is different. If your firm has turned it on and you ask something, the AI your firm chose, Claude or ChatGPT, is sent what it needs from the record on your computer. That can include window titles and time you kept private. Your firm doesn’t see it on its dashboard. <b>Chat</b> sends nothing until you ask it something.</p>
    </>,
  },
  {
    id: "pause", ask: "How do I pause it or remove it?",
    answer: <>
      <p>To pause, click the Daylens icon near the clock and choose how long. Your firm isn’t told.</p>
      <p>To remove it:</p>
      <ol>
        <li>While you’re online, open <b>Settings</b> in Daylens, then <b>Recording &amp; privacy</b>, <b>Delete history</b>, <b>Everything</b>. This also takes back the time your firm has, but not weeks you’ve saved or sent.</li>
        <li>In <b>Settings</b>, <b>Account</b>, wait until <b>Sync</b> shows a time after that.</li>
        <li>On Windows, open <b>Settings</b>, <b>Apps</b>, <b>Installed apps</b>, and uninstall Daylens Enterprise. On a Mac, move it from <b>Applications</b> to the Bin.</li>
      </ol>
      <p>If you only uninstall it, the record stays on your computer and your firm keeps what it has.</p>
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
