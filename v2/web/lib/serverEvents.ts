import { after } from "next/server";
import { productEvents, type ProductEvent } from "../../app/shared/productEvents";
import { analytics } from "./productEvents";

// Each write has its own anonymous ID. A warm server process handles many different people.
export function serverEvent(event: ProductEvent) {
  if (!analytics) return;
  try {
    after(() => productEvents("server", analytics)(event));
  } catch {
    // A committed change remains successful even if the host cannot schedule work.
  }
}
