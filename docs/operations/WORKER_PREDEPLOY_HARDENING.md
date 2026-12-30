# Worker predeploy hardening

The production worker previously had no healthcheck. The new probe requires
a broker-mediated pong from the worker on this exact container hostname.
Another worker's response does not pass. Broker failures return a nonzero exit
without printing credentials or raw configuration errors.

Compose gives the worker a two-minute graceful shutdown window. This is a
provisional operator default for review against actual task duration and load.
The RabbitMQ recovery rehearsal checks the real probe against a running worker.
Unit tests cover the local response, wrong worker, no worker and redaction.

The audit also reproduced a startup validation error that repeated a supplied
signing secret in the traceback. Pydantic error formatting now hides input
values. The signing key is also excluded from the model field representation.
Seven focused worker/config tests passed. Ruff and mypy are required for the
backend, and the actual broker recovery job includes the worker probe.

This does not certify Beat singleton, autoscaling, full load behavior or
readiness of unverified profiles. Production activation remains blocked on the
documented release gates and independent recovery.

Rollback reverts the probe, Compose health/grace settings and validation
formatting commit together. Restart only the reviewed worker instance after
checking in-flight tasks. There is no migration or production data rewrite.
