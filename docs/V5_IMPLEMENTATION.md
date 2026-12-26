# V5.0 implementation foundation

## Scope of this change
This branch adds an isolated, dependency-free strategy foundation. It does not replace the current production Worker, UI, API credentials, or deployment configuration. Merge only after review and after a live data adapter is verified.

## Strategy modules
- `oneToTwo`: previous session must be a verified limit-up; board quality must be classified as `oneWord`, `fastLowVolume`, or `weakBoard`.
- `twoToThree`: previous consecutive-board count must equal 2.
- `highLevel`: previous consecutive-board count must be at least 3.
- Auction premium hard gate: 2%-6%, after a timestamped 09:25 snapshot.
- Strict mode: incomplete, stale, invalid, or missing source data is rejected; mock data is never allowed.
- Maximum three candidates. Position sizing rounds down to 100-share lots and includes a configurable fee/slippage reserve.

## Important limits
The score weights, thresholds, 3% stop distance, and 0.5% reserve are initial research parameters, not proven optimal parameters. They must be calibrated on point-in-time historical data before production use. The engine cannot guarantee a 500 RMB maximum realized loss: gaps, limit locks, slippage, fees, and liquidity can exceed any theoretical budget.

## Required normalized market record
A data adapter must produce, at minimum:
- identity: `code`, `name`, `strategy`
- auction: `auctionPct`, `auctionAmount`, `lastPrice`, `previousClose`, `snapshotTime`, `dataTimestamp`
- integrity: `dataComplete: true`
- risk flags: `isST`, `suspended`, `riskWarning`
- strategy fields: previous limit-up state, previous board type, consecutive board count, opened times and volume ratio as applicable
- normalized factor scores: `auctionAmountScore`, `boardQualityScore`, `sectorScore`, `turnoverScore`, `marketEnvironmentScore`

No adapter should claim 09:25 availability unless the provider contract and actual account permissions confirm that exact endpoint and timestamp. Persist raw source payload, provider, retrieval timestamp, exchange trade date, and schema version for audit.

## Backtest requirements before enabling production
1. Use point-in-time 09:25 auction snapshots and only information available at that moment.
2. Include delisted stocks, ST history, board-rule changes, suspensions, and survivorship-bias controls.
3. Model fees, slippage, price limits, one-lot constraints, and unfilled orders.
4. Separate train/validation/test periods chronologically; never randomly shuffle time series.
5. Report sample count, win rate, mean/median return, expectancy, drawdown, limit-up/limit-down lock rate, and performance by market regime.
6. Compare against simple baselines and retain a frozen out-of-sample period.
7. Do not activate Qlib/ML probability ranking until sufficient clean labelled samples exist.

## Deployment plan
- Keep current production deployment untouched.
- Verify provider fields and entitlements for previous-day limit list, auction snapshot, and market/sector context.
- Implement a provider adapter in the Worker or a separate Python service only after field mapping is proven.
- Add persistent snapshot storage and scheduled capture.
- Run shadow mode and compare outputs to actual subsequent market outcomes.
- Merge and deploy only after tests, historical validation, and explicit production review.

## Open-source integration policy
Use AKShare and a-stock-data as data-adapter references; borrow factor/backtest research patterns from Qlib and VeighNa; evaluate OSKhQuant for local historical research. Review each dependency's current license, maintenance status, data-source terms, and API availability before copying code or deploying it. Do not assume free public endpoints are stable or authorized for commercial use.
