"use client";

import { useId, useRef } from "react";
import { Icon } from "../ui/Icon";

export type Option = { value: string; label: string; detail?: string };

/** A menu with room for a line under each choice. It opens in the top layer, so a scrolling list never clips it. */
export function Pick({ label, value, options, quiet, invalid, onPick }: { label: string; value?: string; options: Option[]; quiet?: boolean; invalid?: boolean; onPick: (value: string) => void }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const items = () => [...menu.current!.querySelectorAll<HTMLButtonElement>("button")];
  const place = () => {
    const at = button.current!.getBoundingClientRect();
    const { style, offsetHeight, offsetWidth } = menu.current!;
    style.minWidth = `${at.width}px`;
    style.left = `${Math.max(8, Math.min(at.left, innerWidth - offsetWidth - 8))}px`;
    style.top = `${at.bottom + 4 + offsetHeight > innerHeight - 8 ? Math.max(8, at.top - offsetHeight - 4) : at.bottom + 4}px`;
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className={quiet ? "btn quiet small" : "pick"}
        popoverTarget={id}
        aria-haspopup="menu"
        aria-invalid={invalid}
        aria-label={quiet ? undefined : `${label}: ${options.find((o) => o.value === value)?.label ?? "None"}`}
      >
        <span>{quiet ? label : options.find((o) => o.value === value)?.label ?? "Choose"}</span>
        {!quiet && <Icon name="chevron-down" size={14} />}
      </button>
      <div
        ref={menu}
        id={id}
        popover="auto"
        role="menu"
        aria-label={label}
        className="pick-menu"
        onToggle={(e) => {
          if (e.newState !== "open") return;
          place();
          (items().find((x) => x.getAttribute("aria-checked") === "true") ?? items()[0])?.focus();
        }}
        onKeyDown={(e) => {
          const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
          if (!step) return;
          e.preventDefault();
          const all = items();
          all[(all.indexOf(document.activeElement as HTMLButtonElement) + step + all.length) % all.length]?.focus();
        }}
      >
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="menuitemradio"
            aria-checked={o.value === value}
            onClick={() => {
              menu.current?.hidePopover();
              if (o.value !== value) onPick(o.value);
            }}
          >
            <span className="grow">
              {o.label}
              {o.detail && <small>{o.detail}</small>}
            </span>
            {o.value === value && <Icon name="check" />}
          </button>
        ))}
      </div>
    </>
  );
}
