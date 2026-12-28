import { redeem } from "../../../../../lib/local-site-handoff";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function POST(request:Request){return redeem(request);}

