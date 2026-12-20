// Shared by the production queries and fixture-based regression tests.
export const MARKET_TRADE_AGGREGATE_SQL = `WITH migrated_mints AS (
  SELECT DISTINCT mint FROM market_events WHERE kind = 'migration' AND mint IS NOT NULL
)
SELECT
  COALESCE(SUM(t.amount_sol), 0) AS totalVolumeSol,
  COUNT(DISTINCT t.trader) AS totalTraders,
  COUNT(DISTINCT t.mint) AS activeTokens,
  COALESCE(SUM(CASE WHEN t.mint IS NOT NULL AND m.mint IS NULL THEN t.amount_sol END), 0) AS beforeMigrationVolumeSol,
  COALESCE(SUM(CASE WHEN m.mint IS NOT NULL THEN t.amount_sol END), 0) AS afterMigrationVolumeSol,
  COUNT(DISTINCT CASE WHEN t.mint IS NOT NULL AND m.mint IS NULL THEN t.trader END) AS beforeMigrationTraders,
  COUNT(DISTINCT CASE WHEN m.mint IS NOT NULL THEN t.trader END) AS afterMigrationTraders
FROM market_events t
LEFT JOIN migrated_mints m ON m.mint = t.mint
WHERE t.kind = 'trade' AND t.observed_at >= ?`;

export const SOCIAL_TOTALS_SQL = `SELECT
  COUNT(CASE WHEN subject_type = 'account' THEN 1 END) AS totalAccounts,
  COUNT(CASE WHEN subject_type = 'community' THEN 1 END) AS totalCommunities,
  COUNT(CASE WHEN subject_type = 'account' AND contract_address IS NOT NULL AND contract_address != '' THEN 1 END) AS accountsWithContracts,
  COUNT(CASE WHEN subject_type = 'account' AND is_memecoin = 1 THEN 1 END) AS memecoinAccounts,
  COUNT(CASE WHEN mentions_pumpfun = 1 THEN 1 END) AS pumpfunMentions,
  COUNT(DISTINCT CASE WHEN contract_address IS NOT NULL AND contract_address != '' THEN contract_address END) AS contractsFound,
  COUNT(CASE WHEN account_created_at >= ? THEN 1 END) AS createdToday,
  COUNT(CASE WHEN account_created_at >= ? THEN 1 END) AS created7d,
  COUNT(CASE WHEN account_created_at >= ? THEN 1 END) AS created30d,
  COUNT(CASE WHEN account_created_at >= ? THEN 1 END) AS created365d,
  COUNT(CASE WHEN discovered_at >= ? THEN 1 END) AS discoveredToday,
  COUNT(CASE WHEN discovered_at >= ? THEN 1 END) AS discovered7d
FROM twitter_social_discoveries`;

// Both tables exist before this idempotent additive schema fragment is applied.
export const OVERVIEW_TIME_RANGE_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS idx_wallet_stats_first_seen
    ON wallet_stats(first_seen) WHERE first_seen IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_market_events_observed_at
    ON market_events(observed_at DESC);
`;
