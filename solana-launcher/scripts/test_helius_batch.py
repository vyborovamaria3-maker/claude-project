import os,sqlite3,sys,tempfile,unittest,hashlib,base64,time
from pathlib import Path
from unittest.mock import patch
import helius_batch_worker as w
from helius_batch_evidence import classify, AMM, SOL, A
def b58(b):
 n=int.from_bytes(b,'big');s=''
 while n:n,r=divmod(n,58);s=A[r]+s
 return '1'*(len(b)-len(b.lstrip(b'\0')))+s
def key(i):return b58(bytes([i])*32)
def raw(name):return b58(hashlib.sha256(('global:'+name).encode()).digest()[:8])
def example():
 p={'mint':key(1),'address':key(2),'baseVault':key(3),'quoteVault':key(4)}
 keys=[p['address'],key(5),key(6),p['mint'],SOL,key(7),key(8),p['baseVault'],p['quoteVault']]
 def bal(i,m,d,n):return {'accountIndex':i,'mint':m,'owner':p['address'],'uiTokenAmount':{'amount':str(n),'decimals':d}}
 r={'slot':100,'transactionIndex':2,'blockTime':1000,'transaction':{'signatures':[b58(bytes([11])*64)],'message':{'accountKeys':[{'pubkey':k,'signer':i==1} for i,k in enumerate(keys)],'instructions':[{'programId':AMM,'data':raw('buy'),'accounts':keys}]}},'meta':{'err':None,'preTokenBalances':[bal(7,p['mint'],6,1000),bal(8,SOL,9,100)],'postTokenBalances':[bal(7,p['mint'],6,800),bal(8,SOL,9,300)]}}
 return p,r
class Test(unittest.TestCase):
 def test_buy(self):
  p,r=example();v=classify(r,p);self.assertEqual(v['status'],'single_swap_instruction_with_opposite_vault_delta');self.assertEqual(v['side'],'buy');self.assertEqual(v['quoteNetRaw'],'200')
 def test_non_swap(self):
  p,r=example();r['transaction']['message']['instructions'][0]['data']=raw('deposit');self.assertEqual(classify(r,p)['status'],'opposite_vault_delta_unresolved_instruction')
 def test_wrong_owner(self):
  p,r=example();r['meta']['postTokenBalances'][0]['owner']=key(10);self.assertEqual(classify(r,p)['status'],'unknown')
 def test_wrong_vault(self):
  p,r=example();r['transaction']['message']['instructions'][0]['accounts'][7]=key(10);self.assertEqual(classify(r,p)['status'],'opposite_vault_delta_unresolved_instruction')
 def test_wire(self):
  with tempfile.TemporaryDirectory() as d:
   f=Path(d)/'request.json';k=b'x'*32;w.atomic(f,w.signed({'x':1},k));self.assertEqual(w.read_signed(f,k),{'x':1})
   with self.assertRaises(ValueError):w.read_signed(f,b'y'*32)
 def test_budget_and_replay(self):
  p,r=example();p['dataSha256']='a'*64;d={'owner':'b'*64,'mint':p['mint'],'pool':p['address'],'requestId':'1'}
  db=sqlite3.connect(':memory:');db.executescript('create table requests(id primary key);create table budget(day primary key,spent);create table scans(scope primary key,cursor,pages,done,lastslot,lastindex);create table rows(scope,sig,evidence,primary key(scope,sig));')
  with patch.object(w,'rpc',return_value=([r],'cursor')) as rpc:
   a=w.execute(db,d,p,'fixture');self.assertEqual(a['singleSwaps'],1);self.assertEqual(a['transactions'],1);self.assertIsNone(w.execute(db,d,p,'fixture'));self.assertEqual(rpc.call_count,1)
   d['requestId']='2';a=w.execute(db,d,p,'fixture');self.assertEqual(a['status'],'unavailable');self.assertEqual(a['transactions'],1)
   db.execute('update budget set spent=1500');db.commit();d['requestId']='3';self.assertEqual(w.execute(db,d,p,'fixture')['status'],'budget');self.assertEqual(rpc.call_count,2)
if __name__=='__main__':unittest.main()
