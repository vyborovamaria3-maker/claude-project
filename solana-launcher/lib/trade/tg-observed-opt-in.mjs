const rows=new Map(),ttl=120000;
export function forgetTgGraphReceipt(mint){rows.delete(mint);}
export function rememberTgGraphReceipt(mint,value,now=Date.now()){
 if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)||typeof value!=='string'||value.length>2400||!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(value))return;
 for(const [k,v] of rows)if(v.until<=now)rows.delete(k);
 rows.delete(mint);while(rows.size>=6)rows.delete(rows.keys().next().value);
 rows.set(mint,{value,until:now+ttl});
}
export function takeTgGraphReceipt(mint,now=Date.now()){
 const v=rows.get(mint);rows.delete(mint);return v&&v.until>now?v.value:null;
}

export function hasTgGraphReceipt(mint,now=Date.now()){const r=rows.get(mint);if(!r)return false;if(r.until<=now){rows.delete(mint);return false;}return true;}
