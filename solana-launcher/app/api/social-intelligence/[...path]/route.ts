import { NextRequest, NextResponse } from "next/server";
import { getBackendBaseUrl } from "@/lib/authProxy";
import { rejectCrossOriginBrowserRequest } from "@/lib/browserOrigin";

type Context = { params: Promise<{ path: string[] }> };
const PRIVATE_HEADERS = { "Cache-Control": "private, no-store" };
const GET_PATHS = /^(telegram\/(session\/status|channels|calls|top-callers)|social\/token\/[1-9A-HJ-NP-Za-km-z]{32,44})$/;
const POST_PATHS = /^(telegram\/(scan|monitor\/start|monitor\/stop|calls\/evaluate)|social\/x\/refresh\/[1-9A-HJ-NP-Za-km-z]{32,44})$/;
const MAX_BODY_BYTES = 64_000;

async function readPostBody(request: NextRequest): Promise<string | NextResponse> {
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    void request.body?.cancel().catch(() => undefined);
    return NextResponse.json({ detail: "Request too large" }, { status: 413, headers: PRIVATE_HEADERS });
  }
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => undefined);
        return NextResponse.json({ detail: "Request too large" }, { status: 413, headers: PRIVATE_HEADERS });
      }
      chunks.push(part.value);
    }
    return Buffer.concat(chunks, size).toString("utf8");
  } catch {
    return NextResponse.json({ detail: "Invalid request body" }, { status: 400, headers: PRIVATE_HEADERS });
  } finally {
    reader.releaseLock();
  }
}

async function handle(request: NextRequest, context: Context) {
  const resource = (await context.params).path.join("/");
  if (!(request.method === "GET" ? GET_PATHS : POST_PATHS).test(resource)) {
    return NextResponse.json({ detail: "Not found" }, { status: 404, headers: PRIVATE_HEADERS });
  }
  if (request.method === "POST") {
    const originError = rejectCrossOriginBrowserRequest(request);
    if (originError) return originError;
  }
  const token = request.cookies.get("potapoff_access_token")?.value;
  if (!token) return NextResponse.json({ detail: "Authentication required" }, { status: 401, headers: PRIVATE_HEADERS });

  const body = request.method === "POST" ? await readPostBody(request) : undefined;
  if (body instanceof NextResponse) return body;
  try {
    const upstream = await fetch(
      `${getBackendBaseUrl().replace(/\/$/, "")}/api/v1/${resource}${request.nextUrl.search}`,
      {
        method: request.method, body,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(30_000),
      },
    );
    if (upstream.status >= 300 && upstream.status < 400) throw new Error("Unexpected redirect");
    return new NextResponse(await upstream.text(), {
      status: upstream.status,
      headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
    });
  } catch {
    return NextResponse.json({ detail: "Social intelligence service unavailable" }, {
      status: 503, headers: { "Cache-Control": "no-store" },
    });
  }
}

export const GET = handle;
export const POST = handle;
