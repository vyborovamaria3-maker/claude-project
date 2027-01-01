# Helius exact-pool history (read only)

The standalone Python collector supports finalized PumpSwap SOL-quoted pool history.
It accepts only signed requests from the authenticated analysis service with a
verified pool account proof. It queries only getTransactionsForAddress, with
exact mint balance-change and succeeded transaction filters. It neither executes
trades nor rotates accounts or provider keys.

Usage: Python 3.10+; run test_helius_batch.py before deploying. A deployment
must provision a private spool and 32-byte HMAC secret, an independent SQLite
checkpoint file, and a single Helius API credential with sufficient included
quota and paid overage disabled. Set HELIUS_BATCH_API_KEY in the worker's
protected environment; never put the key into source, command-line arguments,
browser output, or logs. Run one worker per SQLite database:

    python helius_batch_worker.py --spool /private/spool --secret /private/bridge.key --db /private/batch.sqlite3

One explicit analysis request can collect one page of up to 250 transactions;
30 credits are conservatively reserved before each page, up to 1500 per UTC
day and 20,000 transaction records per exact scope. A provider failure is not
a zero-trade result; failed pages do not advance the cursor. The caller must
verify pool PDA and account ownership, and scope all signed requests to the
authenticated subscriber. GET and tab switches read saved results only. The
worker publishes authenticated result snapshots.

Evidence measures the net movement of the two identified pool vaults, with
matching PumpSwap instructions. A multi-hop intermediate token is not a
wallet purchase, and reserve movement is not wallet settlement, wallet PnL,
or complete market coverage. The public-chain receipt path remains separate.
Blizz market and developer history remain an independent source. This worker
does not replace Telegram, X, KOL, AI, or Blizz.

The local analysis service integration depends on the existing authenticated
AllToken local-overlay route/store/bridge, not yet present on this public
audit base. The standalone worker can be reviewed and tested independently;
local rollout requires the corresponding frontend overlay, HMAC spool
mounts and configuration. No secrets, user database, or live payloads are
included in this commit.
