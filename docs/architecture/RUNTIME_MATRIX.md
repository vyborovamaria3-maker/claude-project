# Runtime matrix

The core monorepo workspaces use Node.js 22 or newer. The repository root declares the local baseline in `.nvmrc`, and `npm run runtime:check` verifies the shared runtime manifests listed below. Memecoin Intelligence has a separate runtime check because its version alignment is delivered independently.

| Workspace | Runtime | Notes |
| --- | --- | --- |
| `x-collector` | Node 22+ | Collector and dashboard |
| `tg-collector` | Node 22.12+ | Telegram ingestion; synchronous CommonJS loading of the patched ESM HTML parser |
| `intelligence` | Node 22+ | Node Intelligence runtime |
| `packages/*` | Node 22+ | Shared contracts and utilities |
| `solana-launcher` | Node 22.12+ | Launcher UI and services; same patched Telegram HTML parser |
| `solana-subscription-service` | Node 22+ | Subscription API, web and bot |
| `memecoin-intelligence` | Node 22+ | Research application, checked by its own CI and PR #310 |

Legacy or isolated workspaces are intentionally outside this check until their runtime and CI contract are reviewed. In particular, `solana-launcher/solana-wallet-warmup` still declares Node 18+. Do not raise that requirement without running its build and runtime checks.

The runtime check validates metadata only. It does not prove that every application builds, that every dependency supports Node 22, or that production uses this version. Those claims require the relevant CI and deployment evidence.
