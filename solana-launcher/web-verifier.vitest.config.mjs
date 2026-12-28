import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const deps=process.env.EXISTING_LAUNCHER || require("node:url").fileURLToPath(new URL(".", import.meta.url));
export default {resolve:{alias:{"@solana/web3.js":require.resolve("@solana/web3.js",{paths:[deps]})}},test:{environment:"node",include:["lib/telegram/solana-pay.test.ts","lib/telegram/web-subscription-verifier.test.ts"],fileParallelism:false,maxWorkers:1,cache:false}};
