# AFTERPOOL Hackathon Readiness Pack

## One-line description

AFTERPOOL is an open-source Solana market observatory that turns repeated CoinGecko GeckoTerminal pool observations into a transparent research dataset for studying pool activity, volume changes, cohort composition, and evidence quality over time.

## Short submission description

New token pools appear constantly, but a launch is not the same as a durable market. AFTERPOOL collects pool discovery records, repeated market snapshots, daily OHLCV revisions, current reserve observations, collection-run outcomes, and explicit collection-gap evidence. It publishes an append-only JSONL research history and a public dashboard that distinguishes observed facts from missing evidence. Its experimental Market Afterlife Index is descriptive, transparent, and explicitly not a validated survival or investment model.

## Why it matters

- A one-time price or liquidity snapshot cannot establish whether a market persists.
- Pool creation timestamps are not necessarily token launch timestamps.
- A missing observation is not evidence of zero activity.
- Current reserve is not historical liquidity.
- A daily OHLCV interval timestamp is not an exact last-trade timestamp.
- Collection gaps and provider failures must remain visible instead of being silently treated as inactivity.

AFTERPOOL is designed around those distinctions.

## Data pipeline

1. **Discovery:** collect Solana pools from GeckoTerminal's recent-pools feed.
2. **Identity:** use the composite key `network + poolAddress`; retain provider pool creation time separately from AFTERPOOL first-seen time.
3. **Snapshots:** periodically refresh selected pools and retain successful observations with provider metadata and payload hashes.
4. **OHLCV:** collect daily USD candles, including empty intervals, and preserve revisions rather than overwriting earlier observations.
5. **Liquidity:** retain reserve as a timestamped current-provider observation; do not present it as historical depth.
6. **Budget and provenance:** reserve request capacity before provider calls, settle actual attempts, and publish collection-run and collection-gap records.
7. **Publication:** append validated JSONL records to the dedicated `data` branch; regenerate manifests and a static public dataset.
8. **Dashboard:** show persisted observations as cached/historical, not as a real-time quote.

## Research definitions

- **Active snapshot:** both 24-hour buy and sell counts are available and their sum is greater than zero.
- **No 24h swaps:** both counts are available and sum to zero. This describes the provider's reported 24-hour window only.
- **Insufficient data:** required counts or history are missing.
- **Declining activity:** with at least six daily intervals, mean volume across the latest three intervals is at least 40% below the preceding three.
- **Current activity/inactivity:** not inferred from candle timestamps. A daily interval start is not the exact last-trade time, and no-swap intervals may be omitted. Without a provider-supplied last-trade timestamp, the status remains insufficient evidence.
- **Cohort:** pools grouped by provider-reported pool creation date in UTC. It is not an original token-launch cohort.
- **Evidence coverage:** a descriptive blend of populated market fields and OHLCV depth; it is not confidence in future performance.
- **Market Afterlife Index:** experimental descriptive composite, not scientifically validated or predictive. Its components and weights are visible in the app and README.

## Known limitations

- The provider's recent-pools feed is a rolling discovery window, not a complete Solana token registry.
- The initial persisted history is short. Reliable longitudinal comparisons require repeated successful collection cycles over time.
- The pool refresh and OHLCV collection caps mean the dataset is a sampled panel, not a census of all Solana pools.
- Token and DEX metadata may be absent when the provider does not return related resources; missing values remain null.
- Daily candles are coarse intervals. Their timestamps must not be described as exact trade times.
- A collection gap may limit inference. Missing rows are not converted into zero-volume observations.
- The experimental index is a research aid only; it must not be described as a market-quality, safety, legitimacy, or investment score.

## Demo walkthrough (about 2 minutes)

1. Open the public observatory and begin on **Market overview**. Explain that the dashboard is built from persisted provider observations rather than live quotes.
2. Open **Markets**. Select a pool with available metadata and explain that pool, token, and DEX identifiers come from provider records; absent metadata stays unavailable.
3. Open the market detail. Show the OHLCV history, latest snapshot activity, data completeness, and the separation between provider pool creation time and AFTERPOOL first-seen time.
4. Explain the trend rule: compare the latest three daily intervals with the preceding three; this is descriptive, not predictive.
5. Explain why AFTERPOOL does not infer current inactivity from daily candle timestamps; show the insufficient-evidence state when exact last-trade timing is unavailable.
6. Open **Cohorts** and point out that grouping uses provider pool creation date, not token launch date; activity percentages use only markets with both swap counts.
7. Finish on the methodology and limitations. Emphasize that repeated collection, append-only records, request-budget controls, and explicit gaps are the core research contribution.

Do not invent a result, claim ecosystem-wide coverage, or call a one-run sample a survival study.

## Reproducibility

Local checks:

```bash
npm ci
npm test
npm run build
```

Static dataset generation (the deployment workflow checks out the `data` branch into `data-source`):

```bash
node scripts/build-static-data.mjs data-source/data public/live-data.json
```

The public deployment uses GitHub Pages. Live collection uses GitHub Actions and the CoinGecko API key stored as a repository Actions secret; never place credentials in the public dataset, logs, screenshots, or submission text.

## Final submission checklist

- [ ] Open the public URL on a phone and desktop; confirm current data and labels render.
- [ ] Confirm the latest CI test and production build pass.
- [ ] Confirm the latest Pages deployment succeeds and the public URL serves the latest commit.
- [ ] Confirm the latest collection run and data-branch publication are successful.
- [ ] Capture genuine screenshots of overview, markets, detail, cohorts, and methodology.
- [ ] State the exact observation window and record counts from the current dataset; do not reuse old counts.
- [ ] Include repository and live-demo links.
- [ ] Keep the limitations above in the submission; do not claim validated survival prediction.
