# Security policy

## Scope

This policy covers source code, CI/CD, authentication, data contracts, collectors, payment flows, deployment scripts, and repository configuration.

## Reporting

Do not open a public issue for a suspected vulnerability. Contact the repository owner through a private GitHub security advisory or another private channel available to the owner. Include:

- affected path and commit SHA
- a short reproduction or proof of impact
- required privileges and deployment assumptions
- a minimal mitigation suggestion, if known

Do not include credentials, cookies, Telegram sessions, private keys, production database dumps, or personal data in the report.

## Handling rules

- Do not test against production accounts, databases, wallets, or paid RPC without explicit operator authorization.
- Treat X cookies, Telegram sessions, bearer tokens, signing keys, and database URLs as secrets.
- Preserve evidence in redacted form.
- Keep fixes in a private branch or security advisory until coordinated disclosure is complete.
- Record whether validation was offline, isolated integration, or live. A green CI run is not evidence of live deployment safety.

## Release-sensitive areas

Changes to authentication, Telegram init data, wallet signatures, Solana payment verification, migrations, backup/restore, deployment SSH, CI runner selection, or secret handling require security-focused review and rollback notes.
