# Legacy frontend scaffold

The release UI is the Next.js application in the parent `solana-launcher/`
directory, built with `Dockerfile.frontend.prod`. The repository owner confirmed
this release scope on 2026-12-26.

This directory retains a historical API client and incomplete UI scaffold. It
has no application pages and is not a second deployable frontend. Its old
package manifest and Dockerfile are retained for reference; they are outside
the active release installation/build route. Their dependencies are not
qualified for deployment.

The historical Compose file is now `../docker-compose.legacy.yaml` so Docker
Compose cannot choose it by default. Use the parent package's `compose:up` and
`compose:down` commands for the current local stack. Production uses the
separate production Compose/runbook and requires release approval.
