# Telegram Intelligence — evidence-first workspace

This is the internal Telegram mode of `/trade/analysis`. The top token conclusion is
mandatory, never collapsible. Expanding one channel, keyboard disclosure, changing
the filter or switching the existing tab does not request another source.
The only new browser request is the bounded same-origin GET
`/api/trade/telegram-dossier?mint=<mint>` alongside the existing explicit unified
Analyze request ID; it shares cancellation, cache and cooldown rules with the
existing source coordinator. No paid AI, scraping or write request is added.

The dossier is an archived-public projection, not full Telegram coverage. The
client validates exact mint, public channel handles, canonical t.me links,
counts, date bounds, source scope, unique historical mint+channel rows and
numerical units. Empty and unavailable sources remain distinct. The independent
legacy saved archive and configured bounded public reader remain visible;
public-link deduplication is display-only, not a population coverage estimate.

Per-channel history excludes the current token and uses only observations prior
to its earliest saved public mention. Fixed-horizon price measurements and
cohorts display sample denominators, with aggregate statistics withheld below five
measured rows. 24h cohorts are described as such; time/day bins are UTC marginal
cohorts. Historical price close, observed peak, and close-to-peak change are not
actual subscriber PnL or intraperiod maximum drawdown. Absent alpha comparables,
trade liquidity/age, explicit exits, edit/deletion history, true wallet/DEV
ownership and AI metrics are shown as unknown. Graph links are evidence of
observed forwarding or text similarity, not common ownership or manipulation.
Current token price comparisons require a verified explicit call, a confirmed
same-quote swap within 5 minutes before it, and another observed swap no later
than a minute after the target. Missing windows remain empty. X comparison
uses exact literal archived links only. Neither ordering nor the price comparison
establishes causation.

`scripts/telegram-dossier-ui.test.mjs`, `scripts/telegram-dossier-ssr.test.mjs`
and `scripts/unified-main-sources-regression.mjs` exercise synthetic offline
fixtures; fixtures are not imported by runtime client code. The existing
`tests/e2e/search-bar.mjs` checks keyboard expansion, top verdict, narrow
workspace and a single main-analysis dossier request against intercepted HTTP
responses. No real Telegram or on-chain provider results are required by tests.
