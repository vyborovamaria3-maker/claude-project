# TG Collector client migration

The collector used archived GramJS 2.26.22 through the telegram package.
Its parser dependency chain introduced HIGH advisories. This change pins
teleproto 1.237.1 and removes that dependency chain through npm lock generation.
It preserves collectors, PostgreSQL schemas and session-file locations.

Existing imports use the maintained package and its public TL serialization
export. Proxy settings still use the existing encrypted configuration.
An adapter maps SOCKS4/SOCKS5 and MTProxy settings to explicit transport objects.
Reconnect, flood-wait threshold, handler and discovery code keep their policies.

StringSession tests construct the GramJS v1 layout independently with synthetic
keys for IPv4 and IPv6 hosts. Both reopen and save to identical strings.
No live account, session file, phone login or Telegram endpoint was used.

Verification used clean npm ci, strict TypeScript and 127 tests with an owned
PostgreSQL 16 fixture. All 127 passed with zero skips. The production npm audit
reported zero vulnerabilities. The suite includes proxy settings, source
discovery, search, message evidence, discussions, FloodWait and history recovery.
The first local full run exceeded its time budget. The complete rerun passed.
Required CI and an authorized live account rehearsal remain separate gates.

The Launcher has its own dynamically imported Tginvite client and an independent
dependency manifest. Its migration belongs to the existing PR #410.
This collector PR does not change Launcher dependencies.

Before any deployment, stop the old account worker and preserve its session
backup. Open the same session through one worker and confirm the account
identity before enabling collection. To roll back, revert package/import/
transport changes together and reinstall the pinned previous lockfile.
The saved v1 session and PostgreSQL account state remain compatible.

References are the upstream [migration guide](https://docs.teleproto.dev/migrating-from-gramjs)
and [session documentation](https://docs.teleproto.dev/sessions).
Related issues are #413, #415 and #421.
