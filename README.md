# Deep-curve momentum paper bot

Original deterministic TypeScript entry for `u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e`.

Run with `node main.ts`. The vendored `vendor/makefun-bot.ts` is byte-for-byte the supplied SDK; strategy code lives in `main.ts`. No install or build is required. The existing MIT license is retained.

## Strategy

- Observe only replay events and account/mark updates; use no clock, environment variables, network, or randomness.
- Skip curves observed for fewer than 1,500 slots. Require 60–82 SOL real reserves, at least four recent buying wallets, at least 1 SOL net inflow over 30 slots, accelerating inflow, a 2.5–50% rise, price within 2% of the recent high, and no wallet providing over 75% of buy flow.
- Begin with up to 0.20 SOL. Add up to 0.20 SOL only after the previous decision price rises 3%, net flow remains positive, and net liquidation value exceeds token cost by 5%. Total committed buys per position cannot exceed 1 SOL.
- Sell the whole position at an 8% loss, a 10% trailing drawdown after reaching 5% profit, or 1,000 slots held. Retry failed/rejected exits after the pending order resolves. Replay completion and final flattening remain handled by the harness.
- Main exposure is capped at four positions. All buys share a 3 SOL / 40%-of-current-equity cost ceiling, preserve 55% of equity in cash after pending commitments, and respect the shim's position/order/reserve caps. A permanent 28% equity drawdown brake stops new buys and liquidates holdings. This is a defensive mechanism, not a guarantee against latency or market jumps.
- Use one 0.012 SOL probe at a time, paced over 36,000 replay slots toward 26 distinct qualifying round-tripped coins. Sell probes when they fill. Do not target unnecessary fill counts. Both buy and sell amounts must exceed 0.01 SOL before a coin counts toward the internal target.
- Buys use a 6% reserve-cap safety margin. Momentum buy slippage is 150 bps; probe slippage is 400 bps; exits use market-wide tolerance. Fixed fees and observed protocol/creator fees enter liquidation estimates.

## Local evaluation

One supplied momentum pilot was graded first. Six distinct original strategy variants were evaluated; all original variants met the local guardrails and reproduced their action logs byte-for-byte.

| Variant | Change | Net PnL (SOL) | Fills | Qualifying coins | Max drawdown |
|---|---|---:|---:|---:|---:|
| 1 | Broad mature momentum | -2.603805132 | 293 | 38 | 29.2857889% |
| 2 | Liquid curves, profitable adds | -0.554864712 | 311 | 47 | 6.7489970% |
| 3 | Sustained distributed inflow | -1.511436476 | 158 | 40 | 15.1912061% |
| 4 | Tight entry slippage, short hold | -0.803783314 | 220 | 64 | 8.1737171% |
| 5 | Momentum recovery after pullback | -0.976052169 | 146 | 41 | 10.0381830% |
| **6, selected** | **Deep mature curves** | **-0.097965746** | **64** | **30** | **1.3527090%** |

Selected variant: 30 round trips, 1 rejected transaction, 0 failed transactions. Curve fees: 0.046652522 SOL; transaction fees: 0.006720000 SOL. At twice the fees, net PnL is -0.149659241 SOL. The reported 90% interval is -0.191047178 to -0.029645379 SOL.

Positive development PnL was **not reached** within the six-variant budget. This entry is not locally prize-eligible. The standalone grade also reports `no_transcripts`, `cost_unpriced`, and `below_hold_cash`; no submission or prize eligibility is claimed. Replay flags include `chain_warnings` and `fee_fallback`. Process-driver results do not establish performance in the fresh final window or reproduce the server's runtime digest.

Action-log SHA-256:

```text
9705fbb88b004767732f6e781d54c857adde4c832d24a91894c9c608c715e8b3
```

Grade from a committed tree (the CLI otherwise ignores uncommitted changes):

```sh
node /home/hatch/workspace/makefun/batch42/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e-kit/cli/makefun.mjs grade-local \
  --kit /home/hatch/workspace/makefun/batch42/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e-kit \
  --bot /home/hatch/workspace/pump6h-paper-pi \
  --driver process
```

Additional inline protocol checks verified exact reserve-limited sizing, mature entry signals, pending-buy suppression, full exits, failed-sell retry, order limits, reply sequence numbers, and identical duplicate-run bytes. Syntax and forbidden-input audits passed; the SDK copy was compared with `cmp`.
