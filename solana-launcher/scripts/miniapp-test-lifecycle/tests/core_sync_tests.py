
from __future__ import annotations
import hashlib,hmac,json,sqlite3,tempfile,time,unittest,sys
from datetime import datetime,timedelta,timezone
from pathlib import Path
from contextlib import closing
from urllib.parse import urlencode,parse_qsl
from uuid import uuid4
sys.path.insert(0,str(Path(__file__).parents[1]/"runner"))
from telegram_test_core_sync import *
import httpx
UTC=timezone.utc;BOT='synthetic-core-sync-fixture';TG='654321';PW='A'*32
def sign(tgid=int(TG),age=0):
 d={'auth_date':str(int(time.time())-age),'user':json.dumps({'id':tgid,'username':'Fixture_Name'},separators=(',',':'))}
 k=hmac.new(b'WebAppData',BOT.encode(),hashlib.sha256).digest();d['hash']=hmac.new(k,'\n'.join(f'{k}={v}' for k,v in sorted(d.items())).encode(),hashlib.sha256).hexdigest();return urlencode(d)
def verify(raw):
 pairs=parse_qsl(raw,strict_parsing=True);d=dict(pairs)
 if len(d)!=len(pairs):raise ValueError()
 proof=d.pop('hash');k=hmac.new(b'WebAppData',BOT.encode(),hashlib.sha256).digest();expected=hmac.new(k,'\n'.join(f'{k}={v}' for k,v in sorted(d.items())).encode(),hashlib.sha256).hexdigest()
 if not hmac.compare_digest(proof,expected):raise ValueError()
 return json.loads(d['user']),d
class Tests(unittest.IsolatedAsyncioTestCase):
 def setUp(self):
  self.t=tempfile.TemporaryDirectory(prefix='synthetic-sync-');p=Path(self.t.name)/'miniapp-test-run-fixture';p.mkdir();(p/'isolated-test-only').write_text(MARKER);self.db=p/'telegram-test.sqlite3';self.uid=uuid4();self.payload='sub:'+'a'*64;self.expiry=(datetime.now(UTC)+timedelta(days=7)).replace(tzinfo=None).isoformat();self.fake_hash='$bcrypt-sha256$v=2,t=2b,r=12$'+'A'*22+'$'+'B'*31
  with closing(sqlite3.connect(self.db)) as c,c:
   c.executescript("""CREATE TABLE users(id TEXT PRIMARY KEY,telegram_id TEXT,email TEXT,subscription_expires_at TEXT,hashed_password TEXT,is_active INTEGER,is_superuser INTEGER);CREATE TABLE auth_logs(id TEXT PRIMARY KEY,user_id TEXT,telegram_id TEXT,event_type TEXT,provider TEXT,success INTEGER,created_at TEXT,meta TEXT);CREATE TABLE subscription_orders(payload TEXT PRIMARY KEY,telegram_user_id INTEGER,login TEXT,currency TEXT,total_amount INTEGER,status TEXT,recipient_wallet TEXT,payment_reference TEXT,payment_url TEXT,payment_signature TEXT);CREATE TABLE subscription_order_audit_events(id INTEGER PRIMARY KEY,order_payload TEXT);CREATE TABLE subscription_payment_evidence(id INTEGER PRIMARY KEY,order_payload TEXT);CREATE TABLE telegram_test_hard_delete_pending(telegram_id TEXT PRIMARY KEY);CREATE TABLE telegram_test_hard_delete_pending_v2(telegram_id TEXT PRIMARY KEY);""")
  self.store=SQLiteSyncStore(self.db);self.store.provision_explicitly()
  with closing(sqlite3.connect(self.db)) as c,c:
   c.execute("INSERT INTO users VALUES(?,?,?,?,?,?,?)",(self.uid.hex,TG,'fixture_login',self.expiry,self.fake_hash,1,0));c.execute("INSERT INTO subscription_orders VALUES(?,?,?,?,?,?,?,?,?,?)",(self.payload,int(TG),'fixture_login','DEMO',0,'paid',None,None,None,None));c.execute("INSERT INTO auth_logs VALUES(?,?,?,?,?,?,?,?)",(uuid4().hex,self.uid.hex,TG,'telegram_login','telegram',1,datetime.now(UTC).replace(tzinfo=None).isoformat(),json.dumps({'telegram_identity_source':'signed_init_data','telegram_username':None})))
  self.calls=[];self.commit_seen=set();self.mode='normal';self.key='fixture-key-'+'X'*40
  def handler(req):
   assert req.headers['X-Test-Credential-Sync-Key']==self.key
   body=json.loads(req.content);assert set(body)=={'request_id','user_id','telegram_id','login','expires_at','password_hash','demo_grant_id','proof_timestamp'}
   assert 'password' not in body and 'initData' not in body
   self.calls.append(body['request_id'])
   if self.mode=='denied':return httpx.Response(409,json={'error':'disabled'})
   already=body['request_id'] in self.commit_seen
   self.commit_seen.add(body['request_id'])
   if self.mode=='ack_lost':raise httpx.ReadTimeout('synthetic timeout',request=req)
   return httpx.Response(200,json={'request_id':body['request_id'],'user_id':str(uuid4()) if self.mode=='wrong' else body['user_id'],'status':'already_committed' if already else 'committed','generation':0,'login':body['login'],'expires_at':body['expires_at']})
  self.authority=HttpCoreAuthority('http://127.0.0.1:9999',self.key,transport=httpx.MockTransport(handler))
 def tearDown(self):self.t.cleanup()
 def update(self,sql,args=()):
  with closing(sqlite3.connect(self.db)) as c,c:c.execute(sql,args)
 async def go(self,raw=None,payload=None,authority=True):
  return await sync_paid(init_data=raw or sign(),payload=payload or self.payload,verify_signed=verify,store=self.store,authority=self.authority if authority else None)
 async def test_legacy_exclusion_atomic_restart_and_no_replay(self):
  # Construct independent pre-activation schema/data from the fresh fixture.
  # Remove the empty journal and immutable cutoff only in this disposable DB.
  with closing(sqlite3.connect(self.db)) as c,c:
   c.execute(f"DROP TABLE {TABLE}");c.execute(f"DROP TABLE {ACTIVATION}");c.execute(f"DROP TABLE {LEGACY}")
  self.store.provision_explicitly()
  for _ in range(2):
   self.store=SQLiteSyncStore(self.db)
   with self.assertRaises(SyncDenied):await self.go()
   self.assertFalse(self.calls)
  with closing(sqlite3.connect(self.db)) as c,c:
   self.assertEqual(c.execute(f"SELECT COUNT(*) FROM {LEGACY}").fetchone()[0],3)
   with self.assertRaises(sqlite3.IntegrityError):c.execute(f"DELETE FROM {LEGACY}")
  # New UUID alone cannot reuse legacy paid order; fresh UUID + new order works.
  new=uuid4().hex
  self.update("UPDATE users SET id=?",(new,));self.update("UPDATE auth_logs SET user_id=?",(new,))
  with self.assertRaises(SyncDenied):await self.go()
  self.assertFalse(self.calls)
  self.payload='sub:'+'b'*64
  self.update("UPDATE subscription_orders SET payload=?",(self.payload,))
  req=await self.go();self.assertEqual(req.snapshot.user_id,str(UUID(new)))
  self.assertEqual(len(self.calls),1)
 async def test_missing_cutoff_fails_closed(self):
  self.update(f"DROP TABLE {ACTIVATION}")
  self.store=SQLiteSyncStore(self.db)
  with self.assertRaises(SyncDenied):await self.go()
  self.assertFalse(self.calls)
 async def test_missing_legacy_table_fails_closed(self):
  self.update(f"DROP TABLE {LEGACY}")
  with self.assertRaises(SyncDenied):await self.go()
  self.assertFalse(self.calls)
 async def test_exact_hash_delivery_once(self):
  req=await self.go();self.assertEqual(req.snapshot.password_hash,self.fake_hash)
  delivered=await deliver_synced_password(request=req,payload=self.payload,store=self.store,recover_password=lambda p:PW,verify_password=lambda p,h:p==PW and h==self.fake_hash)
  self.assertEqual(delivered.password,PW)
  with self.assertRaises(SyncDenied):await deliver_synced_password(request=req,payload=self.payload,store=self.store,recover_password=lambda p:PW,verify_password=lambda p,h:True)
  with self.assertRaises(SyncDenied):await self.go()
  self.assertEqual(len(self.calls),1)
 async def test_ack_lost_same_request_retry(self):
  self.mode='ack_lost'
  with self.assertRaises(SyncPending):await self.go()
  self.mode='normal';req=await self.go()
  self.assertEqual(self.calls,[req.request_id,req.request_id]);self.assertEqual(len(self.commit_seen),1)
 async def test_core_disabled_conflict_no_delivery(self):
  self.mode='denied'
  with self.assertRaises(SyncDenied):await self.go()
  self.assertEqual(len(self.commit_seen),0)
 async def test_wrong_receipt_no_commit_locally(self):
  self.mode='wrong'
  with self.assertRaises(SyncPending):await self.go()
  with closing(sqlite3.connect(self.db)) as c:self.assertEqual(c.execute(f"SELECT state FROM {TABLE}").fetchone()[0],'pending')
 async def test_default_off(self):
  with self.assertRaises(SyncDenied):await self.go(authority=False)
  self.assertFalse(self.calls)
 async def test_pending_delete_denied(self):
  self.update("INSERT INTO telegram_test_hard_delete_pending VALUES(?)",(TG,))
  with self.assertRaises(SyncDenied):await self.go()
  self.assertFalse(self.calls)
 async def test_disabled_test_denied(self):
  self.update("UPDATE users SET is_active=0")
  with self.assertRaises(SyncDenied):await self.go()
 async def test_tampered_signed(self):
  with self.assertRaises(SyncDenied):await self.go(sign().replace('Fixture_Name','Modified_Name'))
 async def test_stale_signed(self):
  with self.assertRaises(SyncDenied):await self.go(sign(age=121))
 async def test_wrong_signed_id(self):
  with self.assertRaises(SyncDenied):await self.go(sign(9999))
 async def test_wrong_order_payload(self):
  with self.assertRaises(SyncDenied):await self.go(payload='sub:'+'b'*64)
 async def test_payment_denied(self):
  self.update("UPDATE subscription_orders SET payment_signature='not-null'")
  with self.assertRaises(SyncDenied):await self.go()
 async def test_unproven_user_denied(self):
  self.update("UPDATE auth_logs SET meta='{}'")
  with self.assertRaises(SyncDenied):await self.go()
 async def test_changed_hash_never_overwrite(self):
  await self.go();self.update("UPDATE users SET hashed_password=?",('$2b$12$'+'A'*53,))
  with self.assertRaises(SyncDenied):await self.go()
  self.assertEqual(len(self.calls),1)
 async def test_missing_ciphertext_no_delivery(self):
  req=await self.go()
  with self.assertRaises(SyncDenied):await deliver_synced_password(request=req,payload=self.payload,store=self.store,recover_password=lambda p:None,verify_password=lambda p,h:False)
  with closing(sqlite3.connect(self.db)) as c:self.assertEqual(c.execute(f"SELECT state FROM {TABLE}").fetchone()[0],'committed')
 def test_remote_url_rejected(self):
  with self.assertRaises(SyncDenied):HttpCoreAuthority('https://outside.invalid:443','K'*40)
if __name__=='__main__':unittest.main(verbosity=2)

