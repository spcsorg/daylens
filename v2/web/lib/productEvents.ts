import { productEvents, project } from "../../app/shared/productEvents";

export const analytics = typeof document === "undefined"
  ? project(process.env.NEXT_PUBLIC_POSTHOG_KEY, process.env.NEXT_PUBLIC_POSTHOG_HOST)
  : project(document.documentElement.dataset.posthogKey, document.documentElement.dataset.posthogHost);
export const webEvent = productEvents("web", analytics);
