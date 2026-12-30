# Staging Environment Intake

**T02 and T09 in progress.** The owner selected localhost with test TLS.
See [local profile acceptance](LOCALHOST_STAGING_20261226.md) for the tested
commit, OS, CPU, memory, image IDs, ports, storage boundaries and limitations.
The following checklist tracks the outstanding full target.
Related task: `T02` (target environment inventory), followed by `T09` (isolated staging deployment).

This document is an intake and safety gate, not a deployment authorization. Do not deploy to production or an unknown host to fill these fields. Do not commit credentials, private keys, recovery codes, wallet seeds, payment secrets, or raw environment files.

## 1. Required target details

Fill these with non-secret values:

| Field | Required value |
|---|---|
| Environment owner / operator | `<name or team>` |
| Hosting provider / account | `<provider and account/project reference>` |
| Staging host identifier | `<instance name; no public secret>` |
| Region / country | `<region>` |
| OS and version | `<supported Linux distribution/version>` |
| CPU / RAM | `<vCPU and RAM>` |
| Disk | `<size, type, free capacity, mount points>` |
| Docker Engine / Compose | `<versions>` |
| Staging domain(s) | `<dedicated staging FQDNs>` |
| DNS operator / zone | `<owner and zone>` |
| TLS termination | `<ACME/reverse proxy/load balancer>` |
| Ingress policy | `<ports and source CIDRs>` |
| Container registry access | `<GHCR pull identity/permission; no token>` |
| Secret manager | `<provider and secret names only>` |
| Backup destination | `<independent off-host destination>` |
| Backup retention / encryption | `<approved policy>` |
| Monthly cost ceiling | `<amount and currency>` |
| Approved maintenance window | `<UTC window>` |

## 2. Isolation requirements

- Staging must use a dedicated host or explicitly isolated VM/project, network, DNS names, volumes, databases, Redis, queues, and credentials.
- No production database, production volume, production secret, production webhook, or production payment endpoint may be mounted or reused.
- No production DNS cutover or public user traffic. Access should be restricted to an approved VPN / allowlist until ingress review is complete.
- Pin all application images to the exact reviewed commit SHA and immutable image digests. Never use `latest`.
- Use test wallets and provider sandbox/devnet endpoints only. Do not send real transactions or charge real users.
- Disable outbound X/TG/RPC/provider jobs by default. Enable each only after the account, scope, rate limit, budget, and evidence owner are approved.
- Keep production deployment workflows and production secrets out of the staging procedure.

## 3. Stacks and data boundaries to inventory

Before starting any service, identify the owner, image digest, Compose project, ports, volumes, database, DB role, Redis/queue dependency, secrets, and backup/restore procedure for each selected stack:

- POTAPoff / Launcher (PostgreSQL, Redis, RabbitMQ, SQLite/WAL stores, backend, frontend, workers, admin).
- Solana Subscription Service (separate PostgreSQL, Redis, API, web, Telegram bot).
- Memecoin Intelligence (separate PostgreSQL, Redis, API, worker; optional AI provider disabled by default).
- Telegram Mini App (backend, frontend, bot and its data dependencies).
- X/TG collectors and Intelligence services (source credentials and provider calls disabled until explicitly authorized).

Do not infer the number of databases from repository folders. Confirm actual Compose projects, named volumes, external networks, and data owners on the target.

## 4. Access and secret handling

- Use a dedicated, least-privilege staging operator identity. Record the identity and access method, not the private key or token.
- Prefer short-lived SSH certificates or a narrowly scoped deploy key with pinned host keys.
- Use separate, randomly generated staging secrets for every service and role. Never copy production secrets.
- Store secrets in the approved secret manager or protected host-side files with restrictive permissions; do not put values in GitHub comments, issues, commits, or this intake file.
- Confirm GHCR pull-only permissions for the staging host.
- Record secret names, owners, rotation date, and consumers; do not record secret values.

## 5. Evidence required before T09 can start

- [ ] All required fields in section 1 are completed and approved by the environment owner.
- [ ] Staging isolation and ingress rules are reviewed.
- [ ] DNS and TLS are configured for staging-only hostnames.
- [ ] Host capacity, OS, Docker and Compose versions are verified.
- [ ] Registry pull access is tested without exposing credentials.
- [ ] Staging-only secrets are provisioned and ownership recorded.
- [ ] Each selected Compose project and its data/volume boundaries are inventoried.
- [ ] Backup destination is independent of the staging host and encryption/retention are approved.
- [ ] Devnet/test-provider configuration is verified; real payment and production provider calls are disabled.
- [ ] Rollback operator, maintenance window, and stop conditions are approved.

Attach evidence references and update T02 before extending T09 beyond the isolated
profile. Completion of intake alone does not authorize production deployment.

## 6. Current blockers

- Full target hosting, region, capacity, DNS/TLS ownership, external ingress, registry, secrets and independent backup arrangements remain open.
- No staging operator or independent reviewer is assigned.
- The GitHub integration could not read main branch protection settings (API returned 403); branch governance must be verified by a repository administrator in GitHub Settings.
- The 65 successful CI checks and loopback TLS acceptance on `1f44b72` cover only their documented scope. Live payments and off-host disaster recovery remain open.

**Release decision remains NO-GO.**
