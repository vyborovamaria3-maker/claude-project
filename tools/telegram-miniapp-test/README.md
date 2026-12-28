# Local Telegram TEST-only backend

This optional harness is not part of the production server. The operator must
first verify the dedicated TEST bot identity via the official TEST Bot API.
Never pass a production bot token. Use an isolated temporary directory whose
basename starts with miniapp-test-run- and contains isolated-test-only;
provide fresh fixture-only secrets through local environment variables,
not the command line. The explicit local mode flag and marker-gated shared
test control directory are both mandatory. Place the canonical launcher
backend and admin-site/app on PYTHONPATH. The server binds to loopback only;
normal paid orders and payment evidence are rejected even if the demo toggle
is enabled. This source is not an installer and includes no operating
credentials or local machine settings. It never writes the main site DB.

Offline regression: `python tools/telegram-miniapp-test/smoke.py` from the
repository root. This uses synthetic secrets, no Telegram access or network.
