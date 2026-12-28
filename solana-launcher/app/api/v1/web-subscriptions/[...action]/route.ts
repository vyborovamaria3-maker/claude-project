import {forwardWebSubscription} from "@/lib/web-subscription-proxy";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;
type Context={params:Promise<{action:string[]}>};
async function route(req:Request, ctx:Context){
  return forwardWebSubscription(req,(await ctx.params).action);
}
export {route as GET,route as POST};
