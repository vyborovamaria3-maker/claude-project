import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';

const merchantWallet = '11111111111111111111111111111111';
let usdtMint = '';
let hasMerchantUsdtTransfer: (transfers: Array<{
  mint: string;
  toUserAccount: string;
  fromUserAccount: string;
  tokenAmount: number;
}> | undefined) => boolean;

before(async () => {
  process.env.MERCHANT_WALLET = merchantWallet;
  const configModule = await import('../config');
  const webhookModule = await import('../services/helius-transfer');
  usdtMint = configModule.config.usdtMint;
  hasMerchantUsdtTransfer = webhookModule.hasMerchantUsdtTransfer;
});

describe('hasMerchantUsdtTransfer', () => {
  it('matches the configured USDT mint and merchant account without trusting Helius float amount', () => {
    assert.equal(hasMerchantUsdtTransfer([{
      mint: usdtMint,
      toUserAccount: merchantWallet,
      fromUserAccount: 'sender-token-account',
      tokenAmount: Number.NaN,
    }]), true);
  });

  it('rejects transfers to a different account', () => {
    assert.equal(hasMerchantUsdtTransfer([{
      mint: usdtMint,
      toUserAccount: 'different-merchant-account',
      fromUserAccount: 'sender-token-account',
      tokenAmount: 1,
    }]), false);
  });

  it('rejects transfers for a different mint', () => {
    assert.equal(hasMerchantUsdtTransfer([{
      mint: 'different-mint',
      toUserAccount: merchantWallet,
      fromUserAccount: 'sender-token-account',
      tokenAmount: 1,
    }]), false);
  });

  it('rejects a missing or empty transfer list', () => {
    assert.equal(hasMerchantUsdtTransfer(undefined), false);
    assert.equal(hasMerchantUsdtTransfer([]), false);
  });
});
