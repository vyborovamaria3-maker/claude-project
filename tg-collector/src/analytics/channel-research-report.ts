import "dotenv/config";
import { pool } from "../db.js";
import { queryChannelCohort } from "./channel-research.js";

async function main(){
  const sourceId=process.argv.find(arg=>arg.startsWith("--source-id="))?.slice("--source-id=".length);
  if(!sourceId)throw new Error("Use --source-id=<tg_sources.id>");
  // Read-only, no migrations or production updates.
  const client=await pool.connect();
  try{
    await client.query("BEGIN READ ONLY");
    const result=await queryChannelCohort(client,sourceId);
    await client.query("COMMIT");
    console.log(JSON.stringify(result,null,2));
  }catch(error){
    await client.query("ROLLBACK");
    throw error;
  }finally{client.release();}
}
main().catch(error=>{console.error(error instanceof Error?error.message:String(error));process.exitCode=1;}).finally(()=>pool.end());
