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

The API's production Compose healthcheck now calls `/ready`. Production
readiness requires a PostgreSQL query and a Redis ping within a shared
five-second budget. The curl deadline is seven seconds. Both are provisional
until deployment latency is measured. A failure returns a generic 503.
`/health` remains a liveness check. Development keeps its in-memory limiter.
Health status gates startup and monitoring. Docker does not automatically
restart an unhealthy container on the basis of this probe alone.

Run `RUN_READY_STACK_TESTS=1 pytest -q tests/test_ready_stack.py` in a clean
backend checkout without a local .env. The test generates a temporary TLS
identity, migrates disposable PostgreSQL up, down one ledger revision and up
again, and starts the production-mode API on loopback. Stopping each owned
store in turn produced 503 on readiness, 200 on liveness, then 200 on
readiness after recovery in the same process. The test removes its containers
and anonymous volumes. Never downgrade a populated production ledger this way.

Beat contention and replacement are covered separately in broker recovery CI.
Autoscaling, load behavior and other deployment profiles still need evidence.
Production activation remains blocked on the release gates and independent recovery.

Roll back the API probe and its Compose check together. A liveness-only check
requires independent monitoring of both stores. To roll back the worker changes,
revert its probe, Compose health/grace settings and validation formatting.
Restart only the reviewed worker after checking in-flight tasks. Neither probe
requires a schema rollback or production data rewrite.
