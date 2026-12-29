# Control Center account access

Feature: reversible access control, not account deletion. Users, subscription
orders, payments, identities and history are retained. The protected canonical
Core API mutates only the selected ordinary user's is_active, auth_generation,
wallet login nonce, nonce expiry and updated timestamp. Disable and restore are
explicit and require the current state/revision. Core records the operation in
auth_logs in the same transaction, and Control Center records its result in its
existing audit store.

Control Center's product DB connection remains read-only. Actions are shown only
on the configured PostgreSQL source id potapoff, role core, schema public, table
users, with a genuine UUID, ordinary account and exact boolean/revision.
Telegram TEST and other source projections cannot be mutated through this route.
No attempt is made to match a username, wallet, Telegram id or a duplicate source.

The Telegram @username column is an evidence-only display, distinct from the
login. A canonical public handle is shown only when the exact canonical UUID,
Telegram ID, latest successful signed initData audit event and stored provider
handle match. Old metadata without verified username, unsigned overrides,
missing handles and synthetic TEST fixtures are not presented as verified.
Future successful signed Telegram login/link stores only the normalized public
handle (or null) and a provenance marker in the existing auth audit metadata;
this never links an identity, alters sessions, or stores raw initData. The
separate TEST projection is not treated as an identity linkage and is not
carried onto the canonical record without separately verified exact association.
The API independently verifies account eligibility and CAS in Core. Configured
Core/Control Center admin email, superuser and explicitly protected service IDs
are excluded. SQLAdmin UserAdmin remains read-only.

## Deployment prerequisites / no default mutation authority

1. Take a verified product DB backup and review existing auth/session consumers.
   Use the existing migrator, not the Admin read-only connection.
2. Verify the actual deployed Alembic revision. On the local deployment at
   **0035_subscription_order_audit**, apply **only**
   `alembic upgrade 0037_user_auth_generation` following a verified backup and
   isolated restore/rehearsal. This revision is a sibling of
   0036_web_subscription_claims, not its descendant. It adds only the
   non-null BigInteger auth_generation with default 0; it does not introduce
   web order/payment tables or backfill legacy payment claims. Do not execute
   `upgrade heads`, stamp, or apply unrelated payment changes for this local
   account-access rollout. If already at 0036, the full release may apply
   0037 and merge revision 0038; if already at the independent 0037 head, a
   separately approved future full release can apply 0036 and merge 0038.
   Existing sessions for untouched users continue: old signed JWTs without
   auth_generation mean exactly generation 0.

   The 0037 parent change is safe only while the original #402 draft with the
   older 0036 parent has never been applied to a real environment. Verify this
   prerequisite before adopting this graph. Do not apply a revised migration
   history over an already deployed contradictory 0037 revision. The prior
   deployed 0035/0036 revision IDs and source remain unchanged.
3. Build and verify the Core and Control Center images together, including the
   actual DB migration/upgrade and authentication regressions. Deploy **every**
   authenticator/backend replica with generation-aware verification first.
   During transition leave account controls disabled. Do not mix generations of
   Core replicas after enabling changes.
4. Only after all authenticators are upgraded, configure a newly generated
   independent secret USER_ACCESS_ADMIN_KEY in the Core backend / Admin service
   env files. The Compose mapping injects it as POTAPOFF_USER_ACCESS_ADMIN_KEY
   only into the Admin service and USER_ACCESS_ADMIN_KEY only into Core API.
   Do not inject into the public frontend, MiniApp, collector or worker; do not
   reuse another API key, password, JWT secret or subscription credential.
   Blank/short/reused key fails closed. Both services must point at the same
   canonical deployment (Admin's existing potapoff source must be a read-only
   view of that very Core database). Explicitly inventory any ordinary-looking
   service/emergency accounts; enter their UUIDs in USER_ACCESS_PROTECTED_IDS
   on both Compose stacks before enabling. Never infer service identity by
   username prefix. Review protection and test one disposable account first.
5. Admin must require MFA, recent password+MFA reauthentication and same-origin
   JSON requests. The existing security middleware and modal remain unchanged.
   If a deployment lacks these controls the access route is unavailable.
   Upgrade the Admin UI and its route together; keep local sanitized projections
   intact when integrating a live overlay. No real account is changed by install.

Disable immediately rejects subsequent Core API requests using that account.
Password, Phantom and Telegram sign-in and existing checkout/subscription access
checks reject disabled users; existing checkout-only renewal cookies also have
generation checks. Restoring increments generation again, so neither the legacy
JWT nor the access/renewal tokens issued before disable are reaccepted. New login
is required. Old Phantom login nonces are nulled; active identity linking locks
accounts and refuses disabled/protected or previously revoked merged-source
accounts. Already delivered browser data, an in-flight authorized operation or
an independent TEST MiniApp session is not retroactively erased; this feature
does not control or promise session revocation in unrelated products or demo
stores. SSO TEST remains off and is not modified. No service credentials are
extracted or passed to the browser.

## Rollback

Before any access transition, rolling back Admin alone disables its buttons; the
new Core still enforces generations. Keep the new Core verification on all
replicas once any transitions have occurred. **Never route authentication to an
old generation-unaware Core** while valid old tokens exist: that could resurrect
an old token after restore. A full rollback of this security change requires a
planned, separately authorized global signing-key/session invalidation and
verification of all auth consumers; do not do this automatically. Keep additive
schema. Never downgrade a merged release just to remove this feature; its other
branch owns payment data and its own downgrade guard. Migration downgrade
explicitly refuses while any user's generation is
nonzero. No rollback changes is_active or history. Recover individual access via
the audited restore action. If a timeout/transport error occurs, re-read exact
account state; do not blindly retry stale operations. A no-op with the current
state and revision does not increment generation or produce a second Core event.
