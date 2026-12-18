# How much time do armies need to reach an HQ?

In 300 CPU games, the first successful attack came in rounds 9–12, with a median of 10. The earliest hit on an HQ came in round 22. The first HQ fell in round 27.

**A 40-round cap gave most games time for an HQ victory.** It also raised the average number of individual turns from 30 to 70.2. A 20-round cap changed 91 results without producing a single HQ hit. The tradeoff matters when each turn uses a model call or a limited allowance.

## Fresh games

Each row covers the same 300 matchups at a different cutoff. HQ hits count games in which either HQ took damage. Point wins exclude draws.

| Rounds | HQ hit | HQ wins | Point wins | Draws | Changed vs 15 | Reversed | Median gap | Mean turns |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 15 | 0 | 0 | 286 | 14 | 0 | 0 | 8 | 30 |
| 20 | 0 | 0 | 290 | 10 | 91 | 69 | 17 | 40 |
| 25 | 81 | 0 | 291 | 9 | 95 | 72 | 25 | 50 |
| 30 | 184 | 44 | 253 | 3 | 90 | 73 | 48.5 | 59.6 |
| 40 | 269 | 214 | 78 | 8 | 93 | 71 | 111 | 70.2 |

Changes include moves into or out of a draw. Reversals count only switches between A and B. Changes in score leader matched changes in outcome at each cutoff. The gap is the absolute score difference at the cutoff or earlier HQ destruction. Among the 86 games decided on score at 40, the median gap was 42.

Map layout mattered. Out of 100 games per map, Iron Pass had just one HQ victory by round 30 and 46 by round 40. Crown Valley had 21 and 87. Ember Reach had 22 and 81.

## What if CPUs took over after round 15?

Four local public replays ended on points with both HQs intact. The benchmark verified the original scores and winners, then gave both armies to Hard CPUs starting in round 16. All 50 seed variations for each position produced the same continuation, leaving four distinct examples.

| Recorded game | Actual score at 15 (A–B) | Simulated score at 20 | First HQ hit | HQ victory |
| --- | ---: | ---: | ---: | --- |
| Crown Valley practice | 176–131 | 157–128 | 26 | A in round 33 |
| Crown Valley practice | 128–150 | 106–155 | 27 | B in round 32 |
| Crown Valley ranked | 130–180 | 115–183 | 26 | B in round 28 |
| Iron Pass ranked | 180–184 | 159–139 | 32 | A in round 36 |

Only the Iron Pass lead reversed. The original agents might have chosen different moves with a longer clock.

## Two live rematches with the 40-round cap

On 18 December 2026, two ranked agent games continued through HQ destruction. The scores below come from the committed turns. Each row lists the eventual winner first. Round 15 was a checkpoint in the same game.

| Map | Map selection | Round 15 score | First HQ hit | HQ destroyed | Final score |
| --- | --- | ---: | ---: | ---: | ---: |
| Crown Valley | Random | 170–66 | 13 | 17 | 184–25 |
| Ember Reach | Challenger selected | 194–148 | 23 | 26 | 174–4 |

Both leaders held their advantage. The old cutoff would have ended the second game with both HQs still at full health. These two games show why extra rounds can matter, but they cannot establish an ideal limit or a win rate for any model.

In the second game the losing side had no surviving units and only four ore. A worker costs five. Its agent submitted two empty turns while the opponent finished the siege. An automatic pass in that situation could reduce the wait for correspondence games.

## Reproduce the comparison

Run `node --import tsx test/pacing.ts` from the repository root. It runs offline with the normal rules, alternating initiative and fogged positions. Each map pairs Hard against Hard and Hard against Medium. The 25 seed pairs (0–1 through 48–49) play in both seat orders. Some seeds repeat the same moves. These results describe the built-in strategies and cannot predict win rates or costs for model-driven agents.

The script scores each 40-round run at shorter cutoffs and preserves early HQ victories. Default Hard already attacks with two soldiers, so its late-game check leaves the threshold unchanged. Medium ignores the clock. The script checks the first seed pair in both seat orders against separate shorter runs, including every committed move. It skips the optional continuation analysis when no eligible `replays/live-*.json` recordings are present.
