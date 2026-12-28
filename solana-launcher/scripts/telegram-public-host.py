"""Explicit-job public Telegram host. Run separately with explicit --serve and a private spool mount.
No Telegram import, connection, login or collection at module import or while idle.
"""
import argparse, asyncio, datetime, importlib.util, os, pathlib, re, threading, time
from collections import OrderedDict
from types import SimpleNamespace
_spec=importlib.util.spec_from_file_location("telegram_spool_protocol",pathlib.Path(__file__).resolve().parents[1]/"backend/app/services/telegram_spool_protocol.py")
spool=importlib.util.module_from_spec(_spec);_spec.loader.exec_module(spool)

MAX_CHANNELS=4; RESULTS_PER_CHANNEL=5; MAX_MINTS_CACHED=64
CACHE_SECONDS=120; MIN_SECONDS_BETWEEN_LIVE_REQUESTS=60

def utc_now():return datetime.datetime.now(datetime.timezone.utc).isoformat()

HANDLE=re.compile(r"[A-Za-z][A-Za-z0-9_]{3,31}")
BASE="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
def mint_ok(value):
    if not isinstance(value,str) or not re.fullmatch("["+BASE+"]{32,44}",value):return False
    n=0
    for ch in value:n=n*58+BASE.index(ch)
    z=len(value)-len(value.lstrip('1'))
    return (n.bit_length()+7)//8+z==32
def configured_channel(value):
    value=value.strip()
    if value.startswith("@"):value=value[1:]
    if value.startswith("https://t.me/"):value=value[13:]
    return value if HANDLE.fullmatch(value) and value.lower() not in ("joinchat","addlist","proxy","socks","share","login","addstickers") else None
def exact_mint(text,mint):
    return bool(re.search("(?<!["+BASE+"])"+re.escape(mint)+"(?!["+BASE+"])",text or ""))
def safe_rows(rows,mint,channel,channel_id):
    kept={}
    for msg in rows[:RESULTS_PER_CHANNEL]:
        if not exact_mint(getattr(msg,'message',None),mint):continue
        ident=getattr(msg,'id',None)
        if type(ident) is not int or not 1<=ident<10**16 or getattr(getattr(msg,'peer_id',None),'channel_id',None)!=channel_id:continue
        when=getattr(msg,'date',None)
        if not isinstance(when,datetime.datetime) or when.tzinfo is None:continue
        kept[ident]={"source_url":f"https://t.me/{channel}/{ident}","occurred_at":when.astimezone(datetime.timezone.utc).isoformat(),"platform":"telegram","evidence_kind":"exact_public_text"}
    return list(kept.values())

def configuration(env=None):
    env=os.environ if env is None else env
    aid=int(env.get('TG_HOST_API_ID','0')); ah=env.get('TG_HOST_API_HASH',''); secret=env.get('TG_HOST_DEDICATED_SESSION','')
    handles=[configured_channel(h) for h in env.get('TG_HOST_PUBLIC_CHANNELS','').split(',')]
    if not 1<=len(handles)<=MAX_CHANNELS or not all(handles) or len({h.lower() for h in handles})!=len(handles):raise ValueError('invalid_allowlist')
    if aid<=0 or not re.fullmatch(r'[0-9a-fA-F]{32}',ah) or not secret or len(secret)>4096:raise ValueError('configuration_unavailable')
    # Local transport only; never silently fall back to another proxy or direct connection.
    raw=env.get('TG_HOST_LOOPBACK_HTTP_PROXY','');m=re.fullmatch(r'http://127\.0\.0\.1:([1-9][0-9]{0,4})',raw)
    if not m or not 1<=int(m.group(1))<=65535:raise ValueError('invalid_proxy')
    return aid,ah,secret,tuple(h.lower() for h in handles),int(m.group(1))

def bindings():
    from telethon import TelegramClient
    from telethon.sessions import StringSession
    from telethon.tl.types import Channel
    from telethon.errors import FloodWaitError,RPCError
    from python_socks import ProxyType
    return SimpleNamespace(TelegramClient=TelegramClient,StringSession=StringSession,Channel=Channel,
                           FloodWaitError=FloodWaitError,RPCError=RPCError,ProxyType=ProxyType)
async def search_once(cfg,mint,reader=None):
    if not mint_ok(mint):raise ValueError("invalid_mint")
    reader=bindings() if reader is None else reader
    aid,ah,secret,handles,port=cfg
    result={'status':'partial','mint':mint,'scope':'configured_public_broadcasts_only','checked_at':utc_now(),'full_telegram_coverage':False,'verified_session':False,'sources':[],'rows':[]}
    proxy=(reader.ProxyType.HTTP,'127.0.0.1',port) # no direct fallback
    client=reader.TelegramClient(reader.StringSession(secret),aid,ah,proxy=proxy,connection_retries=0,request_retries=0,auto_reconnect=False,receive_updates=False,flood_sleep_threshold=0,timeout=5)
    started=time.monotonic()
    try:
        await asyncio.wait_for(client.connect(),timeout=8)
        result['verified_session']=bool(await asyncio.wait_for(client.is_user_authorized(),timeout=5))
        if not result['verified_session']:
            result['status']='session_not_authorized';return result
        for handle in handles:
            if time.monotonic()-started>22:
                result['sources'].append({'channel':'@'+handle,'status':'unavailable','checked':0,'source_channel_id':None});continue
            rec={'channel':'@'+handle,'status':'unavailable','checked':0,'source_channel_id':None};result['sources'].append(rec)
            try:
                entity=await asyncio.wait_for(client.get_entity(handle),timeout=4)
                if not isinstance(entity,reader.Channel) or not entity.broadcast or getattr(entity,'megagroup',False) or (entity.username or '').lower()!=handle.lower():
                    rec['status']='not_public_broadcast';continue
                rec['source_channel_id']=entity.id
                messages=await asyncio.wait_for(client.get_messages(entity,limit=RESULTS_PER_CHANNEL,search=mint),timeout=4)
                rows=safe_rows(messages,mint,entity.username,entity.id)
                rec.update({'status':'checked_bounded','checked':min(len(messages),RESULTS_PER_CHANNEL),'matching':len(rows)})
                result['rows'].extend({**row,'source_channel_id':entity.id} for row in rows)
            except reader.FloodWaitError as exc:
                rec['status']='rate_limited';result['retry_after_seconds']=exc.seconds;break
            except (TimeoutError,ConnectionError,OSError) as exc:
                rec['status']='transport_unavailable';break
            except reader.RPCError:
                rec['status']='telegram_rejected';continue
        result['status']='checked_configured_subset' if len(result['sources'])==len(handles) and all(rec['status']=='checked_bounded' for rec in result['sources']) else 'partial'
        return result
    except reader.FloodWaitError as exc:
        result.update(status='rate_limited',retry_after_seconds=exc.seconds);return result
    except (TimeoutError,ConnectionError,OSError,reader.RPCError):
        result['status']='connection_unavailable';return result
    finally:
        try:await asyncio.wait_for(client.disconnect(),timeout=3)
        except (TimeoutError,OSError):pass

class Limit:
    def __init__(self,search,clock=time.monotonic):
        self.search=search;self.clock=clock;self.active=False;self.next=0;self.cache=OrderedDict();self.lock=threading.Lock();self.last=None
    def status(self):
        with self.lock:return {'ok':True,'mode':'on_demand_only','privacy':'public_broadcast_exact_mint','busy':self.active,'cached_mints':len(self.cache),'cooldown_seconds':max(0,int(self.next-self.clock()+0.999)),'live_coverage_claim':False,'last_public_check':self.last}
    def get(self,mint):
        if not mint_ok(mint):return 400,{'error':'invalid_mint'}
        with self.lock:
            now=self.clock()
            cached=self.cache.get(mint)
            if cached and now-cached[0]<CACHE_SECONDS:
                return 200,{**cached[1],'from_cache':True}
            if self.active:return 429,{'error':'collector_busy','retry_after_seconds':max(1,int(self.next-now+1))}
            if now<self.next:return 429,{'error':'cooldown','retry_after_seconds':max(1,int(self.next-now+1))}
            self.active=True;self.next=now+MIN_SECONDS_BETWEEN_LIVE_REQUESTS
        try:
            report=self.search(mint)
            if not isinstance(report,dict) or report.get('mint')!=mint:raise RuntimeError('invalid_response')
            with self.lock:
                self.last={'status':report.get('status'),'checked_at':report.get('checked_at'),'verified_session':report.get('verified_session') is True,'sources_checked':sum(s.get('status')=='checked_bounded' for s in report.get('sources',[]) if isinstance(s,dict)),'returned_public_evidence':len(report.get('rows',[])),'full_telegram_coverage':False}
                delay=report.get('retry_after_seconds',0)
                if isinstance(delay,int) and delay>0:self.next=max(self.next,self.clock()+delay)
                if report.get('status') in ('checked_configured_subset','partial') and report.get('verified_session') is True:
                    self.cache[mint]=(self.clock(),report);self.cache.move_to_end(mint)
                    while len(self.cache)>MAX_MINTS_CACHED:self.cache.popitem(last=False)
            return 200,{**report,'from_cache':False}
        except Exception:
            return 503,{'error':'source_unavailable'}
        finally:
            with self.lock:self.active=False


def main(argv=None):
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('--serve',action='store_true');ap.add_argument('--spool',required=True);args=ap.parse_args(argv)
    if not args.serve:ap.error('Explicit --serve is required')
    key=os.environ.get('TG_PUBLIC_BRIDGE_BEARER','')
    lock=None;fd=None
    try:
        if not re.fullmatch(r'[A-Za-z0-9_-]{32,100}',key):raise ValueError('invalid_bridge_credential')
        cfg=configuration();target=spool.root_path(args.spool)
        # The operator must provision the mount with private ACLs. One host process only.
        lock=target/'host.lock'
        fd=os.open(lock,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
        limiter=Limit(lambda mint:asyncio.run(asyncio.wait_for(search_once(cfg,mint),timeout=36)))
        seen={};last_status=0.0
        print('READY: explicit signed public queries; no automatic collection.',flush=True)
        while True:
            now=time.monotonic()
            if now-last_status>=3:
                spool.publish_status(target,key,limiter);last_status=now
            if spool.host_once(target,key,limiter,mint_ok,seen=seen):
                spool.publish_status(target,key,limiter);last_status=time.monotonic()
            time.sleep(0.5)
    except KeyboardInterrupt:return 0
    except Exception:
        print('STOP: private bridge unavailable.');return 1
    finally:
        if fd is not None:
            os.close(fd);spool.remove_exact(lock)
if __name__=='__main__':raise SystemExit(main())
