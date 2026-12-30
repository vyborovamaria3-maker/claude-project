
"""Explicit operator configuration, never log keys. No default bridge."""
from __future__ import annotations
import base64,os
from urllib.parse import urlsplit
DELETE_FLAG="POTAPOFF_TEST_HARD_DELETE_ENABLED"
SYNC_FLAG="POTAPOFF_TEST_CORE_SYNC_ENABLED"
def load_test_lifecycle_env(env=None):
 e=os.environ if env is None else env
 delete=e.get(DELETE_FLAG)=="1";sync=e.get(SYNC_FLAG)=="1"
 if not(delete or sync):return {},{}
 # No production profile path: caller is dedicated isolated TEST resume only.
 base=e.get("POTAPOFF_TEST_CORE_INTERNAL_URL","");u=urlsplit(base)
 if u.scheme not in ("http","https") or u.hostname!="127.0.0.1" or not u.port or u.path not in ("","/") or u.username or u.password or u.query or u.fragment:raise RuntimeError("Dedicated TEST Core ingress required")
 back={"POTAPOFF_TEST_CORE_INTERNAL_URL":base};front={}
 keys=[]
 if delete:
  back[DELETE_FLAG]="1"
  for name in ("POTAPOFF_TEST_DELETE_ADMIN_KEY","POTAPOFF_TEST_DELETE_ISSUER_KEY"):
   value=e.get(name,"")
   if len(value)<32:raise RuntimeError("Scoped TEST deletion key required")
   back[name]=value;keys.append(value)
  audit=e.get("POTAPOFF_TEST_DELETE_AUDIT_KEY_B64","")
  try:decoded=base64.b64decode(audit,validate=True)
  except Exception:raise RuntimeError("Dedicated TEST audit key required") from None
  if len(decoded)<32:raise RuntimeError("Dedicated TEST audit key required")
  back["POTAPOFF_TEST_DELETE_AUDIT_KEY_B64"]=audit
 if sync:
  back[SYNC_FLAG]="1";front[SYNC_FLAG]="1"
  for name in ("POTAPOFF_TEST_SYNC_FRONT_KEY","POTAPOFF_TEST_SYNC_ISSUER_KEY"):
   value=e.get(name,"")
   if len(value)<32:raise RuntimeError("Scoped TEST sync key required")
   back[name]=value;keys.append(value)
  front["POTAPOFF_TEST_SYNC_FRONT_KEY"]=back["POTAPOFF_TEST_SYNC_FRONT_KEY"]
 if len(set(keys))!=len(keys):raise RuntimeError("TEST scoped keys must be distinct")
 return back,front

