
from pathlib import Path
import tempfile,sqlite3,sys,secrets,unittest,hashlib,hmac,json,time
from contextlib import closing
from datetime import datetime,timezone,timedelta
from uuid import uuid4
from urllib.parse import urlencode,parse_qsl
import httpx
from fastapi import FastAPI
sys.path.insert(0,str(Path(__file__).parents[1]/'runner'))
from telegram_test_hard_delete_general import *
from telegram_test_core_sync import SQLiteSyncStore, HttpCoreAuthority, ACTIVATION, LEGACY, TABLE
from test_lifecycle_routes import make_lifecycle_router,CoreDeleteAuthority
KEY='admin-fixture-'+'x'*40; FRONT='front-fixture-'+'y'*40; ISS='issuer-fixture-'+'z'*40; SYNC='sync-fixture-'+'q'*40; TG='654321'; BOT=b'synthetic-test-fixture'
def signed(tg=int(TG)):
 d={'auth_date':str(int(time.time())),'user':json.dumps({'id':tg})};k=hmac.new(b'WebAppData',BOT,hashlib.sha256).digest();d['hash']=hmac.new(k,'\n'.join(f'{k}={v}' for k,v in sorted(d.items())).encode(),hashlib.sha256).hexdigest();return urlencode(d)
def verify(raw):
 d=dict(parse_qsl(raw,strict_parsing=True));got=d.pop('hash');k=hmac.new(b'WebAppData',BOT,hashlib.sha256).digest();expected=hmac.new(k,'\n'.join(f'{k}={v}' for k,v in sorted(d.items())).encode(),hashlib.sha256).hexdigest()
 if not hmac.compare_digest(got,expected):raise ValueError()
 return json.loads(d['user']),d
class Tests(unittest.IsolatedAsyncioTestCase):
 def setUp(self):
  self.t=tempfile.TemporaryDirectory(prefix='synthetic-routes-');p=Path(self.t.name)/'miniapp-test-run-fixture';p.mkdir();(p/'isolated-test-only').write_text(MARKER);self.db=p/'telegram-test.sqlite3';self.uid=uuid4();self.op=uuid4();self.payload='sub:'+'a'*64;self.expiry=(datetime.now(timezone.utc)+timedelta(days=7)).isoformat();self.hash='$bcrypt-sha256$v=2,t=2b,r=12$'+'A'*22+'$'+'B'*31
  with closing(sqlite3.connect(self.db)) as c,c:
   c.executescript("""CREATE TABLE users(id TEXT PRIMARY KEY,telegram_id TEXT,email TEXT,is_active INTEGER,is_superuser INTEGER,subscription_expires_at TEXT,hashed_password TEXT);
CREATE TABLE auth_logs(id TEXT PRIMARY KEY,user_id TEXT,telegram_id TEXT,provider TEXT,event_type TEXT,success INTEGER,created_at TEXT,meta TEXT);
CREATE TABLE subscription_orders(payload TEXT PRIMARY KEY,telegram_user_id INTEGER,login TEXT,currency TEXT,total_amount INTEGER,status TEXT,recipient_wallet TEXT,payment_reference TEXT,payment_url TEXT,payment_signature TEXT);
CREATE TABLE subscription_order_audit_events(id INTEGER PRIMARY KEY,order_payload TEXT REFERENCES subscription_orders(payload));CREATE TABLE subscription_payment_evidence(id INTEGER PRIMARY KEY,order_payload TEXT REFERENCES subscription_orders(payload));
CREATE TABLE telegram_test_hard_delete_pending(telegram_id TEXT PRIMARY KEY);""")
  self.delete=TestDeleteStore(self.db,secrets.token_bytes(32));self.delete.provision_explicitly();self.sync=SQLiteSyncStore(self.db);self.sync.provision_explicitly()
  with closing(sqlite3.connect(self.db)) as c,c:
   c.execute("INSERT INTO users VALUES(?,?,?,?,?,?,?)",(self.uid.hex,TG,'fixture_login',1,0,self.expiry,self.hash));c.execute("INSERT INTO subscription_orders VALUES(?,?,?,?,?,?,?,?,?,?)",(self.payload,int(TG),'fixture_login','DEMO',0,'paid',None,None,None,None));c.execute("INSERT INTO auth_logs VALUES(?,?,?,?,?,?,?,?)",(uuid4().hex,self.uid.hex,TG,'telegram','telegram_login',1,datetime.now(timezone.utc).isoformat(),json.dumps({'telegram_identity_source':'signed_init_data'})))
  self.calls=[];self.fail_commit=False;self.fail_finalize=False;self.wrong_legacy_receipt=False;self.core_status="authorized"
  def handler(req):
   b=json.loads(req.content);kind=req.url.path.split('/')[-1];self.calls.append(kind)
   if kind=='credential-sync':
    assert req.headers['X-Test-Credential-Sync-Key']==SYNC and b['password_hash']==self.hash and 'password' not in b
    return httpx.Response(200,json={'request_id':b['request_id'],'user_id':b['user_id'],'status':'committed','generation':0,'login':b['login'],'expires_at':b['expires_at']})
   assert req.headers['X-Test-Account-Delete-Issuer-Key']==ISS
   if kind=='commit' and self.fail_commit:raise httpx.ReadTimeout('fixture')
   if kind=='finalize' and self.fail_finalize:raise httpx.ReadTimeout('fixture')
   d={'operation_id':b['operation_id'],'user_id':b['user_id'],'revoked_generation':b['revoked_generation'],'status':{'status':self.core_status,'commit':'core_deleted','finalize':'completed'}[kind]}
   if 'legacy_grant_digest' in b:d['legacy_grant_digest']='f'*64 if self.wrong_legacy_receipt else b['legacy_grant_digest']
   return httpx.Response(200,json=d)
  tr=httpx.MockTransport(handler);d=CoreDeleteAuthority('http://127.0.0.1:9999',ISS,tr);s=HttpCoreAuthority('http://127.0.0.1:9999',SYNC,transport=tr)
  app=FastAPI();app.include_router(make_lifecycle_router(delete_store=self.delete,delete_authority=d,delete_admin_key=KEY,sync_store=self.sync,sync_authority=s,sync_front_key=FRONT,verify_signed=verify,recover_password=lambda p:'A'*32,verify_password=lambda p,h:p=='A'*32 and h==self.hash));self.app=app
  self.auth={'operation_id':str(self.op),'user_id':str(self.uid),'telegram_id':TG,'revoked_generation':1,'scope':SCOPE}
 def tearDown(self):self.t.cleanup()
 async def post(self,path,b,key,header):
  async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app),base_url='http://fixture.invalid') as c:return await c.post(path,json=b,headers={header:key})
 async def sync_post(self,raw=None,key=FRONT):return await self.post('/api/v1/test-admin/core-credential-sync',{'initData':raw or signed(),'login':'fixture_login'},key,'X-Test-Credential-Sync-Front-Key')
 async def delete_post(self,key=KEY):return await self.post('/api/v1/test-admin/hard-delete/prepare',self.auth,key,'X-Test-Hard-Delete-Admin-Key')
 def legacy_mode(self):
  # Synthetic pre-activation user: rebuild initially empty cutoff after fixture insert.
  with closing(sqlite3.connect(self.db)) as c,c:
   c.execute(f"DROP TABLE {TABLE}");c.execute(f"DROP TABLE {ACTIVATION}");c.execute(f"DROP TABLE {LEGACY}")
  SQLiteSyncStore(self.db).provision_explicitly()
  self.auth["revoked_generation"]=0;self.auth["legacy_grant_digest"]=hashlib.sha256(self.payload.encode()).hexdigest()
 async def test_legacy_delete_and_reregister_same_telegram(self):
  self.legacy_mode()
  r=await self.sync_post();self.assertEqual(r.status_code,409);self.assertFalse(self.calls)
  r=await self.delete_post();self.assertEqual(r.json()['status'],'completed');self.assertEqual(r.json()['legacy_grant_digest'],self.auth["legacy_grant_digest"])
  self.assertFalse(registration_blocked(self.db,TG));self.assertEqual(self.calls,['status','commit','finalize'])
  with closing(sqlite3.connect(self.db)) as c,c:
   self.assertEqual(counts(c),(0,0,0));self.assertEqual(verified_resume_counts(c),(0,0,0))
   self.assertEqual(c.execute(f"SELECT COUNT(*) FROM {LEGACY}").fetchone()[0],3)
   uid=uuid4().hex;payload='sub:'+'b'*64
   c.execute("INSERT INTO users VALUES(?,?,?,?,?,?,?)",(uid,TG,'fixture_login',1,0,self.expiry,self.hash))
   c.execute("INSERT INTO subscription_orders VALUES(?,?,?,?,?,?,?,?,?,?)",(payload,int(TG),'fixture_login','DEMO',0,'paid',None,None,None,None))
   c.execute("INSERT INTO auth_logs VALUES(?,?,?,?,?,?,?,?)",(uuid4().hex,uid,TG,'telegram','telegram_login',1,datetime.now(timezone.utc).isoformat(),json.dumps({'telegram_identity_source':'signed_init_data'})))
  r=await self.sync_post();self.assertEqual(r.status_code,200);self.assertTrue(r.json()['websiteReady'])
  r=await self.sync_post();self.assertEqual(r.status_code,409)
 async def test_legacy_delete_denies_different_digest_and_synced_user(self):
  self.auth['revoked_generation']=0;self.auth['legacy_grant_digest']=hashlib.sha256(self.payload.encode()).hexdigest()
  await self.sync_post()
  r=await self.delete_post();self.assertEqual(r.json()['status'],'pending');self.assertFalse(registration_blocked(self.db,TG))
  self.assertEqual(self.calls,['credential-sync','status'])
 async def test_legacy_delete_denies_wrong_digest_and_unsigned_history(self):
  self.legacy_mode();good=self.auth['legacy_grant_digest'];self.auth['legacy_grant_digest']='f'*64
  r=await self.delete_post();self.assertEqual(r.json()['status'],'pending');self.assertFalse(registration_blocked(self.db,TG))
  self.auth['legacy_grant_digest']=good;self.wrong_legacy_receipt=True
  r=await self.delete_post();self.assertEqual(r.json()['status'],'pending');self.assertFalse(registration_blocked(self.db,TG))
  self.wrong_legacy_receipt=False
  with closing(sqlite3.connect(self.db)) as c,c:c.execute("UPDATE auth_logs SET meta='{}'")
  r=await self.delete_post();self.assertEqual(r.json()['status'],'pending');self.assertFalse(registration_blocked(self.db,TG))
  self.assertEqual(self.calls,['status','status','status'])
 async def test_legacy_delete_denies_reassociated_uuid(self):
  # Both UUID/order digests were recorded, but a different Telegram ID cannot
  # inherit a pre-activation binding. Preserve unrelated historical records.
  self.legacy_mode()
  new_tg='654999'
  with closing(sqlite3.connect(self.db)) as c,c:
   c.execute("UPDATE users SET telegram_id=?",(new_tg,))
   c.execute("UPDATE auth_logs SET telegram_id=?",(new_tg,))
   c.execute("UPDATE subscription_orders SET telegram_user_id=?",(int(new_tg),))
  self.auth['telegram_id']=new_tg
  r=await self.delete_post();self.assertEqual(r.json()['status'],'pending')
  self.assertFalse(registration_blocked(self.db,new_tg));self.assertEqual(self.calls,['status'])
 async def test_legacy_reconcile_exact_digest_after_restart(self):
  self.legacy_mode();self.fail_commit=True
  r=await self.delete_post();self.assertEqual(r.json()['status'],'pending');self.assertTrue(registration_blocked(self.db,TG))
  self.core_status='core_deleted';self.fail_commit=False
  r=await self.post('/api/v1/test-admin/hard-delete/reconcile',{'operation_id':str(self.op)},KEY,'X-Test-Hard-Delete-Admin-Key')
  self.assertEqual(r.json()['status'],'completed');self.assertFalse(registration_blocked(self.db,TG))
  self.assertEqual(self.calls,['status','commit','status','finalize'])
 async def test_sync_route_key_and_delivery_once(self):
  r=await self.sync_post(key=KEY);self.assertEqual(r.status_code,403)
  r=await self.sync_post();self.assertEqual(r.status_code,200);self.assertTrue(r.json()['websiteReady']);self.assertEqual(r.headers['cache-control'],'no-store')
  r=await self.sync_post();self.assertEqual(r.status_code,409);self.assertEqual(self.calls,['credential-sync'])
 async def test_signed_tamper_no_call(self):
  raw=signed().replace(str(TG),'654322');r=await self.sync_post(raw);self.assertEqual(r.status_code,401);self.assertFalse(self.calls)
 async def test_four_phase_route_separate_keys_and_no_retry(self):
  await self.sync_post();r=await self.delete_post(key=ISS);self.assertEqual(r.status_code,403)
  r=await self.delete_post();self.assertEqual(r.json()['status'],'completed');self.assertEqual(self.calls,['credential-sync','status','commit','finalize']);self.assertFalse(registration_blocked(self.db,TG))
  r=await self.delete_post();self.assertEqual(r.json()['status'],'completed');self.assertEqual(self.calls,['credential-sync','status','commit','finalize'])
 async def test_ambiguous_commit_gate_retained(self):
  await self.sync_post();self.fail_commit=True;r=await self.delete_post();self.assertEqual(r.json()['status'],'pending');self.assertTrue(registration_blocked(self.db,TG))
  r=await self.delete_post();self.assertEqual(r.json()['status'],'pending');self.assertEqual(self.calls,['credential-sync','status','commit'])
 async def test_ambiguous_finalize_gate_retained(self):
  await self.sync_post();self.fail_finalize=True;r=await self.delete_post();self.assertEqual(r.json()['status'],'pending');self.assertTrue(registration_blocked(self.db,TG))
  with closing(sqlite3.connect(self.db)) as c:self.assertEqual(counts(c),(0,0,0))
  r=await self.delete_post();self.assertEqual(r.json()['status'],'pending');self.assertEqual(self.calls,['credential-sync','status','commit','finalize'])
 async def test_reconcile_requires_proven_core_deletion(self):
  await self.sync_post();self.fail_commit=True;await self.delete_post()
  r=await self.post('/api/v1/test-admin/hard-delete/reconcile',{'operation_id':str(self.op)},KEY,'X-Test-Hard-Delete-Admin-Key')
  self.assertEqual(r.json()['action'],'manual_core_commit_required');self.assertEqual(self.calls,['credential-sync','status','commit','status']);self.assertTrue(registration_blocked(self.db,TG))
  self.core_status='core_deleted';self.fail_commit=False
  r=await self.post('/api/v1/test-admin/hard-delete/reconcile',{'operation_id':str(self.op)},KEY,'X-Test-Hard-Delete-Admin-Key')
  self.assertEqual(r.json()['status'],'completed');self.assertEqual(self.calls,['credential-sync','status','commit','status','status','finalize']);self.assertFalse(registration_blocked(self.db,TG))
 async def test_no_paid_order_returns_404_not_new_credential(self):
  with closing(sqlite3.connect(self.db)) as c,c:c.execute("DELETE FROM subscription_orders")
  r=await self.sync_post();self.assertEqual(r.status_code,404);self.assertEqual(r.json()['error'],'NO_PAID_TEST_GRANT');self.assertFalse(self.calls)
if __name__=='__main__':unittest.main(verbosity=2)

