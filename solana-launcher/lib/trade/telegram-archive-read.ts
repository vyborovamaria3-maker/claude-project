export type TelegramPost = { key: string; url: string; channel: string; at: string | null };
export type TelegramArchive = { kind: "records" | "empty" | "disconnected"; /* Legacy consumers may still check "disconnected"; a successful GET never returns it. */ posts: TelegramPost[]; returned: number; total: number | null; session: boolean | null; running: boolean | null; configured: boolean | null; truncated: boolean };
const obj = (value: unknown): Record<string,unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string,unknown> : {};
const bool = (v: unknown) => typeof v === "boolean" ? v : null;
const count = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
export function publicPostUrl(value: unknown): string | null {
  if(typeof value !== "string" || value.length > 200) return null;
  try {
    const u = new URL(value);
    if(u.origin !== "https://t.me" || u.username || u.password || u.search || u.hash) return null;
    const match = /^\/(?:s\/)?([A-Za-z][A-Za-z0-9_]{3,31})\/([1-9][0-9]{0,15})\/?$/.exec(u.pathname);
    if(!match || ["joinchat","addlist","proxy","socks","share","login","iv","addstickers"].includes(match[1].toLowerCase())) return null;
    return "https://t.me/"+match[1]+"/"+match[2];
  } catch { return null; }
}
export function normalizeTelegramArchive(payload: unknown, mint: string): TelegramArchive {
  const v=obj(payload), meta=obj(v.meta), collector=obj(meta.telegramCollector);
  if(v.mint_address!==mint || !Array.isArray(v.timeline) || v.timeline.length>100 || count(v.mentions)!==v.timeline.length ||
    v.timeline.some(item => obj(item).platform!=="telegram")) throw Error("invalid_archive");
  const sourceFlags=[bool(collector.configured),bool(collector.session_configured),bool(collector.public_web_configured)];
  const configured=sourceFlags.some(x=>x===true)?true:sourceFlags.every(x=>x===false)?false:null;
  const posts: TelegramPost[]=[], seen=new Set<string>();
  for(const item of v.timeline){
    const row=obj(item), url=publicPostUrl(row.source_url);
    if(!url || seen.has(url.toLowerCase())) continue;
    seen.add(url.toLowerCase());
    const time=typeof row.occurred_at==="string" && Number.isFinite(Date.parse(row.occurred_at))?new Date(row.occurred_at).toISOString():null;
    posts.push({key:url,url,channel:new URL(url).pathname.split("/")[1],at:time});
  }
  const total=count(meta.matchedBeforeLimit);
  // The host-side on-demand reader is independent of the archive writer. A
  // successful GET with zero matching rows is an empty archive, not a dead reader.
  return {kind:v.timeline.length?"records":"empty",posts,returned:v.timeline.length,total:total!==null&&total>=v.timeline.length?total:null,session:bool(collector.session_configured),running:bool(collector.running),configured,truncated:meta.truncated===true};
}
export async function readTelegramArchive(mint: string, signal: AbortSignal, get: typeof fetch = fetch): Promise<TelegramArchive> {
  const query = new URLSearchParams({mint,platform:"telegram",limit:"100"});
  const res = await get("/api/trade/social-token?"+query,{method:"GET",credentials:"same-origin",cache:"no-store",signal,headers:{Accept:"application/json"}});
  if(!res.ok) throw Error(res.status===401 || res.status===403 ? "login_needed" : "source_unavailable");
  return normalizeTelegramArchive(await res.json(),mint);
}
