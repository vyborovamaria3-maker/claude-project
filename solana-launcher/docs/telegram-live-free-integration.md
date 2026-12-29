# Telegram fresh public search – exact #403 head 461b4e80
 
Source-only. The actual existing bridge was verified using the authorized one-mint canary: 4 configured public broadcasts, 0 exact matches, verified session, ~7 seconds; no all-Telegram claim. No new runtime modifications or global quota consumption.
 
Use exact stable base. Apply repository files in solana-launcher/. The two shared-overlay files contain only the intended changes to the common source loader/router; merge hunks with X live patch, don't overwrite its changes. Host-overlay/ is a candidate for the existing private Windows bridge directory, not for blind deployment: retain old scripts for rollback, deploy backend/Next and host protocol in coordinated order, do not move or access account session data. New host advertises ticker capability in signed heartbeat, old host continues exact-mint-only. New host reads opt-in environment TG_PUBLIC_GLOBAL_FREE_ONLY=1 (existing user approved only free quota); absent/other values disable global. Set it in the existing dedicated supervised task environment, not globally in Windows. Do not start automatic/background searches or restart until explicitly coordinated. The existing allowlist, one account/session, Windows proxy, cache, cooldown, private HMAC spool and RAM floor remain. 
   
Global search uses documented channels.checkSearchPostsFlood and channels.searchPosts with one query, at most ten results, zero permitted Stars, no pagination/retry, exact mint only. Query only on valid explicit free flag or available daily slots with no active wait. Paid/Premium/flood/invalid preflight stops. Only already returned verified public broadcast channel identities are accepted before inspecting message text. No private chat/group access, no joins/posts, no broad history, no extraction of session. Global ticker is intentionally not enabled; verified cashtag context only in configured channels with existing combined five-message cap. No actual provider call from tests. 
   
The same Analyze button already runs the TG source once; top Telegram verdict prioritizes live results, distinguishes archive and global vs configured sources, exposes exact direct links and dates, ticker candidates separate, no fake relevance or price claims. Local public market metadata is from existing bounded exact-pair adapter, single public market query/inflight cache; no Helius/RPC AI. Server signs ticker proof with existing BACKEND_API_KEY; Core verifies fresh mint-bound proof; no client-supplied ticker. Unavailable proof triggers exact-only search. 
   
Offline tests:
```
cd solana-launcher/backend
python -m unittest discover -s tests -p test_telegram_live_extensions.py
cd ../../host-overlay
python -m unittest test_telegram_global_free
```
Current Telethon 1.44.0 exposes required API request types and zero-Stars argument; no version change needed.
   
Docs: https://core.telegram.org/api/search ; https://core.telegram.org/method/channels.searchPosts ; https://core.telegram.org/method/channels.checkSearchPostsFlood . Global quota is not a guarantee of query coverage or available results. 

