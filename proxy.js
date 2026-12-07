// A shared password in front of the whole app when TANDEM_PASSWORD is set. It
// protects the API credits behind the transcription and model keys, and the
// recordings, which must not be public.
//
// Browsers show their own sign-in prompt (HTTP Basic auth); any username works.
// The device bridge sends the same password (scripts/atom-bridge.mjs).
// TANDEM_PASSCODE, the name used on the phone app's test track, works too.
import { NextResponse } from "next/server";

export function proxy(request) {
  const password = process.env.TANDEM_PASSWORD || process.env.TANDEM_PASSCODE;
  if (!password) return NextResponse.next();

  const header = request.headers.get("authorization") ?? "";
  if (header.startsWith("Basic ")) {
    try {
      const [, given] = atob(header.slice(6)).split(/:(.*)/s);
      if (given === password) return NextResponse.next();
    } catch {
      // fall through to the challenge
    }
  }
  return new NextResponse("Tandem demo: sign in with the team password.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Tandem demo", charset="UTF-8"' },
  });
}

export const config = {
  // Everything except Next.js internals and the favicon. Helper links (/h/),
  // when they are added, stay open: their unguessable token already limits
  // each one to the person it was sent to.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|h/).*)"],
};
