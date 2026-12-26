# Security CI remediation — 2026-12-26

The exact head of PR #388 passed functional checks but failed the Telegram Collector and Launcher production dependency audits on domutils. The frontend build separately detected an affected Next.js release.

- Scope GramJS overrides to `telegram -> htmlparser2 12.0.0 -> domutils 4.1.2` in Launcher and TG Collector; retain Telegram 2.26.22 and its existing collector/API contracts. The maintained parser graph upgrades domhandler/serializer together rather than mixing incompatible DOM node generations.
- Require Node 22.12+ in those two workspace manifests for CommonJS loading of the ESM parser. Validation used Node 22.24.0 and npm 10.9.9.
- Upgrade Launcher and SolSub web to Next.js 16.5.3 with matching eslint-config-next and regenerated lockfiles. The [December security release](https://nextjs.org/blog/december-2026-security-release) requires patched 16.5.2+; [16.5.3 release notes](https://github.com/vercel/next.js/releases/tag/v16.5.3) document its follow-up fixes.
- Add a shared offline GramJS compatibility test to both security matrix jobs and the Launcher security gate. It exercises decoded text, UTF-16 entity offsets, code-language metadata, links, collapsed quotations and nested markup. No account or network is needed by these regressions.

Sources: [domutils CPU advisory](https://github.com/advisories/GHSA-42h4-gpjh-8xhf), [feed advisory](https://github.com/advisories/GHSA-67qx-9g9r-35qr), npm package metadata and actual audit output.

Validation: parser compatibility passes in both installed graphs; TG strict typecheck passes; TG tests 83 passed / 40 PostgreSQL-dependent skipped locally; Launcher security regressions, strict TypeScript and full `npm run build` pass on Next 16.5.3 (including its analysis suite). Production audit: TG has zero vulnerabilities; Launcher has zero high/critical findings. Remaining lower-severity findings are not waived by this change. GitHub CI on the published commit remains a separate required check.

No risk acceptance was extended, security gate disabled, collector session accessed, production operation performed, or live wallet/provider call made.
