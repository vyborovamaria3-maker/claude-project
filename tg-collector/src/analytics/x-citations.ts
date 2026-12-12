import type { PoolClient } from "pg";
import { ANALYSIS_VERSION } from "./extract.js";
import { isSolanaAddress } from "./normalize.js";

// Match visible status URLs only. Never follow links or use a handle as identity.
export function linkedStatuses(text: string): string[] {
  const ids = new Set<string>();
  const status = /(?:^|[\s(<\["'«])https?:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\/(?:[a-z0-9_]{1,15}\/status|i\/web\/status)\/([1-9]\d{0,24})(?:\/(?:photo|video)\/\d+)?\/?(?=$|[?#\s)\]>"'»]|[.,!;:](?:\s|$))/gi;
  for (const match of text.matchAll(status)) ids.add(match[1]);
  return [...ids];
}

export async function queryTelegramCitations(tx: Pick<PoolClient,"query">, sourceId: string, mint: string) {
  if (!isSolanaAddress(mint)) throw new TypeError("Invalid Solana address");
  const { rows } = await tx.query<{text: string | null}>(`
    SELECT m.text FROM tg_messages m
    WHERE m.source_id=$1::bigint AND m.deleted_at IS NULL
      AND m.posted_at BETWEEN now()-interval '30 days' AND now()
      AND EXISTS (
        SELECT 1 FROM tg_token_mentions tm
        WHERE tm.source_id=m.source_id AND tm.message_id=m.message_id
          AND tm.chain_id='solana-mainnet' AND tm.mint=$2
          AND tm.analysis_version=$3 AND tm.observed_at<=now()
          AND tm.resolution_status='confirmed' AND tm.orphaned=FALSE
      )
    ORDER BY m.posted_at DESC,m.message_id DESC LIMIT 1001`, [sourceId,mint,ANALYSIS_VERSION]);
  const sample = rows.slice(0, 1000);
  const links = sample.map(row => linkedStatuses(row.text ?? "")).filter(ids => ids.length);
  return {
    version: "tg-x-citations-v1", mint, windowDays: 30,
    sampledMessages: sample.length, truncated: rows.length > sample.length,
    // Each array is one message. No Telegram text, authors or peer IDs.
    links,
  };
}
