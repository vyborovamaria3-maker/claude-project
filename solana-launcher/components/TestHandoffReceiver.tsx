"use client";
import { useEffect, useRef } from "react";
import { consumeTestHandoff } from "../lib/test-handoff-client";
export default function TestHandoffReceiver({enabled}:{enabled:boolean}){
  const started=useRef(false);
  useEffect(()=>{
    // React strict effects must not consume the same one-time code twice.
    if(started.current)return;
    started.current=true;
    void consumeTestHandoff(window,enabled).catch(()=>window.location.replace("/auth"));
  },[enabled]);
  return <section className="mx-auto my-16 max-w-lg rounded-2xl border border-bg-border bg-bg-card p-6 text-content">
    <h1 className="text-xl font-semibold">Вход в POTAPoff</h1>
    <p className="mt-3 text-content-muted" role="status">Проверяем одноразовое подтверждение входа…</p>
    <a className="mt-5 inline-block text-primary hover:underline" href="/auth">Войти вручную</a>
  </section>;
}

