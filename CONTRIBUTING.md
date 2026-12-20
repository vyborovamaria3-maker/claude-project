# Contributing

## Repository shape

This repository contains several independent applications and data stores. A change must name the workspace it affects and must not assume that another directory shares its runtime, database, authentication domain, or deployment process.

Before changing code, read the nearest README and the relevant contract documents.

## Pull requests

- Keep one user-facing or operational change per pull request.
- Target `main` unless a dependency is documented in the PR body.
- Include the exact validation commands and commit SHA used for evidence.
- Mark live X, Telegram, Solana RPC, production database, and external-model checks as `NOT RUN` when they were not executed.
- Do not include credentials, session files, private keys, raw production exports, or unredacted logs.
- Schema and migration changes must describe backup, rollback, and compatibility impact.
- Do not merge a draft or stacked PR only because an older commit had green CI. Re-run checks on the latest head.

## Local validation

Use Node.js 22 for Node work. Prefer disposable databases and fixture data.

Examples:

```sh
npm --prefix packages/contracts run check
npm --prefix packages/event-outbox run check
npm --prefix intelligence run check
```

Read each workspace README before running commands that can access accounts, paid RPC, external APIs, or a non-disposable database.

## Evidence standard

A passing offline test proves only the behavior covered by that fixture. It does not prove live source coverage, production recovery, profitability, or deployment readiness. Record external validation separately with time, full SHA, sanitized logs, scope, and owner.
