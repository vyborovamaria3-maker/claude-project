import { config } from '../config';

export interface TokenTransfer {
  mint: string;
  toUserAccount: string;
  fromUserAccount: string;
  tokenAmount: number;
}

/**
 * Helius is only a notification source. Its floating-point tokenAmount is not
 * payment evidence; the finalized RPC verifier checks the exact raw-unit delta.
 */
export function hasMerchantUsdtTransfer(transfers: TokenTransfer[] | undefined): boolean {
  return Boolean(transfers?.some(
    (transfer) =>
      transfer.mint === config.usdtMint &&
      transfer.toUserAccount === config.merchantWallet
  ));
}
