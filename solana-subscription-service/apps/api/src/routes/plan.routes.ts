import { Router } from "express";
import { prisma } from "../lib/prisma";
import { createAsyncTtlCache } from "../lib/async-ttl-cache";
import { asyncHandler } from "../utils/async-handler";

const router = Router();
const activePlansCache = createAsyncTtlCache<Awaited<ReturnType<typeof loadActivePlans>>>(5_000);

function loadActivePlans() {
  return prisma.subscriptionPlan.findMany({
    where: { isActive: true },
    orderBy: { monthlySol: "asc" }
  });
}

router.get("/", asyncHandler(async (_req, res) => {
  const plans = await activePlansCache.get(loadActivePlans);
  res.json({ plans });
}));

export default router;
