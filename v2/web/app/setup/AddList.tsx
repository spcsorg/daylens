"use client";

import { claudeChat, connectClaude } from "@/lib/claude-list";
import type { Connector } from "./clients/ClaudeDialog";
import { useRef, useState } from "react";
import { cells, readFile, type Sheet } from "@/lib/domain/lists";
import { Icon } from "../ui/Icon";

type Box = { id: string; label: string; example?: string };

export const UNREAD = "We couldn’t read that file. Try another, or paste the list.";

/** What the boxes hold, as lists. */
export const typedLists = (boxes: { id: string }[], texts: Record<string, string>): Sheet[] =>
  boxes.map((b) => ({ teamId: b.id || null, rows: cells(texts[b.id] ?? "") })).filter((x) => x.rows.length);

/** The ways to add a list: paste it in a box, or upload or drop a file. `onFile` answers what's wrong with it, if anything. */
export function AddList({ boxes, texts, teams, onType, onFile, claude, onClaude }: { claude?: Connector; onClaude?: () => void; boxes: Box[]; texts: Record<string, string>; teams: { id: string; name: string }[]; onType: (id: string, text: string) => void; onFile: (sheets: Sheet[]) => string }) {
  const picker = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState("");
  const [refused, setRefused] = useState("");
  const [over, setOver] = useState(false);

  const open = async (file: File | undefined) => {
    if (!file) return;
    setRefused("");
    setReading(file.name);
    const wrong = await readFile(file, teams).then(onFile).catch(() => UNREAD);
    setReading("");
    setRefused(wrong);
  };

  if (reading) {
    return (
      <div className="setup-ways" aria-busy="true">
        <p role="status">Reading {reading}…</p>
        {Array.from({ length: 8 }, (_, i) => <div key={i} className="skel setup-skel" />)}
      </div>
    );
  }
  return (
    <div
      className="setup-ways"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(false);
        void open(e.dataTransfer.files[0]);
      }}
    >
      {refused && <p className="setup-refused" role="alert">{refused}</p>}
      {boxes.map((b) => (
        <label key={b.id} className="setup-box">
          <span className={boxes.length === 1 ? "sr-only" : undefined}>{b.label}</span>
          <textarea className="field" rows={boxes.length === 1 ? 9 : 4} placeholder={b.example} value={texts[b.id] ?? ""} onChange={(e) => onType(b.id, e.target.value)} />
        </label>
      ))}
      <div className="setup-sources">
        <button type="button" className="setup-upload" onClick={() => picker.current!.click()}>
          <Icon name="upload" />
          <span><b>Upload a document</b>Excel or CSV</span>
        </button>
        {claude && onClaude && (claude.waiting ? (
          <button type="button" className="setup-upload" onClick={onClaude}>
            <Icon name="ask" /><span><b>Check Claude’s list</b>{claude.waiting} to review</span>
          </button>
        ) : (
          <a className="setup-upload" href={claude.connected ? claudeChat : connectClaude(claude.address)} target="_blank" rel="noreferrer" onClick={onClaude}>
            <Icon name="ask" />
            <span><b>Open in Claude</b>{claude.connected ? "Build a list from reports and email" : "Connect Daylens to build a list"}</span>
          </a>
        ))}
      </div>
      <input
        ref={picker}
        type="file"
        hidden
        accept=".xlsx,.csv,.tsv,.txt"
        aria-label="Upload a document"
        onChange={(e) => {
          void open(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {over && <div className="setup-drop"><Icon name="upload" size={24} />Drop it here</div>}
    </div>
  );
}
