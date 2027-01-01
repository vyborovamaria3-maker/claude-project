import hashlib
SOL='So11111111111111111111111111111111111111112';AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';A='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
NAMES=['buy','sell','buy_exact_quote_in','buy_v2','sell_v2','buy_exact_quote_in_v2','multi_hop_swap'];DISC={hashlib.sha256(('global:'+n).encode()).digest()[:8]:n for n in NAMES}
assert DISC[bytes.fromhex('2b644913e9f66f94')]=='multi_hop_swap' and DISC[bytes.fromhex('c2ab1c46684d5b2f')]=='buy_exact_quote_in_v2' and DISC[bytes.fromhex('5df6823ce7e940b2')]=='sell_v2'
def unb58(s):
 if not isinstance(s,str) or len(s)>2048:return b''
 try:
  n=0
  for c in s:n=n*58+A.index(c)
  return b'\0'*(len(s)-len(s.lstrip('1')))+n.to_bytes((n.bit_length()+7)//8,'big')
 except ValueError:return b''
def address(k):return k.get('pubkey') if isinstance(k,dict) else k
def balance(meta,side,keys,vault,mint,dec,pool):
 rows=[r for r in meta.get(side,[]) if r.get('accountIndex') in range(len(keys)) and keys[r['accountIndex']]==vault]
 if len(rows)!=1:return None
 r=rows[0];u=r['uiTokenAmount'];z=u['amount']
 if r.get('mint')!=mint or r.get('owner')!=pool or not isinstance(u.get('decimals'),int) or not 0<=u['decimals']<=18 or (dec is not None and u['decimals']!=dec) or not isinstance(z,str) or not z.isdigit():return None
 v=int(z);return (v,u["decimals"]) if 0<=v<2**64 else None

def classify(r,proof):
 MINT,POOL,BASE,QUOTE=(proof[k] for k in ("mint","address","baseVault","quoteVault"))
 m=r['transaction']['message'];meta=r['meta'];k=m['accountKeys'];keys=list(map(address,k));b0=balance(meta,'preTokenBalances',keys,BASE,MINT,None,POOL);b1=balance(meta,'postTokenBalances',keys,BASE,MINT,None,POOL);q0=balance(meta,'preTokenBalances',keys,QUOTE,SOL,9,POOL);q1=balance(meta,'postTokenBalances',keys,QUOTE,SOL,9,POOL)
 sig=r['transaction']['signatures'][0];out={'signature':sig,'slot':r['slot'],'transactionIndex':r['transactionIndex'],'timestamp':r.get('blockTime'),'pool':POOL,'mint':MINT,'scope':'pool_reserve_net_not_wallet_settlement','status':'unknown','side':'','baseNetRaw':'','quoteNetRaw':'','matchedInstructions':0,'instructionNames':'','soleTransactionSigner':'','routeRole':'','routeSigner':''}
 if None in (b0,b1,q0,q1) or b0[1]!=b1[1] or meta.get('err') is not None:return out
 b=b1[0]-b0[0];q=q1[0]-q0[0];out.update(baseNetRaw=str(b),quoteNetRaw=str(q));side='buy' if b<0<q else 'sell' if q<0<b else '';out['side']=side
 if not side:out['status']='non_opposite_reserve_change';return out
 sigs=[address(z) for z in k if isinstance(z,dict) and z.get('signer') is True];out['soleTransactionSigner']=sigs[0] if len(sigs)==1 else ''
 ixs=m.get('instructions',[])+[i for g in meta.get('innerInstructions') or [] for i in g.get('instructions',[])];matches=[]
 for i in ixs:
  if i.get('programId')!=AMM:continue
  n=DISC.get(unb58(i.get('data'))[:8]);a=[keys[x] if isinstance(x,int) and 0<=x<len(keys) else address(x) for x in i.get('accounts',[])]
  if n=='multi_hop_swap':
   raw=unb58(i.get('data'));fixed={3:'ADyA8hdefvWN2dbGGWFotbzWxrAvLW83WG6QCVXvJKqw',4:'5PHirr8joyTMp9JMm6nW7hNDVyEYdkzDqazxPD7RaTjx',7:'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',8:'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',9:'11111111111111111111111111111111',11:AMM,12:'6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',13:'4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf',14:'8Wf5TiAheLUqBrKXeYg2JtAFFMWtKdG2BSFgqUcPVwTt',15:'Ce6TQqeHC9p8KetsN6JsjHK7UTZk7nasjjnr7XxXp9F1'}
   if len(raw)!=24 or int.from_bytes(raw[8:16],'little')<=0 or int.from_bytes(raw[16:24],'little')<=0 or len(a)<21 or (len(a)-16)%5 or any(a[idx]!=v for idx,v in fixed.items()):continue
   hops=[tuple(a[j:j+5]) for j in range(16,len(a),5)];exact=(MINT,SOL,POOL,BASE,QUOTE)
   if hops.count(exact)!=1 or len({z[2] for z in hops})!=len(hops):continue
   if side=='buy' and any(x[0]!=y[1] for x,y in zip(hops,hops[1:])) or side=='sell' and any(x[1]!=y[0] for x,y in zip(hops,hops[1:])):continue
   # Confirm route's designated input/output mints whenever their token metadata exists;
   # never treat intermediate token as trader's holdings.
   endpoint=(hops[0][1],hops[-1][0]) if side=='buy' else (hops[0][0],hops[-1][1])
   def endpoint_mints(addr):
    return {v['mint'] for key in ('preTokenBalances','postTokenBalances') for v in meta.get(key,[]) if v.get('accountIndex') in range(len(keys)) and keys[v['accountIndex']]==addr}
   known_in,known_out=endpoint_mints(a[1]),endpoint_mints(a[2]);
   if known_in and known_in!={endpoint[0]} or known_out and known_out!={endpoint[1]}:continue
   matches.append(side+'_multi_hop_swap');out['routeRole']='endpoint' if MINT in endpoint else 'intermediate';out['routeSigner']=a[0] if a[0] in sigs else ''
  elif n and len(a)>=9 and (a[0],a[3],a[4],a[7],a[8])==(POOL,MINT,SOL,BASE,QUOTE):matches.append(n)
 out['matchedInstructions']=len(matches);out['instructionNames']=';'.join(matches)
 if len(matches)==1 and matches[0].startswith(side):out['status']='single_swap_instruction_with_opposite_vault_delta'
 elif matches and all(n.startswith(side) for n in matches):out['status']='multiple_same_direction_swap_instructions_net_only'
 else:out['status']='opposite_vault_delta_unresolved_instruction'
 return out

