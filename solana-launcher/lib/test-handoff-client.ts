/** Consume the fragment exactly once and only on our local main-site receiver. */
export const RECEIVER_ORIGIN="https://localhost:28443";
export const RECEIVER_PATH="/auth/test-handoff";
export const SESSION_EVENT_CHANNEL="potapoff.session.changed";
export function announceSessionChange() {
  try {
    const c=new BroadcastChannel(SESSION_EVENT_CHANNEL);
    c.postMessage("changed");c.close();
  } catch { /* Older WebViews: focus/visibility renews the session display. */ }
}
type Browser=Pick<Window,"location"|"history"|"fetch">;
export async function consumeTestHandoff(browser:Browser,enabled:boolean) {
  const {location,history}=browser;
  const candidate=location.hash;
  const query=location.search;
  // Remove both query and fragment before validation, fetches or navigation.
  // Never send a query or a user-selected destination.
  history.replaceState(null,"",RECEIVER_PATH);
  const match=enabled&&location.origin===RECEIVER_ORIGIN&&!query
    ? /^#code=([A-Za-z0-9_-]{43})$/.exec(candidate):null;
  if(!match){location.replace("/auth");return;}
  try {
    const r=await browser.fetch("/api/auth/local-test-handoff/redeem",{
      method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",
      cache:"no-store",redirect:"error",body:JSON.stringify({code:match[1]}),signal:AbortSignal.timeout(15_000),
    });
    if(!r.ok)throw new Error("Unavailable");
    const v=await r.json();
    if(!v||v.authenticated!==true||Object.keys(v).length!==1)throw new Error("No session");
    announceSessionChange();
    location.replace("/dashboard");
  }catch{location.replace("/auth");}
}

