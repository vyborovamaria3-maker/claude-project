"use client";
import {useEffect,useState} from "react";
import {TabLoading,TabError,TabEmpty,shortAddr,fmtNum} from "./_shared";
import {validAddress,finite,displayAmount} from "@/lib/trade/blockchain-profile-model";

interface Holder {address:string;tokenAccount:string;amount:number;pct:number;ownerResolved?:boolean;}
interface HoldersResponse {holders:Holder[];totalSupply:number|null;totalHolderCount?:number|null;coverage?:string;complete?:boolean;available?:boolean;sampleAccountCount?:number;resolvedAccountCount?:number;error?:string;}
function validRow(h:Holder){return !!h&&validAddress(h.address)&&validAddress(h.tokenAccount)&&finite(h.amount)&&h.amount>=0&&finite(h.pct)&&h.pct>=0&&h.pct<=100;}
export default function HoldersTab({mint}:{mint:string}){
 const [data,setData]=useState<HoldersResponse|null>(null),[err,setErr]=useState<string|null>(null),[loading,setLoading]=useState(true);
 useEffect(()=>{if(!mint)return;setData(null);setErr(null);setLoading(true);const ctrl=new AbortController();
 fetch("/api/token-holders?mint="+encodeURIComponent(mint),{credentials:"include",cache:"no-store",signal:ctrl.signal})
 .then(async r=>{const j=await r.json();if(!r.ok||j.error)throw Error();if(!Array.isArray(j.holders)||j.holders.length>100||j.holders.some((h:Holder)=>!validRow(h)))throw Error();return j as HoldersResponse;})
 .then(j=>{if(!ctrl.signal.aborted)setData(j);}).catch(()=>{if(!ctrl.signal.aborted)setErr("Данные о владельцах недоступны.");}).finally(()=>{if(!ctrl.signal.aborted)setLoading(false);});return()=>ctrl.abort();},[mint]);
 if(loading)return <TabLoading/>;
 if(err)return <TabError message={err}/>;
 if(!data)return <TabEmpty/>;
 const resolved=data.coverage==="top-token-accounts-only";
 const supply=finite(data.totalSupply)&&data.totalSupply>0?data.totalSupply:null;
 const localProof=resolved&&data.available===true&&data.holders.every(h=>h.ownerResolved===true)&&new Set(data.holders.map(h=>h.address)).size===data.holders.length;
 const sorted=[...data.holders].sort((a,b)=>b.pct-a.pct);
 const sum=(n:number)=>sorted.length>=n?sorted.slice(0,n).reduce((a,h)=>a+h.pct,0):null;
 const hasConcentration=localProof&&sorted.length>0&&sorted.reduce((a,h)=>a+h.pct,0)<=100.000001;
 return <section className="space-y-3 rounded-xl border border-bg-border bg-bg-card/60 p-4 text-xs" data-tag="trade.analysis.holder-evidence">
 <div className="flex flex-wrap justify-between items-center gap-2"><h2 className="text-sm font-semibold">Держатели и концентрация</h2><span className="rounded border border-bg-border p-1 text-[11px] text-content-muted">Охват {resolved?"крупнейших счетов":"источника"}</span></div>
 {resolved?<p role="note" className="text-content-muted">Владельцы разрешены для {data.resolvedAccountCount??"—"} из {data.sampleAccountCount??"—"} токен-счетов. Доли объединяют только найденные счета, не весь баланс владельца. Полный список и точное число владельцев неизвестны.</p>:<p role="note" className="text-content-muted">Данные провайдера; охват и полнота владельцев не подтверждены. Адрес может быть токен-счётом, а не кошельком.</p>}
 <p className="text-content-muted">Предложение: {supply===null?"неизвестно":displayAmount(supply)}. LP/пулы не классифицированы источником, не считать крупнейший адрес частным китом.</p>
 {hasConcentration&&<div className="grid gap-2 sm:grid-cols-3">{[1,5,10].map(n=><div key={n} className="rounded-lg border border-bg-border p-3"><span className="text-content-muted">Top {n} наблюдаемых владельцев</span><p className="text-lg font-semibold">{sum(n)===null?"—":displayAmount(sum(n),2)+"%"}</p><p className="text-content-muted text-[11px]">Только в найденных счетах</p></div>)}</div>}
 {data.available===false||sorted.length===0?<p className="rounded-lg border border-bg-border p-3 text-content-muted">Нет доступных подтверждённых владельцев. Это не означает, что токен не имеет держателей.</p>:<div className="overflow-x-auto"><table className="w-full text-xs text-left"><thead><tr className="text-content-muted border-b border-bg-border"><th className="py-2 px-2">#</th><th>{localProof?"Найденный владелец":"Адрес источника"}</th><th>Токены</th><th>Доля предложения</th><th>Роль</th></tr></thead><tbody>{sorted.map((h,i)=><tr key={h.address+":"+h.tokenAccount} className="border-b border-bg-border"><td className="px-2 py-2">{i+1}</td><td><a href={"https://solscan.io/account/"+h.address} target="_blank" rel="noopener noreferrer" title={h.address} className="text-primary underline">{shortAddr(h.address,6,6)}</a></td><td>{fmtNum(h.amount)}</td><td><b>{h.pct.toFixed(2)}%</b><div className="mt-1 h-1 rounded bg-bg-border overflow-hidden"><div className="h-full bg-primary" style={{width:h.pct+"%"}}/></div></td><td className="text-content-muted">LP/личный: неизвестно</td></tr>)}</tbody></table></div>}
 </section>;
}
