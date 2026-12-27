type Navigation = { currentEntry: { key: string } | null; traverseTo(key: string): Record<"committed" | "finished", Promise<unknown>> };

const browser = () => window as { navigation?: Navigation } & Pick<Window, "history" | "location">;
const place = () => ({ key: browser().navigation?.currentEntry?.key, url: window.location.href, state: window.history.state as unknown });

/**
 * Keeps a page with unsaved work open on Back and Forward. Both report a move already made, so staying means refusing it
 * before the router acts (instrumentation-client.ts) and going back to the page's own entry. It lives as long as the page,
 * because a save can finish while that return is under way.
 */
export function holdPlace() {
  let mayLeave = () => true;
  let home = place();
  let returning = false;
  const moved = (event: Event) => {
    const now = place();
    if (now.key && now.key === home.key) {
      if (returning) event.preventDefault();
      returning = false;
      return;
    }
    if (!returning && mayLeave()) {
      home = now;
      return;
    }
    event.preventDefault();
    const { navigation } = browser();
    if (navigation && home.key) {
      returning = true;
      // A move that overtakes this one rejects these; it reports itself, and the page returns again.
      const { committed, finished } = navigation.traverseTo(home.key);
      committed.catch(() => {});
      finished.catch(() => {});
    } else {
      // Older browsers can't say which way the move went, so the page's address goes back on top.
      window.history.pushState(home.state, "", home.url);
    }
  };
  window.addEventListener("daylens:moved", moved);
  return {
    /** After each render: whether the page may leave now, and the entry it is on unless it is on its way back there. */
    update(leave: () => boolean) {
      mayLeave = leave;
      if (!returning) home = place();
    },
    release: () => window.removeEventListener("daylens:moved", moved),
  };
}
