-- Durable maintenance notifications; no historical messages are replayed on migration.
CREATE TYPE "NotificationOutboxState" AS ENUM ('PENDING', 'SENDING', 'SENT', 'SKIPPED', 'DEAD');
CREATE TABLE "NotificationOutbox" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "type" "NotificationType" NOT NULL,
    "message" TEXT NOT NULL,
    "state" "NotificationOutboxState" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMP(3),
    "leaseToken" TEXT,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "NotificationOutbox_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "NotificationOutbox_subscriptionId_fkey" FOREIGN KEY ("subscriptionId")
      REFERENCES "Subscription"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "NotificationOutbox_state_nextAttemptAt_idx" ON "NotificationOutbox"("state", "nextAttemptAt");
CREATE INDEX "NotificationOutbox_state_leaseUntil_idx" ON "NotificationOutbox"("state", "leaseUntil");
CREATE INDEX "NotificationOutbox_subscriptionId_idx" ON "NotificationOutbox"("subscriptionId");
