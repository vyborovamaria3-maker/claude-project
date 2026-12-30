# Independent backup audit follow-up

The current source was compared with PR #412 and issues #417 and #416.
The older audit statement that X Collector has no checksum is stale.
The Windows helper already writes SHA-256 sidecars, checks downloaded bytes
when Rclone is configured and removes paired sidecars during retention.
This mechanism was preserved.

PR #412 provides shared PostgreSQL and Redis backup and restore checks,
age encryption and verified Rclone transfers. Its earlier synthetic CI pass
does not establish an independent production backup. The owner confirmed that
no external backup storage is available.

The audit identified a publication race in both shared helpers. Bundle names
used second-resolution timestamps. Concurrent backups with the same label
could select one destination. A plain mv could then nest a second incomplete
directory inside the already published bundle. A backup could appear successful
while its returned artifact path referred to the other backup.

Bundle names now include an independent UUID. Publication uses mv -T so the
operation cannot silently nest one bundle inside another. The CI regression
freezes the clock, runs two real backups concurrently, checks distinct complete
bundles and checksums, and restores both. PostgreSQL restore checks the original
fixture row. Redis restore checks its marker key.

The new plaintext Redis case also reproduced a pre-existing failure. The
unencrypted archive was moved onto its own filename, which made mv fail.
The redundant move is removed. Encryption still replaces plaintext through
the existing age branch. The concurrent regression restores plaintext Redis
archives as well as the existing encrypted Rclone-copy scenario.

The change preserves archive names, encryption, checksum format and source
credentials. Consumers must discover the bundle from the returned artifact path.
They must not assume a directory name ends at the UTC second.
Rollback reverts the helper changes together. Existing archives remain readable.

No live database, broker volume, backup archive or credential was read.
Production retention schedules, off-host encryption, independent restore,
schema/application acceptance and per-store RPO/RTO remain NOT VERIFIED.
Local fixtures and successful CI do not change these statuses.
