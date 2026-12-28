# Portable Mini App R3 TEST visual preview (review only)

This source overlay **does not modify the production app/miniapp routes or
payment handling**. It is an isolated TEST UI candidate, preserving the
Solana Intelligence design, RU/EN, explicit password copy, one-shot animations,
fluid layout, fresh public policy fetches and the existing signed DEMO contract.
The visible one-click handoff is explicitly disabled even if a fixture advertises
it. This artifact does NOT contain an issuer/BFF or change the old credentials.
All overlay code and JS fixtures use `.source` filename suffixes until CI
materializes the isolated stage, preventing accidental inclusion in the main
production TypeScript compilation or eslint glob.

- Base inputs: #395 head `fa84d2cd37b724806327285fb806c695566a68df`. Common tracked
  files are pinned by Git blob ID after LF normalization, not copied from the user's
  laptop. Any drift fails closed, requiring review of the manifest.
- Runtime target: Windows x64, Node 24.18.0 (matches current observed laptop),
  locked Next 16.5.3. Current old local frontend runs with Next 16.4.6 in installed
  dependencies despite the lock; don't combine its node_modules with this package.
- Build only in clean Windows CI using the original repository package-lock
  (`npm ci --legacy-peer-deps`); generate minimal allowlisted source in a fresh
  directory outside checkout. The artifact includes the traced standalone
  Windows runtime and static assets, not a local node_modules/cache or private data.
- The package contains no bot token, old runner, user data, DB, local profile
  directories, service credentials or actual login. Standalone candidate
  directly serves only `GET /miniapp` on 3398 loopback under explicit TEST profile;
  its route manifest must not include any API route or unrelated product page.
- Existing R2 relay architecture is preserved: loopback 3312 serves only exact
  page/static and public canonical 3311 config/verify-session/create-invoice DEMO.
  Original 3311 and backend 8311 remain authoritative for signed Telegram auth,
  entitlement, issuance and existing database. Strict request validation still
  rejects foreign Origin/missing Fetch Metadata and blocks crypto/payment/admin.
  Do not enable relay's optional handoff mode until separately reviewed BFF and
  main receiver are available. This visual package cannot provide SSO.
- CI workflow example `ci-job.yml.example` is review-only until authorized;
  copy to `.github/workflows/potapoff-miniapp-test-preview.yml` in a dedicated Draft
  branch or approved follow-up. It uses no secrets or deploy job.
- CI extracts the exact zip into a new directory, validates path containment,
  file hashes and Node/Next versions, launches only fixture ports on clean runner,
  and checks browser hydration, both languages, dynamic 320/390/430/825/1100
  resizing, signed-request fixture counts, password-copy feedback, default-off
  SSO and no real operations. Only successful clean extraction smoke permits
  artifact upload. A build/pack failure is NOT an installable artifact.

Local handover after explicit approval:
1. Download the private artifact for the exact reviewed head. Run
   `unpack_verify.py` into a fresh directory, confirm platform / exact Node
   version / lock-derived Next, and check matching `smoke-verified.json`.
2. Leave canonical ports 3311 and 8311, its supervisor, Telegram token, SQLite
   and existing sessions untouched. Confirm 3312 is owned by the OLD isolated
   R2 visual preview, not canonical UI. With explicit coordination, stop only
   the old visual preview job; keep its build for rollback. Do not copy
   generated files over a running server.
3. Start the new `frontend/server.js` on `HOSTNAME=127.0.0.1 PORT=3398`,
   `POTAPOFF_MINIAPP_TEST_PROFILE=1 BACKEND_URL=http://127.0.0.1:8311`,
   `NODE_ENV=production`, with no token/secret. Run `node relay/relay.cjs`
   **without flags** under same bounded local supervisor, explicit memory
   guard (minimum 800MiB, conservative 1.10GiB guard), no public bind.
   Use actual local RAM preflight and process job; never kill arbitrary PID.
4. Verify HTML /miniapp and asset hashes, compare read-only config with 3311;
   user opens Telegram TEST menu at existing `http://127.0.0.1:3312/miniapp`.
   No menu update needed if already pointing there; don't reissue credentials.
   No live sign-in or paid request is necessary to validate the visual preview.
5. On rollback stop only new visual preview job and start old R2 with same
   bounded guard if available; canonical 3311/8311 remain untouched.

CI-only fixtures bind port 3311 to a mock API. **Do not run test_browser.cjs on the
user's live laptop**, where these ports are in use. It aborts on port conflict.
No runtime install is performed by this source-only stage.
