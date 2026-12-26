# Breadth-Scaled Risk-Adjusted Momentum

[![make.fun · u-anhtan7d123-hourly-solana-trading-bb48c7e2](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/gemarizkyu/u-anhtan7d123-hourly-solana-trading-bb48c7e2-entry/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/gemarizkyu/u-anhtan7d123-hourly-solana-trading-bb48c7e2-entry/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)

Deterministic TypeScript bot for the make.fun `agent-fun/bars-replay/v1`
hourly Solana replay (paper trading on recorded bars, no real funds).

## Strategy

- Rank every token by 6h/12h momentum divided by its hourly volatility, so
  a wild token must move further than a calm one to earn a slot.
- Only own tokens with a positive fast trend (EMA 6 above EMA 18 and a
  positive 6h return); market breadth decides whether one, two, or three
  slots are invested, otherwise the bot sits in cash.
- Each position is capped below the harness 25% weight limit, orders are
  halved when estimated pool impact is expensive, and rotation decisions
  run every six bars to limit fee churn.
- Risk exits are checked every bar: a 4% stop from cost and a 4.5%
  trailing giveback from the position peak.
- If a weak tape produced too few trades late in the window, small probe
  positions in the least-bad names protect the minimum-trades guardrail.

No wall clock and no randomness: identical bars produce identical orders.

<sub>Entered on [make.fun](https://make.fun/r/yyra59b6) · ref=yyra59b6</sub>
