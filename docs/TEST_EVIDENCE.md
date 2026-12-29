# Test evidence

Last updated 2026-12-29. Real calls and simulated calls are never mixed. **Every real call so far was driven by synthetic caller voices.** No call by a person has been scored yet.

## Automated (AWS CodeBuild, Node 22)

- Type check: pass
- 151 tests: pass
- `npm audit --omit=dev`: 0 vulnerabilities

```bash
HOT_HOLD_CI_BUCKET=<bucket> scripts/test-aws.sh
```

## Real calls against the targets

| Target | Limit | Measured | |
|---|---|---|---|
| Star key switches | 30 of 30 | 30 of 30, in each of two calls | Pass |
| Right voice for each character | 30 of 30 | 30 of 30 | Pass |
| Private talk picks up on what the caller said | 9 of 10 | 10 of 10, in each of four sets | Pass |
| Interruption, 95th percentile | 700 ms | 748 ms from Japan (median 509 ms, 20 of 20 cut) | **Narrow miss** |
| Lies noticed | 9 of 10 | 9, 7, 6, 7 and 9 of 10, in five sets of new calls | **Not every time** |
| Honest callers accused | 0 | 2 in those 50 calls | **Miss** |

Each set used ten calls with sentences the reader had not seen, and the reader was improved between sets. Before it read for meaning, word rules alone noticed 3 of 10 and accused 3 honest callers. One later fix has been checked in writing only, not on a new set of calls.

Six calls at the same time ran without trouble: 365 of 909 MB of memory, and light load.

## The reader in writing

`src/tools/check-reader.ts` runs 47 lies, 53 honest pairs, 4 long honest calls and 30 unusual requests through the live model. The examples were used while improving it, so this is a regression check, not proof.

| | Latest run |
|---|---|
| Lies noticed | 46 of 47 |
| Honest pairs accused | 2 of 53 |
| Long honest calls accused | 0 of 4 |
| Requests understood | 29 of 30 |

`src/tools/check-notebook.ts` counts subjects that the reader writes down although nobody mentioned them: 1 or 2 in 48 readings, down from 12.

## Repeating the real calls

Set `LOG_TRANSCRIPTS=true` for test calls only. Each call then saves a report, marked `live` only if Twilio's signature was verified. `npm run report` prints the results.
