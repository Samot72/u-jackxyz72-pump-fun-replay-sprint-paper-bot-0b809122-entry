# Fresh Breakout Bot

[![Competition](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122.svg)](https://make.fun/c/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![Rank](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/Samot72/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122-entry/rank.svg)](https://make.fun/c/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![Reward](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/Samot72/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122-entry/reward.svg)](https://make.fun/c/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)

Paper-trading bot for [Pump.fun Replay Sprint](https://make.fun/c/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122) — 10 SOL of paper money on a replay of Solana pump.fun activity, scored on net PnL above holding cash.

## Strategy

One entry mode, single-shot buys of 0.10 SOL (no pyramiding):

- **Fresh breakout** — a curve 20–250 slots old whose price already ran
  ≥15% off its create price on broad buying (≥4 buys, ≥4 distinct buyers,
  ≥1.0 SOL net inflow in 40 slots). Catches the early run while the crowd
  is still arriving. (A dip-catch mode was tried on the dev window and
  removed: buying falling curves lost money there.)

Exits are whole-position: take-profit +15% on cost, stop-loss −6%, a 15%
trailing stop armed at +6%, or a max hold of 300 slots (waived while the
position is up ≥5%). At most 2 entries per curve, 200 slots of cooldown
after an exit, at most 5 positions open.

## Dev-window grading (kit, `--driver process`)

| Config | Net PnL | Win rate | Round trips | Fills | Max DD |
| --- | --- | --- | --- | --- | --- |
| v1 (breakout + dip, TP +30/SL −12, 0.25 SOL) | −3.76 SOL | 17.8% | 589 | 1177 | 37.9% |
| v2 (dip off) | −3.21 SOL | 17.6% | 552 | 1103 | 32.4% |
| v3 (TP +20/SL −8, 0.15 SOL) | −2.02 SOL | 19.7% | 559 | 1118 | 21.2% |
| v4 final (TP +15/SL −6, 0.10 SOL, rise ≥15%, net ≥1.0) | −1.63 SOL | 19.0% | 531 | 1062 | 16.8% |

For reference, the kit's own pilot momentum baseline scores −9.49 SOL
(−94.9%, win rate 6.5%) on the same dev window — the window is brutal
for every strategy, and the final window is a different 24h sample
collected after the deadline, so dev scores do not predict it. Stress
test (20 rebuilt copies of the dev window): median −1.67 SOL, 10th
percentile −2.02, 90th −1.11, 20 of 20 copies lost money — consistently
negative but tightly bounded. The bot runs cleanly (replay reproduced,
no protocol errors) and clears the guardrails comfortably (1062 fills
over 447 coins vs the 200/20 floor).

A pacing guardrail keeps the run above the 200-fill / 20-coin floor: when
fills or coins lag the elapsed block-time pace it opens a tiny 0.01 SOL
probe round trip on a liquid traded curve and sells it as soon as the buy
lands.

## Layout

- `main.ts` — wires `runBot` to the strategy (the grader runs
  `node /bot/main.ts`).
- `strategy.ts` — the strategy, deterministic: no clock, no randomness.
- `vendor/agentfun-bot.ts` — the kit's replay SDK shim, vendored as the
  kit instructs.

## Grade locally

From the kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process
```
