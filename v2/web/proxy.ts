import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse, type NextProxy } from "next/server";
import { webSignIn } from "./lib/web-config";

const proxy: NextProxy = (request, event) => {
  const web = webSignIn();
  if (!web) return NextResponse.next();
  return clerkMiddleware({ authorizedParties: [web.origin], issuer: web.issuer, signInUrl: "/sign-in" })(request, event);
};

export default proxy;

// Desktop endpoints verify their own Bearer token with a different authorized party.
export const config = { matcher: ["/((?!api/desktop|_next/|favicon.ico).*)"] };
