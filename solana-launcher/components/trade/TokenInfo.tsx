"use client";

import { useEffect, useState } from "react";
import {formatDisplayUsd, formatDisplayCount, formatDisplayDate} from "@/lib/trade/display-number";
import { Copy, CheckCheck, Globe, Twitter, Send, MessageCircle, Coins, TrendingUp, Droplet, Users, Calendar } from "lucide-react";

import CommandMarket from "./CommandMarket";
import type {MarketFields} from "@/lib/trade/command-center-market";

interface TokenInfoProps {
  onMarket?: (snapshot:MarketFields|null)=>void;
  compact?: boolean;
  mint: string;
  info?: {
    name?: string;
    symbol?: string;
    image?: string;
    description?: string;
    isPumpFun?: boolean;
    isMigrated?: boolean;
    priceUsd?: number | null;
    marketCapUsd?: number | null;
    marketVenue?: string | null;
    totalSupply?: number | null;
    coverage?: { market?: boolean; supply?: boolean; metadata?: boolean; holderCount?: string; origin?: string };
    volume24hUsd?: number;
    liquidityUsd?: number;
    holders?: number;
    createdAt?: number;
    socials: {
      twitter?: string;
      telegram?: string;
      discord?: string;
      website?: string;
    };
  };
}

export default function TokenInfo({ mint, info, compact=false, onMarket }: TokenInfoProps) {
  const [copied, setCopied] = useState(false);
  const [fetched, setFetched] = useState<NonNullable<TokenInfoProps["info"]> | null>(null);
  const [fetchState, setFetchState] = useState<"idle"|"loading"|"unavailable"|"ready">("idle");
  useEffect(() => {
    if (info || !mint) return;
    const controller = new AbortController(); setFetched(null); setFetchState("loading");
    fetch(`/api/trade/token-info?mint=${encodeURIComponent(mint)}`, {credentials:"include",cache:"no-store",signal:controller.signal})
      .then(async r=>{if(!r.ok)throw new Error("token_evidence_unavailable");return await r.json()})
      .then(value=>{if(value.mint!==mint||!value.socials||typeof value.socials!=="object")throw new Error("invalid_token_evidence");if(!controller.signal.aborted){setFetched(value);setFetchState("ready")}})
      .catch(()=>{if(!controller.signal.aborted)setFetchState("unavailable")});
    return ()=>controller.abort();
  },[mint,info]);

  useEffect(()=>{ if(onMarket)onMarket(info??fetched??null); },[info,fetched,onMarket]);

  const copy = () => {
    navigator.clipboard.writeText(mint);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Fallback if info is not provided
  const safeInfo: NonNullable<TokenInfoProps["info"]> = info ?? fetched ?? {
    name: "Unknown Token",
    symbol: "",
    socials: {}
  };

  if (compact) return <CommandMarket mint={mint} info={safeInfo} loading={!info && (fetchState === "loading" || fetchState === "idle")} />;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-start gap-3">
        <div className="w-12 h-12 rounded-lg bg-white/5 border border-bg-border flex items-center justify-center shrink-0 overflow-hidden">
          {safeInfo.image ? (
            <img src={safeInfo.image} alt={safeInfo.name} className="w-full h-full object-cover" />
          ) : (
            <span className="text-xl">🪙</span>
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-lg font-semibold text-white truncate">
              {safeInfo.name ?? "Unknown"} {safeInfo.symbol && <span className="text-white/50 text-sm">${safeInfo.symbol}</span>}
            </h2>
            {safeInfo.isPumpFun && (
              <span className="px-1.5 py-0.5 rounded text-[10px] bg-[color-mix(in_srgb,var(--theme-secondary)_15%,transparent)] text-[color:var(--theme-secondary)] border border-[color-mix(in_srgb,var(--theme-secondary)_30%,transparent)]">
                Pump.fun
              </span>
            )}
            {safeInfo.marketVenue && <span className="text-[10px] text-content-muted">DEX: {safeInfo.marketVenue}</span>}
            {safeInfo.isMigrated && (
              <span className="px-1.5 py-0.5 rounded text-[10px] bg-success/15 text-success border border-success/30">
                Migrated
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 mt-1">
            <span className="text-[11px] text-white/40 font-mono">{mint.slice(0, 8)}...{mint.slice(-8)}</span>
            <button onClick={copy} className="text-white/30 hover:text-white p-0.5">
              {copied ? <CheckCheck className="w-3 h-3 text-success" /> : <Copy className="w-3 h-3" />}
            </button>
          </div>
          {safeInfo.description && (
            <p className="text-xs text-white/60 mt-1.5 line-clamp-2">{safeInfo.description}</p>
          )}
        </div>

        {/* Socials */}
        <div className="flex items-center gap-1">
          {safeInfo.socials?.twitter && (
            <SocialLink href={safeInfo.socials.twitter} title="Twitter"><Twitter className="w-3.5 h-3.5" /></SocialLink>
          )}
          {safeInfo.socials?.telegram && (
            <SocialLink href={safeInfo.socials.telegram} title="Telegram"><Send className="w-3.5 h-3.5" /></SocialLink>
          )}
          {safeInfo.socials?.discord && (
            <SocialLink href={safeInfo.socials.discord} title="Discord"><MessageCircle className="w-3.5 h-3.5" /></SocialLink>
          )}
          {safeInfo.socials?.website && (
            <SocialLink href={safeInfo.socials.website} title="Website"><Globe className="w-3.5 h-3.5" /></SocialLink>
          )}
        </div>
      </div>

      {!info && fetchState === "loading" && <p role="status" className="text-xs text-content-muted">Загрузка подтверждённых данных токена…</p>}
      {!info && fetchState === "unavailable" && <p role="status" className="text-xs text-content-muted">Данные токена недоступны; неизвестные показатели не равны нулю.</p>}
      {safeInfo.coverage && <p className="text-xs text-content-muted">Источник: {safeInfo.coverage.market?"рыночная пара DexScreener":"рыночная пара недоступна"}; предложение {safeInfo.coverage.supply?"подтверждено on-chain":"не подтверждено"}. Число владельцев и происхождение не установлены.</p>}
      {/* Stats grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
        <Stat icon={<Coins className="w-3 h-3" />} label="Price" value={fmtUsd(safeInfo.priceUsd)} />
        <Stat icon={<Coins className="w-3 h-3" />} label="Market cap" value={fmtUsd(safeInfo.marketCapUsd)} />
        <Stat icon={<TrendingUp className="w-3 h-3" />} label="Volume 24h" value={fmtUsd(safeInfo.volume24hUsd)} />
        <Stat icon={<Droplet className="w-3 h-3" />} label="Liquidity" value={fmtUsd(safeInfo.liquidityUsd)} />
        <Stat icon={<Users className="w-3 h-3" />} label="Holders" value={formatDisplayCount(safeInfo.holders, 0)} />
        <Stat icon={<Calendar className="w-3 h-3" />} label="Created" value={formatDisplayDate(safeInfo.createdAt)} />
      </div>
    </div>
  );
}

function SocialLink({ href, title, children }: { href: string; title: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={title}
      className="p-1.5 rounded-md bg-white/5 hover:bg-[color-mix(in_srgb,var(--theme-secondary)_15%,transparent)] text-white/60 hover:text-[color:var(--theme-secondary)] border border-bg-border hover:border-[color-mix(in_srgb,var(--theme-secondary)_30%,transparent)] transition"
    >
      {children}
    </a>
  );
}

function Stat({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-md bg-white/5 border border-bg-border px-2.5 py-2">
      <div className="text-[9px] uppercase tracking-wider text-white/40 flex items-center gap-1">
        {icon} {label}
      </div>
      <div className="text-xs font-semibold text-white mt-0.5 truncate">{value}</div>
    </div>
  );
}

function fmtUsd(n: unknown): string { return formatDisplayUsd(n); }

