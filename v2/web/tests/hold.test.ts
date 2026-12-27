import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { holdPlace } from "@/app/my-week/hold";

/** A tab's history: entries by name, moves that report themselves afterwards, and traverseTo's moves queued until `settle`. */
function tab(keys: boolean, entries: string[], at: number) {
  const queue: string[] = [];
  const browser = Object.assign(new EventTarget(), {
    location: { get href() { return entries[at]!; } },
    history: {
      get state() { return { of: entries[at] }; },
      pushState: vi.fn((_state: unknown, _title: string, url: string) => { entries.splice(++at, Infinity, url); }),
    },
    navigation: keys ? {
      get currentEntry() { return { key: entries[at]! }; },
      entries: () => entries.map((key) => ({ key })),
      traverseTo: vi.fn((key: string) => {
        queue.push(key);
        return { committed: Promise.reject(new Error("overtaken")), finished: Promise.reject(new Error("overtaken")) };
      }),
    } : undefined,
  });
  vi.stubGlobal("window", browser);
  const router = vi.fn();
  return {
    browser, router,
    async open() {
      vi.resetModules();
      await import("@/instrumentation-client");
      browser.addEventListener("popstate", () => router(entries[at]));
    },
    go(to: string) { at = entries.indexOf(to); browser.dispatchEvent(new Event("popstate")); },
    settle() { for (let key; (key = queue.shift()); ) if (key !== entries[at] && entries.includes(key)) this.go(key); },
    get at() { return entries[at]; },
    entries,
  };
}

let ask: ReturnType<typeof vi.fn<() => boolean>>;
beforeEach(() => { ask = vi.fn(() => false); });
afterEach(() => vi.unstubAllGlobals());

it("lets the router act on Back when nothing is unsaved", async () => {
  const t = tab(true, ["firm", "week"], 1);
  await t.open();
  holdPlace().update(() => true);
  t.go("firm");
  expect(t.router.mock.calls).toEqual([["firm"]]);
});

it("returns to the page's own entry on Cancel, however far the move went, and leaves once accepted", async () => {
  const t = tab(true, ["firm", "reports", "week", "clients"], 2);
  await t.open();
  holdPlace().update(ask);
  for (const [n, to] of ["reports", "firm", "clients"].entries()) {
    t.go(to);
    t.settle();
    expect(t.at).toBe("week");
    expect(ask).toHaveBeenCalledTimes(n + 1);
  }
  expect(t.router).not.toHaveBeenCalled();
  ask.mockReturnValue(true);
  t.go("firm");
  expect(t.router.mock.calls).toEqual([["firm"]]);
});

it("still returns when a save fails or finishes before the return arrives", async () => {
  for (const after of [ask, () => true]) {
    ask.mockClear();
    const t = tab(true, ["firm", "week"], 1);
    await t.open();
    const hold = holdPlace();
    hold.update(() => false);
    t.go("firm");
    hold.update(after);
    t.settle();
    expect(t.at).toBe("week");
    expect(ask).not.toHaveBeenCalled();
    expect(t.router).not.toHaveBeenCalled();
    hold.update(ask);
    t.go("firm");
    expect(ask).toHaveBeenCalledTimes(1);
    hold.release();
  }
});

it("returns when another move overtakes the return", async () => {
  const t = tab(true, ["firm", "reports", "week"], 2);
  await t.open();
  holdPlace().update(ask);
  t.go("reports");
  t.go("firm");
  t.settle();
  expect(t.at).toBe("week");
  expect(ask).toHaveBeenCalledTimes(1);
  expect(t.router).not.toHaveBeenCalled();
});

it("lets go when a save puts the page on a new entry before the return arrives", async () => {
  const t = tab(true, ["firm", "week"], 1);
  await t.open();
  const hold = holdPlace();
  hold.update(() => false);
  t.go("firm");
  t.browser.history.pushState(null, "", "saved week");
  hold.update(() => true);
  t.settle();
  await new Promise((done) => setTimeout(done));
  expect(t.entries).toEqual(["firm", "saved week"]);
  t.go("firm");
  expect(t.router.mock.calls).toEqual([["firm"]]);
});

it("puts the page's own address back in browsers that can't name an entry", async () => {
  const t = tab(false, ["firm", "reports", "week", "clients"], 2);
  await t.open();
  holdPlace().update(ask);
  for (const to of ["clients", "firm"]) {
    t.go(to);
    expect(t.at).toBe("week");
    expect(t.browser.history.pushState).toHaveBeenLastCalledWith({ of: "week" }, "", "week");
  }
  expect(ask).toHaveBeenCalledTimes(2);
  expect(t.router).not.toHaveBeenCalled();
});
