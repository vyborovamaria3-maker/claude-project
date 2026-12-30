
"""General local TEST/DEMO hard-delete adapter; never mount in production."""
from __future__ import annotations
from dataclasses import dataclass
from contextlib import closing
from datetime import datetime,timezone
from pathlib import Path
from uuid import UUID,uuid4
import hashlib,hmac,re,sqlite3
from telegram_test_core_sync import ACTIVATION,LEGACY,hash_digest,legacy_binding_digest
SCOPE="telegram-test-demo-hard-delete"
MARKER="Telegram test only; never use for production"
PENDING="telegram_test_hard_delete_pending_v2"
AUDIT="telegram_test_hard_delete_audit_v2"
SYNC="telegram_test_credential_sync"
DDL=f"""CREATE TABLE {PENDING} (
 operation_id TEXT PRIMARY KEY,user_id TEXT UNIQUE NOT NULL,telegram_id TEXT UNIQUE NOT NULL,
 revoked_generation INTEGER NOT NULL,legacy_grant_digest TEXT,prepare_receipt_id TEXT UNIQUE NOT NULL,
 phase TEXT NOT NULL CHECK(phase IN ('prepared','test_deleted_pending_finalize')),
 delete_receipt_id TEXT UNIQUE,deleted_logs INTEGER,post_users INTEGER,post_logs INTEGER,post_orders INTEGER,
 created_at TEXT NOT NULL
);
CREATE TABLE {AUDIT} (
 operation_id TEXT PRIMARY KEY,subject_pseudonym TEXT NOT NULL,revoked_generation INTEGER NOT NULL,legacy_grant_digest TEXT,
 deleted_users INTEGER NOT NULL,deleted_logs INTEGER NOT NULL,deleted_orders INTEGER NOT NULL,
 post_users INTEGER NOT NULL,post_logs INTEGER NOT NULL,post_orders INTEGER NOT NULL,completed_at TEXT NOT NULL
);
CREATE TRIGGER test_delete_v2_audit_noupdate BEFORE UPDATE ON {AUDIT} BEGIN SELECT RAISE(ABORT,'immutable audit'); END;
CREATE TRIGGER test_delete_v2_audit_nodelete BEFORE DELETE ON {AUDIT} BEGIN SELECT RAISE(ABORT,'immutable audit'); END;"""
class DeleteDenied(Exception):pass
@dataclass(frozen=True)
class Authorization:
 operation_id:str;user_id:str;telegram_id:str;revoked_generation:int;scope:str=SCOPE;legacy_grant_digest:str|None=None
def identity(a):
 try:
  op=str(UUID(a.operation_id));uid=UUID(a.user_id).hex;tid=str(int(a.telegram_id))
  if a.scope!=SCOPE or tid!=a.telegram_id or int(tid)<=0 or type(a.revoked_generation) is not int or a.revoked_generation<0:raise ValueError()
  if a.revoked_generation==0:
   if not isinstance(a.legacy_grant_digest,str) or not re.fullmatch(r"[a-f0-9]{64}",a.legacy_grant_digest):raise ValueError()
  elif a.legacy_grant_digest is not None:raise ValueError()
  return op,uid,tid,a.revoked_generation
 except (ValueError,TypeError,AttributeError):raise DeleteDenied() from None
def stamp():return datetime.now(timezone.utc).isoformat()
def counts(c):return tuple(c.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in ('users','auth_logs','subscription_orders'))
def registration_blocked(path,tid):
 try:
  with closing(sqlite3.connect(path.resolve(strict=True).as_uri()+'?mode=ro',uri=True,timeout=.4)) as c:
   c.execute("PRAGMA query_only=ON")
   return c.execute(f"SELECT 1 FROM {PENDING} WHERE telegram_id=?",(str(tid),)).fetchone() is not None
 except (sqlite3.Error,OSError):return True
def verified_resume_counts(c,legacy_guard=None):
 if c.execute("PRAGMA quick_check").fetchone()[0]!='ok':raise DeleteDenied()
 co=counts(c)
 if c.execute("SELECT COUNT(*) FROM subscription_orders WHERE currency!='DEMO' OR total_amount!=0").fetchone()[0]:raise DeleteDenied()
 if co[0]>=1 and co[1]>=6 and co[2]>=1:return co
 # A prior one-off audit cannot authorize an empty database during a newer partial delete.
 try:
  if c.execute(f"SELECT 1 FROM {PENDING} WHERE phase='test_deleted_pending_finalize' LIMIT 1").fetchone():raise DeleteDenied()
 except sqlite3.Error:pass
 try:
  row=c.execute(f"SELECT post_users,post_logs,post_orders,subject_pseudonym,deleted_users,deleted_orders FROM {AUDIT} ORDER BY completed_at DESC LIMIT 1").fetchone()
  triggers={r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name=?",(AUDIT,))}
 except sqlite3.Error:row=None;triggers=set()
 if row and row[4:6]==(1,1) and len(row[3])==64 and all(type(x) is int and x>=0 for x in row[:3]) and all(x>=y for x,y in zip(co,row[:3])) and {'test_delete_v2_audit_noupdate','test_delete_v2_audit_nodelete'}<=triggers:return co
 # Existing one-off audit can still authorize its prior empty TEST DB; never blank DB.
 if legacy_guard is not None:return legacy_guard(c)
 raise DeleteDenied()
class TestDeleteStore:
 def __init__(self,path:Path,audit_key:bytes):
  p=path.resolve(strict=True)
  if path.is_symlink() or p.name!='telegram-test.sqlite3' or not p.parent.name.startswith('miniapp-test-run-') or (p.parent/'isolated-test-only').read_text(encoding='utf-8').strip()!=MARKER or not isinstance(audit_key,bytes) or len(audit_key)<32:raise DeleteDenied()
  self.path=p;self.key=audit_key
 def _conn(self):
  c=sqlite3.connect(self.path.as_uri()+'?mode=rw',uri=True,timeout=2);c.row_factory=sqlite3.Row;c.execute("PRAGMA foreign_keys=ON");return c
 def provision_explicitly(self):
  with closing(self._conn()) as c,c:c.executescript('BEGIN IMMEDIATE;'+DDL+'COMMIT;')
 def _scope(self,c,uid,tid,disabled,g,legacy_digest):
  rows=c.execute("SELECT id,telegram_id,email,is_active,is_superuser,subscription_expires_at FROM users WHERE id=? OR telegram_id=?",(uid,tid)).fetchall()
  if len(rows)!=1:raise DeleteDenied()
  u=rows[0]
  if u['id']!=uid or u['telegram_id']!=tid or u['is_superuser']!=0 or not u['email'] or (disabled and u['is_active']!=0):raise DeleteDenied()
  orders=c.execute("SELECT payload,login,currency,total_amount,status,recipient_wallet,payment_reference,payment_url,payment_signature FROM subscription_orders WHERE telegram_user_id=?",(int(tid),)).fetchall()
  if len(orders)!=1:raise DeleteDenied()
  o=orders[0]
  if o['login']!=u['email'] or o['currency']!='DEMO' or o['total_amount']!=0 or o['status']!='paid' or any(o[k] is not None for k in ('recipient_wallet','payment_reference','payment_url','payment_signature')):raise DeleteDenied()
  for t in ('subscription_payment_evidence','subscription_order_audit_events'):
   if c.execute(f"SELECT 1 FROM {t} WHERE order_payload=?",(o['payload'],)).fetchone():raise DeleteDenied()
  if c.execute("SELECT 1 FROM auth_logs WHERE telegram_id=? AND (user_id IS NULL OR user_id<>?)",(tid,uid)).fetchone() or c.execute("SELECT 1 FROM auth_logs WHERE user_id=? AND telegram_id IS NOT NULL AND telegram_id<>?",(uid,tid)).fetchone():raise DeleteDenied()
  # Synced and legacy TEST-only authorities are deliberately distinct.
  ledger=c.execute(f"SELECT user_id,telegram_id,login,demo_grant_id,expires_at,state FROM {SYNC} WHERE user_id=? OR telegram_id=?",(str(UUID(uid)),tid)).fetchall()
  if g==0:
   if ledger or hash_digest(o['payload'])!=legacy_digest:raise DeleteDenied()
   if c.execute(f"SELECT COUNT(*) FROM {ACTIVATION} WHERE singleton=1").fetchone()[0]!=1:raise DeleteDenied()
   if c.execute(f"SELECT COUNT(*) FROM {LEGACY} WHERE (kind='user' AND digest=?) OR (kind='order' AND digest=?) OR (kind='binding' AND digest=?)",(hash_digest(str(UUID(uid))),legacy_digest,legacy_binding_digest(uid,tid,legacy_digest))).fetchone()[0]!=3:raise DeleteDenied()
   events=c.execute("""SELECT created_at,CASE WHEN json_valid(meta) THEN json_extract(meta,'$.telegram_identity_source') END
       FROM auth_logs WHERE user_id=? AND telegram_id=? AND provider='telegram' AND event_type='telegram_login' AND success=1
       ORDER BY created_at DESC LIMIT 2""",(uid,tid)).fetchall()
   if not events or events[0][1]!='signed_init_data' or (len(events)>1 and events[0][0]==events[1][0]):raise DeleteDenied()
   return o['payload']
  if len(ledger)!=1:raise DeleteDenied()
  l=ledger[0]
  if l['user_id']!=str(UUID(uid)) or l['telegram_id']!=tid or l['login']!=u['email'] or l['demo_grant_id']!=hashlib.sha256(o['payload'].encode()).hexdigest() or l['state'] not in ('committed','delivered'):raise DeleteDenied()
  from datetime import datetime,timezone
  def utc(v):
   v=datetime.fromisoformat(v)
   return v.replace(tzinfo=timezone.utc) if v.tzinfo is None else v.astimezone(timezone.utc)
  if utc(l['expires_at'])!=utc(u['subscription_expires_at']):raise DeleteDenied()
  return o['payload']
 def pending_state(self,operation_id):
  op=str(UUID(operation_id))
  with closing(self._conn()) as c:
   if c.execute(f"SELECT 1 FROM {AUDIT} WHERE operation_id=?",(op,)).fetchone():return ('completed',None,None,None)
   row=c.execute(f"SELECT * FROM {PENDING} WHERE operation_id=?",(op,)).fetchone()
   if row is None:return None
   auth=Authorization(op,str(UUID(row['user_id'])),row['telegram_id'],row['revoked_generation'],legacy_grant_digest=row['legacy_grant_digest'])
   return (row['phase'],auth,row['prepare_receipt_id'],row['delete_receipt_id'])
 def operation_state(self,a):
  op,uid,tid,g=identity(a)
  with closing(self._conn()) as c:
   old=c.execute(f"SELECT subject_pseudonym,revoked_generation,legacy_grant_digest FROM {AUDIT} WHERE operation_id=?",(op,)).fetchone()
   if old:
    pseudo=hmac.new(self.key,('telegram-test-delete-v2:'+uid+':'+tid).encode(),hashlib.sha256).hexdigest()
    if tuple(old)!=(pseudo,g,a.legacy_grant_digest):raise DeleteDenied()
    return 'completed'
   row=c.execute(f"SELECT user_id,telegram_id,revoked_generation,legacy_grant_digest,phase FROM {PENDING} WHERE operation_id=?",(op,)).fetchone()
   if row:
    if tuple(row[:4])!=(uid,tid,g,a.legacy_grant_digest):raise DeleteDenied()
    return row['phase']
   return None
 def prepare(self,a):
  op,uid,tid,g=identity(a)
  with closing(self._conn()) as c,c:
   c.execute("BEGIN IMMEDIATE")
   rows=c.execute(f"SELECT * FROM {PENDING} WHERE operation_id=? OR user_id=? OR telegram_id=?",(op,uid,tid)).fetchall()
   if rows:
    r=rows[0]
    if len(rows)!=1 or tuple(r[k] for k in ('operation_id','user_id','telegram_id','revoked_generation','legacy_grant_digest'))!=(op,uid,tid,g,a.legacy_grant_digest) or r['phase']!='prepared':raise DeleteDenied()
    return r['prepare_receipt_id']
   if c.execute(f"SELECT 1 FROM {AUDIT} WHERE operation_id=?",(op,)).fetchone():raise DeleteDenied()
   self._scope(c,uid,tid,False,g,a.legacy_grant_digest);receipt=str(uuid4())
   c.execute(f"INSERT INTO {PENDING}(operation_id,user_id,telegram_id,revoked_generation,legacy_grant_digest,prepare_receipt_id,phase,created_at) VALUES(?,?,?,?,?,?,?,?)",(op,uid,tid,g,a.legacy_grant_digest,receipt,'prepared',stamp()))
   if c.execute("UPDATE users SET is_active=0 WHERE id=? AND telegram_id=? AND is_superuser=0",(uid,tid)).rowcount!=1:raise DeleteDenied()
   return receipt
 def complete(self,a,prepare_receipt_id):
  """Caller verifies exact authenticated Core core_deleted status first."""
  op,uid,tid,g=identity(a)
  with closing(self._conn()) as c,c:
   c.execute("BEGIN IMMEDIATE")
   p=c.execute(f"SELECT * FROM {PENDING} WHERE operation_id=?",(op,)).fetchone()
   if p is None or tuple(p[k] for k in ('user_id','telegram_id','revoked_generation','legacy_grant_digest','prepare_receipt_id'))!=(uid,tid,g,a.legacy_grant_digest,prepare_receipt_id):raise DeleteDenied()
   if p['phase']=='test_deleted_pending_finalize':return p['delete_receipt_id']
   payload=self._scope(c,uid,tid,True,g,a.legacy_grant_digest)
   logs=c.execute("DELETE FROM auth_logs WHERE user_id=?",(uid,)).rowcount
   orders=c.execute("DELETE FROM subscription_orders WHERE payload=? AND telegram_user_id=? AND currency='DEMO' AND total_amount=0 AND status='paid'",(payload,int(tid))).rowcount
   ledger=c.execute(f"DELETE FROM {SYNC} WHERE user_id=? AND telegram_id=? AND demo_grant_id=?",(str(UUID(uid)),tid,hashlib.sha256(payload.encode()).hexdigest())).rowcount
   users=c.execute("DELETE FROM users WHERE id=? AND telegram_id=? AND is_active=0 AND is_superuser=0",(uid,tid)).rowcount
   if (orders,ledger,users)!=(1,0 if g==0 else 1,1):raise DeleteDenied()
   post=counts(c);receipt=str(uuid4())
   c.execute(f"UPDATE {PENDING} SET phase='test_deleted_pending_finalize',delete_receipt_id=?,deleted_logs=?,post_users=?,post_logs=?,post_orders=? WHERE operation_id=? AND phase='prepared'",(receipt,logs,*post,op))
   return receipt
 def finalize(self,a,delete_receipt_id):
  """Caller verifies exact authenticated Core completed receipt; only then release."""
  op,uid,tid,g=identity(a);pseudo=hmac.new(self.key,('telegram-test-delete-v2:'+uid+':'+tid).encode(),hashlib.sha256).hexdigest()
  with closing(self._conn()) as c,c:
   c.execute("BEGIN IMMEDIATE")
   old=c.execute(f"SELECT subject_pseudonym,revoked_generation,legacy_grant_digest FROM {AUDIT} WHERE operation_id=?",(op,)).fetchone()
   if old:
    if tuple(old)!=(pseudo,g,a.legacy_grant_digest):raise DeleteDenied()
    return True
   p=c.execute(f"SELECT * FROM {PENDING} WHERE operation_id=?",(op,)).fetchone()
   if p is None or tuple(p[k] for k in ('user_id','telegram_id','revoked_generation','legacy_grant_digest','delete_receipt_id','phase'))!=(uid,tid,g,a.legacy_grant_digest,delete_receipt_id,'test_deleted_pending_finalize'):raise DeleteDenied()
   if c.execute("SELECT 1 FROM users WHERE id=? OR telegram_id=?",(uid,tid)).fetchone() or c.execute("SELECT 1 FROM subscription_orders WHERE telegram_user_id=?",(int(tid),)).fetchone() or c.execute("SELECT 1 FROM auth_logs WHERE user_id=? OR telegram_id=?",(uid,tid)).fetchone():raise DeleteDenied()
   post=counts(c)
   if any(x<y for x,y in zip(post,(p['post_users'],p['post_logs'],p['post_orders']))):raise DeleteDenied()
   c.execute(f"INSERT INTO {AUDIT} VALUES(?,?,?,?,?,?,?,?,?,?,?)",(op,pseudo,g,a.legacy_grant_digest,1,p['deleted_logs'],1,*post,stamp()))
   if c.execute(f"DELETE FROM {PENDING} WHERE operation_id=? AND phase='test_deleted_pending_finalize'",(op,)).rowcount!=1:raise DeleteDenied()
   return True

