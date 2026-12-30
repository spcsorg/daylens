"use client";

import { useRef, useState, type ReactNode } from "react";

/** Copies words to the clipboard. Success pulses the button, and a refused clipboard shows the words for copying by hand. */
export function CopyButton({ text, className = "btn small secondary", children, onCopied }: { text: string; className?: string; children: ReactNode; onCopied?: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const [refused, setRefused] = useState(false);
  return (
    <>
      <button ref={button} type="button" className={className} onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          return setRefused(true);
        }
        setRefused(false);
        const b = button.current;
        b?.classList.remove("pulse");
        void b?.offsetWidth;
        b?.classList.add("pulse");
        onCopied?.();
      }}>
        {children}
      </button>
      {refused && (
        <span className="copy-refused" role="alert">
          Select it and copy it yourself.
          <textarea className="field" readOnly aria-label="To copy" value={text} onCopy={onCopied} rows={Math.min(8, text.split("\n").length)} ref={(x) => x?.select()} />
        </span>
      )}
    </>
  );
}
