import "dotenv/config";
import { getPool } from "../lib/trade/pg";
import { emitXAuthorScamRatioObservations } from "../src/collector/persistence/social-metric-outbox";

/**
 * Explicit, bounded offline producer. Requires both X_INTELLIGENCE_OUTBOX_ENABLED
 * and X_INTELLIGENCE_AUTHOR_METRICS_ENABLED; never called by the live collector.
 */
async function main(): Promise<void> {
  if (process.env.X_INTELLIGENCE_OUTBOX_ENABLED !== "true" ||
      process.env.X_INTELLIGENCE_AUTHOR_METRICS_ENABLED !== "true") {
    throw new Error("X author metric producer requires both explicit opt-in flags");
  }
  const pool=getPool();
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout='15000ms'");
    const readiness=await client.query<{ready:boolean}>(
      "SELECT to_regclass('twitter_tweets') IS NOT NULL AND "+
      "to_regclass('tweet_toxicity') IS NOT NULL AND "+
      "to_regclass('outbox_events') IS NOT NULL AS ready",
    );
    if(readiness.rows[0]?.ready!==true)
      throw new Error("X author metric source migrations required (tweet author IDs, toxicity and outbox)");
    const emitted=await emitXAuthorScamRatioObservations(client,{
      windowDays:30,minSample:10,threshold:0.7,asOf:new Date(),
    });
    await client.query("COMMIT");
    process.stdout.write("X author/day scam heuristic observations emitted: "+emitted+"\n");
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(error=>{
  process.stderr.write((error instanceof Error?error.message:String(error))+"\n");
  process.exitCode=1;
});
