import { tx } from "../../../lib/trade/pg";
import type { PoolClient } from "pg";
import { metrics } from "../../core/metrics";
import { extractEntities, ExtractedEntity } from "./extractor";

export interface ProcessableTweet {
  tweet_id: string;
  text: string | null;
}

/**
 * Сохраняет сущности твита в существующую таблицу tweet_entities (005_nlp.sql).
 * DELETE + INSERT в одной транзакции: повторный запуск идемпотентен.
 */
export async function saveTweetEntities(tweetId: string, entities: ExtractedEntity[], client?: PoolClient): Promise<number> {
  const now = Date.now();
  const save = async (c: PoolClient) => {
    await c.query("DELETE FROM tweet_entities WHERE tweet_id = $1", [tweetId]);
    if (entities.length === 0) return 0;
    const values: unknown[] = [];
    const placeholders = entities.map((e, i) => {
      const off = i * 6;
      values.push(tweetId, e.type, e.value, e.position, e.confidence, now);
      return `($${off + 1},$${off + 2},$${off + 3},$${off + 4},$${off + 5},$${off + 6})`;
    }).join(",");
    const r = await c.query(
      `INSERT INTO tweet_entities (tweet_id, entity_type, value, position, confidence, extracted_at)
       VALUES ${placeholders}`,
      values
    );
    return r.rowCount ?? 0;
  };
  return client ? save(client) : tx(save);
}

/** twitter_tweets → extractEntities → tweet_entities. Возвращает сохранённые сущности. */
export async function processTweetEntities(tweet: ProcessableTweet, client?: PoolClient): Promise<ExtractedEntity[]> {
  const entities = extractEntities(tweet.text ?? "");
  const saved = await saveTweetEntities(tweet.tweet_id, entities, client);
  metrics.entitiesExtracted += saved;
  return entities;
}

/** Replace the current entity set only for revisions accepted by the tweet UPSERT.
 * The caller deduplicates tweets by id and holds the row locks in this transaction.
 */
export async function replaceCurrentTweetEntities(
  client: PoolClient,
  tweets: readonly { id: string; text: string | null }[],
  writtenIds: ReadonlySet<string>,
): Promise<void> {
  const accepted = tweets.filter(tweet => writtenIds.has(tweet.id));
  if (!accepted.length) return;
  const rows = accepted.flatMap(tweet => extractEntities(tweet.text ?? "").map(entity => ({
    tweet_id: tweet.id, entity_type: entity.type, value: entity.value,
    pos: entity.position, confidence: entity.confidence,
  })));

  // An edit to plain text must clear the old entities even when rows is empty.
  await client.query("DELETE FROM tweet_entities WHERE tweet_id = ANY($1::text[])",
    [accepted.map(tweet => tweet.id)]);
  if (!rows.length) return;
  const result = await client.query(
    `INSERT INTO tweet_entities (tweet_id, entity_type, value, position, confidence, extracted_at)
     SELECT e.tweet_id, e.entity_type, e.value, e.pos, e.confidence, $2::bigint
     FROM jsonb_to_recordset($1::jsonb) AS e(
       tweet_id text, entity_type text, value text, pos integer, confidence numeric
     )`,
    [JSON.stringify(rows), Date.now()],
  );
  metrics.entitiesExtracted += result.rowCount ?? 0;
}
