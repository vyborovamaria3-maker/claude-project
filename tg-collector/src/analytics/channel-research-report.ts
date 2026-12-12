import "dotenv/config";
import { pool } from "../db.js";
import { queryTelegramCitations } from "./x-citations.js";
import { queryChannelCohort, queryComparison } from "./channel-research.js";

async function main(){
  const sourceId=process.argv.find(arg=>arg.startsWith("--source-id="))?.slice("--source-id=".length);
  if(!sourceId)throw new Error("Use --source-id=<tg_sources.id>");
  const peer=process.argv.find(arg=>arg.startsWith("--compare-source-id="))?.slice("--compare-source-id=".length);
  const mint=process.argv.find(arg=>arg.startsWith("--x-mint="))?.slice("--x-mint=".length);
  // Read-only, no migrations or production updates.
  const client=await pool.connect();
  try{
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const result=await queryChannelCohort(client,sourceId);
    const comparison=peer===undefined ? undefined : await queryComparison(client,sourceId,peer);
    const telegramCitations=mint===undefined ? undefined : await queryTelegramCitations(client,sourceId,mint);
    await client.query("COMMIT");
    console.log(JSON.stringify({...result,comparison,telegramCitations},null,2));
  }catch(error){
    await client.query("ROLLBACK");
    throw error;
  }finally{client.release();}
}
main().catch(error=>{console.error(error instanceof Error?error.message:String(error));process.exitCode=1;}).finally(()=>pool.end());
