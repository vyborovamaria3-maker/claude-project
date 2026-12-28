import type { TelegramMessageInput, TelegramAnalysisContext } from './schemas.js';
import type { PublicScope } from './bounded-public-highlights.js';
type Snapshot = NonNullable<TelegramAnalysisContext['intelligenceSnapshot']>;
type Feature = Snapshot['features'][number];
export type ChainFacts={rows:number;page:number;versions:number;unsupported:number;sol:number;other:number;malformed:number;more:boolean;publicScope?:PublicScope};
import {readPublicScope,rankableScope,publicScopeSummary} from './bounded-public-highlights.js';
// Deliberately separate result contract: do not present incomplete chain observations
// as a multi-source investment/intelligence report. No raw model prose leaves here.
export const HIGHLIGHT_VERSION = 'bounded-chain-highlights-v1';
export const HIGHLIGHT_MAX_OUTPUT = 128;
const ids = Object.freeze(['versions','unclassified','verified_swaps','next_page']);
const isObject=(x: unknown)=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const int=(x: unknown,max:number): x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<=max;
export function isChainOnly(messages: TelegramMessageInput[],context: TelegramAnalysisContext) {
  const s=context?.intelligenceSnapshot, g=s?.graph, raw=s?.rawSummary;
  return Array.isArray(messages)&&messages.length===0&&context?.analysisMode==='full_intelligence'&&context?.analysisRole!=='critic'&&
    s?.version==='partial-chain-ai-v1'&&s.graphVersion==='partial-token-only-v1'&&
    typeof s.mint==='string'&&s.mint===context.tokenAddress&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s.mint)&&
    Array.isArray(s.evidence)&&s.evidence.length===0&&raw?.xPosts===0&&raw?.telegramMessages===0&&raw?.marketAvailable===false&&raw?.chainTruncated===true&&
    Array.isArray(g?.nodes)&&g.nodes.length===1&&g.nodes[0]?.type==='token'&&g.nodes[0]?.id==='token:'+s.mint&&
    Array.isArray(g.edges)&&g.edges.length===0&&raw!==undefined&&(!('originalGraphEdges' in raw)||raw.originalGraphEdges===0)&&
    (!('originalEvidence' in raw)||raw.originalEvidence===0)&&(!('originalGraphNodes' in raw)||raw.originalGraphNodes===1);
}
function inputError(){return Object.assign(new Error('ai_partial_chain_input_invalid'),{code:'ai_partial_chain_input_invalid'});}
export function readChainFacts(messages: TelegramMessageInput[],context: TelegramAnalysisContext): Readonly<ChainFacts>|null {
  if(!isChainOnly(messages,context))return null;
  const s=context.intelligenceSnapshot!, f=s.features;
  if(!Array.isArray(f)||f.length>300)throw inputError();
  const map=new Map<string,Feature>();
  for(const x of f){if(typeof x?.key!=='string')throw inputError();if(!x.key.startsWith('chain.preview.'))continue;
    if(map.has(x.key)||x.source!=='chain')throw inputError();map.set(x.key,x);}
  const v=(k:string)=>{const x=map.get('chain.preview.'+k);if(!x||x.missing!==false)throw inputError();return x.value;};
  const page=v('page_limit'), rows=v('records_read'), versions=v('version1_rows'),unsupported=v('unsupported_rows'),sol=v('verified_sol_swaps'),other=v('verified_other_quote_swaps'),bad=v('malformed_rows'),more=v('has_more');
  if(!int(page,1000)||!page||!int(rows,page)||!rows||!int(versions,rows)||!int(unsupported,rows)||!int(sol,rows)||!int(other,rows)||!int(bad,rows)||sol+other>rows||
      !(more==='yes'||more==='not indicated; completeness remains unknown'))throw inputError();
  const signatures=[...map.entries()].filter(([k])=>/^chain\.preview\.observed_signature_\d+$/.test(k)).map(([,val])=>val);
  const known=new Set();
  for(const f of signatures){if(f.missing!==false||typeof f.value!=='string')throw inputError();
    const m=/^([1-9A-HJ-NP-Za-km-z]{64,100}) \| \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z \| slot (?:unknown|\d+) \| (?:unclassified|verified_sol_swap|verified_other_quote_swap)$/.exec(f.value);
    if(!m||known.has(m[1]))throw inputError();known.add(m[1]);}
  if(!known.size||known.size>rows||known.size>8)throw inputError();
  const social=readPublicScope(f);return Object.freeze({rows,page,versions,unsupported,sol,other,malformed:bad,more:more==='yes',...(social?{publicScope:social}:{})});
}
export function makeHighlightPrompt(facts: Readonly<ChainFacts>): {role:'system'|'user';content:string}[] {
  if(facts.publicScope){
    return [{role:'system',content:'Rank only observations in a bounded Helius page and optional public-source metadata. Reply ONLY with JSON {"highlights":["unclassified"]}; choose 1 to 3 distinct keys from '+[...ids,...rankableScope(facts.publicScope)].join(', ')+'. Telegram counts are exact matches ONLY in checked channels. X archive contextual links are NOT verified textual mentions. Empty is not global absence, unavailable is not zero. No sentiment, people, links, price or forecasts.'},
      {role:'user',content:JSON.stringify({source:'helius_bounded_page_with_public_metadata',rows:facts.rows,limit:facts.page,v1:facts.versions,unclassified:facts.unsupported,verifiedSolSwaps:facts.sol,verifiedOtherQuoteSwaps:facts.other,hasNextPage:facts.more,publicMetadata:facts.publicScope})}];
  }
  return [
    {role:'system',content:'Rank the most informative observations in a PARTIAL on-chain transaction sample. Return ONLY JSON {"highlights":["unclassified","verified_swaps"]}. Select 1–3 distinct keys from: versions, unclassified, verified_swaps, next_page. Never invent keys, numbers, links, or social/market data. No explanatory prose. A zero in this page says nothing about total activity.'},
    {role:'user',content:JSON.stringify({source:'helius_bounded_page',rows:facts.rows,limit:facts.page,v1:facts.versions,unclassified:facts.unsupported,verifiedSolSwaps:facts.sol,verifiedOtherQuoteSwaps:facts.other,hasNextPage:facts.more})}
  ];
}
function responseError(){return Object.assign(new Error('ai_response_validation_failed_no_automatic_retry'),{code:'ai_response_validation_failed_no_automatic_retry'});}
export function decodeHighlights(raw: string,scope:PublicScope|null|undefined=null): string[] {
  if(typeof raw!=='string'||raw.length>65536)throw responseError();
  let s=raw.trim();
  if(/^<think>/i.test(s)){const close=s.toLowerCase().indexOf('</think>');if(close<0)throw responseError();s=s.slice(close+8).trim();}
  const fenced=s.match(/^\x60\x60\x60(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60\x60\x60$/i);if(fenced)s=fenced[1].trim();
  if(s.length>256)throw responseError();let value: {highlights:unknown};try{value=JSON.parse(s);}catch{throw responseError();}
  if(!isObject(value)||Object.keys(value).length!==1||!Object.hasOwn(value,'highlights')||!Array.isArray(value.highlights)||
      value.highlights.length<1||value.highlights.length>3||new Set(value.highlights).size!==value.highlights.length||!value.highlights.every((k: unknown)=>typeof k==='string'&&(ids.includes(k)||rankableScope(scope).includes(k))))throw responseError();
  return value.highlights.slice();
}
export function renderHighlights(facts:Readonly<ChainFacts>,highlights:string[]){
  const valid=decodeHighlights(JSON.stringify({highlights}),facts.publicScope);
  const phrases:Record<string,string>={
    versions:'Транзакций версии 1 в выборке: '+facts.versions+'.',
    unclassified:'Не классифицировано как обмен: '+facts.unsupported+' из '+facts.rows+'.',
    verified_swaps:'Подтверждённых обменов с расчётом в SOL: '+facts.sol+'; в других валютах: '+facts.other+'. Это счёт только по выборке.',
    next_page:facts.more?'У источника есть следующая страница.':'Следующая страница не указана; полнота истории не подтверждена.'
  };
  if(facts.publicScope){
    return {summary:['Выборка Helius: '+facts.rows+' транзакций, лимит '+facts.page+'.',...valid.filter(k=>ids.includes(k)).map(k=>phrases[k]),...publicScopeSummary(facts.publicScope),'Тексты постов, глобальный охват, связи кошельков, PnL и рынок этим отчётом не оценивались.'].join(' '),
      partialChainEvidence:{version:HIGHLIGHT_VERSION,coverage:'partial',highlights:valid,publicMetadataOnly:true}};
  }
  return {summary:['Выборка Helius: '+facts.rows+' транзакций, лимит '+facts.page+'.',...valid.map(k=>phrases[k]),'Это не вся история токена. Данные X, Telegram и рынка в этот отчёт не входили.'].join(' '),
    partialChainEvidence:{version:HIGHLIGHT_VERSION,coverage:'partial',highlights:valid}};
}

