
from pathlib import Path
import tempfile,sqlite3,sys,secrets,unittest,hashlib
from contextlib import closing
from datetime import datetime,timezone,timedelta
from uuid import uuid4
sys.path.insert(0,str(Path(__file__).parents[1]/'runner'))
from telegram_test_hard_delete_general import *
class Tests(unittest.TestCase):
 def setUp(self):
  self.t=tempfile.TemporaryDirectory(prefix='synthetic-general-delete-');p=Path(self.t.name)/'miniapp-test-run-fixture';p.mkdir();(p/'isolated-test-only').write_text(MARKER);self.db=p/'telegram-test.sqlite3';self.uid=uuid4();self.op=uuid4();self.tid='654321';expiry=(datetime.now(timezone.utc)+timedelta(days=7)).isoformat()
  with closing(sqlite3.connect(self.db)) as c,c:
   c.executescript("""CREATE TABLE users(id TEXT PRIMARY KEY,telegram_id TEXT,email TEXT,is_active INTEGER,is_superuser INTEGER,subscription_expires_at TEXT);CREATE TABLE auth_logs(id TEXT PRIMARY KEY,user_id TEXT,telegram_id TEXT);CREATE TABLE subscription_orders(payload TEXT PRIMARY KEY,telegram_user_id INTEGER,login TEXT,currency TEXT,total_amount INTEGER,status TEXT,recipient_wallet TEXT,payment_reference TEXT,payment_url TEXT,payment_signature TEXT);CREATE TABLE subscription_order_audit_events(id INTEGER PRIMARY KEY,order_payload TEXT REFERENCES subscription_orders(payload));CREATE TABLE subscription_payment_evidence(id INTEGER PRIMARY KEY,order_payload TEXT REFERENCES subscription_orders(payload));CREATE TABLE telegram_test_credential_sync(user_id TEXT,telegram_id TEXT,login TEXT,demo_grant_id TEXT,expires_at TEXT,state TEXT);""")
   c.execute("INSERT INTO users VALUES(?,?,?,?,?,?)",(self.uid.hex,self.tid,'fixture',1,0,expiry));c.execute("INSERT INTO subscription_orders VALUES(?,?,?,?,?,?,?,?,?,?)",('demo',int(self.tid),'fixture','DEMO',0,'paid',None,None,None,None));c.execute("INSERT INTO auth_logs VALUES(?,?,?)",(uuid4().hex,self.uid.hex,self.tid));c.execute("INSERT INTO telegram_test_credential_sync VALUES(?,?,?,?,?,?)",(str(self.uid),self.tid,'fixture',hashlib.sha256(b'demo').hexdigest(),expiry,'delivered'))
  self.store=TestDeleteStore(self.db,secrets.token_bytes(32));self.store.provision_explicitly(); self.a=Authorization(str(self.op),str(self.uid),self.tid,2)
 def tearDown(self):self.t.cleanup()
 def test_full_four_phase_and_idempotent(self):
  prep=self.store.prepare(self.a);self.assertEqual(self.store.prepare(self.a),prep);self.assertTrue(registration_blocked(self.db,self.tid))
  result=self.store.complete(self.a,prep);self.assertEqual(self.store.complete(self.a,prep),result);self.assertTrue(registration_blocked(self.db,self.tid))
  with closing(sqlite3.connect(self.db)) as c:self.assertEqual(counts(c),(0,0,0));self.assertEqual(c.execute(f"SELECT phase FROM {PENDING}").fetchone()[0],'test_deleted_pending_finalize');self.assertEqual(c.execute("SELECT COUNT(*) FROM telegram_test_credential_sync").fetchone()[0],0)
  self.assertTrue(self.store.finalize(self.a,result));self.assertFalse(registration_blocked(self.db,self.tid));self.assertTrue(self.store.finalize(self.a,result))
  with closing(sqlite3.connect(self.db)) as c:self.assertEqual(verified_resume_counts(c),(0,0,0))
 def test_no_finalize_before_exact_core_and_test_delete(self):
  self.store.prepare(self.a)
  with self.assertRaises(DeleteDenied):self.store.finalize(self.a,str(uuid4()))
  self.assertTrue(registration_blocked(self.db,self.tid))
 def test_wrong_finalize_receipt_retains_gate(self):
  prep=self.store.prepare(self.a);receipt=self.store.complete(self.a,prep)
  with self.assertRaises(DeleteDenied):self.store.finalize(Authorization(str(self.op),str(self.uid),self.tid,3),receipt)
  self.assertTrue(registration_blocked(self.db,self.tid))
 def test_restart_after_partial_does_not_allow_empty(self):
  prep=self.store.prepare(self.a);self.store.complete(self.a,prep)
  with closing(sqlite3.connect(self.db)) as c:
   with self.assertRaises(DeleteDenied):verified_resume_counts(c)
  self.assertTrue(registration_blocked(self.db,self.tid))
 def test_legacy_or_forged_sync_ledger_rejected(self):
  with closing(sqlite3.connect(self.db)) as c,c:c.execute("DELETE FROM telegram_test_credential_sync")
  with self.assertRaises(DeleteDenied):self.store.prepare(self.a)
  self.assertFalse(registration_blocked(self.db,self.tid))
if __name__=='__main__':unittest.main(verbosity=2)

