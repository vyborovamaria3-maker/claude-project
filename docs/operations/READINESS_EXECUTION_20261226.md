# Выполнение плана преддеплойной готовности — 26.12.2026

Рабочая ветка: `implementation/predeploy-readiness-20261226`. База: PR #391 (`96108205`), релиз #305 (`3213586f`). Исправление #390 перенесено коммитом `22131a5`.

Статус релиза: **NO-GO**. Реестр ниже отражает исходники и локальные проверки, а не утверждает, что все приложения уже развёрнуты.

## Окружение

Пользователь подтвердил существующий Docker с хранением на D. Read-only проверка: context `desktop-linux`, локальный named pipe, Linux Docker Engine 29.4.2, 8 CPU, около 3.8 GiB памяти. На D доступно около 166 GiB. Фактический путь Docker disk image не подтверждался; расположение на D сообщено пользователем. Node 22.24.0 установлен в отдельном инструментальном каталоге задачи; Python 3.11.9 доступен. Тестовые контейнеры создаются отдельно от рабочих данных.

Целевые production-домен/TLS, registry digest policy и независимое внешнее recovery-хранилище пока не определены. Локальный Docker позволяет продолжать изолированные проверки; он сам по себе не подтверждает эти условия.

## Состав софта из tracked manifests

| ID | Тип | Путь | Назначение | Точки входа | Хранилища |
| --- | --- | --- | --- | --- | --- |
| repository | tooling | . | Release tooling, security policies and developer workflows | scripts/predeploy.mjs | — |
| contracts | library | packages/contracts | Shared contracts contract/library | npm run check | — |
| db-common | library | packages/db-common | Shared db-common contract/library | npm run check | — |
| event-outbox | library | packages/event-outbox | Shared event-outbox contract/library | npm run check | — |
| shared-utils | library | packages/shared-utils | Shared shared-utils contract/library | npm run check | — |
| ai-gateway | library | packages/ai-gateway | Shared ai-gateway contract/library | npm run check | — |
| launcher-web | application | solana-launcher | Main product UI and evidence proxy | npm start | product-pg, chain-sqlite |
| launcher-api | application | solana-launcher/backend | FastAPI, checkout and ETL | uvicorn app.main:app, celery worker, celery beat | product-pg, product-redis, rabbitmq |
| blockchain | worker | solana-launcher/scripts | Solana evidence collectors, SQLite revisions and finality | blockchain-seed-collector.cjs, blockchain-finality-watch.cjs | chain-sqlite |
| launcher-bot | worker | solana-launcher/telegram-bot | Launcher bot frontend | index.ts | — |
| reply-frontend | legacy | solana-launcher/frontend | Исторический API client/scaffold; пользователь подтвердил основной UI из корня Launcher | Нет release entrypoint | — |
| wallet-tooling | tooling | solana-launcher/solana-wallet-warmup | Wallet tooling; build only, external transactions are excluded from checks | npm run build | — |
| x-collector | application | x-collector | X observations, queue, archive, analytics and source outbox | npm run worker, npm run scheduler, npm run dashboard | x-pg |
| tg-collector | application | tg-collector | MTProto source, history, revisions, analytics and outbox | npm run worker | tg-pg |
| node-intelligence | application | intelligence | Node event inbox, registry, timeline, features and AI gateway | npm run etl:supervise, npm run api:local | intelligence-pg |
| python-intelligence | worker | intelligence | Separate Python document/provider ingestion and scoring | python scripts/verify_intelligence.py --full | python-intelligence-store |
| memecoin | application | memecoin-intelligence | Research API, web and worker | npm start, npm run start:worker | memecoin-pg, memecoin-redis |
| qwen-service | provider | memecoin-intelligence/ai/qwen-service | Optional AI provider implementation; included for explicit qualification | Dockerfile | — |
| admin | application | admin-site | Operator UI, state, audit, health and recovery | Dockerfile | admin-pg, admin-state |
| solsub | application | solana-subscription-service | Subscription API/web/bot/shared workspace | npm run build | solsub-pg, solsub-redis |
| miniapp-backend-new | application | telegram-miniapp/backend-new | Telegram Mini App backend-new | npm run build | miniapp-pg |
| miniapp-frontend | application | telegram-miniapp/frontend | Telegram Mini App frontend | npm run build | — |
| miniapp-bot | application | telegram-miniapp/bot | Telegram Mini App bot | npm run build | — |
| mcp | tooling | mcp-servers | MCP tools and adapters; no live tool invocation in build checks | npm run build | — |
| cockpit | desktop | cockpit-tools | Desktop app, Rust/Tauri and Go sidecars | npm run build, npm run release:preflight | — |
| pumpfun-candles | library | pumpfun-chart | Standalone candle aggregation library, not a deployed chart app | backend/candle-aggregator.js | — |
| twscrape-vendor | vendor | solana-launcher/vendor/twscrape | Vendored source dependency | pyproject.toml | — |
| developer-submodule | submodule | work/collective-ai-tools | Pinned developer submodule, not a production service | gitlink 8062b56fd6d95b37ebd437fd4298821a9d2d032b | — |

В `pumpfun-chart/` отслеживается одна библиотека `backend/candle-aggregator.js`; отдельного развёртываемого chart UI здесь нет. `cockpit-tools/` действительно отслеживается Git, несмотря на совпадающую ignore-запись; это desktop-продукт со своими Rust/Go границами. Все tracked package.json/pyproject.toml/Cargo.toml/go.mod обязаны иметь владельца в release-manifest.json; появление неучтённого workspace завершает проверку ошибкой.

## Проверка governance и интеграции

GitHub protection main: требуется 1 approval, strict status checks, force-push/deletion запрещены. Required contexts: hygiene, secret-scan, frontend-security, backend-security, subscription-service-security, legacy-miniapp-security, intelligence-tests. `enforce_admins=false`, `dismiss_stale_reviews=false`, rulesets не возвращены. Отрицательный merge-gate и независимое одобрение ещё не доказаны. Текущий POTAPOFF_RUNNER=ubuntu-latest; workflow hygiene исправлен так, чтобы PR всегда использовал GitHub-hosted runner даже при будущем изменении переменной.

PR #363/#369/#386/#387 расходятся с кандидатом; целиком переносить их без сравнения нельзя. Предварительное compare API: #363 — кандидат 205 ahead/35 behind, #369 — 205/27, #386 — 195/9, #387 — 195/2. Их предметные diffs включены после сравнения: #363 — large-object grants перед каждым backup, #369 — Admin PostgreSQL recovery contract, #386 — checksummed Memecoin/SolSub backup/restore, #387 — dependence-aware temporal holdout. Дополнительно исправлены обнаруженные ниже дефекты. История расходящихся веток целиком не переносилась.

## Реализованный predeploy foundation

`release-manifest.json`: 28 компонентов, 65 обязательных проверок. `scripts/predeploy.mjs`: фиксированный allowlist операций, чистый env и отдельный HOME/TEMP, защита от реального .env, прямой spawn без shell, timeout/остановка дочернего дерева, санитизация логов, учёт skipped, JSON/Markdown report с SHA/dirty/Node/manifest hash. Частичный PASS не означает release GO. Browser/live/recovery без соответствующего harness/evidence остаются BLOCKED; для disposable PostgreSQL добавлен отдельный guarded harness.

Тринадцать проверок runner и fixture guard прошли, включая отказ от release GO, если успешная команда изменила исходники или HEAD. На Node 22.24 выполнены runtime contract, predeploy regressions, release policy и четыре shared-library check. Windows-сбой слишком длинного временного Git пути устранён коротким приватным scratch-каталогом и ограниченным process-local core.longpaths; для bash выбран Git for Windows. Новая CI foundation проверяет Windows/Linux и shared lockfiles; полный production gate ещё не завершён.

## Подтверждённые проблемы, которые исправляются

- Отсутствовали lockfiles shared workspaces и Node Intelligence: добавлены, установки и CI переведены на npm ci.
- Чистый npm ci Mini App frontend падал из-за рассогласованного Babel dependency graph: lockfile пересобран, чистая установка и frontend build прошли.
- Вспомогательный reply-frontend закрепляет старую Next.js 14.0.4; его назначение, совместимость и security upgrade требуют отдельного исправления.
- На этой машине npm периодически получает ECONNRESET; сетевой сбой установки учитывается отдельно от дефекта приложения.

Кодовые задачи продолжаются. Независимый reviewer пока не назначен. Никаких production-миграций, реальных платежей, source-login, внешней публикации или деплоя не выполнено.

## Локальные результаты первого прогона

Проверки выполнены на Node 22.24.0 / Python 3.11.9, в рабочем дереве до окончательного freeze SHA. Эти результаты не заменяют финальную exact-head release-приёмку.

| Контур | Результат | Ограничение |
| --- | --- | --- |
| Launcher backend | 438 passed, 0 skipped; Alembic upgrade; Ruff/Mypy по 152 файлам PASS | Disposable PG и тестовые данные, не восстановленная production-копия |
| Node Intelligence | 329 passed, 0 skipped | Synthetic source/evidence, отдельная fixture DB |
| TG Collector | 126 passed, 0 skipped; strict TypeScript PASS | Без настоящего MTProto login |
| Shared event outbox | 20 passed, 0 skipped | PostgreSQL + SQLite fixtures |
| SolSub | 44 passed, 0 skipped, включая actual PG notification rehearsal; typecheck/API/web/bot/shared builds PASS | Telegram mocked; это не staging SOL/USDC payment |
| Memecoin | TypeScript, тесты и production build PASS | Mock AI/provider fixtures |
| Mini App | Backend build и 2 user-upsert regressions PASS; frontend build PASS | WebView/real payment ещё не квалифицированы |
| Launcher / X / wallet tooling / Launcher bot | Strict TypeScript/build/lint соответствующих локальных проверок PASS | Полный browser/deploy путь ещё не закрыт |
| MCP / Cockpit | MCP build PASS; Cockpit TypeScript PASS | Реальные tools/desktop artifacts ещё не квалифицированы |

Исправлены воспроизводимые дефекты подготовки/тестирования:

- Mini App backend явно генерирует Prisma client перед build.
- SolSub root scripts сначала собирают shared workspace; повторный PostgreSQL outbox rehearsal использует отдельного fixture user и очищает его данные.
- Три PostgreSQL outbox теста теперь имеют собственные схемы: раньше повторный прогон читал остаточные публичные rows.
- XLSX smoke учитывает явно выбранный PYTHON, как production reader: Windows py launcher не требуется в приватном HOME runner.
- Нативный SQLite runtime для Windows установлен из официального release asset с проверенным SHA-256; binary остаётся вне Git.

`scripts/predeploy-fixtures.mjs` создаёт собственный PostgreSQL container с image ID/run label и портами только 127.0.0.1:55433/55439. Runner проверяет локальный Docker endpoint, точный running container ID/label, отсутствие host bind mounts и соответствие DSN разрешённым fixture DB/портам. Миграции разрешены только этому профилю; дальнейший тест блокируется без успешного шага подготовки. Это отдельный bridge, а не egress firewall. Остановка затрагивает только проверенные собственные container/network.

Все 40 GitHub checks первого implementation head `54131a1` прошли. Последующие изменения требуют нового exact-head CI; прежние зелёные checks не удостоверяют новый код. Core automated checks не подтверждают live accounts/provider, off-host recovery, RPO/RTO, нагрузку или полный desktop/browser acceptance. Общий release decision остаётся NO-GO.

## Следующий проверенный набор изменений

- Mini App bot переведён с устаревшей transport dependency на ESM/native-fetch SDK 1.1.1 с сохранением команд и WebApp flow. Импорт больше не запускает polling и не читает .env; provider errors не раскрывают token URL и не создают unhandled rejection. Build и 3 transport-fixture теста PASS; production audit — 0 vulnerabilities. В CI добавлены build/test/audit всех трёх Mini App компонентов.
- В runner добавлена повторная проверка dirty/HEAD после команд. Security Gates запускаются и для stacked PR, а не только PR с base main.
- Large-object ACL refresh и реальный dump/restore PASS в отдельном PG16 container; неизвестный LO owner, неверный bootstrap и непривилегированный caller отклоняются. Admin recovery проверяет 7 state tables, 18 critical columns и representative CI rows; authoritative production store — PostgreSQL, legacy SQLite остаётся условным migration source.
- Memecoin/SolSub backup и restore contract PASS в отдельном PG16 Bookworm container без сети. Сверены marker и large-object bytes. Negative cases: повреждённый архив, чужое имя/multiline checksum, отсутствующий/symlink sidecar, symlink archive и непустая БД (включая schema/type/function/LO). Исправлены ошибочный учёт системных TOAST tables и возможность проверки checksum другого файла. Remote copy/encryption/schedule не подтверждены.
- Intelligence: повторные token-day observations сводятся к первому UTC episode, effective sample size явно сохраняется. До исправления новые тесты воспроизвели timezone/input-order defects; после исправления 332 теста PASS, 0 skipped. Конфликтующие строки одного token/instant отклоняются, идентичные не увеличивают эффективную выборку. Это проверка методики, не реальная рыночная сертификация.
- SolSub web использует ESLint CLI и flat config вместо удалённого next lint. Исправлены derived local-host state, const declaration и обработка session responses так, чтобы запоздавший запрос не перезаписывал более свежую сессию. Lint PASS с нулём warnings; повторные typecheck и полный shared/API/web/bot build PASS на этом наборе.
- Для shell scripts закреплены LF line endings: Docker rehearsal воспроизвёл ошибку выполнения CRLF script, затем прошёл с LF.

Локальные логи: `work/predeploy/2026-12-26T13-23-17-965Z-5124/node-intelligence-tests.log`, отдельные `work/backup-contract-memecoin.log` и `work/backup-contract-solsub.log` в каталоге задачи (вне Git). Evidence первого head не заменяет финальную заморозку SHA. Итог по всему релизу остаётся **NO-GO**.

## CI feedback и Python data checks

На head `0913f94` прошли 48 GitHub checks, включая все четыре ARCH-02 rehearsals: PG16/PG17 full restore + SQLite WAL, LO refresh, role isolation и SSH pin negatives. Новый Mini App frontend audit обнаружил Zod advisory GHSA-mrhx-c7xc-m3w5; aggregator корректно отказал. Ещё два workflow не стартовали из-за недопустимого runner context в job env. Оба дефекта исправлены в следующем наборе; прежние failed checks не скрываются.

- Mini App frontend: Zod 4.6.7 и совместимый resolver 7.0.29; 2 validation/resolver regressions, strict TypeScript и Vite production build PASS; production audit 0 vulnerabilities. Функции валидации и пользовательское сообщение ошибки сохранены.
- Все workflow прошли actionlint 1.7.12 локально; binary digest проверен по official release metadata. В CI добавлен pinned/checksummed semantic workflow lint. Устранена прямая интерполяция head_ref в shell; существующая owner-only fence сохранена.
- Admin: 172 tests PASS, 0 skipped на disposable PostgreSQL. SQLite snapshot использует системный private temp вместо жёсткого /tmp; fixture readers явно закрываются перед удалением Windows temp directory.
- Python Intelligence: 217 tests + 16 Admin read-model tests PASS, 0 skipped; 4 fixture backtest cases PASS. Writer и отдельный SELECT-only reader проверены настоящим PostgreSQL. В runner добавлена guarded preparation с точными fixture URLs. Это core + PG проверка, не --full image/provider qualification.
- Исправлен ложный credential-file failure при совместной установке Node/Python Intelligence: dependency declaration cookies.d.ts под корневым node_modules не является Python worker cookie-файлом. Regression подтверждает, что .env, source keys и runtime cookies по-прежнему отклоняются.
- unittest skipped=N теперь распознаётся runner так же, как Node/pytest skips. Это не допускает ложный PASS при пропусках новых Python checks.

Логи: `work/predeploy/2026-12-26T13-43-11-467Z-12248/admin-tests.log` и `work/predeploy/2026-12-26T13-46-22-378Z-7960/python-intelligence-tests.log`. Manifest содержит 28 компонентов/64 checks; новый CI включает Python data fixtures и Mini App frontend typecheck/tests. Fresh head CI остаётся обязательным. Статус релиза **NO-GO**.


## Exact-head CI evidence — implementation candidate e0baefd

Проверка GitHub commit checks для SHA `e0baefd7abf3f29229d78c3eaee5148f779731a`: **30/30 completed success, 0 failure, 0 cancelled, 0 pending**. PR #392 остаётся open/draft; это не merge approval и не release GO.

Подтверждённые workflow/job evidence на exact head:

- POTAPoff predeploy gate: все 5 jobs PASS — Production Compose/Dockerfiles/deploy scripts; frontend typecheck/regressions/build; Control Center regression/Compose; backend/Twitter/Alembic; Qwen/Intelligence typecheck/tests/build.
- Production Compose/image job: production Compose и Subscription/Memecoin Compose validation PASS; read-only PostgreSQL role provisioner, SQL delimiter guard, least-privilege/ownership guard и rollback SHA tracking PASS. Backend, frontend и Telegram Bot production images собраны; HIGH/CRITICAL scans PASS. Backend runtime без build-only Python tooling; Telegram Bot final image проверен на non-root identity.
- Security Gates: frontend security, secret scan, backend security, legacy Mini App security, Subscription API security, Mini App user-upsert regressions и Subscription outbox PostgreSQL rehearsal PASS. Subscription API typecheck, API security regressions, non-root image smoke test, image scan и production dependency audit PASS.
- Predeploy foundation: workflow lint, Linux/Windows contract, shared-utils, Python data, Mini App frontend/backend/bot, AI gateway, contracts и db-common jobs PASS; foundation aggregator PASS.
- Дополнительные изолированные контуры: PostgreSQL 17 preprovisioned Admin DML-only startup PASS; ARCH-02 SSH pin negatives, PG16/PG17 full restore, SQLite WAL restore, role isolation и large-object backup ACL refresh/restore PASS; mobile-user smoke PASS.

Ограничение области доказательств: это exact-head CI и disposable/synthetic fixture evidence. Release manifest по-прежнему содержит 28 компонентов и 64 обязательные проверки; 30 GitHub checks не означают, что все 64 release checks квалифицированы. Browser acceptance через целевой ingress/TLS, staging-live provider/account checks, реальные payment flows, off-host recovery, host reboot/RPO/RTO, production environment/domain/registry digest policy и независимое reviewer approval остаются не подтверждены или BLOCKED. Никаких production migrations, live payments, external source logins или deployment этим прогоном не выполнялось.

**Release decision остаётся NO-GO.** Следующий допустимый этап — подготовить изолированный staging с закреплёнными image digests и явным владельцем/доступом к целевому окружению; live действия не выполнять до подтверждения владельца и безопасного тестового контура.


## Exact-head CI evidence — stacked candidate 1c567879

Fresh GitHub validation for `1c567879a32824015f321d90c8a9dcc18d0b9169` completed: **30/30 check-runs SUCCESS; 0 failure; 0 cancelled; 0 queued/in-progress**. The matching workflow-run query also reports 30 successful runs.

Evidence sampled from completed jobs:
- POTAPoff predeploy gate: Production Compose/Dockerfiles/deploy scripts; frontend typecheck/regressions/build; Control Center regression/Compose; Qwen/Intelligence tests/build; Backend/Twitter/Alembic — all PASS.
- Security Gates: Subscription API security, legacy Mini App user-upsert/security, backend security, secret scan, frontend security and Subscription outbox PostgreSQL rehearsal — all PASS.
- Additional jobs include PG17 preprovisioned Admin DML-only startup, PG16/PG17 role isolation and restore, PG16/PG17 plus SQLite WAL full restore, isolated X/TG/Blockchain producer integration, accessibility/performance, mobile smoke, and collector quality checks. Exact check-run aggregate is green; detailed scope remains limited to each workflow's fixture and commands.

**Stack relationship:** PR #392 is intentionally stacked on PR #391. The base branch `docs/full-software-predeploy-plan-20261226` currently points to `96108205b6d4345b3c6dc8f83ab3c26ae7ec05ec`, equal to PR #391's head SHA. PR #391 targets `integration/release-candidate-20261217`. Therefore #392 must not be retargeted directly to main or merged independently before its parent/base relationship is reconciled. PR #392 remains OPEN/DRAFT, has no submitted reviews and no inline review threads at this check.

Release manifest remains 28 components / 64 required checks. A green 30-check GitHub matrix is not evidence that all 64 release checks are accepted. Target staging/domain/TLS, provider/account live checks, real payment lifecycle, off-host recovery, host reboot/RPO/RTO, load/24h soak, production registry/digest policy and independent reviewer approval remain unqualified or blocked. No deployment, production migration, live payment or external provider login was performed.

**Release decision: NO-GO.** Next gate is parent PR #391 review/merge into the intended integration branch, followed by reconciliation and a fresh exact-head CI on #392. Only then proceed with authorized isolated staging qualification; do not skip independent review or production safeguards.


## Governance and current CI evidence — 2026-12-26 14:55 UTC

Exact-head validation for candidate `8755b0746c608d135702550c8cd4c0105a97c8a0`:
- GitHub check-runs: **25 success / 5 in progress / 0 failure / 0 cancelled** at 14:55 UTC. Remaining active jobs are frontend typecheck, production Compose/frontend image build, Subscription API non-root image smoke, PostgreSQL monitoring browser setup, and accessibility/performance browser smoke. This is not a completed matrix yet.
- PR #392 remains OPEN/DRAFT, base `docs/full-software-predeploy-plan-20261226`; PR #391 remains OPEN/DRAFT, base `integration/release-candidate-20261217`. #392 is stacked on #391's head. Neither PR has submitted reviews; #391 has no issue comments at this check.
- Main branch reports `protected=true` at SHA `3a77eebf2efb174e6ee885bc43071a02301f5ac9`. The branch metadata exposes seven required status contexts: `hygiene`, `secret-scan`, `frontend-security`, `backend-security`, `subscription-service-security`, `legacy-miniapp-security`, and `intelligence-tests`, enforced for non-admins. The direct branch-protection endpoint returned 403 to this integration; effective PR-review rules and bypass actors are therefore **not independently verified**. Do not claim a negative merge-gate test has passed.
- Manifest remains 28 components / 64 required checks. T01/T02/T03/T05-T08 are IN PROGRESS; T04 is BLOCKED pending independent governance evidence; T09-T44 remain PLANNED or dependency-blocked. Local/disposable Docker and CI evidence does not establish a configured target staging host, TLS ingress, secrets ownership, provider accounts, real payment acceptance, off-host recovery, host reboot/RPO/RTO, load/24h soak, or independent reviewer approval.

Next safe work: finish the five exact-head jobs, then request independent review for #391 and #392 and confirm effective branch rules with repository owner/admin access. Do not merge either stacked PR, deploy, run production migrations, or use live payment/provider accounts without the corresponding approval and isolated environment.

**Release decision remains NO-GO.**


## PR overlap and integration sequencing — 2026-12-26 15:05 UTC

PR/file-scope reconciliation:
- #391 is a documentation-only parent candidate (3 files: `docs/CODEX_PROGRESS.md`, `docs/operations/MASTER_IMPLEMENTATION_PREDEPLOY_PLAN_20261226.md`, `docs/operations/MASTER_PREDEPLOY_TASKS_20261226.csv`). It targets `integration/release-candidate-20261217` and remains OPEN/DRAFT, with no submitted reviews or review threads.
- #390 is OPEN/DRAFT against the same integration branch and changes `docs/CODEX_PROGRESS.md` plus `x-collector/tests/social-metric-outbox.test.ts`; no submitted reviews or review threads.
- #387 is OPEN/READY against `main`, changing `intelligence/src/validation.ts` and `intelligence/tests/validation.test.mjs`; no submitted reviews or review threads.
- #386 is OPEN/READY against `main`, changing the Memecoin/SolSub backup scripts, workflows, runbook and ignore files; no submitted reviews or review threads.
- PR #392 already contains the corresponding paths from #390, #387 and #386 (including X Collector metric tests, Intelligence validation, backup scripts/workflows/runbook). Treat those PRs as overlapping source candidates, not independent changes to merge blindly. Verify exact patch equivalence and provenance before closing or retargeting any PR; no PR was closed or retargeted in this step.
- #392 remains stacked on #391's exact head/base SHA. Preserve that parent relationship until #391 is reviewed and integrated into the intended integration branch, then reconcile #392 against the updated base and rerun exact-head CI. Do not merge #392 independently or retarget it straight to main.

Exact-head CI snapshot for #392 head `77acdcf6ea4f105e96c5437b85f8da173f3418f8` at 15:05 UTC: **6 success / 9 in progress / 15 queued / 0 failure / 0 cancelled**. Completed successes include Control Center regression/Compose, SolSub backup/restore, Windows predeploy contract, web, Python, and AI gateway foundation. The remaining matrix is still running; this snapshot is not a pass.

All four PRs (#391, #390, #387, #386) have no submitted reviews and no review threads at this check. PRs #391/#390 are draft; #387/#386 are ready-for-review but unreviewed. Mergeability metadata alone is not review approval or release acceptance.

**Release remains NO-GO.** No PR was merged, closed, retargeted, or deployed.


## Final exact-head CI completion — 2026-12-26 14:59 UTC

Fresh GitHub check-run query for PR #392 head `d6339b6ae85ce7bee9e08b0b99c50cd55173aee0`:
- **30/30 SUCCESS; 0 failure; 0 cancelled; 0 queued/in-progress.**
- Production Compose/Docker/deploy job completed successfully, including frontend image scan, Telegram bot production image build/scan/non-root runtime verification, and Compose/deploy-script validation.
- Subscription service security job completed successfully, including production API image HIGH/CRITICAL scan and production dependency audit.
- Backend/Alembic/payment lifecycle regressions, frontend build/typecheck, Intelligence build/tests, Control Center, security gates, secret scan, PostgreSQL rehearsals and remaining matrix checks all completed successfully.
- PR #392 remains OPEN/DRAFT, base `docs/full-software-predeploy-plan-20261226`, head unchanged at this SHA. PR #391 remains OPEN/DRAFT with no submitted reviews or comments at this check.

This is a completed **GitHub CI matrix for this exact SHA**, not release acceptance. It does not convert the 64-check manifest to PASS: all 28 components still have no independent reviewer assigned; 13 checks are manual; staging-live/provider/payment and recovery/host-level qualification remain outside CI evidence. The 30 green checks must not be described as proof of production readiness.

Next gate: obtain an independent reviewer and repository-owner confirmation of effective governance, review/integrate parent PR #391 into its intended integration branch, reconcile PR #392's stacked base, and run exact-head CI again after any rebase. Then execute authorized staging-live and recovery checks with disposable/test accounts and recorded evidence. No production deployment or migration is authorized by this CI result.

**Release decision remains NO-GO.**

## Exact-head progress update — 2026-12-26 15:55 UTC

Current implementation head: `e6d0bc494d329d950ef262e3ad29dcac2a23b12a`.

Latest GitHub check-run snapshot for this exact SHA: **15 success / 12 in progress / 3 queued / 0 failure / 0 cancelled**. This is a live snapshot, not a completed CI matrix.

Additional verified disposable-fixture evidence:
- Admin PostgreSQL 17 preprovisioned DML-only runtime rehearsal: PASS (Admin Control Center CI job).
- PostgreSQL 16/17 role isolation and backup restore rehearsal: PASS.
- Large-object backup ACL refresh and restore: PASS; log marker `LARGE_OBJECT_BACKUP_GRANT_AND_RESTORE_OK`.
- Port-aware SSH host-pin negative regressions: PASS.
- PostgreSQL 16/17 + SQLite WAL full restore remains IN PROGRESS; the WAL-aware backup primitive and locked SQLite runtime setup passed, while complete backup/isolated restore/corruption rejection is still running.

Other current jobs:
- Production Compose validation and PostgreSQL provisioner SQL guards passed; least-privilege role rehearsal is running, followed by image build/scan/runtime checks.
- Backend syntax and migration graph, including execution under isolated non-superuser migration role, passed; Twitter/KOL/migration regression tests remain running.
- Control Center regression, PG17 DML-only startup, Compose validation and container/security jobs passed.
- Backend security, legacy Mini App security, legacy user-upsert tests and secret scan passed; subscription security/outbox and frontend security remain in progress.

Evidence is limited to exact-head CI and disposable/synthetic fixtures. It does not qualify target staging, real payment/provider flows, off-host recovery, host reboot/RPO/RTO, 24-hour soak, effective branch protection, or independent review. The 28 component reviewers remain UNASSIGNED and the release manifest still contains 64 required checks, including manual gates.

PR #391 and #392 remain OPEN/DRAFT; #392 remains stacked on #391. No PR merge, production migration, live payment, external source login, or deployment was performed. **Release remains NO-GO.**

## Exact-head continuation — 2026-12-26 15:59 UTC

Current branch head remains `6711fdaccd1b558858e16863e407825515835472` (PR #392).

Fresh check-run snapshot for this exact SHA: **5 success / 5 in progress / 20 queued / 0 failure / 0 cancelled**. Newly completed successes include Intelligence foundation, Shared DB adapters, Shared contracts, Runtime Contract, and repository hygiene. The transactional outbox adapters and verified-source-to-Intelligence integration workflows also completed successfully; these are workflow-level results, not a completed full release matrix.

Recovery evidence clarification:
- The earlier ARCH-02 run on the prior implementation SHA `e6d0bc494d329d950ef262e3ad29dcac2a23b12a` completed all four disposable jobs successfully: PG16/PG17 + SQLite WAL backup/restore and corruption rejection, role isolation, large-object ACL/restore, and port-aware SSH pin regressions.
- The full-restore job explicitly logged `SQLITE_BACKUP_OK`, `BACKUP_RESTORE_VERIFIED isolated=true`, `SYNTHETIC_RESTORE_TEST_OK product_pg admin_pg blockchain_sqlite_wal intelligence_sqlite_wal`, plus rejection of corrupted archives, incomplete manifests, symlinked sources and missing databases.
- The corresponding ARCH-02 workflow for the current SHA `6711fdaccd1b558858e16863e407825515835472` has been created but its jobs are queued at this snapshot. Therefore prior-SHA evidence is useful regression evidence, but exact-head recovery is **not yet re-confirmed**.

PR #392 remains OPEN/DRAFT and stacked on #391. No review submissions or review threads are recorded for #392. The 28 manifest components still have `UNASSIGNED` reviewers. T09–T11 and T13–T28 remain unexecuted/planned in the master task register; real staging, payment/provider, off-host/host-reboot, RPO/RTO and soak evidence remain outstanding.

No merge, production migration, live payment/provider operation or deployment was performed. **Release remains NO-GO.**

## Exact-head recovery qualification — 2026-12-26 16:08 UTC

For implementation SHA `f9cb78ccf7b039ae8ec3f40a422d919026eb4e79`, the ARCH-02 workflow `51971851487` completed all four disposable-fixture jobs successfully:
- Synthetic PG16, PG17 and SQLite WAL full restore, including corruption rejection — PASS (job `160688365702`; all seven steps completed successfully).
- PG16/PG17 role isolation and backup restore — PASS (job `160688365962`).
- Port-aware SSH host-pin negative regressions — PASS (job `160688365966`).
- Large-object backup ACL refresh and restore — PASS (job `160688366007`).

This closes the exact-head *synthetic CI rehearsal* gap previously recorded for ARCH-02. It does **not** close operational recovery: independent off-host backup persistence, target-host restore, host reboot recovery, measured/approved RPO/RTO and post-restore application smoke remain outstanding. T12 remains IN PROGRESS; T40/T41 remain PLANNED.

The same SHA's overall CI snapshot remains 29 success / 1 in progress / 0 failure / 0 cancelled. The remaining job is Production Compose/Docker/deploy scripts: Telegram Bot production image build is in progress; its HIGH/CRITICAL scan and final non-root runtime verification are pending.

PR #392 remains OPEN/DRAFT, stacked on #391. No review submissions or inline review threads are recorded; all 28 manifest components still have reviewer `UNASSIGNED`. T04 effective branch governance, T09-T11 staging/data qualification, T14 MFA/Redis, T16-T19 payment acceptance, T23 live source evidence, T35 independent review, T36-T39 load/soak, and T40-T43 final acceptance remain open.

No merge, production deployment, live payment/provider operation or live migration was performed. **Release remains NO-GO.**

## Exact-head continuation — 2026-12-26 16:19 UTC

Current implementation SHA before this documentation-only update: `62dd44bc45d6f66f378dd2f04263b110a7fb3ef6`.

Fresh check-run snapshot: **29 success / 1 in progress / 0 failure / 0 cancelled**. The only active job is Production Compose, Dockerfiles and deploy scripts. Within that job, production Compose validation, Subscription/Memecoin Compose validation, PostgreSQL provisioner guards, least-privilege rehearsal, Admin rollback-SHA tracking, backend image build/runtime-tool exclusion/HIGH-CRITICAL scan, and frontend image build/HIGH-CRITICAL scan have passed. Telegram Bot production image build is IN PROGRESS; its HIGH/CRITICAL scan and final non-root runtime verification are pending.

The ARCH-02 workflow for this exact SHA (`51973368115`) completed all four disposable-fixture jobs successfully: PG16/PG17 + SQLite WAL full restore/corruption rejection, PG16/PG17 role isolation, port-aware SSH host-pin negative regressions, and large-object backup ACL refresh/restore. This confirms exact-head synthetic CI recovery coverage. It does not qualify independent off-host persistence, target-host recovery, host reboot, measured RPO/RTO, or post-restore application smoke. T12 remains IN PROGRESS; T40/T41 remain PLANNED.

The release manifest remains 28 components / 64 required checks; all 28 component reviewers are `UNASSIGNED`. T04 remains BLOCKED pending effective main-branch governance evidence. T09-T11 staging/data/migration qualification, T14 shared MFA/Redis, T16-T19 payment acceptance, T23 live source evidence, T35 independent review, T36-T39 load/soak, and T40-T43 final acceptance remain open.

PR #391 and #392 remain OPEN/DRAFT; #392 is stacked on #391. No review submissions or inline review threads are recorded for #392. Main remains unchanged. No merge, production deployment, live migration, or real payment/provider operation was performed. **Release remains NO-GO.**

## Exact-head continuation — 2026-12-26 16:30 UTC

Current implementation SHA before this documentation-only update: `bf6f3c0f50b40c11273274714a65528ff019aa0b`.

Fresh check-run snapshot: **29 success / 1 in progress / 0 failure / 0 cancelled**. The sole remaining check is `subscription-service-security`. Its API typecheck, vendored dependency regressions, API security regressions and Telegram compatibility checks passed; the non-root production API image build/smoke is still running, followed by its HIGH/CRITICAL image scan and production dependency audit. Therefore this check is not yet PASS.

Other newly confirmed exact-head results include:
- Predeploy foundation aggregator — PASS (Ubuntu/Windows contracts, workflow lint, foundation, Mini App and Python data jobs).
- Accessibility/performance — PASS (browser behavior, production-equivalent session HTTP rehearsal, cross-browser smoke, Axe WCAG and Lighthouse mobile report).
- Backend/Alembic — PASS (full PostgreSQL migration graph, non-superuser migration role, Twitter/KOL regressions, subscription/payment race rehearsals).
- Frontend typecheck, regressions and production build — PASS.
- Frontend and backend security, secret scan, Compose/container security and ARCH-02 SSH/restore rehearsal — PASS.

ARCH-02 exact-head disposable recovery evidence remains successful for PG16/PG17 + SQLite WAL full restore/corruption rejection, role isolation, port-aware SSH host-pin regressions and large-object ACL/restore. This is not off-host target-host recovery, host reboot qualification, measured RPO/RTO, or post-restore application smoke. T12 remains IN PROGRESS.

The release manifest still contains 28 components and 64 required checks; independent reviewers remain unassigned. Staging, target environment, shared MFA/Redis, live payment/provider acceptance, source live smoke, independent review, load/soak and final acceptance remain outstanding. PR #392 remains OPEN/DRAFT and stacked on #391. No merge, production deployment, live migration or real payment/provider operation was performed. **Release remains NO-GO.**


## Primary UI и shared Admin authentication — 2026-12-26

Пользователь подтвердил: в релиз входит основной UI из корня `solana-launcher`; `frontend/` остаётся legacy. Исходный API client и Dockerfile сохранены. Старый Compose переименован в `docker-compose.legacy.yaml`, поэтому default discovery не выбирает его вместо рабочего стека. npm compose up/down явно указывают текущий файл; отдельный opt-in volume-removal helper использует абсолютный путь к тому же файлу. Никаких Compose up/down или удаления volumes не выполнялось. Boundary + mocked volume-command tests: 7 PASS. Manifest по-прежнему учитывает legacy-компонент, но требует проверку границы вместо сборки отсутствующего UI.

Общий offline-прогон до этого решения дал 38 PASS, 1 FAIL (неполный legacy frontend), 2 BLOCKED (manual vendor/submodule qualification). После решения legacy boundary PASS. Полный прогон был до синхронизации последних remote commits и не считается финальной сертификацией нового SHA. Логи: `work/predeploy/2026-12-26T13-48-34-909Z-6956/`; boundary: `work/predeploy/2026-12-26T13-51-08-520Z-26000/`.

Прямой production-path тест Admin обнаружил отсутствие `consume_totp_step` у PostgreSQL session store: базовые SQLite MFA tests этого не покрывали. Три новые PG/HTTP regressions воспроизвели ошибки до исправления. Реализованы:

- Atomic monotonic TOTP high-water mark в `admin_totp_steps`: один из восьми параллельных запросов принимается, повторный/более старый шаг отклоняется и после повторного создания store.
- Shared atomic login/MFA/reauth attempt budget в `admin_auth_attempts`, с резервированием до проверки. Состояние переживает restart; истечение окна и очистка после успеха проверены. Используется существующая Admin PostgreSQL, отдельный Redis/broker для Admin не добавляется. Redis-backed API остаётся отдельной незакрытой частью T14.
- PostgreSQL outage для replay/limiter даёт sanitized 503 без fallback к памяти и без DSN в ответе.
- Два настоящих приложения Admin с отдельными локальными SQLite paths и общей PG отклоняют повтор того же MFA-кода через второй экземпляр.
- Схема создаётся мигратором; preprovisioned DML-only contract расширен двумя таблицами/индексом. CI role rehearsal проверяет replay/limiter под restricted runtime без DDL. Нужен свежий PG17 CI на новом head; локальные unit/PG tests используют PG16.
- Initial SQLite→PG cutover сохраняет TOTP high-water mark только монотонно; повторный deploy не перезаписывает живое PG состояние. Active sessions по-прежнему требуют нового MFA. Существующий cutover marker/fingerprint protocol сохранён.
- Admin backup/restore contract расширен до 9 таблиц и 24 critical columns; synthetic restore обязан вернуть TOTP и limiter rows. Fresh full-recovery CI требуется после изменения schema contract.

Итог локально: **176 Admin tests PASS, 0 skipped**, включая HTTP/two-instance/concurrency/outage/cutover regressions; **17 runner/fixture tests PASS** после синхронизации remote improvements. Log: `work/predeploy/2026-12-26T16-59-57-125Z-8492/admin-tests.log`. Новая миграция production не запускалась. T14 остаётся IN PROGRESS; staging ingress, API Redis outage и процессы реального целевого окружения не квалифицированы. Общий release decision — **NO-GO**.


## Реальный Redis shared-auth rehearsal

Добавлен обязательный check `launcher-api-shared-redis`: manifest теперь **28 компонентов / 65 checks**. Он запускается только в isolated-db profile после проверки локального Docker fixture context. В отдельный процесс передаётся только local engine address; Docker config/ambient credentials не наследуются. Сам harness создаёт Redis из зафиксированного local image ID, с уникальными container/network labels, 128 MiB memory cap, read-only rootfs/tmpfs и портом только 127.0.0.1:55440. Удаляются только ресурсы с проверенным ownership; реальные dotenv files блокируют запуск.

С настоящим Redis 7 прошли:

- ровно 3 разрешения из 16 параллельных запросов двух API limiter instances, с действующим TTL;
- отдельный новый Python process видит уже исчерпанный лимит (HTTP 429);
- после реальной остановки своего Redis fixture оба limiter instances отказывают; production auth helper возвращает HTTP 503 + Retry-After, без memory fallback и без Redis credentials в response.

Прогон через общий runner: PASS, log `work/predeploy/2026-12-26T17-10-58-735Z-18400/launcher-api-shared-redis.log`. Проверка добавлена в backend predeploy CI. Redis server restart/restore и host-level rollout не подтверждены этим тестом: restart phase относится к API process. Вместе с Admin PG replay/limiter tests это закрывает важную synthetic часть T14; staging acceptance и полный release GO остаются незакрытыми.
