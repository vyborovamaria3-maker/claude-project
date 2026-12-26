import test from 'node:test';
import assert from 'node:assert/strict';
import { zodResolver } from '@hookform/resolvers/zod';
import { paymentSchema, accessSchema, watchlistSchema } from '../src/utils/validation.ts';

test('form schemas preserve accepted values and reject invalid types after the Zod upgrade', () => {
  assert.deepEqual(paymentSchema.parse({ network: 'solana' }), { network: 'solana' });
  assert.equal(paymentSchema.safeParse({ network: 's' }).success, false);
  assert.equal(paymentSchema.safeParse({ network: 123 }).success, false);
  assert.deepEqual(watchlistSchema.parse({ symbol: 'SOL' }), { symbol: 'SOL' });
  assert.equal(watchlistSchema.safeParse({ symbol: '' }).success, false);
  assert.equal(watchlistSchema.safeParse({ symbol: 'SOL', note: null }).success, false);
});

test('React Hook Form resolver returns field errors instead of rejecting Zod 4 validation', async () => {
  const resolver = zodResolver(accessSchema);
  const options = { fields: {}, shouldUseNativeValidation: false };
  const invalid = await resolver({ password: 'short' }, {}, options);
  assert.deepEqual(invalid.values, {});
  assert.equal(invalid.errors.password.message, 'Минимум 6 символов');
  const valid = await resolver({ password: 'fixture-password' }, {}, options);
  assert.deepEqual(valid.errors, {});
  assert.deepEqual(valid.values, { password: 'fixture-password' });
});
