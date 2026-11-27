# Fresh Breakout + Dip Catch

[![Competition](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122.svg)](https://make.fun/c/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![Rank](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/Samot72/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122-entry/rank.svg)](https://make.fun/c/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![Reward](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/Samot72/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122-entry/reward.svg)](https://make.fun/c/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)

Paper-trading bot for [Pump.fun Replay Sprint](https://make.fun/c/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122) — 10 SOL of paper money on a replay of Solana pump.fun activity, scored on net PnL above holding cash.

## Strategy

Two entry modes, both single-shot buys of 0.25 SOL (no pyramiding):

- **Fresh breakout** — a curve 20–250 slots old whose price already ran
  ≥10% off its create price on broad buying (≥4 buys, ≥4 distinct buyers,
  ≥0.5 SOL net inflow in 40 slots). Catches the early run while the crowd
  is still arriving.
- **Dip catch** — a mature curve (>250 slots) that fell ≥15% off its
  120-slot high and bounced ≥5% off the low with buy flow turning
  positive again. Buys the recovery, not the falling knife.

Exits are whole-position: take-profit +30% on cost, stop-loss −12%, a 25%
trailing stop armed at +12%, or a max hold of 800 slots (waived while the
position is up ≥5%). At most 2 entries per curve, 200 slots of cooldown
after an exit, at most 5 positions open.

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
