import type { PrismaClient } from '@prisma/client';

/**
 * Use a single database upsert so simultaneous first-time requests for the
 * same Telegram identity converge on one user row instead of racing a
 * findUnique-then-create sequence.
 */
export function upsertUserByTelegramId(
  client: Pick<PrismaClient, 'user'>,
  telegramId: bigint,
  username?: string
) {
  return client.user.upsert({
    where: { telegramId },
    update: username ? { username } : {},
    create: {
      telegramId,
      username: username || null,
    },
  });
}
