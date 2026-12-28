"use client";
import { useEffect,useState } from "react";
import { SESSION_EVENT_CHANNEL } from "./test-handoff-client";

export function useSessionDisplay(pathname:string,disabled=false){
  const [identity,setIdentity]=useState<{path:string,display:string}|null>(null);
  useEffect(()=>{
    let stopped=false,generation=0,controller:AbortController|null=null;
    let channel:BroadcastChannel|null=null;
    const clear=()=>{generation+=1;controller?.abort();controller=null;setIdentity(null);};
    async function refresh(clearFirst=true){
      if(stopped)return;
      if(disabled||document.visibilityState==="hidden"){clear();return;}
      if(clearFirst)clear();else{generation+=1;controller?.abort();}
      const current=generation;
      const abort=new AbortController();controller=abort;
      const timeout=window.setTimeout(()=>abort.abort(),3500);
      try{
        const r=await fetch("/api/auth/session-display",{credentials:"same-origin",cache:"no-store",
          redirect:"error",signal:abort.signal});
        if(!r.ok)throw new Error("No session");
        const v=await r.json();
        if(Object.keys(v).length!==1||typeof v.display!=="string"||!v.display.trim()||v.display.length>160)
          throw new Error("Invalid display");
        if(!stopped&&!abort.signal.aborted&&current===generation)setIdentity({path:pathname,display:v.display});
      }catch{if(!stopped&&current===generation)setIdentity(null);}
      finally{window.clearTimeout(timeout);}
    }
    const invalidate=()=>void refresh();
    const visibility=()=>{if(document.visibilityState==="hidden")clear();else invalidate();};
    try{channel=new BroadcastChannel(SESSION_EVENT_CHANNEL);channel.addEventListener("message",invalidate);}
    catch{/* Older clients still refresh on route, focus and visibility. */}
    window.addEventListener("focus",invalidate);
    window.addEventListener("pageshow",invalidate);
    document.addEventListener("visibilitychange",visibility);
    // Cheap local read prevents an idle open tab from retaining an expired
    // identity indefinitely even if browser session cookies changed elsewhere.
    const timer=window.setInterval(()=>void refresh(false),30_000);
    void refresh();
    return ()=>{
      stopped=true;controller?.abort();channel?.close();window.clearInterval(timer);
      document.removeEventListener("visibilitychange",visibility);
      window.removeEventListener("focus",invalidate);window.removeEventListener("pageshow",invalidate);
    };
  },[pathname,disabled]);
  return !disabled&&identity?.path===pathname?identity.display:null;
}

