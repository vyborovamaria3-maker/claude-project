import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { graphPageSql, messageVersionSql, tgAnalysisVersion } from "../lib/tgCollectorQueries.ts";

test("the dashboard targets the current collector without mixing historical revisions", t => {
  const extractor = readFileSync(new URL("../../tg-collector/src/analytics/extract.ts", import.meta.url), "utf8");
  assert.equal(Number(extractor.match(/const ANALYSIS_VERSION = (\d+)/)?.[1]), tgAnalysisVersion);
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE messages (id INTEGER, analysis_version INTEGER);
    INSERT INTO messages VALUES (1,2),(2,3),(3,4),(4,5),(5,5),(6,6);
    CREATE TABLE mentions (id INTEGER, analysis_version INTEGER);
    INSERT INTO mentions VALUES (1,3),(2,3),(3,4),(4,5),(5,4),(5,5),(6,5),(6,6)`);
  const result = db.prepare(`SELECT msg.id, tm.analysis_version AS v
    FROM messages msg JOIN mentions tm USING(id)
    WHERE tm.analysis_version=${messageVersionSql} ORDER BY msg.id`).all();
  assert.deepEqual(result.map(r => [r.id,r.v]), [[1,3],[2,3],[3,4],[4,5],[5,5],[6,6]]);
});

test("graph counts survive an empty page and stable ties across pages", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE tg_sources (id INTEGER, current_username TEXT, identifier TEXT);
    INSERT INTO tg_sources VALUES (2,'new','old'),(10,NULL,'second');
    CREATE TABLE tg_graph_daily_edges (source_id INTEGER, kind TEXT, target_kind TEXT,
      target_key TEXT, evidence_count INTEGER, last_seen TEXT, sample_message_id INTEGER, day INTEGER);
    INSERT INTO tg_graph_daily_edges VALUES
      (2,'mention','handle','a',2,'now',11,100),(2,'mention','handle','a',3,'earlier',9,98),
      (10,'mention','handle','b',5,'now',13,99),(2,'address','solana_address','c',1,'old',2,80)`);
  // Substitute a fixed integer UTC day for the PostgreSQL clock only.
  const sql = graphPageSql.replace("(now() AT TIME ZONE 'UTC')::date - ($2::integer - 1)", "100 - ($2 - 1)");
  const query = db.prepare(sql);
  const page = (source,days,offset) => query.all({$1:source,$2:days,$3:1,$4:offset});
  const first = page(null,7,0)[0];
  assert.deepEqual([first.total,first.source_id,first.identifier,first.strength,first.sample_message_id],
    [2,"2","new",5,"9"]);
  assert.equal(page(null,7,1)[0].source_id,"10");
  assert.equal(page("2",0,0)[0].total,2);
  assert.equal(page("2",7,0)[0].total,1);
  const past = page(null,7,2)[0];
  assert.equal(past.total,2);
  assert.equal(past.source_id,null);
  assert.equal(page("99",7,0)[0].total,0);
});
