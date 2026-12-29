# X author dossier (read-only subscriber)
 
This feature uses only the existing author-outcomes public archive produced by
`x-collector/scripts/author-outcomes`. There is no live X, RPC, AI, Telegram or
price-provider call, no collection, no DB migration and no existing source refresh.
 
Deploy the changed Core backend and Next frontend together. Optional operator
configuration: mount the trusted existing author-outcomes output directory
**read-only**, and set `X_AUTHOR_OUTCOMES_READ_DIRECTORY` in the Core backend
container to its absolute mounted path. Never expose the archive over HTTP or
mount a user session, credentials directory, or arbitrary shared filesystem.
Without this explicit mount the route reports unavailable. No Docker configuration
or production runtime is changed by this patch. Existing report/group/timing
examples are bounded, historical and incomplete; task-context/probable archives
are not treated as exact mint evidence.
 
Entry points:
- Next subscriber GET `/api/trade/x-dossier?mint=<exact Solana mint>`
- Core subscriber GET `/api/v1/social/x/token/<mint>/dossier`
 
Both require active subscriber authorization, with no broadened proxy or
internal API token fallback. Evidence is verified using the producer's canonical
hash and exact token membership of the saved price pool. Historical statistics
exclude target mint, later evidence and repeated author/mint rows. Stored
examples are a selective sample, not the complete archive. No outcome is
imputed from missing prices. 1% per side is hypothetical markout, not actual PnL.
No verified account owner, wallet, DEV, true rug, market cap/liquidity cohort,
alpha or paid promotion data are inferred. Similarity is observed text and
timing, not proof of ownership, causality or coordination.
 
Synthetic fixture generator (test-only):
```
python scripts/x-dossier/fixture_author_outcomes.py /tmp/x-dossier-fixture
cd backend
PYTHONPATH=. python -m unittest discover -s tests -p test_x_dossier_model.py
cd ..
node --test tests/x-dossier-request.test.mjs
```
