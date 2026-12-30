# Wallet-link reconciliation

The refresh derives one contribution per shared token from the earliest trade
of each wallet. A pair first interacts when both wallets have participated.
The first interaction across tokens is the earliest of these timestamps.
Pairs use ascending wallet IDs and the existing unique pair constraint.
Pairs with no remaining shared tokens retain their IDs and custom metadata,
with zero counts, zero score, no first interaction and an empty token list.

On PostgreSQL, refreshes take transaction advisory lock `(21804, 1)` before
reading trades. The caller must commit or roll back to release it.
READ COMMITTED is required so a waiting refresh reads committed source data
after obtaining ownership. The query also refreshes objects already loaded in
the SQLAlchemy session. SQLite fixtures cover deterministic results only.

Existing inflated counters are corrected by a complete refresh. This changes
derived historical values. No production refresh was run during this audit.
Before an operator applies reconciliation, preserve a verified independent
backup and record current link IDs, counts, scores and metadata. Rehearse the
same refresh on an isolated restored database and compare the before/after
report. Schedule the approved production run with other ETL workers quiesced.
Retain the report with source snapshot and source commit identifiers.

The change does not add a periodic historical rewrite or a new migration.
The full collection path already calls refresh inside its transaction.
Its tests cover unchanged replay, removal and rollback on failure.

Generate a concrete preview on an authorized isolated restored database with
`python -m app.cli.wallet_link_preview --output preview.json`.
The command reads the shared projection without updating rows or allocating
sequence IDs. It closes the read transaction with rollback. Existing report
files are not overwritten. Custom metadata and
wallet addresses are omitted. Run it in a dedicated operator session because
rollback discards that session's uncommitted changes. The existing scheduled
refresh will derive corrected counts after activation. Review the isolated
preview before enabling the revised ETL in production.

To roll back code, revert the implementation commit. Restoring legacy inflated
counts is not a useful data rollback. Restore derived values from the reviewed
backup only through a separately approved data recovery procedure.

Local verification on PostgreSQL 16 used a dedicated loopback database and
temporary test schemas. Seven tests passed across SQLite and PostgreSQL,
including two concurrent inserts, stale preloaded objects, a waiting worker,
source deletion, inflated-value repair, canonical ordering and unique-pair
enforcement. Ruff and the ETL mypy check passed. The predeploy workflow now
runs these tests with its actual PostgreSQL service.
