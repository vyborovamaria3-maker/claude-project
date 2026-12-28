"use client";
import React, { useEffect, useState } from "react";
import { TabLoading, TabError, TabEmpty, shortAddr, fmtNum } from "./_shared";
import { Info } from "lucide-react";

interface Holder { address: string; tokenAccount: string; amount: number; pct: number; }

interface HoldersResponse {
  holders: Holder[];
  totalSupply: number | null;
  totalHolderCount?: number | null;
  coverage?: string;
  complete?: boolean;
  available?: boolean;
  sampleAccountCount?: number;
  resolvedAccountCount?: number;
  error?: string;
}

export default function HoldersTab({ mint }: { mint: string }) {
  const [data, setData] = useState<HoldersResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!mint) return;
    setData(null);
    setErr(null);
    setLoading(true);


    const controller = new AbortController();
    fetch(`/api/token-holders?mint=${encodeURIComponent(mint)}`, {credentials:"include",cache:"no-store",signal:controller.signal})
      .then(async r=>{const j=await r.json();if(!r.ok||j.error)throw new Error(j.error||"holder_evidence_unavailable");if(!Array.isArray(j.holders)||j.holders.some((h:Holder)=>!h.address||!Number.isFinite(h.amount)||!Number.isFinite(h.pct)))throw new Error("invalid_holder_evidence");return j as HoldersResponse})
      .then(j=>{if(!controller.signal.aborted)setData(j)})
      .catch(()=>{if(!controller.signal.aborted)setErr("Данные о владельцах недоступны.")})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false)});
    return () => controller.abort();
  }, [mint]);

  if (loading) return <TabLoading />;

  // Special handling for bonding curve tokens
  if (err?.includes("bonding curve") || err?.includes("not found on-chain")) {
    return (
      <div className="flex flex-col items-center justify-center py-8 px-4 text-center">
        <Info className="w-8 h-8 text-[#a855f7]/60 mb-3" />
        <p className="text-[11px] text-[#d1d4dc]/60 max-w-xs">
          РҐРѕР»РґРµСЂС‹ РЅРµРґРѕСЃС‚СѓРїРЅС‹ РґР»СЏ С‚РѕРєРµРЅРѕРІ РЅР° bonding curve.
          Р”Р°РЅРЅС‹Рµ РїРѕСЏРІСЏС‚СЃСЏ РїРѕСЃР»Рµ РјРёРіСЂР°С†РёРё РЅР° DEX.
        </p>
      </div>
    );
  }

  if (err) return <TabError message={`РћС€РёР±РєР°: ${err}`} />;

  if (data && data.holders.length === 0) return <div className="p-4 text-xs text-content-muted">В доступной выборке нет подтверждённых владельцев. Это не означает, что у токена нет держателей. {data.totalSupply != null ? `Предложение: ${data.totalSupply.toLocaleString()}.` : "Предложение неизвестно."}</div>;
  if (!data) return <TabEmpty />;

  return (
    <div className="text-[11px]">
      {data.coverage === "top-token-accounts-only" && <p role="note" className="p-3 text-content-muted">Только крупнейшие токен-счета; разрешено владельцев для {data.resolvedAccountCount ?? 0} из {data.sampleAccountCount ?? 0}. Это не полный список и не точное число владельцев.</p>}
      <div className="grid grid-cols-[40px_1.5fr_1fr_1fr] gap-3 px-4 py-2 border-b border-[#1a1a2e] text-[9px] uppercase tracking-wide text-[#d1d4dc]/40">
        <span>#</span><span>Address</span><span className="text-right">Amount</span><span className="text-right">Supply %</span>
      </div>
      <div className="divide-y divide-[#1a1a2e]/40">
        {data.holders.map((h, i) => (
          <div key={h.tokenAccount} className="grid grid-cols-[40px_1.5fr_1fr_1fr] gap-3 px-4 py-1.5 items-center hover:bg-white/5">
            <span className="text-[#d1d4dc]/40 tabular-nums">{i + 1}</span>
            <a href={`https://solscan.io/account/${h.address}`} target="_blank" rel="noopener noreferrer" className="text-[#a855f7] hover:underline truncate">
              {shortAddr(h.address, 6, 6)}
            </a>
            <span className="text-right tabular-nums">{fmtNum(h.amount)}</span>
            <div className="text-right">
              <span className="tabular-nums font-semibold">{h.pct.toFixed(2)}%</span>
              <div className="h-1 mt-0.5 bg-[#1a1a2e] rounded overflow-hidden">
                <div className="h-full bg-[#a855f7]" style={{ width: `${Math.min(100, h.pct)}%` }} />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
