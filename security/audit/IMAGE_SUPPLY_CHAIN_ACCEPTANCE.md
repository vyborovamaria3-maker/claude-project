# Immutable-image security acceptance (private review candidate)

**Source base:** `d908f64b0cd2bbade57355d1cace26e997c91847` (#426). This patch is source-only; it does not deploy, modify databases, pull/build images, accept any risk, or declare the release ready.

## What changes

- All **six** previously `ignore-unfixed: true` image gates (Launcher backend/frontend/Telegram bot, Control Center, Subscription API and Intelligence) now request all severity levels and unfixed findings. They still use the same pinned Trivy action and its original default scanner version `v0.70.0`, now explicit. The pinned action's [inputs](https://github.com/aquasecurity/trivy-action/blob/ed142fd0673e97e23eac54620cfb913e5ce36c25/action.yaml) and [ignore-file handling](https://github.com/aquasecurity/trivy-action/blob/ed142fd0673e97e23eac54620cfb913e5ce36c25/entrypoint.sh) support the explicit empty scanner config and ignore file. Raw scanner JSON is not uploaded; only the sanitized package-level exact-image receipt is, including blocked/unfixed findings. Each image scan is report-only so a blocked image cannot suppress subsequent independent image builds or scans. A mandatory final `if: always()` gate independently checks every expected scan outcome and verifies every exact immutable report; missing, invalid, failed or blocked reports fail the job, with no continue-on-error on enforcement. Earlier non-scan build/test failures are not suppressed. Raw temp output is removed even on gate failure.
- `verify-report` independently matches Trivy `Metadata.ImageID` to the immutable Docker image ID, rejects missing/malformed/mismatched evidence, gates HIGH/CRITICAL by exact exception key, and keeps lower severities in inventory. A default-empty exception ledger is committed; no vulnerability is silently accepted. Exception expiry is exclusive UTC date, max 30 days CRITICAL / 90 days HIGH, with owner, reason and compensating control; wildcard, duplicate, stale and unused exceptions for a scanned image fail. Exceptions do not alter the scanner itself.
- Existing workflow job names, concurrency groups and permissions are untouched. Security Gates adds only the exact stacked #426 audit branch as a pull-request base so the sixth scan can run on GitHub-hosted CI; main and all existing manual/self-hosted guards remain unchanged. Other workflow triggers are untouched. Production deployment locks, release SHA drift guard, backup/rollback scripts and source manifests are untouched. Full Compose inventory remains a mandatory **separate acceptance** before production approval; it is not falsely marked as a completed release or auto-installed on a live host by this patch.
- Source scope manifest binds **31 declared services across four exact Compose files**, including optional profiles and one-shot provisioners/migrators. It also hashes each reviewed file. Planned inventory resolves locally present image references to immutable content IDs plus matching registry digests; checks drift, missing scopes/services/images, and scans each unique ID once. `--runtime` observes actual running container IDs/images inside the explicitly selected Compose projects, includes orphan detection and sanitized actual resource/health settings, and rechecks the snapshot after scanning. Unused profiles and absent running services are shown separately; runtime observation does not prove deployment completeness. Other independently installed services (e.g. development or private local sidecars) are **not** implicitly within these four production Compose projects. Expand and review the scope manifest for any additional release service, not by guessing.
- No command prints Compose environment values, full `docker inspect`, raw Trivy image config or arbitrary SBOM metadata. The scanner uses an explicit empty config/ignore file and removes ambient `TRIVY_*` variables in operator inventory mode, so findings are not intentionally filtered. It requests JSON all severities and a separate sanitized CycloneDX component SBOM; a failed SBOM leaves the vulnerability receipt visible but blocks the inventory gate. Actual scanner/DB versions and scan freshness, registry access, source build provenance/attestation and full runtime image coverage still need verification on a real staging runner.

## Operator flow (off-host staging only, explicit project names/config)

Use a current checked-out exact source with its reviewed scope file. Use the actual Compose project names and the actual environment file paths privately on that approved host. The helper does not print environment file contents and does not ask for provider, payment or Admin credentials. Existing Launcher deploy uses `.env.server`; pass it explicitly where applicable. Other Compose environment and project-directory options must match the actual deployment instructions. Do not copy production secrets into a CI log or checkout. No heavy image builds or scans on the owner's low-RAM PC.

```bash
# CI fixture check (no Docker or scanner needed):
python3 scripts/image-supply-chain-test.py -q

# Planned inventory: supply all four reviewed Compose paths and correct project names.
# Images must already be built/pulled under the authorized staging release procedure.
python3 scripts/image-supply-chain.py inventory \
  --scope-manifest security/audit/production-image-scope.json \
  --exceptions security/audit/image-vulnerability-exceptions.json \
  --compose potapoff=solana-launcher/docker-compose.production.yml \
  --env-file potapoff=solana-launcher/.env.server \
  --compose admin-site=admin-site/docker-compose.yml \
  --compose solana-subscription-service=solana-subscription-service/docker-compose.prod.yml \
  --compose memecoin-intelligence=memecoin-intelligence/docker-compose.production.yml \
  --out /approved/private-audit-dir/planned-inventory-20261230 --report-only
```

Project names above are **examples**, not assertions about an actual remote deployment. Use `--project-directory PROJECT=DIR` where the existing Compose deployment uses another base path. Use actual project names, explicit private env-file mappings, and a new output directory for each run. Tool does not pull missing images; the sanitized inventory lists them as blockers. `--report-only` means *collect evidence* and may exit 0 despite a blocked gate; `inventory.json.pass` remains false. For an enforce run use the same exact scope and images, a fresh output directory, **omit `--report-only`**; non-zero blocks acceptance. Repeat with `--runtime` against the approved staging deployment and compare the planned and observed immutable IDs, reviewed optional profiles, actual non-root/limits/health/ports and booted source release. Do not call this against an unrelated Docker daemon. An actual runtime inventory may contain a different replica count or inactive optional profile; do not infer payment/DB/service availability from image ID alone. The helper checks observed containers and snapshot consistency, not service health semantics, actual source attestation or external deployment completion.

## Remaining independent production blockers

| Acceptance | Evidence required to close |
|---|---|
| Complete actual image/CVE + SBOM coverage | Real off-host run with all expected declared/prebuilt images and actual running digests. Verify fresh Trivy DB/scanner version, immutable source/registry build provenance and exact match of scanned vs deployed images. Fix every reported blocker or explicitly accept exact scope with owner/reason/control/expiry. No actual scan executed in this source-only review. |
| Disaster recovery | Use the existing `solana-launcher/scripts/backup-production.sh` and `verify-backup-restore.sh` as reviewed procedures, but obtain actual encrypted independent off-host copy and independent clean-runtime restore. Verify roles/schema/data/WAL completeness, Redis/SQLite as applicable, measure RPO/RTO against owner-approved targets. Local disk archive or synthetic CI not proof. |
| RabbitMQ and queues | Real off-host node-loss/cold-restart rehearsal with persistent queues, acknowledgements, retry/dead-letter, idempotency/replay and observed outstanding-message preservation or recovery. No duplicate subscription/payment/access effects. |
| Canonical authorization/payment | Approved sandbox/TEST with actual signed Telegram identity, real pending/cancel/duplicate/replay/expiry/revoke reasoning and canonical ledger; no live payment or real deletion as a smoke test. Existing MFA/CSRF/revocation and release locks untouched. |
| Performance and operations | On adequate independent staging, measured concurrency, p95/p99, CPU/RSS/pools/queue lag/soak, resource headroom, alerts/runbook/rollback drill, owner-approved SLA. Presence of Compose limits/healthcheck is not proof of capacity. |
| Real analytics/AI | Source-specific rate budgets and authorized real public controls; exact token identity, price/quote evidence, partial/unavailable honesty and no unapproved paid calls. Separate from this code-only security gap. |

Never claim production GO based on this patch or historical green jobs. First run the new CI gates in a separately authorized Draft PR; unresolved image findings may now intentionally block the gate. Then independently validate the complete off-host acceptance and get explicit release decision. Preserve all existing deploy SHA/backup/rollback gates.
