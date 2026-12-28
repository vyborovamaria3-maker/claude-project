"use strict";
function ndjsonStream(signal,work){
 const stop=new AbortController(),s=signal?AbortSignal.any([signal,stop.signal]):stop.signal;
 let ended=false,controller;const encoded=new TextEncoder();
 const close=()=>{if(ended)return;ended=true;try{controller?.close()}catch{}};
 const send=value=>{if(ended||s.aborted)return;try{controller.enqueue(encoded.encode(JSON.stringify(value)+"\n"));}catch{ended=true;stop.abort();}};
 const readable=new ReadableStream({
  start(c){controller=c;s.addEventListener("abort",close,{once:true});
   if(s.aborted){close();return;}
   void Promise.resolve().then(()=>work(send,s)).catch(error=>{
    if(!s.aborted)send({type:"error",message:publicError(error)});
   }).finally(()=>{s.removeEventListener("abort",close);close()});
  },
  cancel(){ended=true;stop.abort(Error("analysis_reader_closed"));}
 });
 return new Response(readable,{headers:{"Content-Type":"application/x-ndjson; charset=utf-8","Cache-Control":"private, no-store","X-Accel-Buffering":"no"}});
}
function publicError(e){
 const m=String(e?.message||"");
 if(/^Helius preview (HTTP \d{3}|RPC error (-?\d+|unknown) \((quota_or_rate|invalid_or_unsupported|plan|provider_unavailable|other)\))$/.test(m))return m;
 if(/local_preview_capacity|local_provider_queue_full/.test(m))return "Helius preview capacity reached";
 if(/timeout|deadline/i.test(m)||e?.name==="TimeoutError")return "Helius preview timeout";
 return "Helius preview unavailable";
}
async function campaignAtMost(mint,load,ms=800){
 const unavailable={version:"token-campaign-v1",mint,status:"campaign_snapshot_unavailable",available:false};
 let timer;try{return await Promise.race([Promise.resolve().then(()=>load(mint)).catch(()=>unavailable),new Promise(resolve=>{timer=setTimeout(()=>resolve(unavailable),ms)})]);}finally{clearTimeout(timer)}
}
function singlePageStream(mint,{signal,load,readCampaigns,campaignMs=800}){
 return ndjsonStream(signal,async(send,s)=>{
  send({type:"progress",phase:"fetching",fetched:0,page:0});
  // Public snapshot IO cannot delay starting the provider request or the first progress event.
  const [payload,campaignAssessment]=await Promise.all([load(mint,s),campaignAtMost(mint,readCampaigns,campaignMs)]);
  send({type:"final",...payload,campaignAssessment});
 });
}
module.exports={ndjsonStream,singlePageStream};

