import { Prisma, SubscriptionStatus } from "@prisma/client";

// Cancellation does not revoke a period already paid for.
export const paidSubscriptionStatuses = [SubscriptionStatus.ACTIVE, SubscriptionStatus.CANCELED];

export function paidAccessWhere(userId: string, now: Date): Prisma.SubscriptionWhereInput {
  return { userId, status: { in: paidSubscriptionStatuses }, endsAt: { gt: now } };
}
