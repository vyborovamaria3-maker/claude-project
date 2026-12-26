import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { prisma } from "../lib/prisma";
import { asyncHandler } from "../utils/async-handler";
import { AppError } from "../utils/errors";
import { paidAccessWhere } from "../services/entitlement";

const router = Router();
router.use(requireAuth);

router.get(
  "/wallet-analytics",
  asyncHandler(async (req, res) => {
    const subscription = await prisma.subscription.findFirst({
      where: paidAccessWhere(req.session!.userId, new Date()),
      include: { plan: true }
    });

    if (!subscription) {
      throw new AppError(402, "Active subscription required", "SUBSCRIPTION_REQUIRED");
    }

    const wallet = await prisma.wallet.findFirst({
      where: { userId: req.session!.userId, isPrimary: true }
    });

    res.json({
      wallet: wallet?.publicKey ?? null,
      availability: "unavailable",
      message: "Wallet analytics are not available yet. No balance, activity or risk assessment has been retrieved.",
      balanceSol: null,
      transactions: null,
      riskFlags: null,
      subscription
    });
  })
);

export default router;
