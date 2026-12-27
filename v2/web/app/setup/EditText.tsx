"use client";

import { useState } from "react";

/** Text that's edited where it's read. Enter or leaving it saves, Escape puts it back, and words Daylens refused stay for fixing. */
export function EditText({ value, label, className, autoFocus, invalid = false, placeholder, onSave, onLeave }: { value: string; label: string; className?: string; autoFocus?: boolean; invalid?: boolean; placeholder?: string; onSave: (next: string) => Promise<boolean>; onLeave?: () => void }) {
  const [refused, setRefused] = useState(false);
  return (
    <input
      key={value}
      className={className ? `edit-text ${className}` : "edit-text"}
      aria-label={label}
      aria-invalid={refused || invalid}
      placeholder={placeholder}
      autoFocus={autoFocus}
      defaultValue={value}
      size={Math.max(value.length, placeholder?.length ?? 0, 4)}
      maxLength={120}
      onKeyDown={(e) => {
        if (e.key === "Escape") e.currentTarget.value = value;
        if (e.key !== "Escape" && e.key !== "Enter") return;
        // In a dialog, the keys that finish these words don't also close or send it.
        e.preventDefault();
        e.nativeEvent.stopImmediatePropagation();
        e.currentTarget.blur();
      }}
      onBlur={async (e) => {
        const next = e.currentTarget.value.trim();
        if (next === value && !refused) return onLeave?.();
        setRefused(!(await onSave(next)));
      }}
    />
  );
}
