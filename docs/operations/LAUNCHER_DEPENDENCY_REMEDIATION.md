# Launcher dependency remediation

The independent audit found that PR #410's unused-dependency assumption was
incorrect. Tginvite dynamically imports TelegramClient, StringSession and Api.
Removing the telegram package made the real production build fail.

The revised change uses pinned teleproto 1.237.1 at those dynamic imports.
The session/account ownership boundary, login flow, generation handling and
invite-result policy are preserved. No account session was opened or rewritten.
The separate TG Collector migration has its own PR.

Compatible lock updates resolve Next to 16.5.3 and ip-address to 10.7.8.
npm regenerated the lock graph and removed obsolete parser/client packages.
There is no domutils major override, Telegram downgrade or advisory ignore.

Validation passed 160 Tginvite tests across 20 files, including independent
GramJS v1 session decoding and owner scoping. The full production build and
its analytics regressions passed. Strict TypeScript and targeted ESLint passed
with existing warnings. The required TGInvite CI step selects all matching
tests so it includes the new session case.

The production npm audit reports zero HIGH/CRITICAL and 19 MODERATE findings.
These remaining dependency findings have not been accepted as release risk.
The audited graph reaches stream-json and uuid through jayson and Solana
packages. In the inspected Node web3.js build, the RPC client imports
jayson/lib/client/browser. That path uses uuid.v4 and does not import the
stream-json utilities. The uuid advisory concerns caller-provided buffers in
v3/v5/v6. Jayson utilities also contain a streaming parser.
This limited import-path review does not certify every application entrypoint.

Upstream advisory references

- [stream-json nested filter complexity](https://github.com/advisories/GHSA-528h-pc64-c93x)
- [uuid caller-provided buffer bounds](https://github.com/advisories/GHSA-w5hq-g745-h8pq)

Do not force a dependency major upgrade or suppress the findings to clear CI.
Further remediation needs an upstream-compatible patch or an approved review
of each actual entrypoint and compensating controls.

Rollback requires reverting the dependency and dynamic-import changes together
and installing the previous lockfile. Existing v1 session files remain in place.
Final image Trivy, full CI and an authorized live account rehearsal remain
separate gates. The release remains NO-GO.
