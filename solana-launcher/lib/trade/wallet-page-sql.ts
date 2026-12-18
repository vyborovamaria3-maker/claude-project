// Only token-derived sorting needs a rollup across all candidate wallets.
export function walletPageTokenRollup(sortBy: string) {
  const required = sortBy === "chain_win_rate" || sortBy === "bundle_rows";
  return {
    join: required ? `LEFT JOIN (
      SELECT
        address,
        AVG(CASE WHEN pnl_sol > 0 THEN 1.0 ELSE 0.0 END) AS chain_win_rate,
        SUM(CASE WHEN bundle_id IS NOT NULL THEN 1 ELSE 0 END) AS bundle_rows
      FROM wallet_token_stats
      GROUP BY address
    ) token_rollup ON token_rollup.address = m.wallet` : "",
    winRate: required ? "token_rollup.chain_win_rate" : "NULL",
    bundleRows: required ? "token_rollup.bundle_rows" : "NULL",
    groupBy: required ? "m.wallet, token_rollup.chain_win_rate, token_rollup.bundle_rows" : "m.wallet",
  };
}
