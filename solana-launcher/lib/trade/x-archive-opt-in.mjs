// Explicit, tab-local, one-shot consent. No Web Storage/cookies, account data or network traffic.
let choice=null;
const ttl=120_000;
const mintOK=v=>typeof v==="string"&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);
export function setXArchiveOptIn(mint,selected,now=Date.now()) {
  if(!selected){if(choice?.mint===mint)choice=null;return false;}
  if(!mintOK(mint)||!Number.isFinite(now)){choice=null;return false;}
  choice={mint,at:now};return true;
}
export function hasXArchiveOptIn(mint,now=Date.now()) {
  if(!choice)return false;
  if(!Number.isFinite(now)||now<choice.at||now-choice.at>=ttl){choice=null;return false;}
  return choice.mint===mint;
}
export function takeXArchiveOptIn(mint,now=Date.now()) {
  if(!hasXArchiveOptIn(mint,now))return false;
  choice=null;return true;
}
