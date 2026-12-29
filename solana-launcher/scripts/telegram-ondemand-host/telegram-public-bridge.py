"""One-account, explicit-request-only Telegram PUBLIC evidence bridge; no background jobs."""
import os
import argparse, asyncio, datetime, hmac, importlib.util, json, pathlib, re, threading, time
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

_module=importlib.util.spec_from_file_location('bounded_public_reader',pathlib.Path(__file__).resolve().parent.parent/'telegram-one-account-read.py')
reader=importlib.util.module_from_spec(_module);_module.loader.exec_module(reader)

import telegram_spool_protocol as spool
from telegram_global_free import global_exact, ticker_candidates

MAX_CHANNELS=4; RESULTS_PER_CHANNEL=5; MAX_MINTS_CACHED=64
CACHE_SECONDS=120; MIN_SECONDS_BETWEEN_LIVE_REQUESTS=60; MAX_BODY=1024

def utc_now():return datetime.datetime.now(datetime.timezone.utc).isoformat()

def configuration(project,session_env):
    p=pathlib.Path(project).resolve(strict=True)
    expected=pathlib.Path.home().resolve()/'potapoff-tg-private'/'telegram-session.private.env'
    session_file=pathlib.Path(session_env)
    if session_file.is_symlink() or session_file.resolve(strict=True)!=expected or session_file.stat().st_size>10000:raise ValueError('private_session_path_required')
    env=reader.env_only(p/'solana-launcher'/'.env',{'TG_API_ID','TG_API_HASH','TG_PUBLIC_WEB_CHANNELS'})
    secret=reader.env_only(expected,{'TG_SESSION_STRING'}).get('TG_SESSION_STRING')
    aid=int(env.get('TG_API_ID','0')); ah=env.get('TG_API_HASH')
    handles=list(dict.fromkeys(x.lower() for x in (reader.configured_channel(i) for i in env.get('TG_PUBLIC_WEB_CHANNELS','').split(',')) if x))[:MAX_CHANNELS]
    if not secret or aid<=0 or not ah or not handles:raise ValueError('configuration_unavailable')
    return aid,ah,secret,tuple(handles)

async def search_once(cfg,mint,ticker=None):
    aid,ah,secret,handles=cfg
    result={'status':'partial','mint':mint,'scope':'configured_public_broadcasts_only','checked_at':utc_now(),'full_telegram_coverage':False,'verified_session':False,'sources':[],'rows':[],'ticker':ticker,'ticker_candidates':[],
            'ticker_status':'unavailable' if ticker is None else 'partial',
            'global':{'status':'disabled','quota':None,'rows':[],'checked':0}}
    proxy=reader.windows_loopback_proxy() # no direct fallback
    client=reader.TelegramClient(reader.StringSession(secret),aid,ah,proxy=proxy,connection_retries=0,request_retries=0,auto_reconnect=False,receive_updates=False,flood_sleep_threshold=0,timeout=5)
    started=time.monotonic()
    try:
        await asyncio.wait_for(client.connect(),timeout=8)
        result['verified_session']=bool(await asyncio.wait_for(client.is_user_authorized(),timeout=5))
        if not result['verified_session']:
            result['status']='session_not_authorized';return result
        # Separate opt-in scope, exact mint only, zero Stars.
        result['global']=await global_exact(client,mint,reader,enabled=os.environ.get('TG_PUBLIC_GLOBAL_FREE_ONLY')=='1')
        delay=result['global'].get('retry_after_seconds')
        if type(delay) is int and delay>0:
            result['retry_after_seconds']=delay
            result['status']='rate_limited'
            return result
        for handle in handles:
            if time.monotonic()-started>25:break
            rec={'channel':'@'+handle,'status':'unavailable','checked':0,'source_channel_id':None};result['sources'].append(rec)
            try:
                entity=await asyncio.wait_for(client.get_entity(handle),timeout=4)
                if not isinstance(entity,reader.Channel) or not entity.broadcast or getattr(entity,'megagroup',False) or (entity.username or '').lower()!=handle.lower():
                    rec['status']='not_public_broadcast';continue
                rec['source_channel_id']=entity.id
                messages=await asyncio.wait_for(client.get_messages(entity,limit=RESULTS_PER_CHANNEL,search=mint),timeout=4)
                rows=reader.safe_rows(messages,mint,entity.username,entity.id)
                if len(messages)>RESULTS_PER_CHANNEL:
                    rec['status']='telegram_rejected';continue
                rec.update({'status':'checked_bounded','checked':len(messages),'matching':len(rows),
                            'ticker_status':'unavailable' if ticker is None else 'cap_exhausted',
                            'ticker_checked':0,'ticker_matching':0})
                result['rows'].extend({**row,'source_channel_id':entity.id} for row in rows)
                remaining=RESULTS_PER_CHANNEL-len(messages)
                if ticker and remaining>0 and time.monotonic()-started<25:
                    # No more than five combined checked messages per channel.
                    try:
                        sparse=await asyncio.wait_for(client.get_messages(entity,limit=remaining,search='$'+ticker),timeout=4)
                        if len(sparse)>remaining:
                            rec['ticker_status']='unavailable';continue
                        exact_urls={row['source_url'].lower() for row in result['rows']}
                        additional=[row for row in reader.safe_rows(sparse,mint,entity.username,entity.id)
                                    if row['source_url'].lower() not in exact_urls]
                        candidates=ticker_candidates(sparse,mint,ticker,entity.username,entity.id,reader)
                        rec['checked']+=len(sparse)
                        rec['matching']+=len(additional)
                        rec.update(ticker_status='checked_bounded',ticker_checked=len(sparse),ticker_matching=len(candidates))
                        result['rows'].extend({**row,'source_channel_id':entity.id} for row in additional)
                        result['ticker_candidates'].extend(candidates)
                    except reader.FloodWaitError as exc:
                        rec['ticker_status']='rate_limited';result['retry_after_seconds']=exc.seconds;break
                    except (TimeoutError,ConnectionError,OSError,reader.RPCError):
                        rec['ticker_status']='unavailable'
            except reader.FloodWaitError as exc:
                rec['status']='rate_limited';result['retry_after_seconds']=exc.seconds;break
            except (TimeoutError,ConnectionError,OSError) as exc:
                rec['status']='transport_unavailable';break
            except reader.RPCError:
                rec['status']='telegram_rejected';continue
        if ticker and result['sources'] and all(s.get('ticker_status')=='checked_bounded' for s in result['sources']) and len(result['sources'])==len(handles):
            result['ticker_status']='checked_bounded'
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
        with self.lock:return {'ok':True,'mode':'on_demand_only','privacy':'public_broadcast_exact_mint','busy':self.active,'cached_mints':len(self.cache),'cooldown_seconds':max(0,int(self.next-self.clock()+0.999)),'live_coverage_claim':False,'last_public_check':self.last,'ticker_query':True}
    def get(self,mint,ticker=None):
        if not reader.mint_ok(mint):return 400,{'error':'invalid_mint'}
        if ticker is not None and (not isinstance(ticker,str) or not re.fullmatch(r'[A-Z0-9][A-Z0-9_]{1,14}',ticker)):return 400,{'error':'invalid_ticker'}
        cache_key=(mint,ticker)
        with self.lock:
            now=self.clock()
            cached=self.cache.get(cache_key)
            if cached and now-cached[0]<CACHE_SECONDS:
                return 200,{**cached[1],'from_cache':True}
            if self.active:return 429,{'error':'collector_busy','retry_after_seconds':max(1,int(self.next-now+1))}
            if now<self.next:return 429,{'error':'cooldown','retry_after_seconds':max(1,int(self.next-now+1))}
            self.active=True;self.next=now+MIN_SECONDS_BETWEEN_LIVE_REQUESTS
        try:
            report=self.search(mint,ticker) if ticker is not None else self.search(mint)
            if not isinstance(report,dict) or report.get('mint')!=mint:raise RuntimeError('invalid_response')
            with self.lock:
                self.last={'status':report.get('status'),'checked_at':report.get('checked_at'),'verified_session':report.get('verified_session') is True,'sources_checked':sum(s.get('status')=='checked_bounded' for s in report.get('sources',[]) if isinstance(s,dict)),'returned_public_evidence':len(report.get('rows',[])),'full_telegram_coverage':False}
                delay=report.get('retry_after_seconds',0)
                if isinstance(delay,int) and delay>0:self.next=max(self.next,self.clock()+delay)
                if report.get('status') in ('checked_configured_subset','partial') and report.get('verified_session') is True:
                    self.cache[cache_key]=(self.clock(),report);self.cache.move_to_end(cache_key)
                    while len(self.cache)>MAX_MINTS_CACHED:self.cache.popitem(last=False)
            return 200,{**report,'from_cache':False}
        except Exception:
            return 503,{'error':'source_unavailable'}
        finally:
            with self.lock:self.active=False

def create_server(key, limiter, port=28997):
    if not isinstance(key,str) or not re.fullmatch(r'[A-Za-z0-9_-]{32,100}',key):raise ValueError('invalid_bridge_credential')
    class Handler(BaseHTTPRequestHandler):
        protocol_version='HTTP/1.0'
        def setup(self):super().setup();self.connection.settimeout(4)
        def log_message(self,*args):pass
        def send_json(self,status,payload):
            data=json.dumps(payload,ensure_ascii=True,separators=(',',':'),allow_nan=False).encode()
            self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(data)));self.send_header('Cache-Control','no-store');self.send_header('Connection','close');self.end_headers();self.wfile.write(data)
        def auth(self):
            if len(self.headers.get_all('Authorization') or [])!=1:return False
            val=self.headers.get('Authorization','')
            return hmac.compare_digest(val.encode('utf-8'),('Bearer '+key).encode('ascii'))
        def do_GET(self):
            if not self.auth():return self.send_json(401,{'error':'unauthorized'})
            if self.path!='/v1/status':return self.send_json(404,{'error':'not_found'})
            self.send_json(200,limiter.status())
        def do_POST(self):
            if not self.auth():return self.send_json(401,{'error':'unauthorized'})
            if self.path!='/v1/search':return self.send_json(404,{'error':'not_found'})
            if self.headers.get('Transfer-Encoding') or len(self.headers.get_all('Content-Length') or [])!=1:return self.send_json(400,{'error':'invalid_length'})
            try:size=int(self.headers.get('Content-Length',''))
            except ValueError:return self.send_json(400,{'error':'invalid_length'})
            if not 0<size<=MAX_BODY or self.headers.get('Content-Type','').split(';')[0].strip().lower()!='application/json':return self.send_json(400,{'error':'invalid_request'})
            try:body=json.loads(self.rfile.read(size))
            except (ValueError,OSError):return self.send_json(400,{'error':'invalid_json'})
            if not isinstance(body,dict) or set(body)!={'mint'} or not isinstance(body['mint'],str):return self.send_json(400,{'error':'invalid_request'})
            status,payload=limiter.get(body['mint']);self.send_json(status,payload)
    # Never bind publicly; this mode requires verified loopback transport from trusted caller.
    return ThreadingHTTPServer(('127.0.0.1',port),Handler)

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--project-root',required=True);ap.add_argument('--session-env',required=True);ap.add_argument('--bridge-key-file',required=True);ap.add_argument('--port',type=int,default=28997);ap.add_argument('--spool');args=ap.parse_args()
    try:
        expected=pathlib.Path.home().resolve()/'potapoff-tg-private'/'telegram-bridge.private.key'
        f=pathlib.Path(args.bridge_key_file)
        if f.is_symlink() or f.resolve(strict=True)!=expected or f.stat().st_size>200:raise ValueError('credential_reference_required')
        key=f.read_text('ascii').strip();cfg=configuration(args.project_root,args.session_env)
        if args.port!=28997:raise ValueError('unexpected_port')
        limiter=Limit(lambda mint,ticker=None:asyncio.run(asyncio.wait_for(search_once(cfg,mint,ticker),timeout=36)))
        if args.spool:
            if not re.fullmatch(r'[A-Za-z0-9_-]{32,100}',key):raise ValueError('invalid_bridge_credential')
            target=pathlib.Path(args.spool)
            if target!=pathlib.Path.home().resolve()/'potapoff-tg-transport':raise ValueError('private_spool_path')
            spool.root_path(target)
            print('READY: private signed explicit-job transport; no automatic Telegram collection.',flush=True)
            last_status=0.0
            while True:
                if time.monotonic()-last_status>=3:
                    spool.publish_status(target,key,limiter);last_status=time.monotonic()
                if spool.host_once(target,key,limiter,reader.mint_ok):
                    spool.publish_status(target,key,limiter);last_status=time.monotonic()
                time.sleep(0.5)
        with create_server(key,limiter,args.port) as httpd:
            print('READY: local authenticated public evidence bridge; no automatic collection.',flush=True);httpd.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:return 0
    except Exception as exc:
        print('STOP: bridge unavailable ('+type(exc).__name__+').');return 1
    return 0
if __name__=='__main__':raise SystemExit(main())

