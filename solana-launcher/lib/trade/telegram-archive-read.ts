export type TelegramPost = { key: string; url: string; channel: string; at: string | null; publicExcerpt?: string };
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
    const channel=new URL(url).pathname.split("/")[1], handle=typeof row.source_handle==="string"?row.source_handle.replace(/^@/,"").toLowerCase():null;
    // Do not project private/forwarded text, other mints, arbitrary provider payloads, or unverified handles.
    const excerpt=handle===channel.toLowerCase()&&row.event_type==="token_mention"?publicExcerpt(row.text,mint):null;
    posts.push({key:url,url,channel,at:time,...(excerpt?{publicExcerpt:excerpt}:{})});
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

// Derive a bounded excerpt from a public post already present in the authenticated response.
const mintId=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const sensitive=/(?:bot\d{6,}:[\w-]{15,}|(?:api[_ -]?key|session[_ -]?(?:string|token)|secret|password|пароль)\s*[:=]|-----BEGIN |t\.me\/(?:joinchat\/|\+)|[\w.%+-]+@[\w.-]+\.[a-z]{2,})/i;
export function publicExcerpt(text:unknown,mint:string,exactMatchAlreadyVerified=false):string|null {
  if(typeof text!=="string"||text.length>16000||!mintId.test(mint)||sensitive.test(text))return null;
  if(!exactMatchAlreadyVerified&&!text.match(/[1-9A-HJ-NP-Za-km-z]{32,}/g)?.includes(mint))return null;
  const cleaned=text.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g," ").replace(/https?:\/\/\S+/gi,"").split(mint).join("").replace(/(?:contract address|mint address|адрес (?:контракта|токена)|\bCA)\s*[:=]\s*(?=$|[,.;!])/gi,"").replace(/\s+/g," ").trim().replace(/^[\s,:;–—|.-]+|[\s,:;–—|.-]+$/g,"");
  if(cleaned.length<5||!/[A-Za-zА-Яа-яЁё]{3}/.test(cleaned))return null;
  return Array.from(cleaned).slice(0,125).join("")+(Array.from(cleaned).length>125?"…":"");
}
