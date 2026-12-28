import { NextRequest } from "next/server";
import { sessionDisplay } from "../../../../lib/session-display";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(request:NextRequest){return sessionDisplay(request);}

