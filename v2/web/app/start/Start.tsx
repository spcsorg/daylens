"use client";

import { useState } from "react";
import { FIRM_TRANSFER, FIRM_CHAT, FIRM_FOLDERS, OFF_DASHBOARD, PRIVATE_ITEMS, FIRM_SEES, FIRM_WEEK, FIRM_WHEN, FIRM_WHO, firmSees } from "../../../app/renderer/src/screens/onboarding/copy";
import { Icon } from "../ui/Icon";
import { Dialog } from "../ui/controls";
import type { WorkPlatform } from "../../../app/shared/workRelease";
import { installerLink } from "./actions";

export function Download({ name, firm, email, ask, platform }: { platform: WorkPlatform; name: string; firm: string; email: string; ask: string | null }) {
  const mac = platform === "darwin";
  const [state, setState] = useState<"before" | "busy" | "started" | "failed">("before");
  const [downloaded, setDownloaded] = useState(false);
  const [sees, setSees] = useState(false);
  const download = async () => {
    if (state === "busy") return;
    setState("busy");
    const url = await installerLink(platform).catch(() => null);
    if (!url) return setState("failed");
    window.location.assign(url);
    setDownloaded(true);
    setState("started");
  };
  return (
    <div className="wl-content">
      <div className="wl-heading">
        <h1>Get Daylens on this computer</h1>
        <p>{name}, {firm} uses Daylens to fill in timesheets.</p>
      </div>
      {downloaded && (mac ? (
        <ol className="start-steps">
          <li>In Downloads, open the ZIP if your browser hasn’t unpacked it.</li>
          <li>Move Daylens Enterprise to <b>Applications</b>.</li>
          <li>Open it and sign in with {email}.</li>
        </ol>
      ) : (
        <ol className="start-steps">
          <li>Open the file you downloaded. If your browser stops it, choose <b>Keep</b>.</li>
          <li>
            Windows doesn’t know Daylens yet, so it asks first. Choose <b>More info</b>, then <b>Run anyway</b>.
            <div className="start-warning" aria-hidden="true">
              <b>Windows protected your PC</b>
              <span className="start-mark">More info</span>
              <span className="start-mark start-run">Run anyway</span>
            </div>
            Blocked, with no <b>Run anyway</b>? This computer only allows apps Windows knows. {ask ? `Tell ${ask}.` : "Tell whoever set up Daylens."}
          </li>
          <li>Daylens opens. Sign in with {email}.</li>
        </ol>
      ))}
      <div className="wl-field">
        {state === "failed" && <p role="alert">The download didn’t start. Try again.</p>}
        <div className="wl-actions">
          <button type="button" className={downloaded ? "btn quiet" : "btn primary wl-continue"} aria-busy={state === "busy" || undefined} disabled={state === "busy"} onClick={download}>
            {downloaded ? "Download again" : mac ? "Download for Mac" : "Download for Windows"}
          </button>
        </div>
        {!downloaded && <p className="start-note">{mac ? "Mac · Apple silicon and Intel" : "Windows 11 · for you only, no administrator needed"}</p>}
      </div>
      <div className="wl-code-links">
        <button type="button" onClick={() => setSees(true)}>{firmSees(firm)}</button>
      </div>
      {(downloaded || state === "failed") && ask && <p className="start-note">Can’t install it? Ask {ask}.</p>}
      {sees && (
        <Dialog
          title={firmSees(firm)}
          heading={
            <div className="dialog-head">
              <h2 className="grow">{firmSees(firm)}</h2>
              <button type="button" className="icon-btn" aria-label="Close" onClick={() => setSees(false)}><Icon name="x" /></button>
            </div>
          }
          onClose={() => setSees(false)}
          onSubmit={() => setSees(false)}
        >
          <List title="On the dashboard" items={FIRM_SEES} />
          <List title={OFF_DASHBOARD} items={PRIVATE_ITEMS} />
          <p className="muted">{FIRM_WHO}</p>
          <p className="muted">{FIRM_WEEK} {FIRM_TRANSFER}</p>
          <p className="muted">{FIRM_FOLDERS}</p>
          <p className="muted">{FIRM_WHEN}</p>
          <p className="muted">{FIRM_CHAT}</p>
          <div className="wl-actions"><button type="submit" className="btn primary">Done</button></div>
        </Dialog>
      )}
    </div>
  );
}

function List({ title, items }: { title: string; items: readonly (readonly [string, string])[] }) {
  return (
    <section className="start-list">
      <h3>{title}</h3>
      <ul>{items.map(([icon, text]) => <li key={icon}>{text}</li>)}</ul>
    </section>
  );
}

export function CopyLink() {
  const [text, setText] = useState("Copy link");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(window.location.origin + "/start");
      setText("Copied");
    } catch {
      setText("Copy the address above");
    }
  };
  return <div className="wl-actions"><button type="button" className="btn primary wl-continue" onClick={copy}>{text}</button></div>;
}
