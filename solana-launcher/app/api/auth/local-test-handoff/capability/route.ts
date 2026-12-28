import { capability } from "../../../../../lib/local-site-handoff";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(){return capability();}

