# Dependency coverage across the repository

The independent inventory found 27 package manifests and ten npm lockfiles.
The existing application gates did not cover every lockfile. A full scan
identified additional HIGH/CRITICAL findings in Mini App and project MCP tools.
The repository audit matrix now runs a clean npm ci and production audit for
all ten roots. Missing metadata, invalid severity totals and audit execution
errors fail the gate. There is no implicit zero-vulnerability result.

The Mini App schema/resolver and maintained Bot API transport changes reuse
reviewed code from the existing #392 candidate. They were tested again here.
Schema/resolver tests, strict types and frontend build passed. Three bot
behavior/redaction cases and an actual loopback form/multipart transport case
passed. No polling, real bot token or provider request was used.

MCP tooling uses pinned SDK 1.32.3, BrowserMCP 2.5.0 and Nx 24.1.1.
BrowserMCP and Nx are deliberate major-version choices. The first removes its
legacy Zod chain, and the second removes the affected Nx range. Compatible
updates refresh the remaining tooling graph. Perplexity's Zod dependency is
scoped to 4.6.7. Its actual stdio handshake, tool list and nonempty input schemas
passed against the updated SDK. No blanket Zod or parser major override is used.

Five MCP compatibility cases passed with outbound connections disabled.
They cover the three local servers, read-only queries against synthetic SQLite,
the upstream Perplexity schemas, and BrowserMCP/Nx CLI entrypoints.
The complete MCP package built successfully after a clean locked installation.
Live browser-extension behavior and provider/account access remain NOT VERIFIED.

Compatible lock updates also cover SolSub Next, Memecoin queue dependencies,
backend query parsing and cockpit tooling. Existing applicable build/test
workflows must pass on the combined candidate.

The current locked production scan reports zero HIGH/CRITICAL across the ten
roots. Moderate/low findings remain visible and are not accepted as release
exceptions. Their per-root counts, package ranges and advisory links are in the
timestamped evidence packet. An earlier MCP scan returned incomplete metadata
and was discarded. Registry stream resets during local installation were
recovered by verifying locked tarballs and repeating clean installation.

Rollback dependency manifests and lockfiles together. The Mini App bot migration
also requires reverting its ESM entrypoint, testable factory and transport
changes together. No source account data, production secrets or databases were
modified. Do not mix the old package manifest with the new runtime source.
