import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ANALYSIS_VERSION, extractLinks } from "../../src/analytics/extract.js";
import { SOLANA_CHAIN_ID, syncMessageTokenCandidates } from "../../src/analytics/token-intelligence.js";

test("PostgreSQL: edits reconcile ticker counts, ambiguity, dates and copy pairs", {
  skip: !process.env.DATABASE_URL,
}, async () => {
  const {pool,migrate} = await import("../../src/db.js");
  await migrate();
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    const suffix = randomUUID().replaceAll("-","").slice(0,8).toUpperCase();
    const ticker = "Z" + suffix;
    const source = (await tx.query<{id:string}>(
      "INSERT INTO tg_sources(identifier) VALUES ($1) RETURNING id::text", ["token_batch_" + suffix],
    )).rows[0].id;
    const mint = "So11111111111111111111111111111111111111112";
    const second = "11111111111111111111111111111111";
    await tx.query("INSERT INTO tg_tokens(chain_id,mint) VALUES($1,$2),($1,$3) ON CONFLICT DO NOTHING",
      [SOLANA_CHAIN_ID, mint, second]);
    const confirm = (key:string) => tx.query(
      "INSERT INTO tg_ticker_registry(ticker,chain_id,mint,resolution_status,confidence) VALUES($1,$2,$3,'confirmed',1)",
      [ticker, SOLANA_CHAIN_ID, key]);
    await confirm(mint);
    const save = async (id:number, message:string, date=1700000000) => {
      await tx.query(`INSERT INTO tg_messages(source_id,message_id,text,posted_at)
        VALUES($1,$2,$3,to_timestamp($4)) ON CONFLICT(source_id,message_id)
        DO UPDATE SET text=EXCLUDED.text,posted_at=EXCLUDED.posted_at`, [source,id,message,date]);
      const row = {id,message,date};
      await syncMessageTokenCandidates(tx, source, row, extractLinks(row));
    };
    const count = async () => Number((await tx.query(
      "SELECT evidence_count FROM tg_ticker_registry WHERE chain_id=$1 AND ticker=$2 AND mint IS NULL",
      [SOLANA_CHAIN_ID,ticker])).rows[0].evidence_count);
    const mention = async () => (await tx.query<{orphaned:boolean;message_date:Date}>(
      `SELECT orphaned,message_date FROM tg_token_mentions WHERE source_id=$1 AND message_id=10
       AND mint=$2 AND analysis_version=$3 AND mention_type='ticker'`, [source,mint,ANALYSIS_VERSION])).rows[0];
    const text = "Repeated message for exact cluster testing " + suffix + " $" + ticker;
    await save(10,text);
    await save(2,text);
    await save(10,text);
    assert.equal(await count(),2);
    assert.equal((await mention()).orphaned,false);
    const pairs = await tx.query("SELECT message_a::text,message_b::text FROM tg_message_similarity WHERE source_a=$1 AND source_b=$1",[source]);
    assert.deepEqual(pairs.rows,[{message_a:"2",message_b:"10"}]);
    await confirm(second);
    await save(10,text);
    assert.equal((await mention()).orphaned,true);
    await save(10,text + " " + mint,1700000100);
    const restored = await mention();
    assert.equal(restored.orphaned,false);
    assert.equal(restored.message_date.getTime(),1700000100000);
    await save(10,"ticker removed");
    assert.equal(await count(),1);
    assert.equal((await mention()).orphaned,true);
    await save(2,"also removed");
    assert.equal(await count(),0);
  } finally {
    try { await tx.query("ROLLBACK"); } finally { tx.release(); await pool.end(); }
  }
});
