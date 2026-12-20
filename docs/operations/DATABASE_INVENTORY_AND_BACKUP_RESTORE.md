# Database inventory and isolated backup/restore runbook

This runbook supports issue #172. It separates repository knowledge from operator-verified deployment facts. Unknown values stay `UNKNOWN` until evidence is collected.

## Inventory rules

Each row describes one physical database or durable store. A logical schema, local fixture, Redis instance and product runtime must not be counted as an additional physical database.

| Store or deployment | Physical host or service | Engine/version | Logical schemas | Owner | Backup method | Restore target | RPO | RTO | Evidence | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| X source PostgreSQL | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | PENDING | UNKNOWN |
| Telegram source PostgreSQL | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | PENDING | UNKNOWN |
| Node Intelligence destination PostgreSQL | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | PENDING | UNKNOWN |
| Python Intelligence PostgreSQL | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | PENDING | UNKNOWN |
| Memecoin store | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | PENDING | UNKNOWN |
| Admin PostgreSQL | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | PENDING | UNKNOWN |
| Subscription store | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | PENDING | UNKNOWN |
| Chain SQLite stores | UNKNOWN | SQLite | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | PENDING | UNKNOWN |
| Redis or queue state | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | PENDING | UNKNOWN |

## Collection evidence

For every physical store, record:

- Full sanitized connection identity and host or managed-service name
- Engine and version
- Database name and logical schemas
- Application owner and backup owner
- Backup command or managed backup policy
- Encryption and retention settings
- SSH host-key verification method when SSH is used
- Last successful backup timestamp and artifact checksum
- Expected RPO and RTO
- Whether the value came from configuration, provider console, a live query or a fixture

Never bypass SSH host-key validation. Do not put credentials, private keys, cookies, raw database dumps or personal data in this document.

## Isolated restore rehearsal

1. Select a redacted or disposable backup and record its checksum.
2. Provision an isolated destination with no route to production.
3. Verify the destination host key through the approved trust path.
4. Restore the backup using the documented identity.
5. Run schema and integrity checks.
6. Compare expected row counts and a fixed set of sanitized sample records.
7. Verify application read-only smoke tests against the isolated destination.
8. Measure elapsed restore time and record the actual RPO and RTO.
9. Remove the isolated destination and temporary credentials.
10. Link sanitized logs and the exact commit from issue #172.

## Completion record

- [ ] All deployed stores inventoried
- [ ] Physical stores distinguished from schemas, fixtures, Redis and runtimes
- [ ] Backup workflows and host-key pinning audited
- [ ] Isolated restore completed
- [ ] Integrity and sample evidence recorded
- [ ] Actual RPO/RTO recorded
- [ ] LIVE_TESTS entry added with date, SHA and log links
- [ ] No destructive production restore performed
