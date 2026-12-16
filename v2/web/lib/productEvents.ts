import { productEvents, project } from "../../app/shared/productEvents";

export const analytics = project(process.env.NEXT_PUBLIC_POSTHOG_KEY, process.env.NEXT_PUBLIC_POSTHOG_HOST);
export const webEvent = productEvents("web", analytics);
