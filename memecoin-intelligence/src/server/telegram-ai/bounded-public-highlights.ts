export type TelegramScope = {state:'checked_subset'|'partial_subset';checked:number;configured:number;matches:number};
export type XScope = {state:'unavailable';exact:null;context:null;other:null;truncated:null}|{state:'empty'|'sample';exact:number;context:number;other:number;truncated:boolean};
export type PublicScope={v:1;tg:TelegramScope|null;x:XScope|null};
import type { TelegramAnalysisContext } from './schemas.js';
type Feature = NonNullable<TelegramAnalysisContext['intelligenceSnapshot']>['features'][number];
const keys=(x: unknown, ks: string[])=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===ks.slice().sort().join(',');
const integer=(x: number,max: number)=>Number.isInteger(x)&&x>=0&&x<=max;
const invalid=()=>Object.assign(Error('ai_partial_chain_input_invalid'),{code:'ai_partial_chain_input_invalid'});
const validTelegram=(t: TelegramScope|null)=>t===null || keys(t,['state','checked','configured','matches'])&&['checked_subset','partial_subset'].includes(t.state)&&integer(t.configured,4)&&t.configured>0&&integer(t.checked,t.configured)&&t.checked>0&&(t.state!=='checked_subset'||t.checked===t.configured)&&integer(t.matches,t.checked*5);
const validX=(x: XScope|null)=>x===null||keys(x,['state','exact','context','other','truncated'])&&['unavailable','empty','sample'].includes(x.state)&&(x.state==='unavailable'?x.exact===null&&x.context===null&&x.other===null&&x.truncated===null:integer(x.exact,3)&&integer(x.context,3)&&integer(x.other,3)&&x.exact+x.context+x.other<=3&&typeof x.truncated==='boolean'&&(x.state!=='empty'||x.exact+x.context+x.other===0&&!x.truncated)&&(x.state!=='sample'||x.exact+x.context+x.other>0));
export function readPublicScope(features: Feature[]): PublicScope|null{
 const fs=features.filter(v=>typeof v?.key==='string'&&v.key.startsWith('local.public.'));
 if(!fs.length)return null;if(fs.length!==1||fs[0].key!=='local.public.selection.v1'||fs[0].missing!==false||fs[0].source!=='derived'||typeof fs[0].value!=='string'||fs[0].value.length>512)throw invalid();
 let v: PublicScope;try{v=JSON.parse(fs[0].value);}catch{throw invalid();}
 if(!keys(v,['v','tg','x'])||v.v!==1||!validTelegram(v.tg)||!validX(v.x)||v.tg===null&&v.x===null)throw invalid();
 return v;
}
export function rankableScope(v: PublicScope|null|undefined){return v?[...(v.tg?['telegram_scope']:[]),...(v.x?['x_archive_scope']:[])]:[];}
export function publicScopeSummary(v: PublicScope|null|undefined){
 const lines=[];
 if(v?.tg)lines.push('Telegram: в проверенных публичных каналах ('+v.tg.checked+' из '+v.tg.configured+') найдено точных публичных упоминаний: '+v.tg.matches+'. Это результат ограниченной проверки, не всего Telegram.');
 if(v?.x)lines.push(v.x.state==='unavailable'?'X: архив недоступен. Это не ноль упоминаний.':v.x.state==='empty'?'X: в запрошенном локальном архиве связей не найдено; активность во всём X неизвестна.':'X: среди показанных архивных ссылок буквальных совпадений: '+v.x.exact+', контекстных связей: '+v.x.context+', непроверенных: '+v.x.other+'. Контекстная связь не подтверждает упоминание контракта; это не live-проверка X.');
 return lines;
}
