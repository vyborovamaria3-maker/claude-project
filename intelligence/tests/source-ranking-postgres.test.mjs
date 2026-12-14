import {socialSnapshots} from "../scripts/unified-rating.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { sourceReport } from "../scripts/source-ranking-report.mjs";

const url=process.env.INTELLIGENCE_TEST_DB_URL;
test("rank native X and TG samples with the same market snapshots in PostgreSQL", {skip:!url}, async()=>{
  const client=new pg.Client({connectionString:url});
  await client.connect();
  try {
    await client.query("BEGIN");
    // Temporary tables shadow native names. This test never needs collector connections.
    await client.query(`
      CREATE TEMP TABLE tg_sources(id bigint, peer_id text, title text);
      CREATE TEMP TABLE tg_messages(source_id bigint,message_id bigint,posted_at timestamptz,
        collected_at timestamptz,deleted_at timestamptz,forward_message_id bigint,forward_date timestamptz,
        forward_from_name text,views integer,forwards integer,replies integer);
      CREATE TEMP TABLE tg_message_links(source_id bigint,message_id bigint,kind text,orphaned boolean);
      CREATE TEMP TABLE tg_token_mentions(source_id bigint,message_id bigint,chain_id text,mint text,
        analysis_version smallint,mention_type text,resolution_status text,orphaned boolean,
        message_date timestamptz,observed_at timestamptz);
      CREATE TEMP TABLE tg_token_market_snapshots(chain_id text,mint text,observed_at timestamptz,
        price_usd numeric,liquidity_usd numeric,provider text,data_quality text,raw_payload jsonb);
      CREATE TEMP TABLE archive_users(id text,profile jsonb,received_at timestamptz);
      CREATE TEMP TABLE archive_posts(id text,author_id text,author_handle text,posted_at timestamptz,first_received_at timestamptz,text text);
      CREATE TEMP TABLE archive_token_links(post_id text,mint text,method text);
      CREATE TEMP TABLE archive_edges(post_id text,target_id text,kind text);
      CREATE TEMP TABLE archive_metrics(post_id text,views bigint,likes bigint,reposts bigint,
        received_at timestamptz,metrics_observed_at timestamptz,source_id text,snapshot_key text);

      CREATE TEMP TABLE fixture AS
        SELECT n,repeat('1',31)||substr('23456789ABCDEFGHJKLMNPQRSTUVWXYZ',n,1) AS mint,
          timestamptz '2026-11-01 00:00Z'+n*interval '1 minute' AS t
        FROM generate_series(1,25) n;
      INSERT INTO tg_sources VALUES (1,'-100123','Channel A'),(2,'-100456','Channel B');
      INSERT INTO tg_messages
        SELECT id,n,t,t+interval '70 hours',CASE WHEN n=25 THEN t END,
          CASE WHEN n=21 THEN 12 END,NULL,NULL,1000,10,2 FROM fixture CROSS JOIN tg_sources;
      INSERT INTO tg_token_mentions
        SELECT id,n,'solana-mainnet',mint,5,'mint','confirmed',false,t,t+interval '30 seconds'
        FROM fixture CROSS JOIN tg_sources;
      -- A later original must not replace the first known forward.
      INSERT INTO tg_messages SELECT 1,101,t+interval '1 minute',t+interval '70 hours',
        NULL,NULL,NULL,NULL,1000,10,2 FROM fixture WHERE n=21;
      INSERT INTO tg_token_mentions SELECT 1,101,'solana-mainnet',mint,5,'mint','confirmed',false,
        t+interval '1 minute',t+interval '1 minute' FROM fixture WHERE n=21;

      INSERT INTO archive_users SELECT v.id,jsonb_build_object('created_at','2020-01-01T00:00:00Z',
        'public_metrics',jsonb_build_object('followers_count',1000,'following_count',50,'tweet_count',3000,'listed_count',20)),
        timestamptz '2026-11-03 00:00Z' FROM (VALUES ('9007199254740992'),('9007199254740993')) AS v(id);
      INSERT INTO archive_posts SELECT id||n,id,'shared_alias',t,t+interval '30 seconds',
        CASE WHEN n=25 THEN 'removed address' ELSE 'post '||mint END FROM fixture CROSS JOIN archive_users;
      INSERT INTO archive_token_links SELECT id||n,mint,'address_literal' FROM fixture CROSS JOIN archive_users;
      INSERT INTO archive_edges SELECT id||'21','123','retweeted' FROM archive_users;
      INSERT INTO archive_metrics SELECT id,500,20,4,posted_at+interval '1 hour',
        posted_at+interval '70 hours','fixture','sample' FROM archive_posts;

      -- n=22 only has a different exit pool. n=23 has a pre-publication entry.
      -- n=24 is an explicit loss. No missing price can be replaced by zero.
      INSERT INTO tg_token_market_snapshots
        SELECT 'solana-mainnet',mint,
           CASE WHEN exit_sample THEN t+interval '24 hours'
             WHEN n=23 THEN t-interval '1 second' ELSE t END,
           CASE WHEN NOT exit_sample THEN 10 WHEN n=24 THEN 4 ELSE 12 END,
           100000,'dexscreener','observed',
           jsonb_build_object('baseToken',jsonb_build_object('address',mint),
             'pairAddress',CASE WHEN exit_sample AND n=22 THEN 'other' ELSE 'same' END)
        FROM fixture CROSS JOIN (VALUES (true),(false)) AS sample(exit_sample);
      -- Pre-publication measurements must not use the entry snapshot or another pair.
      INSERT INTO tg_token_market_snapshots
        SELECT 'solana-mainnet',mint,t+delta*interval '1 minute',
          CASE WHEN delta=-60 AND n=1 THEN 5 WHEN delta=-1 AND n=1 THEN 8
            WHEN delta=15 THEN 11 WHEN delta=60 AND n=1 THEN 7 WHEN delta=60 THEN 12
            WHEN delta=-2 THEN 100 ELSE 10 END,
          100000,'dexscreener','observed',
          jsonb_build_object('baseToken',jsonb_build_object('address',mint),
            'pairAddress',CASE WHEN delta=-2 OR (n=22 AND delta=60) THEN 'other' ELSE 'same' END)
        FROM fixture CROSS JOIN (VALUES (-60),(-2),(-1),(15),(60)) AS point(delta);
    `);
    const now=Date.parse("2026-11-04T00:00:00Z");
    for(const platform of ["tg","x"]){
      const report=await sourceReport(platform,client,client,now);
      assert.equal(report.total,2);
      assert.equal(report.ranked,2);
      for(const source of report.sources){
        assert.equal(source.firstMentions,24);
        assert.equal(source.excludedForwards,1);
        assert.equal(source.matured,23);
        assert.equal(source.evaluated,21);
        assert.equal(source.severeLosses,1);
        assert.equal(source.medianLiquidityUsd,100000);
        assert.equal(source.comparableTokens,23);
        assert.equal(source.rank,1);
        assert.equal(source.timing.rank,1);
        assert.equal(source.timing.after15m.evaluated,22);
        assert.equal(source.timing.after1h.evaluated,21);
        assert.equal(source.timing.after24h.evaluated,source.evaluated);
        assert.equal(source.timing.paired,21);
        assert.equal(source.timing.score,95.24);
        assert.equal(source.timing.reversals,1);
        assert.ok(Math.abs(source.timing.examples[0].beforePct-60)<1e-8);
        assert.ok(source.audience.score>0 && source.audience.score<=100);
        assert.equal(source.audience.coverage,1);
        assert.ok(source.audience.observationAgeMinutes>=0 && source.audience.observationAgeMinutes<48*60);
        assert.ok(source.audience.medianViews>0);
        assert.ok(source.audience.madViews!==null);
        assert.equal(source.audience.organicFollowersEstimate!==null,platform==="x");
        if (platform==="x") {
          assert.equal(source.label,"@shared_alias");
          assert.equal(source.audience.method,"x_aqs_v4_proxy");
          assert.ok(source.audience.accountAgeDays>2000);
        } else {
          assert.equal(source.audience.method,"tg_engagement_proxy_v2");
          assert.equal(source.audience.medianForwardRate,0.01);
          assert.equal(source.audience.medianReplyRate,0.002);
          assert.equal(source.audience.accountAgeDays,null);
        }
      }
    }
    // Move the missing-exit mint into the capture window. Reposts remain excluded.
    await client.query(`
      UPDATE tg_token_mentions SET message_date='2026-11-03 23:57Z',
        observed_at='2026-11-03 23:58Z' WHERE message_id IN (21,22);
      UPDATE archive_posts SET posted_at='2026-11-03 23:57Z',
        first_received_at='2026-11-03 23:58Z' WHERE substring(id from 17) IN ('21','22');
    `);
    for(const platform of ["tg","x"]){
      const report=await sourceReport(platform,client,client,now,new Map(),true);
      const rows=socialSnapshots([report],now,now+1000);
      assert.equal(rows.length,2);
      assert.equal(new Set(rows.map(r=>r.source)).size,2);
      assert.ok(rows.every(r=>r.timingScore===95.24 && r.source.startsWith(platform+":")));
    }
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
});
