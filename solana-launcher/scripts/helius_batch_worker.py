"""Opt-in, read-only Helius batch collector. Never accepts arbitrary RPC methods.
Deploy with a dedicated spool/secret, one included-quota key and one worker.
"""
import argparse, base64, datetime, gzip, hashlib, hmac, http.client, io, json, os, re, sqlite3, ssl, time
from pathlib import Path
from helius_batch_evidence import classify, unb58, SOL, AMM
LIMIT=250
DAILY=1500
PER_SCAN=20000
HEX=re.compile(r'^[a-f0-9]{64}$')
UUID=re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',re.I)
def key32(s):return isinstance(s,str) and len(unb58(s))==32
def enc(x):return json.dumps(x,separators=(',',':'),ensure_ascii=True)
def signed(x,key):
 b=enc(x);return enc({'body':b,'mac':hmac.new(key,b.encode(),hashlib.sha256).hexdigest()})
def read_signed(p,key):
 if p.is_symlink() or p.stat().st_size>32768:raise ValueError('scope')
 w=json.loads(p.read_bytes());b=w['body']
 if not hmac.compare_digest(w['mac'],hmac.new(key,b.encode(),hashlib.sha256).hexdigest()):raise ValueError('mac')
 return json.loads(b)
def atomic(p,body):
 tmp=p.with_suffix('.tmp')
 with tmp.open('x',encoding='utf-8') as f:f.write(body);f.flush();os.fsync(f.fileno())
 os.replace(tmp,p)
def validate(d,now):
 if d.get('version')!=1 or not HEX.fullmatch(d.get('owner','')) or not UUID.fullmatch(d.get('requestId','')) or not all(key32(d.get(k)) for k in ('mint','pool')) or not isinstance(d.get('created'),int) or not isinstance(d.get('expires'),int) or not d['created']<=now<=d['expires']<=d['created']+60:raise ValueError('request')
 p=d['proof'];a=p['account'];v=a['value'];raw=base64.b64decode(v['data'][0],validate=True)
 if p['method']!='finalized_pumpswap_pool_account_pda' or p['mint']!=d['mint'] or p['address']!=d['pool'] or p['owner']!=v['owner'] or v['owner']!=AMM or v['executable'] is not False or v['data'][1]!='base64' or p['slot']!=a['context']['slot'] or not 211<=len(raw)<=2048 or hashlib.sha256(raw).hexdigest()!=p['dataSha256'] or raw[:8]!=hashlib.sha256(b'account:Pool').digest()[:8] or p['quoteMint']!=SOL:raise ValueError('proof')
 for offset,k in ((43,'mint'),(75,'quoteMint'),(139,'baseVault'),(171,'quoteVault')):
  if not key32(p[k]) or raw[offset:offset+32]!=unb58(p[k]):raise ValueError('vault')
 # The authenticated Node issuer has independently verified the PDA. This worker
 # only accepts that issuer's scope and independently checks the exact raw fields.
 return p
def rpc(api,p,cursor):
 params={'commitment':'finalized','encoding':'jsonParsed','maxSupportedTransactionVersion':1,'transactionDetails':'full','sortOrder':'desc','limit':LIMIT,'filters':{'status':'succeeded','tokenAccounts':'balanceChanged','tokenTransfer':{'mint':p['mint'],'direction':'any'}}}
 if cursor:params['paginationToken']=cursor
 body=enc({'jsonrpc':'2.0','id':1,'method':'getTransactionsForAddress','params':[p['address'],params]})
 c=http.client.HTTPSConnection('mainnet.helius-rpc.com',443,timeout=12,context=ssl.create_default_context())
 try:
  c.request('POST','/?api-key='+api,body,{'Content-Type':'application/json','Accept-Encoding':'gzip'})
  r=c.getresponse()
  if r.status!=200:raise ValueError('provider_unavailable')
  raw=r.read(16*1024*1024+1)
  if len(raw)>16*1024*1024:raise ValueError('too_large')
  if r.getheader('Content-Encoding')=='gzip':
   with gzip.GzipFile(fileobj=io.BytesIO(raw)) as z:raw=z.read(48*1024*1024+1)
  if len(raw)>48*1024*1024:raise ValueError('too_large')
  d=json.loads(raw)
  if 'error' in d or d.get('id')!=1:raise ValueError('provider_error')
  x=d['result'];rows=x['data'];n=x.get('paginationToken')
  if not isinstance(rows,list) or len(rows)>LIMIT or n is not None and (not isinstance(n,str) or not 1<=len(n)<=256 or n==cursor or not rows):raise ValueError('page')
  return rows,n
 finally:c.close()
def result(db,scope,p,status):
 rows=[json.loads(r[0]) for r in db.execute('select evidence from rows where scope=?',(scope,))]
 scan=db.execute('select cursor,pages,done from scans where scope=?',(scope,)).fetchone()
 one=[x for x in rows if x['status']=='single_swap_instruction_with_opposite_vault_delta'];multi=[x for x in rows if x['status']=='multiple_same_direction_swap_instructions_net_only']
 return dict(provider='Helius',mint=p['mint'],pool=p['address'],status=status,marketComplete=False,walletPnLProven=False,transactions=len(rows),singleSwaps=len(one),buys=sum(x['side']=='buy' for x in one),sells=sum(x['side']=='sell' for x in one),multiSameDirection=len(multi),intermediate=sum(x['routeRole']=='intermediate' for x in one),endpoint=sum(x['routeRole']=='endpoint' for x in one),unresolved=len(rows)-len(one)-len(multi),pages=scan[1] if scan else 0,hasContinuation=bool(not scan or not scan[2]),buyQuoteRaw=str(sum(abs(int(x['quoteNetRaw'])) for x in one if x['side']=='buy')),sellQuoteRaw=str(sum(abs(int(x['quoteNetRaw'])) for x in one if x['side']=='sell')))
def execute(db,d,p,api):
 scope=':'.join((d['owner'],d['mint'],d['pool'],p['dataSha256']));day=datetime.datetime.now(datetime.timezone.utc).date().isoformat()
 with db:
  if db.execute('insert or ignore into requests values(?)',(d['requestId'],)).rowcount!=1:return None
  scan=db.execute('select cursor,pages,done,lastslot,lastindex from scans where scope=?',(scope,)).fetchone()
  if scan and scan[2]:return result(db,scope,p,'exhausted')
  n=db.execute('select count(*) from rows where scope=?',(scope,)).fetchone()[0]
  used=db.execute('select spent from budget where day=?',(day,)).fetchone()
  if n+LIMIT>PER_SCAN or (used[0] if used else 0)+30>DAILY:return result(db,scope,p,'budget')
  db.execute('insert into budget values(?,30) on conflict(day) do update set spent=spent+30',(day,))
 try:
  rows,cursor=rpc(api,p,scan[0] if scan else None);verified=[];seen=set();prev=(scan[3],scan[4]) if scan else None
  for r in rows:
   order=(r['slot'],r['transactionIndex']);sig=r['transaction']['signatures'][0]
   if len(unb58(sig))!=64 or not all(type(v) is int and v>=0 for v in order) or prev and order>=prev or sig in seen:raise ValueError('order')
   prev=order;seen.add(sig)
   try:x=classify(r,p)
   except (ValueError,TypeError,KeyError,IndexError,AttributeError):x={'signature':sig,'status':'unknown','side':'','routeRole':'','quoteNetRaw':''}
   verified.append((scope,sig,enc(x)))
  with db:
   db.executemany('insert into rows values(?,?,?)',verified)
   db.execute('insert into scans values(?,?,?,?,?,?) on conflict(scope) do update set cursor=excluded.cursor,pages=excluded.pages,done=excluded.done,lastslot=excluded.lastslot,lastindex=excluded.lastindex',(scope,cursor,(scan[1] if scan else 0)+1,int(cursor is None),*(prev or (0,0))))
  return result(db,scope,p,'exhausted' if cursor is None else 'evidence')
 except Exception:return result(db,scope,p,'unavailable')
def main():
 a=argparse.ArgumentParser();a.add_argument('--spool',type=Path,required=True);a.add_argument('--secret',type=Path,required=True);a.add_argument('--db',type=Path,required=True);a.add_argument('--key-file',type=Path);a.add_argument('--once',action='store_true');args=a.parse_args()
 api=os.environ.pop('HELIUS_BATCH_API_KEY','')
 if args.key_file:
  # File must be restricted by deployer. Windows DPAPI may be decrypted into
  # process environment by the existing vault launcher; never log key material.
  api=args.key_file.read_text().strip()
 if not re.fullmatch(r'[A-Za-z0-9_-]{20,128}',api):raise SystemExit('missing provider credential')
 secret=bytes.fromhex(args.secret.read_text().strip())
 if len(secret)!=32:raise SystemExit('bad bridge secret')
 for folder in ('requests','responses','snapshots'):(args.spool/folder).mkdir(parents=True,exist_ok=True)
 db=sqlite3.connect(args.db);db.executescript('create table if not exists requests(id primary key);create table if not exists budget(day primary key,spent);create table if not exists scans(scope primary key,cursor,pages,done,lastslot,lastindex);create table if not exists rows(scope,sig,evidence,primary key(scope,sig));')
 while True:
  for f in sorted((args.spool/'requests').glob('*.json')):
   try:
    d=read_signed(f,secret);p=validate(d,int(time.time()))
    if f.stem!=d['requestId']:raise ValueError('file')
    x=execute(db,d,p,api)
    if x is None:continue
    b={k:d[k] for k in ('owner','mint','pool','requestId')};b.update(proofSha=p['dataSha256'],result=x)
    atomic(args.spool/'snapshots'/('-'.join((d['owner'],d['mint'],d['pool']))+'.json'),signed(b,secret))
    atomic(args.spool/'responses'/f.name,signed(b,secret))
   except Exception:pass
   finally:f.unlink(missing_ok=True)
  if args.once:return
  time.sleep(.25)
if __name__=='__main__':main()
