import { NextResponse } from "next/server";

export function rejectCrossOriginBrowserRequest(request: Request): NextResponse | null {
  const origin = request.headers.get("origin");
  // Next's internal Request URL can use localhost behind a reverse proxy.
  // Compare the browser origin with the actual Host and ingress protocol;
  // never accept x-forwarded-host as a second, caller-selected destination.
  const internal = new URL(request.url);
  const host = request.headers.get("host") || internal.host;
  const forwardedProtocol = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const protocol = forwardedProtocol === "http" || forwardedProtocol === "https"
    ? `${forwardedProtocol}:` : internal.protocol;
  const target = new URL(`${protocol}//${host}`);
  if (request.headers.get("sec-fetch-site") === "cross-site" ||
      (origin !== null && origin !== target.origin)) {
    return NextResponse.json({ detail: "Cross-origin request rejected" }, {
      status: 403, headers: { "Cache-Control": "no-store" },
    });
  }
  return null;
}
