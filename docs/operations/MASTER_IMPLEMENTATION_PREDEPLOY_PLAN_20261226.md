# План завершения всего софта и проверки перед деплоем

Дата: 26.12.2026. Репозиторий: `vyborovamaria3-maker/claude-project`.
Результат плана: воспроизводимый релиз всех включённых компонентов с проверенными пользовательскими сценариями, миграциями, восстановлением и эксплуатацией.
Статус: **план создан; общая готовность к production ещё не подтверждена**. Создание этого документа не запускает деплой, миграции или внешние действия.

## 1. Исходная точка и границы

Проверено через GitHub и исходники 26.12.2026:

- `main`: `3a77eebf2efb174e6ee885bc43071a02301f5ac9`; API сообщает `protected=true`. Эффективные требования ревью, обязательные проверки и обход правил ещё нужно подтвердить отдельно.
- Релизный [PR #305](https://github.com/vyborovamaria3-maker/claude-project/pull/305): Draft, `3213586f83018b9c1c7c207799c11dd38c0ffc08`, 52 успешные проверки и одна условно пропущенная. GitHub сообщает `BLOCKED`, хотя конфликтов слияния нет.
- Исправления ETL, зависимостей, оплаченного доступа и браузерных сессий из #388/#389 уже включены в #305. Повторно переносить их без сравнения изменений нельзя.
- [PR #390](https://github.com/vyborovamaria3-maker/claude-project/pull/390): отдельное исправление тестов часовых поясов, `dc1497e73fd43123ad73b70efb5bd85860c38f32`, шесть успешных CI-проверок; пока не включён в #305.
- Реальная конфигурация сервера, физический реестр БД, доступность staging и актуальные эксплуатационные показатели в этой работе не проверялись. Старые документы не подтверждают их текущее состояние.

Продуктовый контур — **Solana-only**, согласно принятому архитектурному решению. X и Telegram остаются независимыми социальными источниками. Node Intelligence и Python Intelligence — разные приложения и хранилища.

«Всё работает» означает: каждая заявленная обязательная функция имеет пройденный сценарий, каждый сервис запускается из зафиксированной сборки, отказы и восстановление проверены, ограничения данных видны пользователю. Зелёная сборка сама по себе этого не доказывает.

## 2. Полный состав работ

| Компонент | Что довести и проверить | Подтверждение готовности |
| --- | --- | --- |
| `solana-launcher/` — основной Next.js интерфейс | Вход/выход, навигация, Market Overview, KOL, Blockchain, FOMO, Telegram Intelligence, подписки, загрузки и выгрузки доказательств | Браузерные сценарии через production-сборку и реальный reverse proxy |
| `solana-launcher/backend/` | FastAPI, сбор/ETL, авторизация, checkout, история, фоновые задания, Alembic | Полный backend-набор, конкурентные PG-тесты и контракт API/UI |
| Blockchain внутри Launcher | RPC, импорт seed-данных, пагинация, возобновление, SQLite/WAL, версии evidence, финальность и покрытие | Ограниченный сквозной сбор, повторный запуск без дублей, восстановление SQLite |
| `x-collector/` | Очереди, пул аккаунтов, прокси, backoff, архив, курсоры, аналитика, source outbox | Отказ/рестарт/повторная доставка и ограниченная проверка разрешённого источника |
| `tg-collector/` | MTProto, история, edits/deletes, FloodWait, resolver, ручные и плановые refresh-задачи | Сохранение курсора, корректировка/отзыв evidence, реальная свежесть |
| `intelligence/src/` и Node API | Contracts, inbox/outbox, registry, timeline, invalidations, features, supervised ETL | Три независимых source-store → одна проверенная mint → API/UI |
| Python Intelligence | Document/provider ingestion, jobs, NLP/scoring, свой storage, retry | Отдельный образ, миграции и тесты; отсутствие смешения с Node-store |
| `memecoin-intelligence/` | API/web/worker, граф, Telegram/AI, PostgreSQL/Redis | Сквозной сценарий исследования, реальные ошибки провайдера и восстановление |
| `admin-site/` | Контроль сервисов, настройки, доступы, MFA, audit, health, backup/recovery | Проверки двух экземпляров, защищённые операции и доступ после восстановления |
| `solana-subscription-service/` | API/web/bot/shared, Prisma, Redis, SOL/USDC, paid-through, notifications | Оплата → доступ → отмена → продление → истечение, включая гонки |
| `telegram-miniapp/` | Frontend/backend-new/bot, initData, user-upsert, права, маршруты и webhook | Подтверждённый пользователь Telegram проходит полный сценарий |
| Боты и дополнительные интерфейсы Launcher | `telegram-bot/`, `frontend/`, `solana-wallet-warmup/` | Определить используемые варианты; сборка, сценарии и явный режим тестовых операций |
| `packages/` и `mcp-servers/` | Общие contracts/outbox/DB/utils/AI gateway, совместимость MCP-инструментов | Контрактные тесты, сборки потребителей, auth/timeout/ошибки инструментов |
| `cockpit-tools/` | Desktop UI, Tauri/backend/sidecars и release assets | Отдельная desktop-сборка для заявленных ОС, smoke и preflight обновления |
| `pumpfun-chart/`, `scripts/`, `security/`, `.agents/`, submodule | Инвентаризировать назначение и фактическую комплектность; проверить используемые инструменты и закреплённый submodule commit | У каждого элемента есть тип: приложение, библиотека, инструмент или пустой/неполный модуль; неполный обязательный модуль блокирует релиз |

Наличие двух похожих UI/ботов не означает, что нужно запустить оба. Задача T01 должна установить используемый маршрут и судьбу каждого варианта. Ничего из перечисленного не считается проверенным по умолчанию и не исчезает из объёма молча.

## 3. Порядок выполнения и зависимости

```mermaid
flowchart TD
  A[Инвентаризация и единый релизный состав] --> B[Общий predeploy runner и сборки]
  B --> C[Изолированный стенд и миграции]
  C --> D[Доступы и платежи]
  C --> E[Источники и доставка]
  C --> F[AI, исследования и вспомогательные приложения]
  D --> G[Сквозные API и браузерные сценарии]
  E --> G
  F --> G
  G --> H[Нагрузка, отказы и длительный прогон]
  H --> I[Восстановление и финальная приёмка SHA]
  I --> J[Решение о деплое]
```

Ответственные ниже — роли, а не назначенные люди: **DEV** — реализация, **QA** — проверка, **OPS** — инфраструктура и восстановление, **OWNER** — продуктовые решения, **REVIEW** — независимое ревью. На T01 назначить конкретного ответственного и проверяющего каждой задаче.

### Этап 0. Зафиксировать состав релиза — P0

| ID | Работа | Условие завершения | Зависит от |
| --- | --- | --- | --- |
| T01 | DEV/OWNER: составить реестр всех сервисов, интерфейсов, workers, библиотек и инструментов из раздела 2 | Для каждого указаны назначение, точка запуска, пользовательский сценарий, зависимости, ответственный и обязательность | — |
| T02 | OPS: описать целевое окружение | Известны сервер/ОС/архитектура, ресурсы, домены/TLS, registry, staging, volumes, БД, секрет-хранилище; неизвестное помечено BLOCKED | T01 |
| T03 | DEV/REVIEW: выбрать один integration candidate и согласовать открытые PR | Сравнить #305, #390, #363/#369/#386, #387 и прочие пересечения; составить порядок включения без повторного переноса; зафиксировать полный SHA | T01 |
| T04 | OPS/REVIEW: проверить фактическую защиту main и возможность CI | Подтверждены обязательное ревью, запрет force-push, корректные required checks; намеренно падающий тестовый PR не проходит gate; #170/#373 переоценены по новым фактам | T03 |

### Этап 1. Сделать общий воспроизводимый predeploy — P0

| ID | Работа | Условие завершения | Зависит от |
| --- | --- | --- | --- |
| T05 | DEV: добавить декларативный release manifest и безопасный общий runner, например `scripts/predeploy.mjs` | Перечислены все обязательные профили; runner выполняет allowlist команд, выдаёт JSON/Markdown, nonzero при FAIL/BLOCKED/обязательном NOT RUN; его отсутствие сейчас не скрывается | T01,T03 |
| T06 | DEV/QA: разделить offline, isolated DB, browser, staging/live и recovery-проверки | Обычный offline-прогон не запускает внешнюю отправку, реальные аккаунты или платных провайдеров; пропуски явно видны в отчёте | T05 |
| T07 | DEV: воспроизводить версии Node/Python/БД и зависимости | Используются проверенные lockfiles и требования конкретного workspace; Node Launcher/TG не ниже 22.12; установка не меняет lockfile; критические skipped-тесты не считаются успехом | T05 |
| T08 | DEV/QA: связать runner с GitHub CI и release-gate aggregator | Финальная проверка охватывает весь release manifest независимо от PR paths; доковые PR не зависают на неприменимых required checks; пропавшая обязательная job блокирует выпуск | T04,T05,T06 |

### Этап 2. Поднять изолированный стенд и проверить данные — P0

| ID | Работа | Условие завершения | Зависит от |
| --- | --- | --- | --- |
| T09 | OPS: собрать образы и развернуть staging-профили из manifest | Только зафиксированные SHA/digests; health/readiness у всех сервисов; каждый URL ведёт в staging; пережит рестарт хоста; нет автоматического перехода к production | T02,T07 |
| T10 | DEV/OPS: составить фактический реестр хранилищ | X PG, TG PG, chain SQLite/WAL, Node/Python Intelligence, Product/Admin, Memecoin, SolSub/Mini App и Redis разведены по владельцам/ролям/volumes; количество БД не угадано по папкам | T02,T09 |
| T11 | DEV/QA: прогнать миграции на пустой БД и представительной заполненной копии | Сохранены оплаченные периоды, orders/evidence/audit и курсоры; проверены lock duration, interruption/retry, SQL/Prisma/Alembic ledgers; мигратор и runtime имеют разные права | T10 |
| T12 | DEV/OPS: проверить least privilege и полную резервную копию | Runtime не superuser; backup видит sequences/large objects/new LOs/нужные schemas; #216/#217/#218 проверены на текущем коде, уже исправленное не реализуется повторно | T10,T11 |

### Этап 3. Закрыть безопасность и состояние нескольких экземпляров — P0

| ID | Работа | Условие завершения | Зависит от |
| --- | --- | --- | --- |
| T13 | DEV/QA: проверить весь auth-контур | Cookie session через HTTPS/proxy, logout, disabled account, Telegram initData и срок действия, RBAC/IDOR, CORS/CSRF/origin, лимиты входа/загрузки и недоступность чужих отчётов проходят positive/negative тесты | T09,T11 |
| T14 | DEV/OPS: доказать shared Redis и блокировку MFA | Два экземпляра Admin/API не принимают повтор одного TOTP и не обходят лимит через другой процесс; рестарт не сбрасывает защиту; Redis outage даёт определённую безопасную ошибку | T09,T13 |
| T15 | DEV/REVIEW: выполнить dependency/image/secret scan и убрать подтверждённые дефекты | Нет открытых блокирующих security-находок; исключения имеют владельца, обоснование и срок; секреты не попадают в browser bundle, логи и отчёты | T07,T09,T13 |

### Этап 4. Довести платежи и подписки — P0

| ID | Работа | Условие завершения | Зависит от |
| --- | --- | --- | --- |
| T16 | DEV/QA: проверить checkout Launcher отдельно от SolSub | Launcher SOL/USDT и SolSub SOL/USDC не смешиваются; exact amount/recipient/reference/mint/finalized evidence/signature uniqueness проверены; неподдерживаемая валюта корректно недоступна | T11,T13 |
| T17 | DEV/QA: проверить весь жизненный цикл доступа | Оплата, demo, cancel, paid-through, renewal, expiry и maintenance; параллельные confirmation/renewal/expiry на настоящем disposable PG не создают двойной доступ/потерю периода | T16 |
| T18 | OWNER/DEV: утвердить и реализовать policy поздних/конфликтных оплат | Expired/cancelled order, disabled user, смена login, повтор signature и recovery имеют однозначный исход и audit; неизвестный платёж попадает в ручной разбор | T16,T17 |
| T19 | DEV/QA: проверить outbox уведомлений и честность premium | Retry/lease/DEAD/stale-period не теряют событие и не продлевают доступ повторно; возможный повтор Telegram при неоднозначном ответе документирован; фиктивных балансов/операций нет | T17,T18 |

USDT mainnet в Launcher не равен произвольному devnet-токену. В SolSub USDC checkout production намеренно закрыт до live price oracle: либо реализовать и проверить oracle до включения этой валюты, либо оставить валюту недоступной и не обещать её поддержку. Реальные средства, публикации и возвраты не используются как автоматический тест.

### Этап 5. Проверить X/TG и Blockchain как самостоятельные источники — P0/P1

| ID | Работа | Условие завершения | Зависит от |
| --- | --- | --- | --- |
| T20 | DEV/QA: закончить надёжность X Collector | Source rows/cursors сохраняются; lease fencing, account/proxy backoff, rate limits, архив и restart не создают дубликаты/потерю прогресса; #70 сверён с текущей реализацией | T11,T13 |
| T21 | DEV/QA: проверить TG ingestion и периодические задачи | История, edits/deletes, FloodWait и resume работают; analytics/market refresh/outcomes явно имеют расписание, lock, budget и heartbeat, а не считаются автоматически запущенными worker | T11,T13 |
| T22 | DEV/QA: проверить Blockchain | Поддерживаемые Solana layouts, pagination, deadline/budget, Token/Token-2022 mint, unsupported parsing и provider errors; повторный сбор не раздувает wallet links; SQLite read/write/WAL ограничения измерены | T11 |
| T23 | OPS/QA: выполнить ограниченные live source smoke | Для X, TG и RPC отдельно зафиксированы разрешённый аккаунт/источник, лимит, UTC, SHA и реальное evidence; без допуска/доступа статус остаётся BLOCKED/NOT RUN | T20,T21,T22 |

### Этап 6. Доказать сквозную доставку и правильность аналитики — P0/P1

| ID | Работа | Условие завершения | Зависит от |
| --- | --- | --- | --- |
| T24 | DEV/QA: объединить три независимых источника по verified mint | X PG + TG PG + chain SQLite → Node Intelligence PG; чужой mint/тикер/непроверенный адрес не подмешивается; каждый факт имеет provenance и времена | T20,T21,T22 |
| T25 | DEV/QA: проверить сбои доставки и invalidations | ACK только после destination commit; failed ACK, replay, collision, expired lease, edit/delete/retraction не теряют факт и не воскрешают отозванную связь | T24 |
| T26 | DEV/OPS: проверить постоянную supervised-работу | SIGTERM/drain, bounded retries, DLQ, reboot/restart, backpressure и несовместимая schema видимы; одиночный `--once` не выдаётся за работающий сервис | T25 |
| T27 | DEV/QA: проверить методики KOL/FOMO/social/campaigns/backtests | NULL/missing ≠ zero; известность данных на момент оценки, immutable price evidence, fees/liquidity/coverage и dependence-aware holdout проверены; #179/#365/#387 сопоставлены с SHA | T24,T25 |

### Этап 7. Довести остальные приложения, AI и инструменты — P1

| ID | Работа | Условие завершения | Зависит от |
| --- | --- | --- | --- |
| T28 | DEV/QA: закончить Node AI Gateway и Python Intelligence | Независимые runtime/storage мигрируются и запускаются; request-only где требуется, timeout/rate/cost caps, provenance/citations, invalid output и provider outage проверены | T11,T13,T24 |
| T29 | DEV/QA: проверить Memecoin API/web/worker/AI | UI → API → job → result → evidence работает; отключённый provider не возвращает выдуманный success; PostgreSQL/Redis outage и restart проходят | T11,T13,T28 |
| T30 | DEV/QA: завершить Mini App и все включённые боты | Настоящий Telegram-контекст, неверный/просроченный initData, race user-upsert, повтор webhook, RBAC и связанный пользовательский сценарий проверены | T13,T17 |
| T31 | DEV/QA: проверить packages/MCP/дополнительные UI и wallet tooling | Сборки потребителей и совместимость contracts; MCP auth/errors/timeouts; wallet-операции проверяются на fixtures/разрешённом test environment | T07,T13,T24 |
| T32 | DEV/QA: проверить Cockpit, submodule и неполные модули | Для desktop — сборка каждой заявленной ОС, sidecar launch, отсутствие утечки credentials, release preflight и update/recovery smoke; для `pumpfun-chart/` — восстановить обязательную реализацию либо зафиксировать подтверждённое назначение | T01,T07,T13 |

Наличие AI-кода не подтверждает качество модели. Наличие аналитики не подтверждает прибыльность. Необязательная внешняя публикация X/TG получает отдельный допуск; её отсутствие не заменяется фиктивной отправкой.

### Этап 8. Пройти пользовательские сценарии через production-сборки — P0

| ID | Работа | Условие завершения | Зависит от |
| --- | --- | --- | --- |
| T33 | QA/DEV: проверить веб и API как пользователь | Все сценарии раздела 4 проходят на staging через TLS/reverse proxy; прямой loopback-тест не заменяет ingress-проверку | T13,T19,T26,T27,T28,T29,T30,T31 |
| T34 | QA/DEV: проверить браузеры, телефоны и доступность | Desktop Chromium/Firefox/WebKit и реальные нужные Telegram WebView; mobile layout, keyboard/focus, loading/empty/error/expired states, download/export и service-worker cache policy | T33 |
| T35 | QA/REVIEW: провести независимую проверку изменений | Открытые замечания разобраны; P0/P1 дефекты устранены и ретестированы; трассировка «функция → тест → evidence» покрывает release manifest | T32,T33,T34 |

### Этап 9. Проверить нагрузку и эксплуатационные отказы — P0/P1

| ID | Работа | Условие завершения | Зависит от |
| --- | --- | --- | --- |
| T36 | OWNER/OPS/QA: утвердить нагрузочный профиль и численные пределы | До запуска зафиксированы объём данных, concurrency, p95, error rate, source lag, queue drain, память/диск и provider budgets; TBD-пределы блокируют финальную приёмку | T02,T33 |
| T37 | QA/DEV: сравнить main и candidate, выполнить нагрузку | Одинаковые отдельные snapshots, cold/warm runs и browser navigation; p50/p95/ошибки/SQL locks/RSS измерены; принятые пределы соблюдены | T36 |
| T38 | OPS/QA: проверить отказ каждой зависимости и alerts | DB/Redis/provider outage, killed worker, stale lease, сеть, исчерпание диска в disposable volume; health не маскирует остановку; уведомление оператору реально проверено | T26,T29,T36 |
| T39 | OPS/QA: выполнить длительный прогон | Не менее 24 часов в согласованном профиле, с restart и штатным расписанием; нет необъяснённого роста RSS/backlog, потерь данных и зависших jobs | T37,T38 |

Предлагаемый начальный профиль для обсуждения: 10 одновременных пользователей на 15 минут, затем 50 на 30 минут; повышение — только после замера ресурсов. Это план теста, а не доказанная производительность. Длительный прогон на mocks проверяет устойчивость кода, но не подтверждает живую X/TG-сессию.

### Этап 10. Восстановление и финальная приёмка — P0

| ID | Работа | Условие завершения | Зависит от |
| --- | --- | --- | --- |
| T40 | OPS/QA: восстановить полный backup на независимом изолированном окружении | Проверены independent manifest hash, PostgreSQL schema/owner/ACL/sequences/large objects, SQLite integrity/WAL и критические данные; сервисы стартуют и сценарии проходят после restore | T12,T33 |
| T41 | OWNER/OPS: измерить recovery и проверить откат | Согласованы и измерены RPO/RTO, есть предыдущие image digests и совместимый план отката; миграции с потерей history не откатываются слепым downgrade | T11,T40 |
| T42 | DEV/QA/REVIEW: заморозить SHA и собрать release evidence | Полный release manifest на финальном SHA: все обязательные проверки PASS, миграции/образы соответствуют ему, independent review получено; code change после прогона инвалидирует затронутое evidence | T08,T18,T23,T35,T39,T41 |
| T43 | OWNER/OPS/REVIEW: принять решение о деплое | Заполнен checklist раздела 7, назначены окно/оператор/rollback, проверен запуск workflow на допущенном main SHA; есть явное решение GO | T42 |
| T44 | OPS/QA: выполнить отдельный контролируемый rollout после GO | Поэтапное включение по графу зависимостей, smoke и мониторинг; при потере auth/данных/платежей или превышении согласованных пределов — остановка rollout и проверенный rollback | T43 |

T44 — последующий этап выполнения, **не действие, запущенное этим планом**. Одобрение плана не означает разрешения реальных платежей, публикаций, возвратов или изменений production-хранилищ.

## 4. Обязательные сквозные сценарии приёмки

| Сценарий | Что проверить до признания PASS |
| --- | --- |
| Вход → защищённая страница → выход | HTTPS cookie, отсутствие JWT в localStorage, роль пользователя, истёкшая сессия, запрещённый origin, отказ после logout |
| Проверенный Solana mint → общий отчёт | Реальные X/TG/chain evidence не смешиваются с одноимённым токеном; кликабельные источники, время, coverage, unknown |
| Изменение/удаление исходного сообщения | UI/API обновляются; invalidation одной стороны не стирает независимые факты другой; replay не возвращает отозванный факт |
| API/AI provider недоступен | Понятная ошибка или явно устаревшие данные; нет выдуманного результата; retries ограничены; стоимость не списывается повторно без учёта |
| Первый платёж → платная функция | Верный получатель/сеть/валюта/сумма/reference; одна signature не оплачивает два заказа; право доступа соответствует оплаченному периоду |
| Отмена → продление → истечение | Оплаченное время не теряется; параллельные jobs не перезаписывают renewal; notifications соответствуют актуальному периоду |
| Late/conflicting payment → support/recovery | Однозначный policy, доступ только полномочному администратору, audit; отсутствие автоматического незадокументированного refund/credit |
| Mini App/бот → API → профиль/подписка | Проверенный Telegram identity; безопасный повтор webhook и race создания пользователя; нельзя читать чужие данные |
| Admin → MFA → изменение настройки | Права, повтор TOTP между процессами, audit, отсутствие секретов в HTTP-ответе; ошибочная конфигурация не включает live-функции молча |
| Export/download evidence | Совпадение hash/числа строк, корректная пагинация и большие файлы; анониму и чужому пользователю отказ |
| Worker/хост перезапущен | Сохранены курсоры/очереди/leases; retries идемпотентны; backlog после восстановления уменьшается |
| Backup → restore → повтор сценария | Восстановлены бизнес-данные и права; приложения проходят auth/read/payment-state smoke; RPO/RTO измерены |
| Desktop/MCP/дополнительный обязательный модуль | Реальный запуск заявленного артефакта, проверенный пользовательский сценарий, корректный отказ зависимости |

Для каждого активного экрана составить такой же сценарий, если его нет в таблице. Обязательная функция со статусом unavailable остаётся незавершённой, если её доступность обещана пользователю или включена в оплаченный продукт.

## 5. Существующие точки проверки, которые нужно использовать

Команды ниже — ориентиры из текущих manifest/workflows, **не готовый скрипт запуска всех тестов на рабочей машине**. Зависимости устанавливаются по lockfile соответствующего workspace. DB-тесты запускаются только на явно выбранных disposable databases. Полные env/fixtures брать из указанного workflow; не переносить production DSN в тестовый runner.

| Контур | Существующая проверка / источник команд |
| --- | --- |
| Основание репозитория | `npm run runtime:check`, `npm run hygiene:check`; `.github/workflows/runtime-contract.yml`, `repository-hygiene.yml` |
| Launcher backend | `pytest -q`, Ruff/Mypy и Alembic rehearsal; `.github/workflows/potapoff-predeploy-gate.yml`, `.github/scripts/test-backend-alembic-restricted.sh` |
| Launcher frontend | `npm run security:test`, `npx tsc --noEmit`, `npm run build`; `.github/workflows/frontend-quality-ci.yml`, `mobile-responsive-ci.yml` |
| Реальная HTTP session | `node tests/session-http-smoke.mjs` после подготовки standalone build; `.github/workflows/frontend-quality-ci.yml` |
| API latency | `node scripts/market-overview-benchmark.mjs <main-loopback-url> <candidate-loopback-url>` в Launcher, на отдельных одинаковых snapshots |
| X | `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `npm run test:db`, `npm run test:postgres`; `x-collector-ci.yml`, `x-collector-monitoring.yml` |
| TG | `npm run typecheck`, `npm test`; `tg-collector.yml`, `tg-collector-frontend.yml`; live smoke отдельно |
| Node Intelligence / shared | `npm --prefix intelligence run check`; contracts/event-outbox checks; `intelligence-foundation.yml`, `source-producer-to-consumer.yml`, `shared-contracts.yml`, `event-outbox.yml` |
| Python Intelligence | `python scripts/verify_intelligence.py --full` с disposable PG и фикстурами из `.github/workflows/intelligence-ci.yml` |
| Admin | `bash admin-site/scripts/test-deep.sh`, restricted-role rehearsal; `admin-control-center.yml`, `admin-postgres-role-rehearsal.yml` |
| Memecoin | `npm run typecheck`, `npm test`, `npm run build` из `memecoin-intelligence/`; `.github/workflows/memecoin-intelligence.yml` |
| SolSub | Root workspace `typecheck/test/build`; Prisma generate/deploy по отдельному окружению; `.github/workflows/solsub-web-quality.yml`, `security-gates.yml` |
| Mini App | Backend `npm run test:user-upsert`, frontend/backend/bot builds; `.github/workflows/security-gates.yml` |
| MCP / Desktop | `mcp-servers`: `npm run build`; Cockpit: `npm run typecheck`, `npm run release:preflight`, build/Tauri-профили после проверки platform requirements |
| Security / backup | `.github/workflows/security-gates.yml`, `arch-02-security-backup-ci.yml`; реальное off-host recovery — отдельная операторская процедура |

Проверить эти entrypoints при реализации runner: некоторые umbrella scripts включают provider/network smoke, Prisma client generation или создание сборок. Не считать любой `npm test` автоматически offline и безопасным для произвольного env. Для PostgreSQL/SQLite/Redis test-fixtures у runner обязательны guard и отдельные имена/volumes. Команды `db:reset`, `down -v`, реальные collector login/send и production deployment в обычный predeploy не включать.

## 6. Учёт задач и доказательств

Исходный реестр T01–T44 сохранён в `docs/operations/MASTER_PREDEPLOY_TASKS_20261226.csv`: приоритет, роли, критерий готовности, зависимости, статус и поля для ответственного, проверяющего, SHA, окружения, времени и evidence. При выполнении дополнить записи компонентом, командой/workflow и ожидаемым/фактическим результатом. Предлагаемое место после реализации T05: `docs/operations/predeploy-runs/<run-id>/` для очищенного отчёта. Закрытые логи, backups и секреты хранятся вне репозитория.

Статусы: `PLANNED`, `IN PROGRESS`, `PASS`, `FAIL`, `BLOCKED`, `NOT RUN`, `N/A`. `N/A` разрешён только с обоснованием неприменимости; обязательную функцию нельзя так исключить без изменения согласованного состава релиза. Независимые evidence помечаются `offline`, `isolated-db`, `browser`, `staging-live`, `recovery`.

**Статус всех задач T01–T44 при создании плана: PLANNED.** Существующие зелёные CI из раздела 1 — входные доказательства для повторного использования после проверки применимости, а не отметка о выполнении всего плана. Каждая проблема сначала воспроизводится, затем исправляется отдельным reviewable PR и ретестируется. Исторический issue сам по себе не доказывает, что дефект ещё существует.

## 7. Финальный checklist GO / NO-GO

- [ ] Все компоненты раздела 2 учтены; обязательные функции прошли сценарии, все неполные модули разобраны.
- [ ] Зафиксированы release SHA и image digests; пройден полный release manifest, а не только path-filtered PR jobs.
- [ ] Нет открытых блокирующих P0/P1, security, payment/data-loss дефектов; независимое ревью завершено.
- [ ] Миграции на заполненных копиях, least privilege и реестр хранилищ подтверждены.
- [ ] Реальные source/provider smoke выполнены для включаемых возможностей; обязательных BLOCKED/NOT RUN нет.
- [ ] Оплата, paid-through, renewal/expiry, recovery policy и audit подтверждены по каждому продукту.
- [ ] Web/API/Mini App/боты/desktop проходят полный согласованный пользовательский путь.
- [ ] Нагрузка, freshness, alerts и длительный прогон соответствуют заранее согласованным числам.
- [ ] Off-host restore и запуск восстановленных приложений выполнены; RPO/RTO измерены и приемлемы.
- [ ] Оператор, окно, rollback и критерии остановки rollout назначены; OWNER/OPS/REVIEW записали GO.

Любой незакрытый обязательный пункт означает **NO-GO**. Необязательные предупреждения имеют владельца и срок. После изменения кода, схемы, ключевой конфигурации или набора образов повторить затронутые проверки и итоговый gate; старые зелёные статусы не переносятся автоматически.

## 8. Практическая очередность начала

1. T01–T04: реестр, сервер/staging и единый integration SHA; выяснить фактические причины release-blocked.
2. T05–T08: один отчёт predeploy, который показывает весь состав и реальные пропуски.
3. T09–T19: стенд, миграции, доступы, Redis/MFA и платежи — фундамент для всех приложений.
4. T20–T32: источники, доставка, аналитика, AI и оставшиеся продукты по зависимостям.
5. T33–T39: пользовательская приёмка, нагрузка, отказы и минимум сутки наблюдения.
6. T40–T44: полное восстановление, итоговый evidence и отдельное решение о выпуске.

Первая оценка объёма и сроков — после T01–T04: без реестра окружений и воспроизведения дефектов дата «всё готово» была бы догадкой. Первый измеримый результат — отчёт T05, в котором по каждому компоненту видно, что реализовано, что проверено и что блокирует деплой.

## 9. Связанные документы и задачи

- [Текущий релизный кандидат #305](https://github.com/vyborovamaria3-maker/claude-project/pull/305) и [последний тестовый follow-up #390](https://github.com/vyborovamaria3-maker/claude-project/pull/390).
- [Политика checkout, миграций и release gates](https://github.com/vyborovamaria3-maker/claude-project/blob/3213586f83018b9c1c7c207799c11dd38c0ffc08/docs/architecture/RELEASE_CANDIDATE_305_VALIDATION.md).
- [Интеграция релизного кандидата 26.12](https://github.com/vyborovamaria3-maker/claude-project/blob/3213586f83018b9c1c7c207799c11dd38c0ffc08/docs/operations/RELEASE_CANDIDATE_CONTINUATION_20261226.md).
- [Контракты хранилищ и Solana-only](https://github.com/vyborovamaria3-maker/claude-project/blob/3213586f83018b9c1c7c207799c11dd38c0ffc08/docs/architecture/DATA_CONTRACTS.md).
- [Операторский recovery runbook](https://github.com/vyborovamaria3-maker/claude-project/blob/3213586f83018b9c1c7c207799c11dd38c0ffc08/docs/operations/P0_OPERATOR_RELEASE_GATES.md): старые снимки protection/CI в нём исторические; использовать процедуру, актуальные настройки перепроверять.
- [Тесты восстановления трёх источников](https://github.com/vyborovamaria3-maker/claude-project/blob/3213586f83018b9c1c7c207799c11dd38c0ffc08/docs/architecture/THREE_SOURCE_RECOVERY_TEST_PLAN_20261031.md).
- Учёт существующей работы: #70, #170, #172–#180, #216–#218, #365, #373. Перед созданием новых issues сопоставить acceptance criteria и избежать дублирования.

Этот план расширяет прежний MVP-backlog до инвентаризации и приёмки всего софта. Он сохраняет отдельные границы приложений и существующие ограничения release-процедур.
