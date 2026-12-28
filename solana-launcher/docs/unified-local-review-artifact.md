# Unified local frontend review artifact

This stacked Draft PR targets the reviewed subscription branch. The frontend is built
from the exact pull-request head on an ephemeral GitHub-hosted Linux AMD64 runner
using the repository lockfile and ordinary production Dockerfile. The temporary
review Dockerfile makes the source-repair and actual build/test stage networkless
and runs strict Next Webpack compilation. No deploy, registry push, live provider
credentials or paid requests are involved. A separate disposable DOM test image uses the
integrity-pinned test fixture lock under `tools/unified-handoff-dom-fixture`; its
jsdom dependency and package files are not included in the shipped application image.
The fixture manifests have non-workspace names (`fixture.package.json` and
`fixture.package-lock.json`) because this is build-test data, not a standalone
deployable workspace; they are copied to canonical npm names only inside the
disposable fixture image. The production workspace inventory remains exhaustive.

The prior subscription entry, tariff and payment code remain intact. Automatic
Telegram TEST website handoff still defaults OFF and returns no auth cookie when
disabled. The receiver and session display are review source only; an authenticated
read-only display endpoint is supplied separately. The one-time issuer, encrypted
transport, database mapping, R3 MiniApp cutover and live cloud/paid provider
enablement are not installed by this workflow. The optional Alchemy work is not
included. Runtime provider settings must be provisioned separately on the local
host; source outputs distinguish unavailable and incomplete sources.

Download the successful artifact named `potapoff-unified-frontend-linux-amd64-<head>`.
Verify `SHA256SUMS` before importing the image; `BUILD-MANIFEST.txt` records the
exact source SHA and immutable Docker image ID. Do not start it as production or
replace any existing service until isolated acceptance and rollback preparation.
The image includes no local DB, user session, credentials or runtime policy.
