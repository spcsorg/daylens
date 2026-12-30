import { afterEach, expect, it, vi } from "vitest";
import { forget, useKept } from "@/app/setup/useKept";

let cleanup: (() => void) | undefined;
vi.mock("react", () => ({
  useState: (first: () => unknown) => [first()],
  useEffect: (effect: () => typeof cleanup) => { cleanup = effect(); },
}));

afterEach(() => {
  cleanup?.();
  forget("people");
  vi.unstubAllGlobals();
});

it("warns before closing a pending people list, even after moving to another setup page", () => {
  const tab = new EventTarget();
  vi.stubGlobal("window", tab);
  const close = () => tab.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const People = (rows: string[]) => useKept("people", rows, (list) => list.length > 0);
  People([]);
  expect(close()).toBe(true);
  forget("people");
  People(["reed@cedar.example"]);
  expect(close()).toBe(false);
  cleanup?.();
  expect(close()).toBe(false);
  expect(People([])[0]).toEqual(["reed@cedar.example"]);
  expect(close()).toBe(false);
  forget("people");
  expect(close()).toBe(true);
});
