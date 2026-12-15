import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hasMerchantUsdtTransfer } from './webhookController';
import { config } from '../config';

describe('hasMerchantUsdtTransfer', () => {
  it('matches the configured USDT mint and merchant account without trusting Helius float amount', () => {
    assert.equal(hasMerchantUsdtTransfer([{
      mint: config.usdtMint,
      toUserAccount: config.merchantWallet,
      fromUserAccount: 'sender-token-account',
      tokenAmount: Number.NaN,
    }]), true);
  });

  it('rejects transfers to a different account', () => {
    assert.equal(hasMerchantUsdtTransfer([{
      mint: config.usdtMint,
      toUserAccount: 'different-merchant-account',
      fromUserAccount: 'sender-token-account',
      tokenAmount: 1,
    }]), false);
  });

  it('rejects transfers for a different mint', () => {
    assert.equal(hasMerchantUsdtTransfer([{
      mint: 'different-mint',
      toUserAccount: config.merchantWallet,
      fromUserAccount: 'sender-token-account',
      tokenAmount: 1,
    }]), false);
  });

  it('rejects a missing or empty transfer list', () => {
    assert.equal(hasMerchantUsdtTransfer(undefined), false);
    assert.equal(hasMerchantUsdtTransfer([]), false);
  });
});
