# AFTERPOOL

**The Solana Market Survival Observatory**

AFTERPOOL is an open-source research interface for observing Solana pools and studying how measurable trading activity changes over time. It is an analytics product, not a trading terminal, investment adviser, or price-prediction service.

## Public observatory

[Open the AFTERPOOL live research observatory](https://theoreticalpepe.github.io/AFTERPOOL/). The GitHub Pages build reads persisted JSONL observations from the dedicated `data` branch and labels them as cached/historical rather than real-time quotes.

## Run locally

Requirements: Node.js 20 or newer and npm.

```bash
npm install
cp .env.example .env
npm run dev
```

Open the Vite URL printed in the terminal (normally `http://localhost:5173`). The API server listens on port `8787`; set `PORT` in `.env` to change it. `npm run build` creates the production frontend, and `NODE_ENV=production npm start` serves that build and the API from the same Node process.

## Data modes and API credentials

With no API key configured, the application uses **synthetic local fixtures**. The fixture market names, identifiers, prices, reserves, activity counts, and chart candles are illustrative only; they are not real Solana assets or on-chain observations. The UI labels this mode and does not link its synthetic addresses to a block explorer.

To enable live data, create a free CoinGecko Demo API key, add it to `.env`, and restart the API:

```dotenv
CG_DEMO_API_KEY=your_demo_key
```

Alternatively, set `CG_PRO_API_KEY` for a Pro API key. If both variables are present, the Pro key takes precedence. Credentials are read only by the Node server and sent to CoinGecko in the documented authentication header; they are never included in browser code. Do not commit `.env`.

The server caches successful provider responses in memory for 60 seconds. Provider errors, including invalid credentials, plan restrictions, and rate limits, are shown to the user rather than silently replaced by sample data.

## Data sources and verified endpoints

The live provider is the CoinGecko GeckoTerminal Onchain API. Solana's GeckoTerminal network identifier is `solana`; this is distinct from CoinGecko's asset-platform identifier. The implementation uses:

- [`GET /onchain/networks/{network}/new_pools`](https://docs.coingecko.com/reference/latest-pools-network) for pool discovery. The documented response includes current pool price, volume windows, reserve, creation timestamp, transactions, and related token/DEX records. This endpoint covers pools created in the past 48 hours and returns up to 20 pools per page.
- [`GET /onchain/networks/{network}/pools/{address}`](https://docs.coingecko.com/reference/pool-address) to refresh a selected pool's current attributes and related token/DEX metadata.
- [`GET /onchain/networks/{network}/pools/{pool_address}/ohlcv/{timeframe}`](https://docs.coingecko.com/reference/pool-ohlcv-contract-address) for historical pool OHLCV. The detail page requests up to 30 daily candles in USD. CoinGecko documents a maximum 6-month range per request; older paid-plan ranges and access depend on plan.
- [`GET /onchain/networks`](https://docs.coingecko.com/reference/networks-list) and the [onchain data guide](https://docs.coingecko.com/docs/querying-onchain-data) document network identifiers; the app uses the verified `solana` identifier.

These are documented for both Demo and Pro API access. A valid key is required to enable the app's live mode. Availability, rate limits, and historical access remain subject to the selected API plan. The app does not fetch or infer historical liquidity: reserve is presented only as a current provider snapshot.

## Research methodology

- **Activity measured:** a pool has measurable activity only when both the provider's 24-hour buy and sell counts are present. It is labeled active for the current snapshot when those counts sum to more than zero. A zero count means only that no swaps were reported in that 24-hour window.
- **Activity trend (detail view):** shown only with at least six daily OHLCV intervals. The collector explicitly requests `include_empty_intervals=true`, so zero-volume intervals are retained. It compares mean volume for the latest three intervals with the preceding three; a decrease of at least 40% is labeled “Declining activity.”
- **Current activity/inactivity:** not inferred from OHLCV candle timestamps. A candle timestamp identifies an interval, not the exact last-trade time, and the provider may omit no-swap intervals. Without an explicit last-trade timestamp, current activity/inactivity is reported as insufficient evidence.
- **No recent reported volume (detail view):** the most recent positive-volume daily interval must be older than the selected 24-, 48-, or 72-hour threshold, and the available OHLCV interval series must span at least seven days. The timestamp identifies the start of a daily interval, not an exact last-trade time. This is a descriptive observation rule, not proof of inactivity or a validated survival model.
- **Cohorts:** grouped by the provider-reported pool creation timestamp in UTC. Pool creation is not necessarily the original token launch date. Activity percentages use only records with both swap counts.
- **Coverage:** data completeness counts the presence of the pool/token identifiers, pool creation timestamp, current price, 24-hour volume, current reserve, and buy/sell counts. Missing values remain unavailable.
- **No automatic longitudinal claim:** the new-pools feed is a current, 48-hour discovery window. Longitudinal retention claims require successful persisted snapshots across collection runs. Cohort comparisons describe the loaded or persisted evidence only and must disclose missing collection periods.
- **Liquidity:** only a current `reserve_in_usd` value is displayed when returned. Historical liquidity persistence is not available in this implementation.
- **Market Afterlife Index:** an explicitly experimental descriptive composite requiring at least six daily OHLCV intervals and both 24-hour swap counts. Its score components are weighted 40% for the current 24-hour activity signal, 30% for the share of returned daily intervals with positive volume (zero-volume intervals are requested explicitly), and 30% for a three-interval trend category. Evidence coverage separately reports market completeness and available OHLCV depth; confidence remains explicitly limited. It is not a scientifically validated or predictive survival model.

Generated research summaries compute their figures from the currently loaded provider response (or clearly marked synthetic fixtures). They describe observed data only and make no claims about market safety, token legitimacy, or investment outcomes.

## Architecture

- `src/components`-style UI is currently composed in `src/App.tsx`, with responsive design tokens and layouts in `src/styles.css`.
- `src/services/api.ts` is the browser's typed interface to the same-origin API.
- `server/index.ts` owns credential handling, CoinGecko requests, 60-second memory caching, pagination, response mapping, and local API routes.
- `src/data/demo.ts` contains synthetic-only fixture records.
- `scripts/build-static-data.mjs` joins the public `data` branch's JSONL partitions into the static dataset consumed by GitHub Pages.
- `docs/HACKATHON_READINESS.md` contains the research definitions, limitations, demo walkthrough, and submission checklist.
- `src/analytics/metrics.ts` contains the transparent activity, cohort, trend, and completeness calculations.
- `src/types.ts` contains shared data contracts.

## Development checks

```bash
npm test
npm run build
```

The application needs no database service or hosting provider to run locally. Live use requires a CoinGecko Demo or Pro API key; no key is needed to explore the local demonstration interface.

## Persistent JSONL collection

AFTERPOOL includes a Stage 2A/Stage 2 integration foundation for longitudinal research.

- `npm run collect:discovery` performs discovery only.
- `npm run collect:snapshots` refreshes current snapshots for pools in the persisted pool registry; it does not discover.
- `npm run collect:ohlcv` collects daily OHLCV only for pools in the persisted pool registry; it does not discover.
- `npm run collect:full` performs discovery, snapshots, and OHLCV.
- `AFTERPOOL_DATA_DIR` selects a local persistent JSONL directory.

The collector uses `COINGECKO_API_KEY` in GitHub Actions. The Node provider reads `CG_DEMO_API_KEY` or `CG_PRO_API_KEY`; workflow configuration maps the secret to `CG_DEMO_API_KEY` when Demo access is used. No key should be committed or placed in JSONL.

Historical records are stored on a dedicated `data` branch. The application branch remains separate. Publication fetches the latest data branch, appends only validated JSONL records that are not already present, regenerates manifests from all data partitions, then uses a normal non-force push. Existing records and untouched monthly partitions are never replaced by a runner's incomplete candidate. A fast-forward conflict causes a bounded refetch/merge/revalidation retry; if it cannot recover, the candidate artifact is retained for seven days and publication fails.

### Monthly request-budget bootstrap

The request-budget ledger accounts in conservative HTTP attempts, including retries and unsettled reservations. Confirmed CoinGecko billable credits are stored separately for reconciliation only; they are never converted to, added to, or treated as equivalent to HTTP attempts. Bootstrap `estimated-http-attempts` must conservatively cover prior actual attempts, while `unsettled-reserved-requests` covers reserved maximum attempts not already included in that estimate. The two attempt values must not overlap. The budget charges their sum; confirmed credits are informational.

If a current UTC-month partition is missing while older ledger or collection history exists, reservation and collection fail closed instead of assuming zero. Initialize that month explicitly against the local data directory after reconciling provider billing, attempts, and prior unsettled reservations. This command performs no CoinGecko requests and does not read or modify market observations:

```bash
npm run bootstrap-budget -- \
  --data-dir ./data \
  --month "$(date -u +%Y-%m)" \
  --monthly-limit 1000 \
  --safety-buffer 500 \
  --confirmed-billable-credits 25 \
  --estimated-http-attempts 18 \
  --unsettled-reserved-requests 6 \
  --reconciliation-reference "billing-export-2026-12"
```

All options are required. The month must be the current UTC month, limit/buffer and reconciled usage must be non-negative safe integers (the limit must be positive), and the reconciliation reference must be a non-empty single-line identifier. Configure the collection environment's `AFTERPOOL_MONTHLY_REQUEST_LIMIT` and `AFTERPOOL_REQUEST_SAFETY_BUFFER` to match the supplied limit and buffer before collection. The ledger records the remaining hard-stop budget (`monthly limit - safety buffer - estimated attempts - unsettled reservations`, floored at zero). Repeating an identical bootstrap is idempotent; a different or already-initialized ledger is rejected. Each new month with prior ledger history needs its own reconciled bootstrap before requests can be reserved.

### Data layout

```text
data/
  pools/YYYY-MM.jsonl
  discovery-observations/YYYY-MM.jsonl
  market-observations/YYYY-MM.jsonl
  ohlcv-candles/YYYY-MM.jsonl
  liquidity-observations/YYYY-MM.jsonl
  collection-runs/YYYY-MM.jsonl
  collection-gaps/YYYY-MM.jsonl
  request-budget/YYYY-MM.jsonl
  manifests/latest.json
  manifests/manifest-history/YYYY-MM.jsonl
```

### GitHub Actions setup

1. Add `COINGECKO_API_KEY` as a repository Actions secret. It is exposed only to the collection step.
2. The reserve and publication jobs require `contents: write`; the collection job only has `contents: read`. Checkout does not persist its token in Git configuration.
3. Optional repository Actions variables tune the workload: `AFTERPOOL_MONTHLY_REQUEST_LIMIT` (conservative unverified default `1000`), `AFTERPOOL_REQUEST_SAFETY_BUFFER` (conservative unverified default `500`), `AFTERPOOL_MAX_RETRIES` (`2`, maximum `10`), `AFTERPOOL_DISCOVERY_MAX_PAGES` (`10`), `AFTERPOOL_POOL_REFRESH_CAP` (`25`), and `AFTERPOOL_OHLCV_MAX_POOLS` (`25`). The defaults are deliberately not a claim about the account's real allowance. The collection gate `AFTERPOOL_ENABLE_COLLECTION` is **off unless explicitly set to `true`**. Before live schedules, reconcile the account plan and available usage, set repository variables to the exact configured allowance minus an explicit safety buffer, and add the API key secret.
4. The six-hour workflow runs discovery and snapshots without OHLCV. The daily workflow runs OHLCV only. Both scheduled and manually dispatched runs skip the reserve job unless `AFTERPOOL_ENABLE_COLLECTION=true`; leave it unset until the API key, monthly limits, and current-month ledger are configured. Manual dispatch offers the supported modes for each workflow; `full` explicitly enables all three operations and must only be used after the same setup.
5. Before any CoinGecko request, a write-authorized reserve job reads the data branch and publishes a monthly request reservation. The collection job uses that hydrated dataset; a separate publication job merges its candidate. Every provider attempt, including retries, is counted. Completed reservations settle to actual attempts; an interrupted run remains charged at its reserved maximum so a runner restart cannot reset or overspend the budget.
6. If the `data` branch is absent, it is initialized only after `git ls-remote` succeeds and confirms the branch is absent. Network/authentication errors fail closed. Existing historical branches without a trustworthy current-month request-budget ledger are blocked until the explicit bootstrap procedure above establishes reconciled usage safely.
7. Workflows share a non-cancelling concurrency group. This prevents concurrent runs from reserving and spending the same allowance, but GitHub Actions does not guarantee FIFO scheduling and may replace a pending run; do not assume every scheduled run executes.
8. Set `AFTERPOOL_ENABLE_COLLECTION=true` only after completing the billing reconciliation, monthly ledger bootstrap, API secret setup, and repository-variable configuration. The CI workflow and a successful full live collection run have been verified by GitHub Actions. Repeat scheduled runs are still needed to build a meaningful longitudinal evidence window.

Collection states are `success`, `partial`, `failed`, and `skipped_due_to_budget`. A partial or failed collection exits non-zero, but valid observations and its status are still published when available. Provider request errors are recorded as provider evidence. Workflow-failure or cancellation gaps are written only when the corresponding Actions job result supplies evidence; absence of a collection record alone is not treated as a missed schedule.

If publication cannot reconcile concurrent changes, it does not force-push or discard the candidate. The workflow fails visibly; the candidate artifact remains available for seven days. The branch's latest manifest is regenerated over every monthly JSONL partition, not just the current run.

### Read-only research endpoints

- `/api/research/dataset`
- `/api/research/runs`
- `/api/research/pools/:poolAddress/history`
- `/api/research/gaps`
- `/api/research/cohorts`
- `/api/research/manifest`
- `/api/research/status`

Research list endpoints accept bounded pagination with `limit` from 1 to 500. `/runs` accepts `status`, `/gaps` accepts `gapType`, `/cohorts` accepts `from` and `to` in `YYYY-MM-DD`, and pool history accepts `recordType`. Invalid filters return HTTP 400. `/status` reports persisted dataset, manifest, and monthly budget ledger state without exposing credentials.
