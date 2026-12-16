import type { Instrumentation } from "next";
import { report } from "./lib/serverFailures";

export const onRequestError: Instrumentation.onRequestError = async (_error, _request, { routeType }) => {
  if (!report) return;
  const type = routeType === "action" ? "NextAction" : routeType === "render" ? "NextRender" : routeType === "route" ? "NextRoute" : "NextProxy";
  await report(type);
};
