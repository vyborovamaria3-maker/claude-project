import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  addToken, health, listTokens, lookupToken, recordSnapshot, refreshMetadata, removeToken,
  searchMentions, searchStatus, tokenDetail,
} from '@/server/services/analysisService.js';
import { analysisJob, enqueueAnalysis } from '@/server/services/jobService.js';
import { analyzeTelegram, enqueueTelegramAi, telegramAiJob, telegramAiStatus } from '@/server/telegram-ai/service.js';
import { env } from '@/server/config/env.js';
import { installAccessControl } from '@/server/security/accessControl.js';
import { requireRole } from '@/server/security/rbac.js';

const body = (request: any) => request.body ?? {};
// Bounded process-local receipts. An unsuccessful provider attempt is remembered as
// well as a success; duplicate clicks share the same promise instead of retrying.
const localReceipts=new Map<string,{fingerprint:string;promise:ReturnType<typeof analyzeTelegram>;expiresAt:number|null}>();
const localCodes:Record<string,number>={ai_response_validation_failed_no_automatic_retry:502,ai_partial_chain_input_invalid:422,completion_disabled:503,catalog_not_verified:503,local_budget_exhausted:429,invalid_provider_completion:502,provider_model_mismatch:502,provider_completion_unavailable:502,provider_completion_timeout:504,provider_unsupported_output:502,provider_did_not_return_complete_text:502,'Qwen returned an empty completion':502,'response_format unsupported':502,explicit_ai_request_required:403};
export async function registerRoutes(app: FastifyInstance) {
  await installAccessControl(app, {
    rbacEnabled: env.SECURITY_RBAC_ENABLED,
    legacyApiKey: env.INTERNAL_API_KEY,
    adminApiKey: env.INTERNAL_ADMIN_API_KEY,
    userApiKey: env.INTERNAL_USER_API_KEY,
  });

  app.get('/api/health', async () => health());
  app.get('/api/xanalysis/searchStatus', async () => searchStatus());
  app.get('/api/telegram-ai/status', async () => telegramAiStatus());
  app.post('/api/telegram-ai/analyze', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (request,reply) => {
    if(process.env.LOCAL_AI_SINGLE_PASS!=='true') return analyzeTelegram(body(request));
    const receipt=request.headers['x-local-ai-receipt'];
    // Existing installAccessControl verifies the internal API key and attaches an
    // identity. Refuse when access control was not configured, even if a receipt is supplied.
    if(!(request as typeof request & {securityIdentity?:unknown}).securityIdentity||typeof receipt!=='string'||! /^(?:[a-f0-9]{64})$/.test(receipt)) return reply.code(403).send({available:false,code:'explicit_ai_request_required',retryScheduled:false});
    const now=Date.now(); for(const [key,value] of localReceipts){if(value.expiresAt!==null&&value.expiresAt<=now)localReceipts.delete(key);}
    const hash=createHash('sha256').update(JSON.stringify(body(request))).digest('hex');
    const prior=localReceipts.get(receipt);
    if(prior&&prior.fingerprint!==hash)return reply.code(409).send({available:false,code:'ai_receipt_conflict',retryScheduled:false});
    if(!prior&&localReceipts.size>=128)return reply.code(429).send({available:false,code:'ai_receipt_capacity_exhausted',retryScheduled:false});
    const promise=prior?.promise??analyzeTelegram(body(request),receipt);
    if(!prior){
      const entry={fingerprint:hash,promise,expiresAt:null as number|null};
      localReceipts.set(receipt,entry);
      // Do not expire an in-flight call. Retain both success and failure for the
      // full dedupe window after settlement; no automatic retry on timeout/quota.
      const settle=()=>{entry.expiresAt=Date.now()+600_000;};
      void promise.then(settle,settle);
    }
    try{return await promise;}catch(error){
      const e=error as {code?:unknown;message?:unknown;name?:unknown;statusCode?:unknown};
      const code=typeof e?.code==='string'&&Object.hasOwn(localCodes,e.code)?e.code:typeof e?.message==='string'&&Object.hasOwn(localCodes,e.message)?e.message:e?.name==='TimeoutError'||e?.name==='AbortError'?'local_ai_timeout':'ai_provider_unavailable';
      const status=code==='local_ai_timeout'?504:localCodes[code]??502;
      request.log.warn({event:'local_ai_report_unavailable',stage:code,httpStatus:status},'No validated local AI report');
      return reply.code(status).send({available:false,code,error:'No validated AI report. No automatic retry.',retryScheduled:false});
    }
  });
  app.post('/api/telegram-ai/enqueue', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (request) => enqueueTelegramAi(body(request)));
  app.post('/api/telegram-ai/job', async (request) => telegramAiJob(body(request)));
  app.post('/api/xanalysis/searchMentions', async (request) => searchMentions(body(request)));
  app.post('/api/analysis/enqueue', async (request) => enqueueAnalysis(body(request)));
  app.post('/api/analysis/job', async (request) => analysisJob(body(request)));
  app.post('/api/xanalysis/listTokens', async () => listTokens());
  app.post('/api/xanalysis/lookupToken', async (request) => lookupToken(body(request)));
  app.post('/api/xanalysis/getToken', async (request) => tokenDetail(body(request)));
  app.post('/api/xanalysis/addToken', async (request, reply) => {
    if (!requireRole(request, reply, ['admin'], env.SECURITY_RBAC_ENABLED)) return;
    return addToken(body(request));
  });
  app.post('/api/xanalysis/refreshMetadata', async (request, reply) => {
    if (!requireRole(request, reply, ['admin'], env.SECURITY_RBAC_ENABLED)) return;
    return refreshMetadata(body(request));
  });
  app.post('/api/xanalysis/recordMentions', async (request, reply) => {
    if (!requireRole(request, reply, ['admin'], env.SECURITY_RBAC_ENABLED)) return;
    const { tokenId, mentions } = z.object({ tokenId: z.string().uuid(), mentions: z.number().int().min(0) }).parse(body(request));
    return recordSnapshot(tokenId, mentions);
  });
  app.post('/api/xanalysis/removeToken', async (request, reply) => {
    if (!requireRole(request, reply, ['admin'], env.SECURITY_RBAC_ENABLED)) return;
    const { address } = z.object({ address: z.string() }).parse(body(request));
    return removeToken(address);
  });
}
