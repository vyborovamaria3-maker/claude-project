import { verifyWebSubscriptionRequest } from "../../../../lib/telegram/web-subscription-verifier";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request:Request) {
  return verifyWebSubscriptionRequest(request);
}

