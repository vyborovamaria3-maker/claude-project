import pg from 'pg';
import Database from 'better-sqlite3';
import {createBudgetedAiGateway} from './ai-runtime.mjs';
import {registerModel} from '../dist/index.js';
import {requiredEnv} from './etl-connections.mjs';
import {analyzeTokenOnDemand,TOKEN_OUTPUT_TOKENS} from './token-analysis.mjs';
export async function createTokenRequestRuntime(env=process.env){
 if(env.INTELLIGENCE_AI_ON_DEMAND_ENABLED!=='true')return null;
 const definitions=JSON.parse(requiredEnv('INTELLIGENCE_AI_MODELS_JSON',env));
 const model=definitions.find(m=>m.task==='explanation'&&m.modelId===env.INTELLIGENCE_AI_TOKEN_MODEL_ID);
 if(!model)throw new Error('token_ai_model_configuration_required');
 // Apply the wider default only to the selected request-only provider.
 // Never override a configured spending or context limit.
 const providers=JSON.parse(requiredEnv('AI_PROVIDERS_JSON',env));
 const provider=providers.find(item=>item.id===model.provider);
 if(!provider)throw new Error('token_ai_provider_configuration_required');
 if(provider.maxOutputTokens!=null&&provider.maxOutputTokens<TOKEN_OUTPUT_TOKENS)
  throw new Error('token_ai_max_output_tokens_below_'+TOKEN_OUTPUT_TOKENS);
 provider.maxInputChars??=40_000;
 const gatewayEnv={...env,AI_PROVIDERS_JSON:JSON.stringify(providers)};
 const resources=[];let chain;
 try{
  const destination=new pg.Pool({connectionString:requiredEnv('INTELLIGENCE_AI_DATABASE_URL',env),max:2,connectionTimeoutMillis:30000,statement_timeout:120000});resources.push(destination);
  // Request clients hold token advisory locks while invoking AI. Budget
  // transactions need their own pool or two concurrent requests deadlock.
  let budgetDestination=destination;
  if(env.INTELLIGENCE_AI_SHARED_BUDGET_ENABLED==='true'){
   budgetDestination=new pg.Pool({connectionString:requiredEnv('INTELLIGENCE_AI_DATABASE_URL',env),max:2,connectionTimeoutMillis:30000,statement_timeout:30000});resources.push(budgetDestination);
   const ready=(await budgetDestination.query("SELECT to_regclass('ai_daily_budgets') IS NOT NULL AS ready")).rows[0]?.ready;
   if(!ready)throw new Error('ai_migration_012_required');
  }
  const gateway=createBudgetedAiGateway(budgetDestination,gatewayEnv);
  const sources={};
  for(const name of ['x','tg']){
   const pool=new pg.Pool({connectionString:requiredEnv(name==='x'?'X_SOURCE_DATABASE_URL':'TG_SOURCE_DATABASE_URL',env),max:1,connectionTimeoutMillis:30000,statement_timeout:60000,query_timeout:65000,options:'-c default_transaction_read_only=on'});resources.push(pool);sources[name]=pool;
  }
  chain=new Database(requiredEnv('SOLANA_TRADE_DB_PATH',env),{readonly:true,fileMustExist:true,timeout:5000});sources.chain=chain;
  const ready=(await destination.query("SELECT to_regclass('token_ai_requests') IS NOT NULL AS ready")).rows[0]?.ready;
  if(!ready)throw new Error('token_ai_migration_016_required');
  await registerModel(destination,{...model,status:'active'});
  return {analyze:tokenId=>analyzeTokenOnDemand({destination,sources,gateway,modelId:model.modelId,tokenId}),
   close:async()=>{chain.close();await Promise.all(resources.map(pool=>pool.end()));}};
 }catch(error){chain?.close();await Promise.all(resources.map(pool=>pool.end()));throw error;}
}
