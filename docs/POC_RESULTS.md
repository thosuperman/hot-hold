# Proof of concept results

Updated 2026-12-28. **No real phone call has been made yet.** Nothing below marked "simulated" is evidence about real audio, speech recognition or network delay.

## Acceptance targets

| Target | Limit | Simulated | Real calls |
|---|---|---|---|
| Star switches the hold state | 30/30 | 30/30 | pending |
| Right voice for each line | 30/30 | every line in three full holds | pending, needs a listener |
| Character knows something it should not | 0 | 0 across 200 seeds | pending |
| Caller speech reaching characters in hold | 0 | 0 | pending |
| Star to audio, p95 | under 1 s | not meaningful | pending |
| Gap between characters, p95 | under 1.5 s | not meaningful | pending |
| Barge-in, p95 | under 700 ms | not meaningful | pending |
| Private talk reacts to what was said | 9/10 | prompt contains the player's words | pending, needs the model |
| Contradictions found | 9/10 | 10/10 written cases | pending |
| False contradictions | 0 | 0/13 written cases | pending |
| Game state consistent | 100% | 200 random games | pending |
| Uncontrolled loops | 0 | 0 | pending |

## The 15 live tests

All pending: they need a Twilio number, a reachable server and a person on the phone. The steps are in [TEST_EVIDENCE.md](TEST_EVIDENCE.md).

## Open questions for the first call

1. Does pressing star stop playback at once?
2. Which voice switch works better, `language` or `config`?
3. What do the `speaker-events` messages look like? Twilio documents their names but not their JSON. We assume `{"type":"info","name":"agentSpeaking","value":"on"}`. If that is wrong, the app estimates when speech ends, and the counter `speechEndEstimated` rises.
