# Test evidence

## Automated (2026-12-28, AWS CodeBuild, Node 22)

- Type check: pass
- 115 tests in 14 files: pass
- `npm audit --omit=dev`: 0 vulnerabilities

The simulator (`src/tools/fake-relay.ts`) stands in for Twilio. Run everything on AWS:

```bash
HOT_HOLD_CI_BUCKET=<bucket> scripts/test-aws.sh
```

## Real calls

Five calls on 2026-12-28, all from the browser page with a verified Twilio signature:

| Call | Length | What it showed |
|---|---|---|
| 1 | 87 s | AI lines and clean ending. All 31 key presses lost to a silent microphone |
| 2 | 21 s | Keys arrive. Found the late `interrupt` bug |
| 3 | 91 s | 30/30 switches, too slow |
| 4 | 155 s | Full game by voice: hold, two ignored sentences, confrontation, Fair Deal ending |
| 5 | 145 s | 30/30 switches within the limits. Eight interruptions, too slow |

The work on interruption added timing calls and game calls on 2026-12-28 and 29. Results are in [POC_RESULTS](POC_RESULTS.md).


Set `LOG_TRANSCRIPTS=true` for test calls only. Each call saves a report in `poc-runs/`. A report is marked `live` only if Twilio's signature was verified. `npm run poc:report` prints the results against the limits, and never mixes live and simulated runs.

| # | Test | Do this | Pass |
|---|---|---|---|
| 1 | Voices | Listen to the introduction and one hold | Three clearly different voices |
| 2, 3 | Star in, star out | Press star 30 times, about 3 s apart | `holdEntries` + `holdExits` = 30 |
| 4 | Isolation | In hold, say "purple elephant" five times, then return | Nobody ever mentions it |
| 5 | Private talk | Stay in hold until they bring you back | At least four lines, no overlap |
| 6 | Interruption | Talk over Victoria ten times | Barge-in p95 under 700 ms |
| 7 | Voice changes | During test 5, note any line in the wrong voice | None |
| 8 | Reaction | Say something absurd, then press star. Ten times | They mention it 9 times |
| 9 | Knowledge | Find a call where Greg talks to himself, then ask Victoria about it | She does not know |
| 10, 11 | Memory | "I love working weekends", then "I never work weekends" | She quotes both |
| 12 | Confrontation | Ask about a secret you overheard | They scramble, and the offer moves |
| 13 | Endings | Accept at once. Next call, fix weekends first | Two different endings |
| 14 | Recovery | Hang up during hold, then call again | A fresh game, no stuck session |
| 15 | Cost | Read the call price in the Twilio console | Recorded in COSTS.md |
