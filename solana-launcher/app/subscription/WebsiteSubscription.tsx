"use client";
import {useEffect,useRef,useState, type FormEvent} from "react";
import {amount,checkOrder,ID,walletLink,type Currency,type Order,type Settings} from "@/lib/web-subscription-view";

const PATH="/api/v1/web-subscriptions";
const KEY="potapoff.website.subscription-order.v1";
type Saved={id?:string;currency:Currency;key:string};
function saved():Saved|null{try{const v=JSON.parse(sessionStorage.getItem(KEY)||"null");
  return v&&ID.test(v.key)&&(v.currency==="SOL"||v.currency==="USDT")&&(!v.id||ID.test(v.id))?v:null;
}catch{return null}}
function remember(v:Saved|null){try{if(v)sessionStorage.setItem(KEY,JSON.stringify(v));else sessionStorage.removeItem(KEY)}catch{/* private mode */}}
class Problem extends Error{constructor(public code:number,msg:string){super(msg)}}
async function api<T>(where:string,body?:Record<string,unknown>):Promise<T>{
  let r;try{r=await fetch(PATH+where,{method:body?"POST":"GET",cache:"no-store",credentials:"same-origin",
    ...(body?{headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{})});}
  catch{throw new Problem(503,"Связь с кассой прервалась. Если уже отправили средства, не переводите их повторно.")}
  const data=await r.json().catch(()=>({}));
  if(!r.ok){const msg=typeof data.detail==="string"?data.detail:typeof data.error==="string"?data.error:"Запрос не выполнен.";
    throw new Problem(r.status,msg)}
  return data as T;
}
const pane="rounded-2xl border border-bg-border bg-bg-card/95 p-5 sm:p-7";
const btn="rounded-xl border border-primary-border bg-primary/10 px-4 py-2.5 font-semibold text-content transition hover:bg-primary/20 disabled:opacity-45";
export default function WebsiteSubscription(){
 const [settings,setSettings]=useState<Settings|null>(null),[order,setOrder]=useState<Order|null>(null);
 const [mode,setMode]=useState<"loading"|"login"|"ready"|"telegram"|"error">("loading");
 const [busy,setBusy]=useState(false),[status,setStatus]=useState(""),[clock,setClock]=useState(Date.now());
 const [replay,setReplay]=useState<Saved|null>(null);const lock=useRef(false);
 const [login,setLogin]=useState(""),[password,setPassword]=useState("");
 const refresh=async()=>{
  setStatus("");
  if((window as Window&{Telegram?:{WebApp?:{initData?:string}}}).Telegram?.WebApp?.initData||/tgWebAppData=/i.test(location.hash)){setMode("telegram");return}
  try{
   const s=await api<Settings>("/settings");if(s.network!=="solana"||!Array.isArray(s.methods)||
      s.methods.some(m=>m!=="SOL"&&m!=="USDT")||typeof s.live_payments_enabled!=="boolean")throw Error("Некорректные настройки подписки.");
   setSettings(s);setMode("ready");
   const v=saved();setReplay(v);
   const pendingId=s.pending_order_id&&ID.test(s.pending_order_id)?s.pending_order_id:null;
   const lookup=pendingId||v?.id;
   if(lookup){try{const row=checkOrder(await api<Order>("/orders/"+lookup));setOrder(row);
     if(!v||v.id!==row.id){const recovered={id:row.id,currency:row.currency,key:crypto.randomUUID()};remember(recovered);setReplay(recovered)}}
   catch(e){if(e instanceof Problem&&e.code===404){remember(null);setReplay(null);setOrder(null)}else throw e}}
  }catch(e){if(e instanceof Problem&&e.code===401){setMode("login");setOrder(null);setSettings(null)}
    else{setMode("error");setStatus(e instanceof Error?e.message:"Не удалось загрузить кассу.")}}
 };
 useEffect(()=>{void refresh()},[]);
 useEffect(()=>{const t=window.setInterval(()=>setClock(Date.now()),5_000);return()=>window.clearInterval(t)},[]);
 const act=async(fn:()=>Promise<void>)=>{if(lock.current)return;lock.current=true;setBusy(true);setStatus("");
  try{await fn()}catch(e){if(e instanceof Problem&&e.code===401)setMode("login");
   setStatus(e instanceof Error?e.message:"Не удалось завершить действие.")}finally{lock.current=false;setBusy(false)}
 };
 const signin=(e:FormEvent)=>{e.preventDefault();void act(async()=>{try{await api("/renewal-login",{login,password});await refresh()}finally{setPassword("")}})};
 const openOrder=(c:Currency)=>void act(async()=>{
  if(!settings?.methods.includes(c))throw Error("Валюта сейчас выключена.");
  let v=saved()||replay;
  if(v&&v.currency!==c)throw Error("Сначала восстановите предыдущий счёт, чтобы не создавать оплату повторно.");
  if(!v){v={currency:c,key:crypto.randomUUID()};remember(v);setReplay(v)}
  const data=checkOrder(await api<Order>("/orders",{currency:c,idempotency_key:v.key}));
  remember({...v,id:data.id});setReplay({...v,id:data.id});setOrder(data);
 });
 const verify=()=>void act(async()=>{if(!order)return;const data=checkOrder(await api<Order>("/orders/"+order.id+"/verify",{}));setOrder(data);
  if(data.status==="pending")setStatus("Подтверждённый перевод пока не найден. Не отправляйте второй платёж.")});
 const reset=()=>{remember(null);setReplay(null);setOrder(null);setStatus("");void refresh()};
 const pay=order&&settings?.live_payments_enabled?walletLink(order,clock):null;
 const pending=order?.status==="pending",expired=!!(order&&Date.parse(order.expires_at)<=clock);
 return <section className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-7" aria-label="Подписка на сайте">
  <header className={pane}><p className="text-xs uppercase tracking-widest text-content-muted">POTAPoff · Сайт</p>
   <h1 className="mt-2 text-3xl font-semibold">Подписка на 30 дней</h1>
   <p className="mt-2 text-sm text-content-muted">Один платёж, без автосписаний. SOL и USDT (SPL) принимаются только в сети Solana.</p></header>
  {mode==="loading"&&<p role="status">Загружаем настройки…</p>}
  {mode==="telegram"&&<div className={pane}>На этом экране внутри Telegram криптоплатежи недоступны.</div>}
  {mode==="error"&&<div className={pane}><p role="alert">{status||"Касса недоступна."}</p><button className={btn} onClick={()=>void refresh()}>Обновить</button></div>}
  {mode==="login"&&<form className={pane+" grid gap-3"} onSubmit={signin}>
    <h2 className="text-lg font-semibold">Вход для продления</h2><p className="text-sm text-content-muted">Подходит и для истёкшей подписки. Такой вход не откроет остальные разделы.</p>
    <label>Логин<input className="mt-1 block w-full rounded-lg border border-bg-border bg-bg p-2" autoComplete="username" required minLength={4} maxLength={32} value={login} onChange={e=>setLogin(e.target.value)}/></label>
    <label>Пароль<input className="mt-1 block w-full rounded-lg border border-bg-border bg-bg p-2" type="password" autoComplete="current-password" required maxLength={32} value={password} onChange={e=>setPassword(e.target.value)}/></label>
    <button className={btn} type="submit" disabled={busy}>Войти для продления</button>
  </form>}
  {mode==="ready"&&settings&&<div className={pane+" space-y-4"}>
   {!settings.live_payments_enabled&&<p className="text-sm text-content-muted"><strong>Тестовая касса.</strong> Деньги не отправляйте. Ссылка оплаты отключена.</p>}
   {!order&&<><h2 className="text-lg font-semibold">Выберите валюту</h2>
   <div className="grid gap-3 sm:grid-cols-2">{settings.methods.map(c=><button
     type="button" className={btn+" text-left"} key={c} disabled={busy||Boolean(replay&&replay.currency!==c)} onClick={()=>openOrder(c)}>
      <span className="block text-xl">{c==="SOL"?settings.monthly_price_sol:settings.monthly_price_usdt} {c}</span>
      <span className="block text-sm font-normal text-content-muted">{replay?.currency===c?"Восстановить счёт":"Создать счёт"} · Solana</span></button>)}</div>
    {!settings.methods.length&&<p className="text-content-muted">Сейчас ни один тариф не включён.</p>}</>}
   {order&&<><h2 className="text-lg font-semibold">Счёт: {amount(order.total_amount,order.currency)} {order.currency}</h2>
    <p className="text-sm text-content-muted">Сеть: Solana · За 30 дней · До {new Date(order.expires_at).toLocaleString("ru-RU")}</p>
    {pending&&<><p>Если платёж уже отправлен, нажмите «Проверить оплату». Не оплачивайте счёт дважды.</p>
      {pay&&<a className={btn+" inline-block"} href={pay}>Открыть в кошельке</a>}
      {expired&&<p>Срок счёта истёк. Не переводите средства.</p>}
      <button className={btn} disabled={busy} onClick={verify}>Проверить оплату</button></>}
    {order.status==="paid"&&<div role="status"><strong>{settings.live_payments_enabled?"Подписка продлена":"Тестовая оплата подтверждена"}.</strong>
      {order.subscription_expires_at&&<p>Доступ до {new Date(order.subscription_expires_at).toLocaleString("ru-RU")}.</p>}</div>}
    {order.status==="reconciliation_required"&&<p>Требуется проверка. Не платите повторно. Сохраните номер счёта для поддержки: {order.id}.</p>}
    {(order.status==="expired"||order.status==="cancelled")&&<><p>Счёт закрыт. Если успели отправить перевод, проверьте его и сохраните номер счёта для поддержки: {order.id}.</p>
      <button className={btn} disabled={busy} onClick={verify}>Проверить отправленный перевод</button></>}
    {!pending&&order.status!=="reconciliation_required"&&<button className={btn} disabled={busy} onClick={reset}>К тарифам</button>}</>}
   </div>}
  {status&&mode!=="error"&&<p role="status" aria-live="polite" className="text-sm">{status}</p>}
 </section>;
}
