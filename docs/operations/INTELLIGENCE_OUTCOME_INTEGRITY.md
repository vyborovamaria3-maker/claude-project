# Outcome and calibration integrity

The audit reproduced a failure when creating the first calibration bucket.
SQLAlchemy column defaults were still unset when Python attempted to increment
the counters. Bucket creation now supplies initial values explicitly.

An outcome is unique by snapshot and horizon. Its calibration contribution can
be confirmed, contradicted or unknown. Repeating the same observation leaves
counts unchanged. A correction moves the contribution between categories.
Returning to unknown removes the old sample and its confidence contribution.

Concurrent writers to the same outcome or to different outcomes in the same
bucket serialize through PostgreSQL transaction advisory lock `(21804, 2)`.
The persisted outcome and calibration delta commit together. The operation
requires READ COMMITTED and reloads cached ORM entities after lock acquisition.
This intentionally serializes outcome writes while preserving existing schema
and task interfaces.

Eleven combined ETL/outcome tests passed with a disposable PostgreSQL 16 target
and SQLite. The outcome tests include duplicate concurrent evaluation and
distinct concurrent samples in one bucket. Five outcome/advanced-intelligence
tests passed separately. Ruff and mypy passed for the backend.

No historical production values were changed. Previously incorrect buckets
need an independently reviewed comparison against authoritative outcomes.
Take and verify an independent backup, restore it in isolation, calculate a
before/after report and approve the specific changes before any production
reconciliation. The patch does not schedule an automatic backfill.

Rollback reverts the code commit. A data rollback follows the reviewed backup
procedure. This patch does not validate production outcome history, provider
coverage or predictive quality.
