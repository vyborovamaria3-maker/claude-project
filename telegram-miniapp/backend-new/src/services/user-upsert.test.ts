import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { upsertUserByTelegramId } from './user-upsert';

describe('upsertUserByTelegramId', () => {
  it('uses one atomic upsert operation for concurrent first-time requests', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const expectedUser = { id: 'user-1', telegramId: 123456n, username: 'alice' };
    const fakeClient = {
      user: {
        upsert: async (args: Record<string, unknown>) => {
          calls.push(args);
          return expectedUser;
        },
      },
    } as unknown as Pick<PrismaClient, 'user'>;

    const [first, second] = await Promise.all([
      upsertUserByTelegramId(fakeClient, 123456n, 'alice'),
      upsertUserByTelegramId(fakeClient, 123456n, 'alice'),
    ]);

    assert.equal(first, expectedUser);
    assert.equal(second, expectedUser);
    assert.equal(calls.length, 2);
    for (const args of calls) {
      assert.deepEqual(args, {
        where: { telegramId: 123456n },
        update: { username: 'alice' },
        create: { telegramId: 123456n, username: 'alice' },
      });
    }
  });

  it('does not overwrite an existing username when Telegram omits it', async () => {
    let received: Record<string, unknown> | undefined;
    const fakeClient = {
      user: {
        upsert: async (args: Record<string, unknown>) => {
          received = args;
          return { id: 'user-2' };
        },
      },
    } as unknown as Pick<PrismaClient, 'user'>;

    await upsertUserByTelegramId(fakeClient, 654321n);

    assert.deepEqual(received, {
      where: { telegramId: 654321n },
      update: {},
      create: { telegramId: 654321n, username: null },
    });
  });
});
