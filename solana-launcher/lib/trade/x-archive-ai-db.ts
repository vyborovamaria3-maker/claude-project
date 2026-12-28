import "server-only";
import { Pool } from "pg";
import { PublicKey } from "@solana/web3.js";
import { readXArchive } from "./x-archive-evidence.mjs";
import { X_ARCHIVE_MAX_RECEIPTS, projectArchive } from "./x-archive-capsule.mjs";

// A separate, lazy <=1 read-only connection for explicit report requests. Never invokes a collector.
let pool: Pool | undefined;
export async function readXArchiveForGraph(mint: string) {
  if(new PublicKey(mint).toBase58()!==mint)throw Error("invalid_mint");
  const connectionString = process.env.X_HISTORY_READ_DATABASE_URL?.trim();
  if (!connectionString) return projectArchive(null,mint);
  try {
    if (!pool) {
      pool = new Pool({ connectionString, max:1, connectionTimeoutMillis:1500, idleTimeoutMillis:1500,
        statement_timeout:1500, query_timeout:2000, options:"-c default_transaction_read_only=on" });
      pool.on("error",()=>{});
    }
    const p=pool;
    return projectArchive(await readXArchive({query:(sql:string,args:unknown[])=>p.query(sql,args)},mint,X_ARCHIVE_MAX_RECEIPTS),mint);
  } catch { return projectArchive(null,mint); }
}
