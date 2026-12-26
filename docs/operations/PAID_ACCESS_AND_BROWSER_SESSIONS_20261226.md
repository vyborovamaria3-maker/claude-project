# Paid access and browser sessions — 2026-12-26

## Behavior

- API webhook and standalone bot cancellation change only currently paid ACTIVE rows. CANCELED rows retain access while `endsAt > now`; missing, expired, unpaid and other-user rows never grant access. Cancellation retries preserve the original paid-through date.
- Explicit renewal extends from the furthest paid-through date, including canceled periods, and reuses an existing ACTIVE row when a legacy canceled row coexists. The existing per-user payment lock and one-ACTIVE-row constraint remain in place.
- Expiry maintenance includes canceled periods and conditionally rechecks status/end time before retiring a row, so a renewal after the scan cannot be overwritten by stale expiry work.
- Premium analytics now explicitly reports `availability: unavailable`, with null balance/activity/risk fields and an explanatory message. The UI shows unavailable data instead of a fabricated 12.42 SOL balance, demo transactions or an unsupported safety assessment. No analytics provider is claimed to be connected.
- The first-party Launcher browser login endpoint returns `{ authenticated, expires_in }` and sets the credential only in a Secure/HttpOnly/SameSite=Strict cookie. Both login forms use this response; browser code no longer reads or writes access tokens in localStorage. Legacy credential keys are removed without deleting preferences or wallets.
- Login/logout and the social-intelligence proxy reject cross-origin browser writes. The proxy uses a fixed endpoint/method allowlist, forwards the browser cookie as server-only authorization, keeps backend role checks authoritative, refuses redirects, and marks responses private/non-cacheable. Public origin checks account for the actual Host/ingress protocol behind a proxy, without accepting forwarded-host overrides.
- Social POST uploads enforce a 64,000-byte limit while reading, including chunked requests and underreported Content-Length. Oversized declared lengths are rejected before reading; streams stop and cancel as soon as the measured limit is exceeded. Interrupted uploads return a sanitized 400 without reaching the backend. UTF-8 split across chunks is preserved at the exact limit.
- The underlying FastAPI authentication contract is unchanged. The browser-specific login JSON shape changes deliberately; machine clients should continue to use their existing backend API. Logout expires this browser's session cookie; it does not claim global revocation of already-issued JWTs.

## Validation

- SolSub: 30 API regressions passed, including authenticated HTTP cancellation/access boundaries, explicit unavailable data, expiry-worker compare-and-set behavior, and payment/renewal serialization harnesses. The latter are offline harnesses, not a real concurrent PostgreSQL rehearsal. All workspace typechecks and API/web/bot/shared builds passed.
- Launcher: 16 browser-session regressions passed, full strict TypeScript/analysis/production build passed, and the real standalone HTTP rehearsal passed login-cookie issuance, a protected read, scope/origin checks, declared/chunked upload limits and logout. Lint reports zero errors (repository warnings remain).
- The new production HTTP rehearsal always starts a disposable loopback backend and frontend. It cannot inherit a production backend endpoint. It verifies login-cookie issuance, protected reads, scope/origin checks, oversized fixed-length/chunked rejection without a backend call, and logout; CI runs it after the standalone build.
- Local Chromium acquisition was blocked with HTTP 403 by the download endpoint, so no local browser rendering/performance pass is claimed. Existing browser/quality CI remains required on the final head.

No data migration, production mutation, account/session access, external collector activation, live payment or deployment was performed.
