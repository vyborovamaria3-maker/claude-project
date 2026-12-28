"use client";
import Link from "next/link";
import {useEffect,useState} from "react";

/** Website-only entry: never adds a crypto checkout button to a Telegram WebView. */
export default function WebsiteSubscriptionEntry({renew=false}:{renew?:boolean}){
  const [present,setPresent]=useState(false);
  useEffect(()=>{
    const shell=window as Window&{Telegram?:{WebApp?:{initData?:string}}};
    setPresent(process.env.NEXT_PUBLIC_WEB_SUBSCRIPTION_LINK==="1" &&
      !shell.Telegram?.WebApp?.initData&&!/tgWebAppData=/i.test(location.hash));
  },[]);
  if(!present)return null;
  return <Link href="/subscription" prefetch={false}
    className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-primary-border bg-primary/10 px-4 py-2.5 text-sm font-semibold text-content">
    {renew?"Истекла подписка? Продлить на сайте":"Подписка на сайте: SOL или USDT (Solana)"}
  </Link>;
}
