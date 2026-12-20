#!/usr/bin/env node
import pg from "pg";
import { getSocialMetricAvailability } from "../dist/index.js";

function parseArgs(argv) {
  const values = {};
  for (let i=0;i<argv.length;i++) {
    const key=argv[i];
    if (!["--from","--to","--as-of"].includes(key) || i+1>=argv.length || values[key]) {
      throw new TypeError("invalid_arguments");
    }
    values[key]=argv[++i];
  }
  if (!values["--from"] || !values["--to"]) throw new TypeError("from_and_to_required");
  return {
    fromDay:values["--from"],
    toDay:values["--to"],
    asOf:values["--as-of"] ?? new Date().toISOString(),
  };
}

async function main() {
  const request=parseArgs(process.argv.slice(2));
  const connectionString=process.env.INTELLIGENCE_DATABASE_URL;
  if (!connectionString) throw new Error("destination_database_required");
  const pool=new pg.Pool({
    connectionString,
    max:1,
    connectionTimeoutMillis:5000,
    statement_timeout:10000,
    application_name:"social-metric-availability-diagnostic",
  });
  try {
    const client=await pool.connect();
    try {
      const rows=await getSocialMetricAvailability({
        query:(text,values)=>client.query(text,values),
      },request);
      console.log(JSON.stringify({
        schemaVersion:"social-metric-availability-v1",
        asOf:new Date(request.asOf).toISOString(),
        fromDay:request.fromDay,
        toDay:request.toDay,
        privacy:"aggregate_counts_only_no_subject_identifiers",
        rows,
      }));
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

main().catch((error)=>{
  const safe=error instanceof TypeError && [
    "invalid_arguments","from_and_to_required",
  ].includes(error.message);
  console.error(safe ? error.message : "social_metric_availability_failed");
  process.exitCode=1;
});
